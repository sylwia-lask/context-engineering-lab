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
  'hybrid-full-history': { color: '#facc15', marker: 'diamond' },
  'hybrid-incremental-state': { color: '#4ade80', marker: 'triangle' },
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

const MARKERS: readonly Marker[] = ['circle', 'square', 'triangle', 'diamond', 'cross', 'ring'];

/** Lightens a #rrggbb color toward white. `amount` is 0 to 1. */
function lighten(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  const channel = (shift: number) => mix((n >> shift) & 255);
  return `#${[16, 8, 0].map((s) => channel(s).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The style of one experimental cell. The condition decides the base color. A second model gets a
 * lighter color and another marker, so the same condition under two models is never drawn twice alike.
 * The first model keeps the exact style the condition has in a single-model benchmark.
 */
export function cellStyle(configId: string, modelIndex: number) {
  const base = strategyStyle(configId);
  if (modelIndex <= 0) {
    return base;
  }
  return {
    color: lighten(base.color, Math.min(0.65, 0.3 * modelIndex)),
    marker: MARKERS[(MARKERS.indexOf(base.marker) + modelIndex) % MARKERS.length],
  };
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
