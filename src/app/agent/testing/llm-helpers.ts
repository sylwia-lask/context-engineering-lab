import type { LlmClient, LlmRequest, LlmResponse } from '../types';

/**
 * Helpers for tests and examples. Nothing here talks to a real model.
 * A fake client records every request it receives and answers from a handler function.
 */
export type Handler = (request: LlmRequest, callNumber: number) => LlmResponse | Error;

export interface FakeClient extends LlmClient {
  readonly seen: LlmRequest[];
}

export function fakeClient(handler: Handler): FakeClient {
  const seen: LlmRequest[] = [];
  return {
    seen,
    async generate(request) {
      seen.push(structuredClone(request));
      const result = handler(request, seen.length);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
  };
}

export const DEFAULT_USAGE = {
  promptTokenCount: 100,
  candidatesTokenCount: 10,
  totalTokenCount: 110,
};

export function textResponse(text: string, usageMetadata: unknown = DEFAULT_USAGE): LlmResponse {
  const content = { role: 'model', parts: [{ text, thoughtSignature: 'sig' }] };
  return {
    content,
    finishReason: 'STOP',
    usageMetadata,
    raw: { candidates: [{ content }], usageMetadata },
  };
}

export function callResponse(
  calls: { name: string; args: Record<string, unknown>; id?: string }[],
  usageMetadata: unknown = DEFAULT_USAGE,
): LlmResponse {
  const content = {
    role: 'model',
    parts: calls.map((functionCall, i) => ({
      functionCall,
      ...(i === 0 && { thoughtSignature: 'call-sig' }),
    })),
  };
  return {
    content,
    finishReason: 'STOP',
    usageMetadata,
    raw: { candidates: [{ content }], usageMetadata },
  };
}

/** The text of the last user message that is plain text (not a tool result). */
export function lastUserText(request: LlmRequest): string {
  for (const content of [...request.contents].reverse()) {
    const part = content.parts?.find((p) => typeof p.text === 'string' && !p.functionResponse);
    if (content.role === 'user' && part) {
      return (
        content
          .parts!.filter((p) => typeof p.text === 'string')
          .map((p) => p.text)
          .at(-1) ?? ''
      );
    }
  }
  return '';
}
