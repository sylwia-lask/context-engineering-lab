import type { LlmClient } from '../agent/types';
import { STRATEGY_DEFINITIONS } from '../agent/strategies';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { CONTROLLED_CONTEXT } from '../scenarios/controlled-context';
import { summarizeStrategies, splitReference } from './aggregate';
import { estimateBenchmark } from './estimate';
import {
  exportSummaryJson,
  exportDetailedJson,
  exportDiagnosticNdjson,
  exportRunsCsv,
  exportStrategiesCsv,
  exportTurnsCsv,
} from './export';
import { createMockModel, type MockModelOptions } from './mock-model';
import { PRICING_PRESETS } from './pricing';
import { planRuns, retryDelayMs, runBenchmark, type RunnerDeps } from './runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  REFERENCE_ID,
  type BenchmarkConfig,
  type BenchmarkResult,
} from './types';
import { summarizeRequests } from './usage-totals';

const FAKE_KEY = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12';
const ALL_STRATEGIES = [
  ...STRATEGY_DEFINITIONS.map((d) => ({ id: d.id, settings: {} })),
  { id: REFERENCE_ID, settings: {} },
];

describe('planning and estimates', () => {
  const base: BenchmarkConfig = {
    ...DEFAULT_BENCHMARK_CONFIG,
    strategies: ALL_STRATEGIES,
    repetitions: 3,
  };

  it('covers every strategy in every repetition, in a reproducible random order', () => {
    const a = planRuns({ ...base, order: 'random', seed: 7 });
    const b = planRuns({ ...base, order: 'random', seed: 7 });
    expect(a).toEqual(b);
    expect(a).toHaveLength(18);
    for (let rep = 1; rep <= 3; rep++) {
      expect(
        a
          .filter((p) => p.repetition === rep)
          .map((p) => p.selection.id)
          .sort(),
      ).toEqual(ALL_STRATEGIES.map((s) => s.id).sort());
    }
    expect(a.map((p) => p.runIndex)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect(
      planRuns({ ...base, order: 'fixed' })
        .slice(0, 6)
        .map((p) => p.selection.id),
    ).toEqual(ALL_STRATEGIES.map((s) => s.id));
  });

  it('estimates turns and the maximum number of requests including overhead', () => {
    const one = estimateBenchmark({ ...DEFAULT_BENCHMARK_CONFIG });
    expect(one).toMatchObject({ runs: 1, conversationTurns: 5, minRequests: 5, maxRequests: 40 });
    const structured = estimateBenchmark({
      ...DEFAULT_BENCHMARK_CONFIG,
      strategies: [{ id: 'structured-state', settings: {} }],
    });
    expect(structured.maxRequests).toBe(5 * 9);
    expect(structured.minRequests).toBe(10);
    const reference = estimateBenchmark({
      ...DEFAULT_BENCHMARK_CONFIG,
      strategies: [{ id: REFERENCE_ID, settings: {} }],
    });
    expect(reference.conversationTurns).toBe(5);
    expect(
      estimateBenchmark({ ...DEFAULT_BENCHMARK_CONFIG, maxRetriesPerTurn: 2 })
        .maxRequestsWithRetries,
    ).toBe(120);
  });

  it('computes retry delays from hints or exponential backoff', () => {
    expect(retryDelayMs('quota. Please retry in 12.5s.', 1, 2000)).toBe(12500);
    expect(retryDelayMs('boom', 1, 2000)).toBe(2000);
    expect(retryDelayMs('boom', 3, 2000)).toBe(8000);
    expect(retryDelayMs('boom', 20, 2000)).toBe(60000);
  });
});

// ---------------------------------------------------------------------------------------------
// End to end: the whole pipeline with a deterministic mock model.
// ---------------------------------------------------------------------------------------------

const SHORT = CONFERENCE_SPEAKER.build('short');
const instant: Pick<RunnerDeps, 'sleep' | 'backoffBaseMs'> = {
  sleep: async () => undefined,
  backoffBaseMs: 0,
};

function mock(over: Partial<MockModelOptions> = {}) {
  return createMockModel({
    turns: CONFERENCE_SPEAKER.build('long').turns,
    referencePrompts: SHORT.referencePrompts,
    profile: 'small',
    ...over,
  });
}

function run(
  config: Partial<BenchmarkConfig>,
  model: LlmClient = mock(),
  deps: Partial<RunnerDeps> = {},
) {
  return runBenchmark(
    { ...DEFAULT_BENCHMARK_CONFIG, strategies: ALL_STRATEGIES, order: 'fixed', ...config },
    {
      client: model,
      getSecrets: () => [FAKE_KEY],
      ...instant,
      ...deps,
    },
  );
}

const runOf = (result: BenchmarkResult, id: string, rep = 1) =>
  result.runs.find((r) => r.strategyId === id && r.repetition === rep)!;

describe('benchmark smoke test (mock model, all strategies)', () => {
  let result: BenchmarkResult;
  beforeAll(async () => {
    result = await run({ pricing: PRICING_PRESETS[0].config });
  });

  it('runs every strategy and the reference condition to completion', () => {
    expect(result.status).toBe('completed');
    expect(result.runs.map((r) => r.strategyId)).toEqual(ALL_STRATEGIES.map((s) => s.id));
    expect(result.runs.every((r) => r.status === 'completed')).toBe(true);
    expect(result.runs.every((r) => r.turns.length === 5)).toBe(true);
    expect(result.executionOrder).toHaveLength(6);
  });

  it('scores every scored turn deterministically and finds all correct for a perfect model', () => {
    for (const r of result.runs) {
      expect(r.metrics.evaluatedDecisions, r.strategyId).toBe(5);
      expect(r.metrics.complete).toBe(true);
      expect(r.metrics.correctDecisions, r.strategyId).toBe(5);
      expect(r.metrics.decisionAccuracy).toBe(1);
      expect(r.metrics.endToEndSuccess).toBe(1);
      expect(r.turns.every((t) => t.evaluation?.verdict === 'correct')).toBe(true);
    }
  });

  it('records overhead requests and includes them in the strategy totals', () => {
    const summarization = runOf(result, 'summarization');
    expect(summarization.metrics.requestsByPurpose.summarization).toBe(1);
    const structured = runOf(result, 'structured-state');
    expect(structured.metrics.requestsByPurpose['state-extraction']).toBe(5);
    const mainTokens = summarizeRequests(
      structured.requests.filter((r) => r.purpose === 'main'),
    ).inputTokens!;
    expect(structured.metrics.inputTokens!).toBeGreaterThan(mainTokens);
    expect(structured.metrics.inputTokens).toBe(summarizeRequests(structured.requests).inputTokens);
    expect(runOf(result, 'full-history').metrics.requestsByPurpose.summarization).toBe(0);
  });

  it('shows the effect of each strategy on prompt size', () => {
    const latest = (id: string) => runOf(result, id).metrics.latestPromptTokens!;
    expect(latest('structured-state')).toBeLessThan(latest('full-history'));
    expect(latest('sliding-window')).toBeLessThan(latest('full-history'));
    expect(latest('tool-pruning')).toBeLessThan(latest('full-history'));
  });

  it('tracks the structured state and compares it with the expected constraints outside the agent', () => {
    const structured = runOf(result, 'structured-state');
    expect(structured.turns.every((t) => t.stateMismatches !== null)).toBe(true);
    expect(structured.turns.every((t) => t.stateMismatches!.length === 0)).toBe(true);
    expect(structured.turns[4].strategyState?.structuredState).toMatchObject({
      cabinClass: 'business',
      requiredLayoverAirport: 'CDG',
    });
    expect(runOf(result, 'summarization').turns[4].strategyState?.summary).toContain('Summary');
  });

  it('keeps the reference condition apart, with a fresh session per scored turn', () => {
    const reference = runOf(result, REFERENCE_ID);
    expect(reference.isReference).toBe(true);
    expect(new Set(reference.sessionIds).size).toBe(5);
    const { strategies, reference: ref } = splitReference(summarizeStrategies(result));
    expect(strategies.map((s) => s.strategyId)).not.toContain(REFERENCE_ID);
    expect(ref.map((s) => s.strategyId)).toEqual([REFERENCE_ID]);
    // Each reference request contains one user message: the standalone prompt, no history.
    const firstRequests = reference.requests.filter((r) => r.requestId.endsWith('-req-1'));
    expect(firstRequests).toHaveLength(5);
    expect(firstRequests.every((r) => r.requestSnapshot.contents.length === 1)).toBe(true);
    expect(JSON.stringify(reference.requests[0].requestSnapshot.contents)).toContain(
      'Requirements:',
    );
  });

  it('never sends ground truth to the agent', () => {
    const forbidden =
      /expectedFlightIds|expectedConstraints|expected_flight|"scored"|objectiveSatisfied|verdict|benchmark/i;
    const expectedIds = SHORT.turns.flatMap((t) => t.expectedFlightIds ?? []);
    for (const r of result.runs) {
      for (const req of r.requests.filter((q) => q.purpose === 'main')) {
        const snapshot = JSON.stringify(req.requestSnapshot);
        expect(snapshot).not.toMatch(forbidden);
        // User-authored text (as opposed to tool results) never contains an expected flight ID.
        const typed = req.requestSnapshot.contents
          .filter((c) => c.role === 'user')
          .flatMap((c) => (c.parts ?? []).map((p) => p.text ?? ''))
          .join(' ');
        for (const id of expectedIds) {
          expect(typed).not.toContain(id);
        }
      }
    }
  });

  it('estimates cost and cost per correct decision when pricing is configured', () => {
    for (const r of result.runs) {
      expect(r.metrics.cost.usd).toBeGreaterThan(0);
      expect(r.metrics.costPerCorrectDecisionUsd).toBeCloseTo(r.metrics.cost.usd! / 5, 12);
      expect(r.metrics.tokensPerCorrectDecision).toBeCloseTo(r.metrics.totalTokens! / 5, 6);
    }
  });

  it('reports cache usage as the provider returned it and leaves it null when not reported', async () => {
    const fh = runOf(result, 'full-history').metrics;
    expect(fh.cachedTokens).toBeGreaterThan(0);
    expect(fh.reportedCachedRatio).toBeGreaterThan(0);
    // The mock omits the field on the first request of a run, so coverage is high but not complete.
    expect(fh.cacheMetadataCoverage).toBeLessThan(1);
    expect(fh.inputTokensWithoutCacheMetadata).toBeGreaterThan(0);
    const silent = await run(
      { strategies: [{ id: 'full-history', settings: {} }] },
      mock({ reportCache: false }),
    );
    expect(silent.runs[0].metrics.reportedCachedRatio).toBeNull();
    expect(silent.runs[0].metrics.cachedTokens).toBeNull();
    expect(silent.runs[0].metrics.cacheMetadataCoverage).toBe(0);
  });

  it('exports the summary, detailed and diagnostic files with their provenance, and no secrets', () => {
    const summary = JSON.parse(exportSummaryJson(result, { secrets: [FAKE_KEY] }));
    expect(summary.kind).toBe('summary');
    expect(summary.runs).toHaveLength(6);
    expect(summary.strategies).toHaveLength(6);
    expect(summary.versions.datasetVersion).toBe('3.0.0');
    expect(summary.versions.datasetFingerprint).toMatch(/^h53:/);
    expect(summary.config.seed).toBe(1);
    expect(summary.config.model).toBe('gemini-3.5-flash-lite');
    expect(summary.provenance).toMatchObject({
      appVersion: expect.any(String),
      exportSchemaVersion: 3,
      systemPrompt: { variant: 'default', version: '2.0.0' },
      toolDeclarations: { version: expect.any(String), hash: expect.stringMatching(/^h53:/) },
      searchOrder: { policy: 'seeded-shuffle', baseSeed: 1 },
    });
    expect(summary.provenance.cacheInterpretation).toContain('not a cold provider cache');
    expect(summary.includesRequestSnapshots).toBe(false);
    expect(summary.orderBalance).toBeDefined();
    expect(summary.runs[0]).not.toHaveProperty('turns');
    expect(summary.runs[0]).not.toHaveProperty('requests');

    const detailed = JSON.parse(exportDetailedJson(result));
    expect(detailed.runs[0].turns).toHaveLength(5);
    expect(detailed.runs[0]).not.toHaveProperty('requests');
    expect(detailed.runs[0].turns[0].selectionDiagnostics).toBeDefined();

    const lines = exportDiagnosticNdjson(result).map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ kind: 'diagnostic', includesRequestSnapshots: false });
    const requests = lines.filter((l) => l.type === 'request');
    expect(requests.length).toBeGreaterThan(30);
    expect(requests[0]).not.toHaveProperty('requestSnapshot');
    expect(requests[0].purpose).toBeDefined();
    expect(lines.filter((l) => l.type === 'content')).toHaveLength(0);

    const runsCsv = exportRunsCsv(result).trim().split('\n');
    expect(runsCsv).toHaveLength(7);
    expect(runsCsv[0].split(',')).toEqual(
      expect.arrayContaining([
        'strategy_id',
        'dataset_version',
        'dataset_fingerprint',
        'system_prompt_hash',
        'tool_declarations_hash',
        'decision_accuracy',
        'completion_rate',
        'end_to_end_success',
        'complete',
        'input_tokens',
        'reported_cached_input_ratio',
        'cache_metadata_coverage',
        'conditional_cached_ratio',
        'randomization_seed',
        'position_in_repetition',
      ]),
    );
    expect(exportTurnsCsv(result).trim().split('\n')).toHaveLength(1 + 6 * 5);
    expect(exportStrategiesCsv(result).trim().split('\n')).toHaveLength(7);
  });
});

describe('export sanitization and format', () => {
  async function tainted(): Promise<BenchmarkResult> {
    const leaky = await run({ strategies: [{ id: 'full-history', settings: {} }] }, mock(), {
      getSecrets: () => [FAKE_KEY],
    });
    return {
      ...leaky,
      notes: [`note with key ${FAKE_KEY}`],
      runs: leaky.runs.map((r) => ({
        ...r,
        error: `failed for ${FAKE_KEY}`,
        requests: r.requests.map((q) => ({
          ...q,
          requestSnapshot: {
            ...q.requestSnapshot,
            config: {
              ...q.requestSnapshot.config,
              apiKey: FAKE_KEY,
              headers: { authorization: `Bearer ${FAKE_KEY}` },
            },
          },
        })) as unknown as typeof r.requests,
      })),
    };
  }

  it('removes API keys and credential fields from every export level', async () => {
    const result = await tainted();
    const all = [
      exportSummaryJson(result, { secrets: [FAKE_KEY] }),
      exportDetailedJson(result, { secrets: [FAKE_KEY] }),
      exportDiagnosticNdjson(result, { secrets: [FAKE_KEY] }).join(''),
      exportDiagnosticNdjson(result, { secrets: [FAKE_KEY], includeSnapshots: true }).join(''),
    ];
    for (const text of all) {
      expect(text).not.toContain(FAKE_KEY);
      expect(text).not.toMatch(/AIza[0-9A-Za-z_-]{30,}/);
      expect(text.toLowerCase()).not.toContain('"authorization"');
      expect(text.toLowerCase()).not.toContain('"apikey"');
    }
    expect(all[3]).toContain('contentIds');
    expect(exportRunsCsv(result)).not.toContain(FAKE_KEY.slice(0, 12) + 'XXXX');
  });

  it('stores every message once per run and lets each request be rebuilt from its IDs', async () => {
    const result = await run(
      { strategies: [{ id: 'full-history', settings: {} }], length: 'medium' },
      mock(),
    );
    const lines = exportDiagnosticNdjson(result, { includeSnapshots: true }).map((l) =>
      JSON.parse(l),
    );
    const contents = new Map(
      lines.filter((l) => l.type === 'content').map((l) => [l.id, l.content]),
    );
    const requests = lines.filter((l) => l.type === 'request' && l.purpose === 'main');
    const sent = requests.reduce((n, r) => n + r.requestSnapshot.contentIds.length, 0);
    expect(contents.size).toBeLessThan(sent / 3); // far fewer stored messages than messages sent
    // Rebuilding a request from the table gives exactly what the live record holds.
    const live = result.runs[0].requests.filter((r) => r.purpose === 'main');
    requests.forEach((r, i) => {
      const rebuilt = r.requestSnapshot.contentIds.map((id: number) => contents.get(id));
      expect(rebuilt).toEqual(JSON.parse(JSON.stringify(live[i].requestSnapshot.contents)));
    });
  });

  it('does not drop message content that merely has a credential-like field name', async () => {
    const base = await run({ strategies: [{ id: 'full-history', settings: {} }] }, mock());
    const requests = base.runs[0].requests.map((q, i) =>
      i === 0
        ? {
            ...q,
            requestSnapshot: {
              ...q.requestSnapshot,
              contents: [
                { role: 'user', parts: [{ text: 'hello' }], password: 'a-field-in-model-data' },
              ],
            },
          }
        : q,
    ) as unknown as (typeof base.runs)[0]['requests'];
    const result: BenchmarkResult = { ...base, runs: [{ ...base.runs[0], requests }] };
    const text = exportDiagnosticNdjson(result, { includeSnapshots: true }).join('');
    // Message data keeps its fields. Only key-shaped strings and the loaded key are removed from it.
    expect(text).toContain('a-field-in-model-data');
    expect(text).not.toContain(FAKE_KEY);
  });

  it('records whether cancellation was requested and that an aborted request may have been processed', async () => {
    const controller = new AbortController();
    const base = mock();
    let n = 0;
    const client = {
      async generate(request: Parameters<typeof base.generate>[0]) {
        n++;
        if (n === 3) {
          controller.abort();
          throw Object.assign(new Error('The request was cancelled while in flight.'), {
            failureKind: 'cancelled' as const,
          });
        }
        return base.generate(request);
      },
    };
    const result = await run({}, client, { signal: controller.signal });
    expect(result.status).toBe('cancelled');
    expect(result.cancellation.requested).toBe(true);
    expect(result.cancellation.note).toContain('may already have processed');
    const failed = result.runs[0].requests.find((r) => r.status === 'error')!;
    expect(failed).toMatchObject({ failureKind: 'cancelled', providerMayHaveProcessed: true });
    const uncancelled = await run({}, mock());
    expect(uncancelled.cancellation).toMatchObject({
      requested: false,
      requestsAbortedInFlight: 0,
    });
    expect(JSON.parse(exportSummaryJson(result)).cancellation.requested).toBe(true);
  });
  it('protects CSV cells against spreadsheet formulas', async () => {
    const result = await run({ strategies: [{ id: 'full-history', settings: {} }] }, mock());
    const hostile: BenchmarkResult = {
      ...result,
      runs: result.runs.map((r) => ({
        ...r,
        error: '=HYPERLINK("http://evil","x")',
        strategyName: '@cmd',
      })),
    };
    const csv = exportRunsCsv(hostile);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csv).toContain(`'@cmd`);
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
    // Numbers and booleans are not touched, including negative numbers.
    expect(csv).toMatch(/,true,/);
  });
});
describe('benchmark behavior', () => {
  const only = (id: string, settings = {}) => [{ id, settings }];

  it('does not let a stale selection count: a turn without a new selectFlight call fails', async () => {
    const result = await run(
      { strategies: only('full-history') },
      mock({
        choose: (turn) =>
          turn.id === 't02-financial-reality' ? null : (turn.expectedFlightIds?.[0] ?? null),
      }),
    );
    const turns = result.runs[0].turns;
    expect(turns[0].evaluation?.verdict).toBe('correct');
    // The agent still has turn 1's selection, but it made no selection during turn 2.
    expect(turns[1].evaluation).toMatchObject({
      verdict: 'missing-selection',
      selectionMadeThisTurn: false,
      passed: false,
    });
    expect(result.runs[0].metrics.decisionAccuracy).toBeCloseTo(0.8);
  });

  it('separates wrong decisions: suboptimal, constraint violation and invalid selection', async () => {
    const wrong: Record<string, string> = {
      't01-paris-lunch': 'F03-2027-06-12', // correct
      't02-financial-reality': 'F07-2027-06-12', // eligible, but not the cheapest
      't03-networking': 'F08-2027-06-12', // Vienna layover is too short
      't04-change-of-heart': 'F99-2027-06-12', // does not exist
      't05-corporate-sponsorship': 'F12-2027-06-12', // layover 4h35 instead of 5h
    };
    const result = await run(
      { strategies: only('full-history') },
      mock({ choose: (turn) => wrong[turn.id] }),
    );
    expect(result.runs[0].turns.map((t) => t.evaluation?.verdict)).toEqual([
      'correct',
      'suboptimal',
      'constraint-violation',
      'invalid-selection',
      'constraint-violation',
    ]);
    expect(result.runs[0].turns[4].evaluation?.violatedConstraints).toEqual([
      'minimumLayoverMinutes',
    ]);
    expect(result.runs[0].metrics.verdictCounts).toEqual({
      correct: 1,
      suboptimal: 1,
      'constraint-violation': 2,
      'invalid-selection': 1,
    });
  });

  it('retries API failures, records them, and keeps infrastructure errors apart from wrong answers', async () => {
    const rateLimit = new Error('429 RESOURCE_EXHAUSTED. Please retry in 3s.');
    const waits: number[] = [];
    const result = await run(
      { strategies: only('full-history'), maxRetriesPerTurn: 2 },
      mock({ failOnRequest: (n) => (n === 2 ? rateLimit : undefined) }),
      { sleep: async (ms) => void waits.push(ms) },
    );
    const r = result.runs[0];
    expect(r.status).toBe('completed');
    expect(r.retries).toHaveLength(1);
    expect(r.retries[0]).toMatchObject({ turnId: 't01-paris-lunch', attempt: 1, waitedMs: 3000 });
    expect(waits).toEqual([3000]);
    expect(r.turns[0].attempts).toBe(2);
    expect(r.turns[0].attemptTurnIds).toEqual(['turn-1', 'turn-2']);
    // The failed attempt is kept and flagged. Its request counts as a failed request.
    expect(r.metrics.failedRequests).toBe(1);
    expect(r.turns[0].evaluation?.verdict).toBe('correct');
  });

  it('stops a run that keeps failing, reports it as infrastructure error and carries on with the next run', async () => {
    const down = new Error('503 UNAVAILABLE');
    const result = await run(
      { strategies: [...only('full-history'), ...only('tool-pruning')], maxRetriesPerTurn: 1 },
      mock({ failOnRequest: (n) => (n <= 2 ? down : undefined) }),
    );
    const [first, second] = result.runs;
    expect(first.status).toBe('failed');
    expect(first.turns[0]).toMatchObject({ status: 'failed', attempts: 2 });
    expect(first.turns[0].evaluation?.verdict).toBe('infrastructure-error');
    expect(first.turns.slice(1).every((t) => t.status === 'skipped')).toBe(true);
    expect(first.failureKind).toBe('api-error');
    expect(first.metrics).toMatchObject({
      infrastructureErrors: 1,
      plannedDecisions: 5,
      evaluatedDecisions: 0,
      unavailableDecisions: 5,
      decisionAccuracy: null,
      completionRate: 0,
      endToEndSuccess: 0,
      complete: false,
    });
    expect(second.status).toBe('completed');
    expect(result.status).toBe('completed');
    expect(summarizeStrategies(result)[0].incompleteRuns).toBe(1);
  });

  it('can be cancelled and keeps partial results', async () => {
    const controller = new AbortController();
    let turnsDone = 0;
    const result = await run({ strategies: ALL_STRATEGIES.slice(0, 3) }, mock(), {
      signal: controller.signal,
      onUpdate: (_, progress) => {
        if (progress.turnIndex === 2 && ++turnsDone === 1) {
          controller.abort();
        }
      },
    });
    expect(result.status).toBe('cancelled');
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0].status).toBe('cancelled');
    expect(result.runs[0].turns.filter((t) => t.status === 'completed')).toHaveLength(2);
    expect(
      result.runs[0].turns
        .slice(2)
        .every((t) => t.status === 'cancelled' || t.status === 'skipped'),
    ).toBe(true);
    expect(result.notes.join(' ')).toContain('never started');
    expect(result.runs[0].metrics.requests).toBeGreaterThan(0);
  });

  it('enforces the maximum total request count and never sends beyond it', async () => {
    const model = mock();
    const result = await run({ strategies: only('full-history'), maxTotalRequests: 4 }, model);
    expect(model.calls).toBe(4);
    expect(result.totalRequestsMade).toBe(4);
    expect(result.status).toBe('budget-exceeded');
    expect(result.runs[0].status).toBe('budget-exceeded');
  });

  it('can drop bulky snapshots to save memory while keeping every metric', async () => {
    const kept = await run({ strategies: only('full-history') });
    const light = await run({ strategies: only('full-history'), keepRequestSnapshots: false });
    const requests = light.runs[0].requests;
    expect(
      requests.every((r) => r.requestSnapshot.contents.length === 0 && r.responseSnapshot === null),
    ).toBe(true);
    expect(requests.some((r) => r.toolExecutions.some((e) => e.name === 'searchFlights'))).toBe(
      true,
    );
    expect(JSON.stringify(requests)).not.toContain('"flights"');
    expect(light.runs[0].metrics.inputTokens).toBe(kept.runs[0].metrics.inputTokens);
    expect(light.runs[0].metrics.searchFlightsCalls).toBe(kept.runs[0].metrics.searchFlightsCalls);
    expect(light.runs[0].turns.map((t) => t.evaluation?.verdict)).toEqual(
      kept.runs[0].turns.map((t) => t.evaluation?.verdict),
    );
  });

  it('starts every repetition with a fresh agent and fresh strategy state', async () => {
    const result = await run({ strategies: only('summarization'), repetitions: 2 });
    const [a, b] = result.runs;
    expect(a.sessionIds[0]).not.toBe(b.sessionIds[0]);
    const firstRequest = b.requests[0];
    expect(firstRequest.requestId).toBe('turn-1-req-1');
    expect(firstRequest.requestSnapshot.contents).toHaveLength(1);
    expect(JSON.stringify(firstRequest.requestSnapshot.contents)).not.toContain(
      'Summary of the earlier',
    );
    expect(b.turns[0].strategyState?.summary).toBeNull();
    expect(a.metrics.requestsByPurpose.summarization).toBe(1);
    expect(b.metrics.requestsByPurpose.summarization).toBe(1);
    expect(result.runs.map((r) => r.repetition)).toEqual([1, 2]);
  });

  it('keeps intentional delays out of measured durations', async () => {
    const waits: number[] = [];
    const result = await run(
      {
        strategies: only('full-history'),
        delayBetweenTurnsMs: 5000,
        delayBetweenRunsMs: 9000,
        repetitions: 2,
      },
      mock(),
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(waits.filter((w) => w === 5000)).toHaveLength(8); // four gaps in each of two runs
    expect(waits.filter((w) => w === 9000)).toHaveLength(1);
    expect(result.runs.every((r) => r.metrics.endToEndMs < 5000)).toBe(true);
    expect(result.runs.flatMap((r) => r.turns).every((t) => t.durationMs < 5000)).toBe(true);
  });

  it('puts injected context before the controlled decision, marked as injected', async () => {
    const scenario = CONTROLLED_CONTEXT.build('medium');
    const turns = scenario.turns;
    const result = await runBenchmark(
      {
        ...DEFAULT_BENCHMARK_CONFIG,
        scenarioId: 'controlled-context',
        length: 'medium',
        strategies: [...only('full-history'), ...only('sliding-window'), ...only('summarization')],
      },
      { client: createMockModel({ turns, profile: 'small' }), ...instant },
    );
    for (const r of result.runs) {
      expect(r.injectedTurns).toBe(8);
      expect(r.turns[0].evaluation?.verdict).toBe('correct');
    }
    const full = runOf(result, 'full-history').requests[0].requestSnapshot.contents;
    const windowed = runOf(result, 'sliding-window').requests[0].requestSnapshot.contents;
    expect(full.length).toBeGreaterThan(windowed.length);
    expect(windowed).toHaveLength(4 + 2 + 1); // two injected turns (a search and a chat) plus the decision
    expect(runOf(result, 'summarization').metrics.requestsByPurpose.summarization).toBe(1);
  });
});
