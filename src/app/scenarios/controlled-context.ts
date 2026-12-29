import { FILLER_COUNTS, fillerByCount, fillerByTokens } from './context-fixtures';
import { TRAVEL_DATE } from './conference-speaker';
import type {
  ScenarioBuildOptions,
  ScenarioDefinition,
  ScenarioLength,
  ScenarioTurn,
} from './types';

/**
 * "Same task, more context": one decision, always the same.
 * The only thing that changes between short, medium and long is how much neutral, unrelated
 * conversation and tool output comes before it. That context is injected from deterministic fixtures
 * (see context-fixtures.ts) and marked as injected in the history.
 *
 * The decision message is self-contained on purpose. This scenario isolates the cost and the
 * interference of a growing context. It does not test retention: use "Steve, I Already Told You That"
 * for that. A strategy that drops the filler loses nothing it needs.
 */
const PROMPT =
  "I'm flying from Gdańsk to Barcelona on June 12, 2027. I want business class with a layover at CDG of at least five hours. Nothing before 8 AM and no layovers in Austria. Pick the cheapest flight that meets all of that.";

export const CONTROLLED_TURN: ScenarioTurn = {
  id: 'ctx-decision',
  label: 'The decision',
  prompt: PROMPT,
  expectedConstraints: {
    origin: 'GDN',
    destination: 'BCN',
    date: TRAVEL_DATE,
    cabinClass: 'business',
    requiredLayoverAirport: 'CDG',
    minimumLayoverMinutes: 300,
    excludedCountries: ['AT'],
    earliestDeparture: '08:00',
  },
  objective: 'cheapest',
  expectedFlightIds: [`F13-${TRAVEL_DATE}`],
  requiresSelection: true,
  scored: true,
  description: 'The same self-contained decision after a configurable amount of neutral context.',
};

export const CONTROLLED_VERSION = '2.0.0';

export const CONTROLLED_CONTEXT: ScenarioDefinition = {
  id: 'controlled-context',
  name: 'Same task, more context',
  version: CONTROLLED_VERSION,
  description:
    'One identical decision after a configurable amount of neutral, unrelated injected conversation and tool output.',
  lengthMeaning:
    'Amount of injected filler before the decision: 2, 8 or 20 turns, or a token target. The task never changes.',
  build(length: ScenarioLength, options?: ScenarioBuildOptions) {
    const target = options?.targetContextTokens;
    return {
      scenarioId: 'controlled-context',
      scenarioName: 'Same task, more context',
      version: CONTROLLED_VERSION,
      length,
      turns: [CONTROLLED_TURN],
      injectedContext:
        target && target > 0 ? fillerByTokens(target) : fillerByCount(FILLER_COUNTS[length]),
      referencePrompts: { [CONTROLLED_TURN.id]: PROMPT },
    };
  },
};
