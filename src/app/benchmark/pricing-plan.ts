import {
  applicablePreset,
  presetById,
  utcDate,
  type PricingConfig,
  type PricingPreset,
} from './pricing';

/**
 * The pricing of one benchmark, resolved ONCE when the benchmark starts and stored in its result.
 *
 * Two different questions have two different answers:
 *  - ESTIMATES (the cost columns, cost per correct decision) use the prices the experimenter chose for
 *    each model. A historical or future price schedule is allowed there, so that two benchmarks can be
 *    compared under the same schedule. An estimate that uses a schedule other than the one that applies
 *    on the start date is labelled.
 *  - The SPEND LIMIT is a real-money guard. It never uses a historical or future comparison schedule,
 *    and it never uses edited comparison prices when an official schedule applies: a model with a
 *    verified preset that applies on the start date is limited with THAT schedule, whatever the
 *    estimate uses. Only a model without an applicable verified preset is limited with prices the
 *    experimenter entered (user-provided, and complete). Otherwise the benchmark refuses to start.
 *
 * Nothing is recalculated later: a stored result keeps the prices it was computed with.
 */
export interface ModelPricingPlan {
  readonly model: string;
  /** The prices the cost ESTIMATES of this model use. Null: no prices, costs are unknown. */
  readonly estimate: PricingConfig | null;
  readonly estimateSource: 'preset' | 'manual' | 'none';
  /** Identity of the preset behind the estimate prices, when they came from one. */
  readonly estimatePresetId: string | null;
  /** The schedule that applies to this model on the start date, or null when none is known. */
  readonly applicablePresetId: string | null;
  /** True when the estimate uses a preset schedule that does not apply on the start date. */
  readonly differsFromApplicable: boolean;
  /** The prices the SPEND LIMIT uses for this model, or null when the limit cannot be enforced for it. */
  readonly spend: PricingConfig | null;
  /** applicable-preset: the official schedule of the start date. manual: complete prices the experimenter entered (user-provided). */
  readonly spendSource: 'applicable-preset' | 'manual' | 'none';
  /** Plain-language notes (a preset of another model was dropped, no applicable price, and so on). */
  readonly notes: readonly string[];
}

export interface PricingPlan {
  /** When the plan was frozen (ISO time). */
  readonly frozenAt: string;
  /** The UTC calendar date that decided which schedule applies. */
  readonly startDate: string;
  readonly models: Readonly<Record<string, ModelPricingPlan>>;
}

export interface PricingSelection {
  /** Prices chosen for the primary model. */
  readonly primaryModel: string;
  readonly pricing: PricingConfig | null;
  /** Prices chosen for the additional models of a comparison, by model ID. */
  readonly pricingByModel?: Readonly<Record<string, PricingConfig | null>>;
  /** Models whose manual prices are incomplete, with the missing categories. They have no estimate. */
  readonly incomplete?: Readonly<Record<string, readonly string[]>>;
}

/** The prices the experimenter chose for one model, or null. */
export function selectedPricing(selection: PricingSelection, model: string): PricingConfig | null {
  return model === selection.primaryModel
    ? selection.pricing
    : (selection.pricingByModel?.[model] ?? null);
}

function planFor(
  model: string,
  chosen: PricingConfig | null,
  at: Date,
  missing: readonly string[] = [],
): ModelPricingPlan {
  const notes: string[] = [];
  const applicable: PricingPreset | undefined = applicablePreset(model, at);
  let estimate = chosen;
  const chosenPreset = chosen?.presetId ? presetById(chosen.presetId) : undefined;
  if (chosen?.presetId && chosenPreset && chosenPreset.model !== model) {
    notes.push(
      `The selected prices ("${chosen.label}") belong to ${chosenPreset.model}, not to ${model}. They are not used for ${model}.`,
    );
    estimate = null;
  }
  const estimateSource = estimate === null ? 'none' : estimate.presetId ? 'preset' : 'manual';
  const differs =
    estimateSource === 'preset' &&
    applicable !== undefined &&
    estimate!.presetId !== applicable.presetId;
  if (differs) {
    notes.push(
      `Estimates use the schedule "${estimate!.label}", which differs from the schedule that applies on ${utcDate(at)} ("${applicable!.config.label}").`,
    );
  }
  if (estimateSource === 'preset' && applicable === undefined) {
    notes.push(`No price schedule for ${model} is known to apply on ${utcDate(at)}.`);
  }
  if (estimate === null && missing.length > 0) {
    notes.push(
      `The manual prices for ${model} are incomplete (missing: ${missing.join(', ')}). No cost estimate is made for it.`,
    );
  }
  let spend: PricingConfig | null = null;
  let spendSource: ModelPricingPlan['spendSource'] = 'none';
  const edited = estimateSource === 'manual' || missing.length > 0;
  if (applicable && (estimateSource === 'preset' || edited)) {
    // Verified, currently applicable official prices decide the limit, whatever the estimate uses.
    spend = applicable.config;
    spendSource = 'applicable-preset';
    if (edited) {
      notes.push(
        `The spend limit for ${model} uses the official schedule "${applicable.config.label}", not the manually entered prices.`,
      );
    }
  } else if (estimateSource === 'manual') {
    spend = estimate;
    spendSource = 'manual';
    notes.push(
      `The spend limit for ${model} uses the prices you entered (user-provided). No verified price schedule applies to it on ${utcDate(at)}.`,
    );
  } else if (estimateSource === 'preset') {
    notes.push(
      `A spend limit cannot use these prices for ${model}: no schedule is known to apply on ${utcDate(at)}. Enter prices by hand to use a spend limit.`,
    );
  }
  return {
    model,
    estimate,
    estimateSource,
    estimatePresetId: estimate?.presetId ?? null,
    applicablePresetId: applicable?.presetId ?? null,
    differsFromApplicable: differs,
    spend,
    spendSource,
    notes,
  };
}

/** Resolves the pricing of every active model. Called once, at the start of a benchmark. */
export function resolvePricingPlan(
  selection: PricingSelection,
  activeModels: readonly string[],
  now: Date = new Date(),
): PricingPlan {
  return {
    frozenAt: now.toISOString(),
    startDate: utcDate(now),
    models: Object.fromEntries(
      activeModels.map((m) => [
        m,
        planFor(m, selectedPricing(selection, m), now, selection.incomplete?.[m]),
      ]),
    ),
  };
}

/**
 * Models for which a spend limit cannot be enforced, each with the reason and what to do about it.
 * Empty when the limit can be enforced for every model.
 */
export function spendLimitProblems(plan: PricingPlan): string[] {
  return Object.values(plan.models)
    .filter((m) => m.spend === null)
    .map(
      (m) =>
        `No applicable prices for ${m.model}, so the spend limit cannot be enforced. ${m.notes.join(' ')} Enter a price for every category (uncached input, cached input, output) or choose a verified price preset for ${m.model}, or clear the spend limit.`,
    );
}
