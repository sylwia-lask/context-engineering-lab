# Contributing

Thanks for your interest. This lab is meant to be read, forked and extended, and small, focused changes are the easiest to review. If you are unsure whether an idea fits, open an issue and describe it first.

## Getting started

```bash
npm install
npm start                       # http://localhost:4200
npm test -- --no-watch          # all tests, a few seconds, no network
npm run build                   # production build, also type-checks every template
npx prettier --write "src/**/*.{ts,html,scss}"
```

Read the [README](README.md) for the overview and [docs/METHODOLOGY.md](docs/METHODOLOGY.md) for what the lab measures. Both help you decide where a change belongs.

## Ground rules

- **Plain TypeScript core.** `src/app/agent`, `evaluation`, `scenarios` and `benchmark` must not import Angular. Angular lives in `state/` and the component folders.
- **Tests never call a real model.** Use the fake clients in `agent/testing/llm-helpers.ts` or `benchmark/mock-model.ts`. Run `npm test -- --no-watch` and `npm run build` before you open a pull request.
- **Ground-truth isolation.** The agent never sees the answer. Expected flights, expected constraints, scores and scenario metadata belong to `evaluation/`, `scenarios/` and the exported results, never to a prompt, a tool declaration, a tool result, a strategy or a hybrid architecture. `agent/leakage.spec.ts` scans every model-facing text, and `agent/hybrid/isolation.spec.ts` guards the hybrid code. A new prompt, instruction or tool description must pass them: no flight ID, no scenario entity, no benchmark word.
- **Version what affects comparability.** A change that affects experimental results (a prompt, a schema, a default, a dataset, a scenario, a metric, a price, an export field) bumps the matching version and is described, with its effect on comparisons with earlier data, in the table under "Comparability across versions" in [docs/METHODOLOGY.md](docs/METHODOLOGY.md#comparability-across-versions). The versions to know:
  - scenario `version` in the scenario definition, and `DATASET_VERSION` in `agent/flights/dataset/index.ts` (with the fingerprints in `dataset.spec.ts`);
  - `SYSTEM_PROMPT_VERSION`, `TOOL_DECLARATIONS_VERSION`, `HYBRID_EXTRACTION_VERSION`, `SOLVER_VERSION`, `DECISION_VERSION` and `RESPONSE_FORMAT_VERSION`, next to the text or code they describe;
  - `EXPORT_SCHEMA_VERSION` in `shared/version.ts` when an exported field is added with a new meaning, renamed, removed or redefined, and `APP_VERSION` when behaviour that affects results changes.
  Exports record the versions and a hash of every prompt, instruction and schema (`benchmark/provenance.ts`). If you change a prompt or schema, the hash changes by itself: bump the version next to it as well.
- **Reproducibility.** Anything random is seeded and recorded. Do not add hidden state, a second memory channel or a prompt trick that is not in the exports.
- **API keys stay in memory.** Never log, persist, export or commit a key. Credentials do not belong in tests, fixtures, exports or screenshots. The key lives only in the private field of `SessionStore`.
- **Static app.** Do not add a backend, a database, a framework such as LangChain, or a third-party script.
- **Keep the docs true.** If you change behaviour, update the README, [docs/METHODOLOGY.md](docs/METHODOLOGY.md) or [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md) in the same pull request, and do not leave stale links or version numbers. Avoid creating new documents unless they are really needed.
## Add a context strategy

A strategy reads the history and builds the context for each request. It never changes the history.

1. Create `src/app/agent/strategies/user-messages-only.ts`:

```ts
import { copyContents, hasToolParts, splitCurrent } from './turns';
import type { BuiltContext, ContextStrategy, StrategyDefinition, TurnInput } from './strategy';

/** Example: completed turns keep only what the user typed. The current turn stays whole. */
export class UserMessagesOnly implements ContextStrategy {
  readonly id = 'user-messages-only';
  readonly name = 'User messages only';
  readonly config = {}; // the settings this instance was created with, recorded in exports

  build({ history, currentTurnId }: TurnInput): BuiltContext {
    const { completed, current } = splitCurrent(history, currentTurnId);
    const typed = completed.flatMap((group) =>
      group.entries.filter((e) => e.role === 'user' && !hasToolParts(e.content)),
    );
    return {
      contents: copyContents([...typed, ...current.entries]),
      // This is what the Strategy tab and the benchmark detail view show.
      turns: [
        ...completed.map((g) => ({
          turnId: g.turnId,
          status: 'tool-output-removed' as const,
          removedEntries: g.entries.length - 1,
        })),
        { turnId: current.turnId, status: 'current' as const, removedEntries: 0 },
      ],
      removedToolEntries: 0,
      summary: null,
      structuredState: null,
    };
  }

  // This strategy keeps no state. See summarization.ts for one that does.
  saveState = () => null;
  restoreState = () => undefined;
  reset = () => undefined;
  describeState = () => null;
}

export const USER_MESSAGES_ONLY: StrategyDefinition = {
  id: 'user-messages-only',
  name: 'User messages only',
  description: 'Completed turns keep only the user messages.',
  settings: [], // or [{ key: 'n', label: 'Turns kept', min: 0, max: 50, default: 2 }]
  create: () => new UserMessagesOnly(),
};
```

2. Add it to `STRATEGY_DEFINITIONS` in `src/app/agent/strategies/index.ts`. The playground selector, the benchmark setup, the estimates and the exports pick it up from there.
3. Optionally give it a color in `src/app/benchmark-ui/meta.ts`.
4. Add tests to `src/app/agent/strategies/strategies.spec.ts`. Check at least: what is kept and dropped, that a function call is never separated from its response, that the current turn is untouched, and that derived state is restored after a failed turn.

If your strategy needs the model (for example to summarize), implement `prepareTurn(input)` and call `input.callModel({ purpose, systemInstruction, text })`. The agent sends and records the request, and the benchmark counts it in the strategy's totals. Call it at most once per turn. To add a request purpose, extend `RequestPurpose` in `agent/types.ts`. If the reply is unusable, throw `StrategyOutputError(message, kind)`: `invalid-structured-output` for unparsable JSON, `model-output` for an empty reply. Both are model failures, are not retried, and end the run (see [docs/METHODOLOGY.md](docs/METHODOLOGY.md#failure-policy)).

Rules for fairness: do not keep a hidden copy of anything you removed, do not use scenario data or expected answers, and keep scenario entities, example answers and airport or country mappings out of your instructions. A domain specific schema is allowed if it contains general concepts only. Document its inductive bias, as `structured-state.ts` does.

### Settings, boolean settings and configuration identity

A strategy lists its tunable `settings` (key, label, minimum, maximum, default). Every setting is stored as a **number**, so that exports stay uniform. A setting with `kind: 'boolean'` is stored as 0 or 1 and shown as a select (setup) or a checkbox (playground). `Structured state` has one, `includePreviousAssistantResponse`.

Rules that keep an ablation honest:

- **One implementation, several configurations.** Do not copy a strategy to compare two behaviours. Add a setting, make its default the old behaviour, and make sure that with the default the effective context is byte-identical to before (`src/app/benchmark/conditions.spec.ts` pins a hash of every request of every strategy under default settings, and fails if a context changes).
- **A configuration has an identity.** `configurationId(id, settings)` (`src/app/benchmark/configuration.ts`) is the strategy ID when every setting is at its default, otherwise the ID plus the settings that differ, for example `structured-state#includePreviousAssistantResponse=0`. Everything that groups, ranks, colours or exports results uses `configId`, never `strategyId`. Never key a map, a chart series or a table row by `strategyId`.
- Give a configuration a readable name with `configurationName` on the definition when the settings must be told apart in a table.
- Record the full settings in `config` of the strategy instance. They end up in every export.
- Test that the new setting changes only what it should, that the other inputs of the strategy's own requests are identical, and that neither configuration can see evaluator metadata.

## Add a benchmark scenario

A scenario is a list of turns. Every scored turn names the requirements active after that message, and the expected winners are computed from the dataset.

1. Create `src/app/scenarios/my-scenario.ts`:

```ts
import type { ScenarioDefinition, ScenarioLength, ScenarioTurn } from './types';

const DATE = '2027-06-12';

const turns: ScenarioTurn[] = [
  {
    id: 'a1-cheap-direct',
    label: 'Cheap and direct',
    prompt:
      'I fly from Gdańsk to Barcelona on June 12, 2027. Direct flights only, economy, cheapest please.',
    // The COMPLETE set of requirements active after this message.
    expectedConstraints: {
      origin: 'GDN',
      destination: 'BCN',
      date: DATE,
      cabinClass: 'economy',
      directOnly: true,
    },
    objective: 'cheapest',
    expectedFlightIds: [`F01-${DATE}`], // checked by the tests, never sent to the agent
    requiresSelection: true,
    scored: true,
    description: 'The simplest possible decision.',
  },
  {
    id: 'a2-small-talk',
    label: 'Small talk',
    prompt: 'Do you think airport coffee has ever been good?',
    expectedConstraints: {
      origin: 'GDN',
      destination: 'BCN',
      date: DATE,
      cabinClass: 'economy',
      directOnly: true,
    },
    objective: 'cheapest',
    requiresSelection: false,
    scored: false, // adds context, needs no new selection
    description: 'Irrelevant chat.',
  },
];

export const MY_SCENARIO: ScenarioDefinition = {
  id: 'my-scenario',
  name: 'My scenario',
  version: '1.0.0', // bump it when a prompt or an expectation changes
  description: 'Two turns, one decision.',
  lengthMeaning: 'Short and medium use the first turn, long uses both.',
  build(length: ScenarioLength) {
    return {
      scenarioId: 'my-scenario',
      scenarioName: 'My scenario',
      version: '1.0.0',
      length,
      turns: length === 'long' ? turns : turns.slice(0, 1),
      injectedContext: [], // fixture turns placed before the conversation, see context-fixtures.ts
      // Standalone prompts for the fresh-context reference condition, one per scored turn.
      referencePrompts: {
        'a1-cheap-direct':
          'One way, Gdańsk (GDN) to Barcelona (BCN) on June 12, 2027, economy, direct flights only. Select the cheapest.',
      },
    };
  },
};
```

2. Add it to `SCENARIOS` in `src/app/scenarios/index.ts`.
3. Add tests. Copy the pattern in `scenarios/scenarios.spec.ts` and `scenarios/retention.spec.ts`: call `validateTurns` for each dataset profile (it fails if a scored turn has no solution or the fixture disagrees with the dataset), assert the explicit winners, compare them with an independent solver, and check that prompts contain no flight IDs.
4. If your scenario is about retention, give every scored turn a `memory` block (`statedNow`, `retains`, `forgets`, `challenges`, `dependent`). Tests must prove `dependent`: the best flights computed from what the current message alone says must differ from the real ones in every profile, and forgetting at least one retained requirement must change them. Never tag a turn as dependent because its prompt mentions the past. Aim for at least 70% dependent decisions. `scenarios/retention.ts` derives `retains` and `forgets` from the fixture.
5. If your scenario has scored GDN to BCN decisions, add them to `PROTECTED_DECISIONS` in `agent/flights/dataset/guard-fixtures.ts`, so the extra medium and large itineraries cannot change your answers. That file is a frozen copy: the dataset does not import the scenarios. Adding decisions changes which extras are accepted, so bump `DATASET_VERSION`, regenerate, and update both fingerprints in `dataset.spec.ts`. A test fails when a scenario drifts away from the copy.
6. Give the informed reference a restatement of the active requirements, or generate it with `restate()` from the expected constraints, as the retention scenario does.

Writing good turns:

- State the requirement the way a person would, but completely. If a requirement is dropped, say so. Never rely on the agent guessing.
- Include turns that cancel, restore and replace requirements, and turns that are only chat.
- Make every scored turn have exactly one winner. Ties are accepted by the engine, but one winner is easier to read.

### Memory metadata and the counterfactual classification

A scenario that wants its decisions classified as strong, weak or independent (see [docs/METHODOLOGY.md](docs/METHODOLOGY.md#strong-weak-and-independent-memory-dependence-counterfactual-classification)) declares `memory` on each scored turn: `statedNow` (what the current message says by itself), `retains` (each remembered requirement, the turn that introduced the current value and, optionally, the later turns that repeated it) and, where an objective is carried over, `retainedObjective`. `analyzeMemoryDependence` (`src/app/scenarios/memory-dependence.ts`) does the rest from the flight data: you do not write the class by hand. Never move a constraint into `statedNow` to change a class: the metadata must describe the prompt. Add a test that compares every counterfactual set with the independent solver (`src/app/scenarios/testing/independent-solver.ts`) in all three dataset profiles, and look at the result before you publish: a decision that is only weakly dependent can be answered without memory. Do not edit flights or prompts to raise the number of strong decisions.
## Add flight fixtures

- Handcrafted itineraries go in `agent/flights/dataset/handcrafted.ts`. Give each one a comment that says why it exists.
- Generated itineraries come from `generateRoute()` in `generator.ts`, seeded from `DATASET_SEED`. Do not write hundreds of similar objects by hand.
- Any change to a flight, price or schedule, and any change to `guard-fixtures.ts`, must bump `DATASET_VERSION` in `dataset/index.ts` and update the fingerprints in `dataset.spec.ts`. The original `F01` to `F16` flights must never change, and the flights of the other routes must not depend on the guard: a test pins them.
- `validateTemplates()` must stay clean: unique IDs, no impossible or negative layovers, no night flights, plausible flight times.

## Add an evaluation constraint

Example: a maximum journey time. Four small edits:

1. `evaluation/types.ts`: add `readonly maximumDurationMinutes?: number;` to `FlightConstraints`.
2. `evaluation/constraints.ts`: add one line to `violatedConstraints`:
   `check('maximumDurationMinutes', c.maximumDurationMinutes === undefined || flight.totalDurationMinutes <= c.maximumDurationMinutes);`
3. `evaluation/state-comparison.ts`: add the name to `FIELDS`, so extracted state is compared too.
4. `benchmark-ui/describe.ts`: add a readable line, then add tests to `evaluation/engine.spec.ts`.

If the structured state strategy should extract it, also add the field to `TravelState`, `EMPTY_TRAVEL_STATE`, the schema and `parseTravelState` in `agent/strategies/structured-state.ts`. The hybrid architectures share that state and schema, so the change also alters their extraction: update `parseHybridRequirements` in `agent/hybrid/requirements.ts`, bump `HYBRID_EXTRACTION_VERSION` and record the effect on comparability.

A new optimization objective works the same way: add it to `OptimizationObjective`, to `cost()` in `constraints.ts`, and to the schema enum in the structured state.

## Add a hybrid architecture

A hybrid architecture is not a context strategy. The model only interprets the requirements, and deterministic code searches, filters and selects (see [docs/METHODOLOGY.md](docs/METHODOLOGY.md#hybrid-decision-architectures)). Two exist, both in `src/app/agent/hybrid/`. A third one should differ in what the extraction request contains, and should reuse the shared decision.

1. Add an ID to `agent/hybrid/ids.ts` (`HYBRID_IDS`, `ArchitectureId`, `ARCHITECTURE_NAMES`).
2. In `agent/hybrid/hybrid-agent.ts`, extend the `architecture` option and `extractionInput()` with the new request. Whatever the architecture remembers must be saved and restored in `HybridMemory` so that a failed turn leaves no trace, and it must be derived only from the model's own output. Never add a channel that the exports and the docs do not name.
3. Reuse `decide()` (`agent/hybrid/decision.ts`) for the search, the filtering and the selection, so that architectures differ only in extraction. The solver and the decision code import nothing from `evaluation/` or `scenarios/`: `agent/hybrid/isolation.spec.ts` enforces that.
4. If the extraction instruction or schema changes, edit `agent/hybrid/requirements.ts` and bump `HYBRID_EXTRACTION_VERSION`. Keep Strategy E's instruction and schema unedited, and keep scenario entities, example answers and benchmark vocabulary out of the instruction.
5. Register it in the setup (`HYBRID_OPTIONS` in `benchmark-ui/benchmark-setup.ts`) and give it a colour in `benchmark-ui/meta.ts`. The runner and the exports pick up the architecture from `isHybridId`.
6. Add tests in the style of `hybrid-agent.spec.ts`: one model request per turn, what the request contains and what it must not contain, rollback on a failed turn, and a distinct outcome for each situation in `decision.spec.ts`.
7. Describe it in [docs/METHODOLOGY.md](docs/METHODOLOGY.md) and add the effect on comparisons to the comparability table. A hybrid architecture changes several things at once compared with a tool-using agent, so say what the comparison cannot isolate.

## Add a model

Any model ID can be typed in the header, so adding a model means teaching the app what is known about it.

1. Add the ID to `MODEL_SUGGESTIONS` in `src/app/state/models.ts` if it should appear in the selector.
2. If the official documentation restricts its settings (accepted thinking levels, deprecated temperature or thinking budget), add an entry to `MODEL_CAPABILITIES` in `agent/model-capabilities.ts` with the source URL and the date you checked it. A model without an entry is not restricted by the app, and the provider decides.
3. Add a price preset to `PRICING_PRESETS` in `benchmark/pricing.ts` **only** if you checked the official pricing page: the model, the tier, the prices, `effectiveFrom` and `effectiveUntil` (UTC calendar dates), the source URL and the verification date. A model with several schedules gets one preset per schedule, with dates that do not overlap. A `presetId` never changes once published. Do not estimate or copy prices from another model. Without a preset the user enters prices by hand.
4. Add tests to `model-capabilities.spec.ts` and `pricing-schedules.spec.ts` (automatic selection by date, including a schedule boundary).
5. Update the model list in the README and the pricing table in [docs/METHODOLOGY.md](docs/METHODOLOGY.md#cost-estimation-and-pricing).

## Add a model provider

Everything the agent needs from a provider is the `LlmClient` interface in `agent/types.ts`: `generate(request) => { content, finishReason, usageMetadata, raw }`. A client should honour `request.abortSignal` and `request.timeoutMs` and throw an error that carries a `failureKind` (`cancelled` or `timeout`) for them, as `GeminiClient` does. Throw `RequestNotSent` for a request that was refused before it left the client: it is not recorded as a request. `GeminiClient` is the only implementation. A new one has to keep provider-required parts (such as thought signatures) in `content` untouched, and report token counts in the same `usageMetadata` field names, or extend `normalizeUsage()` in `agent/usage.ts`. Pricing rules live in `benchmark/pricing.ts`. Providers are outside the current scope of the project: open an issue before you start.
## Pull requests

Keep them focused. Say what you changed and why, add or update tests, update the documentation that the change touches, and mention anything that affects experimental comparability, such as a new default, a changed prompt or schema, or a new dataset version, together with the versions you bumped.
