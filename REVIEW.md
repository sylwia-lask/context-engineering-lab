# Independent technical and methodology review

Repository: `context-engineering-lab` (Angular 21, `@google/genai` 3.12.0)
Reviewed state: base commit `ffd0a0c` plus an uncommitted working tree (46 modified or untracked entries; the benchmark, evaluation, scenarios and strategies code is untracked).
Review date: 2026-12-29. Read-only review: no application source was changed. Temporary diagnostic scripts were written to `%TEMP%\cel-diag\` (outside the repository) and used only the mock model. No Gemini request was sent.

How to read this report:

- **Type** is one of `CONFIRMED BUG` (reproduced or provable from the code), `SUSPECTED BUG` (plausible, needs real-API evidence), `DESIGN LIMITATION` (the code does what it says, the experiment design is the problem) or `ENHANCEMENT`.
- Line references are `file:Lstart-Lend` on the reviewed tree.
- Confidence is my confidence that the finding is real as stated.
- Things I could not verify without calling the real API are listed in section 11 and marked inline.

---

## 1. Executive summary

**Overall verdict.** The engineering foundation is better than usual for a lab of this kind. The ground truth is correct, the context strategies do what they claim, rollback and usage accounting for failed attempts work, secrets handling is careful, and there is no XSS surface. 162 unit tests pass and the production build succeeds. The results are nevertheless **not yet publishable**. Several defects and design problems can produce plausible but misleading numbers, and the most important ones are invisible in the UI.

What I verified as correct (details in Appendix A):

- All 24 scored decisions (23 in the conference scenario, 1 controlled) and their expected flights, recomputed with an independent solver written from the prompt text and the raw flight templates, agree with the fixtures and with the evaluator in all three dataset profiles. Every scored turn has exactly one winner in every profile.
- Sliding window, tool pruning, summarization and structured state build the contexts they claim to build. Function calls are never separated from responses. The history is never mutated.
- Rollback restores history, selection and strategy state, and the usage of failed attempts is still counted.
- A stale selection from an earlier turn can never score as a new decision.
- Token field semantics (`promptTokenCount` includes cached tokens, thinking is separate, `totalTokenCount` is the sum) are implemented correctly, and the price presets match the official pricing page fetched on 2026-12-29.

What must be fixed or decided before anything is published:

| ID | Severity | One-line summary |
| --- | --- | --- |
| F-01 | CRITICAL | The cache hit ratio and the "uncached input" figure are computed only over requests that carry `cachedContentTokenCount`. Requests without the field (very likely "no cache hit") are silently dropped from the denominator. For the structured-state example the ratio is based on 14.2% of input tokens. The cost estimate uses the opposite convention (absent means uncached), so the two outputs disagree. |
| F-02 | HIGH | Runs that stop early report accuracy over only the turns that ran. A run that fails at turn 3 of 15 shows 2/2 = 100%. Strategies that fail more often late in the conversation are flattered. |
| F-03 | HIGH | The `getFlightDetails` tool declaration contains the example ID `F03-2027-06-12`. That is the correct answer for 6 of 23 conference decisions. The isolation tests do not scan tool definitions. |
| F-04 | HIGH | The structured-state strategy has a schema that mirrors the evaluator's constraint vocabulary, and its extraction prompt names the scenario's own entities (Paris/CDG, Vienna/VIE, Austria/AT). The README says prompts contain no benchmark data. |
| F-05 | HIGH | By construction, 21 of 23 conference decisions can be solved from the current message plus the system prompt. Only t07 and t11 need remembered requirements. The scenario barely tests retention. |
| F-06 | HIGH | Gemini implicit caching is project-wide, opportunistic and lives up to 24 hours. Runs, repetitions and strategies share it. It is neither controlled nor labelled cold/warm, which confounds cached %, cost and latency. |
| F-07 | HIGH | "JSON with request snapshots" export throws `RangeError: Invalid string length` for four long/large full-history runs (reproduced). Snapshot memory is O(n²) in conversation length. |
| F-08 | HIGH (suspected) | Evaluation reads only the `selectFlight` tool call. Text claims are never reconciled, and a model that answers "F03 still fits" without re-calling the tool scores a miss. The cost of that rule differs between strategies and is not reported. |

**Bottom line.** Token totals, request counts, per-turn verdicts and cost estimates for runs that complete without failures are broadly trustworthy. Cache hit percentages, accuracy of incomplete runs, and any claim that a strategy "forgets" or "remembers" are not.

---

## 2. Experimental validity assessment

### 2.1 Checklist

| Question | Verdict | Where |
| --- | --- | --- |
| Do all strategies receive the same system instruction, tools, model and generation settings for main requests? | Yes, verified by diagnostic: identical `systemInstruction`, tool names and `generation` for A to E (`agent.ts:L184-190`). Overhead requests (summary, extraction) use their own system instruction and no tools, as designed. | |
| Do strategies receive equal information? | **No.** E receives a hand-built schema aligned with the evaluator (F-04) and the previous assistant answer. D and E add their own framing text. | F-04, F-10 |
| Is strategy overhead accounted for? | Yes. Overhead requests are recorded with purpose, usage and latency and are included in per-turn, per-run and per-strategy totals (`agent.ts:L247-277`, `usage-totals.ts:L46-99`). Retried attempts re-pay the overhead and that is counted. | |
| Does execution order bias results? | Possible. The default order is `fixed` (full history always first), and the random order is not counterbalanced (mean positions 2.0 to 3.3 over 6 repetitions of 6 conditions). | F-11 |
| Can provider caching contaminate later runs? | **Yes.** Implicit caching is project-scoped with best-effort retention up to 24 h. | F-06 |
| Do repetitions start clean? | In application state, yes: new `Agent`, new history, new `FlightTools`, new strategy instance per run (`runner.ts:L273-304`). At the provider, no. | F-06 |
| Do failures, retries and cancelled runs bias results? | Yes. Truncated denominators inflate accuracy, and the classification of failure types is asymmetric. | F-02, F-12 |
| Is the reference condition independent? | Independent of history, yes. It is not equivalent in difficulty, and its prompts are written in the evaluator's vocabulary. | F-17 |
| Does the design support causal claims about context length and accuracy? | **No.** See 2.2. | F-05, F-18, section 7 |

### 2.2 Confounders

Context length is not the independent variable that the research question implies. In the conference scenario a strategy changes at the same time:

1. the **amount** of context (tokens),
2. the **information content** (what is retained or lost),
3. the **representation** (verbatim, summary, JSON),
4. who **wrote** the retained text (user, Steve, a summarizer, an extractor),
5. extra **scaffolding text** (E and D prepend instructions to the first user message),
6. extra **model requests** with their own failure modes,
7. **provider caching behaviour**, which depends on prefix stability and prompt size.

Only the "same task, more context" scenario isolates length, and it is weak (F-18). Implementation bugs and design limitations are labelled separately in the findings below.

### 2.3 What the scenario can and cannot show

Computed with the repo's `optimalFlights` plus my own solver (Appendix C). The numbers below are for the small profile.

- **21 of 23 conference decisions are solvable from the current message alone**, because the system prompt already states the default route and date (`system-prompt.ts:L5`) and most prompts restate every active requirement ("economy, checked bag, no Austria and nothing before 8 AM still apply"). Only **t07** and **t11** depend on remembered requirements. A stateless solver gets t07 wrong (F01 instead of F10) and t11 wrong (F01/F02/F16 tie instead of F02). t05 says "all my remaining requirements" but F13 is the answer without them.
- **Forgetting any single constraint does not change the answer** on t02 and t13. For most other turns only 1 to 3 constraints are load-bearing.
- **11 of 24 scored decisions have exactly one eligible flight** (t01, t03, t05, t07, t09, t10, t13, t24, t26, t28 and the controlled decision). "Suboptimal" is impossible there, and accuracy equals "satisfies the constraints".
- A strategy that ignores the user and picks the first search result gets **6 of 23** right (F01 on t27 and t29, `-S01` on the four non-BCN routes).
- What the scenario does measure well is **stale-requirement interference** (turns such as t02, t04, t22, t27 where an obsolete constraint produces a specific wrong answer) and **cost growth**.

---

## 3. Critical findings

### F-01 | CRITICAL | Cache hit ratio and "uncached input" are computed over a self-selected subset of requests

- **Type:** CONFIRMED BUG in the computation. The real API semantics of an absent field are an open point (see Confidence).
- **Category:** Token accounting
- **Files:** `src/app/benchmark/usage-totals.ts:L54-60`, `L85`, `L91`, `L63-67`, `L123`; `src/app/benchmark/pricing.ts:L116-122`; `src/app/benchmark-ui/results-table.ts:L58-62`, `L88`; exports `src/app/benchmark/export.ts:L89-111`.

**Description.** `summarizeRequests` builds the cache basis only from requests where both `promptTokens` and `cachedTokens` are non-null:

```ts
// usage-totals.ts:L54-60
const both = records.flatMap((r) =>
  r.usage && r.usage.promptTokens !== null && r.usage.cachedTokens !== null
    ? [{ prompt: r.usage.promptTokens, cached: r.usage.cachedTokens }] : []);
const cacheBasisInput  = both.reduce((n, r) => n + r.prompt, 0);
const cacheBasisCached = both.reduce((n, r) => n + r.cached, 0);
// L85: uncachedInputTokens = cacheBasisInput - cacheBasisCached   (not inputTokens - cachedTokens)
// L91: cacheHitRatio       = cacheBasisCached / cacheBasisInput
```

`normalizeUsage` (`usage.ts:L14-25`) maps an absent `cachedContentTokenCount` to `null`. Any request whose response omits the field therefore vanishes from numerator and denominator.

**How the observed numbers are produced.**

| Quantity | Formula | Full history | Structured state |
| --- | --- | --- | --- |
| Input tokens | Σ `promptTokenCount`, all requests (main, overhead, failed) | 246,076 | 162,974 |
| Cached tokens | Σ `cachedContentTokenCount`, only requests that carry it | 168,119 | not given |
| Cache basis input | Σ `promptTokenCount`, only requests that carry the cached field | 237,810 | 23,163 |
| Uncached input (UI/CSV) | basis input − cached | 237,810 − 168,119 = **69,691** | not given |
| Input − cached | what a reader expects | 246,076 − 168,119 = **77,957** | |
| Hit ratio (UI/CSV) | cached / basis input | 168,119 / 237,810 = **70.69%** | not given |
| Hit ratio if absent = 0 | cached / input | 168,119 / 246,076 = **68.32%** | ≤ 23,163 / 162,974 = **≤ 14.2%** |
| Share of input tokens in requests with the field | basis / input | 96.6% | **14.2%** |

- For full history, 8,266 input tokens (3.4%) sit in requests without the field. The error is small there (70.7% shown against 68.3%).
- For structured state, **85.8% of input tokens are invisible to the ratio**. The requests that did carry the field are exactly the ones where the API reported something, which means mostly cache hits (the API's JSON usually omits zero-valued fields; see Confidence). The ratio is therefore conditioned on a hit and **biased upwards**. If absent means zero, the true ratio for structured state cannot exceed 14.2%, yet the table can show anything up to 100%.
- The cost estimator uses the opposite convention. It treats an absent field as "priced as fully uncached" (`pricing.ts:L116-122`, note text "priced as fully uncached"). So the UI "Uncached" figure (69,691) disagrees with the tokens that the cost column actually prices as uncached (77,957).
- The UI hint says "summed cached input tokens divided by summed input tokens" (`results-table.ts:L59-61`). The denominator is not summed input tokens. It is the basis input.
- `usageIncomplete` / `incompleteUsageRequests` (`usage-totals.ts:L63-67`) do not consider a missing cached field, so no warning is raised.

**Evidence.**

- Reproduced with the mock model (`reportCache: false` versus `true`): with the field omitted, the ratio is `null` (N/A) while the cost is still computed with all 15 requests priced uncached; with the field partly present the ratio is computed over the subset (diagnostic d5, scenario 5). The unit tests in `benchmark.spec.ts:L72-88` and `L123-135` only exercise the case "field always present, including explicit zeros" and "field never present". The mixed case that real traffic produces is untested.
- Official documentation supports "absent means zero". The caching guide's own samples read the field as `usageMetadata?.cachedContentTokenCount ?? 0`, `cached_content_token_count or 0` and `(.usageMetadata.cachedContentTokenCount // 0)` (<https://ai.google.dev/gemini-api/docs/caching>, retrieved 2026-12-29 through its `aistudio.google.com/docs/caching` redirect target). The SDK type declares `cachedContentTokenCount?: number` (optional), `node_modules/@google/genai/dist/genai.d.ts`.
- Implicit caching applies only above a model-specific minimum prompt size (the caching guide lists 4,096 tokens for Gemini 3.1 Pro, 3.6 Flash and 3.8 Flash; it lists no floor for `gemini-3.5-flash-lite`). Here the system prompt plus tools is only about 2,900 characters (diagnostic d7). The structured-state main contexts are small, so many of its requests are plausibly below any floor and carry no cached field. That matches the 14.2% coverage in the observed data.

**Reproduction.** Feed `summarizeRequests` three records: prompt 1000 with `cachedContentTokenCount: 900`, and two with prompt 1000 and no cached field. The result is ratio 0.9 and uncached 100, while the all-requests ratio is 0.3 and uncached 2,100.

**Impact.** The cache hit % column, `uncached_input_tokens` and `cache_hit_ratio` in the CSV exports, and any statement such as "structured state benefits from caching less/more than full history" are unreliable. Cost and token totals are not affected.

**Fix.** Define the ratio over all successful requests that reported `promptTokenCount`, with an absent cached field counted as 0, and make that convention identical in `uncachedInputTokens`, the ratio and the cost estimator. Add `cachedFieldCoverage` (share of input tokens in requests that carried the field) to totals, the table and the CSV, and show a warning badge when the field is absent from every request of a run, because then "cache disabled" and "no hit" cannot be told apart. Correct the hint text. Add tests for the mixed case.

**Confidence.** High that the computation is biased as described. Medium-high that absent means zero in practice; one logged raw `usageMetadata` per strategy from a real run would settle it (open question Q1).

---

## 4. High-priority findings

### F-02 | HIGH | Accuracy of failed, cancelled and budget-stopped runs uses only the turns that ran

- **Type:** CONFIRMED BUG (aggregation); the stop-on-failure policy is a DESIGN LIMITATION.
- **Category:** Aggregation / statistics
- **Files:** `runner.ts:L145-157` (`runMetrics`), `L330-340` (remaining turns become `skipped`), `L538-545`; `aggregate.ts:L49-62`; `results-table.ts:L182-187`; `results-charts.ts:L134-152`.

**Description.** `runMetrics` computes `accuracy = correct / judged`, where `judged` contains only scored turns that have an evaluation. After an exhausted API failure (`status = 'failed'`), every remaining turn is pushed as `skipped` with `evaluation: null`, so those scored turns are in neither numerator nor denominator. `scoredTurnsPlanned` is recorded but never used in any accuracy calculation. `pooledAccuracy` in `aggregate.ts:L49-61` sums `scoredDecisions`, which has the same hole.

**Evidence.** Diagnostic d5 scenario 4 (mock model, persistent 429 from request 8): the run is `failed`, `correct 2/2 judged; planned scored 13; accuracy 1`. The strategy summary shows `pooledAccuracy 1`. The row is tagged "1 incomplete" and the per-run detail shows "2 / 2 (100%)". With a request cap (scenario 3) the same happens: `4 judged of 13 planned`, `accuracy=1`.

**Impact.** Strategies that hit rate limits, empty responses or the request cap late in a conversation (the large-context strategies, on long scenarios) lose their hardest turns from the denominator and look more accurate. Token and cost means over such runs are also averaged with complete runs. The bar chart (`results-charts.ts:L134-152`) plots `pooledAccuracy` without any incomplete marker.

**Fix.** Report accuracy against planned scored turns (unrun = not answered), or report two numbers: "accuracy on attempted turns" and "completion rate". Exclude or separately label incomplete runs in means and charts. Consider continuing a run after an exhausted turn instead of aborting it, so later turns are still measured.

**Confidence.** High.

### F-03 | HIGH | The tool declaration leaks an answer: `e.g. "F03-2027-06-12"`

- **Type:** CONFIRMED BUG
- **Category:** Ground truth leakage
- **Files:** `agent/flights/flight-tools.ts:L95`; the leak test at `scenarios/scenarios.spec.ts:L128-148` and `benchmark/benchmark.spec.ts` ("never sends ground truth").

**Description.** The `getFlightDetails` parameter description is `'The flight ID from searchFlights, e.g. "F03-2027-06-12".'`. `F03-2027-06-12` is the expected answer for t01, t04, t06, t10, t13 and t24 (6 of 23 conference decisions). Every request carries the tool declarations.

**Evidence.** The scenario leak test matches `F\d{2}` only against prompts, injected context and the system prompt. The benchmark test checks the request snapshot for the strings `expectedFlightIds`, `verdict` and so on, and checks expected IDs only in user-typed text, excluding `config.tools`.

**Impact.** All strategies see the same declaration, so the leak is not differential by itself. It is a prior that the model can anchor on, and it helps most when the model has little other evidence (sliding window, structured state, reference). It inflates absolute accuracy and can shrink or reverse differences between strategies. The README states that the agent receives "user prompts, the base system prompt and tool results, nothing else", which also omits tool declarations.

**Fix.** Use a neutral example (for example `XX99-2027-06-12`, which is not a valid ID) or no example. Extend the leak tests to every request field, including `config.tools`, with the full list of expected IDs.

**Confidence.** High.

### F-04 | HIGH | Structured state is built from the evaluator's ontology and the scenario's entities

- **Type:** CONFIRMED (design/fairness); the README claim is inaccurate.
- **Category:** Unequal information between strategies
- **Files:** `agent/strategies/structured-state.ts:L13-32`, `L66-94`, `L96-105` (L103), `L185-208`; `evaluation/types.ts:L3-8` ("Field names match the structured travel state"); README "Assumptions" ("The summarization prompts are generic and contain no benchmark data").

**Description.**

1. `TravelState` and `TRAVEL_STATE_SCHEMA` have exactly the 18 fields that the evaluator checks, with the evaluator's semantics (for example `excludedCountries` means "layover countries", `requiredLayoverAirport` plus `minimumLayoverMinutes` is the pair `violatedConstraints` evaluates). A real system could not know this schema in advance. The strategy does not compete as "structured state" but as "a state schema designed against the answer key".
2. `EXTRACTION_INSTRUCTION` (L103) says "for example Paris is CDG, Vienna is VIE ... Austria is AT". These are the scenario's own entities.
3. E gets `Your previous answer to the user:` (L188-192), the previous assistant text, which by system prompt rule contains a requirement list (F-10). That is a second memory channel that no other strategy has in this form.
4. The extractor's input is the previous state plus the latest user message, but it has no access to the system prompt's default route and date, so E's state can only be complete if the first message states them (it does, in t01).

**Impact.** Any advantage of E in accuracy, mismatch rate or tokens may reflect the benchmark-aware schema, not the strategy. The state-mismatch metric (`compareState`) is also trivially aligned with the extraction schema (same field names).

**Fix.** Either (a) document E explicitly as "oracle-schema best case" and add a generic-schema variant (free-form key/value state) as the main comparison, or (b) remove scenario entities from the instruction, and include an ablation without the previous-answer channel. Correct the README.

**Confidence.** High on the facts. Medium on how large the effect is, which is unknown without data.

### F-05 | HIGH | The conference scenario hardly tests retention

- **Type:** DESIGN LIMITATION
- **Category:** Experimental validity
- **Files:** `scenarios/conference-speaker.ts:L158` (t05), `L185` (t07), `L223` (t11) and every other decision prompt; `agent/system-prompt.ts:L5`.

**Description and evidence.** See 2.3 and Appendix C. Of 23 conference decisions, 21 are solved by a stateless solver that sees only the current message plus the default route and date from the system prompt (diagnostic d8 confirms t05 is invariant, and t07 and t11 differ). The controlled-context decision (`controlled-context.ts:L11-12`) is also fully self-contained by design.

**Impact.** The data can reveal stale-interference and cost differences. It can hardly reveal "agent forgets earlier requirements", because that requires turns whose answer depends on earlier turns. A strategy that discards everything but the last message scores about 21/23 (minus noise). Conversely, a small accuracy gap between strategies can reflect interference from obsolete material, not memory.

**Fix.** Add a stateless control arm ("current message only", window = 0 with no previous answer). Rewrite a third of the decisions to rely on carried requirements ("same as before but ..."), while keeping the winner unique. Report the number of memory-dependent decisions next to every accuracy figure.

**Confidence.** High.

### F-06 | HIGH | Provider-side implicit caching contaminates runs, repetitions and strategies, and is not labelled

- **Type:** DESIGN LIMITATION (documented in the README, but with no mitigation or measurement)
- **Category:** Experimental validity / token and cost accounting
- **Files:** `benchmark-ui/benchmark-run.ts:L43-46`; `runner.ts:L204-226`; `benchmark/types.ts:L55`.

**Evidence from the official documentation** (<https://ai.google.dev/gemini-api/docs/caching>, retrieved 2026-12-29):

- "Implicit caching is opportunistic and offers no guaranteed retention window or cost savings."
- "Implicit cache entries remain isolated to your project, with a best-effort time to live (TTL) of up to 24 hours in memory (RAM)... Send requests with shared prefixes close together in time."

**Consequences in this app.**

- Turn 1 to 3 requests of strategies A, B and D are byte-identical prefixes, so whichever runs first pays and the others may hit. Repetition k+1 of the same strategy replays the same system prompt, tool list and early turns.
- Cache eligibility depends on prompt size. Strategies with small contexts (B, E, reference) rarely cross the floor, so "cached %" measures prompt size and prefix stability more than any strategy property. That is a legitimate cost effect but not one that can be attributed without controlling for it.
- `delayBetweenTurnsMs` and `delayBetweenRunsMs` change cache survival.
- Another user of the same API project can also warm the cache.
- Latency of runs with warm caches is not comparable with latency of cold runs.

**Fix.** Pick a policy and state it: (a) report observed behaviour but record a `cacheWarmth` annotation per run (first run in the batch versus later), randomize and counterbalance order, and report cost both "list price, no cache" and "observed"; or (b) add an identical per-run nonce to the system instruction for all strategies, so cross-run sharing is removed while within-run prefix reuse remains.

**Confidence.** High that the contamination exists. Magnitude unknown.

### F-07 | HIGH | Large benchmarks cannot be exported with snapshots, and snapshot memory is quadratic

- **Type:** CONFIRMED BUG (data-loss risk)
- **Category:** Reliability / memory
- **Files:** `agent/agent.ts:L299`, `agent/sanitize.ts:L33-47`, `agent/context.ts`, `benchmark/export.ts:L61-75`, `benchmark/types.ts:L62` (`keepRequestSnapshots: true` is the default).

**Description.** Every request stores a full deep-frozen JSON copy of its contents (`sanitizeSnapshot(snapshotOf(request))` does `JSON.parse(JSON.stringify(...))`, a recursive `walk`, and `deepFreeze`). For full history the snapshot of request k contains all earlier turns, so total stored text is quadratic in conversation length. Tool results are also stored a second time in `toolExecutions` and a third time in the history. `exportJson` then runs `sanitizeSnapshot(dropCredentials(body))`, which builds three more copies, before `JSON.stringify`.

**Evidence (mock model, `chars/4` token estimate; diagnostics d5 and d6).**

- One run, long scenario, large dataset, full history: 76 requests, **48.4 MB** of request-snapshot JSON (about 97 MB as UTF-16), heap +109 MB, a last prompt of about 300k estimated tokens, and an export with snapshots of **154 MB**.
- Four such runs: `exportJson(..., {includeSnapshots: true})` throws **`RangeError: Invalid string length`**. The export without snapshots succeeds (1.5 MB).

**Impact.** The user sees a failed download after a long and expensive experiment. Browser memory can also be exhausted before then (heap of 433 MB for 4 runs in Node; Angular signals hold the same objects in the browser).

**Fix.** Store a snapshot once per request as a delta against the previous request (or keep only the strategy output plus references into the history), stream the export (NDJSON, or one file per run), make `keepRequestSnapshots` default to false for batches above a threshold, and warn before exceeding a size estimate. The unit tests currently exercise only small runs.

**Confidence.** High (reproduced).

### F-08 | HIGH (suspected) | Scoring trusts the tool call and ignores the assistant's claim; the miss rate is not reported per strategy

- **Type:** SUSPECTED bias plus ENHANCEMENT (diagnostics)
- **Category:** Evaluation / agent loop
- **Files:** `evaluation/selections.ts:L8-31`, `evaluation/engine.ts:L37-104`, `runner.ts:L491-498`, `agent/system-prompt.ts:L15`.

**What the code does.** The five "selected flight" notions line up as follows.

1. Actual `selectFlight` execution: recorded in `RequestRecord.toolExecutions` and in `FlightTools.selected` (rolled back on failure).
2. Flight named in the final text: **never extracted or compared**. `TurnResult.reply` is exported in JSON only.
3. UI "current flight" in the playground: `FlightTools.selected`, which persists across turns (`session.store.ts:L99-103`). It is not used by the benchmark.
4. Evaluation: last valid `selectFlight` result of the final successful attempt (`runner.ts:L492`, `selections.ts`). A selection from an earlier turn never counts (test "does not let a stale selection count").
5. Export: `selected_flight_id` is the evaluated one.

A model that says "I've corrected that to F09" without calling `selectFlight` scores `missing-selection` (correct, by design). So does a model that says "F03 still fits" without calling it again, even though the system prompt tells it to ("even if it is the same flight as before").

**Why it can bias.** A strategy with complete memory (full history, pruning) has a prior `selectFlight` in view and a stronger temptation to skip the call. Strategies without memory (window 0 to 2, E) must search and select again. Missing-selection rates may therefore differ by strategy for reasons unrelated to decision quality. The matrix shows verdict labels but the report offers no per-strategy rate of `missing-selection`, and no "claimed versus selected" diagnostic.

**Fix.** Extract flight IDs from the final reply and export `claimedFlightIds` and a `claim_mismatch` flag. Report the verdict distribution per strategy (correct, suboptimal, violation, missing, invalid) next to accuracy. Consider a secondary metric "correct if the tool call or the final text names a correct flight" clearly labelled as not the primary one.

**Confidence.** Medium (the mechanism is plausible, the effect size needs real data).

---

## 5. Medium-priority findings

### F-09 | MEDIUM | Positional and ID shortcuts, and an answer-conditioned distractor distribution

- **Type:** DESIGN LIMITATION
- **Category:** Dataset integrity
- **Files:** `agent/flights/dataset/index.ts:L40-59`, `L61-73`, `L79`; `dataset/benchmark-guard.ts:L15-46`; `dataset/handcrafted.ts`.

**Evidence (diagnostic d1/d3).**

- Search order is the template order. For the GDN-BCN route, the 16 original flights always come first, in every profile, and **all nine distinct BCN winners are at positions 0 to 15** (F01@0, F02@1, F03@2, F06@5, F09@8, F10@9, F12@11, F13@12, F16@15). Growing the profile appends distractors after the answers. The "more context" effect therefore never hides the answer in the middle of a long list, which is the case where long-context degradation is strongest.
- The winners are exactly the `Fnn` IDs. 134 of 150 flights in the large profile are `GDN-BCN-M-nnn`, `-L-nnn` or `-Xnn`. A model that has seen one `F03` in the tool example (F-03) or an earlier answer is nudged toward `Fnn`.
- For AMS, CPH, ARN and OSL, the winner is `GDN-xxx-S01` and is listed first (`index.ts:L71` puts story flights before generated ones).
- Extras are accepted only if they never change any protected answer (`benchmark-guard.ts`). All 25 extras that cost less than F01 (189 EUR) go through VIE (15) or CRL (10), and the cheaper ones are exactly those that violate a benchmark constraint. The generated distribution is shaped by the answer key (README acknowledges the filter). It does not look like a natural market.
- A strategy that picks the first result gets 6 of 23 right (diagnostic d2).

**Impact.** Larger datasets increase tokens but not search difficulty in the usual sense, and several shortcuts exist. Differences between dataset profiles should not be read as "difficulty with more candidates".

**Fix.** Shuffle result order with a seeded permutation per search (stable across strategies), randomize or mask the ID scheme (opaque IDs), and generate extras without conditioning on the answer, then recompute answers from the larger dataset (so the answers may differ per profile, which is acceptable if documented).

**Confidence.** High on the facts, medium on the impact.

### F-10 | MEDIUM | The system prompt makes every assistant answer a requirement summary

- **Type:** DESIGN LIMITATION
- **Category:** Confound
- **Files:** `agent/system-prompt.ts:L17` ("Keep a short list of the active requirements in your answer"), `strategies/structured-state.ts:L188-192`, `strategies/tool-pruning.ts`.

Strategies that keep assistant text (A, B, C, D) carry a model-written running summary of the requirements in every retained final answer. Sliding window and pruning can therefore recover forgotten requirements from the last retained answer, which reduces the contrast with full history. E's previous-answer channel (F-04) carries the same list. This is an instruction that exists to help the user, not the experiment. It should be a documented, deliberate arm, for example "with and without requirement lists".

**Confidence.** High.

### F-11 | MEDIUM | Default run order is fixed; random order is not counterbalanced

- **Type:** DESIGN LIMITATION
- **Files:** `benchmark/types.ts:L55`; `runner.ts:L107-122`.

With `order: 'fixed'` (default) the first selected strategy runs first in every repetition (diagnostic d5: `full-history` position 0.00 in 6 of 6 repetitions). With `random`, six repetitions of six conditions gave mean positions between 2.00 and 3.33. Shuffling is seeded and reproducible (correct), but nothing balances positions. Combined with F-06 this creates order effects in cost, cached % and latency.

**Fix.** Use a Latin-square or a randomized block with balanced positions, make it the default, and record the position in every CSV (already exported as `execution_position`).

**Confidence.** High.

### F-12 | MEDIUM | Failure classification is asymmetric

- **Type:** DESIGN LIMITATION with a CONFIRMED mis-classification risk
- **Files:** `agent/agent.ts:L306-316` (empty content raises `TurnAbort('api')`), `runner.ts:L464-489`, `L493`, `L538-545`.

- An empty model response (finish reason such as `MALFORMED_FUNCTION_CALL`, safety, `MAX_TOKENS` during thinking) is classified as an `api` infrastructure failure. It is retried up to `maxRetriesPerTurn`, excluded from the accuracy denominator and, if it persists, aborts the run (F-02). These are model behaviours, not infrastructure faults, and they may correlate with context size.
- Retrying until success is a best-of-N selection (a failed first attempt is replaced by a later success), applied only to this failure class.
- `request-limit` and `strategy-output` failures are not retried, are **not** infrastructure errors, are scored `missing-selection` (wrong), and the user message is rolled back from the history, so every later turn runs on a divergent conversation. Strategies D and E have an extra failure mode (their own request) that A to C do not.
- On exhausted `api` failure the whole run stops.

**Fix.** Separate "transport error" (HTTP, network) from "model returned no usable content". Count the latter as a measured outcome with its own verdict and report it per strategy. Do not roll the user message out of the history in a way that silently changes later turns without marking those turns.

**Confidence.** High on the behaviour, medium on the magnitude.

### F-13 | MEDIUM | No request timeout, and cancellation does not cancel in-flight requests

- **Type:** CONFIRMED (code); consequence untested against the real API
- **Files:** `agent/gemini-client.ts:L12-34`, `state/benchmark.store.ts:L102-110`, `benchmark/runner.ts:L53-80`.

`GeminiClient.generate` passes no `httpOptions.timeout` and no `abortSignal`. The benchmark's `AbortSignal` is only consulted by `RequestGate` before the next request starts. In the SDK source (`@google/genai` 3.12.0 `dist/web/index.mjs`, `apiCall`), automatic retries run only when `retryOptions` is supplied, which this code never does, so there are no hidden SDK retries (good for accounting), but also no timeout. A hung connection blocks a run indefinitely, and "Cancel" only takes effect after the in-flight call returns (the usage of that call is still recorded).

**Fix.** Pass a per-request timeout and the abort signal to the SDK (`config.abortSignal`, `httpOptions.timeout`), and classify timeouts as `api` failures.

**Confidence.** High.

### F-14 | MEDIUM | Spending is limited by request count only

- **Type:** DESIGN LIMITATION
- **Files:** `benchmark-ui/benchmark-setup.ts:L172-183`, `benchmark/types.ts:L57`, `benchmark/estimate.ts:L19-47`, `app.html`, `header/header.html`.

The hard cap counts requests, including overhead and retries, and works (diagnostic d5 scenario 3: with a cap of 12, the request after the 12th was refused and not sent). It does not limit tokens or dollars. One full-history request in the long/large scenario reaches about 300k estimated tokens, so 500 requests can cost far more than 500 short ones, and with a manually typed expensive model ID the price is unbounded by design. The field has no upper bound. The estimate shows request counts only. The playground stays usable while a benchmark runs (the header model selector and send button are not disabled), and those requests bypass the cap and share rate limits.

**Fix.** Add token and cost ceilings (stop when the running token total or price estimate crosses a limit) and show an estimated token range from the dataset and scenario. Disable playground sending while a benchmark runs.

**Confidence.** High.

### F-15 | MEDIUM | Statistical presentation can mislead even where the arithmetic is right

- **Type:** DESIGN LIMITATION
- **Files:** `benchmark/aggregate.ts:L49-71`; `benchmark-ui/results-table.ts:L182-187`; `results-charts.ts:L134-186`; `benchmark/stats.ts`.

- `mean` and `stdev` (n−1) are correct (checked against a known value). The table pairs the pooled accuracy with the SD of per-run accuracy ("68% (47/69) ± 12%"). These are two different estimators.
- The raw counts "47/69" invite a binomial reading, but turns inside one conversation are not independent (shared history, same prompt style, correlated failures). The effective sample size is the number of runs. There are no confidence intervals and no paired analysis even though all strategies see the same turns.
- `costPerCorrectUsd` and `tokensPerCorrectDecision` are means of per-run ratios and **skip runs with zero correct decisions** (`runner.ts:L159-162` returns `null`), a survivorship effect that favours strategies that sometimes fail completely.
- The cost bar chart shows the sum over all repetitions (`results-charts.ts:L158-167`), while the table shows mean ± SD. The two views differ by the number of repetitions and incomplete runs.
- Per-turn charts average only runs that reached that turn (`results-charts.ts:L175-186`), and then the cumulative chart sums those means.
- The table's "Output tokens" column excludes thinking tokens (F-21).

**Fix.** Show run-level accuracy with a bootstrap or Wilson-style interval across runs, a paired per-turn comparison table, ratio-of-sums for per-correct metrics (and an explicit "0 correct" marker), and label the chart totals.

**Confidence.** High.

### F-16 | MEDIUM | The experimental record is not reproducible from the export alone

- **Type:** ENHANCEMENT / process
- **Files:** `benchmark/types.ts:L156-161`, `benchmark/runner.ts:L188-193`, git state.

The export records the model alias, dataset version and seed, scenario version, strategy settings, order, seed, generation settings and pricing. It does not record: the system prompt, the tool declarations, the summarization and extraction instructions (or hashes of them), the dataset fingerprint, the application commit, the SDK version, thinking configuration, or an API version. `scenarioVersion` is a hard-coded `'1.0.0'` that is not tied to the prompt text. The working tree is uncommitted (46 entries). The model ID is a floating alias.

**Fix.** Embed SHA-256 of each prompt and declaration, the dataset fingerprint, the commit hash (build-time), and the SDK version in the export.

**Confidence.** High.

### F-17 | MEDIUM | The fresh-context reference is not equal in difficulty, and it is written in the evaluator's vocabulary

- **Type:** DESIGN LIMITATION
- **Files:** `scenarios/conference-speaker.reference.ts`; `runner.ts:L344-347`.

The README describes the reference as "a complete, hand-written description of the requirements active at that turn" and as a control for whether "the model can solve the underlying task when nothing has to be remembered". The reference prompts are explicit bullet-style specifications that map one-to-one to `expectedConstraints`, and they add explicit negations ("There is no arrival deadline", "Connecting flights are fine", "There is no price limit", "A checked bag is not needed"). The original prompts are conversational and contain distractors (for example "I don't mind spending 12 hours at Charleroi Airport" in t02 is absent from its reference). So the reference measures "model with the answer key phrased cleanly", which is an upper bound and not a like-for-like control. In addition, it receives no inter-turn delay (`runner.ts:L341`), and it has no overhead requests, so its cost and latency are not comparable with any strategy.

**Fix.** Document it as an upper-bound arm. Add a second control that sends the original prompt alone with no history ("stateless current message"), which is the real counterpart for F-05.

**Confidence.** High.

### F-18 | MEDIUM | "Same task, more context" is too small to test long-context effects, and the filler primes behaviour

- **Type:** DESIGN LIMITATION
- **Files:** `scenarios/context-fixtures.ts`, `scenarios/controlled-context.ts`, `benchmark/inject.ts`.

Measured with diagnostic d7 (`chars/3.5` rough token estimate): the filler is about 125 tokens (short), 4.7k (medium) and 14k tokens (long), plus a 1.8k, 5.5k or 16.8k token search result for the decision itself. That is far below the range in which long-context degradation is expected, and the model's window is much larger. Short has no tool output at all; medium and long add tool output, so "length" and "contains tool results" move together. The injected assistant replies are terse, unlike the real Steve (no requirement list, no `selectFlight`, "I will not recommend"), so the filler teaches the model an in-context pattern of not selecting, which may lower the `selectFlight` rate in long conditions and look like a length effect. There is one decision per run, so accuracy per repetition is 0 or 1.

**Fix.** Scale the filler to tens to hundreds of thousands of tokens with realistic generated turns, make the filler style match the live agent, vary one factor at a time, and use many decisions per condition.

**Confidence.** High.

### F-19 | MEDIUM (suspected) | The cost estimator drops an entire request when `candidatesTokenCount` is absent, and the incompleteness is not visible in the table

- **Type:** SUSPECTED BUG
- **Files:** `benchmark/pricing.ts:L112-115`, `benchmark-ui/results-table.ts:L94`.

```ts
if (u.promptTokens === null || u.candidatesTokens === null) { skipped++; continue; }
```

If the API omits `candidatesTokenCount` when it is zero (the same proto3 behaviour as above), a response with only thinking tokens would be skipped together with its (possibly very large) prompt cost. The result is a lower bound with `complete: false`, shown as a plain dollar value in the table. The only indication is the cell tooltip, because `usageIncomplete` (the visible badge) tracks missing prompt or total, not missing candidates.

**Fix.** Treat an absent `candidatesTokenCount` as 0 when `totalTokenCount` is consistent with it (prompt + thoughts), flag it otherwise, and show a visible "partial cost" badge.

**Confidence.** Low to medium (depends on real API behaviour I could not test).

### F-20 | MEDIUM | Thinking is uncontrolled and hidden in the results table

- **Type:** DESIGN LIMITATION
- **Files:** `agent/types.ts:L29-33` (`GenerationSettings` has only `temperature` and `seed`), `agent/gemini-client.ts`, `benchmark-ui/benchmark-setup.ts:L207-216`, `results-table.ts:L32`.

No thinking level or budget is set or recorded, so the model decides per request. Thinking tokens are priced and counted in totals, but the table shows "Output tokens" (candidates only). A strategy that induces more thinking looks cheaper in the visible output column and slower in latency for reasons unrelated to context. `seed` exists in the type but cannot be set from the UI, so runs are not reproducible at model level. Temperature defaults to the provider value.

**Fix.** Pin and record a thinking configuration, show thinking tokens as a table column, expose a seed.

**Confidence.** High.

### F-21 | MEDIUM | Tool pruning removes assistant text when a message mixes text and a function call

- **Type:** CONFIRMED (minor behaviour), listed as MEDIUM only because it affects the strategy definition
- **Files:** `strategies/tool-pruning.ts:L17-23`, `strategies/turns.ts:L38-40`.

`hasToolParts` is evaluated per history entry, so a model message such as `[text: "Let me check the Paris options...", functionCall]` is removed completely from completed turns, including its text part. Diagnostic d4 reproduced it. The README says the strategy keeps "every user message and final answer", which is literally true, but "removes tool calls and results" would imply keeping the surrounding text. How often Gemini emits text with calls is not known here.

**Fix.** Strip only `functionCall` and `functionResponse` parts, and drop an entry only if nothing remains.

**Confidence.** High on the behaviour, low on the impact.

---

## 6. Low-priority findings

### F-22 | LOW | A request that was never sent is recorded as a failed request

`runner.ts:L67-75` throws `StopRequest` inside the gate. `agent.dispatch` turns it into a recorded failed request with no usage. At the cap, `metrics.requests` shows 13 when 12 were sent (diagnostic d5 scenario 3). The UI "LLM requests" and `failed_requests` include it. Type: CONFIRMED BUG. Fix: do not record gate refusals as requests. Confidence: High.

### F-23 | LOW | Dataset generation depends on scenario fixtures, and a floating-point function feeds it

`dataset/benchmark-guard.ts:L1-20` imports the scenario fixtures into the dataset module, so editing a scenario prompt constraint silently changes which random candidates are accepted, and therefore the content of later extras with the same IDs, without a `DATASET_VERSION` bump. The fingerprint test catches it in CI only. `distanceKm` uses `Math.sin`, `Math.cos` and `Math.asin` (`flights/airports.ts:L96-104`), which the ECMAScript specification allows to differ in the last digit between engines, and `legMinutes` rounds the result. A different browser could in principle produce a different dataset. Type: DESIGN LIMITATION. Fix: include the fingerprint in every export, test in more than one engine, and decouple the guard (generate once, store as data). Confidence: Medium.

### F-24 | LOW | Documentation and UI text that does not match behaviour

- The cached % hint (F-01).
- README says the agent receives "nothing else" than user prompts, system prompt and tool results (F-03).
- README says the summarization prompts are generic; E's are not (F-04).
- README: "Tests assert that no request ever carries ground truth". The assertion covers prompts and user text only (F-03).
- README: "Within each repetition every strategy runs once, so drift in the API affects all strategies alike". True in expectation only (F-11).

### F-25 | LOW | `selectFlight` does not require that the flight was retrieved, and IDs are guessable

`flight-tools.ts:L151-157` accepts any valid ID, including one never returned by a search. IDs for the original flights are sequential (`F01`..`F16`) and appear in the tool description (F-03). A model can select a plausible ID from memory or by guessing. The evaluator still catches wrong guesses, so this only matters for explaining behaviour. Confidence: Medium.

### F-26 | LOW | Export hygiene

- `dropCredentials` removes any object key named like `secret`, `credential`, `password`, `bearer`, `cookie` (`export.ts:L15-30`). That is safe today, but would silently drop a legitimate field with such a name later.
- CSV cells are not protected against formula injection (`=`, `+`, `-`, `@`) (`export.ts:L77-83`). The strings that reach CSV are mostly ours (labels, validated IDs, error messages). An API error message is the only external text. Risk is low.

### F-27 | LOW | Minor accounting notes

- `toolUsePromptTokenCount` is not summed in the benchmark totals (only the playground aggregates it). It is not used by custom function tools, and the cost note mentions it, so no impact is expected.
- `latestPromptTokens` in `combineTotals` takes the last run's value only (`usage-totals.ts:L131`).
- `README` hard-codes "766 itineraries" and the table of 16 flights. Both are correct today (766 verified).
- Flight numbers are reused for different legs and times (114 flight numbers). Cosmetic.

---

## 7. Methodological limitations

Not implementation bugs, but they limit what can be claimed.

1. **One model, one dataset, one story.** `gemini-3.5-flash-lite` (a floating alias), one fictional dataset and one scenario. Nothing generalizes to other models or domains without replication.
2. **Strategies are single, untuned configurations.** Window 2, trigger 3, keep 2, one state schema. A different setting can reverse a ranking. The summarizer and extractor are the same small model as the agent, so strategy quality is bounded by that model.
3. **Extractor and summarizer have no ground truth beside the mismatch metric.** The mismatch metric compares only structured state. Summary quality is not scored.
4. **Context length is confounded with content** (section 2.2). Causal language ("longer context reduces accuracy") is not supported. At best the data supports "strategy X had accuracy a and cost c under this scenario".
5. **Turn-level data are clustered.** Turns share a conversation. Inference should be made over runs, with repetition counts far above the default of 1.
6. **Accuracy is measured by tool call only** (F-08) and over a mixture of difficulty levels (11 single-answer turns, 2 memory-dependent turns).
7. **The scored decision set is small.** 23 conference decisions, of which 21 are stateless-solvable. The unscored recap turn (t30), the one that asks for the previous decision, is excluded from scoring, so retention of the agent's own decisions is never measured.
8. **Cost depends on opportunistic caching** that the experimenter cannot control (F-06). Cost and cached % are properties of the run environment as well as of the strategy.
9. **Latency** is the sum of request latencies on a shared network and a shared service, not a controlled measurement.
10. **Fictional data, no ambiguity in the tool world.** Real agents face inconsistent tools and noisy data.

---

## 8. Missing tests

Existing tests (162, all passing) are mostly sound. They are written against the mock model and the evaluator that they test, and they encode some of the assumptions that the findings above question. Missing:

1. **Mixed cache metadata.** A run where some requests carry `cachedContentTokenCount` and some do not, asserting the ratio, the uncached figure and the cost agree (F-01). Current tests use an always-present field, including explicit `0`, which the real API appears not to send.
2. **Raw Gemini fixtures.** Recorded (redacted) `usageMetadata` and function-call responses from the real API, replayed through `normalizeUsage`, the agent and the totals. The mock builds its own usage (`mock-model.ts:L58-69`, constant 40% cached except request 1) and is told the answers (`mock-model.ts:L6-9`).
3. **Partial-run accuracy.** A run that fails or hits the cap at turn k must not report 100% (F-02).
4. **Leak test on every request field**, including `config.tools` and the structured-state instruction (F-03, F-04).
5. **Memory-dependence test**: for every scored turn, assert whether the answer depends on earlier turns, and fail the suite if fewer than a stated share do (F-05).
6. **Strategy equivalence tests** for sliding window with N = 0, and for structured state with `previousAnswer` disabled (to quantify F-04).
7. **Export limits**: export a multi-run, long/large result with snapshots (F-07), and a memory budget test.
8. **Order balance**: assert that random order is balanced across repetitions (F-11).
9. **Failure-class tests**: empty content versus HTTP error versus strategy-output versus request-limit, with an assertion on how each is scored and whether later turns are marked (F-12).
10. **Abort and timeout**: a hung `generate` that never resolves, with cancellation (F-13).
11. **Tool pruning with mixed text and function-call messages** (F-21).
12. **Independent oracle for the scenario.** The scenario tests check explicit winners (good) but through the same `optimalFlights` implementation. Add a second implementation (such as the one in Appendix C) that works from raw templates.
13. **Dataset determinism across engines** (F-23).
14. **A "both-turn" test for claims versus tool calls** once F-08 is implemented.

Tests that could pass while results are wrong: any test that runs the mock with `reportCache: true`; the benchmark smoke test (a perfect mock model always selects correctly); the cost tests (always have `candidatesTokenCount`).

---

## 9. Performance and memory observations

Measured with the mock model in Node 24 (`chars/4` token estimate, long scenario, large dataset, full history, snapshots on). The browser adds Angular signal and DOM overhead.

| Metric | Value |
| --- | --- |
| Requests per long/full-history run | 76 |
| Request-snapshot JSON for that run | 48.4 MB (about 97 MB as UTF-16) |
| Heap growth for that run | about 109 MB |
| Last request prompt (estimate) | about 300k tokens |
| JSON export with snapshots, one run | 154 MB |
| 4 runs: heap / JSON export with snapshots | 433 MB / `RangeError: Invalid string length` |
| JSON export without snapshots, 4 runs | 1.5 MB |
| Search result size small / medium / large | 6.4k / 19.4k / 59k chars (about 1.8k / 5.5k / 16.8k tokens at 3.5 chars per token, a rough estimate) |
| System prompt plus tool declarations | about 2.9k chars |

Complexity notes:

- Snapshot storage is O(n²) in conversation length for strategies that keep history (F-07). Each request deep-copies (`structuredClone` in `copyContents`, `JSON.parse(JSON.stringify)` and `walk` in `sanitizeSnapshot`, `deepFreeze`), so peak transient memory per request is several times the request size.
- `runMetrics` and `buildRun` recompute totals over all records after every turn (`runner.ts:L137-166`, `L307-328`), and the UI recomputes `summarizeStrategies` in several `computed` values on each update. Fine at the sizes above, noticeable if repetitions rise to 50 with snapshots.
- `JsonBlock` generates JSON only when opened (good). The inspector builds entries per selected request only.
- Build: initial bundle 708 kB raw (budget warning 750 kB, error 1 MB), lazy benchmark chunk 70 kB.

---

## 10. Recommended remediation order

Fix in this order (earlier items change the validity of later runs):

1. **F-01** Correct the cache ratio and uncached figure, add coverage, tests with mixed fixtures. Capture one real raw `usageMetadata` set to settle Q1.
2. **F-03** Remove the answer from the tool declaration and widen the leak tests.
3. **F-02** Define and implement the denominator policy for incomplete runs, and flag them in charts and CSV.
4. **F-04 and F-10** Decide the E and system-prompt policy (generic schema, ablations), update README.
5. **F-05 and F-17** Add the stateless control arm and memory-dependent decisions. Document the reference as an upper bound.
6. **F-06 and F-11** Choose and implement the cache policy and counterbalanced order.
7. **F-07** Fix snapshot memory and the export. This must precede any large run.
8. **F-12, F-13, F-14** Failure classification, timeouts, token and cost ceilings.
9. **F-08** Claim-versus-selection diagnostics and per-strategy verdict distribution.
10. **F-15, F-16, F-20** Statistics presentation, provenance fields, thinking control.
11. **F-09, F-18** Dataset shuffling and larger filler, then re-baseline.
12. Low-priority items and documentation (F-21 to F-27).

---

## 11. Open questions requiring human decisions

- **Q1.** May I (or you) send one or two real requests with a disposable key and record the raw `usageMetadata` for each strategy, to confirm that an absent `cachedContentTokenCount` means zero and that `candidatesTokenCount` is present for function-call responses (F-01, F-19)? I did not call the API, as instructed.
- **Q2.** Is the study about **retention** (does the agent remember earlier requirements) or about **interference and cost** (does stale material hurt)? The current scenario answers the second. The first needs memory-dependent turns (F-05).
- **Q3.** Should the structured-state strategy be shown as a best-case oracle schema, or should the comparison use a generic schema (F-04)?
- **Q4.** Which failure policy: stop the run on the first exhausted failure, or continue and mark? Are empty model responses model errors or infrastructure errors (F-02, F-12)?
- **Q5.** Should provider caching be part of the measured outcome (report observed), or be neutralized (per-run nonce)? Both can be reported, but the headline needs a choice (F-06).
- **Q6.** Is the requirement-list rule in the system prompt a deliberate part of Steve (F-10)?
- **Q7.** What is the accepted budget in dollars for the large experiment, so that the ceiling in F-14 can be set?
- **Q8.** Which models and temperature settings does the article cover (F-16, F-20)?
- **Not verified:** the thought-signature placeholder `skip_thought_signature_validator` used for injected function calls (`benchmark/inject.ts:L8`). I could not retrieve the relevant documentation page, so the placeholder is taken from the repo comment. The implicit cache floor for `gemini-3.5-flash-lite` is not listed on the caching page I retrieved.

---

## 12. Direct answers

**Can the current benchmark results be trusted?**
Partly. Per-request token counts, request and tool-call counts, per-turn verdicts, and the cost of complete runs are sound. Cache hit percentages (F-01), accuracy of any run that did not finish (F-02), absolute accuracy (inflated by F-03 and by stateless-solvable turns, F-05) and any statement about retention or about structured state beating other strategies (F-04, F-05) are not yet trustworthy.

**Which metrics can safely be published today?**
Input, output, thinking and total token sums, request counts split by purpose, tool-call counts, estimated cost (with the "estimate, not a bill" caveat and only for runs without `usageIncomplete`), per-turn prompt size, and per-turn verdict labels for completed runs. Report them with their setup (dataset profile, cache state unknown) and without causal language.

**Which metrics require corrections first?**
Cache hit ratio and uncached input (F-01), accuracy and pooled accuracy for incomplete runs (F-02), cost per correct and tokens per correct (F-15), state mismatch counts for structured state (F-04), and anything labelled "reference" compared as if equivalent (F-17).

**Which observed differences may be artifacts of the implementation?**
- A cache-hit gap between strategies, particularly the 70.7% (full history) versus structured state: the denominator covers only 14.2% of E's input tokens.
- Accuracy differences driven by runs that stopped early or hit the request cap.
- An advantage of structured state that comes from its evaluator-aligned schema and its previous-answer channel.
- Differences in the number of `missing-selection` verdicts that come from tool-call habits, not decision quality (F-08).
- Cost and latency differences from execution order and warm provider caches (F-06, F-11).
- Differences between dataset sizes that come from fixed answer positions and ID shape (F-09).

**What must be fixed before running a large experiment?**
F-01, F-02, F-03, F-07, F-13 and F-14 are blockers (wrong metric, wrong denominator, answer leak, export loss, hangs and uncapped spend). F-04, F-05, F-06 and F-11 must be decided and documented, because they determine what the results mean.

**What additional experiments would improve confidence?**

1. A **stateless control**: current message only, window = 0, no previous answer. Gives the floor that every strategy must beat.
2. **Memory-dependent turns** with a unique answer, and a retention curve (distance between statement and use).
3. **Ablations**: without the requirement-list rule, without the previous-answer channel for E, with a generic state schema, with and without a per-run nonce.
4. **Cold versus warm** cache runs and balanced order (Latin square), with at least 10 repetitions per condition.
5. **Shuffled search results and opaque IDs** for the dataset-size effect, then larger controlled-context filler (50k to 500k tokens).
6. A second and a third model, and a second scenario.
7. Paired per-turn analysis with run-level bootstrap intervals.
8. Replay of recorded real responses through the whole pipeline in CI.

---

## Appendix A. Verified as correct

- **Ground truth.** 24 scored decisions agree with an independent solver (Appendix C) in the small, medium and large profiles. Expected winners are unique in every profile. The fixtures, the evaluator and the solver agree. Boundary cases hold (t05 F13 layover exactly 300 minutes is accepted for "at least five hours"). Time comparisons use zero-padded `HH:mm` strings correctly. Layover durations are derived from consecutive segment times, not stored. Country and airport exclusion apply to layovers only, which matches the prompts. Baggage requirement parses `N x` correctly.
- **Persistence of requirements across turns.** Reading each prompt and carrying requirements manually reproduces the fixtures in all cases. Removal turns (t02, t09 to t11, t13, t14, t17, t22, t23, t26 to t29) are handled consistently. Chat turns carry the previous constraints and are unscored.
- **Evaluator rules.** `evaluateTurn` uses only selections of the final successful attempt of the turn; invalid IDs, wrong-date IDs and unknown flights are classified; ties are accepted; infrastructure errors are separate.
- **Agent loop.** Parallel function calls are answered in order in one user content. Model content is stored exactly as returned, so thought signatures survive. A request limit, an API failure and a strategy failure all roll back history, selection and strategy state. `busy` is cleared in `finally`.
- **Strategies.** Sliding window keeps exactly N completed turns plus the full current turn (window = 0 works). Summarization triggers at completed turns 3, 6, 9 and so on, summarizes only turns leaving the verbatim window, is rolling (the previous summary is the input), is bounded by "under 250 words", and is restored on failure. Structured state sends the previous state and the latest user message to the extractor, updates once per turn, and sends the state, the current message, the current turn's tool calls and the previous answer to the agent. The current message is not duplicated. Full history is an unmodified deep copy.
- **Accounting.** Failed attempts, retries and rolled-back turns keep their usage. Overhead is counted. `promptTokenCount` is never added to `cachedContentTokenCount`. `totalTokenCount` is taken from the API. Latency excludes deliberate delays and back-offs. The SDK does not retry silently (no `retryOptions`).
- **Pricing.** `gemini-3.5-flash-lite`: input $0.30, cached $0.03, output (including thinking) $2.50 per million tokens. `gemini-3.1-flash-lite`: $0.25, $0.025 and $1.50. Both match <https://ai.google.dev/gemini-api/docs/pricing> as retrieved on 2026-12-29 (it redirects to `aistudio.google.com/docs/pricing`). Neither Flash-Lite model has a context-length price tier on that page. Cache storage fees are correctly noted as not modelled.
- **Statistics primitives.** `mean`, sample SD, seeded shuffle reproducibility, pooled ratios over runs, and null-versus-zero formatting.
- **Security.** The API key is held in one private field and sent in the `x-goog-api-key` header (SDK source). It is redacted by exact match and by pattern in snapshots, errors, strategy state and exports. All model text is rendered by Angular interpolation (no `innerHTML`, no sanitizer bypass, no Markdown). There are no external scripts, fonts or analytics. The only outbound link uses `rel="noopener noreferrer"`. There is no Content-Security-Policy meta tag (an optional hardening).
- **Isolation.** Each run gets a new `Agent`, `ConversationHistory`, `FlightTools` and strategy instance. The reference uses a new agent for each scored turn.
- **Build and tests.** `npm test`: 12 files, 162 tests passed. `ng build` (to a temporary directory): succeeded.

## Appendix B. Token accounting trace

1. Gemini response, `usageMetadata` (`GeminiClient.generate`, `gemini-client.ts:L34-40`).
2. `normalizeUsage` (`agent/usage.ts:L14-25`): absent becomes `null`.
3. `RequestRecord.usage` plus the raw sanitized `rawUsageMetadata` (`agent.ts:L319-336`). Failed requests keep usage when the response had any (`agent.ts:L342-362`).
4. Per turn: `summarizeRequests(records)` over every attempt of the turn (`runner.ts:L536`).
5. Per run: `summarizeRequests(allRecords)` (`runner.ts:L144`), then accuracy fields.
6. Per strategy: `combineTotals(runs)` (`aggregate.ts:L51`), sums everything, pools the ratio from summed basis values.
7. UI: `results-table.ts` (cached % from `s.cacheHitRatio`), charts, turn matrix. Exports: `export.ts` `TOTAL_HEADER`.
8. Cost: `estimateCost(records, pricing)`, computed per run from the same records and added in `combineTotals`.

Double counting: none found (input includes cached, thinking is separate from candidates, `totalTokenCount` is taken as reported). Missing categories: `toolUsePromptTokenCount` is not summed in benchmark totals (not used by local function tools). Missing-field handling is inconsistent: cache ratio drops requests, cost treats absent as uncached, `candidatesTokenCount` absent drops the request from cost (F-01, F-19).

## Appendix C. Ground-truth verification (small profile; medium and large identical)

"Eligible" is the number of flights satisfying every constraint. "Load-bearing" lists the constraints whose individual removal changes the winner. "Needs history" is whether a stateless solver (current message plus system-prompt defaults) would get the same winner.

| Turn | Winner | Eligible | Runner-up / margin | Load-bearing constraints | Needs history |
| --- | --- | --- | --- | --- | --- |
| t01 | F03 | 1 | none | required layover | no |
| t02 | F06 | 11 | F07, +22 EUR | none | no |
| t03 | F09 | 1 | none | required layover | no |
| t04 | F03 | 5 | F02, +12 EUR | countries, earliest, arrival | no |
| t05 | F13 | 1 | none | min layover | no (stateless also gives F13) |
| t06 | F03 | 5 | F02, +12 EUR | bag, countries, earliest | no |
| t07 | F10 | 1 | none | countries, earliest, arrival | **yes** (stateless gives F01) |
| t09 | F02 | 1 | none | direct | no |
| t10 | F03 | 1 | none | bag, countries, earliest | no |
| t11 | F02 | 5 | F04, +115 min | cabin | **yes** (stateless gives F01, F02 or F16) |
| t13 | F03 | 1 | none | none (redundant) | no |
| t14 | GDN-AMS-S01 | 15 | -015, +31 EUR | bag, countries, earliest | no |
| t15 | GDN-CPH-S01 | 13 | -008, +5 min | cabin, bag, earliest | no |
| t17 | GDN-ARN-S01 | 10 | -005, 3h55 earlier | cabin, bag, arrival | no |
| t19 | GDN-OSL-S01 | 6 | -022, 295 min shorter layover | bag, earliest, arrival | no |
| t20 | F12 | 3 | F13, +50 EUR | cabin, airlines | no |
| t22 | F09 | 5 | F03, +7 EUR | bag, earliest | no |
| t23 | F09 | 5 | F03, 25 min shorter layover | cabin, bag | no |
| t24 | F03 | 1 | none | required layover | no |
| t26 | F02 | 1 | none | direct, earliest | no |
| t27 | F01 | 2 | F02, +70 EUR | direct | no |
| t28 | F16 | 1 | none | cabin | no |
| t29 | F01 | 11 | F05, +32 EUR | excluded airports | no |
| ctx | F13 | 1 | none | min layover | no |

Notes:

- Arithmetic on margins uses the diagnostic output (price difference, minutes). The t17 runner-up leaves 3h55 earlier than the winner (key −895 versus −1130).
- Distractor extras in medium and large are eligible for at least one BCN turn in 128 of 134 cases and never optimal (guarded).
- The four story routes (AMS, CPH, ARN, OSL) have no extras in any profile and are not covered by the guard (generated flights on these routes come from `generateRoute(spec, DATASET_SEED)` without `accept`, `dataset/index.ts:L71`). The AMS price (57 EUR against a generated economy floor of 59), the CPH duration (55 min against a minimum generated leg of 60) and the OSL layover (9h20 against a generated maximum of 9h00) are protected by generator bounds. The ARN winner (departs 18:50) is protected only by the current random draw: a generated flight leaving 18:55 to 19:00 and arriving by 20:00 could beat it if the leg time allows. Only the explicit-winner tests guard this.
- Alternative readings of ambiguous prompts (t04 "avoid Austria", t05 "remaining requirements", t26 Austria after t22, t29 "Charleroi") do not change any winner.

## Appendix D. Diagnostics run

All in `%TEMP%\cel-diag\` (outside the repository; bundled with the repo's `esbuild`, run with Node 24, mock model only).

| Script | Purpose |
| --- | --- |
| d1 | Independent solver from raw templates for every scored turn and profile; positions of winners in search output; search size. |
| d2 | Load-bearing constraints, naive baselines, dataset duplicates, validator, extras. |
| d3 | Structure of the distractor extras (cheap extras by layover, business extras). |
| d4 | Strategy contexts with the mock model: sliding window, summarization timeline, structured-state prompts, tool pruning with mixed messages. |
| d5 | Runner behaviour: order, retries and rollback, request cap, partial-run accuracy, cache metadata, observed numbers, memory. |
| d6 | Export of 4 long/large runs (RangeError). |
| d7 | Size of the controlled-context filler. |
| d8 | Stateless-solver check for t05, t07, t11. |

External sources consulted (retrieved 2026-12-29): the Gemini pricing page (<https://ai.google.dev/gemini-api/docs/pricing>), the context caching guide (<https://ai.google.dev/gemini-api/docs/caching>), and the `@google/genai` 3.12.0 type definitions and source in `node_modules`. The `ai.google.dev` URLs redirect to `aistudio.google.com/docs/...`, which is where the content was fetched.
