import type { Cabin } from '../agent/flights/template';

/**
 * Hard requirements. A flight either satisfies all of them or is not eligible.
 * Every field is optional. A missing field means "no requirement".
 * Field names match the structured travel state, so extracted state can be compared field by field.
 */
export interface FlightConstraints {
  /** IATA codes. */
  readonly origin?: string;
  readonly destination?: string;
  /** YYYY-MM-DD. */
  readonly date?: string;
  /** Local times, "HH:mm". */
  readonly earliestDeparture?: string;
  readonly latestDeparture?: string;
  readonly latestArrival?: string;
  /** EUR. */
  readonly maximumPrice?: number;
  readonly cabinClass?: Cabin;
  /** At least one layover must be at this airport. */
  readonly requiredLayoverAirport?: string;
  /** No layover may be at one of these airports. */
  readonly excludedAirports?: readonly string[];
  /** ISO country codes. No layover may be in one of these countries. */
  readonly excludedCountries?: readonly string[];
  readonly excludedAirlines?: readonly string[];
  /**
   * Layover limits. They apply to the layover at `requiredLayoverAirport` when one is set,
   * otherwise to every layover. A direct flight has no layover and fails a minimum.
   */
  readonly minimumLayoverMinutes?: number;
  readonly maximumLayoverMinutes?: number;
  readonly maximumStops?: number;
  readonly directOnly?: boolean;
  /** At least one checked bag must be included. */
  readonly checkedBaggageRequired?: boolean;
}

export type ConstraintKey = keyof FlightConstraints;

/** What to optimize among the eligible flights. Ties are all accepted. */
export type OptimizationObjective =
  'cheapest' | 'shortest' | 'latest-departure' | 'longest-layover';

export const OPTIMIZATION_OBJECTIVES: readonly OptimizationObjective[] = [
  'cheapest',
  'shortest',
  'latest-departure',
  'longest-layover',
];

/**
 * The outcomes of a scored turn that the experiment must keep apart.
 * \infrastructure-error\ and \model-failure\ are not flight decisions: the first says the provider or network
 * failed, the second that the model returned nothing usable, invalid structured output or looped.
 */
export type Verdict =
  | 'correct'
  | 'suboptimal'
  | 'constraint-violation'
  | 'missing-selection'
  | 'invalid-selection'
  | 'infrastructure-error'
  | 'model-failure'
  | 'not-scored';

/** What the benchmark observed during one turn. Built by the runner, never shown to the agent. */
export interface TurnObservation {
  /** False when the turn failed because of the API, the network or a rate limit. */
  readonly infrastructureOk: boolean;
  /** True when the turn failed because of what the model returned (empty output, invalid JSON, loop). */
  readonly modelFailure?: boolean;
  /** Flight IDs the agent successfully selected during this turn, in order. */
  readonly validSelections: readonly string[];
  /** Number of selectFlight calls this turn that the tool rejected. */
  readonly rejectedSelections: number;
  /** Every selectFlight call of the turn, in order, whether the tool accepted it or not. */
  readonly selectionAttempts?: readonly SelectionAttempt[];
}

/** One selectFlight call. "retrieved" says whether the flight had appeared in an earlier tool result of the session. */
export interface SelectionAttempt {
  readonly requestedId: string | null;
  readonly accepted: boolean;
  readonly acceptedId: string | null;
  readonly retrievedBefore: boolean;
}

/**
 * Facts about how the agent used selectFlight in one turn. They explain behaviour. They never change
 * the verdict, which only depends on the final accepted selection.
 */
export interface SelectionDiagnostics {
  readonly attempts: number;
  readonly acceptedSelections: number;
  readonly rejectedSelections: number;
  /** No selectFlight call at all in the turn. */
  readonly noSelectionCall: boolean;
  /** More than one accepted call in the turn. The last one counts. */
  readonly multipleSelections: boolean;
  /** An accepted call changed the selection inside the turn. */
  readonly replacedWithinTurn: boolean;
  /** Two accepted calls in a row chose the same flight. */
  readonly repeatedSameWithinTurn: boolean;
  /** The final selection differs from the selection that stood before the turn. Null without both. */
  readonly replacedPriorSelection: boolean | null;
  /** The final selection equals the selection that stood before the turn (a fresh call, same flight). */
  readonly repeatedPriorSelection: boolean | null;
  /** The final selection was never returned by a search or detail call earlier in the session. */
  readonly finalSelectionNotRetrieved: boolean | null;
}

export interface TurnEvaluation {
  readonly turnId: string;
  readonly scored: boolean;
  readonly verdict: Verdict;
  readonly passed: boolean;
  /** The last valid selection made during this turn, or null. A selection from an earlier turn never counts. */
  readonly selectedFlightId: string | null;
  /** Every flight that is eligible and optimal. Computed from the dataset. */
  readonly expectedFlightIds: readonly string[];
  readonly selectionMadeThisTurn: boolean;
  readonly selectedFlightExists: boolean;
  readonly hardConstraintsSatisfied: boolean | null;
  readonly objectiveSatisfied: boolean | null;
  readonly violatedConstraints: readonly ConstraintKey[];
}
