# Experimental protocols

Eight protocols for the lab, each with a question, a variable and the confounders to report. Protocols 1 to 5 use a single model and the context strategies. Protocols 6 to 8 use the optional model comparison and the optional hybrid architectures. Read [METHODOLOGY.md](METHODOLOGY.md) first: it defines the metrics and what they cannot show. Nothing here is a result. No protocol says which strategy should win, and no number in this file was measured for these protocols. Every setting named below is available in the Benchmark setup of the app.

| # | Protocol | Question | Needs |
| --- | --- | --- | --- |
| 1 | [Minimal smoke test](#1-minimal-smoke-test) | Does the pipeline work and what does the usage metadata look like? | one model |
| 2 | [Retention benchmark](#2-retention-benchmark) | Do strategies keep requirements stated once, long ago? | one model |
| 3 | [Context interference benchmark](#3-context-interference-benchmark) | How do strategies cope with obsolete material, and what does it cost? | one model |
| 4 | [Controlled context length benchmark](#4-controlled-context-length-benchmark) | What does neutral extra context do to a fixed decision? | one model |
| 5 | [Structured State ablation](#5-structured-state-ablation) | What does the previous assistant answer add? | one model |
| 6 | [Optional model capability comparison](#6-optional-model-capability-comparison) | Does a more capable model compensate for weaker context management? | Compare models |
| 7 | [LLM-driven versus deterministic selection](#7-llm-driven-versus-deterministic-selection) | What changes when code selects the flight? | hybrid architectures |
| 8 | [Full-history versus incremental hybrid extraction](#8-full-history-versus-incremental-hybrid-extraction) | Does incremental extraction differ from rebuilding the requirements? | hybrid architectures |

## A first, inexpensive experiment

If you only want to look around, run this before anything larger. It is a pilot, not a measurement.

1. Open **Benchmark**, keep the header model, and leave **Compare models** and the hybrid architectures off.
2. Scenario **Steve, I Already Told You That**, length **short** (5 turns, 4 scored decisions), dataset **small**.
3. Select two conditions: **Full history** and **Current message only** (the stateless control). Leave the other strategies unticked.
4. Repetitions **2**, order **counterbalanced**. Two cells need two rotations, so this is one balanced block.
5. A model with a verified price preset gets its cost estimate automatically. Set a **spend limit** of a few USD if you want a guard, and keep the default request and token limits.
6. Read the estimate in the run panel, tick the confirmation and press Start.
7. Read the result in this order: did the runs complete (reliability table), then the verdict of each condition per turn. A decision that Current message only also gets right did not need memory. A decision that it fails and Full history gets right did.

You have seen that the pipeline works and what the scenario separates. You have not ranked anything: two runs per condition is a pilot.

## Before any measurement

1. **Commit first.** The header shows `v0.5.0 · 1a2b3c4`. If it says `+dirty`, the exports record `workingTreeDirty: true`, and the result cannot be reproduced from its commit. If it says `revision unavailable`, say where the code came from.
2. **Freeze the configuration** and write it down before you run: scenario and length, dataset size, conditions and their settings, repetitions, order policy and seed, search order, system prompt variant, model, generation settings, limits. Do not change any of them between repetitions of one experiment.
3. **Keep the exports.** At least the summary JSON, the three CSV files and the detailed JSON. Keep the diagnostic file with messages for the first repetition. Exports carry the revision, the SDK version, the dataset fingerprint, the prompt and tool hashes and the exact configuration of every condition.
4. **State the unit of replication.** It is a run (one conversation). Decisions of one conversation are not independent samples. The lab shows a spread for two or more complete runs and offers no significance test.

### Pilot or measurement?

| | Exploratory pilot | Repeated measurement |
| --- | --- | --- |
| Purpose | Does it run? What do the raw metadata look like? Are the limits and prices sensible? | Estimate a quantity with its run-to-run spread. |
| Repetitions | 1 to a few. An incomplete counterbalanced block is allowed. | At least **one complete balanced block**: a multiple of the number of rotations (see below). More is better. |
| Order | Any. | Counterbalanced, with the number of repetitions a multiple of the number of rotations. The result says whether it was balanced. |
| Allowed to say | "It worked", "this was observed once", "this looks worth repeating". | A mean and spread over runs, the raw counts, the configuration, the limitations. |
| Not allowed to say | A ranking, an effect, a cause. | A claim beyond this model, dataset and scenario. A cause that the design cannot isolate. |
| Label in text and figures | **Pilot (n = 1 run per condition)** | **n = k runs per condition, balanced order** |

**Rotations.** The order is a Williams balanced Latin square over the **active experimental cells**: the selected conditions times the active models. It has as many rows (rotations) as there are cells when that number is even, and twice as many when it is odd, so the number depends on your selection. One model with seven conditions (five strategies and two controls) needs 14 repetitions for one balanced block. Eight conditions (adding the second Structured State configuration) need 8, two conditions need 2, and two models with three conditions each (six cells) need 6. The run panel shows the number for the current selection and says when the planned repetitions do not complete a block. Provider caching is shared across runs and strategies, so order matters for cached %, cost and latency.

Mixed readings are normal. Report the raw counts next to every percentage, the number of incomplete runs and the failure kinds. An incomplete run is never ranked, and is never dropped from the reliability table.

---

## 1. Minimal smoke test

- **Research question.** Does the pipeline work end to end with the real API, and what do the raw `usageMetadata` look like (is `cachedContentTokenCount` reported, is `candidatesTokenCount` ever missing)?
- **Independent variable.** None.
- **Dependent variables.** Completion of the run, the verdict of each decision, the presence or absence of each usage field, the request count, the cost estimate.
- **Controlled variables.** Everything: the default configuration.
- **Recommended configuration.** Conference speaker, short (5 turns), small dataset, **full history**, 1 repetition, the price preset that the setup selected automatically (check it), a request limit and a spend limit, "keep the messages of every request" on.
- **Comparison conditions.** None. You may add **current message only** to see the stateless baseline once.
- **Confounders.** Everything: one run is one sample of a non-deterministic model.
- **Interpretation limits.** A smoke test says that the pipeline works and what the metadata look like. It is not a measurement of anything. Use it to size the limits for the real runs (the setup shows the possible number of requests, including strategy overhead). Export the diagnostic file with messages and read the raw `usageMetadata` of every request: how often `cachedContentTokenCount` is present per strategy (a missing field is not assumed to be zero), whether `candidatesTokenCount` is ever missing, and how often the claim diagnostic reports a mismatch. Read the reliability table before anything else.

## 2. Retention benchmark

- **Research question.** How well do context strategies preserve requirements that were stated once, many turns earlier, and how much does it cost?
- **Independent variable.** The context condition: full history, sliding window, tool pruning, summarization, structured state, with the two controls beside them.
- **Dependent variables.**
  - Decision accuracy (optimal decisions) and **hard constraint satisfaction**, with raw counts.
  - Accuracy **by counterfactual class** (strong, weak, independent), and the per-constraint violations.
  - Total tokens, scored-turn tokens, tokens per correct decision, reported cached input %, requests, latency, estimated cost. Read the full conversation and the scored turns apart.
  - Reliability: complete runs, failure kinds, retries.
- **Controlled variables.** Model, generation settings, system prompt, tool declarations, dataset profile, the scenario and its length, search result order (one seeded permutation per repetition, shared by all conditions of that repetition), the limits.
- **Recommended configuration.** Scenario **Steve, I Already Told You That**, medium (15 turns, 11 scored) for a first run, long (30 turns, 21 scored) for the full one. Small dataset first, large afterwards. Counterbalanced order, a fixed seed, seeded shuffle, default prompt, default generation settings (record that they are defaults). Prices on, limits from the smoke run. Run the **paired variants** A and B as two more, separate benchmarks (a benchmark has one scenario), once with full history and with the stateless baseline. For a first pilot choose the medium length with the small dataset and at least 6 repetitions, then repeat with the large dataset.
- **Comparison conditions.** The five strategies, **current message only** (does the scenario need memory at all?) and the **informed reference** (what does the model do when it is told exactly what the traveller needs?). Neither control is a bound that a strategy must stay below.
- **Confounders.**
  - The two controls execute **only the scored turns**. Their full-conversation totals do not cover the same work as a strategy's. Compare scored-turn totals, and say that this view does not isolate the cost of decisions.
  - Weak and independent decisions can be answered correctly without memory. On the small dataset `r14` and `r26` are weak and `r04` is independent. Report the strong decisions apart.
  - Strong dependence does not prove that a correct answer retrieved the memory.
  - The summarizer and the extractor are the same model as the agent, with single untuned settings. Structured state has a hand-designed domain schema and sees its previous answer by default.
  - Provider caching and run order. Prompt size and strategy are not separable in cached % and cost.
  - One turn states a requirement that applies to a single search ("this search only") and later turns expect it gone. The strategies have no mechanism that ends it: whether a strategy drops it depends on what the model does with its context.
- **Interpretation limits.** One model, one fictional domain, one scenario. Decisions of a run are correlated. The result describes these strategies with these settings.

## 3. Context interference benchmark

- **Research question.** When a conversation changes its mind repeatedly, how do strategies cope with obsolete material (cancelled requirements, old search results), and what does the history cost?
- **Independent variable.** The context condition. Optionally the dataset size (small, medium, large), which changes how much a `searchFlights` result weighs in the context.
- **Dependent variables.** Decision accuracy and hard constraint satisfaction, the verdict distribution (a constraint violation and a missing selection are different failures), total tokens, cached %, requests, latency, cost, tokens per correct decision for the full conversation.
- **Controlled variables.** As in protocol 2, and the scenario.
- **Recommended configuration.** **The Conference Speaker From Hell**, medium (15 turns) or long (30 turns), small dataset, then the same with the large dataset as a second experiment. Counterbalanced order with a full block of repetitions.
- **Comparison conditions.** The five strategies, current message only, informed reference.
- **Confounders.** The scenario restates most requirements in every message, so most of its decisions can be solved from the current message alone (the baseline shows it). It measures interference and resource use, **not retention**. The dataset size changes the tool output and the difficulty of the choice at the same time. Controls skip the unscored turns.
- **Interpretation limits.** An interference effect needs the stateless baseline next to it. A strategy that matches the baseline on accuracy but costs less is cheaper on this scenario. It is not proven to remember.

## 4. Controlled context length benchmark

- **Research question.** Holding the decision fixed, how do accuracy, prompt size, latency and cost change with the amount of neutral context before it?
- **Independent variable.** The amount of injected filler: the scenario sizes (2, 8 and 20 turns) or a token target. The measured prompt size at the first request of the decision is the variable to report, not the number of filler messages.
- **Dependent variables.** Correctness of the decision, measured prompt tokens, total tokens, reported cached input % with its coverage, latency, cost.
- **Controlled variables.** The decision itself, the dataset, the requirements and the expected answer are identical at every size. Model, prompt, tools, settings.
- **Recommended configuration.** **Same task, more context**, small dataset, several filler sizes as separate experiments with the same seed. Each run holds one scored decision, so accuracy per run is 0 or 1: use **many repetitions** and report counts. Full history and sliding window are the cleanest contrast (one carries the filler, the other drops it). Add summarization or structured state if you accept their overhead as part of the cost.
- **Comparison conditions.** Full history as the reference for "all the context"; the current message only baseline shows the decision without any filler.
- **Confounders.** Provider caching: a stable prefix grows with the filler and may be cached more often, which would lower the cost per token and could change latency. Cached % is reported, never assumed. Filler length and filler content change together. Position effects: the decision always comes last. A larger prompt also changes the number of tool calls the model chooses to make.
- **Interpretation limits.** The decision is self-contained, so this protocol measures cost and interference, not retention. A flat accuracy curve at the sizes tested does not say what happens at other sizes.

## 5. Structured State ablation

- **Research question.** How much of the Structured State result is carried by the model's own previous answer, and how much by the extracted state?
- **Independent variable.** `includePreviousAssistantResponse`: on (**Structured state + previous response**, the default) or off (**Structured state only**).
- **Dependent variables.** Decision accuracy and hard constraint satisfaction, accuracy by counterfactual class, the extracted-state mismatches of the turn detail, tokens (the previous answer is part of the prompt), requests, cost, latency.
- **Controlled variables.** Everything else, by construction: one implementation, the same extraction request for the same state and message, the same system prompt and tools, the same evaluation. The conditions run in the same repetition with the same search permutation.
- **Recommended configuration.** Scenario **Steve, I Already Told You That**, long, small and then large dataset. In the setup select Structured state and "Compare both (two conditions)". For a balanced block add the other strategies and the two controls (eight conditions need 8 repetitions, or a multiple), or run the pair alone (two conditions need 2 repetitions per block). Keep the messages of every request for the first repetition, so that you can check in the inspector that the previous answer is absent in one condition and present in the other.
- **Comparison conditions.** The two configurations against each other. Full history and current message only give the scale.
- **Confounders.** Removing the previous answer also removes any flight ID it contained, so a difference may come from lost references ("that flight") and not from lost requirements. The extracted state is written by the same non-deterministic model in both conditions and may differ between runs even for identical input. The previous answer costs tokens, so cost and accuracy move together.
- **Interpretation limits.** It isolates one information channel of one hand-designed strategy in one model. It says nothing about structured memory in general. A run-to-run difference smaller than the spread between repetitions is not an effect.

---

## Optional extensions (protocols 6 to 8)

Protocols 6 to 8 use two **optional, independent** extensions: model comparison (Compare models) and hybrid architectures. Both are off by default. Protocols 1 to 5 are single-model protocols and are unchanged. Nothing in the app assumes that a model, a strategy or an architecture wins, and none of these protocols has produced a result yet: they describe how to ask the question.

## 6. Optional model capability comparison

- **Research question.** How does the capability of the model change the effectiveness of a context management strategy, and does a more capable model compensate for inefficient context management?
- **Independent variables.** The model (for example `gemini-3.5-flash-lite` and `gemini-3.8-flash`) and the strategy configuration.
- **Dependent variables.** Decision accuracy and hard constraint satisfaction, accuracy on strongly memory dependent decisions, tokens (input, output, thinking, total), cached input share and its coverage, requests, tool calls, latency, estimated cost, tokens and cost per correct decision, completion and failures.
- **Controlled variables.** By construction: scenario and version, dataset and profile, search permutation per repetition, prompts, system prompt, tools, evaluation, generation settings and limits. Set the **thinking level explicitly** to a value both models accept, so that provider defaults do not differ.
- **Recommended configuration.** Scenario **Steve, I Already Told You That**, long, small and large dataset. Tick **Compare models**, add the second model, select Full history, Sliding window, Structured state (and optionally both controls), counterbalanced order. The number of cells is models x conditions: check the rotations that the run panel shows and choose repetitions that complete a block. Apply a spend limit if you want a guard: it uses the verified price schedule that applies on the start date, and a model without one (for example `gemini-3.6-flash`) needs complete manual prices before the benchmark can start. Both models in the example have verified presets, which are selected automatically.
- **Comparison conditions.** Use the _within a model_ view to see how the strategies rank for each model, and the _across models_ view to see each condition under each model. Compare a cheaper model with a better strategy against a more capable model with a simple one by reading both views, never one merged ranking.
- **Confounders.** Provider defaults (thinking level, sampling) differ between models. Token counts come from different tokenizers. A more capable model may use more thinking tokens. Prices differ per model and per schedule, so fewer tokens do not mean a lower cost. Provider caching is shared and order dependent. Model versions can change (the results flag a returned version that differs from the requested ID). Different models can respond with different latency for reasons that are not the context.
- **Interpretation limits.** Results describe the tested models, configurations and domain only. A model that wins here may not win elsewhere. Decisions of one run are not independent samples, and the lab has no significance test.

## 7. LLM-driven versus deterministic selection

- **Research question.** Does moving deterministic business logic (search, filtering, optimisation, selection) out of the LLM change decision accuracy, reliability, latency and resource consumption?
- **Independent variable.** The architecture: the LLM agent with tools (a context strategy, for example Full history or Structured state) against a hybrid architecture (F. Full history + deterministic selection, or G. Incremental state + deterministic selection).
- **Dependent variables.** Decision accuracy, hard constraint satisfaction, model failures (invalid structured output) apart from valid interpretations without an eligible flight, tokens, requests (one per turn for a hybrid), model latency and local computation time separately, cost, the extraction diagnostics.
- **Controlled variables.** Scenario, dataset, search permutation, user prompts, model, generation settings and the evaluation. **Not controlled**, by design: the prompts, the tool exposure and the response generation, which differ between the architectures.
- **Recommended configuration.** Scenario **The Conference Speaker From Hell** and **Steve, I Already Told You That**, long. Select Full history and Structured state next to both hybrid architectures (and optionally the controls). A single model is enough. Run several repetitions with counterbalanced order.
- **Comparison conditions.** Full history (A) against F, and Structured state (E) against G, are the closest pairs: the same information reaches the model in a different form and a different job. Read the extraction diagnostics next to accuracy.
- **Confounders.** The hybrids encode domain knowledge in production code and the model has no tools, so this is an **architectural comparison, not a pure context-length ablation**. The solver has a default objective (cheapest) and a tie-break that are design decisions. Their answers are written by code and have a different length from the agent's replies, which changes the history that F reads. A deterministic solver cannot recover requirements that the model failed to extract. G also ends requirements that the model reports as limited to one search, in code, which neither Strategy A nor Strategy E does. The comparison changes the prompts, the tool exposure, who writes the answer, the number of requests and the handling of search-limited requirements together, so it cannot isolate the effect of deterministic selection alone. A hybrid turn costs one request, a tool-using agent costs several: compare cost and latency with that in mind, and remember that lower token use does not guarantee lower cost.
- **Interpretation limits.** The hybrids do not show what a better memory does for a tool-using agent. Their accuracy is bounded by extraction quality and by the correctness of the hand-written solver (which is tested against independently defined cases and against the evaluator in the tests). Results hold for the tested models, configurations and domain only.

## 8. Full-history versus incremental hybrid extraction

- **Research question.** Does incremental requirement extraction (previous state + the latest message) perform differently from reconstructing the requirements from the full conversation on every turn?
- **Independent variable.** The hybrid architecture: **F** (full history) or **G** (incremental state).
- **Dependent variables.** Decision accuracy and hard constraint satisfaction, accuracy by counterfactual memory dependence, the extraction diagnostics (missing, obsolete-retained, wrong, unexpected requirements, wrong objective, wrong selection intent), tokens per request and per run (F grows with the conversation, G stays small), cost and latency.
- **Controlled variables.** The same solver and the same response format, so that only the extraction input differs. The same model, settings, scenario, dataset and search permutation.
- **Recommended configuration.** Select only the two hybrid architectures. Scenario **Steve, I Already Told You That**, long, and a repetition count that completes the balanced block (two conditions need two repetitions). Optionally run **Same task, more context** as a second benchmark to see that G does not see the filler and F sees its text.
- **Comparison conditions.** F against G. Add Strategy A and Strategy E as the LLM-agent references of the same information.
- **Confounders.** F reads the deterministic replies of earlier turns, G does not, which is the intended difference. G can carry an extraction error forward and F can rebuild from it, so errors propagate differently. An obsolete requirement can be retained by both for different reasons. The model sees a longer input in F, which changes cost and may change latency. Injected tool output is not shown to F (it would contain flight lists), unlike in Strategy A.
- **Interpretation limits.** It compares two ways of feeding one extractor in one model. It says nothing about incremental versus full extraction in general. Because the same solver is used, differences come from extraction and not from selection, but a single extraction error can decide a turn, so read the diagnostics before the accuracy.

---

## Reporting checklist

- The header revision, whether the tree was committed, the application and SDK versions.
- Pilot or repeated measurement, the number of runs per condition and whether the order was balanced.
- The full configuration of every condition (it is in every export).
- Raw counts next to every percentage, the number of incomplete runs and why.
- Full conversation and scored turns reported separately, with the note that controls execute fewer turns and that scored-turn accounting does not isolate the cost of decisions.
- Optimal decisions and hard constraint satisfaction side by side, and the violated constraints.
- Strong, weak and independent decisions apart, with the statement that even strong dependence does not prove memory retrieval.
- The limitations of the protocol above.
- Whether model comparison or hybrid architectures were used, the active models, the requested model IDs and the returned versions, and the price source and schedule that were frozen for each model (automatic, an explicitly selected schedule, or manual prices, which are user-provided).
- The export schema version and the hybrid extraction version, because results from different versions are not comparable (see [Comparability across versions](METHODOLOGY.md#comparability-across-versions)).
- For hybrid architectures: the architecture as the independent variable (not a context-length effect), the extraction diagnostics apart from the decision metrics, and the statement that a deterministic solver cannot recover requirements the model failed to extract.
- That a fresh run is not a cold cache, that provider defaults can differ between models, and that results describe the tested models, configurations and domain only.
