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
 *  - 1.1.0: requirement scope. One more required per-turn field, `currentSearchOnly`, names the
 *    fields that the latest message limits to the search it triggers. The common rules now separate
 *    persistent requirements, requirements limited to the current search, requirements active until
 *    revoked, replacement, and tolerance. 1.0.0 told the model that a temporary requirement stays
 *    active until the user lifts it, which is wrong for a requirement limited to one search. Only
 *    the incremental architecture can enforce expiry (see `carryForward`); the full-history
 *    architecture rebuilds the scope from the conversation, guided by the instruction alone.
 *
 * Deviations from Strategy E, all of them deliberate and documented in docs/METHODOLOGY.md:
 *  1. two extra schema fields (`selectionRequested`, `currentSearchOnly`), decided by the model from
 *     the natural language;
 *  2. the common rules appended to the instruction (tolerance, requirement scope, selection intent,
 *     task defaults);
 *  3. strict validation: a malformed value is an invalid-structured-output model failure, where
 *     Strategy E's lenient parser turns it into null. A solver must not act on a guessed repair.
 */
export const HYBRID_EXTRACTION_VERSION = '1.1.0';
/** The requirement fields that a message can limit to the current search: every field of the state. */
const REQUIREMENT_FIELDS = Object.keys(EMPTY_TRAVEL_STATE) as (keyof TravelState)[];
/** The schema of both hybrid architectures: Strategy E's schema and two more required fields. */
export const HYBRID_REQUIREMENTS_SCHEMA: Record<string, unknown> = {
  ...TRAVEL_STATE_SCHEMA,
  properties: {
    ...(TRAVEL_STATE_SCHEMA['properties'] as Record<string, unknown>),
    selectionRequested: {
      type: 'boolean',
      description:
        'True when the latest message asks the agent to find, pick, choose or recommend a flight, or changes a requirement so that the choice must be made again. False otherwise.',
    },
    currentSearchOnly: {
      type: 'array',
      items: { type: 'string', enum: REQUIREMENT_FIELDS },
      description:
        'Names of the requirement fields that the latest message limits to the current search only. Empty when the latest message limits nothing.',
    },
  },
  required: [
    ...(TRAVEL_STATE_SCHEMA['required'] as string[]),
    'selectionRequested',
    'currentSearchOnly',
  ],
};
/** Rules that both architectures share. General domain knowledge and the shared task defaults only. */
export const HYBRID_COMMON_RULES = `Additional rules:
- Task defaults, which apply unless the user says otherwise: the route is ${TASK_DEFAULTS.origin} to ${TASK_DEFAULTS.destination}, the travel date is ${TASK_DEFAULTS.date} and the trip is one-way.
- A requirement is something the user needs. A statement that something is acceptable, tolerated or does not matter (for instance "I can live with a stop") is a tolerance, not a requirement. Do not set a field for a tolerance, and do not treat it as cancelling a different requirement.
- A requirement has one of three scopes. Persistent: stated without any limit, it stays active until the user cancels, drops or replaces it, even if the user never mentions it again. Limited to the current search: the user says, in any wording, that it applies only to this search, this request or this one time. It applies to the search it was stated for and then ends by itself, without the user lifting it. Active until revoked: the user calls it temporary, or says it applies for now, without tying it to one search. It stays active until the user lifts it.
- When the user gives a new value for a field, only the new value is active. The new value has the scope the user gives it, and a new value without a limit is persistent. When a requirement limited to one search ends, the value that was active before it was stated applies again. Cancelling a requirement ends it, whatever its scope.
- currentSearchOnly lists the fields that the latest message itself limits to the current search, using the field names of the schema. It is an empty list when the latest message limits nothing, even if an earlier message did.
- selectionRequested is true when the latest message asks the agent to find, pick, choose or recommend a flight, or changes a requirement so that the choice must be made again. It is false for small talk, for questions that do not ask for a flight, and for statements that only give information. Decide it from the meaning of the message.`;
/**
 * Architecture G: the extraction instruction of Strategy E, unchanged, followed by the common rules and
 * the one rule that depends on how this architecture carries state.
 */
export const HYBRID_INCREMENTAL_INSTRUCTION = `${EXTRACTION_INSTRUCTION}\n${HYBRID_COMMON_RULES}
- Return the requirements as they apply to the search of the latest message, including a requirement that the latest message limits to the current search. Do not remove a requirement yourself because it was limited to one search: the application ends it after the search. Keep copying it from the previous requirements until the user replaces or cancels it.`;
/** Architecture F: reconstruct the requirements from the conversation alone. */
export const HYBRID_FULL_HISTORY_INSTRUCTION = `You maintain the structured travel requirements of a user who is talking to a travel agent.
You receive the earlier conversation and the user's latest message. Reconstruct the complete set of requirements that are active now from the conversation alone, and return them as JSON that follows the schema.
Rules:
- Read the whole conversation. A persistent requirement stays active until the user cancels, drops or replaces it.
- The newest instruction wins. When the user changes a value, use the new value.
- When the user cancels, drops or forgets a requirement, leave the field null, or an empty list for list fields.
- Use IATA codes for airports, ISO 3166-1 alpha-2 codes for countries, 24-hour HH:mm for times, YYYY-MM-DD for dates and minutes for durations.
- "cheapest", "shortest", "latest-departure" and "longest-layover" are the only objectives.
- Do not add requirements the user did not state.
${HYBRID_COMMON_RULES}
- A search took place when an earlier answer of the agent selected a flight or said that no flight satisfies the requirements. An answer that says a search was not possible, or that no flight was requested, is not a search. A requirement limited to the current search is no longer active once a search took place after the message that limited it. The search of the latest message does not count yet: the requirements it limits are active now.`;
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
  for (const key of [
    ...Object.keys(EMPTY_TRAVEL_STATE),
    'selectionRequested',
    'currentSearchOnly',
  ]) {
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
  const scoped = r['currentSearchOnly'];
  if (!Array.isArray(scoped) || scoped.some((x) => !REQUIREMENT_FIELDS.includes(x as never))) {
    invalid('"currentSearchOnly" must be a list of requirement field names.');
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
    currentSearchOnly: [...new Set(scoped as (keyof TravelState)[])],
  };
}

/** The state that carries to the next turn in Architecture G: the requirements, without the per-turn fields. */
export function stateOf(requirements: HybridRequirements): TravelState {
  const { selectionRequested, currentSearchOnly, ...state } = requirements;
  void selectionRequested;
  void currentSearchOnly;
  return structuredClone(state);
}
/**
 * Requirements that the user limited to the current search and that have not met a search yet. Each
 * entry is the value the field had before the limited value was stated, which applies again once the
 * limited requirement ends. Persisted by the incremental architecture only.
 */
export type PendingExpiry = Partial<Record<keyof TravelState, unknown>>;
export interface CarryForward {
  /** The state for the next turn. */
  readonly state: TravelState;
  readonly pending: PendingExpiry;
  /** Fields whose search-limited value ended with this turn. */
  readonly expired: readonly (keyof TravelState)[];
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/**
 * Architecture G: what carries from one turn to the next. The model's extraction is the state, with
 * one deterministic correction: a requirement limited to the current search ends once a search has
 * applied it, and the earlier value returns. Nothing else is inferred.
 *
 *  - A field the latest message limits (`currentSearchOnly`) becomes pending. Its restore value is the
 *    value before this message, or, if it was already pending, the restore value it already had.
 *  - A pending field whose value the model changed without limiting it again was replaced or
 *    cancelled by the user. It is no longer pending, and the model's new value stands.
 *  - After a turn in which the requirements were applied to a real search result (`searchApplied`),
 *    every pending field returns to its restore value.
 *
 * The model decides which fields are limited, and the code only carries out that decision.
 */
export function carryForward(
  previous: TravelState,
  pending: PendingExpiry,
  requirements: HybridRequirements,
  searchApplied: boolean,
): CarryForward {
  const state = stateOf(requirements);
  const next: PendingExpiry = {};
  for (const field of Object.keys(pending) as (keyof TravelState)[]) {
    if (requirements.currentSearchOnly.includes(field) || same(state[field], previous[field])) {
      next[field] = pending[field];
    }
  }
  for (const field of requirements.currentSearchOnly) {
    if (!(field in next)) {
      next[field] = structuredClone(previous[field]);
    }
  }
  const expired = searchApplied ? (Object.keys(next) as (keyof TravelState)[]) : [];
  for (const field of expired) {
    (state as unknown as Record<string, unknown>)[field] = structuredClone(next[field]);
  }
  return { state, pending: searchApplied ? {} : next, expired };
}
