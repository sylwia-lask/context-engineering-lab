import { accountTurns, combineAccounting, countTurns, efficiencyOf } from './accounting';
import { fakeTurn, PRICES, record, usageRecord } from './testing/fixtures';
import { runMetrics } from './runner';

describe('scored and unscored resource accounting', () => {
  // A strategy that processes the whole conversation: one chat turn and two decisions, with
  // overhead requests that belong to the turn that triggered them.
  const chat = fakeTurn({
    scored: false,
    records: [
      usageRecord(1000, 50, { purpose: 'main' }),
      usageRecord(400, 100, { purpose: 'state-extraction' }),
    ],
  });
  const decisionA = fakeTurn({
    scored: true,
    records: [
      usageRecord(2000, 80, { purpose: 'state-extraction' }),
      usageRecord(3000, 20, {
        purpose: 'main',
        toolExecutions: [{ name: 'searchFlights', args: {}, result: { count: 3 } }],
      }),
      usageRecord(3500, 30, {
        purpose: 'main',
        toolExecutions: [{ name: 'selectFlight', args: {}, result: { selected: true } }],
      }),
    ],
  });
  const decisionB = fakeTurn({
    scored: true,
    verdict: 'suboptimal',
    records: [usageRecord(4000, 40, { purpose: 'main' })],
  });
  const turns = [chat, decisionA, decisionB];

  it('counts planned, executed, scored, unscored and skipped turns', () => {
    expect(countTurns(turns, false)).toEqual({
      planned: 3,
      plannedScored: 2,
      plannedUnscored: 1,
      executed: 3,
      executedScored: 2,
      executedUnscored: 1,
      skipped: 0,
      skippedByDesign: 0,
      notReached: 0,
    });
  });

  it('splits every measure so that scored + unscored = the whole conversation', () => {
    const a = accountTurns(turns, false, PRICES);
    for (const key of [
      'requests',
      'toolCalls',
      'searchFlightsCalls',
      'inputTokens',
      'outputTokens',
      'totalTokens',
      'cumulativeLatencyMs',
    ] as const) {
      expect((a.scored[key] as number) + (a.unscored[key] as number), key).toBe(
        a.all[key] as number,
      );
    }
    expect(a.all.inputTokens).toBe(1000 + 400 + 2000 + 3000 + 3500 + 4000);
    expect(a.scored.inputTokens).toBe(2000 + 3000 + 3500 + 4000);
    expect(a.unscored.inputTokens).toBe(1400);
    expect(a.scored.toolCalls).toBe(2);
    expect(a.scored.searchFlightsCalls).toBe(1);
    expect(a.all.cumulativeLatencyMs).toBe(600);
    const cost = (usd: number | null) => usd as number;
    expect(cost(a.scored.cost.usd) + cost(a.unscored.cost.usd)).toBeCloseTo(
      cost(a.all.cost.usd),
      10,
    );
  });

  it('attributes overhead requests to the turn that triggered them', () => {
    const a = accountTurns(turns, false, PRICES);
    // The state extraction before the chat turn is unscored overhead. The one before decision A is scored.
    expect(a.unscored.requestsByPurpose['state-extraction']).toBe(1);
    expect(a.scored.requestsByPurpose['state-extraction']).toBe(1);
    expect(a.unscored.requestsByPurpose.main).toBe(1);
    expect(a.scored.requestsByPurpose.main).toBe(3);
    expect(a.scored.inputTokens).toBeGreaterThan(a.unscored.inputTokens as number);
  });

  describe('control conditions', () => {
    // Controls skip the unscored turn on purpose: no attempt, status "skipped".
    const skipped = fakeTurn({ scored: false, attempts: 0, status: 'skipped' });
    const control = [skipped, decisionA, decisionB];

    it('do not count a skipped turn as an executed turn with zero cost', () => {
      const a = accountTurns(control, true, PRICES);
      expect(a.turns).toMatchObject({
        planned: 3,
        executed: 2,
        executedScored: 2,
        executedUnscored: 0,
        skipped: 1,
        skippedByDesign: 1,
        notReached: 0,
      });
      // No unscored work was done. Its totals are unknown, not zero.
      expect(a.unscored.requests).toBe(0);
      expect(a.unscored.totalTokens).toBeNull();
      expect(a.unscored.inputTokens).toBeNull();
      expect(a.unscored.cost.usd).toBeNull();
      expect(a.all.totalTokens).toBe(a.scored.totalTokens);
    });

    it('separates a turn skipped on purpose from a turn the run never reached', () => {
      const notReached = fakeTurn({ scored: true, attempts: 0, status: 'skipped', verdict: null });
      const a = accountTurns([skipped, decisionA, notReached], true, PRICES);
      expect(a.turns.skipped).toBe(2);
      expect(a.turns.skippedByDesign).toBe(1);
      expect(a.turns.notReached).toBe(1);
      expect(a.turns.executedScored).toBe(1);
    });

    it('a strategy that stops early is not credited with the turns it never ran', () => {
      const a = accountTurns(
        [chat, decisionA, fakeTurn({ scored: true, attempts: 0 })],
        false,
        PRICES,
      );
      expect(a.turns.skippedByDesign).toBe(0);
      expect(a.turns.notReached).toBe(1);
    });
  });

  describe('missing usage metadata and incomplete costs', () => {
    const noUsage = fakeTurn({ scored: true, records: [record({ usageMetadata: undefined })] });
    const known = fakeTurn({ scored: true, records: [usageRecord(1000, 10)] });

    it('keeps unknown figures null and never turns them into zero', () => {
      const a = accountTurns([noUsage], false, PRICES);
      expect(a.scored.requests).toBe(1);
      expect(a.scored.totalTokens).toBeNull();
      expect(a.scored.inputTokens).toBeNull();
      expect(a.scored.usageIncomplete).toBe(true);
      expect(a.scored.cost.usd).toBeNull();
      expect(a.scored.cost.complete).toBe(false);
    });

    it('a known turn next to an unknown one gives a lower bound that is marked incomplete', () => {
      const a = accountTurns([noUsage, known], false, PRICES);
      expect(a.scored.totalTokens).toBe(1010);
      expect(a.scored.cost.usd).toBeGreaterThan(0);
      expect(a.scored.cost.complete).toBe(false);
      expect(a.scored.incompleteUsageRequests).toBe(1);
      const e = efficiencyOf(a, 1);
      expect(e.scoredCostPerCorrectDecisionUsd).toBeCloseTo(a.scored.cost.usd as number, 12);
      expect(e.scoredTurnCostComplete).toBe(false);
    });

    it('without pricing the cost is unavailable in every scope', () => {
      const a = accountTurns([known, chat], false, null);
      expect(a.all.cost.usd).toBeNull();
      expect(efficiencyOf(a, 2).totalCostPerCorrectDecisionUsd).toBeNull();
      expect(efficiencyOf(a, 2).totalTokensPerCorrectDecision).toBeGreaterThan(0);
    });
  });

  describe('efficiency', () => {
    it('divides by correct decisions and returns null for a zero denominator', () => {
      const a = accountTurns(turns, false, PRICES);
      const e = efficiencyOf(a, 2);
      expect(e.totalConversationTokens).toBe(a.all.totalTokens);
      expect(e.scoredTurnTokens).toBe(a.scored.totalTokens);
      expect(e.unscoredTurnTokens).toBe(a.unscored.totalTokens);
      expect(e.totalTokensPerCorrectDecision).toBe((a.all.totalTokens as number) / 2);
      expect(e.scoredTokensPerCorrectDecision).toBe((a.scored.totalTokens as number) / 2);
      expect(e.scoredTokensPerCorrectDecision).toBeLessThan(
        e.totalTokensPerCorrectDecision as number,
      );
      const none = efficiencyOf(a, 0);
      expect(none.totalTokensPerCorrectDecision).toBeNull();
      expect(none.scoredTokensPerCorrectDecision).toBeNull();
      expect(none.totalCostPerCorrectDecisionUsd).toBeNull();
      expect(none.scoredCostPerCorrectDecisionUsd).toBeNull();
      // The totals themselves stay available.
      expect(none.totalConversationTokens).not.toBeNull();
    });

    it('pools several runs from sums and keeps the turn counts', () => {
      const one = accountTurns(turns, false, PRICES);
      const two = accountTurns([decisionA], false, PRICES);
      const pooled = combineAccounting([one, two], PRICES);
      expect(pooled.turns.planned).toBe(4);
      expect(pooled.turns.executedScored).toBe(3);
      expect(pooled.all.totalTokens).toBe(
        (one.all.totalTokens as number) + (two.all.totalTokens as number),
      );
    });
  });

  it('the full-conversation totals of a run equal the sum over its turns (run metrics)', () => {
    const all = [
      ...[usageRecord(1000, 50), usageRecord(400, 100, { purpose: 'state-extraction' })],
      ...[usageRecord(2000, 80), usageRecord(3000, 20), usageRecord(3500, 30)],
      ...[usageRecord(4000, 40)],
    ];
    const metrics = runMetrics(turns, all, { pricing: PRICES }, 2, 10, 'completed');
    expect(metrics.accounting.all.totalTokens).toBe(metrics.totalTokens);
    expect(metrics.accounting.all.requests).toBe(metrics.requests);
    expect(metrics.accounting.all.inputTokens).toBe(metrics.inputTokens);
    expect(metrics.efficiency.totalTokensPerCorrectDecision).toBe(
      (metrics.totalTokens as number) / metrics.correctDecisions,
    );
    expect(metrics.efficiency.correctDecisions).toBe(1); // decision B is only suboptimal
  });
});
