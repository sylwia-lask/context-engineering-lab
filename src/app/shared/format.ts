const EM_DASH = '—';

/** Formats a token count. `null` (not reported) is shown as a dash, a real 0 as "0". */
export function formatCount(value: number | null | undefined): string {
  return value === null || value === undefined
    ? EM_DASH
    : Math.round(value).toLocaleString('en-US');
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) {
    return EM_DASH;
  }
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-GB');
}

/** 205 minutes becomes "3h 25m". */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h === 0 ? `${m}m` : `${h}h ${String(m).padStart(2, '0')}m`;
}

/** A ratio as a percentage. null is "N/A", never 0%. */
export function formatPercent(ratio: number | null | undefined, digits = 0): string {
  return ratio === null || ratio === undefined ? 'N/A' : `${(ratio * 100).toFixed(digits)}%`;
}

/** USD with enough digits for small per-request amounts. null is "N/A". */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return 'N/A';
  }
  return `$${value < 0.01 ? value.toFixed(5) : value.toFixed(4)}`;
}

/** "12.3 ± 1.1" for repeated runs, just the value for a single run. */
export function formatSpread(
  spread: { readonly mean: number | null; readonly sd: number | null },
  format: (value: number | null) => string,
): string {
  return spread.sd === null ? format(spread.mean) : `${format(spread.mean)} ± ${format(spread.sd)}`;
}
