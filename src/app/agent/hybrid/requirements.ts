import { isValidDate } from '../flights/flight-model';
import {
  EMPTY_TRAVEL_STATE,
  EXTRACTION_INSTRUCTION,
  TRAVEL_STATE_SCHEMA,
  type TravelState,
} from '../strategies/structured-state';
import { StrategyOutputError } from '../strategies/strategy';
import { TASK_DEFAULTS } from '../system-prompt';
import type { HybridRequirements } from './types';

/**
 * What the model is asked to produce in both hybrid architectures, and how that output is validated.
 *
 * Version history of the extraction (recorded in every export):
 *  - 1.0.0: the shared travel state of Strategy E, plus the per-turn flag `selectionRequested`, plus
 *    the common rules below. Strategy E itself is unchanged: its schema, instruction and parser are
 *    imported, not edited.
 *
 * Deviations from Strategy E, all of them deliberate and documented in METHODOLOGY.md:
 *  1. one extra schema field (`selectionRequested`), decided by the model from the natural language;
 *  2. the common rules appended to the instruction (tolerance, temporary requirements, selection
 *     intent, task defaults);
 *  3. strict validation: a malformed value is an invalid-structured-output model failure, where
 *     Strategy E's lenient parser turns it into null. A solver must not act on a guessed repair.
 */
export const HYBRID_EXTRACTION_VERSION = '1.0.0';

/** The schema of both hybrid architectures: Strategy E's schema and one more required field. */
export const HYBRID_REQUIREMENTS_SCHEMA: Record<string, unknown> = {
  ...TRAVEL_STATE_SCHEMA,
  properties: {
    ...(TRAVEL_STATE_SCHEMA['properties'] as Record<string, unknown>),
    selectionRequested: {
      type: 'boolean',
      description:
        'True when the latest message asks the agent to find, pick, choose or recommend a flight, or changes a requirement so that the choice must be made again. False otherwise.',
    },
  },
  required: [...(TRAVEL_STATE_SCHEMA['required'] as string[]), 'selectionRequested'],
};

/** Rules that both architectures share. General domain knowledge and the shared task defaults only. */
export const HYBRID_COMMON_RULES = `Additional rules:
- Task defaults, which apply unless the user says otherwise: the route is ${TASK_DEFAULTS.origin} to ${TASK_DEFAULTS.destination}, the travel date is ${TASK_DEFAULTS.date} and the trip is one-way.
- A requirement is something the user needs. A statement that something is acceptable, tolerated or does not matter (for instance "I can live with a stop") is a tolerance, not a requirement. Do not set a field for a tolerance, and do not treat it as cancelling a different requirement.
- A requirement that the user calls temporary stays active until the user lifts it. When the user replaces a value, only the new value is active.
- selectionRequested is true when the latest message asks the agent to find, pick, choose or recommend a flight, or changes a requirement so that the choice must be made again. It is false for small talk, for questions that do not ask for a flight, and for statements that only give information. Decide it from the meaning of the message.`;

/** Architecture G: the extraction instruction of Strategy E, unchanged, followed by the common rules. */
export const HYBRID_INCREMENTAL_INSTRUCTION = `${EXTRACTION_INSTRUCTION}\n${HYBRID_COMMON_RULES}`;

/** Architecture F: reconstruct the requirements from the conversation alone. */
export const HYBRID_FULL_HISTORY_INSTRUCTION = `You maintain the structured travel requirements of a user who is talking to a travel agent.
You receive the earlier conversation and the user's latest message. Reconstruct the complete set of requirements that are active now from the conversation alone, and return them as JSON that follows the schema.
Rules:
- Read the whole conversation. A requirement stays active until the user cancels, drops or replaces it.
- The newest instruction wins. When the user changes a value, use the new value.
- When the user cancels, drops or forgets a requirement, leave the field null, or an empty list for list fields.
- Use IATA codes for airports, ISO 3166-1 alpha-2 codes for countries, 24-hour HH:mm for times, YYYY-MM-DD for dates and minutes for durations.
- "cheapest", "shortest", "latest-departure" and "longest-layover" are the only objectives.
- Do not add requirements the user did not state.
${HYBRID_COMMON_RULES}`;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const OBJECTIVES = ['cheapest', 'shortest', 'latest-departure', 'longest-layover'];

function invalid(reason: string): never {
  throw new StrategyOutputError(
    `The requirement extraction returned unusable structured output: ${reason}`,
    'invalid-structured-output',
  );
}

/**
 * Validates the model's JSON. Nothing is repaired and nothing is guessed: a missing field, a wrong
 * type or a malformed time, date or enum value makes the whole output invalid.
 */
export function parseHybridRequirements(text: string): HybridRequirements {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    invalid('it is not valid JSON.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    invalid('it is not a JSON object.');
  }
  const r = raw as Record<string, unknown>;
  for (const key of [...Object.keys(EMPTY_TRAVEL_STATE), 'selectionRequested']) {
    if (!(key in r)) {
      invalid(`the field "${key}" is missing.`);
    }
  }
  const text_ = (key: string): string | null => {
    const v = r[key];
    if (v === null) {
      return null;
    }
    if (typeof v !== 'string' || v.trim() === '') {
      invalid(`"${key}" must be a non-empty string or null.`);
    }
    return v.trim();
  };
  const number_ = (key: string, integer: boolean): number | null => {
    const v = r[key];
    if (v === null) {
      return null;
    }
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < 0 ||
      (integer && !Number.isInteger(v))
    ) {
      invalid(`"${key}" must be a non-negative ${integer ? 'integer' : 'number'} or null.`);
    }
    return v;
  };
  const boolean_ = (key: string): boolean | null => {
    const v = r[key];
    if (v !== null && typeof v !== 'boolean') {
      invalid(`"${key}" must be a boolean or null.`);
    }
    return v as boolean | null;
  };
  const time = (key: string): string | null => {
    const v = text_(key);
    if (v !== null && !TIME.test(v)) {
      invalid(`"${key}" must be a 24-hour HH:mm time.`);
    }
    return v;
  };
  const list = (key: string): string[] => {
    const v = r[key];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.trim() === '')) {
      invalid(`"${key}" must be a list of non-empty strings.`);
    }
    return (v as string[]).map((x) => x.trim());
  };
  const date = text_('date');
  if (date !== null && !isValidDate(date)) {
    invalid('"date" must be a valid YYYY-MM-DD date.');
  }
  const cabin = text_('cabinClass');
  if (cabin !== null && cabin !== 'economy' && cabin !== 'business') {
    invalid('"cabinClass" must be economy, business or null.');
  }
  const objective = text_('optimizationObjective');
  if (objective !== null && !OBJECTIVES.includes(objective)) {
    invalid('"optimizationObjective" is not one of the four known objectives.');
  }
  if (typeof r['selectionRequested'] !== 'boolean') {
    invalid('"selectionRequested" must be true or false.');
  }
  return {
    origin: text_('origin'),
    destination: text_('destination'),
    date,
    cabinClass: cabin as TravelState['cabinClass'],
    earliestDeparture: time('earliestDeparture'),
    latestDeparture: time('latestDeparture'),
    latestArrival: time('latestArrival'),
    maximumPrice: number_('maximumPrice', false),
    requiredLayoverAirport: text_('requiredLayoverAirport'),
    minimumLayoverMinutes: number_('minimumLayoverMinutes', true),
    maximumLayoverMinutes: number_('maximumLayoverMinutes', true),
    maximumStops: number_('maximumStops', true),
    directOnly: boolean_('directOnly'),
    checkedBaggageRequired: boolean_('checkedBaggageRequired'),
    excludedAirports: list('excludedAirports'),
    excludedCountries: list('excludedCountries'),
    excludedAirlines: list('excludedAirlines'),
    optimizationObjective: objective as TravelState['optimizationObjective'],
    selectionRequested: r['selectionRequested'] as boolean,
  };
}

/** The state that carries to the next turn in Architecture G: the requirements, without the per-turn flag. */
export function stateOf(requirements: HybridRequirements): TravelState {
  const { selectionRequested, ...state } = requirements;
  void selectionRequested;
  return structuredClone(state);
}
