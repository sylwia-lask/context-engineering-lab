import { RequestAborted, failureKindOf } from './failures';
import { GeminiClient } from './gemini-client';
import type { LlmRequest } from './types';

/** The SDK is replaced by a fake. No network request is made. */
type Fake = (args: {
  model: string;
  contents: unknown;
  config: Record<string, unknown>;
}) => Promise<unknown>;

function clientWith(fake: Fake): GeminiClient {
  const client = new GeminiClient('fake-key-for-tests');
  (client as unknown as { ai: unknown }).ai = { models: { generateContent: fake } };
  return client;
}

const request = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  model: 'gemini-3.5-flash-lite',
  systemInstruction: 's',
  tools: [],
  contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
  ...over,
});

const answer = {
  candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 4, cachedContentTokenCount: 0, totalTokenCount: 6 },
};

describe('GeminiClient', () => {
  it('sends only the settings that were configured: provider defaults stay defaults', async () => {
    let seen: Record<string, unknown> = {};
    const client = clientWith(async (args) => {
      seen = args.config;
      return answer;
    });
    await client.generate(request());
    expect(seen).not.toHaveProperty('temperature');
    expect(seen).not.toHaveProperty('seed');
    expect(seen).not.toHaveProperty('thinkingConfig');
    await client.generate(request({ generation: { temperature: 0.7, thinkingLevel: 'LOW' } }));
    expect(seen['temperature']).toBe(0.7);
    expect(seen['thinkingConfig']).toEqual({ thinkingLevel: 'LOW' });
    expect(seen).not.toHaveProperty('seed');
    await client.generate(request({ generation: { thinkingBudget: 0 } }));
    expect(seen['thinkingConfig']).toEqual({ thinkingBudget: 0 });
  });

  it('returns the raw usageMetadata exactly as the API did, including an explicit zero', async () => {
    const client = clientWith(async () => answer);
    const response = await client.generate(request());
    expect(response.usageMetadata).toBe(answer.usageMetadata);
    expect(response.content?.parts?.[0].text).toBe('ok');
  });

  it('passes an abort signal to the SDK and fails with a cancelled kind when it fires in flight', async () => {
    const controller = new AbortController();
    const client = clientWith(
      (args) =>
        new Promise((_resolve, reject) => {
          const signal = args.config['abortSignal'] as AbortSignal;
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = client.generate(request({ abortSignal: controller.signal }));
    controller.abort();
    const error = await pending.catch((e) => e);
    expect(error).toBeInstanceOf(RequestAborted);
    expect(failureKindOf(error)).toBe('cancelled');
  });

  it('does not send a request that was cancelled before it started', async () => {
    let calls = 0;
    const client = clientWith(async () => {
      calls++;
      return answer;
    });
    const controller = new AbortController();
    controller.abort();
    const error = await client
      .generate(request({ abortSignal: controller.signal }))
      .catch((e) => e);
    expect(failureKindOf(error)).toBe('cancelled');
    expect(calls).toBe(0);
  });

  it('times out a request that never answers, and says so', async () => {
    const client = clientWith(
      (args) =>
        new Promise((_resolve, reject) => {
          (args.config['abortSignal'] as AbortSignal).addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    const error = await client.generate(request({ timeoutMs: 20 })).catch((e) => e);
    expect(failureKindOf(error)).toBe('timeout');
    expect((error as Error).message).toContain('timed out after 20 ms');
  });

  it('passes other provider errors through untouched', async () => {
    const client = clientWith(async () => {
      throw new Error('429 RESOURCE_EXHAUSTED');
    });
    await expect(client.generate(request())).rejects.toThrow('429 RESOURCE_EXHAUSTED');
  });
});
