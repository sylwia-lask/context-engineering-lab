# Methodology

This document explains what the lab measures, how it scores, and what its numbers do and do not mean. It is written for developers who want to reproduce or extend the experiments. The findings that shaped it are in `REVIEW.md` (the audit) and `REMEDIATION.md` (what was changed).

## Research questions

The lab compares ways to manage the context of an AI agent over a multi-turn conversation. It asks two separate questions.

1. **Interference and resource use.** When a conversation grows, does obsolete material (old requirements, old tool results) make decisions worse, and what does each strategy cost in tokens, requests, latency and money?
2. **Retention.** When an early requirement must still be applied many turns later, does the agent still apply it?

The two questions need different scenarios. A scenario that restates every requirement in every message can measure the first and cannot measure the second.

Two optional extensions add questions of their own. They are **off by default and independent of each other**, and the default benchmark is still a single model with context strategies.

3. **Model capability** (optional model comparison). How does the capability of the model change the effectiveness of a context strategy, and does a more capable model make up for inefficient context management?
4. **Division of responsibility** (optional hybrid architectures). Does moving the deterministic business logic (search, filtering, optimisation, selection) out of the model change decision accuracy, reliability, latency and resource use, and does extracting requirements incrementally behave differently from rebuilding them from the whole conversation?

Nothing in the lab assumes a model, a strategy or an architecture wins. One fictional dataset and a few scripted conversations do not generalise. Treat results as observations of the tested models, configurations and domain. The default model is `gemini-3.5-flash-lite`.

## Context strategies

Every strategy reads the same recorded `ConversationHistory`, which it never modifies, and builds the context for each request. All of them get the same base system prompt, the same tool declarations, the same model and the same generation settings.

| Strategy | What the model sees | Own model requests |
| --- | --- | --- |
| Full history | Everything. | none |
| Sliding window | The last N completed turns and the whole current turn. | none |
| Tool result pruning | All user messages and all assistant text of completed turns. Function call and response parts are removed (a message that held text and a call keeps its text). The current turn is whole. | none |
| Summarization | A rolling summary plus the most recent turns verbatim. | one per trigger |
| Structured state | A JSON state, the current message with its tool calls, and (unless includePreviousAssistantResponse is off) the assistant's previous answer. | one per turn |

**Structured state has a domain-specific inductive bias, on purpose.** Its schema is written for flight search (`excludedCountries`, `earliestDeparture`, `checkedBaggageRequired`, layover limits, and so on). Knowing which concepts matter in a domain is the advantage of structured state over a free-form summary, and the lab measures it. Two rules keep the comparison honest: the schema and the extraction prompt contain general travel concepts only (no scenario entity, no example answer, no airport or country mapping), and the strategy never sees the evaluator's expected state. The evaluator compares the extracted state with the expected requirements afterwards, only to report mismatches. A result for this strategy answers "what does a hand-designed domain schema buy?", not "what does a generic structured memory buy?". The previous assistant answer is a second information channel that no other strategy has in this form. It can be switched off to measure it (see the ablation below).

Strategy overhead (summaries, state extractions) is recorded as ordinary requests and counted in every total of that strategy.

### Structured State ablation: `includePreviousAssistantResponse`

The previous assistant answer is an information channel of its own, so it can be measured on its own. Structured State has a boolean setting `includePreviousAssistantResponse` (default **on**, which is the behaviour of every earlier phase, byte for byte).

| Configuration | Identity (`configId`) | Name | What the main agent sees |
| --- | --- | --- | --- |
| on (default) | `structured-state` | Structured state + previous response | state, previous answer, current message, current tool calls |
| off | `structured-state#includePreviousAssistantResponse=0` | Structured state only | state, current message, current tool calls |

With the setting off, no assistant message of an earlier turn reaches the main agent through any channel: the header omits "Your previous answer to the user", the history is still never sent, and the strategy keeps no record of earlier selections. The extraction request is built from the same state and the same user message in both configurations and never contains an assistant message, so the state extraction process is unchanged. The base system prompt and the tool declarations are the same. The evaluation engine is the same. Tests assert each of these statements (previous content present when on, absent when off, extraction input identical for an identical state and message, no evaluator metadata in either).

Both configurations are one implementation (`StructuredState`) with one setting. In a benchmark they are two conditions: they have separate runs, sessions and strategy state, separate rows, series and ranks, and separate counterbalancing slots. **Results are grouped by `configId`, never by strategy ID**, so the two can never be merged. The setup offers "Compare both (two conditions)". Every export records the complete settings of every condition (`strategySettings`, `provenance.conditions`, and the CSV column `include_previous_assistant_response`).

Reading the result: the difference between the two conditions is attributable to the previous answer only if nothing else varies. The ablation does not say how a generic memory behaves, and the previous answer may carry flight IDs, so a drop when it is removed may reflect lost references ("that flight") and not lost requirements. The pair is a measurement of one channel in one model, not of structured state in general.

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

### Hard Constraint Satisfaction Rate (HCSR)
**Decision accuracy** (the primary metric, unchanged) counts a decision only if the selection is eligible **and optimal**. A valid but slightly dearer flight is a different kind of failure from a flight that breaks a mandatory requirement, and the lab reports them apart. HCSR counts a decision as satisfied when the final successful selection exists and meets **every** mandatory constraint, optimal or not.

| Outcome | Accuracy | HCSR |
| --- | --- | --- |
| correct (optimal flight) | pass | pass |
| suboptimal (valid, not optimal) | fail | **pass** |
| constraint violation | fail | fail |
| missing selection | fail | fail |
| invalid selection | fail | fail |
| model failure (judged, nothing usable) | fail | fail |
| infrastructure error, cancellation, budget, never reached | unavailable | unavailable |

The denominator is the same set of evaluated decisions as decision accuracy (the failure policy below). Unavailable decisions are never a pass or a failure and are shown apart. Exported counts: evaluated decisions, satisfied, valid but suboptimal, constraint violations, missing selections, invalid selections, model failures, unavailable (and how many of those are infrastructure), and the **conditional optimality rate** (optimal / satisfied, N/A when nothing satisfied the constraints). Always: evaluated = satisfied + violations + missing + invalid + model failures.

**Constraint-level diagnostics** aggregate violations by constraint (`earliestDeparture`, `latestArrival`, `checkedBaggageRequired`, `excludedAirlines`, `cabinClass`, `maximumPrice`, `requiredLayoverAirport`, `minimumLayoverMinutes`, `destination`, and so on). For each constraint: the evaluated decisions in which it was **active**, how many of them made a valid **selection** (only those can be checked), the **violations**, and the violation rate among those selections. One decision can violate several constraints, so the violations do not add up to the number of failing decisions. A missing or invalid selection is never counted as a violation of a specific constraint. A constraint that was never active is not listed, and a decision never counts as satisfying a constraint that did not apply.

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

### Strong, weak and independent memory dependence (counterfactual classification)
The flag above says only that the optimal set changes when the agent knows nothing but the current message. It does not say whether the original answer would survive. Example: with the remembered requirements the optimal set is `[F02]`, without one of them it is `[F02, F16]`. The set changed, but `F02` is optimal either way, so a correct `F02` does not show that anything was retained.

Each scored turn of a scenario with memory metadata is therefore classified by **counterfactual tests** against the flight data (`src/app/scenarios/memory-dependence.ts`, checked by an independent solver in the tests, in every dataset profile):

| Class | Counterfactual optimal set (information forgotten) compared with the real one |
| --- | --- |
| **strong** | non-empty and **disjoint**. No flight is optimal both with and without the information. |
| **weak** | different, but the two sets **overlap**. |
| **independent** | **unchanged**. |
| no feasible candidate | empty. Reported apart and **never** counted as strong. |
| not testable | the retained objective equals the fallback objective, so forgetting it changes nothing observable. Reported apart. |

What is removed, and what never is:
- Only information stated in an **earlier** turn (`memory.retains`, and a retained objective). A requirement that the current message states itself is never removed. A destination that equals the default route of the system prompt is not memory either.
- Every retained requirement **on its own**, every **defined group** (the layover airport and the minimum layover are one wish, so they are also removed together), every **pair** of requirements for which neither is strong alone, and **all retained requirements together** (the memoryless baseline, which is the old `dependent` flag).
- A retained **destination** (it falls back to the default route) and the previous **optimization objective** (it falls back to "cheapest", a modelling choice because the system prompt names no objective) are separate kinds of test. In the shipped scenarios only one turn (`r03`) carries an objective over from an earlier turn, and it is "cheapest", so that test is reported as not testable.
- The retention distance of every remembered requirement is measured twice: from the turn that **introduced** the current value, and from the **most recent turn that stated it** (a later message that repeats the same value is a reinforcement). Distances count conversation turns, including chat turns. Example: the economy cabin of turn 5 is repeated in turn 7 and needed in turn 8: distance 3 from the introduction, 1 from the last statement.

**Mixed outcomes are not hidden.** One turn can be strong for one requirement and weak for another (`r17`: the 9 AM rule is strong, the checked bag is weak, the cabin is independent). Every test, with the removed information, its source turns, the counterfactual optimal flights and its outcome, is recorded per turn and exported. The turn-level class is the **strongest demonstrated** dependency (strong > weak > independent), and `decidedBy` names the test that determined it.

Results in this repository (scored decisions of the retention scenario, `strong / weak / independent`):

| Length | small dataset | medium dataset | large dataset |
| --- | --- | --- | --- |
| short (4 decisions) | 3 / 0 / 1 | 4 / 0 / 0 | 4 / 0 / 0 |
| medium (11 decisions) | 9 / 1 / 1 | 11 / 0 / 0 | 11 / 0 / 0 |
| long (21 decisions) | 18 / 2 / 1 | 21 / 0 / 0 | 21 / 0 / 0 |

The two paired variants (`retention-paired-a` and `-b`) have one decision each, strong in every profile. The conference speaker and the controlled-context scenarios declare no memory metadata. Their decisions are reported as **not classified**, and no label is invented for them.

**Metadata that overstates the need for memory.** On the small dataset `r14-early-riser` and `r26-banner-lost` are flagged `dependent: true`, but they are only weakly dependent: without the cabin requirement the optimal set is `[F02, F16]`, which still contains the real answer `F02`. In the medium and large datasets the extra itineraries make both strong. `r04-no-paris` is independent on the small dataset by design (it checks that a revoked requirement stays revoked) and strong on the larger ones. Neither the flights nor the prompts were changed to raise the number of strong decisions. The inspector marks such a turn ("the flag overstates the need for memory").

**What the classification cannot show.** Even strong dependence does not prove that a correct answer involved successful memory retrieval. A model can guess correctly, or use another cue (the tool results, the shape of the question). Strong dependence only proves that an agent without the information cannot be right by construction. The classification is evaluator metadata. It is stored in the result and the exports, shown in the inspector, and never part of a prompt, a tool result, a strategy input or an extraction request (a test scans every request of every condition).

The benchmark reports decision accuracy and hard constraint satisfaction (below) for all evaluated decisions and for each class, with raw counts next to the percentages.

## Optional model comparison

Model comparison is an opt-in design extension of Benchmark mode. Without it the benchmark has exactly one **active model** (the header model), and nothing about the design, the estimates, the limits or the rotations differs from earlier versions.

**Design.** A benchmark is the Cartesian product of _active models x selected conditions x repetitions_. The following are kept apart everywhere: the **model** (the ID that receives every request of a run), the **architecture** (who decides: the LLM with tools, or a hybrid architecture), the **condition** (a strategy configuration, a control or a hybrid architecture, identified by `configId`, whose semantics are unchanged) and the **experimental cell** (model + architecture + condition, `cellId`). Results, charts, the inspector, exports and the execution plan group by cell, so two models, two architectures or two configurations never merge. One engine runs both cases: a single-model benchmark is a benchmark with one active model. Models that are configured but not active take no part in anything and are not stored in the result.

**Control of the comparison.** Within one repetition all comparable conditions of all models use the same scenario version, dataset and fingerprint, dataset profile, search result permutation, user prompts, system prompt, tools, evaluation and limits. Each run starts with a fresh agent and fresh strategy state: no history, summary, extracted state, tool result or answer is shared between runs or models. Every request of a run, including summarization and state extraction, goes to the model of that run. Execution is sequential. The order policies work over the complete set of cells: counterbalancing uses the Williams design over _models x conditions_, so m models and k conditions need n = m x k positions, n rotations when n is even and 2n when n is odd. The app shows the number of rotations that a complete block needs, and says when the planned repetitions do not complete one. Fixed and seeded random orders are unchanged. The app does not defeat provider caching, and a run that starts later may profit from what an earlier run left in the shared cache.

**Generation settings are shared.** Every model gets the same explicitly configured settings, and they are validated against every active model before the start (for example `minimal` thinking is rejected by Gemini 3.8 Flash). A setting that is not configured is the **provider default of the model that served the request**. Provider defaults are recorded as defaults and are not claimed to be identical. The default thinking level documented for Gemini 3.5 Flash-Lite (minimal) differs from the one documented for Gemini 3.8 Flash (medium), so a comparison with provider defaults compares model and default thinking together. Fix the thinking level explicitly to remove that difference, where both models accept it.

**Model identity.** Every request records the model ID that was requested and the model version that the provider reported (`modelVersion`) when it reported one. A cell whose reported version differs from the requested ID is flagged in the results and in the exports.

**Pricing.** Each model has its own prices. Each preset has a stable ID and an effective date range (UTC calendar dates, both ends inclusive). The prices that a benchmark uses are frozen when it starts, and a stored result never recalculates its costs. A schedule that is not the one that applies on the start date can be chosen for a reproducible comparison. The estimate is then labelled. The spend limit is a real-money guard and ignores such a choice: it uses the schedule that applies on the start date or the prices that were typed in, and the benchmark does not start when a model has neither. Thinking tokens are billed at the output price and reported apart from output tokens, and cached tokens are a subset of the prompt tokens, so neither is counted twice.

**Comparisons and ranking.** Two perspectives are offered, and no single ranking mixes them: compare strategies and architectures _within_ a model, and compare models _for the same condition_. Only complete runs enter the comparison, all-run reliability stays separate, and controls stay apart from the production conditions. Token counts of different models come from different tokenizers, so they are not directly interchangeable, and a model that uses fewer tokens does not necessarily cost less.

## Hybrid decision architectures

Two optional architectures change **who decides**. They are not context strategies, they do not change Strategies A to E, and they are available with one model or with several. Their comparison with the strategies is an **architectural comparison, not a context-length ablation**.

Per ordinary turn (scored or not):

1. **One model request** interprets the requirement. The model returns the complete active travel requirements as schema-constrained JSON and a flag `selectionRequested`. The flag is the model's reading of the message: the scenario's scored flag, its labels and its expectations are never used.
2. **Strict validation.** A missing field, a wrong type, a malformed time or date or an unknown enum value makes the output unusable. That is a model failure (`invalid-structured-output`). It is not retried, not repaired and not corrected with ground truth, and the turn is rolled back like every other model failure. (Strategy E's parser is lenient and turns a malformed value into null. The hybrids do not guess.)
3. **Deterministic decision** in TypeScript (`agent/hybrid/solver.ts`, `decision.ts`), identical in both architectures. If `selectionRequested` is false nothing is searched. Otherwise `searchFlights` runs through the local tool (respecting the active dataset profile and the result order), every constraint is applied, the eligible flights are ranked by the extracted objective, and the best flight is selected through the same `selectFlight` tool that the LLM agent uses. If nothing is eligible, nothing is selected, and no constraint is relaxed. The extracted requirements are never corrected. If the route is incomplete or the airport is unknown, nothing is searched and the answer says why.
4. **A deterministic reply**, written by code, from the real outcome: selected (with the flight that was selected), no eligible flight, no selection requested, or an explanation of why no search was possible. It contains no summary of the active requirements (that would be a second memory channel), and no further model request is made. An invalid extraction produces no reply: the turn fails.

**Ranking and ties.** Objectives: cheapest (lowest price), shortest (lowest total duration), latest departure, longest layover (the layover at the required airport when there is one). When the model extracted no objective the solver uses **cheapest** and the result is flagged `objectiveDefaulted`: this is a documented design decision in production code, not ground truth. Ties are broken by lower price, shorter duration and flight ID in ascending order, so the search order, including the seeded shuffle, never changes the answer.

**Isolation.** The solver and the decision code import nothing from the evaluation layer or the scenarios, and they never see expected requirements, expected flights, counterfactual classes, scoring metadata or the `scored` flag. The evaluator has its own, separately written implementation of the same domain rules, so judging a decision never reuses the code that made it. A test reads the sources and enforces the import boundary. Tests also check the solver against hand-built flights and, with the extraction taken from the ground truth, against the evaluator on every scenario and every dataset profile. That comparison lives in the tests. Production code does not know it.

**What the model sees.**

- _F. Full history + deterministic selection_: the earlier conversation rendered as text (`User:` and `Assistant:` lines: the user's messages and the previous deterministic replies) and the latest message. The requirements are rebuilt from the conversation each turn. The previous extraction output, any flight list and any evaluation metadata are never passed on. **Injected context** (controlled context length experiments) is rendered when it is user or assistant text. Injected **tool calls and tool output are not rendered**, because they hold flight lists, which the model must never receive. This differs from Strategy A, which sends the injected tool output.
- _G. Incremental state + deterministic selection_: the previous extracted state and the latest message, laid out exactly as Strategy E lays them out, with Strategy E's extraction instruction followed by the common rules. No conversation, no previous reply, no hidden history. The carried state is the validated state without the per-turn flag. **Injected context is not seen at all**, because the architecture has no history channel. In the controlled context scenario, G therefore has no filler to be disturbed by.
- Both extractions share the common rules (tolerance versus requirement, temporary requirements, the meaning of `selectionRequested`, and the **shared task defaults** that the base system prompt gives Steve: the route and the date). Version `1.0.0` of the extraction (recorded in the exports with the hashes of both instructions, the schema and the solver version) differs from Strategy E in three ways, all deliberate: one more schema field, the common rules, and strict validation. Strategy E is unchanged.

**Measurement.** A hybrid turn has one model request, recorded like every other request with its `usageMetadata` (purpose `state-extraction`), so tokens, requests and costs of all turns are counted, split into full conversation, scored and unscored turns as before. The deterministic search, filtering, ranking and selection are **local operations**: they appear as `hybrid.localOperations` with their own timings, they are not model function calls (the tool-call column stays at zero and no function call is fabricated), and their time is never added to model latency. The turn inspector shows the exact extraction input, the raw output, the validated requirements, the previous state (G), the objective, whether a selection was requested, the number of candidates and eligible candidates, the selected flight, the explanation, the model latency, the local computation time and the end-to-end turn time.

**Extraction diagnostics** are computed by the evaluation layer after the decision, from the extracted requirements and the expected ones: requirements that are missing, obsolete requirements that were retained, wrong values, unexpected additional requirements, a wrong objective and a wrong selection intent. They are separate from decision accuracy and are never fed back to the agent or the solver. A correct selection does not prove a correct extraction (another requirement can be inactive for the decision), and an incorrect selection is not always an extraction error, so the app does not attribute decisions to extraction automatically.

**Failure policy.** An invalid structured output is a model failure. A syntactically valid but semantically wrong interpretation is a measured result. A valid interpretation without an eligible flight is a distinct outcome and not a failure. Infrastructure failures are retried as before, and the usage of failed attempts is counted. A selection from an earlier turn is never reused as the selection of the current turn.

**What this changes.** Hybrid architectures encode domain knowledge in production code, and they change the division of responsibility between the model and the software. They use different prompts, a different tool exposure (the model has no tools) and a different response generation. A deterministic solver cannot recover a requirement that the model failed to extract: it can only act on what it receives.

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

### Scored and unscored resource accounting

Production strategies process **every** turn of a scenario. The two controls start every scored turn in a fresh session and **skip the unscored (chat) turns on purpose**. A total over the whole conversation therefore compares different amounts of work. A real medium-length retention benchmark showed it: the five strategies executed 15 turns each, the two controls 11.

Every run records the turn counts (planned, executed, executed scored, executed unscored, skipped, and of the skipped ones how many a control skipped on purpose and how many the run never reached) and the resource use for three views: **all executed turns**, **scored turns only** and **unscored turns only**. For each view: input, reported cached, output, thinking and total tokens, model requests, tool calls, `searchFlights` calls, cumulative model latency and the estimated cost with its completeness flag.

Rules:

- A turn is **executed** when at least one attempt was made. A skipped turn is not an executed turn with zero cost. It is in no total, and a control's "unscored turns" view is empty (a dash), not zero.
- **Overhead belongs to the turn that triggered it.** A state extraction or summary request made before a scored turn counts as scored work, and one made before a chat turn counts as unscored work. Retries and failed attempts count for their turn.
- The three views use the missing-metadata and incomplete-cost rules above: unknown stays null, a cost with unpriced requests is a lower bound and says so, and no unknown cost is replaced by zero. Full conversation = scored + unscored, and equals the totals of the earlier phases.
- Efficiency: total conversation tokens, scored-turn tokens, unscored-turn tokens, total and scored-turn cost, and tokens and cost **per correct decision** over the full conversation and over the scored turns. Each is unavailable when there is no correct decision or the total is unknown.

**What the scored-turn view does not do.** It does not isolate the cost of decision making. Unscored turns still shape the context of later scored requests: a full history carries them, a summary and an extracted state are built from them, and the overhead before a scored turn can depend on what was said in the chat turns before it. A strategy that is cheap on scored turns only may be paying in the unscored ones. The UI and the exports say so.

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

- Prices are list prices per million tokens, entered by hand or taken from a preset that records its model, tier, prices, effective dates, source, verification date and a stable ID (`gemini-3.5-flash-lite`: input $0.30, cached input $0.03, output including thinking $2.50, Standard tier, paid, text input, read 2026-12-29 at <https://ai.google.dev/gemini-api/docs/pricing>). `gemini-3.8-flash` has two schedules: $0.75 / $0.075 / $3.75 through 2026-12-31 and $1.50 / $0.15 / $7.50 from 2027-01-01 (input / cached input / output including thinking, <https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash>, read 2026-12-29). Prices change. Each model is priced with its own prices. The prices are frozen when the benchmark starts and stored in the result.
- A cost is an estimate, never a bill. Cache storage fees are not modelled.
- A missing token category never discards the known ones. A request without a prompt count is unpriced and counted. A missing output count is derived from `totalTokenCount` when that is consistent, otherwise not priced. Thinking is derived from the remainder of the total or not priced. Never invented.
- A cost is shown with "≥" when a category was unavailable (a lower bound) and "~" when part of it rests on an assumption (a prompt priced as uncached, a count derived from the total).
- A spend limit stops the benchmark before the next request. One request that is already in flight can exceed it. If the spend can no longer be estimated (a response without usage, or a request that timed out) the benchmark stops instead of continuing blindly. A spend limit without prices refuses to start. A spend limit uses the schedule that applies on the start date (or the prices typed in by hand), never a historical or future schedule chosen for a comparison, and it refuses to start when a model has no such prices.

## Experimental reproducibility

An export records: application version, export schema version, scenario and dataset versions, the dataset fingerprint, whether model comparison was enabled, the active models, the requested model ID and the returned model version of each request, the architecture and the experimental cell of each run, the hashes of the hybrid extraction prompts and schema and the solver version, configured generation settings (a missing setting is a provider default, not a recorded value), strategy settings, system prompt variant, version and hash, tool declaration version and hash, hashes of the summarization and extraction instructions and of the state schema, the search ordering policy and the seed of every repetition, the order policy and its seed, the planned and actual order of runs with timestamps, retry counts, errors, completion status, the pricing configuration, the cache interpretation policy, and whether snapshots are included.

- Search results are shuffled with a seed derived from the base seed and the repetition. All conditions of a repetition share one permutation, different repetitions get different ones, and the dataset order can be selected to reproduce earlier behaviour.
- Order can be fixed, seeded random, or counterbalanced (a Williams balanced Latin square). Counterbalancing balances position and first-order carry-over only when the number of repetitions is a multiple of the number of rotations. The result says when it is not.
- The model is not made deterministic. Temperature, seed and thinking use provider defaults unless set. Repetitions are the way to see variation.
- The dataset uses trigonometric functions for flight times. ECMAScript lets engines differ in the last digit. The fingerprint is in every export and a test pins it. It has been checked on one engine (V8).
- Hashes are 53-bit fingerprints for comparing files. They are not security primitives.
- **Source revision.** Exports carry the application version, the **git commit SHA**, whether the working tree had uncommitted changes (`workingTreeDirty`), whether the clone was shallow, and the installed **Google Gen AI SDK version**. They are captured at build time by `scripts/build-info.mjs` (an npm `pre` script of `start`, `build`, `test` and `watch`), written to `src/app/shared/build-info.generated.ts`, which is ignored by git, so building never leaves a tracked change. The script is plain Node, uses only local `git` commands (no network), and works on Windows, Linux and macOS. When something cannot be obtained (git is not installed, the project was downloaded as a ZIP, the project sits inside a different repository, the repository has no commit, `node_modules` is missing) the value is the explicit string `unavailable`, and the build still succeeds. If the generated file is missing altogether (for instance `ng build` was run directly), `tsconfig.json` `paths` falls back to a file in which every value is `unavailable`. A static deployment carries whatever was captured when it was built. No absolute path, remote, author, e-mail address or environment value is ever recorded. A result with `workingTreeDirty: true` was produced by code that is not in the recorded commit: for a published result, commit first.

## Limitations of the conclusions

- Only the tested models, configurations and domain. One dataset, three scenarios. No claim about other models, other providers or other domains, and a comparison of two models describes those two models under the tested settings.
- Strategy settings (window 2, summary every 3 turns keeping 2) are single, untuned values. The summarizer and the extractor are the same small model as the agent.
- Context length is not an isolated variable. Strategies change the amount, the content, the representation and the author of the context together. Only "Same task, more context" isolates length, and its decision is self-contained.
- Decisions of one conversation are not independent samples. The replication unit is the run. Use many repetitions, and report run-level spread. The lab shows a spread only for two or more complete runs and offers no significance test.
- Accuracy is measured by tool call. Strategies that remember their selection and strategies that do not may skip or repeat the call at different rates. The selection diagnostics show it. Read the verdict distribution next to accuracy.
- The distractor itineraries are conditioned on the answers, and flight IDs have a visible shape.
- Latency is the sum of request latencies on a shared network and service. It is not a controlled measurement.
- Cost depends on provider caching that the experimenter cannot control.
- The scenarios are fictional and tidy. Real tools are noisier.
- The counterfactual classes describe the **task**, not the model. Strong dependence means that a memoryless agent cannot be right by construction. It does not show that a correct answer used memory. Weak and independent decisions can be answered correctly without any retention. Arbitrary subsets of retained requirements are not enumerated (single requirements, defined groups, qualifying pairs and the full set are), so a dependence that only appears for three requirements together is seen only through the full-set test.
- Scored-turn accounting is a view, not an isolation of decision cost (see above). Controls and strategies still do different amounts of work per scored turn.
- Hard constraint satisfaction says how often a mandatory requirement was respected, not how good the choice was. A condition can have a high rate and a low optimal rate, and the reverse is impossible by construction.
- The Structured State ablation changes one channel in one model with one extraction prompt. It is not evidence about structured memory in general.
- A result from a build with workingTreeDirty: true cannot be reproduced from its recorded commit.
- A fresh run does not guarantee a cold provider cache. Models can share nothing and still be affected by the order of the runs, and tokenization, provider defaults (such as the default thinking level) and the reported usage can differ between models.
- Lower token consumption does not guarantee lower cost: the price per token differs between models and between token categories, and between price schedules.
- A hybrid architecture is a different system, not a context strategy with less context. Its result mixes the model's interpretation with the quality of a hand-written solver. The solver cannot recover what the model failed to extract, its default objective and tie-breaks are design decisions, and a comparison with the strategies compares architectures.
- Model comparison uses shared generation settings. That is fair in the sense of identical requests and is not necessarily the best setting of each model.
