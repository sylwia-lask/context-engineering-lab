import type { RequestRecord } from '../agent/types';

/**
 * Prices in USD per one million tokens. All values are configured by the user or taken from a preset.
 * The result is an ESTIMATE of API list prices. It is not a bill.
 */
export interface PricingConfig {
  readonly label: string;
  /** Input tokens that were not served from cache. */
  readonly inputPerMillion: number;
  /** Input tokens served from cache. */
  readonly cachedInputPerMillion: number;
  /** Output tokens. For Gemini this price also covers thinking tokens. */
  readonly outputPerMillion: number;
  /**
   * null: thinking tokens are billed at the output price (how Gemini bills them).
   * A number: thinking tokens have their own price.
   * Gemini reports thinking tokens separately from output tokens, so they are never counted twice.
   */
  readonly thinkingPerMillion: number | null;
}

export interface PricingPreset {
  readonly model: string;
  readonly config: PricingConfig;
  readonly sourceUrl: string;
  /** The date the numbers were checked against the official page. */
  readonly verifiedOn: string;
  readonly note: string;
}

const SOURCE = 'https://ai.google.dev/gemini-api/docs/pricing';

/**
 * Presets were read from the official Gemini API pricing page: Standard tier, paid, text input.
 * Prices change. Check the source before quoting a cost, and never treat free-tier use as free inference.
 * gemini-3.6-flash and gemini-3.8-flash are not listed: their listed price changes on 2027-01-01.
 * Enter their prices by hand.
 */
export const PRICING_PRESETS: readonly PricingPreset[] = [
  {
    model: 'gemini-3.5-flash-lite',
    config: {
      label: 'Gemini 3.5 Flash-Lite, Standard, paid',
      inputPerMillion: 0.3,
      cachedInputPerMillion: 0.03,
      outputPerMillion: 2.5,
      thinkingPerMillion: null,
    },
    sourceUrl: SOURCE,
    verifiedOn: '2026-12-29',
    note: 'Output price includes thinking tokens. Cache storage fees are not modelled.',
  },
  {
    model: 'gemini-3.1-flash-lite',
    config: {
      label: 'Gemini 3.1 Flash-Lite, Standard, paid',
      inputPerMillion: 0.25,
      cachedInputPerMillion: 0.025,
      outputPerMillion: 1.5,
      thinkingPerMillion: null,
    },
    sourceUrl: SOURCE,
    verifiedOn: '2026-12-29',
    note: 'Output price includes thinking tokens. Text input rate. Cache storage fees are not modelled.',
  },
];

export function presetFor(model: string): PricingPreset | undefined {
  return PRICING_PRESETS.find((p) => p.model === model);
}

export interface CostEstimate {
  /**
   * Estimated USD of everything that could be priced, or null when nothing could be priced.
   * When `complete` is false this is a lower bound, never a total.
   */
  readonly usd: number | null;
  /** The part of `usd` that rests on a documented assumption (see `notes`). Never exact. */
  readonly assumedUsd: number;
  /** False when at least one token category needed for the price was unavailable. */
  readonly complete: boolean;
  /** Requests for which no token count at all could be priced. */
  readonly unpricedRequests: number;
  /** Plain-language assumptions behind the number. */
  readonly notes: readonly string[];
}

export const NO_COST: CostEstimate = {
  usd: null,
  assumedUsd: 0,
  complete: false,
  unpricedRequests: 0,
  notes: ['No pricing configured.'],
};

/**
 * Estimates the cost of requests, including failed attempts that reported usage.
 *
 * Every request is priced from the categories that are known. A missing category never discards
 * the categories that are known:
 *  - no prompt count: nothing of this request can be priced (counted in `unpricedRequests`);
 *  - no cached count: the whole prompt is priced as uncached. This is an assumption, so that
 *    request's input cost is also reported in `assumedUsd`;
 *  - no candidates count: derived from totalTokenCount when it is reported, else not priced;
 *  - no thinking count: derived from totalTokenCount when it leaves a remainder, else not invented.
 * Thinking tokens are reported apart from candidates, so they are never counted twice.
 */
export function estimateCost(
  records: readonly RequestRecord[],
  pricing: PricingConfig | null | undefined,
): CostEstimate {
  if (!pricing) {
    return NO_COST;
  }
  const thinkingPrice = pricing.thinkingPerMillion ?? pricing.outputPerMillion;
  let usd = 0;
  let assumedUsd = 0;
  let priced = 0;
  let unpriced = 0;
  let assumedNoCache = 0;
  let derived = 0;
  let unknownOutput = 0;
  let unverifiedThinking = 0;
  let toolUse = 0;
  for (const record of records) {
    const u = record.usage;
    if (!u || u.promptTokens === null) {
      if (u || record.status === 'ok') {
        unpriced++;
      }
      continue;
    }
    const toolUseTokens = u.toolUsePromptTokens ?? 0;
    if (toolUseTokens > 0) {
      toolUse++;
    }
    const cached = Math.min(u.cachedTokens ?? 0, u.promptTokens);
    const inputCost =
      ((u.promptTokens - cached) * pricing.inputPerMillion +
        cached * pricing.cachedInputPerMillion) /
      1_000_000;
    if (u.cachedTokens === null) {
      assumedNoCache++;
      assumedUsd += inputCost;
    }

    let candidates = u.candidatesTokens;
    let thoughts = u.thoughtsTokens;
    const remainder =
      u.totalTokens === null
        ? null
        : u.totalTokens - u.promptTokens - toolUseTokens - (candidates ?? 0) - (thoughts ?? 0);
    if (candidates === null) {
      if (remainder !== null && remainder >= 0 && thoughts !== null) {
        candidates = remainder;
        derived++;
      } else if (remainder !== null && remainder === 0) {
        candidates = 0;
        derived++;
      }
    } else if (thoughts === null && remainder !== null && remainder > 0) {
      thoughts = remainder;
      derived++;
    }
    let outputCost = 0;
    let derivedCost = 0;
    if (candidates === null) {
      unknownOutput++;
    } else {
      const c = (candidates * pricing.outputPerMillion) / 1_000_000;
      outputCost += c;
      if (u.candidatesTokens === null) {
        derivedCost += c;
      }
    }
    if (thoughts !== null) {
      const c = (thoughts * thinkingPrice) / 1_000_000;
      outputCost += c;
      if (u.thoughtsTokens === null) {
        derivedCost += c;
      }
    } else if (u.totalTokens === null) {
      unverifiedThinking++;
    }
    usd += inputCost + outputCost;
    assumedUsd += derivedCost;
    priced++;
  }
  const notes = [`List-price estimate using "${pricing.label}". It is not a bill.`];
  if (assumedNoCache > 0) {
    notes.push(
      `${assumedNoCache} request(s) did not report cached tokens. Their prompts are priced as uncached. This is an assumption, so the figure is an upper bound for that part.`,
    );
  }
  if (derived > 0) {
    notes.push(
      `${derived} request(s) had a candidates or thinking count derived from totalTokenCount.`,
    );
  }
  if (unknownOutput > 0) {
    notes.push(`${unknownOutput} request(s) reported no output count. Their output is not priced.`);
  }
  if (unverifiedThinking > 0) {
    notes.push(
      `${unverifiedThinking} request(s) reported neither thinking nor total tokens. Thinking could not be verified and is not priced.`,
    );
  }
  if (toolUse > 0) {
    notes.push(`${toolUse} request(s) reported tool-use prompt tokens, which are not priced.`);
  }
  if (unpriced > 0) {
    notes.push(`${unpriced} request(s) reported no prompt count and are not priced.`);
  }
  const complete =
    priced > 0 &&
    unpriced === 0 &&
    unknownOutput === 0 &&
    unverifiedThinking === 0 &&
    toolUse === 0;
  return {
    usd: priced === 0 ? null : usd,
    assumedUsd,
    complete,
    unpricedRequests: unpriced,
    notes,
  };
}

/** A sum of cost estimates. Complete only if every part is complete. */
export function combineCosts(costs: readonly CostEstimate[]): CostEstimate {
  const known = costs.filter((c) => c.usd !== null);
  return {
    usd: known.length === 0 ? null : known.reduce((n, c) => n + (c.usd ?? 0), 0),
    assumedUsd: costs.reduce((n, c) => n + c.assumedUsd, 0),
    complete: costs.length > 0 && costs.every((c) => c.complete),
    unpricedRequests: costs.reduce((n, c) => n + c.unpricedRequests, 0),
    notes: [...new Set(costs.flatMap((c) => c.notes))],
  };
}

/** "$0.0123", with a leading "≥" when the figure is only a lower bound and "~" when it rests on an assumption. */
export function describeCost(cost: CostEstimate, format: (usd: number) => string): string {
  if (cost.usd === null) {
    return 'N/A';
  }
  return `${cost.complete ? '' : '≥ '}${cost.assumedUsd > 0 ? '~' : ''}${format(cost.usd)}`;
}
