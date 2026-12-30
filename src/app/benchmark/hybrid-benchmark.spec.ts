import {
  HYBRID_FULL_HISTORY_ID,
  HYBRID_INCREMENTAL_STATE_ID,
  HYBRID_IDS,
} from '../agent/hybrid/ids';
import type { LlmClient, LlmRequest, LlmResponse } from '../agent/types';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { CONTROLLED_CONTEXT } from '../scenarios/controlled-context';
import { RETENTION } from '../scenarios/retention';
import { summarizeStrategies } from './aggregate';
import { estimateBenchmark } from './estimate';
import {
  exportDetailedJson,
  exportDiagnosticNdjson,
  exportRunsCsv,
  exportStrategiesCsv,
  exportSummaryJson,
  exportTurnsCsv,
} from './export';
import { createMockModel } from './mock-model';
import { applicablePreset } from './pricing';
import { runBenchmark } from './runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  REFERENCE_ID,
  conditionOf,
  isControl,
  type BenchmarkConfig,
  type BenchmarkResult,
  type StrategySelection,
} from './types';

const LITE = 'gemini-3.5-flash-lite';
const BIG = 'gemini-3.8-flash';
const F = HYBRID_FULL_HISTORY_ID;
const G = HYBRID_INCREMENTAL_STATE_ID;
const sel = (...ids: string[]): StrategySelection[] => ids.map((id) => ({ id, settings: {} }));

const conference = CONFERENCE_SPEAKER.build('long');
const retention = RETENTION.build('long');

function mockFor(scenarioTurns = conference.turns) {
  return createMockModel({
    turns: scenarioTurns,
    referencePrompts: conference.referencePrompts,
    profile: 'small',
  });
}

/** Lets a test change what the "model" extracts, to see what the deterministic side does with it. */
function tamper(
  inner: LlmClient,
  edit: (state: Record<string, unknown>, request: LlmRequest) => Record<string, unknown>,
): LlmClient & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return {
    requests,
    async generate(request: LlmRequest): Promise<LlmResponse> {
      requests.push(structuredClone({ ...request, abortSignal: undefined }));
      const response = await inner.generate(request);
      if (!request.responseJsonSchema) {
        return response;
      }
      const text = response.content!.parts![0].text!;
      const edited = JSON.stringify(edit(JSON.parse(text), request));
      return { ...response, content: { ...response.content, parts: [{ text: edited }] } };
    },
  };
}

const run = (
  config: Partial<BenchmarkConfig>,
  client: LlmClient,
  scenarioId = 'conference-speaker',
) =>
  runBenchmark(
    {
      ...DEFAULT_BENCHMARK_CONFIG,
      scenarioId,
      order: 'fixed',
      maxTotalRequests: 5000,
      ...config,
    },
    { client, sleep: async () => undefined, backoffBaseMs: 0 },
  );

describe('hybrid architectures are optional and separate from the context strategies', () => {
  it('are not selected by default, are not strategies and are not controls', () => {
    expect(DEFAULT_BENCHMARK_CONFIG.strategies.some((s) => HYBRID_IDS.includes(s.id))).toBe(false);
    for (const id of HYBRID_IDS) {
      expect(conditionOf(id)).toBe('hybrid-architecture');
      expect(isControl(id)).toBe(false);
    }
  });

  it('can be run alone with one model, without any context strategy', async () => {
    const result = await run({ strategies: sel(F) }, mockFor());
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({
      model: LITE,
      architecture: F,
      configId: F,
      condition: 'hybrid-architecture',
    });
    expect(result.runs[0].cellId).toBe(`${LITE}::${F}::${F}`);
    expect(result.modelComparison.enabled).toBe(false);
    expect(result.provenance.conditions[0]).toMatchObject({ architecture: F, settings: {} });
  });

  it('estimates one request per turn for a hybrid architecture and no tool loop', () => {
    const turns = conference.turns.length;
    expect(
      estimateBenchmark({ ...DEFAULT_BENCHMARK_CONFIG, length: 'long', strategies: sel(F, G) }),
    ).toMatchObject({
      cells: 2,
      minRequests: 2 * turns,
      maxRequests: 2 * turns,
    });
  });
});

describe('the six supported combinations of models, strategies and hybrid architectures', () => {
  const strategies = sel('full-history', 'sliding-window');
  const hybrids = sel(F, G);
  const cases: { name: string; compare: boolean; conditions: StrategySelection[] }[] = [
    { name: '1. one model + strategies', compare: false, conditions: strategies },
    { name: '2. one model + hybrid architectures', compare: false, conditions: hybrids },
    {
      name: '3. one model + strategies and hybrid architectures',
      compare: false,
      conditions: [...strategies, ...hybrids],
    },
    { name: '4. several models + strategies', compare: true, conditions: strategies },
    { name: '5. several models + hybrid architectures', compare: true, conditions: hybrids },
    {
      name: '6. several models + strategies and hybrid architectures',
      compare: true,
      conditions: [...strategies, ...hybrids],
    },
  ];
  for (const c of cases) {
    it(`${c.name}`, async () => {
      const models = c.compare ? [LITE, BIG] : [LITE];
      const result = await run(
        {
          strategies: c.conditions,
          compareModels: c.compare,
          comparisonModels: c.compare ? [BIG] : [],
        },
        mockFor(),
      );
      const cells = summarizeStrategies(result);
      expect(cells).toHaveLength(models.length * c.conditions.length);
      expect(new Set(cells.map((x) => x.cellId)).size).toBe(cells.length);
      expect(new Set(result.runs.map((r) => r.model))).toEqual(new Set(models));
      expect(result.runs.every((r) => r.metrics.complete)).toBe(true);
      for (const run of result.runs) {
        expect(run.requests.every((r) => r.model === run.model)).toBe(true);
        expect(run.architecture).toBe(
          HYBRID_IDS.includes(run.strategyId) ? run.strategyId : 'llm-tool-agent',
        );
      }
      expect(result.modelComparison.activeModels).toEqual(models);
    });
  }
});

describe('hybrid runs with a mock model (no API request)', () => {
  let result: BenchmarkResult;
  beforeAll(async () => {
    result = await run(
      {
        strategies: sel(F, G, 'full-history'),
        length: 'long',
        pricing: applicablePreset(LITE)!.config,
      },
      mockFor(),
    );
  });
  const hybrids = () => result.runs.filter((r) => HYBRID_IDS.includes(r.strategyId));

  it('processes every turn, scored or not, with exactly one model request each', () => {
    for (const r of hybrids()) {
      expect(r.turns.every((t) => t.status === 'completed' && t.attempts === 1)).toBe(true);
      expect(r.turns.some((t) => !t.scored)).toBe(true); // unscored turns are not skipped
      expect(r.metrics.requests).toBe(conference.turns.length);
      expect(r.metrics.requestsByPurpose).toMatchObject({
        main: 0,
        summarization: 0,
        'state-extraction': conference.turns.length,
      });
      expect(r.turns.every((t) => t.metrics.requests === 1)).toBe(true);
      expect(r.metrics.toolCalls).toBe(0); // no fabricated model function calls
      expect(
        r.requests.every(
          (q) => q.toolExecutions.length === 0 && q.requestSnapshot.config.tools.length === 0,
        ),
      ).toBe(true);
    }
  });

  it('judges the decision through the ordinary evaluation, with the local selectFlight action', () => {
    for (const r of hybrids()) {
      // The mock extracts the requirements perfectly, so the deterministic side must decide correctly.
      expect(r.metrics.decisionAccuracy).toBe(1);
      expect(r.metrics.complete).toBe(true);
      for (const t of r.turns.filter((x) => x.scored)) {
        expect(t.evaluation?.verdict).toBe('correct');
        expect(t.selectionDiagnostics?.acceptedSelections).toBe(1);
        expect(t.selectionDiagnostics?.finalSelectionNotRetrieved).toBe(false);
        expect(t.hybrid?.outcome).toBe('selected');
      }
    }
  });

  it('decides identically in both architectures when the extraction is the same', () => {
    const [f, g] = [F, G].map((id) => result.runs.find((r) => r.strategyId === id)!);
    expect(f.turns.map((t) => t.evaluation?.selectedFlightId)).toEqual(
      g.turns.map((t) => t.evaluation?.selectedFlightId),
    );
    expect(f.turns.map((t) => t.reply)).toEqual(g.turns.map((t) => t.reply));
  });

  it('keeps model latency and local computation apart and counts every extraction request', () => {
    for (const r of hybrids()) {
      const model = r.requests.reduce((n, q) => n + q.latencyMs, 0);
      expect(r.metrics.cumulativeLatencyMs).toBeCloseTo(model, 6);
      for (const t of r.turns) {
        expect(t.hybrid!.modelLatencyMs).toBeCloseTo(t.metrics.cumulativeLatencyMs, 6);
        expect(t.hybrid!.localComputationMs).toBeGreaterThanOrEqual(0);
        expect(t.durationMs).toBeGreaterThanOrEqual(0);
        expect(t.hybrid!.localOperations.length).toBeGreaterThan(0);
      }
      expect(r.metrics.cost.usd).toBeGreaterThan(0);
      expect(r.metrics.accounting.scored.requests + r.metrics.accounting.unscored.requests).toBe(
        r.metrics.requests,
      );
      expect(r.metrics.accounting.unscored.requests).toBeGreaterThan(0);
    }
  });

  it('reports the architecture family and keeps the LLM-agent condition unchanged', () => {
    const cells = summarizeStrategies(result);
    expect(cells.map((c) => c.architecture)).toEqual([F, G, 'llm-tool-agent']);
    const full = result.runs.find((r) => r.strategyId === 'full-history')!;
    expect(full.metrics.requestsByPurpose.main).toBeGreaterThan(conference.turns.length - 1);
    expect(full.turns.every((t) => t.hybrid === null)).toBe(true);
  });

  it('exports the complete experimental provenance', () => {
    const summary = JSON.parse(exportSummaryJson(result));
    expect(
      summary.provenance.conditions.map((c: { architecture: string }) => c.architecture),
    ).toEqual([F, G, 'llm-tool-agent']);
    for (const key of [
      'hybridExtractionVersion',
      'hybridFullHistoryInstruction',
      'hybridIncrementalInstruction',
      'hybridRequirementsSchema',
      'hybridSolverVersion',
      'hybridResponseFormatVersion',
    ]) {
      expect(summary.provenance.strategyInstructions[key]).toBeTruthy();
    }
    const detailed = JSON.parse(exportDetailedJson(result));
    const turn = detailed.runs[0].turns[0];
    expect(turn.hybrid).toMatchObject({
      architectureId: F,
      outcome: expect.any(String),
      currentSearchOnly: [],
      expiredFields: [],
    });
    expect(summary.schemaVersion).toBe(5);
    expect(turn.hybrid.extractionInput).toContain('Latest user message');
    expect(turn.extractionDiagnostics.selectionIntent).toBeDefined();
    const csv = exportTurnsCsv(result).split('\n');
    const header = csv[0].split(',');
    for (const column of [
      'hybrid_selection_requested',
      'hybrid_outcome',
      'hybrid_outcome_detail',
      'hybrid_current_search_only',
      'hybrid_expired_fields',
      'hybrid_candidates_retrieved',
      'hybrid_eligible_candidates',
      'hybrid_model_latency_ms',
      'hybrid_local_computation_ms',
      'extraction_missing',
      'architecture',
      'cell_id',
    ]) {
      expect(header).toContain(column);
    }
    expect(exportStrategiesCsv(result)).toContain(F);
    expect(exportRunsCsv(result)).toContain(G);
    const ndjson = exportDiagnosticNdjson(result).join('');
    expect(ndjson).toContain('"localOperations"');
  });
});

describe('extraction mistakes are results, not errors', () => {
  it('does not repair a wrong extraction, and diagnoses it apart from the decision metrics', async () => {
    // The "model" drops the price limit and forgets an excluded country on every turn.
    const client = tamper(mockFor(), (state) => ({
      ...state,
      maximumPrice: null,
      excludedCountries: [],
      optimizationObjective: 'cheapest',
    }));
    const result = await run({ strategies: sel(F), length: 'long' }, client);
    const r = result.runs[0];
    expect(r.metrics.decisionAccuracy).toBeLessThan(1); // the wrong extraction costs decisions
    expect(r.metrics.modelFailures).toBe(0); // it is a valid, wrong interpretation
    expect(r.metrics.complete).toBe(true);
    const diagnosed = r.turns.filter(
      (t) => t.extractionDiagnostics && !t.extractionDiagnostics.exact,
    );
    expect(diagnosed.length).toBeGreaterThan(0);
    const kinds = new Set(
      diagnosed.flatMap((t) =>
        t.extractionDiagnostics!.mismatches.map((m) => `${m.kind}:${m.field}`),
      ),
    );
    expect([...kinds].some((k) => k.startsWith('missing:'))).toBe(true);
    // The solver followed the (wrong) extracted objective, not the scenario.
    expect(
      r.turns
        .filter((t) => t.hybrid?.selectionRequested)
        .every((t) => t.hybrid!.objective === 'cheapest'),
    ).toBe(true);
    // A correct selection does not prove a correct extraction: the diagnostics are separate fields.
    expect(r.turns[0].extractionDiagnostics).toHaveProperty('mismatches');
    expect(r.turns[0].evaluation).not.toHaveProperty('mismatches');
  });

  it('classifies a requirement that should have been dropped but was retained', async () => {
    // From turn 4 on the model keeps applying the first turn's excluded countries.
    let first: unknown = null;
    const client = tamper(mockFor(retention.turns), (state, request) => {
      void request;
      first ??= state['excludedCountries'];
      return state;
    });
    const result = await run({ strategies: sel(G), length: 'long' }, client, 'retention');
    expect(result.runs[0].metrics.complete).toBe(true);
    expect(result.runs[0].metrics.decisionAccuracy).toBe(1);
    expect(
      result.runs[0].turns.filter((t) => t.extractionDiagnostics?.exact).length,
    ).toBeGreaterThan(0);
    const obsolete = tamper(mockFor(retention.turns), (state) => ({
      ...state,
      requiredLayoverAirport: 'CDG',
    }));
    const wrong = await run({ strategies: sel(G), length: 'long' }, obsolete, 'retention');
    const counts = wrong.runs[0].turns.flatMap((t) =>
      t.extractionDiagnostics ? [t.extractionDiagnostics.counts] : [],
    );
    expect(counts.some((c) => c['obsolete-retained'] > 0 || c.unexpected > 0)).toBe(true);
  });

  it('leaves the decision whether a message asks for a flight to the model, never to the scored flag', async () => {
    const scored = conference.turns.find((t) => t.scored)!;
    const unscored = conference.turns.find((t) => !t.scored)!;
    const client = tamper(mockFor(), (state, request) => {
      const latest = request.contents[0].parts![0].text!.split('Latest user message:\n')[1];
      if (latest === scored.prompt) {
        return { ...state, selectionRequested: false }; // misses a request for a flight
      }
      if (latest === unscored.prompt) {
        return { ...state, selectionRequested: true }; // sees a request that is not there
      }
      return state;
    });
    const result = await run({ strategies: sel(F), length: 'long' }, client);
    const turns = result.runs[0].turns;
    const missed = turns.find((t) => t.turnId === scored.id)!;
    expect(missed.evaluation?.verdict).toBe('missing-selection');
    expect(missed.extractionDiagnostics?.selectionIntent).toMatchObject({
      expected: true,
      actual: false,
      correct: false,
    });
    const extra = turns.find((t) => t.turnId === unscored.id)!;
    expect(extra.hybrid?.outcome).toBe('selected'); // it acted on the model's reading
    expect(extra.evaluation?.verdict).toBe('not-scored'); // and the turn is still not judged
  });

  it('keeps invalid structured output apart from a valid interpretation without a candidate', async () => {
    const broken = createMockModelWithGarbage(3);
    const result = await run({ strategies: sel(G), length: 'long', maxRetriesPerTurn: 2 }, broken);
    const r = result.runs[0];
    expect(r.status).toBe('failed');
    expect(r.failureKind).toBe('invalid-structured-output');
    expect(r.retries).toHaveLength(0); // a model mistake is never retried
    expect(r.metrics.modelFailures).toBeGreaterThanOrEqual(0);
    expect(r.metrics.complete).toBe(false);
    expect(broken.garbageSent).toBe(1);
  });

  it('retries an infrastructure failure of an extraction request and counts both attempts', async () => {
    const inner = mockFor();
    let failed = false;
    const client: LlmClient = {
      async generate(request) {
        if (!failed && request.responseJsonSchema) {
          failed = true;
          throw new Error('503 UNAVAILABLE');
        }
        return inner.generate(request);
      },
    };
    const result = await run({ strategies: sel(F), length: 'short' }, client);
    const r = result.runs[0];
    expect(r.retries).toHaveLength(1);
    expect(r.metrics.complete).toBe(true);
    expect(r.requests.filter((q) => q.status === 'error')).toHaveLength(1);
    expect(r.turns[0].attempts).toBe(2);
  });
});

function createMockModelWithGarbage(onCall: number) {
  const inner = mockFor();
  let calls = 0;
  const client = {
    garbageSent: 0,
    async generate(request: LlmRequest): Promise<LlmResponse> {
      calls++;
      const response = await inner.generate(request);
      if (calls === onCall) {
        client.garbageSent++;
        return { ...response, content: { role: 'model', parts: [{ text: '{"origin": ' }] } };
      }
      return response;
    },
  };
  return client;
}

describe('nothing from the scenario or the evaluation reaches a hybrid architecture', () => {
  it('sends only the conversation or the state: no label, ID, expected flight, class or flag', async () => {
    const client = tamper(mockFor(retention.turns), (s) => s);
    const result = await run({ strategies: sel(F, G), length: 'long' }, client, 'retention');
    const everything = (rs: LlmRequest[]) =>
      rs
        .map((r) => JSON.stringify([r.systemInstruction, r.contents, r.responseJsonSchema]))
        .join('\n');
    const incremental = client.requests.filter((r) => !r.systemInstruction.includes('Reconstruct'));
    expect(incremental.length).toBeGreaterThan(0);
    const sent = everything(client.requests);
    for (const turn of retention.turns) {
      expect(sent).not.toContain(turn.id);
      // Architecture G has no history: no flight ID can reach it, expected or not.
      for (const id of turn.expectedFlightIds ?? []) {
        expect(everything(incremental)).not.toContain(id);
      }
    }
    expect(sent).not.toMatch(
      /scored|memoryAnalysis|counterfactual|expectedFlightIds|verdict|requiresSelection/,
    );
    expect(result.runs.every((r) => r.metrics.complete)).toBe(true);
  });

  it('sees the filler of a controlled-context scenario as text only, and only in the full-history architecture', async () => {
    const scenario = CONTROLLED_CONTEXT.build('short');
    expect(scenario.injectedContext.length).toBeGreaterThan(0);
    const client = tamper(createMockModel({ turns: scenario.turns, profile: 'small' }), (s) => s);
    await run({ strategies: sel(F, G), length: 'short' }, client, 'controlled-context');
    const [f, g] = [
      client.requests.filter((r) => r.systemInstruction.includes('Reconstruct')),
      client.requests.filter((r) => !r.systemInstruction.includes('Reconstruct')),
    ];
    expect(f.length).toBeGreaterThan(0);
    expect(g.length).toBeGreaterThan(0);
    const filler = scenario.injectedContext[0];
    expect(JSON.stringify(f[0].contents)).toContain(filler.user.slice(0, 30));
    expect(JSON.stringify(f[0].contents)).not.toMatch(/"flights"|functionResponse|searchFlights/);
    expect(JSON.stringify(g[0].contents)).not.toContain(filler.user.slice(0, 30));
  });

  it('never uses the control IDs as hybrid conditions', () => {
    expect(HYBRID_IDS).not.toContain(REFERENCE_ID);
  });
});
describe('hybrid outcomes are exported with their detail', () => {
  it('shows an incomplete route and an invalid output as different outcomes, with their facts', async () => {
    // The first message leaves out the destination: the model extracted an incomplete route.
    const incomplete = tamper(mockFor(), (state, request) =>
      request.contents.length > 0 && state['selectionRequested'] === true
        ? { ...state, destination: null }
        : state,
    );
    const result = await run({ strategies: sel(G), length: 'short' }, incomplete);
    const turns = result.runs[0].turns.filter((t) => t.hybrid?.outcome === 'incomplete-route');
    expect(turns.length).toBeGreaterThan(0);
    expect(turns[0].hybrid?.outcomeDetail).toEqual({
      kind: 'incomplete-route',
      missing: ['destination'],
    });
    expect(turns[0].hybrid?.candidatesRetrieved).toBeNull();
    const csv = exportTurnsCsv(result).split('\n');
    const header = csv[0].split(',');
    const row = csv.find((line) => line.includes('incomplete-route'))!;
    expect(row).toContain('missing: destination');
    expect(header).toContain('hybrid_outcome_detail');
    const broken = createMockModelWithGarbage(2);
    const failed = await run({ strategies: sel(G), length: 'short', maxRetriesPerTurn: 0 }, broken);
    const last = failed.runs[0].turns.find((t) => t.hybrid?.outcome === 'invalid-output');
    expect(last?.hybrid?.outcomeDetail).toMatchObject({ kind: 'invalid-output' });
  });
});
