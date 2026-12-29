import { combineTotals, type UsageTotals } from './usage-totals';
import type { PricingConfig } from './pricing';
import type { TurnResult } from './types';

/**
 * Resource accounting that separates scored from unscored conversation turns.
 *
 * Production strategies process every turn of a scenario. The two control conditions skip the unscored
 * (chat) turns on purpose, because they start every scored turn in a fresh session. A total over "all
 * turns" therefore compares different amounts of work. This module reports three views:
 *
 *  - all executed turns,
 *  - scored turns only,
 *  - unscored turns only.
 *
 * Rules:
 *  - A turn is EXECUTED when at least one attempt was made. A skipped turn is not an executed turn
 *    with zero cost: it is not in any total, and it is counted under `skipped`.
 *  - Everything a turn caused counts for that turn: strategy overhead requests (summarization, state
 *    extraction), retries and failed attempts. Overhead belongs to the turn that triggered it.
 *  - A figure no request reported is null, never 0. A scope with no executed turn has no totals.
 *  - Costs keep their completeness flag. An unknown cost is never replaced by 0.
 *
 * Restricting the view to scored turns does NOT isolate the cost of decision making. Unscored turns
 * still shape the context that later scored requests carry (history, summary, state), and a strategy's
 * overhead for a scored turn can depend on what happened in unscored turns before it.
 */
export type ResourceScope = 'all' | 'scored' | 'unscored';
export const RESOURCE_SCOPES: readonly ResourceScope[] = ['all', 'scored', 'unscored'];

export const SCOPE_LABELS: Record<ResourceScope, string> = {
  all: 'Full conversation',
  scored: 'Scored turns',
  unscored: 'Unscored turns',
};

export interface TurnCounts {
  /** Every turn of the scenario. */
  readonly planned: number;
  readonly plannedScored: number;
  readonly plannedUnscored: number;
  /** Turns for which at least one attempt was made. */
  readonly executed: number;
  readonly executedScored: number;
  readonly executedUnscored: number;
  /** planned - executed. */
  readonly skipped: number;
  /** Unscored turns that a control condition skips on purpose. */
  readonly skippedByDesign: number;
  /** Turns not executed because the run stopped or was cancelled before them. */
  readonly notReached: number;
}

export interface ResourceAccounting {
  readonly turns: TurnCounts;
  readonly all: UsageTotals;
  readonly scored: UsageTotals;
  readonly unscored: UsageTotals;
}

export const isExecuted = (t: TurnResult): boolean => t.attempts > 0;

export function countTurns(turns: readonly TurnResult[], control: boolean): TurnCounts {
  const scored = turns.filter((t) => t.scored);
  const unscored = turns.filter((t) => !t.scored);
  const executed = turns.filter(isExecuted);
  const skipped = turns.filter((t) => !isExecuted(t));
  const byDesign = control ? skipped.filter((t) => !t.scored && t.status === 'skipped').length : 0;
  return {
    planned: turns.length,
    plannedScored: scored.length,
    plannedUnscored: unscored.length,
    executed: executed.length,
    executedScored: scored.filter(isExecuted).length,
    executedUnscored: unscored.filter(isExecuted).length,
    skipped: skipped.length,
    skippedByDesign: byDesign,
    notReached: skipped.length - byDesign,
  };
}

export function accountTurns(
  turns: readonly TurnResult[],
  control: boolean,
  pricing: PricingConfig | null,
): ResourceAccounting {
  const totals = (pick: (t: TurnResult) => boolean) =>
    combineTotals(
      turns.filter((t) => isExecuted(t) && pick(t)).map((t) => t.metrics),
      pricing,
    );
  return {
    turns: countTurns(turns, control),
    all: totals(() => true),
    scored: totals((t) => t.scored),
    unscored: totals((t) => !t.scored),
  };
}

/** Adds up the accounting of several runs. Ratios stay pooled from sums, never averaged. */
export function combineAccounting(
  list: readonly ResourceAccounting[],
  pricing: PricingConfig | null,
): ResourceAccounting {
  const sum = (pick: (c: TurnCounts) => number) => list.reduce((n, a) => n + pick(a.turns), 0);
  return {
    turns: {
      planned: sum((c) => c.planned),
      plannedScored: sum((c) => c.plannedScored),
      plannedUnscored: sum((c) => c.plannedUnscored),
      executed: sum((c) => c.executed),
      executedScored: sum((c) => c.executedScored),
      executedUnscored: sum((c) => c.executedUnscored),
      skipped: sum((c) => c.skipped),
      skippedByDesign: sum((c) => c.skippedByDesign),
      notReached: sum((c) => c.notReached),
    },
    all: combineTotals(
      list.map((a) => a.all),
      pricing,
    ),
    scored: combineTotals(
      list.map((a) => a.scored),
      pricing,
    ),
    unscored: combineTotals(
      list.map((a) => a.unscored),
      pricing,
    ),
  };
}

/**
 * Efficiency figures. Every ratio is null when its denominator is zero or a required total is unknown.
 * "Per correct decision" divides by decisions that were exactly right (the primary accuracy metric).
 */
export interface Efficiency {
  readonly correctDecisions: number;
  readonly totalConversationTokens: number | null;
  readonly scoredTurnTokens: number | null;
  readonly unscoredTurnTokens: number | null;
  readonly totalConversationCostUsd: number | null;
  readonly scoredTurnCostUsd: number | null;
  readonly unscoredTurnCostUsd: number | null;
  /** False when the cost is only a lower bound or rests on assumptions about missing metadata. */
  readonly totalConversationCostComplete: boolean;
  readonly scoredTurnCostComplete: boolean;
  readonly unscoredTurnCostComplete: boolean;
  readonly totalTokensPerCorrectDecision: number | null;
  readonly scoredTokensPerCorrectDecision: number | null;
  readonly totalCostPerCorrectDecisionUsd: number | null;
  readonly scoredCostPerCorrectDecisionUsd: number | null;
}

const per = (value: number | null, correct: number): number | null =>
  value === null || correct <= 0 ? null : value / correct;

export function efficiencyOf(accounting: ResourceAccounting, correct: number): Efficiency {
  const { all, scored, unscored } = accounting;
  return {
    correctDecisions: correct,
    totalConversationTokens: all.totalTokens,
    scoredTurnTokens: scored.totalTokens,
    unscoredTurnTokens: unscored.totalTokens,
    totalConversationCostUsd: all.cost.usd,
    scoredTurnCostUsd: scored.cost.usd,
    unscoredTurnCostUsd: unscored.cost.usd,
    totalConversationCostComplete: all.cost.complete,
    scoredTurnCostComplete: scored.cost.complete,
    unscoredTurnCostComplete: unscored.cost.complete,
    totalTokensPerCorrectDecision: per(all.totalTokens, correct),
    scoredTokensPerCorrectDecision: per(scored.totalTokens, correct),
    totalCostPerCorrectDecisionUsd: per(all.cost.usd, correct),
    scoredCostPerCorrectDecisionUsd: per(scored.cost.usd, correct),
  };
}

export const ACCOUNTING_NOTE =
  'Scored-turn accounting does not isolate the cost of decision making: unscored turns still shape the ' +
  'context of later scored requests (history, summaries and extracted state carry them forward). ' +
  'Control conditions execute only scored turns, so their full-conversation totals are not comparable ' +
  'with the totals of strategies that process the whole conversation.';
