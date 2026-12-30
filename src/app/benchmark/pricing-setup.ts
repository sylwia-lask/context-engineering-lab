import {
  applicablePreset,
  describeRange,
  presetById,
  type PricingConfig,
  type PricingPreset,
} from './pricing';

/**
 * How the experimenter wants the cost of ONE model to be estimated, before the benchmark starts.
 * This is the setup state. It is turned into the frozen `PricingConfig` of the benchmark by
 * `resolveChoice`, and nothing here is read again after the benchmark has started.
 *
 *  - auto:   the verified official preset that applies on the start date, when there is one. This is
 *            the default of every model that has no explicit choice, so a model with a verified
 *            preset has meaningful estimates without any click. It follows the date: a setup that
 *            stays open across a schedule change resolves the new schedule when the benchmark starts.
 *  - preset: one explicitly chosen schedule (current, historical or future). It never changes by date.
 *  - manual: prices typed in by hand. A category that was not entered is MISSING (null), which is
 *            not the same as an entered zero. The estimate exists only when every required category
 *            has a value.
 *  - off:    no cost estimate. Nothing restores prices the experimenter turned off.
 */
export type PricingChoice =
  | { readonly mode: 'auto' }
  | { readonly mode: 'preset'; readonly presetId: string }
  | { readonly mode: 'manual'; readonly prices: ManualPrices }
  | { readonly mode: 'off' };

export const AUTO_PRICING: PricingChoice = { mode: 'auto' };

/** The required price categories. The optional thinking price is separate: see `ManualPrices`. */
export const PRICE_CATEGORIES = [
  { key: 'inputPerMillion', label: 'uncached input' },
  { key: 'cachedInputPerMillion', label: 'cached input' },
  { key: 'outputPerMillion', label: 'output (including thinking)' },
] as const;
export type PriceCategory = (typeof PRICE_CATEGORIES)[number]['key'];

/** Hand-entered prices. null: not entered. 0: the experimenter entered a price of zero. */
export interface ManualPrices {
  readonly inputPerMillion: number | null;
  readonly cachedInputPerMillion: number | null;
  readonly outputPerMillion: number | null;
  /** Optional. null: thinking tokens are billed at the output price (how Gemini bills them). */
  readonly thinkingPerMillion: number | null;
  /** Set when the values started as a copy of a preset, so that the label can say so. */
  readonly editedFrom?: string | null;
}

export const NO_MANUAL_PRICES: ManualPrices = {
  inputPerMillion: null,
  cachedInputPerMillion: null,
  outputPerMillion: null,
  thinkingPerMillion: null,
};

/** A usable price: a finite number that is not negative. Zero is a valid, explicit price. */
export const isPrice = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The text of a price input as a price: empty or invalid is missing (null), never zero. */
export function parsePriceInput(raw: string): number | null {
  const text = raw.trim();
  if (text === '') {
    return null;
  }
  const value = Number(text);
  return isPrice(value) ? value : null;
}

/** The required categories without a usable price, in display order. */
export function missingCategories(prices: ManualPrices): PriceCategory[] {
  return PRICE_CATEGORIES.filter((c) => !isPrice(prices[c.key])).map((c) => c.key);
}

export const categoryLabel = (key: PriceCategory): string =>
  PRICE_CATEGORIES.find((c) => c.key === key)!.label;

/** The manual form of a preset's prices: every category has a value. */
export function manualFromConfig(config: PricingConfig): ManualPrices {
  return {
    inputPerMillion: config.inputPerMillion,
    cachedInputPerMillion: config.cachedInputPerMillion,
    outputPerMillion: config.outputPerMillion,
    thinkingPerMillion: config.thinkingPerMillion,
    editedFrom: config.label,
  };
}

/** Where the estimate prices of a model come from, for the setup and for explanations. */
export type PricingSource =
  'automatic-preset' | 'selected-preset' | 'manual' | 'manual-incomplete' | 'off' | 'none';

export interface ResolvedPricing {
  readonly source: PricingSource;
  /** The prices of the estimate. Null: no estimate (off, incomplete, or none known). */
  readonly config: PricingConfig | null;
  /** The preset behind the prices, for the two preset sources. */
  readonly preset: PricingPreset | null;
  /** The categories that are missing, for incomplete manual prices. */
  readonly missing: readonly PriceCategory[];
  /** A sentence that names the source and, for a preset, its effective dates. */
  readonly description: string;
}

/** Turns the choice of one model into its prices on a date. Pure: the same inputs give the same prices. */
export function resolveChoice(
  model: string,
  choice: PricingChoice | undefined,
  now: Date,
): ResolvedPricing {
  const mode = choice ?? AUTO_PRICING;
  switch (mode.mode) {
    case 'auto': {
      const preset = applicablePreset(model, now);
      return preset
        ? {
            source: 'automatic-preset',
            config: preset.config,
            preset,
            missing: [],
            description: `Automatic: official list prices "${preset.config.label}", effective ${describeRange(preset)}. Verified ${preset.verifiedOn} at ${preset.sourceUrl}.`,
          }
        : {
            source: 'none',
            config: null,
            preset: null,
            missing: [],
            description: `No verified price schedule applies today to ${model}. Costs stay unknown unless you enter prices.`,
          };
    }
    case 'preset': {
      const preset = presetById(mode.presetId);
      if (!preset || preset.model !== model) {
        return {
          source: 'none',
          config: null,
          preset: null,
          missing: [],
          description: `The selected price schedule does not belong to ${model}, so it is not used.`,
        };
      }
      return {
        source: 'selected-preset',
        config: preset.config,
        preset,
        missing: [],
        description: `Selected schedule: "${preset.config.label}", effective ${describeRange(preset)}. Verified ${preset.verifiedOn} at ${preset.sourceUrl}.`,
      };
    }
    case 'manual': {
      const missing = missingCategories(mode.prices);
      if (missing.length > 0) {
        return {
          source: 'manual-incomplete',
          config: null,
          preset: null,
          missing,
          description: `Manual prices are incomplete. Missing: ${missing.map(categoryLabel).join(', ')}. No cost estimate is made until every category has a price.`,
        };
      }
      const from = mode.prices.editedFrom;
      return {
        source: 'manual',
        config: {
          label: from
            ? `Manual prices (user-provided, edited from ${from})`
            : 'Manual prices (user-provided)',
          inputPerMillion: mode.prices.inputPerMillion!,
          cachedInputPerMillion: mode.prices.cachedInputPerMillion!,
          outputPerMillion: mode.prices.outputPerMillion!,
          thinkingPerMillion: isPrice(mode.prices.thinkingPerMillion)
            ? mode.prices.thinkingPerMillion
            : null,
          presetId: null,
        },
        preset: null,
        missing: [],
        description: 'Manual prices (user-provided).',
      };
    }
    case 'off':
      return {
        source: 'off',
        config: null,
        preset: null,
        missing: [],
        description: `Cost estimation is turned off for ${model}.`,
      };
  }
}

/** The choices of the ACTIVE models, resolved. Models that are not active get nothing. */
export function resolveActive(
  models: readonly string[],
  choices: Readonly<Record<string, PricingChoice>>,
  now: Date,
): Record<string, ResolvedPricing> {
  return Object.fromEntries(models.map((m) => [m, resolveChoice(m, choices[m], now)]));
}
