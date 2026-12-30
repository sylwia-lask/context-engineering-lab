import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { RequestAborted } from './failures';
import type { LlmClient, LlmRequest, LlmResponse } from './types';

const THINKING_LEVELS: Record<string, ThinkingLevel> = {
  MINIMAL: ThinkingLevel.MINIMAL,
  LOW: ThinkingLevel.LOW,
  MEDIUM: ThinkingLevel.MEDIUM,
  HIGH: ThinkingLevel.HIGH,
};

/**
 * Thin wrapper around the official Google Gen AI SDK.
 * The API key is handed to the SDK and kept nowhere else.
 *
 * Only settings that the experimenter chose are sent. A setting that is not configured is left out
 * of the request, so the provider default applies. The SDK is not asked to retry (it only retries
 * when `retryOptions` is set), so every attempt is visible to the benchmark and counted there.
 */
export class GeminiClient implements LlmClient {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generate(request: LlmRequest): Promise<LlmResponse> {
    // One controller joins the caller's cancellation and our own timeout, so we know which one fired.
    const controller = new AbortController();
    let reason: 'cancelled' | 'timeout' | null = null;
    const abort = (why: 'cancelled' | 'timeout') => {
      reason ??= why;
      controller.abort();
    };
    const onCancel = () => abort('cancelled');
    if (request.abortSignal?.aborted) {
      throw new RequestAborted('The request was cancelled before it was sent.', 'cancelled');
    }
    request.abortSignal?.addEventListener('abort', onCancel, { once: true });
    const timer =
      request.timeoutMs !== undefined && request.timeoutMs > 0
        ? setTimeout(() => abort('timeout'), request.timeoutMs)
        : undefined;
    const g = request.generation;
    try {
      const response = await this.ai.models.generateContent({
        model: request.model,
        contents: request.contents,
        config: {
          abortSignal: controller.signal,
          systemInstruction: request.systemInstruction,
          ...(request.tools.length > 0 && {
            tools: [{ functionDeclarations: request.tools.map((tool) => ({ ...tool })) }],
          }),
          ...(g?.temperature !== undefined && { temperature: g.temperature }),
          ...(g?.seed !== undefined && { seed: g.seed }),
          ...((g?.thinkingLevel !== undefined || g?.thinkingBudget !== undefined) && {
            thinkingConfig: {
              ...(g.thinkingLevel !== undefined && {
                thinkingLevel: THINKING_LEVELS[g.thinkingLevel],
              }),
              ...(g.thinkingBudget !== undefined && { thinkingBudget: g.thinkingBudget }),
            },
          }),
          ...(request.responseJsonSchema && {
            responseMimeType: 'application/json',
            responseJsonSchema: request.responseJsonSchema,
          }),
        },
      });
      const candidate = response.candidates?.[0];
      return {
        content: candidate?.content ?? null,
        finishReason: candidate?.finishReason ?? null,
        usageMetadata: response.usageMetadata ?? null,
        raw: response,
        modelVersion: response.modelVersion ?? null,
      };
    } catch (error) {
      if (reason === 'timeout') {
        throw new RequestAborted(`The request timed out after ${request.timeoutMs} ms.`, 'timeout');
      }
      if (reason === 'cancelled') {
        throw new RequestAborted('The request was cancelled while in flight.', 'cancelled');
      }
      throw error;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      request.abortSignal?.removeEventListener('abort', onCancel);
    }
  }
}
