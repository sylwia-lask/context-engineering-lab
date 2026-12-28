import type { RequestUsage } from './types';

function count(raw: Record<string, unknown>, field: string): number | null {
  const value = raw[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Reads Gemini's usageMetadata. Fields the API did not return become null,
 * so "not reported" stays distinct from a real 0. Nothing is estimated.
 * Returns null when there is no usageMetadata at all.
 */
export function normalizeUsage(usageMetadata: unknown): RequestUsage | null {
  if (typeof usageMetadata !== 'object' || usageMetadata === null) {
    return null;
  }
  const raw = usageMetadata as Record<string, unknown>;
  return {
    promptTokens: count(raw, 'promptTokenCount'),
    cachedTokens: count(raw, 'cachedContentTokenCount'),
    candidatesTokens: count(raw, 'candidatesTokenCount'),
    thoughtsTokens: count(raw, 'thoughtsTokenCount'),
    toolUsePromptTokens: count(raw, 'toolUsePromptTokenCount'),
    totalTokens: count(raw, 'totalTokenCount'),
  };
}
