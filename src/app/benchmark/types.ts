import type { StrategyStateView } from '../agent/strategies/strategy';
import type { DatasetProfile } from '../agent/flights/template';
import type { FailureKind, GenerationSettings, RequestRecord, TurnFailure } from '../agent/types';
import type { SystemPromptVariant } from '../agent/system-prompt';
import type { ClaimDiagnostic } from '../evaluation/claims';
import type { StateMismatch } from '../evaluation/state-comparison';
import type {
  FlightConstraints,
  OptimizationObjective,
  SelectionDiagnostics,
  TurnEvaluation,
} from '../evaluation/types';
import type { ScenarioLength } from '../scenarios/types';
import type { MemoryAnalysis } from '../scenarios/memory-dependence';
import type { Efficiency, ResourceAccounting } from './accounting';
import type { HardConstraintMetrics, MemoryBreakdown } from './decision-quality';
import type { PricingConfig } from './pricing';
import type { PricingPlan } from './pricing-plan';
import { HYBRID_IDS, isHybridId, type ArchitectureId } from '../agent/hybrid/ids';
import type { HybridTurnDetails } from '../agent/hybrid/types';
import type { ExtractionDiagnostics } from '../evaluation/state-comparison';
import type { UsageTotals } from './usage-totals';
import type { Provenance } from './provenance';

/**
 * Two control conditions. Neither is a context strategy and neither is ranked with the strategies.
 *
 * - The informed reference starts every scored turn in a fresh session and gives the model a complete,
 *   correct restatement of the current requirements. It is told the answer to "what do I need?",
 *   not the answer to "which flight?".
 * - The current-message-only baseline starts every scored turn in a fresh session and sends the
 *   original user message alone, with the same system prompt and tools. It has no earlier
 *   conversation, no structured memory, no restated requirements and no earlier selection.
 *   It shows whether a scenario can be solved without any memory.
 */
export const REFERENCE_ID = 'fresh-reference';
export const STATELESS_ID = 'current-message-only';

export { HYBRID_IDS, isHybridId };

/**
 * What a condition is. A hybrid architecture is a separate experimental family. It is not a context
 * strategy, and it is not a control.
 */
export type ConditionKind =
  'strategy' | 'informed-reference' | 'stateless-baseline' | 'hybrid-architecture';

export function conditionOf(id: string): ConditionKind {
  return id === REFERENCE_ID
    ? 'informed-reference'
    : id === STATELESS_ID
      ? 'stateless-baseline'
      : isHybridId(id)
        ? 'hybrid-architecture'
        : 'strategy';
}

/** The two control conditions. Hybrid architectures and strategies are not controls. */
export const isControl = (id: string): boolean => {
  const kind = conditionOf(id);
  return kind === 'informed-reference' || kind === 'stateless-baseline';
};

/** True for a condition that has strategy settings and a registered context strategy. */
export const isContextStrategy = (id: string): boolean => conditionOf(id) === 'strategy';

export const CONDITION_NAMES: Record<string, string> = {
  [REFERENCE_ID]: 'Informed reference (fresh context, restated requirements)',
  [STATELESS_ID]: 'Current message only (stateless baseline)',
};

export interface StrategySelection {
  /** A strategy ID, or one of the two control IDs. */
  readonly id: string;
  readonly settings: Readonly<Record<string, number>>;
}

/** How the order of the conditions is chosen within each repetition. */
export type OrderPolicy = 'fixed' | 'random' | 'counterbalanced';

export interface BenchmarkConfig {
  /**
   * The primary model: the model selected in the header. A benchmark without model comparison uses
   * only this model. With comparison it is the first of the active models.
   */
  readonly model: string;
  /** Opt-in. When false, comparisonModels is ignored everywhere: execution, estimates, limits, results. */
  readonly compareModels: boolean;
  /** The additional models of a comparison, besides model. Only used while compareModels is true. */
  readonly comparisonModels: readonly string[];
  readonly scenarioId: string;
  readonly length: ScenarioLength;
  readonly datasetProfile: DatasetProfile;
  readonly strategies: readonly StrategySelection[];
  readonly repetitions: number;
  /** Intentional pauses. They are never counted as model latency. */
  readonly delayBetweenTurnsMs: number;
  readonly delayBetweenRunsMs: number;
  /**
   * "fixed": the order the strategies were selected, in every repetition.
   * "random": a seeded shuffle per repetition. Reproducible, but not balanced.
   * "counterbalanced": rotations of a balanced Latin square (Williams design), so each condition takes
   * each position equally often. Balanced only when the number of repetitions is a multiple of the
   * number of rotations (see `planRuns`).
   */
  readonly order: OrderPolicy;
  /** Seed of the random and counterbalanced orders, and base seed of the search result shuffle. */
  readonly seed: number;
  /**
   * How searchFlights orders its results: the dataset order, or a seeded shuffle with one permutation
   * per repetition that every condition of that repetition shares.
   */
  readonly searchOrder: 'original' | 'seeded-shuffle';
  /** The base system prompt: the default, or the explicitly labelled requirement-list variant. */
  readonly systemPromptVariant: SystemPromptVariant;
  /** Stop starting new model requests once this many have been sent. Overhead and retries count. */
  readonly maxTotalRequests: number;
  /** Stop once this many tokens (API totalTokenCount) have been reported. Null: no limit. */
  readonly maxTotalTokens: number | null;
  /**
   * Stop once the estimated list-price cost reaches this many USD. Null: no limit. Requires pricing.
   * The benchmark also stops if it can no longer estimate the spend, instead of continuing blindly.
   */
  readonly maxEstimatedUsd: number | null;
  readonly maxRequestsPerTurn: number;
  /** Extra attempts after an infrastructure failure such as a rate limit. 0 means never retry. */
  readonly maxRetriesPerTurn: number;
  /** Client-side timeout of one model request in milliseconds. Null: no timeout. */
  readonly requestTimeoutMs: number | null;
  /** Only the settings the user chose. A missing field is the provider default. */
  readonly generation: GenerationSettings;
  /** The prices of the primary model. */
  readonly pricing: PricingConfig | null;
  /** The prices of the additional comparison models, by model ID. Only used while comparing. */
  readonly pricingByModel: Readonly<Record<string, PricingConfig | null>>;
  /**
   * Active models whose manually entered prices were incomplete when the benchmark was configured, with
   * the price categories that were missing. Such a model has no cost estimate: incomplete prices are
   * never completed with zeros. Only active models are kept.
   */
  readonly incompletePricing: Readonly<Record<string, readonly string[]>>;
  /**
   * For scenarios with injected filler: the approximate amount of filler context in tokens. Null: the
   * scenario's own sizes. The measured prompt sizes are recorded per turn, this is only a target.
   */
  readonly contextTargetTokens: number | null;
  /**
   * Keep the exact messages of every request in the results (shared, not copied: a long conversation
   * is stored once). Needed to inspect the context and to export snapshots.
   */
  readonly keepRequestSnapshots: boolean;
}

export const DEFAULT_BENCHMARK_CONFIG: BenchmarkConfig = {
  model: 'gemini-3.5-flash-lite',
  compareModels: false,
  comparisonModels: [],
  scenarioId: 'conference-speaker',
  length: 'short',
  datasetProfile: 'small',
  strategies: [{ id: 'full-history', settings: {} }],
  repetitions: 1,
  delayBetweenTurnsMs: 0,
  delayBetweenRunsMs: 0,
  order: 'counterbalanced',
  seed: 1,
  searchOrder: 'seeded-shuffle',
  systemPromptVariant: 'default',
  maxTotalRequests: 300,
  maxTotalTokens: 2_000_000,
  maxEstimatedUsd: null,
  maxRequestsPerTurn: 8,
  maxRetriesPerTurn: 2,
  requestTimeoutMs: 120_000,
  generation: {},
  pricing: null,
  pricingByModel: {},
  incompletePricing: {},
  contextTargetTokens: null,
  keepRequestSnapshots: true,
};

export type TurnStatus =
  /** The agent finished the turn (even if its answer was wrong). */
  | 'completed'
  /** The turn failed after all allowed attempts. The run stopped here. */
  | 'failed'
  | 'cancelled'
  /** The run stopped before this turn, or a control condition skipped it. */
  | 'skipped';

export interface RetryRecord {
  readonly turnId: string;
  readonly attempt: number;
  readonly kind: FailureKind | null;
  readonly error: string;
  readonly waitedMs: number;
}

export interface TurnResult {
  readonly turnId: string;
  readonly index: number;
  readonly label: string;
  readonly scored: boolean;
  /** The prompt sent to the agent, which is public. */
  readonly prompt: string;
  readonly status: TurnStatus;
  readonly attempts: number;
  /** Agent turn IDs of every attempt. Failed attempts are rolled back but their usage still counts. */
  readonly attemptTurnIds: readonly string[];
  readonly requestIds: readonly string[];
  readonly startedAt: string;
  readonly endedAt: string;
  /** Time spent waiting for the agent, summed over attempts. Intentional delays are excluded. */
  readonly durationMs: number;
  readonly reply: string | null;
  readonly error: string | null;
  readonly failure: TurnFailure | 'cancelled' | 'budget' | null;
  /** The precise failure kind of the turn after all attempts, or null if it succeeded. */
  readonly failureKind: FailureKind | null;
  /** Evaluation layer only. Never sent to the agent. */
  readonly evaluation: TurnEvaluation | null;
  readonly expectedConstraints: FlightConstraints;
  readonly objective: OptimizationObjective;
  /** Whether the scenario metadata says the answer needs information from earlier turns. Null when unknown. */
  readonly memoryDependent: boolean | null;
  /**
   * Counterfactual memory dependence of this turn (strong, weak or independent), with the tests behind
   * it and the retention distances. Evaluator and inspector only: never sent to the agent. Null for
   * unscored turns, turns that were not executed, and scenarios without memory metadata.
   */
  readonly memoryAnalysis: MemoryAnalysis | null;
  /** How the agent used selectFlight in the final successful attempt. Never affects the verdict. */
  readonly selectionDiagnostics: SelectionDiagnostics | null;
  /** What the reply says was selected versus what was selected. A diagnostic, not a metric. */
  readonly claim: ClaimDiagnostic | null;
  /** Prompt tokens reported for the first main request of the final attempt: the measured context size. */
  readonly contextTokensAtStart: number | null;
  /** Extracted state versus expected constraints, for Structured State and the hybrid architectures. */
  readonly stateMismatches: readonly StateMismatch[] | null;
  /**
   * Hybrid architectures only: the extraction mismatches grouped by kind, and the selection intent
   * against the scenario. Evaluator side. Never fed back to the agent or the solver.
   */
  readonly extractionDiagnostics: ExtractionDiagnostics | null;
  /** Hybrid architectures only: the production-side record of the turn (input, output, solver, timings). */
  readonly hybrid: HybridTurnDetails | null;
  /** Derived strategy state after the turn: the summary or the structured state. */
  readonly strategyState: StrategyStateView | null;
  readonly metrics: UsageTotals;
}

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'budget-exceeded';

/**
 * Decision counts of a run. Every planned scored decision is in exactly one of these states:
 * correct, incorrect, or unavailable. Unavailable decisions (infrastructure failure, cancellation,
 * budget, or never reached because the run stopped) are neither correct nor incorrect.
 */
export interface RunMetrics extends UsageTotals {
  readonly plannedDecisions: number;
  /** Scored turns for which at least one attempt was made. */
  readonly attemptedDecisions: number;
  /** Decisions that could be judged: a verdict that says something about the model. */
  readonly evaluatedDecisions: number;
  readonly correctDecisions: number;
  readonly incorrectDecisions: number;
  readonly unavailableDecisions: number;
  readonly infrastructureErrors: number;
  /** Decisions lost because of what the model returned (empty output, invalid JSON, loop exhaustion). */
  readonly modelFailures: number;
  readonly cancelledDecisions: number;
  /** correct / evaluated. Null when nothing was evaluated. NEVER read it without `completionRate`. */
  readonly decisionAccuracy: number | null;
  /** evaluated / planned. */
  readonly completionRate: number | null;
  /** correct / planned. An unanswered decision counts as not successful. */
  readonly endToEndSuccess: number | null;
  /** True only for a run that finished and has no unavailable decision. Only these are ranked. */
  readonly complete: boolean;
  readonly tokensPerCorrectDecision: number | null;
  readonly costPerCorrectDecisionUsd: number | null;
  readonly verdictCounts: Readonly<Record<string, number>>;
  /** Final failure kind of each turn that failed after its retries. */
  readonly turnFailureKinds: Readonly<Record<string, number>>;
  /** Failure kind of every failed request, including requests that were retried successfully. */
  readonly requestFailureKinds: Readonly<Record<string, number>>;
  readonly endToEndMs: number;
  /**
   * Resource use split into all executed turns, scored turns and unscored turns, with the turn counts.
   * The fields inherited from UsageTotals are the full-conversation totals, as before.
   */
  readonly accounting: ResourceAccounting;
  readonly efficiency: Efficiency;
  /** Hard constraint satisfaction and constraint-level diagnostics. Next to, not instead of, accuracy. */
  readonly hardConstraints: HardConstraintMetrics;
  /** Accuracy of evaluated decisions by counterfactual memory dependence. */
  readonly memoryBreakdown: MemoryBreakdown;
}

export interface RunRecord {
  readonly runId: string;
  readonly runIndex: number;
  readonly repetition: number;
  /** 1-based position of this run inside its repetition (its execution position in the block). */
  readonly positionInRepetition: number;
  /** The model every request of this run was sent to (the requested model ID). */
  readonly model: string;
  /** The distinct model versions the provider reported for this run's responses. Empty: none reported. */
  readonly modelVersions: readonly string[];
  /** The architecture: the LLM tool agent, or one of the hybrid architectures. */
  readonly architecture: ArchitectureId;
  /**
   * The identity of the complete experimental cell: model, architecture and condition configuration.
   * Results are grouped by this, so two models, two architectures or two configurations never merge.
   */
  readonly cellId: string;
  /** The strategy implementation, the control ID, or the hybrid architecture ID. */
  readonly strategyId: string;
  /**
   * The identity of the condition: the strategy ID plus every setting that differs from its default
   * (structured-state#includePreviousAssistantResponse=0). Results are grouped by this, never by
   * strategyId, so two configurations of one strategy are never merged.
   */
  readonly configId: string;
  readonly strategyName: string;
  /** The complete settings of the configuration, defaults included. */
  readonly strategySettings: Readonly<Record<string, number>>;
  readonly condition: ConditionKind;
  /** True for both control conditions. Controls are never ranked with strategies. */
  readonly isReference: boolean;
  /** The search result ordering this run used. Shared by every run of the same repetition. */
  readonly searchOrder: {
    readonly policy: 'original' | 'seeded-shuffle';
    readonly seed: number | null;
  };
  readonly status: RunStatus;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly sessionIds: readonly string[];
  /** Number of injected fixture turns placed before the conversation. */
  readonly injectedTurns: number;
  readonly turns: readonly TurnResult[];
  readonly requests: readonly RequestRecord[];
  readonly retries: readonly RetryRecord[];
  readonly error: string | null;
  /** Why the run stopped early, if it did. */
  readonly failureKind: FailureKind | null;
  readonly metrics: RunMetrics;
}

export type BenchmarkStatus = 'running' | 'completed' | 'cancelled' | 'budget-exceeded';

export type BudgetReason = 'requests' | 'tokens' | 'usd' | 'usd-unestimable' | 'usd-needs-pricing';

export interface BenchmarkResult {
  readonly schemaVersion: 5;
  readonly status: BenchmarkStatus;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly config: BenchmarkConfig;
  /**
   * Whether model comparison was enabled and which models were ACTIVE (executed). Models that were
   * configured but inactive are not listed: they never take part in a benchmark.
   */
  readonly modelComparison: {
    readonly enabled: boolean;
    readonly primaryModel: string;
    readonly activeModels: readonly string[];
  };
  /** The prices this benchmark used, frozen when it started. */
  readonly pricingPlan: PricingPlan;
  readonly provenance: Provenance;
  readonly versions: {
    readonly datasetVersion: string;
    readonly datasetSeed: number;
    readonly datasetFingerprint: string;
    readonly scenarioVersion: string;
    readonly scenarioName: string;
  };
  /** The planned order of runs, in execution order, with the rotation that produced it. */
  readonly executionOrder: readonly {
    readonly runIndex: number;
    readonly repetition: number;
    readonly position: number;
    readonly model: string;
    readonly architecture: ArchitectureId;
    readonly strategyId: string;
    readonly configId: string;
    readonly cellId: string;
  }[];
  /** Whether the planned order is balanced, and why not if it is not. */
  readonly orderBalance: {
    readonly balanced: boolean;
    readonly rotations: number;
    readonly note: string;
  };
  readonly runs: readonly RunRecord[];
  readonly totalRequestsMade: number;
  /** Totals the request gate counted, and the limit that stopped the benchmark, if any. */
  readonly spend: {
    readonly requests: number;
    readonly reportedTokens: number;
    readonly estimatedUsd: number | null;
    readonly budgetReason: BudgetReason | null;
  };
  /**
   * Whether the user asked to cancel, and how many requests were in flight and aborted at that moment.
   * An aborted request may still have been processed, and billed, by the provider.
   */
  readonly cancellation: {
    readonly requested: boolean;
    readonly requestsAbortedInFlight: number;
    readonly note: string;
  };
  readonly notes: readonly string[];
}

export interface Progress {
  readonly runIndex: number;
  readonly totalRuns: number;
  readonly completedRuns: number;
  readonly strategyId: string;
  readonly configId: string;
  readonly model: string;
  readonly strategyName: string;
  readonly repetition: number;
  readonly turnIndex: number;
  readonly totalTurns: number;
  readonly requestsMade: number;
}
