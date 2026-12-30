import { architectureOf, type ArchitectureId } from '../agent/hybrid/ids';
import { checkGenerationForModels } from '../agent/model-capabilities';
import { duplicateConfigurations } from './configuration';
import { resolvePricingPlan, spendLimitProblems, type PricingPlan } from './pricing-plan';
import type { BenchmarkConfig } from './types';

/**
 * The experimental design in one place.
 *
 * A benchmark is the Cartesian product of ACTIVE models x selected conditions x repetitions. A
 * condition is a context strategy configuration, a control, or a hybrid architecture. These are four
 * different things and they are never folded into one ID:
 *  - model:        the model ID that receives every request of a run;
 *  - architecture: who makes the decision (the LLM with tools, or one of the hybrid architectures);
 *  - condition:    the configuration inside the architecture (configId, unchanged);
 *  - cell:         model + architecture + condition. The identity of one complete experimental cell.
 *
 * Single-model benchmarking is the same pipeline with exactly one active model.
 */
type ModelFields = Pick<BenchmarkConfig, 'model' | 'compareModels' | 'comparisonModels'>;

/**
 * The models that take part in the benchmark, in order. Without comparison only the primary model is
 * active: whatever is in `comparisonModels` is ignored, so previously configured models cannot leak
 * into execution, estimates, limits or results.
 */
export function activeModels(config: ModelFields): string[] {
  const primary = config.model.trim();
  return config.compareModels
    ? [primary, ...config.comparisonModels.map((m) => m.trim())]
    : [primary];
}

export const isComparison = (config: ModelFields): boolean => config.compareModels;

/** Problems with the model list. Only the active models are considered. */
export function modelProblems(config: ModelFields): string[] {
  const models = activeModels(config);
  const problems: string[] = [];
  if (models.some((m) => m === '')) {
    problems.push('A model ID is empty.');
  }
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const m of models) {
    if (seen.has(m)) {
      duplicates.add(m);
    }
    seen.add(m);
  }
  if (duplicates.size > 0) {
    problems.push(
      `Duplicate model ID: ${[...duplicates].join(', ')}. Each model can take part once.`,
    );
  }
  if (config.compareModels && seen.size < 2) {
    problems.push('Model comparison needs at least two distinct models.');
  }
  return problems;
}

/**
 * The configuration as the benchmark will use it: without comparison, models that were configured
 * earlier are dropped (models and their prices), so the stored result never mentions them.
 */
export function normalizeConfig(config: BenchmarkConfig): BenchmarkConfig {
  const models = activeModels(config);
  return {
    ...config,
    model: models[0],
    comparisonModels: config.compareModels ? models.slice(1) : [],
    pricingByModel: Object.fromEntries(
      Object.entries(config.pricingByModel ?? {}).filter(
        ([m]) => m !== models[0] && models.includes(m),
      ),
    ),
    incompletePricing: Object.fromEntries(
      Object.entries(config.incompletePricing ?? {}).filter(([m]) => models.includes(m)),
    ),
  };
}

/** The identity of one complete experimental cell. */
export const cellIdOf = (model: string, architecture: ArchitectureId, configId: string): string =>
  `${model}::${architecture}::${configId}`;

export { architectureOf };

export interface StartCheck {
  /** Reasons the benchmark must not start. */
  readonly errors: readonly string[];
  /** Things the experimenter should know before starting. The benchmark can still start. */
  readonly warnings: readonly string[];
  readonly pricing: PricingPlan;
}

/**
 * Everything that can be checked before the first request. Only ACTIVE models are validated: with
 * comparison disabled, models that were configured earlier are not considered at all.
 */
export function checkBeforeStart(config: BenchmarkConfig, now: Date = new Date()): StartCheck {
  const models = activeModels(config);
  const errors: string[] = [...modelProblems(config)];
  const warnings: string[] = [];
  if (config.strategies.length === 0) {
    errors.push('Select at least one strategy, control or hybrid architecture.');
  }
  const duplicates = duplicateConfigurations(config.strategies);
  if (duplicates.length > 0) {
    errors.push(`Duplicate condition: ${duplicates.join(', ')}.`);
  }
  const generation = checkGenerationForModels(models, config.generation);
  errors.push(...generation.errors);
  warnings.push(...generation.warnings);
  const pricing = resolvePricingPlan(
    {
      primaryModel: config.model.trim(),
      pricing: config.pricing,
      pricingByModel: config.pricingByModel,
      incomplete: config.incompletePricing,
    },
    models,
    now,
  );
  if (config.maxEstimatedUsd !== null) {
    errors.push(...spendLimitProblems(pricing));
  }
  for (const plan of Object.values(pricing.models)) {
    if (plan.differsFromApplicable) {
      warnings.push(...plan.notes.filter((n) => n.startsWith('Estimates use')));
    }
  }
  return { errors, warnings, pricing };
}
