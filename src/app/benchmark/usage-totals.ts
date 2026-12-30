import { isHybridId } from '../agent/hybrid/ids';
import type { RequestPurpose, RequestRecord, RequestUsage } from '../agent/types';
import { combineCosts, estimateCost, type CostEstimate, type PricingConfig } from './pricing';

/**
 * Everything measured about a set of model requests: one turn, one run, or a whole strategy.
 * A token field is null when no request reported it. null is never the same as 0.
 * Failed and rolled-back attempts count, because their tokens were still used.
 *
 * Cache conventions (see docs/METHODOLOGY.md, "Token accounting"):
 *  - `cachedTokens` is what the API explicitly reported. Requests that omit the field contribute
 *    nothing to it, and the field is null when no request reported it.
 *  - `reportedCachedRatio` = reported cached tokens / ALL known input tokens. This is the headline
 *    figure. It is a lower bound of the real cached share if omitted fields hide cached tokens,
 *    and it is exact if an omitted field means zero.
 *  - `cacheMetadataCoverage` says how much of the input volume came from requests that carried the
 *    field, so that readers can judge the headline figure.
 *  - `conditionalCachedRatio` is only a diagnostic: it conditions on the field being present.
 */
export interface UsageTotals {
  readonly requests: number;
  readonly failedRequests: number;
  readonly requestsByPurpose: Readonly<Record<RequestPurpose, number>>;
  readonly toolCalls: number;
  readonly searchFlightsCalls: number;
  /** Sum of promptTokenCount over requests that reported it. It already includes cached tokens. */
  readonly inputTokens: number | null;
  /** Sum of cachedContentTokenCount over requests that reported it. A subset of input. */
  readonly cachedTokens: number | null;
  readonly outputTokens: number | null;
  readonly thinkingTokens: number | null;
  /** Sum of toolUsePromptTokenCount. Zero for local function tools: it is used by built-in tools. */
  readonly toolUseTokens: number | null;
  /** Sum of totalTokenCount as reported by the API. */
  readonly totalTokens: number | null;
  /** Input tokens of requests that carried cachedContentTokenCount. */
  readonly inputTokensWithCacheMetadata: number;
  /** Input tokens of requests that did not carry cachedContentTokenCount. */
  readonly inputTokensWithoutCacheMetadata: number;
  readonly requestsWithCacheMetadata: number;
  readonly requestsWithoutCacheMetadata: number;
  /** inputTokensWithCacheMetadata / inputTokens, or null without input. Token-volume coverage. */
  readonly cacheMetadataCoverage: number | null;
  /** Headline: reported cached tokens / all known input tokens. Null when no request reported a cached count. */
  readonly reportedCachedRatio: number | null;
  /** Diagnostic: reported cached / input of the requests that reported it. */
  readonly conditionalCachedRatio: number | null;
  /** Input minus cached, over requests that reported a cached count. Exact. */
  readonly confirmedUncachedInputTokens: number | null;
  /** Input minus reported cached over ALL input. Assumes an omitted cached field means zero. */
  readonly estimatedUncachedInputTokens: number | null;
  /** Sum of request latencies. Intentional benchmark delays are never included. */
  readonly cumulativeLatencyMs: number;
  /** Prompt size of the last successful main request, and the largest of any request. */
  readonly latestPromptTokens: number | null;
  readonly maxPromptTokens: number | null;
  /** Successful requests whose usage metadata was missing or lacked prompt or total counts. */
  readonly incompleteUsageRequests: number;
  readonly usageIncomplete: boolean;
  readonly cost: CostEstimate;
}

function sum(values: readonly (number | null)[]): number | null {
  const reported = values.filter((v): v is number => v !== null);
  return reported.length === 0 ? null : reported.reduce((a, b) => a + b, 0);
}

const ratio = (a: number | null, b: number | null): number | null =>
  a === null || b === null || b <= 0 ? null : a / b;

/** The derived cache figures, shared by `summarizeRequests` and `combineTotals`. */
function cacheFigures(
  inputTokens: number | null,
  cachedTokens: number | null,
  withMeta: number,
): Pick<
  UsageTotals,
  | 'cacheMetadataCoverage'
  | 'reportedCachedRatio'
  | 'conditionalCachedRatio'
  | 'confirmedUncachedInputTokens'
  | 'estimatedUncachedInputTokens'
> {
  return {
    cacheMetadataCoverage: ratio(inputTokens === null ? null : withMeta, inputTokens),
    reportedCachedRatio: ratio(cachedTokens, inputTokens),
    conditionalCachedRatio: ratio(cachedTokens, withMeta > 0 ? withMeta : null),
    confirmedUncachedInputTokens: cachedTokens === null ? null : withMeta - cachedTokens,
    estimatedUncachedInputTokens:
      inputTokens === null || cachedTokens === null ? null : inputTokens - cachedTokens,
  };
}

export function summarizeRequests(
  records: readonly RequestRecord[],
  pricing: PricingConfig | null = null,
): UsageTotals {
  const usages: (RequestUsage | null)[] = records.map((r) => r.usage);
  const field = (pick: (u: RequestUsage) => number | null) =>
    sum(usages.map((u) => (u ? pick(u) : null)));

  const withPrompt = usages.flatMap((u) => (u && u.promptTokens !== null ? [u] : []));
  const withMeta = withPrompt.filter((u) => u.cachedTokens !== null);
  const inputTokensWithCacheMetadata = withMeta.reduce((n, u) => n + (u.promptTokens ?? 0), 0);
  const inputTokensWithoutCacheMetadata = withPrompt
    .filter((u) => u.cachedTokens === null)
    .reduce((n, u) => n + (u.promptTokens ?? 0), 0);
  const inputTokens = field((u) => u.promptTokens);
  const cachedTokens = field((u) => u.cachedTokens);

  const executions = records.flatMap((r) => (r.status === 'ok' ? r.toolExecutions : []));
  const incompleteOk = records.filter(
    (r) =>
      r.status === 'ok' &&
      (!r.usage || r.usage.promptTokens === null || r.usage.totalTokens === null),
  ).length;
  const prompts = withPrompt.map((u) => u.promptTokens as number);
  const latestMain = [...records]
    .reverse()
    .find(
      (r) =>
        r.status === 'ok' &&
        (r.purpose === 'main' || isHybridId(r.strategyId)) &&
        r.usage?.promptTokens != null,
    );

  return {
    requests: records.length,
    failedRequests: records.filter((r) => r.status === 'error').length,
    requestsByPurpose: {
      main: records.filter((r) => r.purpose === 'main').length,
      summarization: records.filter((r) => r.purpose === 'summarization').length,
      'state-extraction': records.filter((r) => r.purpose === 'state-extraction').length,
    },
    toolCalls: executions.length,
    searchFlightsCalls: executions.filter((e) => e.name === 'searchFlights').length,
    inputTokens,
    cachedTokens,
    outputTokens: field((u) => u.candidatesTokens),
    thinkingTokens: field((u) => u.thoughtsTokens),
    toolUseTokens: field((u) => u.toolUsePromptTokens),
    totalTokens: field((u) => u.totalTokens),
    inputTokensWithCacheMetadata,
    inputTokensWithoutCacheMetadata,
    requestsWithCacheMetadata: withMeta.length,
    requestsWithoutCacheMetadata: withPrompt.length - withMeta.length,
    ...cacheFigures(inputTokens, cachedTokens, inputTokensWithCacheMetadata),
    cumulativeLatencyMs: records.reduce((n, r) => n + r.latencyMs, 0),
    latestPromptTokens: latestMain?.usage?.promptTokens ?? null,
    maxPromptTokens: prompts.length === 0 ? null : Math.max(...prompts),
    incompleteUsageRequests: incompleteOk,
    usageIncomplete: incompleteOk > 0,
    cost: estimateCost(records, pricing),
  };
}

/** Adds up totals from several runs. Ratios are pooled from sums, never averaged. */
export function combineTotals(
  list: readonly UsageTotals[],
  pricing: PricingConfig | null = null,
): UsageTotals {
  const add = (pick: (t: UsageTotals) => number | null) => sum(list.map(pick));
  const total = (pick: (t: UsageTotals) => number) => list.reduce((n, t) => n + pick(t), 0);
  const inputTokens = add((t) => t.inputTokens);
  const cachedTokens = add((t) => t.cachedTokens);
  const withMeta = total((t) => t.inputTokensWithCacheMetadata);
  return {
    requests: total((t) => t.requests),
    failedRequests: total((t) => t.failedRequests),
    requestsByPurpose: {
      main: total((t) => t.requestsByPurpose.main),
      summarization: total((t) => t.requestsByPurpose.summarization),
      'state-extraction': total((t) => t.requestsByPurpose['state-extraction']),
    },
    toolCalls: total((t) => t.toolCalls),
    searchFlightsCalls: total((t) => t.searchFlightsCalls),
    inputTokens,
    cachedTokens,
    outputTokens: add((t) => t.outputTokens),
    thinkingTokens: add((t) => t.thinkingTokens),
    toolUseTokens: add((t) => t.toolUseTokens),
    totalTokens: add((t) => t.totalTokens),
    inputTokensWithCacheMetadata: withMeta,
    inputTokensWithoutCacheMetadata: total((t) => t.inputTokensWithoutCacheMetadata),
    requestsWithCacheMetadata: total((t) => t.requestsWithCacheMetadata),
    requestsWithoutCacheMetadata: total((t) => t.requestsWithoutCacheMetadata),
    ...cacheFigures(inputTokens, cachedTokens, withMeta),
    cumulativeLatencyMs: total((t) => t.cumulativeLatencyMs),
    // The last run that has one. A run without any prompt count must not blank the figure.
    latestPromptTokens:
      list
        .map((t) => t.latestPromptTokens)
        .filter((v) => v !== null)
        .at(-1) ?? null,
    maxPromptTokens: list.every((t) => t.maxPromptTokens === null)
      ? null
      : Math.max(...list.map((t) => t.maxPromptTokens ?? 0)),
    incompleteUsageRequests: total((t) => t.incompleteUsageRequests),
    usageIncomplete: list.some((t) => t.usageIncomplete),
    cost: pricing ? combineCosts(list.map((t) => t.cost)) : estimateCost([], null),
  };
}
