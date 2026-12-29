import { aggregateMetrics } from './metrics';
import type { RequestRecord } from './types';
import { normalizeUsage } from './usage';

function record(
  overrides: Partial<RequestRecord> & { usageMetadata?: unknown } = {},
): RequestRecord {
  const { usageMetadata, ...rest } = overrides;
  return {
    sessionId: 'ses_test',
    turnId: 'turn-1',
    turnIndex: 1,
    requestId: 'turn-1-req-1',
    requestIndex: 1,
    purpose: 'main',
    strategyId: 'full-history',
    contextReport: null,
    timestamp: '2025-01-01T00:00:00.000Z',
    model: 'test-model',
    latencyMs: 100,
    status: 'ok',
    error: null,
    finishReason: 'STOP',
    usage: normalizeUsage(usageMetadata ?? null),
    rawUsageMetadata: usageMetadata ?? null,
    requestSnapshot: {
      model: 'test-model',
      config: { systemInstruction: '', tools: [] },
      contents: [],
    },
    responseSnapshot: null,
    toolExecutions: [],
    ...rest,
  };
}

describe('normalizeUsage', () => {
  it('maps Gemini usageMetadata fields', () => {
    expect(
      normalizeUsage({
        promptTokenCount: 10,
        cachedContentTokenCount: 4,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 2,
        toolUsePromptTokenCount: 1,
        totalTokenCount: 18,
      }),
    ).toEqual({
      promptTokens: 10,
      cachedTokens: 4,
      candidatesTokens: 5,
      thoughtsTokens: 2,
      toolUsePromptTokens: 1,
      totalTokens: 18,
    });
  });

  it('keeps missing fields null and real zeros as 0', () => {
    const usage = normalizeUsage({ promptTokenCount: 10, thoughtsTokenCount: 0 });
    expect(usage?.thoughtsTokens).toBe(0);
    expect(usage?.cachedTokens).toBeNull();
  });

  it('returns null when there is no usageMetadata', () => {
    expect(normalizeUsage(undefined)).toBeNull();
    expect(normalizeUsage(null)).toBeNull();
  });
});

describe('aggregateMetrics', () => {
  it('reports no data before the first request', () => {
    const metrics = aggregateMetrics([]);
    expect(metrics.requests).toBe(0);
    expect(metrics.turns).toBe(0);
    expect(metrics.inputTokens).toBeNull();
    expect(metrics.averageLatencyMs).toBeNull();
    expect(metrics.latest).toBeNull();
  });

  it('sums tokens across requests and counts turns separately', () => {
    const metrics = aggregateMetrics([
      record({
        turnId: 'turn-1',
        requestId: 'turn-1-req-1',
        latencyMs: 100,
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 20,
          thoughtsTokenCount: 5,
          totalTokenCount: 125,
        },
      }),
      record({
        turnId: 'turn-2',
        requestId: 'turn-2-req-1',
        latencyMs: 300,
        usageMetadata: {
          promptTokenCount: 150,
          candidatesTokenCount: 30,
          thoughtsTokenCount: 0,
          totalTokenCount: 180,
        },
      }),
    ]);
    expect(metrics.turns).toBe(2);
    expect(metrics.requests).toBe(2);
    expect(metrics.inputTokens).toBe(250);
    expect(metrics.outputTokens).toBe(50);
    expect(metrics.thinkingTokens).toBe(5);
    expect(metrics.totalTokens).toBe(305);
    expect(metrics.averageLatencyMs).toBe(200);
  });

  it('counts several requests in one turn as one turn', () => {
    const metrics = aggregateMetrics([
      record({ requestId: 'turn-1-req-1', usageMetadata: { promptTokenCount: 1 } }),
      record({ requestId: 'turn-1-req-2', usageMetadata: { promptTokenCount: 2 } }),
    ]);
    expect(metrics.turns).toBe(1);
    expect(metrics.requests).toBe(2);
  });

  it('does not add cached tokens on top of input or total tokens', () => {
    const metrics = aggregateMetrics([
      record({
        usageMetadata: {
          promptTokenCount: 100,
          cachedContentTokenCount: 80,
          candidatesTokenCount: 10,
          totalTokenCount: 110,
        },
      }),
    ]);
    expect(metrics.inputTokens).toBe(100);
    expect(metrics.cachedTokens).toBe(80);
    expect(metrics.totalTokens).toBe(110);
  });

  it('keeps a field null when no request reported it, but 0 when reported as 0', () => {
    const none = aggregateMetrics([record({ usageMetadata: { promptTokenCount: 5 } })]);
    expect(none.cachedTokens).toBeNull();
    const zero = aggregateMetrics([
      record({ usageMetadata: { promptTokenCount: 5, cachedContentTokenCount: 0 } }),
    ]);
    expect(zero.cachedTokens).toBe(0);
  });

  it('excludes failed requests from totals and reports the latest successful request', () => {
    const metrics = aggregateMetrics([
      record({ requestId: 'a', usageMetadata: { promptTokenCount: 10 } }),
      record({
        requestId: 'b',
        turnId: 'turn-2',
        status: 'error',
        error: 'boom',
        usage: null,
        latencyMs: 5000,
      }),
    ]);
    expect(metrics.requests).toBe(1);
    expect(metrics.failedRequests).toBe(1);
    expect(metrics.inputTokens).toBe(10);
    expect(metrics.averageLatencyMs).toBe(100);
    expect(metrics.latest?.requestId).toBe('a');
  });
});
