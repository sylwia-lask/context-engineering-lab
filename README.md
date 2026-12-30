# Context Engineering Lab

An interactive lab for studying how an AI agent's context grows, what it costs, and what it does to the agent's decisions. You chat with **Steve**, a deliberately simple travel agent. You inspect every request sent to Gemini, and you run scripted benchmarks that compare context strategies and agent architectures against deterministic ground truth.

The lab accompanies a planned article, "Why Your AI Agent Gets Dumber (and More Expensive) Over Time". The article has not been published yet.

**Read before you quote a number:** [Methodology](docs/METHODOLOGY.md) (definitions, metrics, limitations) and [Experiments](docs/EXPERIMENTS.md) (protocols, including a cheap first experiment). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

## What the lab explores

An agent that keeps the whole conversation pays for it on every request. Cheaper ways to manage context exist, and each one risks forgetting something. The lab asks:

- What happens to token consumption as conversations grow?
- How does context management affect the retention of earlier requirements?
- How does obsolete information interfere with later decisions?
- Can a more capable model compensate for an inefficient architecture?
- What happens when deterministic application code takes over flight filtering and optimization?

Nothing in the app assumes that a strategy, a model or an architecture wins. Unexpected results are results.

## The scenario

Steve works for an indecisive conference speaker who flies from Gdańsk to Barcelona and changes their mind constantly: no Paris, business class, back to economy, a deadline that applies to one search only. Steve searches a built-in **fictional** flight database through Gemini function calling and selects a flight. Nothing is real and nothing is booked.

Every decision is scored against the optimal flights computed from the dataset. There is no LLM judge. The agent never sees the expected answer.

## What you can experiment with

- The **context strategy**: how the agent's history is turned into the context of each request.
- The **scenario**: a naturalistic conversation, a retention test, and a fixed decision after a controlled amount of neutral context.
- The **dataset size**: 16, 50 or 150 itineraries on the main route.
- The **model**, the generation settings, the limits and the number of repetitions.
- Optionally, the **architecture** (hybrid) and several **models** at once.

## Quick start

Requirements: Node.js 20.19+, 22.12+ or 24+, and npm.

```bash
npm install
npm start                    # http://localhost:4200
npm test -- --no-watch       # unit tests, no network, never calls the API
npm run build                # production build in dist/context-engineering-lab/browser
```

The build output is a static site. There is no backend. Add your Gemini API key in the header to send requests.

## Playground and Benchmark

**Playground** is for exploring. Pick a strategy and a dataset size, chat with Steve, and open the Context Inspector: the exact context of each request, the raw response and the usage metadata. The Strategy tab shows what the strategy kept, dropped or summarized.

**Benchmark** runs scripted conversations. By default it is a **single-model benchmark** with the model from the header: choose a scenario, tick one or more conditions, set the repetitions and the limits, and press Start. Nothing starts before you confirm, and you can cancel at any time. You get a comparison table, a per-turn matrix, charts and exports (JSON, CSV and NDJSON).

## Context strategies and hybrid architectures

A **context strategy** changes what the model sees. The model still decides, with tools. A **hybrid architecture** changes who decides: the model only interprets the requirements, and TypeScript searches, filters and selects. Hybrid architectures are off by default.

| Condition | Kind | What the model gets |
| --- | --- | --- |
| Full history | strategy | Everything: messages, tool calls, tool results. |
| Sliding window | strategy | The last N completed turns and the current turn. |
| Tool result pruning | strategy | All messages, without function calls and results of completed turns. |
| Summarization | strategy | A rolling summary plus the most recent turns. |
| Structured state | strategy | A JSON state of the current requirements, updated by an extra request. By default also the previous assistant answer. Setting `includePreviousAssistantResponse` is an ablation that removes it. |
| Full history + deterministic selection | hybrid | The model extracts the requirements from the whole conversation each turn. Code decides. |
| Incremental state + deterministic selection | hybrid | The model updates the previous requirements from the latest message only. Code decides. |

Two **reference conditions** run next to them and are never ranked:

- **Informed reference:** each scored turn starts a fresh session with a correct restatement of the active requirements.
- **Current message only:** each scored turn starts a fresh session with the message alone. It shows how far a scenario can be solved without memory.

Comparing a hybrid architecture with a tool-using agent changes several things at once (prompts, tools, who writes the answer, requests per turn), so it cannot isolate the effect of deterministic selection alone. See the [methodology](docs/METHODOLOGY.md#hybrid-decision-architectures).

## Optional: compare models

Tick **Compare models** in the Benchmark setup to run the same experiment with several models. The header model is the first one, and Gemini 3.8 Flash is offered as a partner. Every condition runs with every model, so requests and cost multiply. Results show strategies within a model and the same strategy across models, never one merged ranking. It is unticked by default, and without it nothing about the benchmark changes.

Supported models: `gemini-3.5-flash-lite` (default), `gemini-3.1-flash-lite`, `gemini-3.6-flash` and `gemini-3.8-flash`, and any model ID you type. Models with a verified price schedule get automatic cost estimates, see [Methodology](docs/METHODOLOGY.md#cost-estimation-and-pricing).

## What is measured

- **Decision accuracy:** optimal decisions among the judged ones, and **hard constraint satisfaction:** decisions that break no mandatory requirement, optimal or not.
- **Completion** and **end-to-end success**, so a run that fails halfway is never shown as perfect.
- Tokens, cached input as the API reports it, requests, latency and **estimated cost**, for the full conversation and for scored turns.
- **Memory dependence:** whether a decision needs earlier turns, proven by counterfactual tests.
- For hybrid architectures, diagnostics of the extraction and of each decision outcome.

Metrics come from the `usageMetadata` the API returns. A field the API did not report is missing, which is not zero. Costs are list-price estimates, never bills.

## Methodology and protocols

- [docs/METHODOLOGY.md](docs/METHODOLOGY.md): correctness, ground-truth isolation, failure policy, pricing, caching, reproducibility, comparability across versions, known limitations.
- [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md): eight protocols with recommended configurations and a reporting checklist. Start with the first, inexpensive experiment.

Exports record versions, hashes, seeds, configuration and the git revision, so a result can be reproduced. Do not compare results across versions without reading the comparability section.

## API key, privacy and costs

The app is bring-your-own-key. Create a **restricted, disposable key** in [Google AI Studio](https://aistudio.google.com/apikey) and delete it after your experiments.

- The key stays in memory. It is never written to localStorage, sessionStorage or IndexedDB, and reloading the page forgets it.
- Requests go directly from your browser to Google. There is no backend, and no third-party script, font or analytics.
- **Real API requests may incur costs.** A benchmark can generate many requests, and a large dataset or a long scenario multiplies the tokens.
- Review the request estimate and the limits (requests, tokens, optional spend) before you press Start.
- Inspector snapshots, errors and exports are sanitized. Exports contain the expected answers, so keep them out of agent prompts.

A key in a browser can be read by malicious extensions or through XSS. Do not use a valuable key or a shared machine.

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the ground rules and how to add a context strategy, a scenario, a model or a hybrid architecture.
