/**
 * Gemini models offered in the selector. Checked against the official model list
 * (https://ai.google.dev/gemini-api/docs/models). Any other model ID can be typed in.
 * What the app knows about specific models (thinking levels, deprecated settings) lives in
 * agent/model-capabilities.ts, and their list prices in benchmark/pricing.ts.
 */
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

export const MODEL_SUGGESTIONS: readonly string[] = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
];
