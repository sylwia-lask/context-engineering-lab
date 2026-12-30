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
 *  - The SPEND LIMIT is a real-money guard. It never uses a historical or future comparison schedule:
 *    for a preset it uses the schedule that applies on the start date, and it falls back to nothing
 *    (the benchmark refuses to start) when none is known. Manually entered prices are used as entered.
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
}

/** The prices the experimenter chose for one model, or null. */
export function selectedPricing(selection: PricingSelection, model: string): PricingConfig | null {
  return model === selection.primaryModel
    ? selection.pricing
    : (selection.pricingByModel?.[model] ?? null);
}

function planFor(model: string, chosen: PricingConfig | null, at: Date): ModelPricingPlan {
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
  let spend: PricingConfig | null = null;
  let spendSource: ModelPricingPlan['spendSource'] = 'none';
  if (estimateSource === 'manual') {
    spend = estimate;
    spendSource = 'manual';
  } else if (estimateSource === 'preset') {
    if (applicable) {
      spend = applicable.config;
      spendSource = 'applicable-preset';
    } else {
      notes.push(
        `A spend limit cannot use these prices for ${model}: no schedule is known to apply on ${utcDate(at)}. Enter prices by hand to use a spend limit.`,
      );
    }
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
      activeModels.map((m) => [m, planFor(m, selectedPricing(selection, m), now)]),
    ),
  };
}

/** Models for which a spend limit cannot be enforced, with the reason. Empty when it can be enforced everywhere. */
export function spendLimitProblems(plan: PricingPlan): string[] {
  return Object.values(plan.models)
    .filter((m) => m.spend === null)
    .map(
      (m) =>
        `No applicable prices for ${m.model}. ${m.notes.join(' ') || 'Choose a price preset or enter prices by hand, or clear the spend limit.'}`,
    );
}
