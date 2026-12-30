# Methodology

This document explains what the lab measures, how it scores, and what its numbers do and do not mean. It is written for developers who want to reproduce or extend the experiments. [EXPERIMENTS.md](EXPERIMENTS.md) describes the protocols, the [README](../README.md) is the overview and [CONTRIBUTING.md](../CONTRIBUTING.md) explains how to extend the lab.

**Contents.** [Research questions](#research-questions) · [Context strategies](#context-strategies) · [Reference conditions](#reference-conditions) · [Interference versus retention](#interference-versus-retention) · [Ground truth design](#ground-truth-design) · [Ground-truth isolation](#ground-truth-isolation) · [Definition of correctness](#definition-of-correctness) · [Memory dependence](#memory-dependent-turns) · [Optional model comparison](#optional-model-comparison) · [Hybrid decision architectures](#hybrid-decision-architectures) · [Provider caching](#provider-caching-limitations) · [Token accounting](#token-accounting-conventions) · [Failure policy](#failure-policy) · [Cost estimation and pricing](#cost-estimation-and-pricing) · [Reproducibility](#experimental-reproducibility) · [Comparability across versions](#comparability-across-versions) · [Limitations](#limitations-of-the-conclusions) · [Implementation notes](#implementation-notes)

## Research questions

The lab compares ways to manage the context of an AI agent over a multi-turn conversation. It asks two separate questions.

1. **Interference and resource use.** When a conversation grows, does obsolete material (old requirements, old tool results) make decisions worse, and what does each strategy cost in tokens, requests, latency and money?
2. **Retention.** When an early requirement must still be applied many turns later, does the agent still apply it?

The two questions need different scenarios, and the lab keeps them apart. A scenario that restates every requirement in every message can measure the first and cannot measure the second.

Two optional extensions add questions of their own. They are **off by default and independent of each other**, and the default benchmark is still a single model with context strategies.

3. **Model capability** (optional model comparison). How does the capability of the model change the effectiveness of a context strategy, and does a more capable model make up for inefficient context management?
4. **Division of responsibility** (optional hybrid architectures). Does moving the deterministic business logic (search, filtering, optimisation, selection) out of the model change decision accuracy, reliability, latency and resource use, and does extracting requirements incrementally behave differently from rebuilding them from the whole conversation?

A benchmark has exactly one active model by default. Model comparison and hybrid architectures only add cells to the same experiment: with both off, the design is a single model and context strategies.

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

## Ground-truth isolation

Expected flights, expected constraints, counterfactual classes, scores and scenario metadata exist only in the evaluation layer (`src/app/evaluation/`), the scenario fixtures (`src/app/scenarios/`) and the exported results. A model request contains the user prompts, the base system prompt, the tool declarations, tool results, and whatever a strategy adds (a summary, a state block, a restatement for the informed reference).

- `agent/leakage.spec.ts` scans every model-facing text for flight IDs, expected answers, scenario entities and benchmark vocabulary: both system prompt variants, the tool declarations and their parameter schemas, the summarization and extraction instructions, the state schemas, the text that strategies add, the prompts, the reference prompts and the filler. It cannot prove the absence of every hint.
- Structured state and the hybrid architectures never see the expected state. The evaluator compares the extracted state with the expected requirements afterwards, only to report mismatches, and never corrects the state.
- The hybrid architectures decide whether a message asks for a flight themselves (`selectionRequested`). The scenario's `scored` flag, its labels and its expectations are never used for that, or for anything else the agent does.
- Mock models and fixtures are used by tests only. No test calls a real model.
- Exports **contain** the expected answers. Do not paste an export into an agent prompt.

## Definition of correctness

The evaluation engine (`src/app/evaluation/`, plain TypeScript, no LLM judge) judges a turn by the flight ID of a **successful `selectFlight` call during that turn**. A selection made in an earlier turn never counts, so a stale selection cannot pass as a new decision. When several calls succeed in one turn, the last one counts. The set of optimal flights is computed from the dataset, and when several flights tie, all of them are correct.

- **Hard constraints:** origin, destination, date, earliest and latest departure, latest arrival, maximum price, cabin, required layover airport, excluded airports, countries and airlines, minimum and maximum layover, maximum stops, direct only, checked baggage.
- **Objectives:** cheapest, shortest, latest departure, longest layover. Mandatory constraints and objectives are separate.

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

**Pricing.** Each active model has its own prices, resolved independently (see [Cost estimation and pricing](#cost-estimation-and-pricing)). A model with a verified preset uses it automatically, a model without one needs prices entered by hand, and one model's prices are never applied to another. The prices are frozen when the benchmark starts. Thinking tokens are billed at the output price and reported apart from output tokens, and cached tokens are a subset of the prompt tokens, so neither is counted twice.

**Comparisons and ranking.** Two perspectives are offered, and no single ranking mixes them: compare strategies and architectures _within_ a model, and compare models _for the same condition_. Only complete runs enter the comparison, all-run reliability stays separate, and controls stay apart from the production conditions. Token counts of different models come from different tokenizers, so they are not directly interchangeable, and a model that uses fewer tokens does not necessarily cost less.

## Hybrid decision architectures

Two optional architectures change **who decides**. They are not context strategies, they do not change Strategies A to E, and they are available with one model or with several. Their comparison with the strategies is an **architectural comparison, not a context-length ablation**.

Per ordinary turn (scored or not):

1. **One model request** interprets the requirement. The model returns the complete active travel requirements as schema-constrained JSON, plus two per-turn fields: `selectionRequested` (the model's reading of whether the message asks for a flight) and `currentSearchOnly` (the requirements that the message limits to the current search). The scenario's scored flag, its labels and its expectations are never used.
2. **Strict validation.** A missing field, a wrong type, a malformed time or date or an unknown enum value makes the output unusable. That is a model failure (`invalid-structured-output`). It is not retried, not repaired and not corrected with ground truth, and the turn is rolled back like every other model failure. (Strategy E's parser is lenient and turns a malformed value into null. The hybrids do not guess.)
3. **Deterministic decision** in TypeScript (`agent/hybrid/solver.ts`, `decision.ts`), identical in both architectures. If `selectionRequested` is false nothing is searched. Otherwise `searchFlights` runs through the local tool (respecting the active dataset profile and the result order), every constraint is applied, the eligible flights are ranked by the extracted objective, and the best flight is selected through the same `selectFlight` tool that the LLM agent uses. If nothing is eligible, nothing is selected, and no constraint is relaxed. The extracted requirements are never corrected. If the route is incomplete or the airport is unknown, nothing is searched and the answer says why.
4. **A deterministic reply**, written by code, from the real outcome: selected (with the flight that was selected), no eligible flight, no selection requested, or an explanation of why no search was possible. It contains no summary of the active requirements (that would be a second memory channel), and no further model request is made. An invalid extraction produces no reply: the turn fails.

**Ranking and ties.** Objectives: cheapest (lowest price), shortest (lowest total duration), latest departure, longest layover (the layover at the required airport when there is one). When the model extracted no objective the solver uses **cheapest** and the result is flagged `objectiveDefaulted`: this is a documented design decision in production code, not ground truth. Ties are broken by lower price, shorter duration and flight ID in ascending order, so the search order, including the seeded shuffle, never changes the answer.

#### Deterministic solver independence

The solver and the decision code import nothing from the evaluation layer or the scenarios, and they never see expected requirements, expected flights, counterfactual classes, scoring metadata or the `scored` flag. The evaluator has its own, separately written implementation of the same domain rules, so judging a decision never reuses the code that made it. A test reads the sources and enforces the import boundary. Tests also check the solver against hand-built flights and, with the extraction taken from the ground truth, against the evaluator on every scenario and every dataset profile. That comparison lives in the tests. Production code does not know it.

**What the model sees.**

- _F. Full history + deterministic selection_: the earlier conversation rendered as text (`User:` and `Assistant:` lines: the user's messages and the previous deterministic replies) and the latest message. The requirements are rebuilt from the conversation each turn. The previous extraction output, any flight list and any evaluation metadata are never passed on. **Injected context** (controlled context length experiments) is rendered when it is user or assistant text. Injected **tool calls and tool output are not rendered**, because they hold flight lists, which the model must never receive. This differs from Strategy A, which sends the injected tool output.
- _G. Incremental state + deterministic selection_: the previous extracted state and the latest message, laid out exactly as Strategy E lays them out, with Strategy E's extraction instruction followed by the common rules. No conversation, no previous reply, no hidden history. The carried state is the validated state without the per-turn fields, plus the pending list of search-limited requirements (see above). **Injected context is not seen at all**, because the architecture has no history channel. In the controlled context scenario, G therefore has no filler to be disturbed by.
- Both extractions share the common rules: the shared task defaults (the route and the date that the base system prompt gives Steve), tolerance versus requirement, requirement scope, and the meaning of `selectionRequested`. How they differ from Strategy E is listed [below](#how-the-hybrid-extraction-differs-from-strategy-e).

#### How the hybrid extraction differs from Strategy E

Strategy E is unchanged. The hybrid architectures reuse its schema and, for G, its instruction as they are, and add to them. The differences are deliberate, and they are recorded in every export (extraction version `1.1.0` and the hashes of both instructions and the schema).

| | Strategy E (Structured state) | Hybrid extraction (F and G) |
| --- | --- | --- |
| Schema | `TRAVEL_STATE_SCHEMA` | The same, plus two required per-turn fields: `selectionRequested` and `currentSearchOnly` |
| Instruction | Update the previous state with the latest message | G: Strategy E's instruction, unchanged, followed by the common rules and one rule about search-limited requirements. F: its own instruction (rebuild the requirements from the whole conversation), the common rules and one rule about earlier searches |
| Validation | Lenient. Wrong types become null. Only unusable JSON fails | Strict. A missing field, a wrong type, a malformed time or date, an unknown enum value or an unknown field name is `invalid-structured-output`: not repaired, not retried, the turn is rolled back |
| Carried state | The extracted state | G: the extracted state without the per-turn fields, plus the list of search-limited requirements that no search has applied yet (below). F: nothing |
| What happens next | The main agent answers with tools, in several requests | Code searches, filters, ranks and selects, and writes the reply. One model request per turn |
| Previous assistant answer | Visible to the main agent unless the ablation setting is off | G: never. F: the earlier deterministic replies, as conversation text |
| Requirement scope | Not represented. The model decides what it copies | `currentSearchOnly` names the limited fields. G enforces the expiry in code. F relies on the instruction |

#### Requirement scope and expiry

A requirement has one of three scopes, and the extraction rules say so in general terms, with no scenario wording:

| Scope | Meaning | Ends |
| --- | --- | --- |
| Persistent | Stated without a limit. | When the user cancels, drops or replaces it. |
| Limited to the current search | The user says it applies only to this search, request or time. | By itself, after the search it was stated for. |
| Active until revoked | Called temporary, or "for now", without being tied to one search. | When the user lifts it. |

A new value replaces the old one and has the scope the user gives it. When a limited requirement ends, the value that was active before it returns. A statement that something is acceptable is a tolerance, not a requirement, and it never cancels another requirement. Cancelling ends a requirement whatever its scope.

Version 1.0.0 of the extraction said that a requirement the user calls temporary stays active until the user lifts it. That is wrong for a requirement limited to one search ("this search only"), which should expire without being revoked. Version 1.1.0 corrects the rules, and it changes how much can be enforced:

- **The state cannot express scope.** `TravelState` holds only current values. A prompt that says "this ends after the search" cannot make a snapshot of values forget one, so a prompt alone guarantees nothing. Strategy E's state is exactly this snapshot, and Strategy E is deliberately unchanged: whether it drops a search-limited requirement depends on the model, and the lab does not enforce it.
- **G enforces expiry in code.** The model reports `currentSearchOnly`, the fields that the latest message limits to the current search. The architecture keeps those fields as pending, together with the value each had before. After a turn in which the requirements were applied to a real search result (outcomes `selected`, `no-eligible-candidate`, `selection-rejected`), every pending field returns to its earlier value and the carried state no longer holds the limited value. If no search ran (incomplete route, unknown airport, search error, no selection requested, invalid output) nothing expires. If a later message replaces or cancels a pending field without limiting it again, the field stops being pending and the new value stands. The model decides which fields are limited. Code only carries out that decision, never infers it, and uses no scenario information. The pending list is part of the architecture's saved state, restored when a turn fails, and shown in the inspector (`currentSearchOnly`, `expiredFields`). It is derived from the model's own output and is not a channel for anything else.
- **F relies on the instruction.** F rebuilds the requirements from the conversation each turn and carries nothing. Its instruction tells the model that a limited requirement is no longer active once an earlier answer shows that a search took place after it. Whether the model follows that is measured, not guaranteed.
- **Granularity.** Expiry works per field. A list-valued field (for example excluded countries) returns to its earlier list as a whole.
- **Evaluation is unchanged.** The extraction diagnostics compare the requirements that the decision used with the expected ones, so a limited requirement is expected while its search runs and must be gone afterwards.

#### Selection intent

For every turn the model returns `selectionRequested`: its own reading of whether the message asks for a flight, or changes a requirement so that the choice must be made again. The scenario's scored flag is never used for it. After the decision, the evaluation layer compares the model's answer with the scenario's expectation and reports it as a separate diagnostic (correct, a missed request, a spurious request). It is not a part of decision accuracy. A missed request on a scored turn produces no selection and therefore a missing selection. A spurious request on an unscored turn performs a real search and a real selection that nobody scores, and it changes the selection that stands for the following turns. A selection of an earlier turn is never reused as the selection of the current one.

#### Decision outcomes

Every hybrid turn has exactly one outcome, recorded in the inspector and in the exports (`hybrid.outcome`, with the facts in `hybrid.outcomeDetail`). Different situations never share a name:

| Outcome | What happened | Search ran | Detail |
| --- | --- | --- | --- |
| `selected` | An eligible flight was found and the selection tool accepted it. | yes | the flight |
| `no-eligible-candidate` | The search ran and returned flights, or none, and no flight satisfies every requirement. Nothing is relaxed. | yes | counts per violated constraint |
| `incomplete-route` | Origin, destination or date was not extracted. Nothing is assumed. | no | the missing fields |
| `unknown-airport` | The extracted origin or destination is not an airport of the database. | no | the field and the value |
| `search-error` | The search tool returned an error. No requirement was applied to any flight. | attempted | the error |
| `selection-rejected` | An eligible flight was chosen and the selection tool rejected it. This is not "no eligible flight". | yes | the flight and the error |
| `not-requested` | The model reported that the message does not ask for a flight. | no | |
| `invalid-output` | The extraction was unusable. A model failure, not a decision. The turn is rolled back. | no | the reason |

These are diagnostics. The primary evaluation does not change: the evaluator reads the selection from the same `selectFlight` path as for the LLM agent, so decision accuracy, hard constraint satisfaction, failure accounting and the ground-truth evaluator are defined exactly as before. Outcome names are not a verdict.
#### Measurement

A hybrid turn has one model request, recorded like every other request with its `usageMetadata` (purpose `state-extraction`), so tokens, requests and costs of all turns are counted, split into full conversation, scored and unscored turns as before. The deterministic search, filtering, ranking and selection are **local operations**: they appear as `hybrid.localOperations` with their own timings, they are not model function calls (the tool-call column stays at zero and no function call is fabricated), and their time is never added to model latency. The turn inspector shows the exact extraction input, the raw output, the validated requirements, the previous state (G), the objective, whether a selection was requested, the number of candidates and eligible candidates, the selected flight, the explanation, the model latency, the local computation time and the end-to-end turn time.

#### Extraction diagnostics

The extraction diagnostics are computed by the evaluation layer after the decision, from the extracted requirements and the expected ones: requirements that are missing, obsolete requirements that were retained, wrong values, unexpected additional requirements, a wrong objective and a wrong selection intent. They are separate from decision accuracy and are never fed back to the agent or the solver. A correct selection does not prove a correct extraction (another requirement can be inactive for the decision), and an incorrect selection is not always an extraction error, so the app does not attribute decisions to extraction automatically.

#### Failure policy of hybrid turns

An invalid structured output is a model failure. A syntactically valid but semantically wrong interpretation is a measured result. A valid interpretation without an eligible flight is a distinct outcome and not a failure. Infrastructure failures are retried as before, and the usage of failed attempts is counted. A selection from an earlier turn is never reused as the selection of the current turn.

#### What this comparison can and cannot show

**What this changes.** Hybrid architectures encode domain knowledge in production code, and they change the division of responsibility between the model and the software. They use different prompts, a different tool exposure (the model has no tools) and a different response generation. A deterministic solver cannot recover a requirement that the model failed to extract: it can only act on what it receives.

Comparing a hybrid architecture with a tool-using agent therefore changes several things at once: who searches, filters and selects, the prompts and what the model is asked to produce, the tool exposure (the hybrids give the model no tools), the way the answer is written (by code, not by the model), the number of model requests per turn (one, against several), and, for the incremental architecture, the expiry of search-limited requirements. The difference between the two cannot be attributed to deterministic selection alone, and the lab does not claim it. The closest pairs (A against F, E against G) feed the model the same kind of information, and they still differ in all of the above.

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

## Cost estimation and pricing

A cost is an **estimate from list prices**, never a bill. Cache storage fees are not modelled, and free-tier use still has an underlying inference cost, so the estimate always uses paid list prices.

**Prices and presets.** Prices are USD per million tokens: uncached input, cached input, output (which includes thinking tokens, because Gemini bills them at the output price), and optionally a separate thinking price. A preset records its model, tier, prices, effective dates (UTC calendar dates, both ends inclusive), source URL, verification date and a stable ID. Presets exist only where the official page was checked (Standard tier, paid, text input, read 2026-12-29):

| Model | Schedule | Uncached input | Cached input | Output (incl. thinking) | Source |
| --- | --- | --- | --- | --- | --- |
| `gemini-3.5-flash-lite` | current | 0.30 | 0.03 | 2.50 | <https://ai.google.dev/gemini-api/docs/pricing> |
| `gemini-3.1-flash-lite` | current | 0.25 | 0.025 | 1.50 | <https://ai.google.dev/gemini-api/docs/pricing> |
| `gemini-3.8-flash` | through 2026-12-31 | 0.75 | 0.075 | 3.75 | <https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash> |
| `gemini-3.8-flash` | from 2027-01-01 | 1.50 | 0.15 | 7.50 | <https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash> |

The Gemini 3.8 Flash page does not name a time zone, so the app compares UTC calendar dates. `gemini-3.6-flash` is offered as a model but has no verified preset. Prices change: check the source before quoting a cost.

**Automatic pricing.** Every active model starts on automatic pricing: its estimate uses the preset that applies on the start date, with no click needed, in a single-model benchmark and in a comparison alike. The setup states the source and the effective dates. The choice belongs to the model: switching the header model restores that model's own choice, and models that are not active get nothing. A model without an applicable verified preset has no estimate until prices are entered by hand. The monetary spend limit is never enabled automatically. The user can instead select one preset schedule explicitly (a historical or a future one, for a reproducible comparison), enter prices by hand, or turn the estimate off. An explicit choice is kept, and nothing restores prices that the user turned off or cleared. The prices are re-resolved when the benchmark starts, so a setup that stayed open across a schedule change (for example 2027-01-01) uses the schedule that applies then. An explicitly selected schedule is not changed, and the estimate is labelled when it differs from the schedule of the start date.

**Manual prices.** A manual price category is either missing or a number. An empty input is **missing, never zero**. A typed 0 is an explicit zero price. The three required categories (uncached input, cached input, output) must all have a value before manual prices count as complete. Incomplete manual prices produce **no cost estimate** (shown as unknown, never as a figure computed with zeros), and the setup names the model and the missing categories. The optional thinking price keeps its meaning: empty means thinking tokens are billed at the output price. Editing a preset by hand starts from a copy of its prices, so the other categories keep real values.

**Frozen at the start.** The prices a benchmark uses are stored in its result (`pricingPlan`) when it starts. A completed result never recalculates its costs, and changing the setup afterwards cannot change it. An estimate that uses a schedule other than the one that applies on the start date is labelled.

**Estimating a request.**

- A missing token category never discards the known ones. A request without a prompt count is unpriced and counted. A missing output count is derived from `totalTokenCount` when that is consistent, otherwise not priced. Thinking is derived from the remainder of the total or not priced. Never invented.
- A cost is shown with "≥" when a category was unavailable (a lower bound) and "~" when part of it rests on an assumption (a prompt priced as uncached, a count derived from the total). Never read a cost with either mark as a total.

**Spend limit.** The limit stops the benchmark before the next request. One request that is already in flight can exceed it. If the spend can no longer be estimated (a response without usage, or a request that timed out), the benchmark stops instead of continuing blindly. It is a real-money guard and is stricter than the estimate:

- A model with a verified preset that applies on the start date is limited with **that** preset, whatever the estimate uses: a historical or future comparison schedule, edited prices and incomplete prices do not change the limit.
- A model without one is limited with prices the user entered, which must be complete, and the result labels them as **user-provided**.
- When a spend limit is set, the benchmark does not start if an active model has no prices for the limit: an unverified model with missing or incomplete prices, or any model whose estimate the user turned off (turning it off removes the prices of the limit as well). The message names the model and the missing categories. Every active model is checked on its own.
## Experimental reproducibility

An export records: application version, export schema version, scenario and dataset versions, the dataset fingerprint, whether model comparison was enabled, the active models, the requested model ID and the returned model version of each request, the architecture and the experimental cell of each run, the hashes of the hybrid extraction prompts and schema and the solver version, configured generation settings (a missing setting is a provider default, not a recorded value), strategy settings, system prompt variant, version and hash, tool declaration version and hash, hashes of the summarization and extraction instructions and of the state schema, the search ordering policy and the seed of every repetition, the order policy and its seed, the planned and actual order of runs with timestamps, retry counts, errors, completion status, the pricing configuration, the cache interpretation policy, and whether snapshots are included.

- Search results are shuffled with a seed derived from the base seed and the repetition. All conditions of a repetition share one permutation, different repetitions get different ones, and the dataset order can be selected to reproduce earlier behaviour.
- Order can be fixed, seeded random, or counterbalanced (a Williams balanced Latin square, see below). Counterbalancing balances position and first-order carry-over only when the number of repetitions is a multiple of the number of rotations. The result says when it is not.
- The model is not made deterministic. Temperature, seed and thinking use provider defaults unless set. Repetitions are the way to see variation.
- The dataset uses trigonometric functions for flight times. ECMAScript lets engines differ in the last digit. The fingerprint is in every export and a test pins it. It has been checked on one engine (V8).
- Hashes are 53-bit fingerprints for comparing files. They are not security primitives.
- **Source revision.** Exports carry the application version, the **git commit SHA**, whether the working tree had uncommitted changes (`workingTreeDirty`), whether the clone was shallow, and the installed **Google Gen AI SDK version**. They are captured at build time by `scripts/build-info.mjs` (an npm `pre` script of `start`, `build`, `test` and `watch`), written to `src/app/shared/build-info.generated.ts`, which is ignored by git, so building never leaves a tracked change. The script is plain Node, uses only local `git` commands (no network), and works on Windows, Linux and macOS. When something cannot be obtained (git is not installed, the project was downloaded as a ZIP, the project sits inside a different repository, the repository has no commit, `node_modules` is missing) the value is the explicit string `unavailable`, and the build still succeeds. If the generated file is missing altogether (for instance `ng build` was run directly), `tsconfig.json` `paths` falls back to a file in which every value is `unavailable`. A static deployment carries whatever was captured when it was built. No absolute path, remote, author, e-mail address or environment value is ever recorded. A result with `workingTreeDirty: true` was produced by code that is not in the recorded commit: for a published result, commit first.

### Counterbalancing

Runs are sequential, and provider caching is shared, so the position of a run can influence its cached share, cost and latency. The default **counterbalanced** order uses a Williams balanced Latin square: each experimental cell takes each position equally often and follows each other cell equally often. The square works over the **active experimental cells**, that is, active models x selected conditions (the two Structured State configurations, the controls and the hybrid architectures count as conditions). With *n* cells it has *n* rows when *n* is even and *2n* when *n* is odd, and one complete balanced block needs a number of repetitions that is a multiple of that number of rotations. The number therefore depends on what is selected: five strategies and two controls with one model give 7 conditions and need 14 repetitions per block, a pair of conditions with one model needs 2, and two models with three conditions (six cells) need 6. The run panel shows the rotations of the current selection and says when the planned repetitions do not complete a block. An incomplete block is allowed for a pilot and is labelled. A fixed or seeded random order is an alternative, and it is not balanced.

## Comparability across versions

Do not compare numbers produced before and after a change in the table without saying so. Every export records the versions and hashes that identify the code that made it (the application version, the export schema version, the scenario and dataset versions, the dataset fingerprint, the system prompt version and hash, the tool declaration version and hash, the instruction and schema hashes, the hybrid extraction, solver, decision and response versions). A change that affects what is sent to a model, what is scored or how it is counted bumps the matching version, and is described here.

| Change | Version | Effect on comparisons |
| --- | --- | --- |
| Base system prompt: no requirement list, a fresh `selectFlight` call on every request for a flight | 2.0.0 | Changes how often Steve restates requirements and selects. Affects accuracy and the missing-selection rate. |
| Tool declarations: no example flight ID | 2.0.0 | Removes a prior toward one flight. |
| Dataset: extras of the main route regenerated, one handcrafted flight moved | 3.0.0 | The small profile and the other routes are identical. The medium and large extras kept their IDs and changed their contents. |
| Search order | benchmark default is a seeded shuffle | The original flights are no longer always first. "Dataset order" reproduces the earlier behaviour. |
| Structured state extraction prompt | no scenario entities or mappings | Earlier results of that strategy used a prompt with scenario hints. |
| Tool pruning | keeps assistant text next to a function call | Earlier pruning results used less context. |
| Controlled context filler | 2.0.0 | Neutral text. The earlier filler told the model it would not select. |
| Failure policy, cache metrics, accuracy | export schema 2 | Only complete runs are ranked, a model failure ends the run and counts as incorrect, "cached %" is cached over all known input. |
| Accounting, hard constraint satisfaction, memory classification, ablation | export schema 3 | Additive. With default settings the context of every strategy is byte-identical to schema 2 (pinned by a hash test). |
| Experimental cell, model comparison, hybrid architectures, per-model pricing | export schema 4 | `cellId` replaces `configId` as the grouping key. |
| Hybrid extraction: requirement scope (`currentSearchOnly`, search-limited expiry in G, corrected rules) | extraction 1.1.0 | The schema and both instructions changed, so **hybrid results from extraction 1.0.0 are not comparable**, above all on scenarios with a requirement limited to one search. Strategies and controls are unaffected. |
| Hybrid decision outcomes and replies | decision 1.1.0, response format 1.1.0, export schema 5 | The outcome `no-eligible` is split into five outcomes (see above). Only a rejected selection has a new reply text, which F reads on later turns. No metric changed. |
| Automatic pricing, validation of manual prices, spend limit by the applicable preset | export schema 5 | Estimates of a model with a verified preset no longer depend on a click. A model whose manual prices were incomplete no longer gets zeros in the other categories. A spend limit of a model with a verified preset never uses edited prices. Earlier stored results are not recalculated. |

Defaults that also matter when you compare: counterbalanced order, 300 requests, 2,000,000 tokens and a 120 second timeout, with the spend limit off. Unchanged since the first release: the conference scenario (1.0.0), the original 16 flights, the evaluator's rules and the pricing presets.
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
- The first failed turn ends a run, so the late turns of an unreliable condition are not measured.
- The model ID is a floating alias: the provider can change the model behind it. The returned model version is recorded when the provider reports one.
- The thought-signature placeholder that the app uses for injected function calls (controlled context scenario) is documented by Google for client-executed calls, and it was not exercised against the real API in this project.
- Search-limited requirements expire per field and only when the model reports them, and only the incremental hybrid architecture enforces the expiry. Strategy E and the full-history architecture depend on the model's own reading.
- The extraction diagnostics, the selection and claim diagnostics and the outcome names are tools for reading transcripts. They are heuristics or labels, and none of them is a metric of decision quality.

## Implementation notes

How the code is organised, for readers who want to connect the measurements to the source.

```
src/app/
  agent/         Plain TypeScript, no Angular. The agent, tools, flight data, context strategies.
    strategies/  One file per context strategy, plus a registry.
    flights/     Airports, the flight model, dataset (generator, handcrafted, validator, guard) and tools.
    hybrid/      The optional hybrid architectures: extraction schema and prompts, the deterministic solver, the shared decision, the agent shell.
  evaluation/    Plain TypeScript. Constraints, objectives, scoring, selection and claim diagnostics.
  scenarios/     Benchmark scenarios as editable fixtures.
  benchmark/     Plain TypeScript. Runner, ordering, metrics, pricing, aggregation, export, a mock model.
  state/         Angular signals that mirror the agent and the benchmark.
  header/ chat/ inspector/ benchmark-ui/ api-key-dialog/ shared/    UI components
```

The core (agent, strategies, evaluation, scenarios, benchmark) does not import Angular. The UI presents and orchestrates. The application is a static site with no backend.

**The agent turn.** On every user message the agent (`agent/agent.ts`) appends the message to `ConversationHistory`, which strategies never modify, and lets the strategy prepare the turn (summarization and structured state spend their overhead requests here, once per turn). It builds the effective context with the strategy and a report of what was kept, dropped, summarized or stripped, then calls `generateContent` through `GeminiClient`, a thin wrapper around `@google/genai` that passes a timeout and an abort signal and sends only the settings that were configured. If the model asks for tools, the agent runs them, appends the results and repeats until the model answers in text. Every request is recorded: IDs, purpose, strategy, model, latency, usage, the raw `usageMetadata`, the failure kind and frozen, sanitized snapshots. A request that was refused before it was sent is not recorded. The model's content is appended to the history exactly as returned, so provider-required parts such as thought signatures are preserved. If a request fails or the loop limit is reached, the whole turn is undone (history, selection and strategy state). If the session is reset while a request is in flight, the late response is discarded. Snapshots are stored once per distinct message and shared, so a long conversation is stored in linear space. Private model reasoning is not requested. Only thinking token counts are shown.

**Tools.** Steve has three local tools (`agent/flights/flight-tools.ts`, declaration version 2.0.0): `searchFlights(origin, destination, date)` lists every itinerary of a route in the selected dataset profile, `getFlightDetails(flightId)` returns segments and baggage, and `selectFlight(flightId)` records the current recommendation (calling it again replaces it). The declarations contain no example flight ID. Tools never throw: bad input comes back as `{ "error": ... }`. `selectFlight` accepts any valid ID, also one that was never returned by a search, and the selection diagnostics report that. `maxRequestsPerTurn` (default 8) stops runaway loops and counts main requests, not strategy overhead.

**The base system prompt** (version 2.0.0) is the same for every strategy and control. It asks for a fresh `selectFlight` call whenever the speaker asks for a flight, even if the best flight is unchanged. It does not ask Steve to list the active requirements in every answer: that would make every answer a summary, which is itself a memory technique. The old behaviour is the experimental "requirement list" variant, off by default. Exports record the variant, the version and a hash of the exact text. The prompt states the default route (Gdańsk to Barcelona) and date (2027-06-12), so a memoryless agent knows them, and every scenario states them in its first turn as well.

**The flight database** is fictional and generated deterministically (dataset 3.0.0, seed 20270612). All airlines, flight numbers, times and prices are made up. A flight ID is the template ID plus the date (`F03-2027-06-12`). All times are local, all airports share one time zone and no flight crosses midnight. It has 766 itineraries across 15 destinations from Gdańsk (BCN, AMS, CDG, FCO, BER, VIE, BRU, PRG, MXP, MAD, ZRH, CPH, ARN, OSL, GRZ) and the return routes. The original 16 Gdańsk to Barcelona flights keep their IDs (`F01` to `F16`). The rest comes from a seeded generator plus a few handcrafted itineraries for the benchmark story. A validator rejects impossible schedules, negative layovers, duplicate IDs and nonsensical routes, and a test pins a fingerprint of the whole dataset. For the main route, the **dataset profile** sets how many itineraries `searchFlights` returns: small (the original 16), medium (50) or large (150). The profiles are nested and fixed for a conversation or benchmark, and other routes are identical in every profile.

| ID | Route | Airlines | Departs → arrives | Total | Layover | Cabin | Price | Checked bag |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F01 | GDN → BCN | Baltic Wing | 06:05 → 09:30 | 3h 25m | none | economy | 189 EUR | not included |
| F02 | GDN → BCN | Baltic Wing | 14:20 → 17:45 | 3h 25m | none | economy | 259 EUR | 1 x 23 kg |
| F03 | GDN → CDG → BCN | SkyNorth | 09:40 → 18:20 | 8h 40m | CDG 4h 35m | economy | 247 EUR | 1 x 23 kg |
| F04 | GDN → CDG → BCN | SkyNorth | 13:10 → 18:30 | 5h 20m | CDG 1h 15m | economy | 298 EUR | 1 x 23 kg |
| F05 | GDN → CDG → BCN | SkyNorth | 05:50 → 11:55 | 6h 05m | CDG 2h 00m | economy | 221 EUR | 1 x 23 kg |
| F06 | GDN → CRL → BCN | EuroHop | 06:30 → 22:35 | 16h 05m | CRL 12h 05m | economy | 96 EUR | not included |
| F07 | GDN → CRL → BCN | EuroHop | 10:20 → 22:35 | 12h 15m | CRL 8h 20m | economy | 118 EUR | not included |
| F08 | GDN → VIE → BCN | Danube Air | 08:50 → 15:55 | 7h 05m | VIE 3h 10m | economy | 265 EUR | 1 x 23 kg |
| F09 | GDN → VIE → BCN | Danube Air | 11:30 → 20:25 | 8h 55m | VIE 5h 00m | economy | 240 EUR | 1 x 23 kg |
| F10 | GDN → FRA → BCN | SkyNorth | 10:15 → 16:50 | 6h 35m | FRA 2h 30m | economy | 279 EUR | 1 x 23 kg |
| F11 | GDN → AMS → BCN | Baltic Wing + Pyrenees Air | 12:05 → 19:35 | 7h 30m | AMS 3h 25m | economy | 312 EUR | 1 x 23 kg |
| F12 | GDN → CDG → BCN | SkyNorth | 09:40 → 18:20 | 8h 40m | CDG 4h 35m | business | 690 EUR | 2 x 32 kg |
| F13 | GDN → CDG → BCN | SkyNorth | 12:30 → 21:35 | 9h 05m | CDG 5h 00m | business | 740 EUR | 2 x 32 kg |
| F14 | GDN → VIE → BCN | Danube Air | 08:50 → 15:55 | 7h 05m | VIE 3h 10m | business | 720 EUR | 2 x 32 kg |
| F15 | GDN → FRA → BCN | SkyNorth | 10:15 → 16:50 | 6h 35m | FRA 2h 30m | business | 810 EUR | 2 x 32 kg |
| F16 | GDN → BCN | Baltic Wing | 14:20 → 17:45 | 3h 25m | none | business | 610 EUR | 2 x 32 kg |

Economy carry-on is 1 x 8 kg and business is 2 x 8 kg.

**Search result order.** In the dataset order the original flights come first, so the winner of a Gdańsk to Barcelona decision is always near the top. Benchmarks therefore shuffle the results by default with a seeded permutation derived from the base seed, the repetition and the query. All conditions of a repetition share one permutation and different repetitions get different ones. Results are never sorted by eligibility or price. The dataset order stays available. Positional bias is reduced, not removed: flight IDs keep a stable shape.

**Extra itineraries.** A generated extra is accepted only if the answer to every protected GDN to BCN decision stays the same, and tests verify it for all profiles and all scenarios. Increasing the dataset size therefore changes the cost of finding the answer, not the answer. The protected decisions are a frozen copy (`dataset/guard-fixtures.ts`). A test fails when a scenario drifts away from the copy, which means: bump `DATASET_VERSION` and regenerate, or revert the scenario change.

**Exports.** Three levels, so a small question never needs the large file: the *summary* (`benchmark-summary.json`, `benchmark-strategies.csv`), the *detailed* export (`benchmark-detailed.json`, `benchmark-runs.csv`, `benchmark-turns.csv`) and the *diagnostic* export (`benchmark-diagnostic.ndjson`, optionally with the messages: one JSON object per line, each message stored once per run, written in pieces and never as one string). Every export records the items listed under [Experimental reproducibility](#experimental-reproducibility). CSV cells that start with `=`, `+`, `-`, `@`, a tab or a return are prefixed with an apostrophe, so a spreadsheet does not run them. Absent values are empty cells, never zeros. Exports never contain API keys, authorization headers or credentials, and files are created in the browser and downloaded: nothing is uploaded.

**Export schema versions.** The schema version is in every file. Schema 5 changes the hybrid turn diagnostics only, plus the pricing plan: the hybrid outcome `no-eligible` is split into the outcomes listed above (`selected`, `not-requested` and `invalid-output` keep their meaning), turn details gain `outcomeDetail`, `currentSearchOnly` and `expiredFields`, the turns CSV gains `hybrid_outcome_detail`, `hybrid_current_search_only` and `hybrid_expired_fields`, the config gains `incompletePricing`, and the spend price of a model with a verified preset is always that preset. Schema 4 introduced the experimental cell: `config` has `compareModels`, `comparisonModels` and `pricingByModel`, the result has `modelComparison` and `pricingPlan` (frozen per-model prices), every run, execution-order entry and summary row has `model`, `architecture` and `cellId` (`model::architecture::configId`), and summaries and the strategies CSV have one row per cell, so **group by `cellId`**. Turns carry `hybrid` and `extractionDiagnostics` (null for strategies and controls). Schema 3 added `configId` and `strategySettings` (group by `configId`: two Structured State configurations share a `strategyId`), the scored and unscored resource accounting, hard constraint satisfaction, the memory analysis and `provenance.build`. A reader of an older schema can ignore added fields. Renamed or redefined fields are listed in the `methodology.compatibility` text of each file.

**Build information.** `npm start`, `npm run build`, `npm test` and `npm run watch` first run `scripts/build-info.mjs`, which records the git commit, whether the working tree has uncommitted changes, the application version and the installed SDK version in an ignored generated file (see [Experimental reproducibility](#experimental-reproducibility)).