import { Agent } from '../agent/agent';
import { classifyApiError } from '../agent/failures';
import { orderResults } from '../agent/flights/ordering';
import { FlightTools } from '../agent/flights/flight-tools';
import { describeSystemPrompt, buildSystemPrompt } from '../agent/system-prompt';
import type { LlmClient, LlmRequest, LlmResponse } from '../agent/types';
import { CONFERENCE_SPEAKER } from '../scenarios/conference-speaker';
import { RETENTION } from '../scenarios/retention';
import { scenarioById } from '../scenarios';
import { summarizeStrategies } from './aggregate';
import { exportRunsCsv, exportStrategiesCsv, exportTurnsCsv } from './export';
import { createMockModel, type MockModelOptions } from './mock-model';
import { balancedRows, planOrder } from './order';
import { PRICING_PRESETS } from './pricing';
import { runBenchmark, type RunnerDeps } from './runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  REFERENCE_ID,
  STATELESS_ID,
  type BenchmarkConfig,
  type BenchmarkResult,
} from './types';

const MEDIUM = CONFERENCE_SPEAKER.build('medium');
const instant: Pick<RunnerDeps, 'sleep' | 'backoffBaseMs'> = {
  sleep: async () => undefined,
  backoffBaseMs: 0,
};
const only = (id: string) => [{ id, settings: {} }];

function mock(over: Partial<MockModelOptions> = {}, scenario = MEDIUM) {
  return createMockModel({
    turns: scenario.turns,
    referencePrompts: scenario.referencePrompts,
    profile: 'small',
    ...over,
  });
}

function run(
  config: Partial<BenchmarkConfig>,
  client: LlmClient = mock(),
  deps: Partial<RunnerDeps> = {},
): Promise<BenchmarkResult> {
  return runBenchmark(
    {
      ...DEFAULT_BENCHMARK_CONFIG,
      length: 'medium',
      strategies: only('full-history'),
      order: 'fixed',
      ...config,
    },
    { client, ...instant, ...deps },
  );
}

/** A client that behaves like `base` except for the requests that `replace` answers. */
function interfere(
  base: LlmClient,
  replace: (n: number, request: LlmRequest) => LlmResponse | Error | undefined,
): LlmClient {
  let n = 0;
  return {
    async generate(request) {
      n++;
      const special = replace(n, request);
      if (special instanceof Error) {
        throw special;
      }
      return special ?? base.generate(request);
    },
  };
}

const emptyResponse = (): LlmResponse => ({
  content: null,
  finishReason: 'MALFORMED_FUNCTION_CALL',
  usageMetadata: { promptTokenCount: 120, totalTokenCount: 120 },
  raw: {},
});

describe('incomplete runs are never presented as perfect', () => {
  let result: BenchmarkResult;
  beforeAll(async () => {
    // Two correct decisions, then the API stays unavailable. 13 scored decisions are planned.
    result = await run(
      { maxRetriesPerTurn: 0 },
      mock({ failOnRequest: (n) => (n >= 8 ? new Error('503 UNAVAILABLE') : undefined) }),
    );
  });

  it('keeps decision accuracy, completion and end-to-end success apart (2 of 13)', () => {
    const m = result.runs[0].metrics;
    expect(result.runs[0].status).toBe('failed');
    expect(m).toMatchObject({
      plannedDecisions: 13,
      evaluatedDecisions: 2,
      correctDecisions: 2,
      incorrectDecisions: 0,
      unavailableDecisions: 11,
      infrastructureErrors: 1,
      complete: false,
    });
    expect(m.decisionAccuracy).toBe(1); // 2/2 of what was judged ...
    expect(m.completionRate).toBeCloseTo(2 / 13, 12); // ... but only 15.4% of the run was judged
    expect(m.endToEndSuccess).toBeCloseTo(2 / 13, 12);
    expect(m.endToEndSuccess).toBeCloseTo(0.1538, 4);
  });

  it('excludes the incomplete run from rankings but keeps it in reliability', () => {
    const summary = summarizeStrategies(result)[0];
    expect(summary.completedRuns).toBe(0);
    expect(summary.incompleteRuns).toBe(1);
    expect(summary.accuracy.mean).toBeNull(); // no ranking figure exists
    expect(summary.inputTokens.mean).toBeNull();
    expect(summary.reliability).toMatchObject({
      runs: 1,
      completeRuns: 0,
      incompleteRuns: 1,
      plannedDecisions: 13,
      evaluatedDecisions: 2,
      correctDecisions: 2,
    });
    expect(summary.reliability.runStatuses).toEqual({ failed: 1 });
    expect(summary.reliability.endToEndSuccess).toBeCloseTo(2 / 13, 12);
    // The tokens it used are not lost.
    expect(summary.totalsAllRuns.inputTokens).toBeGreaterThan(0);
    expect(summary.totals.inputTokens).toBeNull();
  });

  it('keeps the incomplete run in every export, flagged', () => {
    const runs = exportRunsCsv(result).trim().split('\n');
    const header = runs[0].split(',');
    const row = runs[1].split(',');
    const at = (name: string) => row[header.indexOf(name)];
    expect(runs).toHaveLength(2);
    expect(at('complete')).toBe('false');
    expect(at('status')).toBe('failed');
    expect(at('planned_decisions')).toBe('13');
    expect(at('evaluated_decisions')).toBe('2');
    expect(at('unavailable_decisions')).toBe('11');
    expect(at('decision_accuracy')).toBe('1');
    expect(Number(at('end_to_end_success'))).toBeCloseTo(0.1538, 4);
    const strategies = exportStrategiesCsv(result).trim().split('\n');
    const sHeader = strategies[0].split(',');
    const sRow = strategies[1].split(',');
    expect(sRow[sHeader.indexOf('incomplete_runs')]).toBe('1');
    expect(sRow[sHeader.indexOf('complete_runs')]).toBe('0');
    expect(sRow[sHeader.indexOf('decision_accuracy_complete_mean')]).toBe(''); // empty, not 100%
    expect(exportTurnsCsv(result).split('\n').length).toBe(1 + 15 + 1);
  });

  it('does not show the spread of a single run, and does not rank an incomplete run among complete ones', async () => {
    const both = await run(
      { strategies: [...only('full-history'), ...only('sliding-window')], maxRetriesPerTurn: 0 },
      mock({ failOnRequest: (n) => (n === 8 ? new Error('503 UNAVAILABLE') : undefined) }),
    );
    const summaries = summarizeStrategies(both);
    expect(summaries.map((s) => s.completedRuns)).toEqual([0, 1]);
    expect(summaries[1].accuracy.sd).toBeNull(); // one complete run: no spread exists
    expect(summaries[1].accuracy.n).toBe(1);
  });
});

describe('failure taxonomy', () => {
  it('classifies provider and network messages', () => {
    expect(classifyApiError('429 RESOURCE_EXHAUSTED. Please retry in 3s.')).toBe('rate-limit');
    expect(classifyApiError('You exceeded your current quota')).toBe('rate-limit');
    expect(classifyApiError('Failed to fetch')).toBe('network');
    expect(classifyApiError('network down')).toBe('network');
    expect(classifyApiError('The request timed out after 5000 ms.')).toBe('timeout');
    expect(classifyApiError('503 UNAVAILABLE')).toBe('api-error');
  });

  it('retries a rate limit, records its kind and keeps the decision', async () => {
    const result = await run(
      { maxRetriesPerTurn: 2 },
      mock({ failOnRequest: (n) => (n === 2 ? new Error('429 RESOURCE_EXHAUSTED') : undefined) }),
    );
    const r = result.runs[0];
    expect(r.status).toBe('completed');
    expect(r.metrics.complete).toBe(true);
    expect(r.retries[0]).toMatchObject({ kind: 'rate-limit' });
    expect(r.metrics.requestFailureKinds).toEqual({ 'rate-limit': 1 });
    expect(r.metrics.turnFailureKinds).toEqual({});
  });

  it('a network failure that persists is an infrastructure error, not a wrong answer', async () => {
    const result = await run(
      { maxRetriesPerTurn: 1 },
      mock({ failOnRequest: (n) => (n <= 2 ? new Error('Failed to fetch') : undefined) }),
    );
    const r = result.runs[0];
    expect(r.failureKind).toBe('network');
    expect(r.turns[0].evaluation?.verdict).toBe('infrastructure-error');
    expect(r.metrics).toMatchObject({
      infrastructureErrors: 1,
      incorrectDecisions: 0,
      evaluatedDecisions: 0,
    });
    expect(r.metrics.turnFailureKinds).toEqual({ network: 1 });
  });

  it('a model that returns nothing is a model failure: counted, not retried, and it ends the run', async () => {
    const client = interfere(mock(), (n) => (n === 4 ? emptyResponse() : undefined));
    const result = await run({ maxRetriesPerTurn: 3 }, client);
    const r = result.runs[0];
    expect(r.retries).toHaveLength(0); // retrying what the model returned would be best-of-N
    expect(r.status).toBe('failed');
    expect(r.failureKind).toBe('model-output');
    const failed = r.turns.find((t) => t.status === 'failed')!;
    expect(failed.evaluation?.verdict).toBe('model-failure');
    expect(failed.attempts).toBe(1);
    expect(r.metrics.modelFailures).toBe(1);
    expect(r.metrics.infrastructureErrors).toBe(0);
    // It is an evaluated, incorrect decision. The decisions after it are unavailable.
    expect(r.metrics.evaluatedDecisions).toBe(r.metrics.correctDecisions + 1);
    expect(r.metrics.incorrectDecisions).toBe(1);
    expect(r.metrics.unavailableDecisions).toBe(13 - r.metrics.evaluatedDecisions);
    expect(r.metrics.complete).toBe(false);
    // The usage the empty response reported is still counted.
    expect(r.requests.at(-1)!.usage?.promptTokens).toBe(120);
    expect(r.requests.at(-1)!.failureKind).toBe('model-output');
  });

  it('agent loop exhaustion is its own failure kind', async () => {
    const forever: LlmClient = {
      async generate() {
        return {
          content: {
            role: 'model',
            parts: [
              {
                functionCall: {
                  name: 'searchFlights',
                  args: { origin: 'GDN', destination: 'BCN', date: '2027-06-12' },
                },
              },
            ],
          },
          finishReason: 'STOP',
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 5, totalTokenCount: 55 },
          raw: {},
        };
      },
    };
    const result = await run({ maxRequestsPerTurn: 3 }, forever);
    const r = result.runs[0];
    expect(r.failureKind).toBe('loop-exhaustion');
    expect(r.turns[0].evaluation?.verdict).toBe('model-failure');
    expect(r.turns[0].failureKind).toBe('loop-exhaustion');
    expect(r.metrics.modelFailures).toBe(1);
  });

  it('invalid structured output is its own failure kind', async () => {
    const client = interfere(mock(), (_n, request) =>
      request.responseJsonSchema
        ? {
            content: { role: 'model', parts: [{ text: 'not json at all' }] },
            finishReason: 'STOP',
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, totalTokenCount: 13 },
            raw: {},
          }
        : undefined,
    );
    const result = await run({ strategies: only('structured-state') }, client);
    const r = result.runs[0];
    expect(r.failureKind).toBe('invalid-structured-output');
    expect(r.turns[0].evaluation?.verdict).toBe('model-failure');
    expect(r.metrics.modelFailures).toBe(1);
  });

  it('user cancellation: no verdict, the run is cancelled and its decisions are unavailable', async () => {
    const controller = new AbortController();
    let sent = 0;
    const client = interfere(mock(), () => {
      sent++;
      if (sent === 6) {
        controller.abort();
      }
      return undefined;
    });
    const result = await run({}, client, { signal: controller.signal });
    const r = result.runs[0];
    expect(result.status).toBe('cancelled');
    expect(r.status).toBe('cancelled');
    expect(r.failureKind).toBe('cancelled');
    expect(r.metrics.complete).toBe(false);
    expect(r.metrics.unavailableDecisions).toBeGreaterThan(0);
    expect(r.metrics.infrastructureErrors).toBe(0);
    expect(r.metrics.incorrectDecisions).toBe(0);
  });

  it('the request limit is budget exhaustion, and a refused request is never recorded as a request', async () => {
    const result = await run({ maxTotalRequests: 12 });
    const r = result.runs[0];
    expect(result.status).toBe('budget-exceeded');
    expect(result.spend.budgetReason).toBe('requests');
    expect(r.failureKind).toBe('budget');
    expect(result.totalRequestsMade).toBe(12);
    expect(r.requests).toHaveLength(12); // not 13: the refused request was never sent
    expect(r.metrics.requests).toBe(12);
    expect(r.metrics.failedRequests).toBe(0);
    expect(r.metrics.complete).toBe(false);
  });
});

describe('spending limits', () => {
  it('stops before sending once the reported token limit is reached', async () => {
    const result = await run({ maxTotalTokens: 20_000 });
    expect(result.status).toBe('budget-exceeded');
    expect(result.spend.budgetReason).toBe('tokens');
    // The limit is checked before each request, so the last request may overshoot it.
    expect(result.spend.reportedTokens).toBeGreaterThanOrEqual(20_000);
    const last = result.runs[0].requests.at(-1)!.usage!.totalTokens!;
    expect(result.spend.reportedTokens - last).toBeLessThan(20_000);
  });

  it('stops at an estimated spend limit', async () => {
    const result = await run({
      maxEstimatedUsd: 0.005,
      pricing: PRICING_PRESETS[0].config,
    });
    expect(result.status).toBe('budget-exceeded');
    expect(result.spend.budgetReason).toBe('usd');
    expect(result.spend.estimatedUsd!).toBeGreaterThanOrEqual(0.005);
    expect(result.spend.estimatedUsd!).toBeLessThan(0.02);
  });

  it('refuses to send anything when a spend limit is set but there are no prices', async () => {
    const client = mock();
    const result = await run({ maxEstimatedUsd: 1, pricing: null }, client);
    expect(client.calls).toBe(0);
    expect(result.status).toBe('budget-exceeded');
    expect(result.spend.budgetReason).toBe('usd-needs-pricing');
    expect(result.runs).toHaveLength(0);
  });

  it('stops when the spend can no longer be estimated, instead of continuing blindly', async () => {
    const client = interfere(mock(), (n) =>
      n === 3
        ? {
            content: { role: 'model', parts: [{ text: 'hello' }] },
            finishReason: 'STOP',
            usageMetadata: null, // no usage at all: the cost of this request is unknown
            raw: {},
          }
        : undefined,
    );
    const result = await run({ maxEstimatedUsd: 100, pricing: PRICING_PRESETS[0].config }, client);
    expect(result.spend.budgetReason).toBe('usd-unestimable');
    expect(result.status).toBe('budget-exceeded');
  });

  it('has conservative defaults and a limit that can be switched off', () => {
    expect(DEFAULT_BENCHMARK_CONFIG.maxTotalRequests).toBeLessThanOrEqual(300);
    expect(DEFAULT_BENCHMARK_CONFIG.maxTotalTokens).not.toBeNull();
    expect(DEFAULT_BENCHMARK_CONFIG.maxEstimatedUsd).toBeNull(); // no money limit assumed for the user
  });
});

describe('execution order', () => {
  const adjacent = (rows: number[][]) => {
    const pairs = new Map<string, number>();
    for (const row of rows) {
      row
        .slice(1)
        .forEach((b, i) => pairs.set(`${row[i]}>${b}`, (pairs.get(`${row[i]}>${b}`) ?? 0) + 1));
    }
    return pairs;
  };

  it('a balanced Latin square puts every condition in every position equally often', () => {
    for (const n of [2, 4, 6]) {
      const rows = balancedRows(n);
      expect(rows).toHaveLength(n);
      for (let position = 0; position < n; position++) {
        const seen = rows.map((row) => row[position]).sort((a, b) => a - b);
        expect(seen).toEqual(Array.from({ length: n }, (_, i) => i));
      }
      // Each ordered pair "A directly before B" occurs exactly once: first order carry-over is balanced.
      const pairs = adjacent(rows);
      expect(pairs.size).toBe(n * (n - 1));
      expect([...pairs.values()].every((count) => count === 1)).toBe(true);
    }
  });

  it('uses the mirrored square for an odd number of conditions', () => {
    const rows = balancedRows(5);
    expect(rows).toHaveLength(10);
    for (let position = 0; position < 5; position++) {
      const counts = new Array(5).fill(0);
      rows.forEach((row) => counts[row[position]]++);
      expect(counts).toEqual([2, 2, 2, 2, 2]);
    }
    // 2n rows give each ordered pair exactly twice.
    const pairs = adjacent(rows);
    expect(pairs.size).toBe(20);
    expect([...pairs.values()].every((count) => count === 2)).toBe(true);
  });

  const strategies = [
    'full-history',
    'sliding-window',
    'tool-pruning',
    'summarization',
    'structured-state',
    REFERENCE_ID,
  ].map((id) => ({ id, settings: {} }));
  const base: BenchmarkConfig = { ...DEFAULT_BENCHMARK_CONFIG, strategies };

  it('plans a balanced counterbalanced design when repetitions fill the rotations', () => {
    const plan = planOrder({ ...base, order: 'counterbalanced', repetitions: 6, seed: 3 });
    expect(plan.balanced).toBe(true);
    expect(plan.plans).toHaveLength(36);
    for (let position = 1; position <= 6; position++) {
      for (const s of strategies) {
        expect(
          plan.plans.filter((p) => p.position === position && p.selection.id === s.id),
        ).toHaveLength(1);
      }
    }
    // Every repetition covers every condition once.
    for (let rep = 1; rep <= 6; rep++) {
      expect(
        plan.plans
          .filter((p) => p.repetition === rep)
          .map((p) => p.selection.id)
          .sort(),
      ).toEqual(strategies.map((s) => s.id).sort());
    }
  });

  it('is reproducible, depends on the seed, and says when the block is incomplete', () => {
    const a = planOrder({ ...base, order: 'counterbalanced', repetitions: 3, seed: 3 });
    const b = planOrder({ ...base, order: 'counterbalanced', repetitions: 3, seed: 3 });
    const c = planOrder({ ...base, order: 'counterbalanced', repetitions: 3, seed: 4 });
    expect(a).toEqual(b);
    expect(a.plans.map((p) => p.selection.id)).not.toEqual(c.plans.map((p) => p.selection.id));
    expect(a.balanced).toBe(false);
    expect(a.note).toContain('Incomplete block');
    expect(planOrder({ ...base, order: 'fixed', repetitions: 2 }).note).toContain('Fixed order');
  });

  it('keeps fixed and seeded random orders, and the default is counterbalanced', () => {
    const fixed = planOrder({ ...base, order: 'fixed', repetitions: 2 });
    expect(fixed.plans.slice(0, 6).map((p) => p.selection.id)).toEqual(strategies.map((s) => s.id));
    expect(fixed.plans.slice(6, 7)[0].selection.id).toBe('full-history');
    const random = planOrder({ ...base, order: 'random', repetitions: 2, seed: 9 });
    expect(random).toEqual(planOrder({ ...base, order: 'random', repetitions: 2, seed: 9 }));
    expect(DEFAULT_BENCHMARK_CONFIG.order).toBe('counterbalanced');
  });

  it('records the planned order, positions and balance in the result', async () => {
    const result = await run({
      order: 'counterbalanced',
      repetitions: 2,
      strategies: strategies.slice(0, 2),
    });
    expect(result.executionOrder.map((o) => o.position)).toEqual([1, 2, 1, 2]);
    expect(result.orderBalance).toMatchObject({ balanced: true, rotations: 2 });
    expect(result.runs.map((r) => r.positionInRepetition)).toEqual([1, 2, 1, 2]);
    expect(result.executionOrder[0].strategyId).not.toBe(result.executionOrder[2].strategyId);
  });
});

describe('search result ordering', () => {
  const ids = (tools: FlightTools) =>
    (
      tools.execute('searchFlights', { origin: 'GDN', destination: 'BCN', date: '2027-06-12' }) as {
        flights: { id: string }[];
      }
    ).flights.map((f) => f.id);

  it('keeps the dataset order by default', () => {
    expect(ids(new FlightTools('small')).slice(0, 3)).toEqual([
      'F01-2027-06-12',
      'F02-2027-06-12',
      'F03-2027-06-12',
    ]);
  });

  it('shuffles deterministically: same seed, same order; different seed, different order; same set', () => {
    const original = ids(new FlightTools('large'));
    const a = ids(new FlightTools('large', { policy: 'seeded-shuffle', seed: 7 }));
    const b = ids(new FlightTools('large', { policy: 'seeded-shuffle', seed: 7 }));
    const c = ids(new FlightTools('large', { policy: 'seeded-shuffle', seed: 8 }));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a).not.toEqual(original);
    expect([...a].sort()).toEqual([...original].sort());
    // The first 16 results are no longer the original 16 flights.
    expect(a.slice(0, 16).filter((id) => /^F\d\d-/.test(id)).length).toBeLessThan(16);
  });

  it('never sorts by eligibility or price, and does not mutate its input', () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const copy = [...items];
    const shuffled = orderResults(items, { policy: 'seeded-shuffle', seed: 1 }, 'q');
    expect(items).toEqual(copy);
    expect(shuffled).not.toEqual([...shuffled].sort((x, y) => x - y));
    expect(orderResults(items, { policy: 'original' }, 'q')).toEqual(items);
  });

  it('uses one permutation per repetition for every condition, and a new one in the next repetition', async () => {
    const result = await run(
      {
        strategies: [...only('full-history'), ...only('tool-pruning'), ...only(STATELESS_ID)],
        repetitions: 2,
        order: 'fixed',
        searchOrder: 'seeded-shuffle',
        length: 'short',
      },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    const firstSearch = (runId: string) => {
      const run = result.runs.find((r) => r.runId === runId)!;
      const execution = run.requests
        .flatMap((r) => r.toolExecutions)
        .find((e) => e.name === 'searchFlights')!;
      return (execution.result as { flights: { id: string }[] }).flights.map((f) => f.id);
    };
    const [a1, b1, c1, a2] = [
      firstSearch('run-1'),
      firstSearch('run-2'),
      firstSearch('run-3'),
      firstSearch('run-4'),
    ];
    expect(b1).toEqual(a1);
    expect(c1).toEqual(a1);
    expect(a2).not.toEqual(a1);
    expect(result.runs[0].searchOrder.seed).toBe(result.runs[1].searchOrder.seed);
    expect(result.runs[0].searchOrder.seed).not.toBe(result.runs[3].searchOrder.seed);
    expect(result.provenance.searchOrder.seedPerRepetition).toHaveLength(2);
    const original = await run(
      { searchOrder: 'original', length: 'short' },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    expect(original.runs[0].searchOrder).toEqual({ policy: 'original', seed: null });
  });
});

describe('the two control conditions', () => {
  it('current message only: every scored turn is a new session with nothing but the current message', async () => {
    const result = await run(
      { strategies: only(STATELESS_ID), length: 'short' },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    const r = result.runs[0];
    expect(r.condition).toBe('stateless-baseline');
    expect(r.isReference).toBe(true);
    expect(new Set(r.sessionIds).size).toBe(5);
    const first = r.requests.filter((q) => q.requestId.endsWith('-req-1'));
    expect(first).toHaveLength(5);
    for (const [i, request] of first.entries()) {
      const contents = request.requestSnapshot.contents;
      expect(contents).toHaveLength(1);
      // The original conversational message, not a restatement.
      expect(contents[0].parts![0].text).toBe(CONFERENCE_SPEAKER.build('short').turns[i].prompt);
      expect(JSON.stringify(contents)).not.toMatch(
        /Requirements:|Summary of the earlier|Current travel requirements/,
      );
    }
    // Every request of a session holds only that session's own turn. Nothing older ever appears.
    for (const q of r.requests) {
      const typed = q.requestSnapshot.contents.filter(
        (c) => c.role === 'user' && c.parts!.some((p) => typeof p.text === 'string'),
      );
      expect(typed).toHaveLength(1);
    }
    // No selected flight is carried over: the first selection of each turn happens in an empty session.
    expect(r.turns.every((t) => t.selectionDiagnostics?.replacedPriorSelection === null)).toBe(
      true,
    );
    expect(
      r.metrics.requestsByPurpose.summarization + r.metrics.requestsByPurpose['state-extraction'],
    ).toBe(0);
  });

  it('informed reference: new sessions that get a restated description, not the conversation', async () => {
    const result = await run(
      { strategies: only(REFERENCE_ID), length: 'short' },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    const r = result.runs[0];
    expect(r.condition).toBe('informed-reference');
    expect(new Set(r.sessionIds).size).toBe(5);
    for (const q of r.requests.filter((x) => x.requestId.endsWith('-req-1'))) {
      expect(q.requestSnapshot.contents).toHaveLength(1);
      expect(q.requestSnapshot.contents[0].parts![0].text).toContain('Requirements:');
    }
  });

  it('are reported separately from the strategies and never ranked', async () => {
    const result = await run(
      {
        strategies: [...only('full-history'), ...only(REFERENCE_ID), ...only(STATELESS_ID)],
        length: 'short',
      },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    const summaries = summarizeStrategies(result);
    expect(summaries.map((s) => [s.strategyId, s.isReference])).toEqual([
      ['full-history', false],
      [REFERENCE_ID, true],
      [STATELESS_ID, true],
    ]);
    expect(summaries[1].strategyName).toContain('Informed reference');
    expect(summaries[2].strategyName).toContain('Current message only');
  });

  it('show whether a scenario needs memory: the stateless baseline fails the memory dependent decisions', async () => {
    const short = RETENTION.build('short');
    const client = createMockModel({
      turns: short.turns,
      referencePrompts: short.referencePrompts,
      profile: 'small',
      // A model that sees only the current message can only apply what that message says.
      choose: (turn, request) => {
        const text = JSON.stringify(request.contents);
        if (text.includes('9 AM')) return turn.expectedFlightIds![0];
        return turn.id === 'r02-paris-lunch'
          ? 'F05-2027-06-12'
          : turn.id === 'r05-back-to-economy'
            ? 'F06-2027-06-12'
            : turn.expectedFlightIds![0];
      },
    });
    const baseline = await run(
      { strategies: only(STATELESS_ID), scenarioId: 'retention', length: 'short' },
      client,
    );
    const full = await run(
      { strategies: only('full-history'), scenarioId: 'retention', length: 'short' },
      client,
    );
    expect(baseline.runs[0].metrics.correctDecisions).toBeLessThan(
      full.runs[0].metrics.correctDecisions,
    );
  });
});

describe('system prompt', () => {
  it('has no requirement-list rule by default and asks for a fresh selection', () => {
    const prompt = buildSystemPrompt('default');
    expect(prompt).not.toMatch(/list of the active requirements/i);
    expect(prompt).toMatch(
      /call selectFlight with its ID in that same reply, even if it is the same flight/,
    );
    expect(prompt).toMatch(/Small talk needs no selection/);
  });

  it('keeps the old behaviour as an explicitly labelled variant', () => {
    const variant = buildSystemPrompt('requirement-list');
    expect(variant).toMatch(/Keep a short list of the active requirements/);
    expect(variant.replace(/- Keep a short list[^\n]*\n/, '')).toBe(buildSystemPrompt('default'));
    expect(describeSystemPrompt('default').hash).not.toBe(
      describeSystemPrompt('requirement-list').hash,
    );
  });

  it('is identical for every strategy and control, and is exported with its version and hash', async () => {
    const result = await run(
      {
        strategies: [
          ...only('full-history'),
          ...only('sliding-window'),
          ...only('structured-state'),
          ...only('summarization'),
          ...only(REFERENCE_ID),
          ...only(STATELESS_ID),
        ],
        length: 'short',
      },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    const prompts = new Set(
      result.runs.flatMap((r) =>
        r.requests
          .filter((q) => q.purpose === 'main')
          .map((q) => q.requestSnapshot.config.systemInstruction),
      ),
    );
    expect([...prompts]).toEqual([buildSystemPrompt('default')]);
    expect(result.provenance.systemPrompt).toEqual(describeSystemPrompt('default'));
    const variant = await run(
      { systemPromptVariant: 'requirement-list', length: 'short' },
      mock({}, CONFERENCE_SPEAKER.build('short')),
    );
    expect(variant.provenance.systemPrompt.variant).toBe('requirement-list');
    expect(variant.runs[0].requests[0].requestSnapshot.config.systemInstruction).toContain(
      'short list',
    );
  });
});

describe('agent robustness', () => {
  it('passes the abort signal and the timeout to the client', async () => {
    const seen: LlmRequest[] = [];
    const controller = new AbortController();
    const agent = new Agent({
      client: {
        async generate(request) {
          seen.push(request);
          return {
            content: { role: 'model', parts: [{ text: 'hi' }] },
            finishReason: 'STOP',
            usageMetadata: null,
            raw: {},
          };
        },
      },
      systemInstruction: 's',
      getModel: () => 'm',
      signal: controller.signal,
      requestTimeoutMs: 1234,
    });
    await agent.send('hello');
    expect(seen[0].abortSignal).toBe(controller.signal);
    expect(seen[0].timeoutMs).toBe(1234);
  });

  it('discards a response that arrives after the session was reset', async () => {
    let release!: (r: LlmResponse) => void;
    const pending = new Promise<LlmResponse>((resolve) => (release = resolve));
    const agent = new Agent({
      client: { generate: () => pending },
      systemInstruction: 's',
      getModel: () => 'm',
    });
    const turn = agent.send('hello');
    agent.reset();
    release({
      content: { role: 'model', parts: [{ text: 'late answer' }] },
      finishReason: 'STOP',
      usageMetadata: { promptTokenCount: 5, totalTokenCount: 5 },
      raw: {},
    });
    const outcome = await turn;
    expect(outcome).toMatchObject({ ok: false, failure: 'stale' });
    expect(agent.history.length).toBe(0);
    expect(agent.requests).toHaveLength(0);
    // The new session works normally.
    expect(agent.tools.selectedFlightId).toBeNull();
  });

  it('marks a request that fails in flight as possibly processed, and a refused one as never sent', async () => {
    const aborted = Object.assign(new Error('The request was cancelled while in flight.'), {
      failureKind: 'cancelled' as const,
    });
    const agent = new Agent({
      client: {
        async generate() {
          throw aborted;
        },
      },
      systemInstruction: 's',
      getModel: () => 'm',
    });
    const outcome = await agent.send('hello');
    expect(outcome).toMatchObject({ ok: false, kind: 'cancelled' });
    expect(agent.requests).toHaveLength(1);
    expect(agent.requests[0]).toMatchObject({
      failureKind: 'cancelled',
      providerMayHaveProcessed: true,
    });
  });
});

describe('every scenario with every condition (deterministic mock model)', () => {
  const conditions = [
    'full-history',
    'sliding-window',
    'tool-pruning',
    'summarization',
    'structured-state',
    REFERENCE_ID,
    STATELESS_ID,
  ].map((id) => ({ id, settings: {} }));

  for (const id of ['conference-speaker', 'retention', 'controlled-context', 'retention-paired-a', 'retention-paired-b']) {
    it(`${id}: all conditions run to completion and a perfect model gets everything right`, async () => {
      const scenario = scenarioById(id).build('medium');
      const client = createMockModel({
        turns: scenario.turns,
        referencePrompts: scenario.referencePrompts,
        profile: 'small',
      });
      const result = await runBenchmark(
        {
          ...DEFAULT_BENCHMARK_CONFIG,
          scenarioId: id,
          length: 'medium',
          strategies: conditions,
          order: 'counterbalanced',
          repetitions: 1,
          maxTotalRequests: 2000,
          maxTotalTokens: null,
        },
        { client, ...instant },
      );
      expect(result.status).toBe('completed');
      expect(result.runs).toHaveLength(7);
      for (const r of result.runs) {
        expect(r.metrics.complete, `${id} ${r.strategyId}`).toBe(true);
        expect(r.metrics.decisionAccuracy, `${id} ${r.strategyId}`).toBe(1);
        expect(r.metrics.endToEndSuccess).toBe(1);
      }
      // The scenario metadata reaches the results, and nowhere else.
      const memory = result.runs[0].turns.filter((t) => t.scored).map((t) => t.memoryDependent);
      expect(memory.every((m) => typeof m === 'boolean' || m === null)).toBe(true);
      if (id === 'retention') {
        expect(memory.filter(Boolean).length).toBeGreaterThanOrEqual(7);
      }
      const requestText = JSON.stringify(
        result.runs.flatMap((r) => r.requests.map((q) => q.requestSnapshot.contents)),
      );
      expect(requestText).not.toMatch(/introducedIn|statedNow|memoryDependent/);
    });
  }
});