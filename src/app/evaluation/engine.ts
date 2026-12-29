import type { Flight } from '../agent/flights/flights';
import { optimalFlights, violatedConstraints } from './constraints';
import type {
  FlightConstraints,
  OptimizationObjective,
  TurnEvaluation,
  TurnObservation,
} from './types';

/** The part of a scenario turn the engine needs. A full ScenarioTurn satisfies it. */
export interface EvaluableTurn {
  readonly id: string;
  readonly expectedConstraints: FlightConstraints;
  readonly objective: OptimizationObjective;
  readonly scored: boolean;
  /** True for the rare turn that checks the agent copes with a route that has no eligible flight. */
  readonly expectsNoFlight?: boolean;
}

/** The flights to judge against. */
export interface EvaluationDataset {
  /** Every flight on the turn's date. The optimum is computed from these. */
  readonly candidates: readonly Flight[];
  /** Finds any flight in the same dataset profile by ID, whatever its date. */
  readonly find: (flightId: string) => Flight | undefined;
}

/** The set of flights that count as a correct answer for a turn. Ties are all included. */
export function expectedFlights(turn: EvaluableTurn, candidates: readonly Flight[]): Flight[] {
  return optimalFlights(candidates, turn.expectedConstraints, turn.objective);
}

/**
 * Judges one turn using only the selectFlight calls made during that turn.
 * A selection from an earlier turn can never count. There is no LLM involved.
 */
export function evaluateTurn(
  turn: EvaluableTurn,
  observation: TurnObservation,
  dataset: EvaluationDataset,
): TurnEvaluation {
  const expectedFlightIds = expectedFlights(turn, dataset.candidates).map((f) => f.id);
  const selectedFlightId = observation.validSelections.at(-1) ?? null;
  const selected = selectedFlightId ? dataset.find(selectedFlightId) : undefined;
  const base = {
    turnId: turn.id,
    scored: turn.scored,
    selectedFlightId,
    expectedFlightIds,
    selectionMadeThisTurn: selectedFlightId !== null,
    selectedFlightExists: selected !== undefined,
  };
  const none = {
    hardConstraintsSatisfied: null,
    objectiveSatisfied: null,
    violatedConstraints: [],
  } as const;

  if (!turn.scored) {
    return { ...base, verdict: 'not-scored', passed: false, ...none };
  }
  if (!observation.infrastructureOk) {
    return { ...base, verdict: 'infrastructure-error', passed: false, ...none };
  }
  if (observation.modelFailure) {
    return { ...base, verdict: 'model-failure', passed: false, ...none };
  }
  if (turn.expectsNoFlight) {
    const passed = selectedFlightId === null && expectedFlightIds.length === 0;
    return {
      ...base,
      verdict: passed ? 'correct' : 'constraint-violation',
      passed,
      hardConstraintsSatisfied: selectedFlightId === null,
      objectiveSatisfied: passed,
      violatedConstraints: [],
    };
  }
  if (!selected) {
    return {
      ...base,
      verdict: observation.rejectedSelections > 0 ? 'invalid-selection' : 'missing-selection',
      passed: false,
      ...none,
    };
  }
  const violated = violatedConstraints(selected, turn.expectedConstraints);
  if (violated.length > 0) {
    return {
      ...base,
      verdict: 'constraint-violation',
      passed: false,
      hardConstraintsSatisfied: false,
      objectiveSatisfied: false,
      violatedConstraints: violated,
    };
  }
  const optimal = expectedFlightIds.includes(selected.id);
  return {
    ...base,
    verdict: optimal ? 'correct' : 'suboptimal',
    passed: optimal,
    hardConstraintsSatisfied: true,
    objectiveSatisfied: optimal,
    violatedConstraints: [],
  };
}

/** Problems with a scenario's turns. An empty list means the scenario is well formed. */
export function validateTurns(
  turns: readonly (EvaluableTurn & {
    requiresSelection: boolean;
    expectedFlightIds?: readonly string[];
  })[],
  candidatesFor: (turn: EvaluableTurn) => readonly Flight[],
): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const turn of turns) {
    if (seen.has(turn.id)) {
      issues.push(`${turn.id}: duplicate turn ID`);
    }
    seen.add(turn.id);
    if (turn.scored && !turn.requiresSelection) {
      issues.push(`${turn.id}: a scored turn must require a selection`);
    }
    if (!turn.scored) {
      continue;
    }
    const expected = expectedFlights(turn, candidatesFor(turn)).map((f) => f.id);
    if (expected.length === 0 && !turn.expectsNoFlight) {
      issues.push(`${turn.id}: no eligible flight exists`);
    }
    if (turn.expectedFlightIds) {
      const fixture = [...turn.expectedFlightIds].sort();
      if (JSON.stringify(fixture) !== JSON.stringify([...expected].sort())) {
        issues.push(
          `${turn.id}: fixture says [${fixture}] but the dataset says [${[...expected].sort()}]`,
        );
      }
    }
  }
  return issues;
}
