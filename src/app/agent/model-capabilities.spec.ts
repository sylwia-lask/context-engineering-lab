import { DEFAULT_BENCHMARK_CONFIG } from '../benchmark/types';
import { checkBeforeStart } from '../benchmark/experiment';
import { runBenchmark } from '../benchmark/runner';
import { createMockModel } from '../benchmark/mock-model';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { DEFAULT_MODEL, MODEL_SUGGESTIONS } from '../state/models';
import { GeminiClient } from './gemini-client';
import { capabilitiesFor, checkGeneration, checkGenerationForModels } from './model-capabilities';
import type { LlmRequest } from './types';

describe('Gemini 3.8 Flash as a supported model', () => {
  it('is offered next to the existing models, and the default model is unchanged', () => {
    expect(DEFAULT_MODEL).toBe('gemini-3.5-flash-lite');
    expect(MODEL_SUGGESTIONS).toEqual(
      expect.arrayContaining([
        'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
        'gemini-3.6-flash',
        'gemini-3.8-flash',
      ]),
    );
    expect(DEFAULT_BENCHMARK_CONFIG.model).toBe('gemini-3.5-flash-lite');
  });

  it('records the documented capabilities: structured output, function calling, thinking levels', () => {
    const caps = capabilitiesFor('gemini-3.8-flash')!;
    expect(caps.structuredOutput).toBe(true);
    expect(caps.functionCalling).toBe(true);
    expect(caps.thinkingLevels).toEqual(['LOW', 'MEDIUM', 'HIGH']);
    expect(caps.documentedDefaultThinkingLevel).toBe('medium');
    expect(caps.sourceUrl).toContain('gemini-3.8-flash');
  });

  it('reports the unsupported MINIMAL thinking level instead of changing it', () => {
    const generation = { thinkingLevel: 'MINIMAL' } as const;
    const check = checkGeneration('gemini-3.8-flash', generation);
    expect(check.errors).toHaveLength(1);
    expect(check.errors[0]).toContain('MINIMAL');
    expect(generation.thinkingLevel).toBe('MINIMAL'); // not rewritten
    expect(checkGeneration('gemini-3.8-flash', { thinkingLevel: 'LOW' }).errors).toEqual([]);
    expect(checkGeneration('gemini-3.5-flash-lite', generation).errors).toEqual([]);
    // Custom model IDs are not restricted: the provider decides.
    expect(checkGeneration('my-custom-model', generation)).toEqual({ errors: [], warnings: [] });
  });

  it('warns about documented deprecations but keeps the settings', () => {
    const check = checkGeneration('gemini-3.8-flash', { temperature: 0.2, thinkingBudget: 0 });
    expect(check.errors).toEqual([]);
    expect(check.warnings.join(' ')).toContain('temperature');
    expect(check.warnings.join(' ')).toContain('thinking budget');
  });

  it('validates only the ACTIVE models', () => {
    const generation = { thinkingLevel: 'MINIMAL' } as const;
    expect(checkGenerationForModels(['gemini-3.5-flash-lite'], generation).errors).toEqual([]);
    expect(
      checkGenerationForModels(['gemini-3.5-flash-lite', 'gemini-3.8-flash'], generation).errors,
    ).toHaveLength(1);
    // Without comparison, a model that is configured but inactive is never validated.
    const config = {
      ...DEFAULT_BENCHMARK_CONFIG,
      generation,
      comparisonModels: ['gemini-3.8-flash'],
    };
    expect(checkBeforeStart(config).errors).toEqual([]);
    expect(checkBeforeStart({ ...config, compareModels: true }).errors.join(' ')).toContain(
      'MINIMAL',
    );
  });

  it('refuses to start, without a request, when a setting is incompatible with an active model', async () => {
    const turns = CONFERENCE_SPEAKER.build('long').turns;
    const client = createMockModel({ turns, profile: 'small' });
    await expect(
      runBenchmark(
        {
          ...DEFAULT_BENCHMARK_CONFIG,
          model: 'gemini-3.8-flash',
          generation: { thinkingLevel: 'MINIMAL' },
        },
        { client },
      ),
    ).rejects.toThrow(/does not support the thinking level MINIMAL/);
    expect(client.calls).toBe(0);
  });
});

describe('Gemini 3.8 Flash through the SDK wrapper', () => {
  type Fake = (args: { model: string; config: Record<string, unknown> }) => Promise<unknown>;
  const clientWith = (fake: Fake) => {
    const client = new GeminiClient('fake-key-for-tests');
    (client as unknown as { ai: unknown }).ai = { models: { generateContent: fake } };
    return client;
  };
  const request = (over: Partial<LlmRequest> = {}): LlmRequest => ({
    model: 'gemini-3.8-flash',
    systemInstruction: 's',
    tools: [],
    contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
    ...over,
  });
  const answer = {
    modelVersion: 'gemini-3.8-flash-001',
    candidates: [{ content: { role: 'model', parts: [{ text: '{}' }] }, finishReason: 'STOP' }],
    usageMetadata: {
      promptTokenCount: 10,
      cachedContentTokenCount: 4,
      candidatesTokenCount: 2,
      thoughtsTokenCount: 3,
      totalTokenCount: 15,
    },
  };

  it('sends the requested model ID unchanged and reports the returned model version', async () => {
    let seen = { model: '', config: {} as Record<string, unknown> };
    const client = clientWith(async (args) => {
      seen = args;
      return answer;
    });
    const response = await client.generate(request());
    expect(seen.model).toBe('gemini-3.8-flash');
    expect(response.modelVersion).toBe('gemini-3.8-flash-001');
    expect(response.usageMetadata).toBe(answer.usageMetadata);
  });

  it('sends the thinking level, function declarations and the JSON schema as configured', async () => {
    let config: Record<string, unknown> = {};
    const client = clientWith(async (args) => {
      config = args.config;
      return answer;
    });
    await client.generate(
      request({
        generation: { thinkingLevel: 'HIGH' },
        tools: [{ name: 't', description: 'd', parametersJsonSchema: { type: 'object' } }],
      }),
    );
    expect(config['thinkingConfig']).toEqual({ thinkingLevel: 'HIGH' });
    expect(config['tools']).toBeTruthy();
    expect(config).not.toHaveProperty('temperature');
    await client.generate(request({ responseJsonSchema: { type: 'object' } }));
    expect(config['responseMimeType']).toBe('application/json');
    expect(config['responseJsonSchema']).toEqual({ type: 'object' });
    expect(config).not.toHaveProperty('tools');
  });
});
