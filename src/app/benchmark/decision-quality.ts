import type { ConstraintKey } from '../evaluation/types';
import { MEMORY_CLASSES, type MemoryClass } from '../scenarios/memory-dependence';
import type { TurnResult } from './types';

/**
 * Hard Constraint Satisfaction Rate (HCSR), next to the primary decision accuracy. It does not
 * replace or redefine it.
 *
 *  - Decision accuracy asks: is the final selection eligible AND optimal?
 *  - HCSR asks: is the final successful selection eligible, optimal or not?
 *
 * A valid but slightly dearer flight passes HCSR and fails accuracy. A flight that breaks a mandatory
 * requirement fails both. A missing, invalid or unusable selection fails both.
 *
 * Denominator: the same evaluated decisions as decision accuracy (the existing failure policy).
 * Infrastructure failures, cancellations, budget stops and decisions never reached are not evaluated.
 * They are reported apart (`unavailable`), and never counted as a pass or a failure.
 */
export interface ConstraintDiagnostic {
  /** Evaluated decisions in which the constraint was active (a requirement of that turn). */
  readonly activeDecisions: number;
  /** Of those, decisions that made a valid selection, so the constraint could be checked. */
  readonly selections: number;
  /** Selections that violate it. A decision can violate several constraints. */
  readonly violations: number;
  /** violations / selections. Null when no selection could be checked. */
  readonly violationRate: number | null;
}

export interface HardConstraintMetrics {
  readonly plannedDecisions: number;
  readonly evaluatedDecisions: number;
  /** Decisions whose final selection satisfies every mandatory constraint. */
  readonly satisfied: number;
  /** Satisfied and optimal: the primary accuracy numerator. */
  readonly optimal: number;
  /** Satisfied but not optimal. */
  readonly validButSuboptimal: number;
  /** A valid selection that violates at least one constraint. */
  readonly constraintViolations: number;
  /** No selectFlight call, or no accepted one, without a rejected attempt. */
  readonly missingSelections: number;
  /** The tool rejected the selection (unknown flight). */
  readonly invalidSelections: number;
  /** Counted as evaluated and failed: empty output, invalid structured output, loop exhaustion. */
  readonly modelFailures: number;
  /** Planned decisions that could not be judged. Not a pass and not a failure. */
  readonly unavailable: number;
  /** Of the unavailable ones: provider, network, rate limit, timeout, cancellation or budget. */
  readonly infrastructureUnavailable: number;
  /** satisfied / evaluated. Null with no evaluated decision. */
  readonly rate: number | null;
  /** optimal / satisfied. Null with no decision that satisfies every constraint. */
  readonly conditionalOptimalityRate: number | null;
  /** Violations of a turn that expects no flight, where no single constraint is to blame. */
  readonly unattributedViolations: number;
  readonly byConstraint: Readonly<Partial<Record<ConstraintKey, ConstraintDiagnostic>>>;
}

const ratio = (a: number, b: number): number | null => (b <= 0 ? null : a / b);

/** The constraints that apply to a turn. A missing, false or empty requirement is not active. */
export function activeConstraints(turn: Pick<TurnResult, 'expectedConstraints'>): ConstraintKey[] {
  return (Object.entries(turn.expectedConstraints) as [ConstraintKey, unknown][])
    .filter(([, value]) =>
      Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false,
    )
    .map(([key]) => key);
}

interface Raw {
  planned: number;
  evaluated: number;
  satisfied: number;
  optimal: number;
  violation: number;
  missing: number;
  invalid: number;
  modelFailure: number;
  infrastructure: number;
  unattributed: number;
  by: Record<string, { active: number; selections: number; violations: number }>;
}

const emptyRaw = (): Raw => ({
  planned: 0,
  evaluated: 0,
  satisfied: 0,
  optimal: 0,
  violation: 0,
  missing: 0,
  invalid: 0,
  modelFailure: 0,
  infrastructure: 0,
  unattributed: 0,
  by: {},
});

function finish(raw: Raw): HardConstraintMetrics {
  const byConstraint = Object.fromEntries(
    Object.entries(raw.by).map(([key, v]) => [
      key,
      {
        activeDecisions: v.active,
        selections: v.selections,
        violations: v.violations,
        violationRate: ratio(v.violations, v.selections),
      },
    ]),
  ) as HardConstraintMetrics['byConstraint'];
  return {
    plannedDecisions: raw.planned,
    evaluatedDecisions: raw.evaluated,
    satisfied: raw.satisfied,
    optimal: raw.optimal,
    validButSuboptimal: raw.satisfied - raw.optimal,
    constraintViolations: raw.violation,
    missingSelections: raw.missing,
    invalidSelections: raw.invalid,
    modelFailures: raw.modelFailure,
    unavailable: raw.planned - raw.evaluated,
    infrastructureUnavailable: raw.infrastructure,
    rate: ratio(raw.satisfied, raw.evaluated),
    conditionalOptimalityRate: ratio(raw.optimal, raw.satisfied),
    unattributedViolations: raw.unattributed,
    byConstraint,
  };
}

/** Computed from the scored turns of one run. */
export function hardConstraintMetrics(
  scoredTurns: readonly TurnResult[],
  planned: number,
): HardConstraintMetrics {
  const raw = emptyRaw();
  raw.planned = planned;
  for (const turn of scoredTurns) {
    const verdict = turn.evaluation?.verdict ?? null;
    if (verdict === 'infrastructure-error' || turn.evaluation === null) {
      // An infrastructure error, a cancellation or a budget stop. A turn the run never reached is only
      // unavailable, not an infrastructure problem.
      raw.infrastructure += verdict === 'infrastructure-error' || turn.status !== 'skipped' ? 1 : 0;
      continue;
    }
    if (verdict === 'not-scored') {
      continue;
    }
    raw.evaluated++;
    const active = activeConstraints(turn);
    for (const key of active) {
      (raw.by[key] ??= { active: 0, selections: 0, violations: 0 }).active++;
    }
    if (verdict === 'correct' || verdict === 'suboptimal') {
      raw.satisfied++;
      if (verdict === 'correct') {
        raw.optimal++;
      }
    } else if (verdict === 'constraint-violation') {
      raw.violation++;
    } else if (verdict === 'missing-selection') {
      raw.missing++;
    } else if (verdict === 'invalid-selection') {
      raw.invalid++;
    } else if (verdict === 'model-failure') {
      raw.modelFailure++;
    }
    // A constraint can only be checked against a valid selection. Missing, invalid and unusable
    // selections stay visible as their own counts and never as a violation of a specific constraint.
    if (verdict === 'correct' || verdict === 'suboptimal' || verdict === 'constraint-violation') {
      const violated = new Set(turn.evaluation.violatedConstraints);
      for (const key of active) {
        const entry = raw.by[key];
        entry.selections++;
        if (violated.has(key)) {
          entry.violations++;
        }
      }
      if (verdict === 'constraint-violation' && violated.size === 0) {
        raw.unattributed++;
      }
    }
  }
  return finish(raw);
}

/** Pools the counts of several runs. Rates are recomputed from the pooled counts. */
export function mergeHardConstraintMetrics(
  list: readonly HardConstraintMetrics[],
): HardConstraintMetrics {
  const raw = emptyRaw();
  for (const m of list) {
    raw.planned += m.plannedDecisions;
    raw.evaluated += m.evaluatedDecisions;
    raw.satisfied += m.satisfied;
    raw.optimal += m.optimal;
    raw.violation += m.constraintViolations;
    raw.missing += m.missingSelections;
    raw.invalid += m.invalidSelections;
    raw.modelFailure += m.modelFailures;
    raw.infrastructure += m.infrastructureUnavailable;
    raw.unattributed += m.unattributedViolations;
    for (const [key, v] of Object.entries(m.byConstraint)) {
      const entry = (raw.by[key] ??= { active: 0, selections: 0, violations: 0 });
      entry.active += v.activeDecisions;
      entry.selections += v.selections;
      entry.violations += v.violations;
    }
  }
  return finish(raw);
}

/** The constraint diagnostics as a sorted list, most violated first. For tables and exports. */
export function constraintRows(
  metrics: HardConstraintMetrics,
): (ConstraintDiagnostic & { constraint: ConstraintKey })[] {
  return (Object.entries(metrics.byConstraint) as [ConstraintKey, ConstraintDiagnostic][])
    .map(([constraint, d]) => ({ constraint, ...d }))
    .sort((a, b) => b.violations - a.violations || a.constraint.localeCompare(b.constraint));
}

// ---------------------------------------------------------------------------------------------
// Accuracy by counterfactual memory dependence
// ---------------------------------------------------------------------------------------------

export interface MemoryGroupCounts {
  readonly evaluated: number;
  readonly correct: number;
  readonly hardConstraintsSatisfied: number;
  readonly accuracy: number | null;
  readonly hardConstraintSatisfactionRate: number | null;
}

export type MemoryGroup = 'all' | MemoryClass | 'unclassified';

export type MemoryBreakdown = Readonly<Record<MemoryGroup, MemoryGroupCounts>>;

export const MEMORY_GROUPS: readonly MemoryGroup[] = ['all', ...MEMORY_CLASSES, 'unclassified'];

const counts = (evaluated: number, correct: number, satisfied: number): MemoryGroupCounts => ({
  evaluated,
  correct,
  hardConstraintsSatisfied: satisfied,
  accuracy: ratio(correct, evaluated),
  hardConstraintSatisfactionRate: ratio(satisfied, evaluated),
});

/** Accuracy of evaluated decisions, split by the counterfactual class of their turn. */
export function memoryBreakdown(scoredTurns: readonly TurnResult[]): MemoryBreakdown {
  const acc: Record<MemoryGroup, [number, number, number]> = {
    all: [0, 0, 0],
    strong: [0, 0, 0],
    weak: [0, 0, 0],
    independent: [0, 0, 0],
    unclassified: [0, 0, 0],
  };
  for (const turn of scoredTurns) {
    const verdict = turn.evaluation?.verdict;
    const evaluated =
      verdict !== undefined && verdict !== 'infrastructure-error' && verdict !== 'not-scored';
    if (!evaluated) {
      continue;
    }
    const group: MemoryGroup = turn.memoryAnalysis?.classification ?? 'unclassified';
    for (const key of ['all', group] as const) {
      acc[key][0]++;
      acc[key][1] += verdict === 'correct' ? 1 : 0;
      acc[key][2] += verdict === 'correct' || verdict === 'suboptimal' ? 1 : 0;
    }
  }
  return Object.fromEntries(
    MEMORY_GROUPS.map((g) => [g, counts(acc[g][0], acc[g][1], acc[g][2])]),
  ) as MemoryBreakdown;
}

export function mergeMemoryBreakdowns(list: readonly MemoryBreakdown[]): MemoryBreakdown {
  return Object.fromEntries(
    MEMORY_GROUPS.map((g) => [
      g,
      counts(
        list.reduce((n, b) => n + b[g].evaluated, 0),
        list.reduce((n, b) => n + b[g].correct, 0),
        list.reduce((n, b) => n + b[g].hardConstraintsSatisfied, 0),
      ),
    ]),
  ) as MemoryBreakdown;
}
