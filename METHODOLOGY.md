# Methodology

This document explains what the lab measures, how it scores, and what its numbers do and do not mean. It is written for developers who want to reproduce or extend the experiments. The findings that shaped it are in `REVIEW.md` (the audit) and `REMEDIATION.md` (what was changed).

## Research questions

The lab compares ways to manage the context of an AI agent over a multi-turn conversation. It asks two separate questions.

1. **Interference and resource use.** When a conversation grows, does obsolete material (old requirements, old tool results) make decisions worse, and what does each strategy cost in tokens, requests, latency and money?
2. **Retention.** When an early requirement must still be applied many turns later, does the agent still apply it?

The two questions need different scenarios. A scenario that restates every requirement in every message can measure the first and cannot measure the second.

Nothing in the lab assumes a strategy wins. One model (`gemini-3.5-flash-lite` by default), one fictional dataset and a few scripted conversations do not generalise. Treat results as observations of this setup.

## Context strategies

Every strategy reads the same recorded `ConversationHistory`, which it never modifies, and builds the context for each request. All of them get the same base system prompt, the same tool declarations, the same model and the same generation settings.

| Strategy | What the model sees | Own model requests |
| --- | --- | --- |
| Full history | Everything. | none |
| Sliding window | The last N completed turns and the whole current turn. | none |
| Tool result pruning | All user messages and all assistant text of completed turns. Function call and response parts are removed (a message that held text and a call keeps its text). The current turn is whole. | none |
| Summarization | A rolling summary plus the most recent turns verbatim. | one per trigger |
| Structured state | A JSON state, the current message with its tool calls, and the assistant's previous answer. | one per turn |

**Structured state has a domain-specific inductive bias, on purpose.** Its schema is written for flight search (`excludedCountries`, `earliestDeparture`, `checkedBaggageRequired`, layover limits, and so on). Knowing which concepts matter in a domain is the advantage of structured state over a free-form summary, and the lab measures it. Two rules keep the comparison honest: the schema and the extraction prompt contain general travel concepts only (no scenario entity, no example answer, no airport or country mapping), and the strategy never sees the evaluator's expected state. The evaluator compares the extracted state with the expected requirements afterwards, only to report mismatches. A result for this strategy answers "what does a hand-designed domain schema buy?", not "what does a generic structured memory buy?". The previous assistant answer is a second information channel that no other strategy has in this form.

Strategy overhead (summaries, state extractions) is recorded as ordinary requests and counted in every total of that strategy.

## Reference conditions

Two controls run next to the strategies. They are never part of a ranking, and neither is a bound that a strategy must stay below.

- **Informed reference.** Every scored turn starts a new session. The model gets a complete and correct restatement of the requirements that are active at that turn, and no history. The restatement says what the traveller needs, never which flight to pick. For the retention scenario it is generated mechanically from the expected constraints. For the conference scenario it is hand-written.
- **Current message only.** Every scored turn starts a new session that gets the base system prompt, the standard tools, the original user message and the tool interactions of that turn. No earlier conversation, no state, no restated requirements, no earlier selection. It shows how far a scenario can be solved without memory.

If the current-message-only baseline scores as well as the strategies, the scenario does not test memory.

## Interference versus retention

| Scenario | Question | Memory needed |
| --- | --- | --- |
| The Conference Speaker From Hell | Interference and cost in a naturalistic conversation. | Almost none. 21 of its 23 scored decisions can be solved from the current message and the system prompt. Only turns 7 and 11 depend on earlier turns. |
| Steve, I Already Told You That | Retention. | At least 70% of the scored decisions depend on earlier turns, proven by tests. |
| Same task, more context | Cost and interference of a growing, neutral, unrelated context. | None, by design. The decision message is self-contained. |
| Paired retention variants A and B | Does the agent use the history at all? | The final message is identical in both. The correct flight is not. |

The retention scenario states two requirements early ("I refuse to leave before 9 AM", "I always travel with checked luggage") and never repeats them. It then adds temporary requirements, revokes and updates requirements, changes destination, adds distractions and a tolerance ("long layovers don't bother me") that is not a requirement.

## Ground truth design

- Flights are fictional and generated deterministically (dataset 3.0.0, seed 20270612). The schedule is the same for every date. All times are local.
- Every scored turn has a complete set of expected constraints (the requirements active after the message) and an objective. The optimal flights are **computed from the dataset**, never typed in. The expected IDs in the fixtures are checked against the computation by tests, and the retention scenario is checked against a second, independent solver that reads the raw templates.
- Every scored turn has exactly one winner in all three dataset profiles. The tests verify every scenario against every profile.
- The medium and large profiles add distractor itineraries to the Gdańsk to Barcelona route. They are **conditioned on the answers**: a candidate is accepted only if it changes no protected decision. That keeps the profile a controlled variable. It also means the extras are not a natural sample. Every extra that is cheaper than a winner breaks one of that decision's requirements. The protected decisions live in a frozen copy (`dataset/guard-fixtures.ts`), so the dataset does not import the scenarios. A test fails if a scenario drifts away from that copy.
- Other routes are the same in every profile.
- Search results are returned in the dataset order or in a seeded shuffle (below). In the dataset order the original flights, which contain most answers, come first, so the winner is always near the top. Flight IDs are stable and carry a visible shape (`F03-…` for the original flights). A model could in principle exploit either. The shuffle removes the position, not the ID shape.

## Definition of correctness

A scored decision is judged by the **last successful `selectFlight` call of that turn**, evaluated against the turn's expected constraints:

| Verdict | Meaning |
| --- | --- |
| correct | The flight satisfies every constraint and is one of the optimal flights (ties are all accepted). |
| suboptimal | Eligible, not optimal. |
| constraint violation | Violates at least one constraint, listed. |
| missing selection | No `selectFlight` call this turn. A selection from an earlier turn never counts. |
| invalid selection | Every call was rejected (unknown ID). |
| model failure | The model returned nothing usable, invalid structured output, or looped. See the failure policy. |
| infrastructure error | The provider or network failed. Not a decision. |

Every scored turn that needs a selection asks, in the shared system prompt, for a fresh `selectFlight` call, even when the best flight is unchanged. Without that, a strategy that remembers its earlier selection would be tempted to skip the call and lose a point for a reason that has nothing to do with the decision.

## Action versus textual recommendation

The tool call is the agent's action and is authoritative. The lab never converts a textual recommendation into a selection and never edits the model's output.

The model sometimes calls `selectFlight` for one flight and tells the user another. Two diagnostics make this visible. Neither changes a verdict or enters decision accuracy.

- **Selection diagnostics** per turn: no call, rejected calls, several selections, replacement inside the turn, the same flight twice, replacement of the selection that stood before the turn, repetition of it, and selection of a flight that the session never retrieved.
- **Claim diagnostic**: a deterministic text check (no model) of what the reply says it selected. Only a sentence that has exactly one flight ID, a selection cue ("I selected", "I recommend", "my pick is") and no cue of an alternative, comparison, negation, past or condition counts as a claim. Outcomes are consistent, explicit mismatch, no explicit claim, ambiguous or several claims, and not applicable. It prefers "ambiguous" to a false accusation. It is English only and wording based, it misses claims without a cue, and it is a diagnostic for reading transcripts.

## Memory-dependent turns

A turn is marked dependent only if a test proves it:

1. The optimal flights computed from what the current message alone says (plus the default route and date from the system prompt) differ from the real optimal flights, in every dataset profile.
2. Forgetting at least one retained requirement changes the optimal flights.

A turn that merely refers to the past is not dependent. A turn is marked **not** dependent if the answer is the same in the reference dataset (an example is the turn that revokes the Paris lunch: it checks that a revoked requirement stays revoked). The metadata (`statedNow`, what to retain and since which turn, what to forget, retention distance, challenge type) is derived from the fixture and verified by tests. It is scenario metadata, kept outside every model-facing text, and a test asserts that.

## Provider caching limitations

Gemini implicit caching is on by default, opportunistic, project wide, and has a best-effort retention of up to 24 hours (<https://ai.google.dev/gemini-api/docs/caching>, read 2026-12-29). Runs, repetitions and strategies of one benchmark can share entries, and so can other users of the same project. Whether a request can hit a cache also depends on its size: the guide lists a minimum prompt size per model, and none for `gemini-3.5-flash-lite`.

The lab **measures** this. It does not manipulate prompts (no nonce) and does not claim that a fresh application session means a cold cache. What it does:

- records execution order, positions, timestamps and the cached tokens that the API reports;
- uses a counterbalanced order for repeated benchmarks, so that no strategy always runs first;
- keeps the same model, dataset and search ordering inside each repetition;
- exports the cache interpretation policy with every result.

Cached percentage, cost and latency therefore depend on prompt size, prefix stability and run order as well as on the strategy. They cannot be attributed to the strategy alone.

## Token accounting conventions

All figures come from the `usageMetadata` of the API. Nothing is estimated from text length. The raw `usageMetadata` is kept exactly as returned.

- `promptTokenCount` already includes cached tokens. Thinking tokens (`thoughtsTokenCount`) are reported apart from output tokens (`candidatesTokenCount`). `totalTokenCount` is their sum with tool-use tokens (SDK type definitions).
- A field the API did not return is **missing**, which is different from a reported `0`. Missing is shown as a dash or "not reported" and exported as an empty cell.
- **Reported cached input %** is the cached tokens the API reported divided by **all** known input tokens. It is the headline figure. If an omitted field hides cached tokens it is a lower bound of the cached share. If an omitted field means zero (the caching guide's own samples read the field as `?? 0`), it is exact. The lab does not decide which.
- **Metadata coverage** is the share of input tokens that came from requests that carried the field. Read the headline figure together with it.
- The **conditional ratio** (cached over input of the requests that carried the field) is a diagnostic only. It conditions on the field being present and can show a high value for a strategy whose requests mostly carry nothing.
- **Confirmed uncached input** is input minus cached over the requests that carried the field. **Estimated uncached input** subtracts reported cached from all input and so assumes that a missing field means zero.
- The cost calculation uses the same conventions and prices a prompt without a cached count as uncached, labelled as an assumption.
- Observation behind these rules: in one real benchmark (247 requests, all 140 requests with tool use carried `candidatesTokenCount`, 157 of the 247 requests carried no `cachedContentTokenCount`). The lab treats that as one observation, not as a guarantee.

Totals include strategy overhead requests, failed attempts that returned usage and rolled-back turns.

## Failure policy

Each failure has a kind, and the kinds are never mixed.

| Kind | Cause | Retried | Decision |
| --- | --- | --- | --- |
| rate-limit, network, timeout, api-error | Provider or network | yes, up to the configured limit | infrastructure error, not judged |
| model-output | The model returned no content | no | model failure, judged incorrect |
| invalid-structured-output | A strategy's own JSON was unusable | no | model failure, judged incorrect |
| loop-exhaustion | The agent hit the per-turn request limit | no | model failure, judged incorrect |
| cancelled | The user cancelled | no | unavailable |
| budget | A request, token or spend limit was reached | no | unavailable |

Retrying what the model returned would be a best-of-N selection that applies to some failures only, so only transport failures are retried.

A failed turn is rolled back completely (history, selection and strategy state), because a conversation with a missing user message would make every later turn invalid. So **a run stops after a failed turn** and the remaining decisions are unavailable. Other runs continue: they are independent conversations. The usage of every failed attempt is still counted.

Every planned scored decision is exactly one of correct, incorrect, or unavailable. Three rates are reported and never merged:

- **Decision accuracy** = correct / judged.
- **Completion** = judged / planned.
- **End-to-end success** = correct / planned.

A run is **complete** if it finished and every planned decision was judged. Only complete runs are ranked. Incomplete runs stay in the reliability table, in every export and in the totals of consumed resources, and are labelled. A run that fails after two correct decisions of thirteen shows 2/2 (100%), completion 2/13 (15.4%), end-to-end 2/13 (15.4%) and the status "Incomplete".

## Cost estimation assumptions

- Prices are list prices per million tokens, entered by hand or taken from a preset that records its source and the date it was checked (`gemini-3.5-flash-lite`: input $0.30, cached input $0.03, output including thinking $2.50, Standard tier, paid, text input, read 2026-12-29 at <https://ai.google.dev/gemini-api/docs/pricing>). Prices change.
- A cost is an estimate, never a bill. Cache storage fees are not modelled.
- A missing token category never discards the known ones. A request without a prompt count is unpriced and counted. A missing output count is derived from `totalTokenCount` when that is consistent, otherwise not priced. Thinking is derived from the remainder of the total or not priced. Never invented.
- A cost is shown with "≥" when a category was unavailable (a lower bound) and "~" when part of it rests on an assumption (a prompt priced as uncached, a count derived from the total).
- A spend limit stops the benchmark before the next request. One request that is already in flight can exceed it. If the spend can no longer be estimated (a response without usage, or a request that timed out) the benchmark stops instead of continuing blindly. A spend limit without prices refuses to start.

## Experimental reproducibility

An export records: application version, export schema version, scenario and dataset versions, the dataset fingerprint, model ID, configured generation settings (a missing setting is a provider default, not a recorded value), strategy settings, system prompt variant, version and hash, tool declaration version and hash, hashes of the summarization and extraction instructions and of the state schema, the search ordering policy and the seed of every repetition, the order policy and its seed, the planned and actual order of runs with timestamps, retry counts, errors, completion status, the pricing configuration, the cache interpretation policy, and whether snapshots are included.

- Search results are shuffled with a seed derived from the base seed and the repetition. All conditions of a repetition share one permutation, different repetitions get different ones, and the dataset order can be selected to reproduce earlier behaviour.
- Order can be fixed, seeded random, or counterbalanced (a Williams balanced Latin square). Counterbalancing balances position and first-order carry-over only when the number of repetitions is a multiple of the number of rotations. The result says when it is not.
- The model is not made deterministic. Temperature, seed and thinking use provider defaults unless set. Repetitions are the way to see variation.
- The dataset uses trigonometric functions for flight times. ECMAScript lets engines differ in the last digit. The fingerprint is in every export and a test pins it. It has been checked on one engine (V8).
- Hashes are 53-bit fingerprints for comparing files. They are not security primitives.
- The exports carry the application version. They do not carry a source commit.

## Limitations of the conclusions

- One model, one dataset, three scenarios. No claim about other models or domains.
- Strategy settings (window 2, summary every 3 turns keeping 2) are single, untuned values. The summarizer and the extractor are the same small model as the agent.
- Context length is not an isolated variable. Strategies change the amount, the content, the representation and the author of the context together. Only "Same task, more context" isolates length, and its decision is self-contained.
- Decisions of one conversation are not independent samples. The replication unit is the run. Use many repetitions, and report run-level spread. The lab shows a spread only for two or more complete runs and offers no significance test.
- Accuracy is measured by tool call. Strategies that remember their selection and strategies that do not may skip or repeat the call at different rates. The selection diagnostics show it. Read the verdict distribution next to accuracy.
- The distractor itineraries are conditioned on the answers, and flight IDs have a visible shape.
- Latency is the sum of request latencies on a shared network and service. It is not a controlled measurement.
- Cost depends on provider caching that the experimenter cannot control.
- The scenarios are fictional and tidy. Real tools are noisier.
