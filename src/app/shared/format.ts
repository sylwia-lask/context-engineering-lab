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

export function formatDuration(minutes: number): string {
  return `h m`;
}
