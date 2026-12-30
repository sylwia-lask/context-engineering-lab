import type { GenerationSettings, ThinkingLevelSetting } from './types';

/**
 * What the app knows about a model, taken from the official Gemini API documentation. A model that is
 * not listed here (a custom model ID, or a model nobody checked) is not restricted by the app: the
 * provider decides, and an error comes back as an API error. Nothing is substituted and no setting is
 * removed silently. The checks below only tell the experimenter BEFORE the benchmark starts.
 */
export interface ModelCapabilities {
  readonly id: string;
  readonly label: string;
  /** schema-constrained JSON output (used by the state extraction requests). */
  readonly structuredOutput: boolean;
  /** Function calling (used by the main agent requests). */
  readonly functionCalling: boolean;
  /** Thinking levels the API accepts, or null when the app has not verified them. */
  readonly thinkingLevels: readonly ThinkingLevelSetting[] | null;
  /** The thinking level the provider uses when none is sent, as documented. Provider defaults differ between models. */
  readonly documentedDefaultThinkingLevel: string | null;
  /** The documentation tells callers to remove temperature (and top_p, top_k) for this model. */
  readonly samplingParametersDeprecated: boolean;
  /** The documentation tells callers to use thinking levels instead of a thinking budget. */
  readonly thinkingBudgetReplacedByLevel: boolean;
  readonly sourceUrl: string;
  readonly verifiedOn: string;
}

const MODELS_3_8 = 'https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash';
const API_CHANGES_3_6 = 'https://ai.google.dev/gemini-api/docs/whats-new-gemini-3.6';

export const MODEL_CAPABILITIES: readonly ModelCapabilities[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    structuredOutput: true,
    functionCalling: true,
    thinkingLevels: null,
    documentedDefaultThinkingLevel: 'minimal',
    samplingParametersDeprecated: true,
    thinkingBudgetReplacedByLevel: true,
    sourceUrl: API_CHANGES_3_6,
    verifiedOn: '2026-12-29',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    structuredOutput: true,
    functionCalling: true,
    // The official page: "Supported (low, medium, high). Note: minimal is not supported and returns an error."
    thinkingLevels: ['LOW', 'MEDIUM', 'HIGH'],
    documentedDefaultThinkingLevel: 'medium',
    samplingParametersDeprecated: true,
    thinkingBudgetReplacedByLevel: true,
    sourceUrl: MODELS_3_8,
    verifiedOn: '2026-12-29',
  },
];

export function capabilitiesFor(model: string): ModelCapabilities | undefined {
  return MODEL_CAPABILITIES.find((m) => m.id === model.trim());
}

export interface GenerationCheck {
  /** The provider rejects this combination. The benchmark does not start. */
  readonly errors: readonly string[];
  /** Documented as deprecated or replaced. The setting is still sent unchanged. */
  readonly warnings: readonly string[];
}

/** Checks the configured generation settings for one model. Never changes the settings. */
export function checkGeneration(model: string, generation: GenerationSettings): GenerationCheck {
  const caps = capabilitiesFor(model);
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!caps) {
    return { errors, warnings };
  }
  if (
    generation.thinkingLevel !== undefined &&
    caps.thinkingLevels !== null &&
    !caps.thinkingLevels.includes(generation.thinkingLevel)
  ) {
    errors.push(
      `${caps.label} does not support the thinking level ${generation.thinkingLevel} ` +
        `(supported: ${caps.thinkingLevels.join(', ')}). The API returns an error. Choose another level or the provider default.`,
    );
  }
  if (generation.temperature !== undefined && caps.samplingParametersDeprecated) {
    warnings.push(
      `${caps.label}: temperature is deprecated by the provider. It is still sent as configured, and the provider may ignore it.`,
    );
  }
  if (generation.thinkingBudget !== undefined && caps.thinkingBudgetReplacedByLevel) {
    warnings.push(
      `${caps.label}: the documentation replaces the thinking budget with thinking levels. The budget is still sent as configured.`,
    );
  }
  return { errors, warnings };
}

export interface GenerationValidation {
  readonly perModel: Readonly<Record<string, GenerationCheck>>;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

/** Validates the shared generation settings against every ACTIVE model. Inactive models are never checked. */
export function checkGenerationForModels(
  models: readonly string[],
  generation: GenerationSettings,
): GenerationValidation {
  const perModel: Record<string, GenerationCheck> = {};
  for (const model of models) {
    perModel[model] = checkGeneration(model, generation);
  }
  return {
    perModel,
    errors: models.flatMap((m) => perModel[m].errors),
    warnings: models.flatMap((m) => perModel[m].warnings),
  };
}
