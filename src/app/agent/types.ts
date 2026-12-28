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
}

/** A function the model may call. The schema is plain JSON Schema. */
export interface ToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parametersJsonSchema: Record<string, unknown>;
}

/** What we send to the model for one request (the "effective context"). */
export interface LlmRequest {
  readonly model: string;
  readonly systemInstruction: string;
  readonly tools: readonly ToolDeclaration[];
  readonly contents: Content[];
}

export interface LlmResponse {
  readonly content: Content | null;
  readonly finishReason: string | null;
  /** usageMetadata exactly as returned by the provider, or null when the provider returned none. */
  readonly usageMetadata: unknown;
  /** The complete provider response, used only to build the sanitized snapshot. */
  readonly raw: unknown;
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

/** The sanitized request snapshot, shaped like the generateContent call. */
export interface RequestSnapshot {
  readonly model: string;
  readonly config: {
    readonly systemInstruction: string;
    readonly tools: readonly { readonly functionDeclarations: readonly ToolDeclaration[] }[];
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
  readonly timestamp: string;
  readonly model: string;
  readonly latencyMs: number;
  readonly status: 'ok' | 'error';
  /** Sanitized error message when status is "error". */
  readonly error: string | null;
  readonly finishReason: string | null;
  readonly usage: RequestUsage | null;
  /** Sanitized copy of the raw usageMetadata, or null if the API returned none. */
  readonly rawUsageMetadata: unknown;
  readonly requestSnapshot: RequestSnapshot;
  readonly responseSnapshot: unknown;
  /** Tools the model asked for in this response, executed locally, with their results. */
  readonly toolExecutions: readonly ToolExecution[];
}

export type TurnOutcome =
  { readonly ok: true; readonly reply: string } | { readonly ok: false; readonly error: string };
