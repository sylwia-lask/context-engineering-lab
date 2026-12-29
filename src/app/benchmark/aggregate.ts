import {
  combineAccounting,
  efficiencyOf,
  type Efficiency,
  type ResourceAccounting,
} from './accounting';
import {
  mergeHardConstraintMetrics,
  mergeMemoryBreakdowns,
  type HardConstraintMetrics,
  type MemoryBreakdown,
} from './decision-quality';
import { mean, stdev } from './stats';
import type { BenchmarkResult, RunRecord } from './types';
import { combineTotals, type UsageTotals } from './usage-totals';

/** A number with its spread over runs. `sd` is null with fewer than two runs: no spread exists. */
export interface Spread {
  readonly mean: number | null;
  readonly sd: number | null;
  /** How many runs contributed a value. */
  readonly n: number;
}

/**
 * What can go wrong with the runs of one condition. Includes every run, incomplete ones too.
 * The unit is a run (one conversation), not a turn.
 */
export interface Reliability {
  readonly runs: number;
  readonly completeRuns: number;
  readonly incompleteRuns: number;
  readonly runStatuses: Readonly<Record<string, number>>;
  readonly plannedDecisions: number;
  readonly evaluatedDecisions: number;
  readonly correctDecisions: number;
  /** Pooled over all runs: evaluated / planned. */
  readonly completionRate: number | null;
  /** Pooled over all runs: correct / planned. */
  readonly endToEndSuccess: number | null;
  /** Pooled over all runs: correct / evaluated. Read it together with `completionRate`. */
  readonly decisionAccuracy: number | null;
  /** Final failure kind of failed turns, over all runs. */
  readonly turnFailureKinds: Readonly<Record<string, number>>;
  /** Failure kind of every failed request, including requests that a retry recovered. */
  readonly requestFailureKinds: Readonly<Record<string, number>>;
  readonly retries: number;
}

export interface StrategySummary {
  /** The strategy implementation. Several summaries can share it (the Structured State ablation). */
  readonly strategyId: string;
  /** The identity of this condition. Unique among the summaries of one benchmark. */
  readonly configId: string;
  /** The complete settings of the configuration. */
  readonly settings: Readonly<Record<string, number>>;
  readonly strategyName: string;
  readonly condition: RunRecord['condition'];
  readonly isReference: boolean;
  /** Every run of this condition, complete or not. */
  readonly runs: readonly RunRecord[];
  /** Runs that finished with every planned decision judged. Rankings use only these. */
  readonly completeRuns: readonly RunRecord[];
  readonly completedRuns: number;
  /** Runs that stopped early (failed, cancelled, out of budget) or left decisions unavailable. */
  readonly incompleteRuns: number;
  readonly reliability: Reliability;
  /** Decision accuracy of COMPLETE runs only: one value per run, mean and sd over runs. */
  readonly accuracy: Spread;
  readonly inputTokens: Spread;
  readonly outputTokens: Spread;
  readonly totalTokens: Spread;
  readonly requests: Spread;
  readonly toolCalls: Spread;
  readonly latencyMs: Spread;
  readonly costUsd: Spread;
  readonly costPerCorrectUsd: Spread;
  /** Total cost of complete runs / total correct decisions: a ratio of sums. Null with no correct decision or incomplete cost. */
  readonly costPerCorrectPooledUsd: number | null;
  /** Total tokens of complete runs / total correct decisions: a ratio of sums. */
  readonly tokensPerCorrectPooled: number | null;
  /** Decision counts of COMPLETE runs, pooled. Decisions of one conversation are not independent samples. */
  readonly correctDecisions: number;
  readonly evaluatedDecisions: number;
  /** Totals of COMPLETE runs. Cache figures here are the ones the comparison table shows. */
  readonly totals: UsageTotals;
  /** Totals of ALL runs, incomplete ones included: what the condition actually consumed. */
  readonly totalsAllRuns: UsageTotals;
  readonly usageIncomplete: boolean;
  /** Scored, unscored and full-conversation totals of COMPLETE runs, pooled, with the turn counts. */
  readonly accounting: ResourceAccounting;
  /** The same for ALL runs. */
  readonly accountingAllRuns: ResourceAccounting;
  /** Pooled efficiency of COMPLETE runs: ratios of sums over the pooled correct decisions. */
  readonly efficiency: Efficiency;
  /** Hard constraint satisfaction of COMPLETE runs, pooled, with constraint-level diagnostics. */
  readonly hardConstraints: HardConstraintMetrics;
  /** Hard constraint satisfaction over ALL runs: what the reliability table shows. */
  readonly hardConstraintsAllRuns: HardConstraintMetrics;
  /** Accuracy by counterfactual memory dependence, COMPLETE runs, pooled. */
  readonly memoryBreakdown: MemoryBreakdown;
}

const spread = (values: readonly (number | null)[]): Spread => ({
  mean: mean(values),
  sd: stdev(values),
  n: values.filter((v) => v !== null).length,
});

function reliability(runs: readonly RunRecord[]): Reliability {
  const m = runs.map((r) => r.metrics);
  const sum = (pick: (x: RunRecord['metrics']) => number) => m.reduce((n, x) => n + pick(x), 0);
  const merge = (pick: (x: RunRecord['metrics']) => Readonly<Record<string, number>>) => {
    const result: Record<string, number> = {};
    for (const x of m) {
      for (const [k, v] of Object.entries(pick(x))) {
        result[k] = (result[k] ?? 0) + v;
      }
    }
    return result;
  };
  const planned = sum((x) => x.plannedDecisions);
  const evaluated = sum((x) => x.evaluatedDecisions);
  const correct = sum((x) => x.correctDecisions);
  const statuses: Record<string, number> = {};
  for (const r of runs) {
    const key = r.metrics.complete
      ? 'complete'
      : r.status === 'completed'
        ? 'incomplete'
        : r.status;
    statuses[key] = (statuses[key] ?? 0) + 1;
  }
  return {
    runs: runs.length,
    completeRuns: runs.filter((r) => r.metrics.complete).length,
    incompleteRuns: runs.filter((r) => !r.metrics.complete).length,
    runStatuses: statuses,
    plannedDecisions: planned,
    evaluatedDecisions: evaluated,
    correctDecisions: correct,
    completionRate: planned === 0 ? null : evaluated / planned,
    endToEndSuccess: planned === 0 ? null : correct / planned,
    decisionAccuracy: evaluated === 0 ? null : correct / evaluated,
    turnFailureKinds: merge((x) => x.turnFailureKinds),
    requestFailureKinds: merge((x) => x.requestFailureKinds),
    retries: runs.reduce((n, r) => n + r.retries.length, 0),
  };
}

function pooledCost(m: readonly RunRecord['metrics'][]): number | null {
  const correct = m.reduce((n, x) => n + x.correctDecisions, 0);
  const usd =
    m.every((x) => x.cost.usd !== null) && m.length > 0
      ? m.reduce((n, x) => n + (x.cost.usd ?? 0), 0)
      : null;
  return correct > 0 && usd !== null ? usd / correct : null;
}

function pooledTokens(m: readonly RunRecord['metrics'][]): number | null {
  const correct = m.reduce((n, x) => n + x.correctDecisions, 0);
  const tokens =
    m.every((x) => x.totalTokens !== null) && m.length > 0
      ? m.reduce((n, x) => n + (x.totalTokens ?? 0), 0)
      : null;
  return correct > 0 && tokens !== null ? tokens / correct : null;
}

/**
 * One summary per condition, in the order the conditions first ran. A condition is a configuration
 * (configId), not a strategy: two configurations of one strategy get two summaries.
 */
export function summarizeStrategies(result: BenchmarkResult): StrategySummary[] {
  const ids = [...new Set(result.runs.map((r) => r.configId))];
  return ids.map((id) => {
    const runs = result.runs.filter((r) => r.configId === id);
    const complete = runs.filter((r) => r.metrics.complete);
    const m = complete.map((r) => r.metrics);
    const accounting = combineAccounting(
      m.map((x) => x.accounting),
      result.config.pricing,
    );
    return {
      strategyId: runs[0].strategyId,
      configId: id,
      settings: runs[0].strategySettings,
      accounting,
      accountingAllRuns: combineAccounting(
        runs.map((r) => r.metrics.accounting),
        result.config.pricing,
      ),
      efficiency: efficiencyOf(
        accounting,
        m.reduce((n, x) => n + x.correctDecisions, 0),
      ),
      hardConstraints: mergeHardConstraintMetrics(m.map((x) => x.hardConstraints)),
      hardConstraintsAllRuns: mergeHardConstraintMetrics(
        runs.map((r) => r.metrics.hardConstraints),
      ),
      memoryBreakdown: mergeMemoryBreakdowns(m.map((x) => x.memoryBreakdown)),
      strategyName: runs[0].strategyName,
      condition: runs[0].condition,
      isReference: runs[0].isReference,
      runs,
      completeRuns: complete,
      completedRuns: complete.length,
      incompleteRuns: runs.length - complete.length,
      reliability: reliability(runs),
      accuracy: spread(m.map((x) => x.decisionAccuracy)),
      inputTokens: spread(m.map((x) => x.inputTokens)),
      outputTokens: spread(m.map((x) => x.outputTokens)),
      totalTokens: spread(m.map((x) => x.totalTokens)),
      requests: spread(m.map((x) => x.requests)),
      toolCalls: spread(m.map((x) => x.toolCalls)),
      latencyMs: spread(m.map((x) => x.cumulativeLatencyMs)),
      costUsd: spread(m.map((x) => x.cost.usd)),
      costPerCorrectUsd: spread(m.map((x) => x.costPerCorrectDecisionUsd)),
      costPerCorrectPooledUsd: pooledCost(m),
      tokensPerCorrectPooled: pooledTokens(m),
      correctDecisions: m.reduce((n, x) => n + x.correctDecisions, 0),
      evaluatedDecisions: m.reduce((n, x) => n + x.evaluatedDecisions, 0),
      totals: combineTotals(m, result.config.pricing),
      totalsAllRuns: combineTotals(
        runs.map((r) => r.metrics),
        result.config.pricing,
      ),
      usageIncomplete: runs.some((r) => r.metrics.usageIncomplete),
    };
  });
}

/** Strategies first. The two control conditions are listed apart and are never part of a ranking. */
export function splitReference(summaries: readonly StrategySummary[]) {
  return {
    strategies: summaries.filter((s) => !s.isReference),
    reference: summaries.filter((s) => s.isReference),
  };
}
