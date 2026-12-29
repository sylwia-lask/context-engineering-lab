import type { FlightConstraints, OptimizationObjective } from './types';

export interface StateMismatch {
  readonly field: string;
  readonly expected: unknown;
  readonly actual: unknown;
}

const FIELDS = [
  'origin',
  'destination',
  'date',
  'earliestDeparture',
  'latestDeparture',
  'latestArrival',
  'maximumPrice',
  'cabinClass',
  'requiredLayoverAirport',
  'excludedAirports',
  'excludedCountries',
  'excludedAirlines',
  'minimumLayoverMinutes',
  'maximumLayoverMinutes',
  'maximumStops',
  'directOnly',
  'checkedBaggageRequired',
  'optimizationObjective',
] as const;

/** Treats missing, null, empty, false and empty lists as the same "not set". Sorts lists. */
function normalize(value: unknown): unknown {
  if (value === undefined || value === null || value === '' || value === false) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? null : [...value].map(String).sort();
  }
  return value;
}

/**
 * Compares a model-extracted travel state with the expected constraints of a turn.
 * Used only by the evaluation layer. The result is for reporting and never corrects the state.
 */
export function compareState(
  state: Readonly<Record<string, unknown>>,
  expected: FlightConstraints,
  objective: OptimizationObjective,
): StateMismatch[] {
  const wanted: Record<string, unknown> = { ...expected, optimizationObjective: objective };
  return FIELDS.flatMap((field) => {
    const a = normalize(wanted[field]);
    const b = normalize(state[field]);
    return JSON.stringify(a) === JSON.stringify(b) ? [] : [{ field, expected: a, actual: b }];
  });
}
