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

/**
 * How one extraction mismatch relates to the expected requirements.
 *  - missing: a requirement is active and was not extracted.
 *  - obsolete-retained: a requirement that an earlier turn stated and a later turn cancelled or replaced
 *    is still in the extraction.
 *  - wrong-value: both have a value and the values differ (an objective is reported apart).
 *  - unexpected: the extraction has a requirement that no turn ever stated.
 *  - objective: the optimization objective differs.
 */
export type MismatchKind =
  'missing' | 'obsolete-retained' | 'wrong-value' | 'unexpected' | 'objective';

export interface ClassifiedMismatch extends StateMismatch {
  readonly kind: MismatchKind;
}

/** Extraction quality of one hybrid turn, next to (never inside) the decision metrics. */
export interface ExtractionDiagnostics {
  readonly mismatches: readonly ClassifiedMismatch[];
  readonly counts: Readonly<Record<MismatchKind, number>>;
  /** True when every requirement and the objective matched. Not proof that the selection is right. */
  readonly exact: boolean;
  /**
   * Selection intent. `expected` comes from the scenario (a turn that needs a selection), `actual` is
   * what the model extracted. Null when the model produced no usable extraction.
   */
  readonly selectionIntent: {
    readonly expected: boolean;
    readonly actual: boolean | null;
    readonly correct: boolean | null;
  };
}

const wantedOf = (constraints: FlightConstraints, objective: OptimizationObjective) => ({
  ...constraints,
  optimizationObjective: objective,
});

/**
 * Classifies extraction mismatches. `earlier` are the expected requirements of the turns before this one:
 * a value that an earlier turn expected and this turn no longer does counts as obsolete when it is still
 * extracted. Evaluator side only. The result is never fed back to the agent, the solver or the model.
 */
export function classifyExtraction(
  state: Readonly<Record<string, unknown>> | null,
  turn: {
    constraints: FlightConstraints;
    objective: OptimizationObjective;
    requiresSelection: boolean;
  },
  earlier: readonly { constraints: FlightConstraints; objective: OptimizationObjective }[],
  actualSelectionIntent: boolean | null,
): ExtractionDiagnostics {
  const mismatches: ClassifiedMismatch[] =
    state === null
      ? []
      : compareState(state, turn.constraints, turn.objective).map((m): ClassifiedMismatch => {
          if (m.field === 'optimizationObjective') {
            return { ...m, kind: 'objective' };
          }
          if (m.expected === null) {
            const seenBefore = earlier.some(
              (e) =>
                JSON.stringify(
                  normalize(
                    (wantedOf(e.constraints, e.objective) as Record<string, unknown>)[m.field],
                  ),
                ) === JSON.stringify(m.actual),
            );
            return { ...m, kind: seenBefore ? 'obsolete-retained' : 'unexpected' };
          }
          return { ...m, kind: m.actual === null ? 'missing' : 'wrong-value' };
        });
  const counts: Record<MismatchKind, number> = {
    missing: 0,
    'obsolete-retained': 0,
    'wrong-value': 0,
    unexpected: 0,
    objective: 0,
  };
  for (const m of mismatches) {
    counts[m.kind]++;
  }
  return {
    mismatches,
    counts,
    exact: state !== null && mismatches.length === 0,
    selectionIntent: {
      expected: turn.requiresSelection,
      actual: actualSelectionIntent,
      correct:
        actualSelectionIntent === null ? null : actualSelectionIntent === turn.requiresSelection,
    },
  };
}
