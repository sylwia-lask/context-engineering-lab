# Experimental protocols

Five protocols for the lab, each with a question, a variable and the confounders to report. Read [METHODOLOGY.md](METHODOLOGY.md) first: it defines the metrics and what they cannot show. Nothing here is a result. No protocol says which strategy should win, and no number in this file was measured by the author for these protocols.

## Before any measurement

1. **Commit first.** The header shows `v0.4.0 · 1a2b3c4`. If it says `+dirty`, the exports record `workingTreeDirty: true`, and the result cannot be reproduced from its commit. If it says `revision unavailable`, say where the code came from.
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

**Rotations.** A Williams balanced Latin square has as many rows as there are conditions when that number is even, and twice as many when it is odd. Seven conditions (five strategies and two controls) need 14 repetitions for one balanced block. Eight (adding the second Structured State configuration) need 8. Provider caching is shared across runs and strategies, so order matters for cached %, cost and latency.

Mixed readings are normal. Report the raw counts next to every percentage, the number of incomplete runs and the failure kinds. An incomplete run is never ranked, and is never dropped from the reliability table.

---

## 1. Minimal smoke test

- **Research question.** Does the pipeline work end to end with the real API, and what do the raw `usageMetadata` look like (is `cachedContentTokenCount` reported, is `candidatesTokenCount` ever missing)?
- **Independent variable.** None.
- **Dependent variables.** Completion of the run, the verdict of each decision, the presence or absence of each usage field, the request count, the cost estimate.
- **Controlled variables.** Everything: the default configuration.
- **Recommended configuration.** Conference speaker, short (5 turns), small dataset, **full history**, 1 repetition, the model's price preset, a request limit and a spend limit, "keep the messages of every request" on.
- **Comparison conditions.** None. You may add **current message only** to see the stateless baseline once.
- **Confounders.** Everything: one run is one sample of a non-deterministic model.
- **Interpretation limits.** A smoke test says that the pipeline works and what the metadata look like. It is not a measurement of anything. Use it to size the limits for the real runs (the setup shows the possible number of requests, including strategy overhead).

## 2. Retention benchmark

- **Research question.** How well do context strategies preserve requirements that were stated once, many turns earlier, and how much does it cost?
- **Independent variable.** The context condition: full history, sliding window, tool pruning, summarization, structured state, with the two controls beside them.
- **Dependent variables.**
  - Decision accuracy (optimal decisions) and **hard constraint satisfaction**, with raw counts.
  - Accuracy **by counterfactual class** (strong, weak, independent), and the per-constraint violations.
  - Total tokens, scored-turn tokens, tokens per correct decision, reported cached input %, requests, latency, estimated cost. Read the full conversation and the scored turns apart.
  - Reliability: complete runs, failure kinds, retries.
- **Controlled variables.** Model, generation settings, system prompt, tool declarations, dataset profile, the scenario and its length, search result order (one seeded permutation per repetition, shared by all conditions of that repetition), the limits.
- **Recommended configuration.** Scenario **Steve, I Already Told You That**, medium (15 turns, 11 scored) for a first run, long (30 turns, 21 scored) for the full one. Small dataset first, large afterwards. Counterbalanced order, a fixed seed, seeded shuffle, default prompt, default generation settings (record that they are defaults). Prices on, limits from the smoke run. Add the **paired variants** A and B once with full history and with the stateless baseline.
- **Comparison conditions.** The five strategies, **current message only** (does the scenario need memory at all?) and the **informed reference** (what does the model do when it is told exactly what the traveller needs?). Neither control is a bound that a strategy must stay below.
- **Confounders.**
  - The two controls execute **only the scored turns**. Their full-conversation totals do not cover the same work as a strategy's. Compare scored-turn totals, and say that this view does not isolate the cost of decisions.
  - Weak and independent decisions can be answered correctly without memory. On the small dataset `r14` and `r26` are weak and `r04` is independent. Report the strong decisions apart.
  - Strong dependence does not prove that a correct answer retrieved the memory.
  - The summarizer and the extractor are the same model as the agent, with single untuned settings. Structured state has a hand-designed domain schema and sees its previous answer by default.
  - Provider caching and run order. Prompt size and strategy are not separable in cached % and cost.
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

## Reporting checklist

- The header revision, whether the tree was committed, the application and SDK versions.
- Pilot or repeated measurement, the number of runs per condition and whether the order was balanced.
- The full configuration of every condition (it is in every export).
- Raw counts next to every percentage, the number of incomplete runs and why.
- Full conversation and scored turns reported separately, with the note that controls execute fewer turns and that scored-turn accounting does not isolate the cost of decisions.
- Optimal decisions and hard constraint satisfaction side by side, and the violated constraints.
- Strong, weak and independent decisions apart, with the statement that even strong dependence does not prove memory retrieval.
- The limitations of the protocol above.
