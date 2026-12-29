import { REFERENCE_ID, STATELESS_ID } from '../benchmark/types';
import type { Verdict } from '../evaluation/types';

/** One fixed color and marker per strategy, so every chart and table agrees. */
const STYLES: Record<
  string,
  { color: string; marker: 'circle' | 'square' | 'triangle' | 'diamond' | 'cross' | 'ring' }
> = {
  'full-history': { color: '#5eb4ff', marker: 'circle' },
  'sliding-window': { color: '#fb923c', marker: 'square' },
  'tool-pruning': { color: '#f472b6', marker: 'triangle' },
  summarization: { color: '#2dd4bf', marker: 'diamond' },
  'structured-state': { color: '#a78bfa', marker: 'cross' },
  [REFERENCE_ID]: { color: '#9aa6c8', marker: 'ring' },
  [STATELESS_ID]: { color: '#c8b49a', marker: 'ring' },
};

export type Marker = (typeof STYLES)[string]['marker'];

/** A configuration that differs from the defaults (the id contains #) is drawn lighter, with its own marker. */
const VARIANT_STYLES: Record<string, { color: string; marker: Marker }> = {
  'structured-state': { color: '#d8b4fe', marker: 'diamond' },
};

export function strategyStyle(id: string) {
  const exact = STYLES[id];
  if (exact) {
    return exact;
  }
  const base = id.split('#')[0];
  if (id.includes('#') && STYLES[base]) {
    return VARIANT_STYLES[base] ?? { color: '#e8ecf8', marker: 'square' as Marker };
  }
  return { color: '#e8ecf8', marker: 'circle' as Marker };
}

/** Text, symbol and color for each outcome. The text is always shown, so color is never the only signal. */
export const VERDICTS: Record<Verdict | 'skipped', { label: string; symbol: string; css: string }> =
  {
    correct: { label: 'Correct', symbol: '✓', css: 'v-correct' },
    suboptimal: { label: 'Suboptimal', symbol: '≈', css: 'v-suboptimal' },
    'constraint-violation': { label: 'Constraint violation', symbol: '✕', css: 'v-violation' },
    'missing-selection': { label: 'Missing answer', symbol: '∅', css: 'v-missing' },
    'invalid-selection': { label: 'Invalid selection', symbol: '?', css: 'v-invalid' },
    'infrastructure-error': { label: 'Infrastructure error', symbol: '!', css: 'v-error' },
    'model-failure': { label: 'Model failure', symbol: '✕', css: 'v-violation' },
    'not-scored': { label: 'Not scored', symbol: '–', css: 'v-none' },
    skipped: { label: 'Not run', symbol: '·', css: 'v-none' },
  };
