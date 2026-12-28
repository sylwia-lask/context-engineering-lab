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
