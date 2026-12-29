import type { RequestRecord, RequestUsage } from './types';

export interface LatestRequestMetrics {
  readonly requestId: string;
  readonly usage: RequestUsage | null;
  readonly latencyMs: number;
}

/**
 * Cumulative numbers across all requests. Token fields are null when no
 * request reported that field.
 */
export interface MetricsSummary {
  /** Turns that produced at least one successful request. */
  readonly turns: number;
  /** Successful requests. */
  readonly requests: number;
  readonly failedRequests: number;
  /** Sum of promptTokenCount. This already includes cached tokens. */
  readonly inputTokens: number | null;
  /** Sum of cachedContentTokenCount. A subset of inputTokens, never added to it. */
  readonly cachedTokens: number | null;
  /** Input tokens of requests that carried a cachedContentTokenCount. */
  readonly inputTokensWithCacheMetadata: number;
  /** Share of input tokens in requests that carried the cached field. Null without input. */
  readonly cacheMetadataCoverage: number | null;
  /** Reported cached tokens / ALL input tokens. Null when no request reported a cached count. */
  readonly reportedCachedRatio: number | null;
  readonly outputTokens: number | null;
  readonly thinkingTokens: number | null;
  readonly toolUseTokens: number | null;
  /** Sum of the totalTokenCount values reported by the API. */
  readonly totalTokens: number | null;
  readonly averageLatencyMs: number | null;
  /** The most recent successful request. Its prompt size is the current context size. */
  readonly latest: LatestRequestMetrics | null;
}

function sum(values: readonly (number | null)[]): number | null {
  const reported = values.filter((value): value is number => value !== null);
  return reported.length === 0 ? null : reported.reduce((a, b) => a + b, 0);
}

function cacheFigures(
  usages: readonly (RequestUsage | null)[],
  input: number | null,
  cached: number | null,
) {
  const withMeta = usages.reduce(
    (n, u) => n + (u && u.promptTokens !== null && u.cachedTokens !== null ? u.promptTokens : 0),
    0,
  );
  return {
    inputTokensWithCacheMetadata: withMeta,
    cacheMetadataCoverage: input !== null && input > 0 ? withMeta / input : null,
    reportedCachedRatio: input !== null && input > 0 && cached !== null ? cached / input : null,
  };
}

export function aggregateMetrics(records: readonly RequestRecord[]): MetricsSummary {
  const ok = records.filter((record) => record.status === 'ok');
  const usages = ok.map((record) => record.usage);
  const field = (pick: (usage: RequestUsage) => number | null) =>
    sum(usages.map((usage) => (usage ? pick(usage) : null)));
  const last = ok.at(-1);

  return {
    turns: new Set(ok.map((record) => record.turnId)).size,
    requests: ok.length,
    failedRequests: records.length - ok.length,
    inputTokens: field((u) => u.promptTokens),
    cachedTokens: field((u) => u.cachedTokens),
    ...cacheFigures(
      usages,
      field((u) => u.promptTokens),
      field((u) => u.cachedTokens),
    ),
    outputTokens: field((u) => u.candidatesTokens),
    thinkingTokens: field((u) => u.thoughtsTokens),
    toolUseTokens: field((u) => u.toolUsePromptTokens),
    totalTokens: field((u) => u.totalTokens),
    averageLatencyMs:
      ok.length === 0
        ? null
        : ok.reduce((total, record) => total + record.latencyMs, 0) / ok.length,
    latest: last
      ? { requestId: last.requestId, usage: last.usage, latencyMs: last.latencyMs }
      : null,
  };
}
