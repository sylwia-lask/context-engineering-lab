import { stableHash } from '../agent/snapshot-store';
import { TOOL_DECLARATIONS, TOOL_DECLARATIONS_VERSION } from '../agent/flights/flight-tools';
import { SUMMARY_INSTRUCTION } from '../agent/strategies/summarization';
import { EXTRACTION_INSTRUCTION, TRAVEL_STATE_SCHEMA } from '../agent/strategies/structured-state';
import { describeSystemPrompt } from '../agent/system-prompt';
import { APP_VERSION, EXPORT_SCHEMA_VERSION } from '../shared/version';
import { hashSeed } from '../shared/rng';
import { BUILD_INFO, type BuildInfo } from '../shared/build-info';
import { configurationId } from './configuration';
import { resolveSettings, strategyDefinition } from '../agent/strategies';
import { isControl, type BenchmarkConfig } from './types';

/**
 * How cached tokens are interpreted. It is stored in every export, so a reader of a CSV knows which
 * convention produced the numbers.
 */
export const CACHE_INTERPRETATION_POLICY =
  'Cached tokens are exactly what the API reported in cachedContentTokenCount. A request without the ' +
  'field is "cache metadata not reported", not "zero cached". The headline figure "reported cached ' +
  'input" is reported cached tokens divided by ALL known input tokens. It is a lower bound of the ' +
  'cached share when omitted fields may hide cached tokens, and exact if an omitted field means zero. ' +
  'Metadata coverage (share of input tokens in requests that carried the field) is exported next to ' +
  'it. The conditional ratio (cached / input of requests that carried the field) is a diagnostic only. ' +
  'Provider-side implicit caching is project-wide, opportunistic and may be shared across requests, ' +
  'runs and strategies. A fresh application session is not a cold provider cache. The app does not ' +
  'add nonces or otherwise manipulate prompts to avoid caching.';

export interface Provenance {
  readonly appVersion: string;
  /** Source revision, working tree state and SDK version of this build. Values may be unavailable. */
  readonly build: BuildInfo;
  /** The exact configuration of every compared condition, defaults included. */
  readonly conditions: readonly {
    readonly configId: string;
    readonly strategyId: string;
    readonly settings: Readonly<Record<string, number>>;
  }[];
  readonly exportSchemaVersion: number;
  readonly systemPrompt: {
    readonly variant: string;
    readonly version: string;
    readonly hash: string;
  };
  readonly toolDeclarations: { readonly version: string; readonly hash: string };
  readonly strategyInstructions: Readonly<Record<string, string>>;
  readonly searchOrder: {
    readonly policy: 'original' | 'seeded-shuffle';
    readonly baseSeed: number;
    /** The seed used in each repetition. Every condition of a repetition shares it. */
    readonly seedPerRepetition: readonly number[];
  };
  readonly orderPolicy: { readonly policy: string; readonly seed: number };
  readonly generation: {
    readonly configured: BenchmarkConfig['generation'];
    readonly note: string;
  };
  readonly requestTimeoutMs: number | null;
  readonly cacheInterpretation: string;
}

/** The seed of the search result permutation of one repetition. */
export function searchSeedFor(baseSeed: number, repetition: number): number {
  return hashSeed(`${baseSeed}:rep${repetition}`);
}

export function buildProvenance(config: BenchmarkConfig): Provenance {
  return {
    appVersion: APP_VERSION,
    build: BUILD_INFO,
    conditions: config.strategies.map((s) => ({
      configId: configurationId(s.id, s.settings),
      strategyId: s.id,
      settings: isControl(s.id) ? {} : resolveSettings(strategyDefinition(s.id), s.settings),
    })),
    exportSchemaVersion: EXPORT_SCHEMA_VERSION,
    systemPrompt: describeSystemPrompt(config.systemPromptVariant),
    toolDeclarations: {
      version: TOOL_DECLARATIONS_VERSION,
      hash: stableHash(JSON.stringify(TOOL_DECLARATIONS)),
    },
    strategyInstructions: {
      summarization: stableHash(SUMMARY_INSTRUCTION),
      stateExtraction: stableHash(EXTRACTION_INSTRUCTION),
      stateSchema: stableHash(JSON.stringify(TRAVEL_STATE_SCHEMA)),
    },
    searchOrder: {
      policy: config.searchOrder,
      baseSeed: config.seed,
      seedPerRepetition: Array.from({ length: config.repetitions }, (_, i) =>
        searchSeedFor(config.seed, i + 1),
      ),
    },
    orderPolicy: { policy: config.order, seed: config.seed },
    generation: {
      configured: config.generation,
      note:
        'Only explicitly configured generation parameters were sent. Every parameter that is absent ' +
        'here (temperature, seed, thinking level or budget) used the provider default.',
    },
    requestTimeoutMs: config.requestTimeoutMs,
    cacheInterpretation: CACHE_INTERPRETATION_POLICY,
  };
}
