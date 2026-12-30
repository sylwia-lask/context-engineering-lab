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
  /**
   * The stable ID of the preset these prices came from (see PricingPreset.presetId). Absent for prices
   * that were typed in by hand. A hand edit of a preset's prices must drop it.
   */
  readonly presetId?: string | null;
}

export interface PricingPreset {
  /**
   * Stable identity of this price schedule: model, tier and schedule, for example
   * `gemini-3.8-flash:standard:through-2026-12-31`. It never changes once published.
   */
  readonly presetId: string;
  readonly model: string;
  /** Only the Standard paid tier is modelled. */
  readonly tier: 'standard';
  readonly config: PricingConfig;
  /** First day (inclusive, YYYY-MM-DD, UTC calendar date) the schedule applies. Null: no start is documented. */
  readonly effectiveFrom: string | null;
  /** Last day (inclusive, YYYY-MM-DD) the schedule applies. Null: no end is documented. */
  readonly effectiveUntil: string | null;
  readonly sourceUrl: string;
  /** The date the numbers were checked against the official page. */
  readonly verifiedOn: string;
  readonly note: string;
}

const SOURCE = 'https://ai.google.dev/gemini-api/docs/pricing';
const SOURCE_3_8 = 'https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash';

const FLASH_3_8_NOTE =
  'Standard tier, paid, text input. Output price includes thinking tokens. Cache storage fees are not modelled. ' +
  'The page says "through December 31, 2026" and "starting January 1, 2027" without naming a time zone: the app compares UTC calendar dates.';

/**
 * Presets were read from the official Gemini API pages: Standard tier, paid, text input.
 * Prices change. Check the source before quoting a cost, and never treat free-tier use as free inference.
 * gemini-3.6-flash is not listed: its price schedule was not verified. Enter its prices by hand.
 * A model with several schedules (gemini-3.8-flash) has one preset per schedule. The applicable one is
 * suggested by date, and the others stay available in the advanced pricing settings.
 */
export const PRICING_PRESETS: readonly PricingPreset[] = [
  {
    presetId: 'gemini-3.5-flash-lite:standard:current',
    model: 'gemini-3.5-flash-lite',
    tier: 'standard',
    config: {
      label: 'Gemini 3.5 Flash-Lite, Standard, paid',
      inputPerMillion: 0.3,
      cachedInputPerMillion: 0.03,
      outputPerMillion: 2.5,
      thinkingPerMillion: null,
      presetId: 'gemini-3.5-flash-lite:standard:current',
    },
    effectiveFrom: null,
    effectiveUntil: null,
    sourceUrl: SOURCE,
    verifiedOn: '2026-12-29',
    note: 'Output price includes thinking tokens. Cache storage fees are not modelled.',
  },
  {
    presetId: 'gemini-3.1-flash-lite:standard:current',
    model: 'gemini-3.1-flash-lite',
    tier: 'standard',
    config: {
      label: 'Gemini 3.1 Flash-Lite, Standard, paid',
      inputPerMillion: 0.25,
      cachedInputPerMillion: 0.025,
      outputPerMillion: 1.5,
      thinkingPerMillion: null,
      presetId: 'gemini-3.1-flash-lite:standard:current',
    },
    effectiveFrom: null,
    effectiveUntil: null,
    sourceUrl: SOURCE,
    verifiedOn: '2026-12-29',
    note: 'Output price includes thinking tokens. Text input rate. Cache storage fees are not modelled.',
  },
  {
    presetId: 'gemini-3.8-flash:standard:through-2026-12-31',
    model: 'gemini-3.8-flash',
    tier: 'standard',
    config: {
      label: 'Gemini 3.8 Flash, Standard, paid, through 2026-12-31',
      inputPerMillion: 0.75,
      cachedInputPerMillion: 0.075,
      outputPerMillion: 3.75,
      thinkingPerMillion: null,
      presetId: 'gemini-3.8-flash:standard:through-2026-12-31',
    },
    effectiveFrom: null,
    effectiveUntil: '2026-12-31',
    sourceUrl: SOURCE_3_8,
    verifiedOn: '2026-12-29',
    note: FLASH_3_8_NOTE,
  },
  {
    presetId: 'gemini-3.8-flash:standard:from-2027-01-01',
    model: 'gemini-3.8-flash',
    tier: 'standard',
    config: {
      label: 'Gemini 3.8 Flash, Standard, paid, from 2027-01-01',
      inputPerMillion: 1.5,
      cachedInputPerMillion: 0.15,
      outputPerMillion: 7.5,
      thinkingPerMillion: null,
      presetId: 'gemini-3.8-flash:standard:from-2027-01-01',
    },
    effectiveFrom: '2027-01-01',
    effectiveUntil: null,
    sourceUrl: SOURCE_3_8,
    verifiedOn: '2026-12-29',
    note: FLASH_3_8_NOTE,
  },
];

/** The UTC calendar date, YYYY-MM-DD, of a moment. */
export const utcDate = (at: Date | string): string =>
  (typeof at === 'string' ? at : at.toISOString()).slice(0, 10);

/** Every schedule of a model, earliest first. */
export function presetsFor(model: string): PricingPreset[] {
  return PRICING_PRESETS.filter((p) => p.model === model.trim()).sort((a, b) =>
    (a.effectiveFrom ?? '').localeCompare(b.effectiveFrom ?? ''),
  );
}

/** True when the schedule applies on that UTC calendar date. Both ends are inclusive. */
export function presetAppliesOn(preset: PricingPreset, at: Date | string): boolean {
  const day = utcDate(at);
  return (
    (preset.effectiveFrom === null || day >= preset.effectiveFrom) &&
    (preset.effectiveUntil === null || day <= preset.effectiveUntil)
  );
}

/** The schedule that applies to a model on a date, or undefined when none is known. */
export function applicablePreset(model: string, at: Date | string = new Date()) {
  return presetsFor(model).find((p) => presetAppliesOn(p, at));
}

export function presetById(presetId: string | null | undefined): PricingPreset | undefined {
  return PRICING_PRESETS.find((p) => p.presetId === presetId);
}

/** The schedule that applies today. Kept for callers that do not care about dates. */
export function presetFor(model: string): PricingPreset | undefined {
  return applicablePreset(model);
}

/** "through 2026-12-31", "from 2027-01-01", "2026-01-01 to 2026-12-31" or "no documented end". */
export function describeRange(preset: PricingPreset): string {
  const { effectiveFrom: from, effectiveUntil: until } = preset;
  return from && until
    ? `${from} to ${until}`
    : from
      ? `from ${from}`
      : until
        ? `through ${until}`
        : 'no documented end date';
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
