# Context Engineering Lab

_Explore the hidden cost of AI agent memory._

An interactive lab for watching what happens to an AI agent's context, token usage and latency as a conversation grows. It accompanies the article "Why Your AI Agent Gets Dumber (and More Expensive) Over Time".

You chat with **Steve**, a deliberately simple travel agent working for an indecisive conference speaker. A **Context Inspector** shows every request sent to Gemini: the exact context, the raw response and the usage metadata the API returned.

The app is also a reproducible experiment. It compares five **context management strategies** and two **control conditions** on scripted conversations, scores every decision against deterministic ground truth (no LLM judge), and exports the raw measurements. The default workflow is a single-model benchmark. Two optional extensions are off unless you turn them on, and they are independent of each other: **model comparison** (run the same experiment with several models) and **hybrid architectures** (the model interprets the requirements, TypeScript selects the flight).

> **Research questions:** how do context management strategies affect (1) token consumption, latency and decisions that are disturbed by obsolete material, and (2) the retention of requirements stated many turns earlier? Nothing in the app assumes a particular strategy wins. Unexpected results are results.

> **Status:** Steve is a tool-using agent that searches a built-in, **fictional** flight database through Gemini function calling. Nothing is real and nothing is booked. The app has two modes, **Playground** (chat and inspect) and **Benchmark** (run and compare).

Read [METHODOLOGY.md](METHODOLOGY.md) before you quote a number. It explains what is measured, how correctness and the token figures are defined, and what the results cannot show. [REVIEW.md](REVIEW.md) is the independent audit of the first version and [REMEDIATION.md](REMEDIATION.md) records what was changed because of it.

## Run locally

Requirements: Node.js 20.19+, 22.12+ or 24+ and npm.

```bash
npm install
npm start          # http://localhost:4200
```

Other commands:

```bash
npm run build      # production build in dist/context-engineering-lab/browser
npm test           # unit tests (Vitest). They use a mock model and never call the API.
```

`npm start`, `npm run build`, `npm test` and `npm run watch` first run `scripts/build-info.mjs`, which records the git commit, whether the working tree has uncommitted changes, the application version and the installed Google Gen AI SDK version for the exports. It needs no network, does not fail the build when git is missing (a ZIP download, a shallow clone, a static deployment) and writes an ignored file, so it never leaves a tracked change. Missing values are the explicit string `unavailable`. The header shows the version and short revision, for example `v0.5.0 · 1a2b3c4`. Experiments that you publish should come from a **committed** tree (`+dirty` in the header means they would not).

For running experiments (smoke test, retention, interference, controlled context length, the Structured State ablation), see [EXPERIMENTS.md](EXPERIMENTS.md).

The build output is a static site. Host `dist/context-engineering-lab/browser` on any static host. There is no backend.

## Bring your own key

1. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/apikey). Use a **restricted, disposable key** and delete it after your experiments.
2. Click **Add API key** in the header and paste it.

How the key is handled:

- It stays in memory only. It is never written to localStorage, sessionStorage or IndexedDB, and reloading the page forgets it.
- Requests go straight from your browser to Google. There is no backend, and using the app can incur API costs. **Benchmarks send many requests. Read the estimate and the limits before you press Start.**
- Keys in a browser can be read by anyone with access to the session, by malicious extensions or through XSS. Don't use a valuable key, and don't use it on a shared machine.
- Inspector snapshots, error messages and exports are sanitized. Anything shaped like a Google API key, and the loaded key itself, is replaced with `[REDACTED_API_KEY]`. Credential-like fields are removed from export metadata.
- The app loads no third-party scripts, fonts or analytics. Charts are plain SVG.

## The model

The default is `gemini-3.5-flash-lite`, the inexpensive stable Flash-Lite model in the [official model list](https://ai.google.dev/gemini-api/docs/models). Pick another from the header list or type any model ID. `gemini-3.8-flash` is a supported model too: select it in the header and use it alone, in Playground or Benchmark, with no further setup. Each request records the model it used, and the model version the provider reports for the response when it reports one. **A benchmark uses one model, the one in the header, unless you turn on [Compare models](#optional-compare-models).** Every condition uses the same generation settings.

What the app knows about a model (the thinking levels it accepts, deprecated settings) comes from the official documentation (`agent/model-capabilities.ts`). Gemini 3.8 Flash accepts the thinking levels low, medium and high and rejects `minimal`: the app tells you before the benchmark starts and never rewrites the setting. Temperature and the thinking budget are documented as deprecated for the Gemini 3.5 and later models. They are still sent exactly as you configured them, with a warning. A model that the app does not know is not restricted at all. The provider's own defaults can differ between models (for instance the default thinking level), and the app never claims that they are identical.

Generation settings are **provider defaults unless you set them**. The setup offers temperature, a thinking level (Gemini 3) and a thinking budget. Only a setting that you chose is sent, and exports list exactly those. The app does not force a temperature and does not make the model deterministic.

## Playground mode

Send messages to Steve and watch the Context Inspector. Before the first message you can choose a **context strategy** (and its settings) and a **dataset size** for the Gdańsk to Barcelona route. Both are fixed once the conversation starts. Press **Reset session** to change them. The playground does not send requests while a benchmark is running.

The **Strategy** tab of the inspector shows the full recorded history next to the effective context that was actually sent, which turns the strategy dropped, summarized or stripped of tool output, plus the generated summary and the structured state.

## Context strategies

All strategies read the same `ConversationHistory`, which is never modified. Each builds the **effective context** for every request. Strategies D and E also make their own model requests. Those are recorded like any other request (with a purpose of `summarization` or `state-extraction`) and counted in the strategy's totals.

| Strategy                   | What the model sees                                                                                                                                                                                                                                                                  | Overhead                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| **A. Full history**        | Everything: messages, tool calls, tool results. The baseline.                                                                                                                                                                                                                        | none                       |
| **B. Sliding window**      | The last N completed turns (default 2) and the whole current turn. Turns are never split, so a call is never separated from its result. Nothing from dropped turns is kept.                                                                                                          | none                       |
| **C. Tool result pruning** | Every user message and all assistant text of completed turns, but no function call or function response parts. A message that held text and a call keeps its text. The current turn is untouched. There is no hidden cache of old search results.                                    | none                       |
| **D. Summarization**       | A rolling summary plus the most recent turns. After every 3 completed turns (configurable) the turns outside the 2 most recent (configurable) are folded into the summary. The current turn is never summarized, and the summary is written once per turn.                           | 1 request when it triggers |
| **E. Structured state**    | A JSON state of the current requirements, the current user message and the current turn's tool calls. A separate schema-constrained request updates the state from the previous state and the latest message. By default Steve also sees his own previous answer, so "that flight" still has a meaning (setting `includePreviousAssistantResponse`, see below). | 1 request per turn         |

The state and summary are written by the model, never by the evaluation layer, and are never corrected with ground truth. Strategy state is restored when a turn fails, so a rolled-back turn leaves no trace.

**Structured state is domain specific on purpose.** Its schema has the concepts of a flight search (excluded countries, earliest departure, checked baggage, layover limits). That domain knowledge is part of what the lab measures. The schema and the extraction prompt contain general travel concepts only: no scenario entity, no example answer, no airport or country mapping, and the strategy never sees the expected state. See [METHODOLOGY.md](METHODOLOGY.md#context-strategies).

**Structured state ablation.** The previous answer is a second information channel. The setting `includePreviousAssistantResponse` (default on, the behaviour of earlier versions) turns it off, and the setup offers **Compare both (two conditions)**. The two configurations run as separate conditions of one benchmark, named *Structured state + previous response* and *Structured state only*, with separate runs, rows, chart series and exports (identity `structured-state` and `structured-state#includePreviousAssistantResponse=0`). Everything else is identical: the extraction request, the system prompt, the tools and the evaluation. See [METHODOLOGY.md](METHODOLOGY.md#structured-state-ablation-includepreviousassistantresponse).

### Optional: hybrid decision architectures

Two more conditions are available in Benchmark mode, **off by default**. They are not context strategies and not controls. They are a separate family in which the model only **interprets** the travel requirements and deterministic TypeScript **searches, filters and selects** the flight. See [METHODOLOGY.md](METHODOLOGY.md#hybrid-decision-architectures) before comparing them with strategies A to E.

| Architecture                                       | What the model sees in its single request per turn                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F. Full history + deterministic selection**      | The earlier conversation as text (your messages and the previous deterministic answers) and the latest message. It rebuilds the requirements every turn. No previous extraction is passed on. |
| **G. Incremental state + deterministic selection** | The previous extracted requirements and the latest message, laid out exactly as Structured State lays them out. No conversation and no previous answer.                                       |

The model never receives a flight, never ranks flights and never produces a flight ID. It returns a schema-constrained set of requirements plus `selectionRequested`, its own reading of whether the message asks for a flight. The scenario's scored flag is never used for that. After strict validation, one shared solver (`agent/hybrid/solver.ts`) applies every hard constraint, ranks the eligible flights by the extracted objective (cheapest by default when none was extracted, and the result says so), breaks ties by price, duration and flight ID, and returns no selection when nothing is eligible. The selection goes through the same `selectFlight` path that the evaluation reads. The reply is generated by code. They run on every turn, scored or not, and need exactly one model request per ordinary turn. Both can run alone with a single model, with or without model comparison.

### Control conditions

Two controls run next to the strategies. They are not context strategies and are never ranked. Neither is a bound that a strategy must stay below.

- **Informed reference.** Every scored turn starts a new session with a complete, correct restatement of the requirements that are active at that turn, and no history. It tells you what the model does when it is told exactly what the traveller needs.
- **Current message only.** Every scored turn starts a new session with the base system prompt, the standard tools, the original user message and that turn's own tool calls, and nothing else. It is the stateless baseline: it shows how far a scenario can be solved without memory.

## Benchmark mode

The simple workflow is a **single-model benchmark**: pick a model in the header, select one or more strategies, press Start. Model comparison and hybrid architectures are optional extensions that you can ignore (see [Optional: Compare models](#optional-compare-models)).

Switch with **Benchmark** in the header. Configure:

- scenario and length, dataset size, one or more strategies (with settings), the two controls, repetitions
- execution order: **counterbalanced** (default), seeded random or fixed
- search result order: **seeded shuffle** (default, one permutation per repetition) or the dataset order
- the base system prompt (default, or the experimental requirement-list variant)
- optional delay between turns and between runs
- limits: total requests (default 300), total reported tokens (default 2,000,000) and an estimated spend in USD (off by default, needs prices), plus requests per turn, retries after infrastructure failures and a request timeout (default 120 s)
- generation settings: temperature, thinking level, thinking budget (blank means provider default)
- for "Same task, more context": the size of the filler in tokens
- optional prices for a cost estimate

Before you start, the app shows the number of conversation turns and the possible number of model requests including strategy overhead. **Nothing starts until you tick the confirmation and press Start.** You can cancel at any time and keep the partial results. Cancel aborts the request in flight.

Every run starts with a fresh agent, an empty history and empty strategy state. Runs are sequential. Within each repetition every condition runs once. Counterbalancing uses a balanced Latin square (Williams design), so each condition takes each position equally often and follows each other condition equally often. That is balanced only when the number of repetitions is a multiple of the number of rotations. The app tells you when it is not. The app never adds random prefixes or otherwise tries to defeat caching.

> **Provider caching is shared.** Gemini implicit caching is project wide and best effort. Runs, repetitions and strategies can share cache entries, and a fresh application session is **not** a cold cache. Cached tokens, cost and latency depend on prompt size, prefix stability and run order as well as on the strategy. The app records the order, the timestamps and what the API reports, and does not claim isolation.

### Optional: Compare models

Tick **Compare models** in the Benchmark setup (unchecked by default) to run the same experiment with several models. The header model becomes the first model. Add other models with one click (Gemini 3.8 Flash is offered first) or type any model ID. Duplicates are refused, and a comparison needs at least two distinct models. Nothing starts until you press Start, and the run panel then also shows the active models, the conditions per model, the experimental cells, the planned runs, the repetitions a balanced block needs and the applicable prices of each model. Enabling a comparison multiplies the requests and the cost.

- With the box unticked, additional models that you configured earlier take no part in execution, estimates, limits, rotations, results or exports. Ticking it again brings them back. Toggling it changes nothing else in the setup.
- The benchmark is the product of **active models x selected conditions x repetitions**. Each run uses one model for every request, including summarization and state extraction. Order policies work over the complete cells (a Williams design over models x conditions). Limits and the spend limit apply to the whole benchmark, with each model's own prices.
- Generation settings are shared and are checked against every active model before the start.
- Results gain a **Model comparison** section (only when several models ran) with two perspectives: _within a model_ (strategies and architectures) and _across models_ (the same condition under each model). There is no single ranking. A focus filter hides cells without rerunning anything. Controls stay apart.
- A response whose reported model version differs from the requested ID is flagged.

### Failures

Every failure has a kind: rate limit, network, timeout, other API error (infrastructure), model returned nothing, invalid structured output, agent loop exhaustion (model), cancelled, budget. They are never mixed.

- Infrastructure failures are retried up to the configured limit with a back-off. They are never counted as wrong decisions.
- What the model returned is not retried. An empty reply, unusable structured output or a loop is a **model failure**, counted as an incorrect decision.
- A failed turn is rolled back, so the run **stops** and its remaining decisions are unavailable. Other runs continue.
- Every planned decision is correct, incorrect or unavailable. An incomplete run is labelled, excluded from rankings and kept everywhere else.
- The usage of failed attempts is still counted.

### Results

- **Comparison table** (complete runs only), kept to the primary measures: **decision accuracy** (optimal decisions, mean over runs, with the standard deviation only for two or more runs), **hard constraints satisfied** (raw count and percentage, optimal or not), total tokens, **reported cached input %** (hover for the metadata coverage), model requests, latency and estimated cost. A selector switches the resource columns between the **full conversation**, the **scored turns** and the **unscored turns**. Controls are listed apart and are labelled when they execute fewer turns (they skip the unscored turns on purpose). Restricting the view to scored turns does **not** isolate the cost of decision making: unscored turns still shape the context of later requests.
- **Details of a condition** (open a row): the resource breakdown for all three views with turn counts, tokens and cost per correct decision (full conversation and scored turns), optimal versus valid-but-suboptimal versus violating decisions, the **violations by constraint** (active, checked, violated, rate), the accuracy by counterfactual memory dependence, and the runs.
- **Accuracy by memory dependence**: optimal decisions among all evaluated, strongly, weakly and not memory dependent decisions, with raw counts. Even strong dependence does not prove that a correct answer retrieved the memory.
- **Reliability table** (every run): decision accuracy among judged decisions, **completion** (judged / planned), **end-to-end success** (correct / planned), failure types, retries, tokens and cost of all runs.
- **Per-turn matrix**: rows are turns, columns are conditions. Each cell has a text label. Click a cell for the prompt, the expected requirements and flights, what Steve selected, violated constraints, whether the hard constraints were satisfied, selection and claim diagnostics, whether the scenario says the turn needs earlier turns, its **counterfactual memory class** (strong, weak or independent) with the remembered requirements, their source turns, retention distances, expected optimal flights and the counterfactual optimal flights of every test (evaluator metadata, never sent to the model), the measured context size, tokens, the exact context that was sent, and the summary or state.
- **Charts** (SVG): input tokens per turn, cumulative tokens, prompt size per request, decision accuracy of complete runs, estimated cost per complete run.
- **Export**: see [Exports](#exports).

An example. A run plans 13 scored decisions, two are correct, then the API fails. The app shows decision accuracy 2/2 (100%), completion 2/13 (15.4%), end-to-end success 2/13 (15.4%) and the status Incomplete. It does not show 100% as a result.

### Metrics

Metrics use only the `usageMetadata` Gemini returns. Nothing is estimated from text length. A field the API did not report is missing (a dash, "not reported", or an empty cell), which is different from a reported `0`. The raw `usageMetadata` is kept as returned.

- Input tokens are `promptTokenCount`, which already includes cached tokens. Cached tokens are never added to it a second time. Thinking tokens are reported apart from output tokens.
- **Reported cached input %** is the cached tokens the API reported divided by **all** known input tokens. It is not presented as an exact cache hit ratio: a request that omits the field counts as "not reported". **Metadata coverage** (the share of input tokens in requests that carried the field) is shown next to it. The **conditional ratio** (cached over input of requests that carried the field) is only a diagnostic and is exported as such.
- Latency is the sum of request latencies. Intentional delays and retry back-offs are never included. End-to-end turn time is also recorded.
- **Tokens per correct decision** and **cost per correct decision** use the total of the complete runs, overhead included. They are reported for the full conversation and for the scored turns only, and are unavailable (never zero) when there is no correct decision or a total is unknown.
- **Hard Constraint Satisfaction Rate** is the share of evaluated decisions whose final selection meets every mandatory constraint, optimal or not. Decision accuracy is unchanged. See [METHODOLOGY.md](METHODOLOGY.md#hard-constraint-satisfaction-rate-hcsr). They are reported for the full conversation and for the scored turns only, and are unavailable (never zero) when there is no correct decision or a total is unknown.

### Cost estimates

Costs are estimates from list prices per million tokens (uncached input, cached input, output, and optionally a separate thinking price). They are not bills. Free-tier use is not free inference, so the estimate always uses paid list prices.

Presets exist only where the official page was checked: `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` (Standard tier, paid, text input, checked 2026-12-29 at <https://ai.google.dev/gemini-api/docs/pricing>) and `gemini-3.8-flash` (below). Each preset records its model, tier, prices, the dates it applies, its source URL, the date it was verified and a stable ID. For any other model, enter the prices by hand.

`gemini-3.8-flash` has two price schedules (Standard, paid, text, USD per 1M tokens, source <https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash>, verified 2026-12-29):

| Schedule                                       | Uncached input | Cached input | Output (including thinking) |
| ---------------------------------------------- | -------------- | ------------ | --------------------------- |
| `gemini-3.8-flash:standard:through-2026-12-31` | 0.75           | 0.075        | 3.75                        |
| `gemini-3.8-flash:standard:from-2027-01-01`    | 1.50           | 0.15         | 7.50                        |

The page does not name a time zone, so the app compares UTC calendar dates. The button in the setup suggests the schedule that applies today. The other schedules are under **Advanced pricing**, for a reproducible comparison with a past or future schedule. The prices you choose are **frozen when the benchmark starts** and stored in the result (`pricingPlan`): nothing is recalculated later with other prices. An estimate that uses a schedule other than the one that applies on the start date is labelled in the results. A **spend limit** never uses such a comparison schedule. It uses the schedule that applies on the start date, or the prices you typed in, and when neither exists for a model the app explains it before the start and refuses to run. Prices of one model are never applied to another.

A missing token category never discards the known ones. A cost shows "≥" when a category was unavailable (a lower bound) and "~" when part of it rests on an assumption, for example a prompt without a cached count priced as uncached. Never read a cost with either mark as a total.

## The scenarios

Scenarios are plain TypeScript fixtures in `src/app/scenarios/`. Each is versioned. Changing a prompt or an expectation must bump the version.

### The Conference Speaker From Hell (1.0.0)

An indecisive developer speaker flies from Gdańsk to Barcelona on **2027-06-12** and changes their mind every message. Steve keeps his dry humour. There are three lengths: short (5 turns), medium (15) and long (30). Each is a prefix of the next. It is a naturalistic conversation that measures **interference, decision quality and resource use**. It contains chatty, unscored turns and explicit cancellations of requirements, so an agent that keeps obsolete information gets caught.

It does **not** test retention well: most messages restate every active requirement, and 21 of its 23 scored decisions can be solved from the current message and the system prompt. Only turns 7 and 11 depend on earlier turns. Use the next scenario for retention.

### Steve, I Already Told You That (1.0.0)

A scenario for **retention**. The traveller states "I absolutely refuse to leave before 9 AM, and I always travel with checked luggage" in the first message and never repeats it. Later turns add a Paris lunch, upgrade to business, revoke the lunch, return to economy, add a temporary deadline and revoke it, change destination (Amsterdam, Stockholm, Oslo, Rome, Zurich and back), add and revoke an airline rule, update the 9 AM rule to 8 AM, revoke and restore the luggage, add distractions, and state a tolerance ("long layovers don't bother me") that must not become a requirement. Short, medium and long use 5, 15 and 30 turns.

Each scored decision is also classified by **counterfactual tests** as **strong** (forgetting a remembered requirement gives an optimal set that does not overlap the real one), **weak** (the sets overlap, so the same flight can be right either way) or **independent**. On the reference (small) dataset the long scenario has 18 strong, 2 weak and 1 independent decisions, and on the medium and large datasets all 21 are strong. See [METHODOLOGY.md](METHODOLOGY.md#strong-weak-and-independent-memory-dependence-counterfactual-classification).

At least 70% of the scored decisions in every length need earlier turns. This is proven by tests, not claimed: for every such decision the best flights computed from the current message alone differ from the real best flights in every dataset profile, and forgetting at least one retained requirement changes the answer. Retention distances from 1 turn to more than 10 turns, and nine kinds of memory challenge, are covered. The metadata (what to retain, what to forget, since which turn) is derived from the fixture and never sent to the model.

Two **paired variants** (`retention-paired-a`, `retention-paired-b`) have an identical final message ("Find me the cheapest eligible economy flight.") and identical flights, but one earlier requirement differs (checked luggage required, or carry-on only), and so does the correct flight. Run both with one strategy: an agent that answers both correctly used the history.

### Same task, more context (2.0.0)

One decision with the same dataset, requirements and expected answer, preceded by a configurable amount of neutral, unrelated conversation and tool output. The default sizes are 2, 8 and 20 turns. You can give a token target instead. The filler is deterministic, comes from fixtures, is stored with `injected: true`, and uses real tool output from other routes. It never mentions the task, a preference or a flight ID, and the assistant lines neither refuse to select nor select. The measured prompt size of every decision (the API's prompt token count at the first request) is recorded per turn, so report that instead of the number of filler messages. The decision is self-contained, so this scenario measures cost and interference, not retention.

## Evaluation (no LLM judge)

The evaluation engine (`src/app/evaluation/`, plain TypeScript) judges a turn using the flight ID that Steve passed to a **successful `selectFlight` call during that turn**. A selection made in an earlier turn never counts, so a stale selection cannot pass as a new decision. When several calls succeed in one turn, the last one counts.

- **Hard constraints:** origin, destination, date, earliest and latest departure, latest arrival, maximum price, cabin, required layover airport, excluded airports, countries and airlines, minimum and maximum layover, maximum stops, direct only, checked baggage.
- **Objectives:** cheapest, shortest, latest departure, longest layover. Mandatory constraints and objectives are separate.
- The set of optimal flights is computed from the dataset. If several flights tie, all of them are correct.
- Outcomes: **correct**, **suboptimal**, **constraint violation**, **missing selection**, **invalid selection**, **model failure** and **infrastructure error**.
- Tests check every scenario fixture against the dataset in all three profiles. Each scored turn has exactly one winner.

The tool call is the action. The app never turns text into a selection and never edits the reply. Per-turn **selection diagnostics** (no call, rejected calls, several selections, replaced or repeated selection, a flight that was never retrieved) and a **claim diagnostic** (does the reply say it selected the flight that was selected?) make visible when the words and the action differ. They are heuristics for reading transcripts and are never part of decision accuracy. See [METHODOLOGY.md](METHODOLOGY.md#action-versus-textual-recommendation).

**Ground truth isolation.** Expected flights, constraints and scores exist only in the evaluation layer and the exported results. The agent receives user prompts, the base system prompt, tool declarations and tool results, and whatever a strategy adds (a summary, a state block). Tests scan the system prompts, the tool declarations and their parameter schemas, the extraction and summarization instructions, the state schema and the text that strategies add, for flight IDs, expected answers, scenario entities and benchmark vocabulary.

## The flight database (fictional)

All airlines, flight numbers, times and prices are made up and generated deterministically. The schedule is identical for every date, so results never depend on the clock. A flight ID is the template ID plus the date, for example `F03-2027-06-12`. All times are local and all airports share one time zone. No flight crosses midnight.

- **766 itineraries** across 15 destinations from Gdańsk (BCN, AMS, CDG, FCO, BER, VIE, BRU, PRG, MXP, MAD, ZRH, CPH, ARN, OSL, GRZ) and the return routes. Every itinerary has an ID, origin, destination, times, duration, stops, layover airports and durations, airline, cabin, price in EUR, checked and carry-on baggage, and the country of every airport.
- The original 16 Gdańsk to Barcelona flights are kept, with their IDs and properties (`F01` to `F16`).
- The rest comes from a seeded generator (`agent/flights/dataset/generator.ts`) plus a few handcrafted itineraries for the benchmark story (`handcrafted.ts`). The same dataset version (`3.0.0`) and seed always produce the same flights. A test pins a fingerprint of the whole dataset, which every export records. A validator rejects impossible schedules, negative layovers, duplicate IDs and nonsensical routes.

### Dataset size as a variable

For the main GDN to BCN route, a **dataset profile** controls how many itineraries `searchFlights` returns: **small** (the original 16), **medium** (50) and **large** (150). The profiles are nested, and the selected one is fixed for the whole conversation or benchmark. The tool returns every matching itinerary of the profile. Other routes are the same in every profile.

The extra itineraries are plausible distractors, such as a Paris layover of 3h55 when the user wants four hours. A generated extra is accepted only if the answer to every protected GDN to BCN decision stays the same, and tests verify it for all profiles and all scenarios. Increasing the dataset size therefore changes the cost of finding the answer, not the answer. This design decision has a price: the extras are conditioned on the answers, so every extra that is cheaper than a winner breaks one of that decision's requirements. They are not a natural sample of flights.

The protected decisions are a frozen copy (`dataset/guard-fixtures.ts`). The dataset does not import the scenarios. A test fails when a scenario drifts away from the copy, which means: bump `DATASET_VERSION` and regenerate, or revert the scenario change.

### Search result order

In the dataset order the original flights come first, so the winner of a Gdańsk to Barcelona decision is always near the top of the list, whatever the profile. Benchmarks therefore shuffle the results by default: a seeded permutation derived from the base seed, the repetition and the query. All conditions of a repetition share one permutation, and different repetitions get different ones. Results are never sorted by eligibility or price. The dataset order stays available and reproduces the earlier behaviour. Positional bias is reduced, not removed: flight IDs keep their stable shape.

The original 16 flights, for reference:

| ID  | Route           | Airlines                   | Departs → arrives | Total   | Layover     | Cabin    | Price   | Checked bag  |
| --- | --------------- | -------------------------- | ----------------- | ------- | ----------- | -------- | ------- | ------------ |
| F01 | GDN → BCN       | Baltic Wing                | 06:05 → 09:30     | 3h 25m  | none        | economy  | 189 EUR | not included |
| F02 | GDN → BCN       | Baltic Wing                | 14:20 → 17:45     | 3h 25m  | none        | economy  | 259 EUR | 1 x 23 kg    |
| F03 | GDN → CDG → BCN | SkyNorth                   | 09:40 → 18:20     | 8h 40m  | CDG 4h 35m  | economy  | 247 EUR | 1 x 23 kg    |
| F04 | GDN → CDG → BCN | SkyNorth                   | 13:10 → 18:30     | 5h 20m  | CDG 1h 15m  | economy  | 298 EUR | 1 x 23 kg    |
| F05 | GDN → CDG → BCN | SkyNorth                   | 05:50 → 11:55     | 6h 05m  | CDG 2h 00m  | economy  | 221 EUR | 1 x 23 kg    |
| F06 | GDN → CRL → BCN | EuroHop                    | 06:30 → 22:35     | 16h 05m | CRL 12h 05m | economy  | 96 EUR  | not included |
| F07 | GDN → CRL → BCN | EuroHop                    | 10:20 → 22:35     | 12h 15m | CRL 8h 20m  | economy  | 118 EUR | not included |
| F08 | GDN → VIE → BCN | Danube Air                 | 08:50 → 15:55     | 7h 05m  | VIE 3h 10m  | economy  | 265 EUR | 1 x 23 kg    |
| F09 | GDN → VIE → BCN | Danube Air                 | 11:30 → 20:25     | 8h 55m  | VIE 5h 00m  | economy  | 240 EUR | 1 x 23 kg    |
| F10 | GDN → FRA → BCN | SkyNorth                   | 10:15 → 16:50     | 6h 35m  | FRA 2h 30m  | economy  | 279 EUR | 1 x 23 kg    |
| F11 | GDN → AMS → BCN | Baltic Wing + Pyrenees Air | 12:05 → 19:35     | 7h 30m  | AMS 3h 25m  | economy  | 312 EUR | 1 x 23 kg    |
| F12 | GDN → CDG → BCN | SkyNorth                   | 09:40 → 18:20     | 8h 40m  | CDG 4h 35m  | business | 690 EUR | 2 x 32 kg    |
| F13 | GDN → CDG → BCN | SkyNorth                   | 12:30 → 21:35     | 9h 05m  | CDG 5h 00m  | business | 740 EUR | 2 x 32 kg    |
| F14 | GDN → VIE → BCN | Danube Air                 | 08:50 → 15:55     | 7h 05m  | VIE 3h 10m  | business | 720 EUR | 2 x 32 kg    |
| F15 | GDN → FRA → BCN | SkyNorth                   | 10:15 → 16:50     | 6h 35m  | FRA 2h 30m  | business | 810 EUR | 2 x 32 kg    |
| F16 | GDN → BCN       | Baltic Wing                | 14:20 → 17:45     | 3h 25m  | none        | business | 610 EUR | 2 x 32 kg    |

Economy carry-on is 1 x 8 kg, business is 2 x 8 kg.

## How it works

```
src/app/
  agent/         Plain TypeScript, no Angular. The agent, tools, flight data, context strategies.
    strategies/  One file per context strategy, plus a registry.
    flights/     Airports, the flight model, dataset (generator, handcrafted, validator, guard) and tools.
    hybrid/      The two optional hybrid architectures: extraction schema and prompts, the deterministic solver, the shared decision, the agent shell.
  evaluation/    Plain TypeScript. Constraints, objectives, scoring, selection and claim diagnostics.
  scenarios/     Benchmark scenarios as editable fixtures.
  benchmark/     Plain TypeScript. Runner, ordering, metrics, pricing, aggregation, export, a mock model.
  state/         Angular signals that mirror the agent and the benchmark. Models, example prompts.
  header/ chat/ inspector/ benchmark-ui/ api-key-dialog/ shared/    UI components
```

The core (agent, strategies, evaluation, scenarios, benchmark) does not import Angular. The UI presents and orchestrates.

The agent (`agent/agent.ts`) does the following on every user message:

1. Appends the message to `ConversationHistory`, the original conversation, which strategies never modify.
2. Lets the strategy prepare the turn. Strategies D and E spend their overhead requests here, once per turn.
3. Builds the effective context with the strategy, and a `ContextReport` that records what was kept, dropped, summarized or stripped.
4. Calls `generateContent` through `GeminiClient`, a thin wrapper around `@google/genai`, and times it. The wrapper passes a timeout and an abort signal to the SDK and sends only the settings you configured. If the model asks for tools, the agent runs them, appends the results and repeats from step 3 until the model answers in text.
5. Records a `RequestRecord`: session, turn and request IDs, purpose, strategy, timestamp, model, latency, usage, the raw `usageMetadata`, the failure kind, and frozen, sanitized request and response snapshots. A request that was refused before it was sent is not recorded.
6. Appends the model's content to the history exactly as returned, so provider-required parts such as thought signatures are preserved.

If any request fails or the loop limit is reached, the whole turn is undone: the history, the selected flight and the strategy's derived state. If the session is reset while a request is in flight, the late response is discarded and cannot touch the new session.

**Snapshots are shared, not copied.** Every distinct message that was ever sent is stored once, sanitized and frozen, and each request lists the messages it sent. A long conversation is therefore stored in linear space, and the exact context of every request stays inspectable.

Private model reasoning is not requested or displayed. Only token counts for thinking are shown.

## Tools

Steve has three local tools, declared to Gemini as standard function declarations (`agent/flights/flight-tools.ts`, declaration version `2.0.0`):

| Tool                                       | What it does                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `searchFlights(origin, destination, date)` | Lists every itinerary for a route in the selected dataset profile. Airports can be codes or city names. |
| `getFlightDetails(flightId)`               | Segments, airports, flight numbers and baggage for one flight.                                          |
| `selectFlight(flightId)`                   | Records Steve's current recommendation. Calling it again replaces the selection.                        |

The declarations contain no example flight ID. `maxRequestsPerTurn` (default 8) stops runaway loops. It counts main requests, not strategy overhead. Tools never throw. Bad input comes back as `{ "error": ... }` so the model can read it and recover. `selectFlight` accepts any valid ID, also one that was never returned by a search. The selection diagnostics report that.

## The system prompt

All strategies and both controls get the same base system prompt (version `2.0.0`). It asks for a fresh `selectFlight` call whenever the speaker asks for a flight, even if the best flight is unchanged. It does **not** ask Steve to list the active requirements in every answer: that would make every answer a summary, which is itself a memory technique and lets a sliding window behave like a rolling summary. The old behaviour is available as the experimental variant "requirement list" and is off by default. Exports record the variant, the version and a hash of the exact text.

## Exports

Three levels, so a small question never needs the large file:

- **Summary** (`benchmark-summary.json`, `benchmark-strategies.csv`): configuration, provenance, reliability and results per condition.
- **Detailed** (`benchmark-detailed.json`, `benchmark-runs.csv`, `benchmark-turns.csv`): every run and every turn with verdicts, diagnostics, completion and failure information.
- **Diagnostic** (`benchmark-diagnostic.ndjson`, optionally with the messages): one JSON object per line for every request with its usage. With messages, each message is stored once per run (`type: "content"`) and each request lists the IDs of what it sent. The file is written in pieces and never as one string.

Every export records the application version, the source revision (git commit, uncommitted changes, SDK version, `unavailable` when not known), export schema version (now **4**, see [Export compatibility](#export-compatibility)), whether model comparison was enabled and the active models, the requested model ID and returned model version of every request, the architecture and the complete experimental cell identity of every run, the frozen per-model pricing, the fingerprints of the hybrid prompts, schema and solver version, the exact configuration of every condition, scenario and dataset versions and the dataset fingerprint, the model ID, the configured generation settings, strategy settings, system prompt variant, version and hash, tool declaration version and hash, the search ordering policy and seeds, the order policy, the planned and actual order of runs, timestamps, retry counts, errors, completion status, the pricing configuration, the cache interpretation policy and whether snapshots are included. CSV cells that start with `=`, `+`, `-`, `@`, a tab or a return are prefixed with an apostrophe, so a spreadsheet does not run them. Absent values are empty cells, never zeros.

### Export compatibility

Schema version **4** (application 0.5.0) introduces the experimental cell. `schemaVersion` is 4 and the following **breaking changes** apply to readers of schema 3:

- `config` has `compareModels`, `comparisonModels` and `pricingByModel`. The result has `modelComparison` (`enabled`, `primaryModel`, `activeModels`) and `pricingPlan` (the frozen prices of each active model, the schedule that applied on the start date and whether the estimate used another one).
- Every run, execution-order entry and summary row has `model`, `architecture` and `cellId` (`model::architecture::configId`). Summaries and the strategies CSV have **one row per cell**: group by `cellId`. With one active model there is one cell per condition and `cellId` carries the same information as `configId` did.
- Runs carry `modelVersions` (what the provider reported). Request records carry `modelVersion`.
- In the runs CSV, `model` is the model of the run (it was the benchmark's model) and `pricing_config` holds the prices of that model. Columns were added (`cell_id`, `architecture`, `requested_model_id`, `returned_model_versions`, `model_comparison_enabled`, `active_models`, `pricing_preset_id`, `pricing_source`, `pricing_schedule_differs_from_applicable`, `pricing_start_date`).
- Turns carry `hybrid` (extraction input, raw and validated output, objective, candidates, eligible candidates, selection, explanation, model and local timing, local operations) and `extractionDiagnostics`, which are `null` for strategies and controls. The turns CSV has the matching `hybrid_*` and `extraction_*` columns.
- A benchmark without comparison never lists an inactive model anywhere.

Schema version **3** (application 0.4.0) adds fields and renames none. Everything that schema 2 contained keeps its name and meaning, and a reader of schema 2 can ignore the additions. What is new:

- `configId` and `strategySettings` (complete, defaults included) on every run, summary row and execution-order entry, and `provenance.conditions`. `strategyId` still names the implementation, so **group by `configId`**. Two Structured State configurations share a `strategyId`. The settings of Structured State changed from `{}` to `{"includePreviousAssistantResponse": 1}`.
- Resource accounting by full conversation, scored turns and unscored turns, the turn counts and the efficiency figures (in the summary and detailed JSON, and as CSV columns with the prefixes `all_`, `scored_` and `unscored_`). The old total columns are unchanged and mean the full conversation.
- Hard constraint satisfaction (`hcsr_*` columns, `hardConstraintSatisfaction` in JSON) and the constraint-level diagnostics (a JSON cell `constraint_diagnostics`).
- The counterfactual memory analysis of every executed scored turn (`memoryAnalysis` in JSON, `memory_class`, `counterfactual_tests` and `retained_requirements` in the turn CSV) and the accuracy by memory class.
- `provenance.build`: commit, uncommitted changes, shallow clone, SDK version (and the CSV columns `git_commit`, `git_working_tree_dirty`, `genai_sdk_version`).
- A `methodology` block with the accounting caveat, the classification policy and the compatibility note.

The diagnostic NDJSON export keeps its streaming layout. Messages are still stored once per run, and the new analysis is a field of the existing `turn` lines, so no new format was introduced. Spreadsheet formula protection and the redaction of secrets apply to the new fields as to the old ones.

Exports never contain API keys, authorization headers or credentials. They **do** contain the expected answers, so do not paste them into an agent prompt. Files are created in the browser and downloaded. Nothing is uploaded.

## Running your first real benchmark

1. `npm start`, open the app, **Add API key** (a restricted, disposable key).
2. Switch to **Benchmark**. Leave the defaults (short conference scenario, small dataset, full history, one repetition) for a first smoke run of about 5 conversation turns and 10 to 30 requests.
3. Click **Use official list prices** to get a cost estimate, and consider a spend limit.
4. Read the request estimate and the limits, tick the confirmation and press **Start benchmark**.
5. When it works, see "Recommended configuration for a pilot" in [REMEDIATION.md](REMEDIATION.md#7-recommended-configuration-for-the-next-real-pilot-benchmark).
6. Export the files you need.

Remember that the large dataset and the long scenario multiply the token count. A `searchFlights` result for the large dataset is thousands of tokens, and full history pays for every earlier result again on every request.

## Assumptions that affect experimental validity

- **One model, one run is an anecdote.** Models are non-deterministic. Use repetitions and read the spread. Temperature and thinking are the provider defaults unless you set them.
- **Rollback on failure.** A failed turn is undone, including the user's message, so the run stops. Its remaining decisions are unavailable and the run is not ranked.
- **Strategy-visible information.** The structured state strategy also gives Steve his previous answer unless the ablation setting is off. Its schema is domain specific on purpose.
- **Default route and date.** The base system prompt says the default route is Gdańsk to Barcelona and the default date is 2027-06-12. A memoryless agent therefore knows them. Every scenario states them in its first turn as well.
- **The scenario is one story.** Some turns have the same winner as an earlier turn (for example F03). Per-turn results are more informative than one accuracy number.
- **Distractors are filtered.** Extra GDN to BCN itineraries are accepted only if they leave all protected answers unchanged. They are not a natural sample.
- **Injected context.** In the controlled scenario the filler turns were never generated by the model. Function calls in them carry the placeholder thought signature that the official documentation describes for exactly this case.
- **Caching is observed, not controlled.** Cached token counts are whatever the API returns, and the provider cache is shared.
- **Decisions in a run are not independent samples.** Replicate runs.
- **Prices change.** Check the source before quoting a cost.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add a strategy, a scenario, flight fixtures or a constraint.
