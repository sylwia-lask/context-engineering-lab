import { stableHash } from '../agent/snapshot-store';
import { STRATEGY_DEFINITIONS } from '../agent/strategies';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { RETENTION } from '../scenarios/retention';
import { RETENTION_PAIR_A } from '../scenarios/retention-paired';
import type { ScenarioDefinition } from '../scenarios/types';
import { summarizeStrategies, splitReference } from './aggregate';
import { configurationId } from './configuration';
import {
  exportDetailedJson,
  exportDiagnosticNdjson,
  exportRunsCsv,
  exportStrategiesCsv,
  exportSummaryJson,
  exportTurnsCsv,
} from './export';
import { createMockModel } from './mock-model';
import { balancedRows, planOrder } from './order';
import { PRICING_PRESETS } from './pricing';
import { runBenchmark } from './runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  REFERENCE_ID,
  STATELESS_ID,
  type BenchmarkConfig,
  type BenchmarkResult,
  type StrategySelection,
} from './types';

const FAKE_KEY = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12';
const OFF = { includePreviousAssistantResponse: 0 };

/** The five strategies, both Structured State configurations and both control conditions. */
const EIGHT: readonly StrategySelection[] = [
  ...STRATEGY_DEFINITIONS.map((d) => ({ id: d.id, settings: {} })),
  { id: 'structured-state', settings: OFF },
  { id: REFERENCE_ID, settings: {} },
  { id: STATELESS_ID, settings: {} },
];

async function run(
  scenario: ScenarioDefinition,
  over: Partial<BenchmarkConfig> = {},
  strategies: readonly StrategySelection[] = EIGHT,
): Promise<BenchmarkResult> {
  const length = over.length ?? 'medium';
  const instance = scenario.build(length);
  return runBenchmark(
    {
      ...DEFAULT_BENCHMARK_CONFIG,
      scenarioId: scenario.id,
      length,
      order: 'fixed',
      strategies,
      pricing: PRICING_PRESETS[0].config,
      maxTotalRequests: 5000,
      maxTotalTokens: null,
      ...over,
    },
    {
      client: createMockModel({
        turns: instance.turns,
        referencePrompts: instance.referencePrompts,
        profile: over.datasetProfile ?? 'small',
      }),
      getSecrets: () => [FAKE_KEY],
      sleep: async () => undefined,
    },
  );
}

describe('eight comparison conditions in one benchmark', () => {
  let result: BenchmarkResult;
  beforeAll(async () => {
    result = await run(RETENTION);
  });

  it('runs all eight to completion with distinct configuration identities', () => {
    expect(result.status).toBe('completed');
    expect(result.runs).toHaveLength(8);
    expect(result.runs.every((r) => r.metrics.complete)).toBe(true);
    const ids = result.runs.map((r) => r.configId);
    expect(new Set(ids).size).toBe(8);
    expect(ids).toContain('structured-state');
    expect(ids).toContain('structured-state#includePreviousAssistantResponse=0');
    // The strategy ID is shared, the identity is not.
    expect(result.runs.filter((r) => r.strategyId === 'structured-state')).toHaveLength(2);
    expect(result.executionOrder.map((o) => o.configId)).toEqual(ids);
  });

  it('records the exact configuration of every run and condition', () => {
    const on = result.runs.find((r) => r.configId === 'structured-state')!;
    const off = result.runs.find((r) => r.configId.includes('#'))!;
    expect(on.strategySettings).toEqual({ includePreviousAssistantResponse: 1 });
    expect(off.strategySettings).toEqual({ includePreviousAssistantResponse: 0 });
    expect(on.strategyName).toBe('Structured state + previous response');
    expect(off.strategyName).toBe('Structured state only');
    const conditions = result.provenance.conditions;
    expect(conditions).toHaveLength(8);
    expect(conditions.find((c) => c.configId === off.configId)?.settings).toEqual(OFF);
    expect(conditions.find((c) => c.configId === 'sliding-window')?.settings).toEqual({
      windowTurns: 2,
    });
  });

  it('keeps independent sessions and independent strategy state for the two configurations', () => {
    const on = result.runs.find((r) => r.configId === 'structured-state')!;
    const off = result.runs.find((r) => r.configId.includes('#'))!;
    expect(on.sessionIds[0]).not.toBe(off.sessionIds[0]);
    // Each starts from an empty state, and each extracted a state for each of its own turns.
    const firstState = (run: typeof on) =>
      JSON.parse(
        run.requests[0].requestSnapshot.contents[0]
          .parts![0].text!.split('Previous requirements:\n')[1]
          .split('\n\nLatest user message:')[0],
      );
    expect(firstState(on)).toEqual(firstState(off));
    expect(on.metrics.requestsByPurpose['state-extraction']).toBe(15);
    expect(off.metrics.requestsByPurpose['state-extraction']).toBe(15);
  });

  it('aggregates one summary per configuration and ranks the six strategies apart from the controls', () => {
    const summaries = summarizeStrategies(result);
    expect(summaries).toHaveLength(8);
    expect(new Set(summaries.map((s) => s.configId)).size).toBe(8);
    const { strategies, reference } = splitReference(summaries);
    expect(strategies).toHaveLength(6);
    expect(reference.map((s) => s.configId)).toEqual([REFERENCE_ID, STATELESS_ID]);
    const pair = strategies.filter((s) => s.strategyId === 'structured-state');
    expect(pair.map((s) => s.settings)).toEqual([
      { includePreviousAssistantResponse: 1 },
      { includePreviousAssistantResponse: 0 },
    ]);
    // Each summary pools only its own run: nothing was merged under the shared strategy ID.
    for (const s of pair) {
      expect(s.runs).toHaveLength(1);
      expect(s.totals.requests).toBe(s.runs[0].metrics.requests);
    }
  });

  it('separates scored from unscored work, and controls execute fewer turns', () => {
    for (const run of result.runs) {
      const a = run.metrics.accounting;
      expect(a.turns.planned, run.configId).toBe(15);
      expect(a.turns.executedScored).toBe(11);
      expect(a.turns.skipped).toBe(a.turns.planned - a.turns.executed);
      if (run.isReference) {
        expect(a.turns).toMatchObject({
          executed: 11,
          executedUnscored: 0,
          skipped: 4,
          skippedByDesign: 4,
          notReached: 0,
        });
        expect(a.unscored.totalTokens).toBeNull();
        expect(a.unscored.cost.usd).toBeNull();
      } else {
        expect(a.turns).toMatchObject({ executed: 15, executedUnscored: 4, skipped: 0 });
        expect(a.unscored.totalTokens).toBeGreaterThan(0);
        expect((a.scored.totalTokens as number) + (a.unscored.totalTokens as number)).toBe(
          a.all.totalTokens,
        );
      }
      // The full-conversation view is exactly what the run reported before this feature.
      expect(a.all.totalTokens).toBe(run.metrics.totalTokens);
      expect(a.all.requests).toBe(run.metrics.requests);
      expect(a.all.cost.usd).toBeCloseTo(run.metrics.cost.usd as number, 10);
    }
  });

  it('attributes the overhead requests to the turn that triggered them', () => {
    for (const id of ['structured-state', 'structured-state#includePreviousAssistantResponse=0']) {
      const run = result.runs.find((r) => r.configId === id)!;
      for (const turn of run.turns) {
        expect(turn.metrics.requestsByPurpose['state-extraction']).toBe(1);
      }
      expect(run.metrics.accounting.unscored.requestsByPurpose['state-extraction']).toBe(4);
      expect(run.metrics.accounting.scored.requestsByPurpose['state-extraction']).toBe(11);
    }
    const summarization = result.runs.find((r) => r.strategyId === 'summarization')!;
    const overhead = (scope: 'scored' | 'unscored') =>
      summarization.metrics.accounting[scope].requestsByPurpose.summarization;
    expect(overhead('scored') + overhead('unscored')).toBe(
      summarization.metrics.requestsByPurpose.summarization,
    );
    expect(summarization.metrics.requestsByPurpose.summarization).toBeGreaterThan(0);
    const perTurn = summarization.turns.reduce(
      (n, t) => n + t.metrics.requestsByPurpose.summarization,
      0,
    );
    expect(perTurn).toBe(summarization.metrics.requestsByPurpose.summarization);
  });

  it('reports hard constraint satisfaction next to accuracy for every condition', () => {
    for (const run of result.runs) {
      const h = run.metrics.hardConstraints;
      expect(h.evaluatedDecisions).toBe(11);
      expect(h.rate).toBe(1);
      expect(h.satisfied).toBe(run.metrics.correctDecisions);
      expect(h.constraintViolations + h.missingSelections + h.invalidSelections).toBe(0);
      expect(h.byConstraint.earliestDeparture?.activeDecisions).toBeGreaterThan(0);
    }
  });

  it('classifies every evaluated decision by counterfactual memory dependence', () => {
    const b = result.runs[0].metrics.memoryBreakdown;
    // The medium retention scenario, small dataset: 9 strong, 1 weak, 1 independent decision.
    expect(b.all.evaluated).toBe(11);
    expect(b.strong.evaluated).toBe(9);
    expect(b.weak.evaluated).toBe(1);
    expect(b.independent.evaluated).toBe(1);
    expect(b.unclassified.evaluated).toBe(0);
    for (const run of result.runs) {
      expect(run.metrics.memoryBreakdown.strong.correct).toBe(9);
    }
  });

  it('exports every condition separately, with its configuration', () => {
    const runs = exportRunsCsv(result).trim().split('\n');
    expect(runs).toHaveLength(9);
    const header = runs[0].split(',');
    const idColumn = header.indexOf('config_id');
    const settingColumn = header.indexOf('include_previous_assistant_response');
    expect(idColumn).toBeGreaterThan(-1);
    expect(settingColumn).toBeGreaterThan(-1);
    const strategies = exportStrategiesCsv(result).trim().split('\n');
    expect(strategies).toHaveLength(9);
    expect(strategies.join('\n')).toContain('structured-state#includePreviousAssistantResponse=0');
    const summary = JSON.parse(exportSummaryJson(result));
    expect(summary.strategies.map((s: { configId: string }) => s.configId)).toEqual(
      result.runs.map((r) => r.configId),
    );
    expect(summary.provenance.conditions).toHaveLength(8);
    const turns = exportTurnsCsv(result).trim().split('\n');
    expect(turns[0]).toContain('config_id');
    expect(turns[0]).toContain('memory_class');
  });
});

describe('counterbalancing with eight conditions', () => {
  const config: BenchmarkConfig = {
    ...DEFAULT_BENCHMARK_CONFIG,
    strategies: EIGHT,
    repetitions: 8,
    order: 'counterbalanced',
    seed: 42,
  };

  it('uses a Williams design: every condition takes every position, and follows every other once', () => {
    const rows = balancedRows(8);
    expect(rows).toHaveLength(8);
    for (let position = 0; position < 8; position++) {
      expect(new Set(rows.map((r) => r[position])).size).toBe(8);
    }
    const pairs = new Set<string>();
    for (const row of rows) {
      for (let i = 1; i < row.length; i++) {
        pairs.add(`${row[i - 1]}>${row[i]}`);
      }
    }
    expect(pairs.size).toBe(8 * 7);
  });

  it('plans eight balanced repetitions of eight distinct configurations', () => {
    const plan = planOrder(config);
    expect(plan.balanced).toBe(true);
    expect(plan.rotations).toBe(8);
    expect(plan.plans).toHaveLength(64);
    const ids = (rep: number) =>
      plan.plans
        .filter((p) => p.repetition === rep)
        .map((p) => configurationId(p.selection.id, p.selection.settings));
    for (let rep = 1; rep <= 8; rep++) {
      expect(new Set(ids(rep)).size).toBe(8);
    }
    for (let position = 1; position <= 8; position++) {
      const atPosition = plan.plans
        .filter((p) => p.position === position)
        .map((p) => configurationId(p.selection.id, p.selection.settings));
      expect(new Set(atPosition).size).toBe(8);
    }
  });

  it('four repetitions are an incomplete block, and the plan says so', () => {
    expect(planOrder({ ...config, repetitions: 4 })).toMatchObject({ balanced: false });
  });

  it('is reproducible from the seed', () => {
    expect(planOrder(config).plans.map((p) => p.selection)).toEqual(
      planOrder(config).plans.map((p) => p.selection),
    );
  });
});

describe('ground truth isolation', () => {
  const FORBIDDEN =
    /statedNow|introducedIn|lastStatedIn|reinforcedIn|retainedObjective|memoryAnalysis|memoryDependent|counterfactual|classification|decidedBy|expectedFlightIds|hardConstraintsSatisfied|violatedConstraints|strong memory|weak memory/i;

  it('no evaluator metadata reaches any request of any condition, including both Structured State configurations', async () => {
    const result = await run(RETENTION, { length: 'short' });
    expect(result.runs).toHaveLength(8);
    for (const r of result.runs) {
      expect(r.requests.length).toBeGreaterThan(0);
      for (const request of r.requests) {
        const sent = JSON.stringify(request.requestSnapshot);
        expect(sent, `${r.configId} ${request.requestId}`).not.toMatch(FORBIDDEN);
      }
      // The analysis exists on the evaluator side of the result.
      expect(r.turns.some((t) => t.memoryAnalysis !== null)).toBe(true);
    }
  });

  it('the paired scenario reaches the agent without its memory metadata too', async () => {
    const result = await run(RETENTION_PAIR_A, { length: 'short' }, [
      { id: 'structured-state', settings: {} },
      { id: 'structured-state', settings: OFF },
    ]);
    for (const r of result.runs) {
      for (const request of r.requests) {
        expect(JSON.stringify(request.requestSnapshot)).not.toMatch(FORBIDDEN);
      }
    }
  });

  it('the disabled configuration never shows an assistant answer to the main agent', async () => {
    const result = await run(RETENTION, { length: 'short' }, [
      { id: 'structured-state', settings: OFF },
    ]);
    const requests = result.runs[0].requests.filter((r) => r.purpose === 'main');
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      const sent = JSON.stringify(request.requestSnapshot.contents);
      expect(sent).not.toContain('Your previous answer');
      expect(sent).not.toContain('I selected the flight for');
    }
    const enabled = await run(RETENTION, { length: 'short' }, [
      { id: 'structured-state', settings: {} },
    ]);
    const sentWithAnswer = enabled.runs[0].requests
      .filter((r) => r.purpose === 'main')
      .map((r) => JSON.stringify(r.requestSnapshot.contents));
    expect(sentWithAnswer.some((s) => s.includes('Your previous answer'))).toBe(true);
  });
});

describe('exports of the new measurements', () => {
  let result: BenchmarkResult;
  beforeAll(async () => {
    result = await run(RETENTION, { length: 'short', repetitions: 1 });
  });

  it('carries the scored and unscored breakdown, hard constraints and constraint diagnostics', () => {
    const summary = JSON.parse(exportSummaryJson(result, { secrets: [FAKE_KEY] }));
    const brief = summary.strategies[0];
    expect(brief.resourceAccounting.completeRuns.turns.planned).toBe(5);
    expect(brief.resourceAccounting.completeRuns.scored.totalTokens).toBeGreaterThan(0);
    expect(
      brief.resourceAccounting.efficiencyOfCompleteRuns.scoredTokensPerCorrectDecision,
    ).toBeGreaterThan(0);
    expect(brief.hardConstraintSatisfaction.rate).toBe(1);
    expect(
      brief.hardConstraintSatisfaction.byConstraint.earliestDeparture.activeDecisions,
    ).toBeGreaterThan(0);
    expect(brief.accuracyByMemoryDependence.strong.evaluated).toBe(3);
    expect(summary.methodology.accountingNote).toMatch(
      /does not isolate the cost of decision making/,
    );
    expect(summary.methodology.memoryClassificationCaveat).toMatch(/does not prove/);
    expect(summary.schemaVersion).toBe(5);
    expect(summary.provenance.build).toMatchObject({ genaiSdkVersion: expect.any(String) });
    expect(summary.provenance.build.gitCommit).toEqual(expect.any(String));
    expect(JSON.stringify(summary)).not.toContain(FAKE_KEY);
  });

  it('the detailed export has the counterfactual analysis of every scored turn', () => {
    const detailed = JSON.parse(exportDetailedJson(result));
    const turn = detailed.runs[0].turns.find(
      (t: { turnId: string }) => t.turnId === 'r03-business',
    );
    expect(turn.memoryAnalysis.classification).toBe('strong');
    expect(turn.memoryAnalysis.tests.length).toBeGreaterThan(3);
    expect(turn.memoryAnalysis.retained[0]).toHaveProperty('distanceFromIntroduction');
    expect(turn.memoryAnalysis.expectedFlightIds).toEqual(['F12-2027-06-12']);
    // Unscored turns have none.
    expect(detailed.runs[0].turns[0].memoryAnalysis).toBeNull();
  });

  it('CSV rows hold the new columns, with unknown values as empty cells', () => {
    const rows = exportRunsCsv(result).trim().split('\n');
    const header = rows[0].split(',');
    for (const column of [
      'executed_unscored_turns',
      'skipped_by_design_turns',
      'scored_total_tokens',
      'unscored_total_tokens',
      'scored_tokens_per_correct_decision',
      'hcsr_rate',
      'hcsr_valid_but_suboptimal',
      'constraint_diagnostics',
      'memory_strong_evaluated',
      'git_commit',
      'genai_sdk_version',
      'config_id',
    ]) {
      expect(header, column).toContain(column);
    }
    const controlRow = rows.find((r) => r.startsWith('run-7,'))!;
    expect(controlRow).toBeDefined();
    const turnsCsv = exportTurnsCsv(result);
    expect(turnsCsv).toContain('counterfactual_tests');
    expect(turnsCsv).toContain('retained_requirements');
  });

  it('keeps the memory-efficient diagnostic export, and puts the analysis on each turn line', () => {
    const lines = exportDiagnosticNdjson(result);
    expect(lines.every((l) => l.endsWith('\n'))).toBe(true);
    const turns = lines.map((l) => JSON.parse(l)).filter((l) => l.type === 'turn');
    expect(turns.some((t) => t.memoryAnalysis?.classification === 'strong')).toBe(true);
    const header = JSON.parse(lines[0]);
    expect(header.schemaVersion).toBe(5);
    expect(header.provenance.build).toBeDefined();
  });

  it('keeps protection against spreadsheet formula injection', () => {
    const tampered: BenchmarkResult = {
      ...result,
      runs: result.runs.map((r, i) =>
        i === 0 ? { ...r, strategyName: '=HYPERLINK("http://x","y")', error: '+cmd|calc' } : r,
      ),
    };
    const csv = exportRunsCsv(tampered);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csv).toContain(`'+cmd|calc`);
    expect(exportStrategiesCsv(tampered)).toContain(`'=HYPERLINK`);
  });
});

describe('effective context of existing strategies under their default settings', () => {
  /**
   * Hashes of every request (messages, system prompt, tools, configuration) of a deterministic mock
   * benchmark, recorded with the code of the previous phase and unchanged since. If one of them
   * changes, the context a strategy sends to the model changed, and results collected before are no
   * longer comparable. Update them only on purpose, and bump APP_VERSION and the scenario version.
   */
  const GOLDEN: Record<string, Record<string, string>> = {
    'conference-speaker': {
      'full-history': 'h53:15ca60e31b8c11',
      'sliding-window': 'h53:1a1aa605b14534',
      'tool-pruning': 'h53:0697163e099441',
      summarization: 'h53:0c4d63d41f6f0c',
      'structured-state': 'h53:018a0929084382',
      'fresh-reference': 'h53:086db29866ff8d',
      'current-message-only': 'h53:160a31db8fc062',
    },
    retention: {
      'full-history': 'h53:147a830601b0e3',
      'sliding-window': 'h53:1b950d5c6eaede',
      'tool-pruning': 'h53:1f8b4476f24d0c',
      summarization: 'h53:19eece39a37864',
      'structured-state': 'h53:15f0299951352f',
      'fresh-reference': 'h53:0285ad1d9012da',
      'current-message-only': 'h53:098aa35d57193e',
    },
  };

  for (const scenario of [CONFERENCE_SPEAKER, RETENTION]) {
    it(`${scenario.id}: every request is byte-identical to the previous phase`, async () => {
      const result = await run(
        scenario,
        { pricing: null },
        [
          'full-history',
          'sliding-window',
          'tool-pruning',
          'summarization',
          'structured-state',
          REFERENCE_ID,
          STATELESS_ID,
        ].map((id) => ({ id, settings: {} })),
      );
      const actual = Object.fromEntries(
        result.runs.map((r) => [
          r.strategyId,
          stableHash(
            r.requests.map((q) => stableHash(JSON.stringify(q.requestSnapshot))).join(','),
          ),
        ]),
      );
      expect(actual).toEqual(GOLDEN[scenario.id]);
    });
  }
});
