import type { RequestRecord } from '../agent/types';
import { normalizeUsage } from '../agent/usage';
import { PRICING_PRESETS, describeCost, estimateCost, type PricingConfig } from './pricing';
import { mean, stdev } from './stats';
import { combineTotals, summarizeRequests } from './usage-totals';

/** Builds a request record from raw usageMetadata, the way the agent does. */
function record(patch: Partial<RequestRecord> & { usageMetadata?: unknown } = {}): RequestRecord {
  const { usageMetadata, ...rest } = patch;
  return {
    sessionId: 's',
    turnId: 'turn-1',
    turnIndex: 1,
    requestId: 'turn-1-req-1',
    requestIndex: 1,
    purpose: 'main',
    strategyId: 'full-history',
    contextReport: null,
    timestamp: '2027-01-01T00:00:00Z',
    model: 'm',
    latencyMs: 100,
    status: 'ok',
    error: null,
    finishReason: 'STOP',
    usage: normalizeUsage(usageMetadata ?? null),
    rawUsageMetadata: usageMetadata ?? null,
    requestSnapshot: { model: 'm', config: { systemInstruction: '', tools: [] }, contents: [] },
    responseSnapshot: null,
    toolExecutions: [],
    ...rest,
  };
}

const withCache = (prompt: number, cached: number) =>
  record({
    usageMetadata: {
      promptTokenCount: prompt,
      cachedContentTokenCount: cached,
      candidatesTokenCount: 10,
      totalTokenCount: prompt + 10,
    },
  });
const withoutCache = (prompt: number) =>
  record({
    usageMetadata: {
      promptTokenCount: prompt,
      candidatesTokenCount: 10,
      totalTokenCount: prompt + 10,
    },
  });

describe('cache accounting: observed benchmark values', () => {
  // Real figures from one benchmark export. The requests are split arbitrarily, only the sums matter.
  const fullHistory = [
    withCache(100_000, 70_000),
    withCache(137_810, 98_119), // 237,810 input tokens with metadata, 168,119 cached
    withoutCache(8_266), // 246,076 input tokens in total
  ];
  const structuredState = [
    withCache(12_000, 7_000),
    withCache(11_163, 6_956), // 23,163 input tokens with metadata, 13,956 cached
    withoutCache(100_000),
    withoutCache(39_811), // 162,974 input tokens in total
  ];

  it('full history: the headline ratio uses ALL input tokens as the denominator', () => {
    const t = summarizeRequests(fullHistory);
    expect(t.inputTokens).toBe(246_076);
    expect(t.cachedTokens).toBe(168_119);
    expect(t.inputTokensWithCacheMetadata).toBe(237_810);
    expect(t.inputTokensWithoutCacheMetadata).toBe(8_266);
    expect(t.reportedCachedRatio).toBeCloseTo(0.683199, 6); // 168119 / 246076
    expect(t.cacheMetadataCoverage).toBeCloseTo(0.966409, 6); // 237810 / 246076
    expect(t.conditionalCachedRatio).toBeCloseTo(0.706947, 6); // 168119 / 237810, a diagnostic
    expect(t.confirmedUncachedInputTokens).toBe(69_691); // 237810 - 168119
    expect(t.estimatedUncachedInputTokens).toBe(77_957); // 246076 - 168119, missing counted as zero
  });

  it('structured state: low metadata coverage no longer inflates the ratio', () => {
    const t = summarizeRequests(structuredState);
    expect(t.inputTokens).toBe(162_974);
    expect(t.cachedTokens).toBe(13_956);
    expect(t.inputTokensWithCacheMetadata).toBe(23_163);
    expect(t.reportedCachedRatio).toBeCloseTo(0.085633, 6); // 13956 / 162974
    expect(t.cacheMetadataCoverage).toBeCloseTo(0.142127, 6);
    expect(t.conditionalCachedRatio).toBeCloseTo(0.602513, 6); // 13956 / 23163: the old, misleading figure
    expect(t.confirmedUncachedInputTokens).toBe(9_207);
    expect(t.estimatedUncachedInputTokens).toBe(149_018);
  });

  it('the old conditional ratio would have ranked the strategies the wrong way round', () => {
    const fh = summarizeRequests(fullHistory);
    const ss = summarizeRequests(structuredState);
    expect(ss.conditionalCachedRatio!).toBeLessThan(fh.conditionalCachedRatio!);
    expect(ss.reportedCachedRatio!).toBeLessThan(0.1);
    expect(fh.reportedCachedRatio! / ss.reportedCachedRatio!).toBeGreaterThan(7);
  });

  it('pooling runs keeps the same conventions', () => {
    const pooled = combineTotals([
      summarizeRequests(fullHistory),
      summarizeRequests(structuredState),
    ]);
    expect(pooled.inputTokens).toBe(246_076 + 162_974);
    expect(pooled.cachedTokens).toBe(168_119 + 13_956);
    expect(pooled.reportedCachedRatio).toBeCloseTo((168_119 + 13_956) / (246_076 + 162_974), 9);
    expect(pooled.cacheMetadataCoverage).toBeCloseTo((237_810 + 23_163) / (246_076 + 162_974), 9);
  });
});

describe('cache accounting: edge cases', () => {
  it('no cached field anywhere is "not reported", which is not zero', () => {
    const t = summarizeRequests([withoutCache(100), withoutCache(200)]);
    expect(t.inputTokens).toBe(300);
    expect(t.cachedTokens).toBeNull();
    expect(t.reportedCachedRatio).toBeNull();
    expect(t.conditionalCachedRatio).toBeNull();
    expect(t.cacheMetadataCoverage).toBe(0);
    expect(t.confirmedUncachedInputTokens).toBeNull();
    expect(t.estimatedUncachedInputTokens).toBeNull();
    expect(t.requestsWithoutCacheMetadata).toBe(2);
  });

  it('an explicit zero is a reported zero, with full coverage', () => {
    const t = summarizeRequests([withCache(100, 0), withCache(300, 0)]);
    expect(t.cachedTokens).toBe(0);
    expect(t.reportedCachedRatio).toBe(0);
    expect(t.cacheMetadataCoverage).toBe(1);
    expect(t.confirmedUncachedInputTokens).toBe(400);
  });

  it('a fully cached request has a ratio of one', () => {
    const t = summarizeRequests([withCache(500, 500)]);
    expect(t.reportedCachedRatio).toBe(1);
    expect(t.conditionalCachedRatio).toBe(1);
    expect(t.confirmedUncachedInputTokens).toBe(0);
  });

  it('mixed availability: the headline is a share of all input, the conditional ratio only a diagnostic', () => {
    const t = summarizeRequests([withCache(1000, 900), withoutCache(1000), withoutCache(1000)]);
    expect(t.reportedCachedRatio).toBeCloseTo(0.3, 12);
    expect(t.cacheMetadataCoverage).toBeCloseTo(1 / 3, 12);
    expect(t.conditionalCachedRatio).toBeCloseTo(0.9, 12);
    expect(t.confirmedUncachedInputTokens).toBe(100);
    expect(t.estimatedUncachedInputTokens).toBe(2100);
  });

  it('a request without usageMetadata is counted, flagged, and contributes no tokens', () => {
    const t = summarizeRequests([withCache(100, 10), record()]);
    expect(t.requests).toBe(2);
    expect(t.inputTokens).toBe(100);
    expect(t.incompleteUsageRequests).toBe(1);
    expect(t.usageIncomplete).toBe(true);
    expect(summarizeRequests([record()]).inputTokens).toBeNull();
    expect(summarizeRequests([]).inputTokens).toBeNull();
    expect(summarizeRequests([]).reportedCachedRatio).toBeNull();
  });

  it('a missing candidatesTokenCount stays null and never turns into zero', () => {
    const t = summarizeRequests([
      record({ usageMetadata: { promptTokenCount: 100, totalTokenCount: 100 } }),
    ]);
    expect(t.outputTokens).toBeNull();
    expect(t.inputTokens).toBe(100);
    expect(t.totalTokens).toBe(100);
  });

  it('counts tool calls only of successful requests, and thinking separately from output', () => {
    const calls = [
      { name: 'searchFlights', args: {}, result: { count: 3 } },
      { name: 'selectFlight', args: {}, result: { selected: true } },
    ];
    const t = summarizeRequests([
      record({
        toolExecutions: calls,
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 20,
          thoughtsTokenCount: 30,
          totalTokenCount: 150,
        },
      }),
      record({ status: 'error', error: 'boom', toolExecutions: calls }),
    ]);
    expect(t.toolCalls).toBe(2);
    expect(t.searchFlightsCalls).toBe(1);
    expect(t.outputTokens).toBe(20);
    expect(t.thinkingTokens).toBe(30);
    expect(t.totalTokens).toBe(150);
    expect(t.failedRequests).toBe(1);
  });

  it('a request that fails after returning usage keeps its tokens', () => {
    const t = summarizeRequests([
      withCache(100, 40),
      record({
        status: 'error',
        error: 'The model returned no content',
        usageMetadata: { promptTokenCount: 200, cachedContentTokenCount: 50, totalTokenCount: 200 },
      }),
    ]);
    expect(t.inputTokens).toBe(300);
    expect(t.cachedTokens).toBe(90);
    expect(t.failedRequests).toBe(1);
    expect(t.requestsWithCacheMetadata).toBe(2);
  });

  it('raw usageMetadata is kept exactly as returned', () => {
    const raw = { promptTokenCount: 5, cachedContentTokenCount: 0, extra: { kept: true } };
    expect(record({ usageMetadata: raw }).rawUsageMetadata).toBe(raw);
  });

  it('computes mean and sample standard deviation', () => {
    expect(mean([1, 2, 3, null])).toBe(2);
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(stdev([5])).toBeNull();
    expect(mean([])).toBeNull();
  });
});

describe('cost estimation', () => {
  const pricing: PricingConfig = {
    label: 'test',
    inputPerMillion: 1,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 4,
    thinkingPerMillion: null,
  };
  const full = {
    promptTokenCount: 1000,
    cachedContentTokenCount: 400,
    candidatesTokenCount: 100,
    thoughtsTokenCount: 50,
    totalTokenCount: 1150,
  };

  it('prices uncached input, cached input, output and thinking separately', () => {
    const cost = estimateCost([record({ usageMetadata: full })], pricing);
    expect(cost.usd).toBeCloseTo(0.00124, 10); // (600 + 40 + 400 + 200) / 1e6
    expect(cost.complete).toBe(true);
    expect(cost.assumedUsd).toBe(0);
  });

  it('uses a separate thinking price when configured, and never counts thinking twice', () => {
    const cost = estimateCost([record({ usageMetadata: full })], {
      ...pricing,
      thinkingPerMillion: 10,
    });
    expect(cost.usd).toBeCloseTo(0.00154, 10); // (600 + 40 + 400 + 500) / 1e6
  });

  it('without prices there is no cost', () => {
    expect(estimateCost([record({ usageMetadata: full })], null).usd).toBeNull();
  });

  it('a missing cached count prices the prompt as uncached and says so', () => {
    const cost = estimateCost([withoutCache(1000)], pricing);
    expect(cost.usd).toBeCloseTo(0.00104, 10); // 1000 input + 10 output * 4
    expect(cost.assumedUsd).toBeCloseTo(0.001, 10);
    expect(cost.notes.join(' ')).toContain('did not report cached tokens');
  });

  it('a missing candidates count is derived from the total when that is consistent', () => {
    const cost = estimateCost(
      [
        record({
          usageMetadata: {
            promptTokenCount: 1000,
            cachedContentTokenCount: 400,
            thoughtsTokenCount: 50,
            totalTokenCount: 1150,
          },
        }),
      ],
      pricing,
    );
    expect(cost.usd).toBeCloseTo(0.00124, 10);
    expect(cost.assumedUsd).toBeCloseTo(0.0004, 10); // the derived 100 output tokens
    expect(cost.notes.join(' ')).toContain('derived from totalTokenCount');
  });

  it('a missing candidates count that cannot be derived keeps the known input cost and is incomplete', () => {
    const cost = estimateCost(
      [record({ usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400 } })],
      pricing,
    );
    expect(cost.usd).toBeCloseTo(0.00064, 10); // 600 + 40 only
    expect(cost.complete).toBe(false);
    expect(cost.notes.join(' ')).toContain('Their output is not priced');
  });

  it('thinking tokens are derived from the remainder of the total, not invented', () => {
    const cost = estimateCost(
      [
        record({
          usageMetadata: {
            promptTokenCount: 100,
            cachedContentTokenCount: 0,
            candidatesTokenCount: 10,
            totalTokenCount: 130,
          },
        }),
      ],
      pricing,
    );
    expect(cost.usd).toBeCloseTo(0.00022, 10); // 100 + 40 + 80
    expect(cost.assumedUsd).toBeCloseTo(0.00008, 10);
    const noTotal = estimateCost(
      [record({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } })],
      pricing,
    );
    expect(noTotal.complete).toBe(false);
    expect(noTotal.notes.join(' ')).toContain('Thinking could not be verified');
  });

  it('a request without a prompt count is unpriced, but other requests still are', () => {
    const cost = estimateCost(
      [
        record({ usageMetadata: full }),
        record({ usageMetadata: { candidatesTokenCount: 5, totalTokenCount: 5 } }),
        record(),
      ],
      pricing,
    );
    expect(cost.usd).toBeCloseTo(0.00124, 10);
    expect(cost.unpricedRequests).toBe(2);
    expect(cost.complete).toBe(false);
  });

  it('prices failed attempts that returned usage', () => {
    const cost = estimateCost(
      [
        record({
          status: 'error',
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 0, totalTokenCount: 100 },
        }),
      ],
      pricing,
    );
    expect(cost.usd).toBeCloseTo(0.0001, 10);
  });

  it('never shows an incomplete figure as a plain amount', () => {
    const partial = estimateCost(
      [record({ usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400 } })],
      pricing,
    );
    expect(describeCost(partial, (n) => `$${n}`)).toMatch(/^≥ /);
    expect(describeCost(estimateCost([withoutCache(10)], pricing), (n) => `$${n}`)).toMatch(/^~/);
    expect(
      describeCost(estimateCost([record({ usageMetadata: full })], pricing), (n) => `$${n}`),
    ).toMatch(/^\$0\.00124/);
    expect(describeCost(estimateCost([], null), (n) => `$${n}`)).toBe('N/A');
  });

  it('adds costs from several runs and stays incomplete when one part is', () => {
    const a = summarizeRequests([record({ usageMetadata: full })], pricing);
    const b = summarizeRequests(
      [record({ usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 400 } })],
      pricing,
    );
    const both = combineTotals([a, b], pricing);
    expect(both.cost.usd).toBeCloseTo(0.00124 + 0.00064, 10);
    expect(both.cost.complete).toBe(false);
  });

  it('only offers presets with a source and a verification date', () => {
    for (const preset of PRICING_PRESETS) {
      expect(preset.sourceUrl).toMatch(/^https:\/\//);
      expect(preset.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(preset.config.outputPerMillion).toBeGreaterThan(preset.config.inputPerMillion);
    }
    // Official list prices for gemini-3.5-flash-lite, Standard, paid, as read on 2026-12-29.
    expect(PRICING_PRESETS[0].config).toMatchObject({
      inputPerMillion: 0.3,
      cachedInputPerMillion: 0.03,
      outputPerMillion: 2.5,
    });
  });
});
