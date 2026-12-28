import { GoogleGenAI } from '@google/genai';
import type { LlmClient, LlmRequest, LlmResponse } from './types';

/**
 * Thin wrapper around the official Google Gen AI SDK.
 * The API key is handed to the SDK and kept nowhere else.
 */
export class GeminiClient implements LlmClient {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generate(request: LlmRequest): Promise<LlmResponse> {
    const response = await this.ai.models.generateContent({
      model: request.model,
      contents: request.contents,
      config: {
        systemInstruction: request.systemInstruction,
        ...(request.tools.length > 0 && {
          tools: [{ functionDeclarations: request.tools.map((tool) => ({ ...tool })) }],
        }),
      },
    });
    const candidate = response.candidates?.[0];
    return {
      content: candidate?.content ?? null,
      finishReason: candidate?.finishReason ?? null,
      usageMetadata: response.usageMetadata ?? null,
      raw: response,
    };
  }
}
