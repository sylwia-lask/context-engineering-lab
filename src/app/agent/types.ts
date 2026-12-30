import type { Content } from '@google/genai';

export type { Content };

/** One message in the original, unmodified conversation history. */
export interface HistoryEntry {
  readonly id: string;
  readonly turnId: string;
  readonly role: 'user' | 'model';
  /** The provider-native content. Model content is stored exactly as returned (thought signatures included). */
  readonly content: Content;
  readonly createdAt: string;
  /** True for fixture context injected by an experiment. False for the real conversation. */
  readonly injected: boolean;
}

/** A function the model may call. The schema is plain JSON Schema. */
export interface ToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parametersJsonSchema: Record<string, unknown>;
}

/** Gemini 3 thinking levels, as in the SDK's `ThinkingLevel` enum. */
export type ThinkingLevelSetting = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

/**
 * Generation settings shared by every request of an experiment.
 * A missing field means "provider default": the app sends nothing and records nothing for it,
 * so an exported configuration distinguishes explicit overrides from provider defaults.
 */
export interface GenerationSettings {
  readonly temperature?: number;
  readonly seed?: number;
  /** Gemini 3 models. Sent as `thinkingConfig.thinkingLevel`. Mutually exclusive with a budget. */
  readonly thinkingLevel?: ThinkingLevelSetting;
  /** Gemini 2.5 style budget in tokens: 0 disables thinking, -1 is automatic. */
  readonly thinkingBudget?: number;
}

/** What we send to the model for one request (the "effective context"). */
export interface LlmRequest {
  readonly model: string;
  readonly systemInstruction: string;
  readonly tools: readonly ToolDeclaration[];
  readonly contents: Content[];
  readonly generation?: GenerationSettings;
  /** Asks for JSON that follows this schema. Used for structured state extraction. */
  readonly responseJsonSchema?: Record<string, unknown>;
  /** Aborts the request in flight when the signal fires, if the provider client supports it. */
  readonly abortSignal?: AbortSignal;
  /** Gives up on the request after this many milliseconds. Undefined means no client-side timeout. */
  readonly timeoutMs?: number;
}

/**
 * Why a model request or a turn failed. Kept apart on purpose: a rate limit says nothing about
 * the model, and a model that returns nothing says nothing about the network.
 */
export type FailureKind =
  | 'rate-limit'
  | 'network'
  | 'timeout'
  | 'api-error'
  | 'model-output'
  | 'invalid-structured-output'
  | 'loop-exhaustion'
  | 'cancelled'
  | 'budget';

/** Failures caused by the provider or the network. They say nothing about the model's decision. */
export const INFRASTRUCTURE_FAILURES: readonly FailureKind[] = [
  'rate-limit',
  'network',
  'timeout',
  'api-error',
];

/** Failures caused by what the model returned. They are measured outcomes, not infrastructure faults. */
export const MODEL_FAILURES: readonly FailureKind[] = [
  'model-output',
  'invalid-structured-output',
  'loop-exhaustion',
];

export interface LlmResponse {
  readonly content: Content | null;
  readonly finishReason: string | null;
  /** usageMetadata exactly as returned by the provider, or null when the provider returned none. */
  readonly usageMetadata: unknown;
  /** The complete provider response, used only to build the sanitized snapshot. */
  readonly raw: unknown;
  /** The model version the provider says it served (modelVersion), when it reports one. */
  readonly modelVersion?: string | null;
}

/** The only thing the agent needs from a provider. Tests and CLI scripts can supply their own. */
export interface LlmClient {
  generate(request: LlmRequest): Promise<LlmResponse>;
}

/**
 * Token counts for one request. `null` means the API did not report the field,
 * which is different from a reported value of 0.
 */
export interface RequestUsage {
  readonly promptTokens: number | null;
  /** Subset of promptTokens that was served from cache. Never add it to promptTokens. */
  readonly cachedTokens: number | null;
  readonly candidatesTokens: number | null;
  readonly thoughtsTokens: number | null;
  readonly toolUsePromptTokens: number | null;
  readonly totalTokens: number | null;
}

/** Why a request was made. Strategy overhead is recorded like any other request. */
export type RequestPurpose = 'main' | 'summarization' | 'state-extraction';

/** What happened to one conversation turn when the effective context was built. */
export type TurnContextStatus =
  'kept' | 'current' | 'discarded' | 'summarized' | 'tool-output-removed';

/** A record of how a strategy transformed the history for one main request. */
export interface ContextReport {
  readonly strategyId: string;
  /** Messages in the full recorded history at the time of the request. */
  readonly historyEntries: number;
  /** Messages in the effective context (before any text was added to them). */
  readonly sentEntries: number;
  readonly turns: readonly {
    readonly turnId: string;
    readonly status: TurnContextStatus;
    /** Messages of this turn that were not sent. */
    readonly removedEntries: number;
  }[];
  /** Function call and response messages removed from completed turns. */
  readonly removedToolEntries: number;
  /** The rolling summary that was sent, if the strategy keeps one. */
  readonly summary: string | null;
  /** The structured state that was sent, if the strategy keeps one. */
  readonly structuredState: unknown;
}

/** The sanitized request snapshot, shaped like the generateContent call. */
export interface RequestSnapshot {
  readonly model: string;
  readonly config: {
    readonly systemInstruction: string;
    readonly tools: readonly { readonly functionDeclarations: readonly ToolDeclaration[] }[];
    readonly temperature?: number;
    readonly seed?: number;
    readonly thinkingConfig?: {
      readonly thinkingLevel?: ThinkingLevelSetting;
      readonly thinkingBudget?: number;
    };
    readonly responseJsonSchema?: Record<string, unknown>;
  };
  readonly contents: readonly Content[];
}

/** A local tool call that ran after a model request, with its result. */
export interface ToolExecution {
  readonly name: string;
  readonly args: unknown;
  readonly result: unknown;
}

/** An immutable record of one LLM request. A single user turn can produce several. */
export interface RequestRecord {
  readonly sessionId: string;
  readonly turnId: string;
  readonly turnIndex: number;
  readonly requestId: string;
  /** 1-based position of this request inside its turn. */
  readonly requestIndex: number;
  /** Main agent request or strategy overhead. */
  readonly purpose: RequestPurpose;
  /** The strategy that was active when the request was made. */
  readonly strategyId: string;
  /** For main requests: how the effective context was built. Null for overhead requests. */
  readonly contextReport: ContextReport | null;
  readonly timestamp: string;
  /** The model ID this request asked for. */
  readonly model: string;
  /** The model version the provider reported for the response, when it did. Missing: not reported. */
  readonly modelVersion?: string | null;
  readonly latencyMs: number;
  readonly status: 'ok' | 'error';
  /** Sanitized error message when status is "error". */
  readonly error: string | null;
  readonly finishReason: string | null;
  readonly usage: RequestUsage | null;
  /** Sanitized copy of the raw usageMetadata, or null if the API returned none. */
  readonly rawUsageMetadata: unknown;
  /** For failed requests: what kind of failure it was. */
  readonly failureKind?: FailureKind | null;
  /** True when the failure came from a cancellation or timeout while the request was in flight. */
  readonly abortedInFlight?: boolean;
  /**
   * True when the request had already been sent when it failed or was aborted, so the provider may
   * have processed it and may have billed it even though no usage came back.
   */
  readonly providerMayHaveProcessed?: boolean;
  readonly requestSnapshot: RequestSnapshot;
  readonly responseSnapshot: unknown;
  /** Tools the model asked for in this response, executed locally, with their results. */
  readonly toolExecutions: readonly ToolExecution[];
}

/**
 * How a turn failed.
 * "api": the provider, network or key failed. "request-limit": the agent looped too long.
 * "strategy-output": a strategy's own request returned unusable output.
 */
export type TurnFailure = 'api' | 'request-limit' | 'strategy-output' | 'busy' | 'stale';

export type TurnOutcome =
  | { readonly ok: true; readonly reply: string }
  | {
      readonly ok: false;
      readonly error: string;
      readonly failure?: TurnFailure;
      /** The precise kind of failure. Undefined for a busy or stale agent. */
      readonly kind?: FailureKind;
    };
