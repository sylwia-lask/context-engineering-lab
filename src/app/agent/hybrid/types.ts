import type { TravelState } from '../strategies/structured-state';
import type { ToolExecution } from '../types';

/**
 * The structured requirements both hybrid architectures extract: the shared travel state of Strategy E
 * plus two per-turn fields: a flag that says whether THIS message asks for a flight, and the list of
 * fields that THIS message limits to the current search. Both are decided by the
 * model from the natural language of the message. Neither is carried to the next turn as state.
 */
export interface HybridRequirements extends TravelState {
  selectionRequested: boolean;
  /** Names of the requirement fields that the latest message limits to the search it triggers. */
  currentSearchOnly: (keyof TravelState)[];
}

/**
 * What happened in one hybrid turn. Every outcome has one meaning, so a reader of an export can tell
 * a search that found nothing eligible from a search that never ran or a selection that failed.
 */
export type HybridOutcome =
  /** A flight was selected. */
  | 'selected'
  /** The search ran and returned flights (or none), and no flight satisfies every requirement. */
  | 'no-eligible-candidate'
  /** A selection was requested, but the origin, the destination or the date was not extracted. No search ran. */
  | 'incomplete-route'
  /** The extracted origin or destination is not an airport of the flight database. No search ran. */
  | 'unknown-airport'
  /** The search tool returned an error. No requirement was applied to any flight. */
  | 'search-error'
  /** An eligible flight was chosen, and the selection tool rejected it. */
  | 'selection-rejected'
  /** The model reported that the message does not ask for a flight. Nothing was searched. */
  | 'not-requested'
  /** The extraction output was unusable. This is a model failure, not a decision. */
  | 'invalid-output';
/** Outcomes in which the extracted requirements were applied to a real search result. */
export const SEARCH_APPLIED_OUTCOMES: readonly HybridOutcome[] = [
  'selected',
  'no-eligible-candidate',
  'selection-rejected',
];
/** The facts that belong to one outcome, discriminated by `kind` (the outcome it explains). */
export type OutcomeDetail =
  | { readonly kind: 'incomplete-route'; readonly missing: readonly string[] }
  | {
      readonly kind: 'unknown-airport';
      readonly field: 'origin' | 'destination';
      readonly value: string;
    }
  | { readonly kind: 'search-error'; readonly error: string }
  | {
      readonly kind: 'selection-rejected';
      readonly flightId: string;
      readonly error: string;
    }
  | { readonly kind: 'invalid-output'; readonly reason: string };
/** A short, human-readable form of an outcome detail, for the inspector and the CSV export. */
export function describeOutcomeDetail(detail: OutcomeDetail): string {
  switch (detail.kind) {
    case 'incomplete-route':
      return `missing: ${detail.missing.join(', ')}`;
    case 'unknown-airport':
      return `${detail.field} "${detail.value}" is not in the flight database`;
    case 'search-error':
      return `search tool error: ${detail.error}`;
    case 'selection-rejected':
      return `selectFlight rejected ${detail.flightId}: ${detail.error}`;
    case 'invalid-output':
      return detail.reason;
  }
}
/** One local, deterministic operation. It is not a model request and its time is never model latency. */
export interface LocalOperation {
  readonly name: 'searchFlights' | 'filter-and-rank' | 'selectFlight' | 'compose-response';
  readonly durationMs: number;
  /** A short human-readable summary. */
  readonly summary: string;
}

/** Everything the turn inspector shows about one hybrid turn. Production data only: no evaluation metadata. */
export interface HybridTurnDetails {
  readonly architectureId: string;
  /** The exact text sent to the model as the extraction input. */
  readonly extractionInput: string | null;
  /** The previous extracted requirements given to the model (incremental architecture), else null. */
  readonly previousState: TravelState | null;
  /** The model's raw extraction output, or null when no response arrived. */
  readonly rawOutput: string | null;
  /** The validated requirements, or null when validation failed or no response arrived. */
  readonly requirements: HybridRequirements | null;
  /** The extracted optimization objective (null: none was extracted). */
  readonly objective: string | null;
  /** True when the solver had to use its documented default objective because none was extracted. */
  readonly objectiveDefaulted: boolean;
  readonly selectionRequested: boolean | null;
  /** Fields the latest message limited to the current search, as the model reported them. */
  readonly currentSearchOnly: readonly string[] | null;
  /** Incremental architecture only: fields whose search-limited value ended with this turn's search. */
  readonly expiredFields: readonly string[];
  readonly candidatesRetrieved: number | null;
  readonly eligibleCandidates: number | null;
  readonly selectedFlightId: string | null;
  readonly outcome: HybridOutcome | null;
  /** The facts behind an outcome that has any (the missing fields, the rejected flight, the error). */
  readonly outcomeDetail: OutcomeDetail | null;
  /** Why this outcome: counts per violated constraint, the objective and the tie-break. */
  readonly explanation: string | null;
  /** Time of the model request(s), as the provider-latency metrics count it. */
  readonly modelLatencyMs: number | null;
  /** Time of the local operations. Never added to model latency. */
  readonly localComputationMs: number;
  readonly localOperations: readonly LocalOperation[];
  /** The searchFlights and selectFlight executions that ran locally. Not Gemini function calls. */
  readonly toolExecutions: readonly ToolExecution[];
}
