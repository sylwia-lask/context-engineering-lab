import type { TravelState } from '../strategies/structured-state';
import type { ToolExecution } from '../types';

/**
 * The structured requirements both hybrid architectures extract: the shared travel state of Strategy E
 * plus one per-turn flag that says whether THIS message asks for a flight. The flag is decided by the
 * model from the natural language of the message. It is never carried to the next turn.
 */
export interface HybridRequirements extends TravelState {
  selectionRequested: boolean;
}

/** What the deterministic solver concluded for one turn. */
export type HybridOutcome =
  /** A flight was selected. */
  | 'selected'
  /** A valid interpretation, a selection was requested, and no flight satisfies every requirement. */
  | 'no-eligible'
  /** The message does not ask for a flight. */
  | 'not-requested'
  /** The extraction output was unusable. This is a model failure, not a decision. */
  | 'invalid-output';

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
  readonly candidatesRetrieved: number | null;
  readonly eligibleCandidates: number | null;
  readonly selectedFlightId: string | null;
  readonly outcome: HybridOutcome | null;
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
