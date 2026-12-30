import { TestBed } from '@angular/core/testing';
import type { LlmClient, LlmRequest, LlmResponse } from '../agent/types';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { BenchmarkStore } from '../state/benchmark.store';
import { SessionStore } from '../state/session.store';
import { summarizeStrategies } from './aggregate';
import { estimateBenchmark } from './estimate';
import { activeModels, cellIdOf, checkBeforeStart, modelProblems } from './experiment';
import {
  exportDetailedJson,
  exportRunsCsv,
  exportStrategiesCsv,
  exportSummaryJson,
} from './export';
import { createMockModel } from './mock-model';
import { balancedRows, planOrder, planRuns } from './order';
import { applicablePreset } from './pricing';
import { runBenchmark } from './runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  REFERENCE_ID,
  STATELESS_ID,
  type BenchmarkConfig,
  type StrategySelection,
} from './types';

const LITE = 'gemini-3.5-flash-lite';
const BIG = 'gemini-3.8-flash';
const FAKE_KEY = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12';

const long = CONFERENCE_SPEAKER.build('long');
const short = CONFERENCE_SPEAKER.build('short');

/** A mock model that remembers which model every request asked for. */
function spy(returnedVersion?: (model: string) => string | null) {
  const inner = createMockModel({
    turns: long.turns,
    referencePrompts: short.referencePrompts,
    profile: 'small',
  });
  const requests: LlmRequest[] = [];
  const client: LlmClient & { requests: LlmRequest[]; calls: number } = {
    requests,
    get calls() {
      return inner.calls;
    },
    async generate(request: LlmRequest): Promise<LlmResponse> {
      requests.push(structuredClone({ ...request, abortSignal: undefined }));
      const response = await inner.generate(request);
      const version = returnedVersion?.(request.model);
      return version === undefined ? response : { ...response, modelVersion: version };
    },
  };
  return client;
}

const deps = (client: LlmClient, over = {}) => ({
  client,
  getSecrets: () => [FAKE_KEY],
  sleep: async () => undefined,
  backoffBaseMs: 0,
  ...over,
});

const config = (over: Partial<BenchmarkConfig> = {}): BenchmarkConfig => ({
  ...DEFAULT_BENCHMARK_CONFIG,
  order: 'fixed',
  ...over,
});

const compare = (over: Partial<BenchmarkConfig> = {}) =>
  config({ compareModels: true, comparisonModels: [BIG], ...over });

describe('optional model comparison: defaults', () => {
  it('is disabled by default, and no hybrid architecture is selected', () => {
    expect(DEFAULT_BENCHMARK_CONFIG.compareModels).toBe(false);
    expect(DEFAULT_BENCHMARK_CONFIG.comparisonModels).toEqual([]);
    expect(DEFAULT_BENCHMARK_CONFIG.strategies.map((s) => s.id)).toEqual(['full-history']);
  });

  it('keeps every existing default value', () => {
    expect(DEFAULT_BENCHMARK_CONFIG).toMatchObject({
      model: LITE,
      scenarioId: 'conference-speaker',
      length: 'short',
      datasetProfile: 'small',
      repetitions: 1,
      order: 'counterbalanced',
      seed: 1,
      searchOrder: 'seeded-shuffle',
      systemPromptVariant: 'default',
      maxTotalRequests: 300,
      maxTotalTokens: 2_000_000,
      maxEstimatedUsd: null,
      maxRequestsPerTurn: 8,
      maxRetriesPerTurn: 2,
      requestTimeoutMs: 120_000,
      generation: {},
      pricing: null,
      keepRequestSnapshots: true,
    });
  });
});

describe('single-model benchmarking is the same pipeline with one active model', () => {
  const strategies = [
    { id: 'full-history', settings: {} },
    { id: 'structured-state', settings: {} },
  ];

  it('activates only the selected model, whatever was configured before', () => {
    expect(activeModels(config())).toEqual([LITE]);
    expect(activeModels(config({ comparisonModels: [BIG] }))).toEqual([LITE]);
    expect(activeModels(compare())).toEqual([LITE, BIG]);
  });

  it('schedules exactly one model and sends no request to any other', async () => {
    const client = spy();
    const result = await runBenchmark(
      config({ strategies, comparisonModels: [BIG], pricingByModel: { [BIG]: null } }),
      deps(client),
    );
    expect(new Set(client.requests.map((r) => r.model))).toEqual(new Set([LITE]));
    expect(result.runs.every((r) => r.model === LITE)).toBe(true);
    expect(result.runs).toHaveLength(2);
    expect(result.modelComparison).toEqual({
      enabled: false,
      primaryModel: LITE,
      activeModels: [LITE],
    });
    // The stored configuration never mentions the inactive model.
    expect(JSON.stringify(result.config)).not.toContain(BIG);
    expect(JSON.stringify(result.executionOrder)).not.toContain(BIG);
    expect(JSON.stringify(exportSummaryJson(result))).not.toContain(BIG);
  });

  it('selecting Gemini 3.8 Flash as the only model works without comparison mode', async () => {
    const client = spy();
    const result = await runBenchmark(config({ model: BIG, strategies }), deps(client));
    expect(new Set(client.requests.map((r) => r.model))).toEqual(new Set([BIG]));
    expect(result.modelComparison.activeModels).toEqual([BIG]);
    expect(summarizeStrategies(result).map((s) => s.model)).toEqual([BIG, BIG]);
    expect(summarizeStrategies(result).map((s) => s.strategyName)).toEqual([
      'Full history',
      'Structured state + previous response',
    ]);
  });

  it('does not change estimates, limits or rotations when comparison is disabled', () => {
    const base = config({ strategies, repetitions: 3, order: 'counterbalanced' });
    const leftover = { ...base, comparisonModels: [BIG, 'another-model'] };
    expect(estimateBenchmark(leftover)).toEqual(estimateBenchmark(base));
    expect(estimateBenchmark(base)).toMatchObject({ activeModels: 1, cells: 2, runs: 6 });
    expect(planOrder(leftover)).toEqual(planOrder(base));
    expect(planOrder(base).rotations).toBe(2);
    expect(checkBeforeStart(leftover).errors).toEqual(checkBeforeStart(base).errors);
  });

  it('keeps the single-model order exactly as before: positions follow the Williams rows', () => {
    const three = ['full-history', 'sliding-window', 'tool-pruning'].map((id) => ({
      id,
      settings: {},
    }));
    const plans = planRuns(config({ strategies: three, repetitions: 6, order: 'counterbalanced' }));
    expect(plans.every((p) => p.model === LITE)).toBe(true);
    expect(
      planOrder(config({ strategies: three, repetitions: 6, order: 'counterbalanced' })).rotations,
    ).toBe(6);
  });
});

describe('enabling comparison', () => {
  const strategies = [{ id: 'full-history', settings: {} }];

  it('adds the selected additional models and removes them again when disabled', async () => {
    const on = compare({ strategies });
    expect(
      planRuns(on)
        .map((p) => p.model)
        .sort(),
    ).toEqual([LITE, BIG]);
    expect(estimateBenchmark(on)).toMatchObject({
      activeModels: 2,
      conditionsPerModel: 1,
      cells: 2,
      runs: 2,
    });
    const off = { ...on, compareModels: false };
    expect(planRuns(off).map((p) => p.model)).toEqual([LITE]);
    expect(estimateBenchmark(off)).toEqual(estimateBenchmark(config({ strategies })));
    const client = spy();
    await runBenchmark(off, deps(client));
    expect(new Set(client.requests.map((r) => r.model))).toEqual(new Set([LITE]));
  });

  it('rejects duplicate model IDs and needs at least two distinct models', () => {
    expect(modelProblems(compare({ comparisonModels: [LITE] })).join(' ')).toContain('Duplicate');
    expect(modelProblems(compare({ comparisonModels: [BIG, BIG] })).join(' ')).toContain(
      'Duplicate',
    );
    expect(modelProblems(compare({ comparisonModels: [] })).join(' ')).toContain('at least two');
    expect(modelProblems(compare({ comparisonModels: ['  '] })).join(' ')).toContain('empty');
    expect(modelProblems(compare())).toEqual([]);
    // Duplicates in a list that is NOT active are not a problem.
    expect(modelProblems(config({ comparisonModels: [LITE, LITE] }))).toEqual([]);
    expect(checkBeforeStart(compare({ comparisonModels: [LITE] })).errors.length).toBeGreaterThan(
      0,
    );
  });

  it('refuses to run an invalid comparison without sending a request', async () => {
    const client = spy();
    await expect(runBenchmark(compare({ comparisonModels: [LITE] }), deps(client))).rejects.toThrow(
      /Duplicate model ID/,
    );
    expect(client.calls).toBe(0);
  });
});

describe('the setup store: model comparison is opt in and does not disturb the setup', () => {
  function store() {
    TestBed.configureTestingModule({});
    return { store: TestBed.inject(BenchmarkStore), session: TestBed.inject(SessionStore) };
  }

  it('starts with the comparison off and the primary model alone', () => {
    const { store: s } = store();
    expect(s.draft().compareModels).toBe(false);
    expect(s.activeModels()).toEqual([LITE]);
    expect(s.estimate()).toMatchObject({ activeModels: 1 });
  });

  it('toggling keeps strategies, scenario settings, limits and generation settings', () => {
    const { store: s } = store();
    s.update({
      length: 'medium',
      repetitions: 4,
      seed: 9,
      maxTotalRequests: 77,
      generation: { thinkingLevel: 'LOW' },
      strategies: [
        { id: 'sliding-window', settings: { windowTurns: 3 } },
        { id: REFERENCE_ID, settings: {} },
      ],
    });
    const before = { ...s.draft() };
    s.setCompareModels(true);
    expect(s.addComparisonModel(BIG)).toBeNull();
    expect(s.activeModels()).toEqual([LITE, BIG]);
    s.setCompareModels(false);
    expect(s.activeModels()).toEqual([LITE]);
    const after = s.draft();
    for (const key of [
      'length',
      'repetitions',
      'seed',
      'maxTotalRequests',
      'generation',
      'strategies',
      'scenarioId',
      'datasetProfile',
    ] as const) {
      expect(after[key]).toEqual(before[key]);
    }
    // The additional model is remembered but takes no part while the comparison is off.
    expect(after.comparisonModels).toEqual([BIG]);
    expect(s.effective().comparisonModels).toEqual([]);
    expect(s.estimate().cells).toBe(2);
    s.setCompareModels(true);
    expect(s.activeModels()).toEqual([LITE, BIG]);
  });

  it('adds and removes models, prevents duplicates and refuses to start with fewer than two', () => {
    const { store: s, session } = store();
    session.hasApiKey.set(true);
    s.setCompareModels(true);
    expect(s.canStart()).toBe(false); // acknowledgement is also needed, but models come first
    expect(s.startCheck().errors.join(' ')).toContain('at least two');
    expect(s.addComparisonModel(LITE)).toContain('already');
    expect(s.addComparisonModel('   ')).toContain('Enter a model ID');
    expect(s.addComparisonModel(BIG)).toBeNull();
    expect(s.addComparisonModel(BIG)).toContain('already');
    expect(s.addComparisonModel('my-tuned-model')).toBeNull();
    expect(s.activeModels()).toEqual([LITE, BIG, 'my-tuned-model']);
    s.removeComparisonModel('my-tuned-model');
    expect(s.activeModels()).toEqual([LITE, BIG]);
    expect(s.startCheck().errors).toEqual([]);
    s.acknowledged.set(true);
    expect(s.canStart()).toBe(true);
  });

  it('follows the header model: the primary model is always the first active model', () => {
    const { store: s, session } = store();
    s.setCompareModels(true);
    s.addComparisonModel(BIG);
    session.model.set('gemini-3.6-flash');
    expect(s.activeModels()).toEqual(['gemini-3.6-flash', BIG]);
    session.model.set(BIG); // now a duplicate: reported, never silently removed
    expect(s.startCheck().errors.join(' ')).toContain('Duplicate');
  });
});

describe('multi-model execution', () => {
  const strategies: StrategySelection[] = [
    { id: 'full-history', settings: {} },
    { id: 'summarization', settings: {} },
    { id: 'structured-state', settings: {} },
    { id: 'structured-state', settings: { includePreviousAssistantResponse: 0 } },
    { id: STATELESS_ID, settings: {} },
  ];
  let client: ReturnType<typeof spy>;
  let result: Awaited<ReturnType<typeof runBenchmark>>;

  beforeAll(async () => {
    client = spy((model) => (model === BIG ? `${BIG}-001` : null));
    result = await runBenchmark(
      compare({
        strategies,
        repetitions: 2,
        maxTotalRequests: 5000,
        pricing: applicablePreset(LITE)!.config,
      }),
      deps(client),
    );
  });

  it('runs every condition with every active model and keeps the cells apart', () => {
    expect(result.runs).toHaveLength(2 * 5 * 2);
    const cells = summarizeStrategies(result);
    expect(cells).toHaveLength(10);
    expect(new Set(cells.map((c) => c.cellId)).size).toBe(10);
    // The Structured State ablation keeps its identity inside each model.
    for (const model of [LITE, BIG]) {
      const ids = cells.filter((c) => c.model === model).map((c) => c.configId);
      expect(ids).toEqual(
        expect.arrayContaining([
          'structured-state',
          'structured-state#includePreviousAssistantResponse=0',
        ]),
      );
    }
    for (const run of result.runs) {
      expect(run.cellId).toBe(cellIdOf(run.model, run.architecture, run.configId));
    }
    // Names carry the model only because several models ran.
    expect(cells[0].strategyName).toContain(cells[0].model);
    expect(cells[0].conditionName).not.toContain(cells[0].model);
  });

  it('sends every request, summaries and state extractions included, to the model of its run', () => {
    for (const run of result.runs) {
      expect(run.requests.length).toBeGreaterThan(0);
      for (const r of run.requests) {
        expect(r.model).toBe(run.model);
        expect(r.requestSnapshot.model).toBe(run.model);
      }
    }
    const purposes = new Set(result.runs.flatMap((r) => r.requests.map((q) => q.purpose)));
    expect(purposes).toEqual(new Set(['main', 'summarization', 'state-extraction']));
    // Nothing leaves the benchmark for a model that is not active.
    expect(new Set(client.requests.map((r) => r.model))).toEqual(new Set([LITE, BIG]));
  });

  it('records the requested model and the version the provider returned, and surfaces a difference', () => {
    const big = result.runs.find((r) => r.model === BIG)!;
    expect(big.modelVersions).toEqual([`${BIG}-001`]);
    expect(big.requests.every((q) => q.modelVersion === `${BIG}-001`)).toBe(true);
    const lite = result.runs.find((r) => r.model === LITE)!;
    expect(lite.modelVersions).toEqual([]);
    const cells = summarizeStrategies(result);
    expect(cells.find((c) => c.model === BIG)!.modelVersionDiffers).toBe(true);
    expect(cells.find((c) => c.model === LITE)!.modelVersionDiffers).toBe(false);
  });

  it('gives every run a fresh session and independent strategy state', () => {
    const sessions = result.runs.flatMap((r) => r.sessionIds);
    expect(new Set(sessions).size).toBe(sessions.length);
    // The first state extraction of every Structured State run starts from the empty state,
    // whichever run or model came before it.
    for (const run of result.runs.filter((r) => r.strategyId === 'structured-state')) {
      const first = run.requests.find((q) => q.purpose === 'state-extraction')!;
      const text = JSON.stringify(first.requestSnapshot.contents);
      expect(text).toContain('\\"origin\\": null');
      expect(text).not.toContain('Summary:');
    }
    // A model's run never contains a response generated for another model.
    for (const run of result.runs) {
      const text = JSON.stringify(run.requests.map((q) => q.requestSnapshot.contents));
      expect(text).not.toContain(run.model === LITE ? BIG : LITE);
    }
  });

  it('shares the search permutation between models within a repetition', () => {
    for (const repetition of [1, 2]) {
      const seeds = result.runs
        .filter((r) => r.repetition === repetition)
        .map((r) => r.searchOrder.seed);
      expect(new Set(seeds).size).toBe(1);
    }
    const first = (model: string, repetition: number) =>
      result.runs
        .find(
          (r) => r.model === model && r.configId === 'full-history' && r.repetition === repetition,
        )!
        .requests.flatMap((q) => q.toolExecutions)
        .find((e) => e.name === 'searchFlights')!;
    const ids = (e: { result: unknown }) =>
      (e.result as { flights: { id: string }[] }).flights.map((f) => f.id);
    expect(ids(first(LITE, 1))).toEqual(ids(first(BIG, 1)));
    expect(ids(first(LITE, 1))).not.toEqual(ids(first(LITE, 2)));
  });

  it('records the actual execution order and positions with model and cell identity', () => {
    expect(result.executionOrder).toHaveLength(20);
    result.executionOrder.forEach((entry, i) => {
      const run = result.runs[i];
      expect(entry).toMatchObject({
        runIndex: run.runIndex,
        position: run.positionInRepetition,
        model: run.model,
        cellId: run.cellId,
      });
    });
  });

  it('exports the complete experimental provenance', () => {
    const summary = JSON.parse(exportSummaryJson(result));
    expect(summary.schemaVersion).toBe(4);
    expect(summary.modelComparison).toEqual({
      enabled: true,
      primaryModel: LITE,
      activeModels: [LITE, BIG],
    });
    expect(summary.pricingPlan.models[LITE].estimatePresetId).toBe(
      applicablePreset(LITE)!.presetId,
    );
    expect(summary.provenance.modelComparison.activeModels).toEqual([LITE, BIG]);
    expect(summary.provenance.generation.note).toContain('PROVIDER default');
    expect(summary.provenance.conditions[0].architecture).toBe('llm-tool-agent');
    expect(summary.strategies).toHaveLength(10);
    expect(summary.strategies[0]).toMatchObject({
      cellId: expect.any(String),
      model: expect.any(String),
    });
    const detailed = JSON.parse(exportDetailedJson(result));
    expect(detailed.runs[0]).toMatchObject({
      model: LITE,
      cellId: expect.any(String),
      modelVersions: [],
    });
    const runs = exportRunsCsv(result).split('\n');
    const header = runs[0].split(',');
    for (const column of [
      'cell_id',
      'architecture',
      'requested_model_id',
      'returned_model_versions',
      'model_comparison_enabled',
      'active_models',
      'pricing_preset_id',
    ]) {
      expect(header).toContain(column);
    }
    expect(exportStrategiesCsv(result).split('\n')[0]).toContain('cell_id');
    expect(exportRunsCsv(result)).toContain(`${BIG}-001`);
  });
});

describe('order policies over the expanded design', () => {
  const four = [
    { id: 'full-history', settings: {} },
    { id: 'sliding-window', settings: {} },
  ];

  it('balances over the complete cells: models x conditions', () => {
    const design = compare({ strategies: four, repetitions: 4, order: 'counterbalanced' });
    const order = planOrder(design);
    expect(order.rotations).toBe(4);
    expect(order.balanced).toBe(true);
    expect(order.note).toContain('4 experimental cells');
    expect(estimateBenchmark(design).repetitionsForBalancedBlock).toBe(4);
    // Every cell takes every position exactly once over the block.
    const positions = new Map<string, number[]>();
    for (const p of order.plans) {
      const id = cellIdOf(p.model, 'llm-tool-agent', p.selection.id);
      positions.set(id, [...(positions.get(id) ?? []), p.position].sort());
    }
    expect([...positions.values()]).toEqual([
      [1, 2, 3, 4],
      [1, 2, 3, 4],
      [1, 2, 3, 4],
      [1, 2, 3, 4],
    ]);
    expect(balancedRows(4)).toHaveLength(4);
    // Each cell is preceded by every other cell exactly once (first-order carry-over).
    const pairs = new Set<string>();
    for (let rep = 1; rep <= 4; rep++) {
      const row = order.plans.filter((p) => p.repetition === rep);
      for (let i = 1; i < row.length; i++) {
        pairs.add(
          `${row[i - 1].model}/${row[i - 1].selection.id}>${row[i].model}/${row[i].selection.id}`,
        );
      }
    }
    expect(pairs.size).toBe(12);
  });

  it('reports an incomplete block and uses an odd cell count with twice the rotations', () => {
    const three = compare({
      strategies: [...four, { id: 'tool-pruning', settings: {} }].slice(0, 1),
      comparisonModels: [BIG, 'gemini-3.6-flash'],
      repetitions: 3,
      order: 'counterbalanced',
    });
    const order = planOrder(three); // 3 models x 1 condition = 3 cells: 6 rotations
    expect(order.rotations).toBe(6);
    expect(order.balanced).toBe(false);
    expect(order.note).toContain('Incomplete block');
  });

  it('keeps fixed and seeded random orders reproducible', () => {
    const fixed = planRuns(compare({ strategies: four, repetitions: 2 }));
    expect(fixed.slice(0, 4).map((p) => `${p.model}/${p.selection.id}`)).toEqual([
      `${LITE}/full-history`,
      `${LITE}/sliding-window`,
      `${BIG}/full-history`,
      `${BIG}/sliding-window`,
    ]);
    const a = planRuns(compare({ strategies: four, repetitions: 3, order: 'random', seed: 5 }));
    const b = planRuns(compare({ strategies: four, repetitions: 3, order: 'random', seed: 5 }));
    expect(a).toEqual(b);
  });
});

describe('global limits, cancellation and failures across models', () => {
  const strategies = [{ id: 'full-history', settings: {} }];

  it('applies the request limit to the whole benchmark', async () => {
    const client = spy();
    const result = await runBenchmark(compare({ strategies, maxTotalRequests: 7 }), deps(client));
    expect(client.calls).toBe(7);
    expect(result.status).toBe('budget-exceeded');
    expect(result.spend.budgetReason).toBe('requests');
    expect(result.runs.some((r) => !r.metrics.complete)).toBe(true);
  });

  it('cancels during a multi-model benchmark and keeps the partial results', async () => {
    const controller = new AbortController();
    const inner = spy();
    const client: LlmClient = {
      async generate(request) {
        if (inner.calls >= 4) {
          controller.abort();
        }
        return inner.generate(request);
      },
    };
    const result = await runBenchmark(
      compare({ strategies, repetitions: 2 }),
      deps(client, { signal: controller.signal }),
    );
    expect(result.status).toBe('cancelled');
    expect(result.cancellation.requested).toBe(true);
    expect(result.runs.length).toBeGreaterThan(0);
    expect(result.runs.length).toBeLessThan(4);
  });

  it('retries an infrastructure failure with the model of the failed run', async () => {
    const inner = spy();
    let failed = false;
    const client: LlmClient = {
      async generate(request) {
        if (request.model === BIG && !failed) {
          failed = true;
          throw new Error('429 RESOURCE_EXHAUSTED');
        }
        return inner.generate(request);
      },
    };
    const result = await runBenchmark(compare({ strategies }), deps(client));
    const big = result.runs.find((r) => r.model === BIG)!;
    expect(big.retries).toHaveLength(1);
    expect(big.metrics.complete).toBe(true);
    expect(inner.requests.filter((r) => r.model === BIG).length).toBeGreaterThan(0);
  });

  it('keeps the controls apart from the ranked conditions', async () => {
    const result = await runBenchmark(
      compare({ strategies: [...strategies, { id: REFERENCE_ID, settings: {} }] }),
      deps(spy()),
    );
    const cells = summarizeStrategies(result);
    expect(
      cells
        .filter((c) => c.isReference)
        .map((c) => c.model)
        .sort(),
    ).toEqual([BIG, LITE].sort());
    expect(cells.filter((c) => !c.isReference).every((c) => c.condition === 'strategy')).toBe(true);
  });
});
