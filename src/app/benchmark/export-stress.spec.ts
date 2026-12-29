import type { Content } from '../agent/types';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { exportDetailedJson, exportDiagnosticNdjson, exportSummaryJson } from './export';
import { createMockModel } from './mock-model';
import { runBenchmark } from './runner';
import { DEFAULT_BENCHMARK_CONFIG, type BenchmarkResult } from './types';

/**
 * The failure that the audit reproduced: four long benchmarks with the large dataset and full
 * history, exported with request snapshots, threw "RangeError: Invalid string length".
 */
describe('large benchmarks export without running out of string length', () => {
  let result: BenchmarkResult;
  const scenario = CONFERENCE_SPEAKER.build('long');

  beforeAll(async () => {
    result = await runBenchmark(
      {
        ...DEFAULT_BENCHMARK_CONFIG,
        length: 'long',
        datasetProfile: 'large',
        repetitions: 4,
        order: 'fixed',
        maxTotalRequests: 5000,
        maxTotalTokens: null,
        strategies: [{ id: 'full-history', settings: {} }],
        keepRequestSnapshots: true,
      },
      {
        client: createMockModel({ turns: scenario.turns, profile: 'large' }),
        sleep: async () => undefined,
      },
    );
  }, 120_000);

  it('ran four complete long conversations', () => {
    expect(result.runs).toHaveLength(4);
    expect(result.runs.every((r) => r.metrics.complete)).toBe(true);
    const requests = result.runs.reduce((n, r) => n + r.requests.length, 0);
    expect(requests).toBeGreaterThan(250);
  });

  it('stores each message once: the snapshots are shared, not copied for every request', () => {
    const run = result.runs[0];
    const sent = run.requests.reduce((n, r) => n + r.requestSnapshot.contents.length, 0);
    const unique = new Set<Content>(
      run.requests.flatMap((r) => r.requestSnapshot.contents as Content[]),
    );
    expect(unique.size).toBeLessThan(sent / 4);
    // The same object is referenced by every request that sent that message.
    expect(run.requests.at(-1)!.requestSnapshot.contents[0]).toBe(
      run.requests[0].requestSnapshot.contents[0],
    );
  });

  it('exports the full diagnostic file with snapshots, in pieces, without a huge string', () => {
    const chunks = exportDiagnosticNdjson(result, { includeSnapshots: true });
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const largestLine = Math.max(...chunks.map((c) => c.length));
    // What the previous format stored: every request with a full copy of its messages.
    const naive = result.runs.reduce(
      (n, r) =>
        n + r.requests.reduce((m, q) => m + JSON.stringify(q.requestSnapshot.contents).length, 0),
      0,
    );
    expect(naive).toBeGreaterThan(100_000_000); // the case that used to fail: well over 100 MB
    expect(total).toBeLessThan(naive / 4);
    expect(total).toBeLessThan(60_000_000);
    expect(largestLine).toBeLessThan(2_000_000);
    // Every line is valid JSON.
    const lines = chunks.map((c) => JSON.parse(c));
    expect(lines[0].kind).toBe('diagnostic');
    expect(lines.filter((l) => l.type === 'request')).toHaveLength(
      result.runs.reduce((n, r) => n + r.requests.length, 0),
    );
  }, 120_000);

  it('keeps the summary and detailed files small', () => {
    expect(exportSummaryJson(result).length).toBeLessThan(2_000_000);
    expect(exportDetailedJson(result).length).toBeLessThan(10_000_000);
  });

  it('the chunks can be joined into a Blob, which is how the browser download works', () => {
    const chunks = exportDiagnosticNdjson(result, { includeSnapshots: true });
    const blob = new Blob(chunks, { type: 'application/x-ndjson' });
    expect(blob.size).toBeGreaterThan(1_000_000);
  });
});
