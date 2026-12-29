import type { EvaluableTurn } from '../evaluation/engine';
import type { ConstraintKey, FlightConstraints, OptimizationObjective } from '../evaluation/types';

export type ScenarioLength = 'short' | 'medium' | 'long';

export const SCENARIO_LENGTHS: readonly ScenarioLength[] = ['short', 'medium', 'long'];

/** The kinds of memory challenge a turn can contain. Used to report results by challenge. */
export type MemoryChallenge =
  | 'persistent-constraint'
  | 'stated-preference'
  | 'obsolete-constraint-removed'
  | 'constraint-updated'
  | 'combined-constraints'
  | 'destination-change'
  | 'distraction-ignored'
  | 'tolerance-not-requirement'
  | 'objective-change';

/** One requirement that a turn must remember. See MemoryMeta.retains. */
export interface RetainedRequirement {
  readonly constraint: ConstraintKey;
  readonly introducedIn: string;
  readonly lastStatedIn?: string;
  readonly reinforcedIn?: readonly string[];
}

/**
 * What a turn needs from the conversation so far. Scenario metadata only: it is never sent to the
 * model, and tests verify every claim in it against the flight data.
 */
export interface MemoryMeta {
  /**
   * True when the correct answer needs a requirement from an earlier turn. Verified by tests: the
   * optimal flights computed from `statedNow` alone must differ from the real optimal flights.
   */
  readonly dependent: boolean;
  /**
   * The requirements the CURRENT message states by itself (the route and date are known from the
   * system prompt). This is exactly what a memoryless agent can know.
   */
  readonly statedNow: FlightConstraints;
  readonly statedObjective: OptimizationObjective;
  /**
   * Requirements that must be remembered. introducedIn is the turn where the value that is active now
   * first appeared. lastStatedIn is the most recent turn that stated it explicitly: the introduction,
   * or a later message that repeated the same value (a reinforcement). 
einforcedIn lists those later
   * messages. The two optional fields are absent in hand-written fixtures, where the introduction is the
   * only statement.
   */
  readonly retains: readonly RetainedRequirement[];
  /**
   * The optimization objective, when the current message does not state it and the agent must carry it
   * over from an earlier turn. Absent when the message states its objective itself.
   */
  readonly retainedObjective?: {
    readonly objective: OptimizationObjective;
    readonly introducedIn: string;
    readonly lastStatedIn?: string;
  };
  /** Requirements that were active before and must no longer be applied, and the turn that revoked each. */
  readonly forgets: readonly { readonly constraint: ConstraintKey; readonly revokedIn: string }[];
  readonly challenges: readonly MemoryChallenge[];
}

/** One user message of a benchmark scenario, with everything needed to judge the answer. */
export interface ScenarioTurn extends EvaluableTurn {
  /** Present on scenarios that test retention. Absent on the naturalistic conference scenario. */
  readonly memory?: MemoryMeta;
  readonly label: string;
  /** The exact text sent to the agent. It must contain every requirement the turn needs. */
  readonly prompt: string;
  /** Flight IDs that count as correct. Checked against the dataset by tests, never sent to the agent. */
  readonly expectedFlightIds?: readonly string[];
  readonly requiresSelection: boolean;
  /** What behavior this turn tests. For readers of the results, not for the agent. */
  readonly description: string;
}

/**
 * Fixture context injected before the real conversation starts.
 * It is stored in the history with `injected: true` so it is never mistaken for generated conversation.
 */
export interface InjectedTurn {
  readonly id: string;
  readonly user: string;
  /** Local tool calls the assistant "made" in this turn. They are executed against the real tools. */
  readonly toolCalls?: readonly { readonly name: string; readonly args: Record<string, unknown> }[];
  readonly assistant: string;
}

/** A scenario at one length, ready to run. */
export interface ScenarioInstance {
  readonly scenarioId: string;
  readonly scenarioName: string;
  readonly version: string;
  readonly length: ScenarioLength;
  readonly turns: readonly ScenarioTurn[];
  readonly injectedContext: readonly InjectedTurn[];
  /** Complete, standalone description of the requirements for each scored turn. Used only by the reference condition. */
  readonly referencePrompts: Readonly<Record<string, string>>;
}

/** Options of ScenarioDefinition.build. */
export interface ScenarioBuildOptions {
  /** Approximate amount of injected filler, in tokens, for scenarios that have filler. */
  readonly targetContextTokens?: number | null;
}

export interface ScenarioDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  /** What the length selector means for this scenario. */
  readonly lengthMeaning: string;
  build(length: ScenarioLength, options?: ScenarioBuildOptions): ScenarioInstance;
}
