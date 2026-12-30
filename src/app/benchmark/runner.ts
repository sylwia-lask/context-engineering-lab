import { Agent, type AgentOptions } from '../agent/agent';
import { HybridAgent, type HybridAgentOptions } from '../agent/hybrid/hybrid-agent';
import { isHybridId } from '../agent/hybrid/ids';
import { RequestNotSent, failureKindOf } from '../agent/failures';
import { findFlightById, searchFlightDataset } from '../agent/flights/flights';
import { DATASET_SEED, DATASET_VERSION, datasetFingerprint } from '../agent/flights/dataset';
import { buildSystemPrompt } from '../agent/system-prompt';
import { createStrategy } from '../agent/strategies';
import { sanitizeSnapshot } from '../agent/sanitize';
import { normalizeUsage } from '../agent/usage';
import {
  INFRASTRUCTURE_FAILURES,
  MODEL_FAILURES,
  type FailureKind,
  type LlmClient,
  type LlmRequest,
  type LlmResponse,
  type RequestRecord,
} from '../agent/types';
import { diagnoseClaim } from '../evaluation/claims';
import { evaluateTurn, type EvaluationDataset } from '../evaluation/engine';
import { diagnoseSelections, observeSelections } from '../evaluation/selections';
import { classifyExtraction, compareState } from '../evaluation/state-comparison';
import type { TurnEvaluation, Verdict } from '../evaluation/types';
import { scenarioById } from '../scenarios';
import { analyzeMemoryDependence } from '../scenarios/memory-dependence';
import type { ScenarioInstance, ScenarioTurn } from '../scenarios/types';
import { accountTurns, efficiencyOf } from './accounting';
import { configurationId, configurationName } from './configuration';
import { hardConstraintMetrics, memoryBreakdown } from './decision-quality';
import { injectContext } from './inject';
import { planOrder, planRuns, type Plan } from './order';
import { estimateCost, type PricingConfig } from './pricing';
import { resolvePricingPlan, type PricingPlan } from './pricing-plan';
import {
  activeModels,
  architectureOf,
  cellIdOf,
  modelProblems,
  normalizeConfig,
} from './experiment';
import { checkGenerationForModels } from '../agent/model-capabilities';
import { buildProvenance, searchSeedFor } from './provenance';
import { summarizeRequests } from './usage-totals';
import {
  CONDITION_NAMES,
  conditionOf,
  isControl,
  REFERENCE_ID,
  type BenchmarkConfig,
  type BenchmarkResult,
  type BudgetReason,
  type Progress,
  type RetryRecord,
  type RunMetrics,
  type RunRecord,
  type RunStatus,
  type TurnResult,
} from './types';

export { planRuns };

export interface RunnerDeps {
  /** The provider client. The runner wraps it to enforce the limits and cancellation. */
  readonly client: LlmClient;
  readonly getSecrets?: () => readonly string[];
  readonly signal?: AbortSignal;
  /** Replaces the base system prompt text. Only for tests. */
  readonly systemInstruction?: string;
  /** Waits. Replaced in tests. Must resolve early when the signal aborts. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** First wait before a retry. Doubles on every further retry. */
  readonly backoffBaseMs?: number;
  /** The moment that decides which price schedule applies. Default: the current time. The setup passes the moment it resolved the prices at. */
  readonly now?: Date;
  /** Called after every turn and every run with the result so far. */
  readonly onUpdate?: (result: BenchmarkResult, progress: Progress) => void;
}

/**
 * Counts every request and enforces the limits (requests, reported tokens, estimated spend) before a
 * request is sent. Limits are checked BEFORE a call, so one request that is already in flight can
 * still take the total past a token or cost limit. A refused request is never sent and never recorded
 * as a model request.
 */
export class RequestGate implements LlmClient {
  count = 0;
  reportedTokens = 0;
  estimatedUsd = 0;
  budgetHit = false;
  budgetReason: BudgetReason | null = null;
  /** True once a response or failure left the spend unknown (no usage, or a timed out request). */
  private spendUnknown = false;

  constructor(
    private readonly inner: LlmClient,
    private readonly config: Pick<
      BenchmarkConfig,
      'maxTotalRequests' | 'maxTotalTokens' | 'maxEstimatedUsd' | 'pricing'
    >,
    private readonly signal?: AbortSignal,
    /**
     * The prices the spend limit uses for a model. Default: the configured prices for every model.
     * A benchmark passes the frozen pricing plan here, so a limit never uses a historical or future
     * comparison schedule and every request is priced with ITS model's prices.
     */
    private readonly spendPricing: (model: string) => PricingConfig | null = () => config.pricing,
  ) {}

  get cancelled(): boolean {
    return this.signal?.aborted ?? false;
  }

  /** Why no further request may start, or null when one may. model is the model of the request about to be sent. */
  limitReason(model?: string): BudgetReason | null {
    const c = this.config;
    if (this.count >= c.maxTotalRequests) {
      return 'requests';
    }
    if (c.maxTotalTokens !== null && this.reportedTokens >= c.maxTotalTokens) {
      return 'tokens';
    }
    if (c.maxEstimatedUsd !== null) {
      if (!(model === undefined ? c.pricing : this.spendPricing(model))) {
        return 'usd-needs-pricing';
      }
      if (this.spendUnknown) {
        return 'usd-unestimable';
      }
      if (this.estimatedUsd >= c.maxEstimatedUsd) {
        return 'usd';
      }
    }
    return null;
  }

  async generate(request: LlmRequest): Promise<LlmResponse> {
    if (this.cancelled) {
      throw new RequestNotSent('The benchmark was cancelled.', 'cancelled');
    }
    const reason = this.limitReason(request.model);
    if (reason) {
      this.budgetHit = true;
      this.budgetReason = reason;
      throw new RequestNotSent(BUDGET_MESSAGES[reason](this.config), 'budget');
    }
    this.count++;
    let response: LlmResponse;
    try {
      response = await this.inner.generate(request);
    } catch (error) {
      const kind = failureKindOf(error);
      if (kind === 'timeout' || kind === 'cancelled') {
        // The provider may have processed the request and billed it. We cannot know how much.
        this.spendUnknown = true;
      }
      throw error;
    }
    this.account(response, request.model);
    return response;
  }

  private account(response: LlmResponse, model: string): void {
    const usage = normalizeUsage(response.usageMetadata);
    const total =
      usage?.totalTokens ??
      (usage?.promptTokens != null
        ? usage.promptTokens + (usage.candidatesTokens ?? 0) + (usage.thoughtsTokens ?? 0)
        : null);
    if (total !== null) {
      this.reportedTokens += total;
    }
    const prices = this.spendPricing(model);
    if (this.config.maxEstimatedUsd !== null && prices) {
      const cost = estimateCost([{ usage, status: 'ok' } as unknown as RequestRecord], prices);
      if (cost.usd === null || !cost.complete) {
        // Partial knowledge still counts. But a request we cannot price completely means the spend is
        // no longer known, and we refuse to keep spending blindly.
        this.estimatedUsd += cost.usd ?? 0;
        this.spendUnknown = true;
      } else {
        this.estimatedUsd += cost.usd;
      }
    }
  }
}

const BUDGET_MESSAGES: Record<
  BudgetReason,
  (c: Pick<BenchmarkConfig, 'maxTotalRequests' | 'maxTotalTokens' | 'maxEstimatedUsd'>) => string
> = {
  requests: (c) =>
    `The request limit of ${c.maxTotalRequests} was reached. No further request was sent.`,
  tokens: (c) => `The token limit of ${c.maxTotalTokens} was reached. No further request was sent.`,
  usd: (c) =>
    `The estimated spend limit of ${c.maxEstimatedUsd} USD was reached. No further request was sent.`,
  'usd-unestimable': () =>
    'An estimated spend limit is set, but the spend can no longer be estimated (a response lacked usage, or a request timed out). No further request was sent.',
  'usd-needs-pricing': () =>
    'An estimated spend limit is set, but no pricing is configured. No request was sent.',
};

/** The display name of a condition: a control's name, or the strategy configuration's name. */
const nameOf = (id: string, settings: Readonly<Record<string, number>>): string =>
  isControl(id) ? CONDITION_NAMES[id] : configurationName(id, settings);

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** Rate-limit messages often say how long to wait. Otherwise back off exponentially, capped at one minute. */
export function retryDelayMs(error: string, attempt: number, baseMs: number): number {
  const hinted = /retry(?:\s+in|Delay"?:?\s*")\s*(\d+(?:\.\d+)?)\s*s/i.exec(error);
  if (hinted) {
    return Math.min(60_000, Math.ceil(Number(hinted[1]) * 1000));
  }
  return Math.min(60_000, baseMs * 2 ** (attempt - 1));
}

function datasetFor(turn: ScenarioTurn, config: BenchmarkConfig): EvaluationDataset {
  const c = turn.expectedConstraints;
  return {
    candidates: searchFlightDataset(
      c.origin ?? '',
      c.destination ?? '',
      c.date ?? '',
      config.datasetProfile,
    ),
    find: (id) => findFlightById(id, config.datasetProfile),
  };
}

const EVALUATED: readonly Verdict[] = [
  'correct',
  'suboptimal',
  'constraint-violation',
  'missing-selection',
  'invalid-selection',
  'model-failure',
];

const count = (items: readonly string[]): Record<string, number> => {
  const result: Record<string, number> = {};
  for (const item of items) {
    result[item] = (result[item] ?? 0) + 1;
  }
  return result;
};

/**
 * Decision counts and rates of a run.
 *  - decisionAccuracy: correct / evaluated, among decisions that could be judged.
 *  - completionRate: evaluated / planned.
 *  - endToEndSuccess: correct / planned. An unanswered decision is not a success.
 * A run that stopped early has a low completionRate and endToEndSuccess even if its decisionAccuracy
 * is 100%. Only runs with `complete` set are ranked.
 */
export function runMetrics(
  turns: readonly TurnResult[],
  records: readonly RequestRecord[],
  config: Pick<BenchmarkConfig, 'pricing'>,
  planned: number,
  endToEndMs: number,
  status: RunStatus,
  control = false,
): RunMetrics {
  const totals = summarizeRequests(records, config.pricing);
  const scored = turns.filter((t) => t.scored);
  const verdicts = scored.map((t) => t.evaluation?.verdict ?? null);
  const evaluated = verdicts.filter(
    (v): v is Verdict => v !== null && EVALUATED.includes(v),
  ).length;
  const correct = verdicts.filter((v) => v === 'correct').length;
  const unavailable = planned - evaluated;
  const failedKinds = scored.flatMap((t) => (t.failureKind ? [t.failureKind] : []));
  const accounting = accountTurns(turns, control, config.pricing);
  return {
    ...totals,
    accounting,
    efficiency: efficiencyOf(accounting, correct),
    hardConstraints: hardConstraintMetrics(scored, planned),
    memoryBreakdown: memoryBreakdown(scored),
    plannedDecisions: planned,
    attemptedDecisions: scored.filter((t) => t.attempts > 0).length,
    evaluatedDecisions: evaluated,
    correctDecisions: correct,
    incorrectDecisions: evaluated - correct,
    unavailableDecisions: unavailable,
    infrastructureErrors: verdicts.filter((v) => v === 'infrastructure-error').length,
    modelFailures: verdicts.filter((v) => v === 'model-failure').length,
    cancelledDecisions: scored.filter(
      (t) => t.status === 'cancelled' || t.failureKind === 'cancelled',
    ).length,
    decisionAccuracy: evaluated === 0 ? null : correct / evaluated,
    completionRate: planned === 0 ? null : evaluated / planned,
    endToEndSuccess: planned === 0 ? null : correct / planned,
    complete: status === 'completed' && unavailable === 0 && planned > 0,
    tokensPerCorrectDecision:
      correct > 0 && totals.totalTokens !== null ? totals.totalTokens / correct : null,
    costPerCorrectDecisionUsd:
      correct > 0 && totals.cost.usd !== null ? totals.cost.usd / correct : null,
    verdictCounts: count(verdicts.filter((v): v is Verdict => v !== null)),
    turnFailureKinds: count(failedKinds),
    requestFailureKinds: count(records.flatMap((r) => (r.failureKind ? [r.failureKind] : []))),
    endToEndMs,
  };
}

/** Runs a whole benchmark. It never throws for a failed run: failures are recorded in the result. */
export async function runBenchmark(
  requested: BenchmarkConfig,
  deps: RunnerDeps,
): Promise<BenchmarkResult> {
  const models = activeModels(requested);
  const notStarted = [
    ...modelProblems(requested),
    ...checkGenerationForModels(models, requested.generation).errors,
  ];
  if (notStarted.length > 0) {
    throw new Error(`The benchmark was not started. ${notStarted.join(' ')}`);
  }
  // Models that are configured but not active never reach the stored configuration.
  const config = normalizeConfig(requested);
  const scenario = scenarioById(config.scenarioId).build(config.length, {
    targetContextTokens: config.contextTargetTokens,
  });
  // Resolved ONCE: a stored result never recalculates its prices.
  const pricingPlan = resolvePricingPlan(
    {
      primaryModel: models[0],
      pricing: config.pricing,
      pricingByModel: config.pricingByModel,
      incomplete: config.incompletePricing,
    },
    models,
    deps.now,
  );
  const order = planOrder(config);
  const plans = order.plans;
  const gate = new RequestGate(
    deps.client,
    config,
    deps.signal,
    (model) => pricingPlan.models[model]?.spend ?? null,
  );
  const sleep = deps.sleep ?? defaultSleep;
  const startedAt = new Date().toISOString();
  const runs: RunRecord[] = [];
  const notes: string[] = [order.note];
  let status: BenchmarkResult['status'] = 'running';
  let refusedReason: BudgetReason | null = null;
  const spendUnpriced = models.filter((m) => !pricingPlan.models[m].spend);
  if (config.maxEstimatedUsd !== null && spendUnpriced.length > 0) {
    refusedReason = 'usd-needs-pricing';
    status = 'budget-exceeded';
    notes.push(
      BUDGET_MESSAGES['usd-needs-pricing'](config) +
        (models.length > 1 ? ` Missing for: ${spendUnpriced.join(', ')}.` : ''),
    );
  }
  for (const m of models) {
    notes.push(...pricingPlan.models[m].notes);
  }
  const provenance = buildProvenance(config);
  const fingerprint = datasetFingerprint();

  const snapshot = (current?: RunRecord, finishedAt: string | null = null): BenchmarkResult => ({
    schemaVersion: 5,
    status,
    startedAt,
    finishedAt,
    config,
    modelComparison: {
      enabled: config.compareModels,
      primaryModel: models[0],
      activeModels: models,
    },
    pricingPlan,
    provenance,
    versions: {
      datasetVersion: DATASET_VERSION,
      datasetSeed: DATASET_SEED,
      datasetFingerprint: fingerprint,
      scenarioVersion: scenario.version,
      scenarioName: scenario.scenarioName,
    },
    executionOrder: plans.map((p) => ({
      runIndex: p.runIndex,
      repetition: p.repetition,
      position: p.position,
      model: p.model,
      architecture: architectureOf(p.selection.id),
      strategyId: p.selection.id,
      configId: configurationId(p.selection.id, p.selection.settings),
      cellId: cellIdOf(
        p.model,
        architectureOf(p.selection.id),
        configurationId(p.selection.id, p.selection.settings),
      ),
    })),
    orderBalance: { balanced: order.balanced, rotations: order.rotations, note: order.note },
    runs: current ? [...runs, current] : [...runs],
    totalRequestsMade: gate.count,
    spend: {
      requests: gate.count,
      reportedTokens: gate.reportedTokens,
      estimatedUsd:
        config.maxEstimatedUsd !== null && spendUnpriced.length === 0 ? gate.estimatedUsd : null,
      budgetReason: refusedReason ?? gate.budgetReason,
    },
    cancellation: {
      requested: gate.cancelled,
      requestsAbortedInFlight: [...runs, ...(current ? [current] : [])].reduce(
        (n, r) => n + r.requests.filter((q) => q.abortedInFlight).length,
        0,
      ),
      note: gate.cancelled
        ? 'Cancellation was requested. A request that was in flight was aborted on the client side, but the provider may already have processed and billed it. Its usage is unknown unless the record shows it.'
        : 'Cancellation was not requested.',
    },
    notes,
  });

  for (const plan of status === 'running' ? plans : []) {
    if (gate.cancelled || status !== 'running') {
      break;
    }
    if (plan.runIndex > 1 && config.delayBetweenRunsMs > 0) {
      await sleep(config.delayBetweenRunsMs, deps.signal);
      if (gate.cancelled) {
        break;
      }
    }
    const run = await executeRun(
      plan,
      scenario,
      config,
      pricingPlan,
      deps,
      gate,
      sleep,
      (partial, progress) =>
        deps.onUpdate?.(snapshot(partial), {
          ...progress,
          completedRuns: runs.length,
          totalRuns: plans.length,
        }),
    );
    runs.push(run);
    // A failed run does not stop the benchmark: the runs are independent conversations.
    if (run.status === 'cancelled') {
      status = 'cancelled';
    } else if (run.status === 'budget-exceeded') {
      status = 'budget-exceeded';
    }
    deps.onUpdate?.(snapshot(), {
      runIndex: plan.runIndex,
      totalRuns: plans.length,
      completedRuns: runs.length,
      strategyId: plan.selection.id,
      configId: configurationId(plan.selection.id, plan.selection.settings),
      model: plan.model,
      strategyName: nameOf(plan.selection.id, plan.selection.settings),
      repetition: plan.repetition,
      turnIndex: 0,
      totalTurns: scenario.turns.length,
      requestsMade: gate.count,
    });
  }
  if (gate.cancelled && status === 'running') {
    status = 'cancelled';
  }
  if (status === 'running') {
    status = 'completed';
  }
  const unstarted = plans.length - runs.length;
  if (unstarted > 0) {
    notes.push(`${unstarted} planned run(s) never started because the benchmark was ${status}.`);
  }
  const result = snapshot(undefined, new Date().toISOString());
  deps.onUpdate?.(result, {
    runIndex: runs.length,
    totalRuns: plans.length,
    completedRuns: runs.length,
    strategyId: '',
    configId: '',
    model: '',
    strategyName: '',
    repetition: 0,
    turnIndex: 0,
    totalTurns: scenario.turns.length,
    requestsMade: gate.count,
  });
  return result;
}

/** Every flight ID in tool results already present in a history (injected context, for instance). */
function idsInHistory(agent: Agent): string[] {
  return agent.history.entries.flatMap((entry) =>
    (entry.content.parts ?? []).flatMap((part) => {
      const response = part.functionResponse?.response as
        { flights?: { id?: string }[] } | undefined;
      return (response?.flights ?? []).flatMap((f) => (typeof f.id === 'string' ? [f.id] : []));
    }),
  );
}

async function executeRun(
  plan: Plan,
  scenario: ScenarioInstance,
  baseConfig: BenchmarkConfig,
  pricingPlan: PricingPlan,
  deps: RunnerDeps,
  gate: RequestGate,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
  report: (partial: RunRecord, progress: Omit<Progress, 'completedRuns' | 'totalRuns'>) => void,
): Promise<RunRecord> {
  // Everything inside a run sees ITS model and ITS model's frozen estimate prices. The shared settings
  // (limits, generation, dataset, search order) are the same for every run.
  const config: BenchmarkConfig = {
    ...baseConfig,
    model: plan.model,
    pricing: pricingPlan.models[plan.model]?.estimate ?? null,
  };
  const architecture = architectureOf(plan.selection.id);
  const condition = conditionOf(plan.selection.id);
  const control = isControl(plan.selection.id);
  const configId = configurationId(plan.selection.id, plan.selection.settings);
  const strategyName = nameOf(plan.selection.id, plan.selection.settings);
  const hybrid = isHybridId(plan.selection.id);
  // Controls and hybrid architectures have no context strategy of their own: a plain full-history
  // strategy stands in for a control, and a hybrid agent brings its own memory.
  const strategy =
    control || hybrid
      ? createStrategy('full-history')
      : createStrategy(plan.selection.id, plan.selection.settings);
  const retries: RetryRecord[] = [];
  const turns: TurnResult[] = [];
  const sessionIds: string[] = [];
  const allRecords: RequestRecord[] = [];
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const plannedScored = scenario.turns.filter((t) => t.scored).length;
  let status: RunStatus = 'running';
  let error: string | null = null;
  let failureKind: FailureKind | null = null;
  const searchOrder =
    config.searchOrder === 'seeded-shuffle'
      ? { policy: 'seeded-shuffle' as const, seed: searchSeedFor(config.seed, plan.repetition) }
      : { policy: 'original' as const, seed: null };
  /** Flight IDs the current session has seen in tool results. Reset with the session. */
  let retrieved = new Set<string>();

  const newAgent = () => {
    const options: AgentOptions = {
      client: gate,
      systemInstruction: deps.systemInstruction ?? buildSystemPrompt(config.systemPromptVariant),
      getModel: () => config.model,
      strategy: control ? createStrategy('full-history') : strategy,
      datasetProfile: config.datasetProfile,
      resultOrder:
        searchOrder.policy === 'seeded-shuffle'
          ? { policy: 'seeded-shuffle', seed: searchOrder.seed }
          : { policy: 'original' },
      generation: config.generation,
      maxRequestsPerTurn: config.maxRequestsPerTurn,
      getSecrets: deps.getSecrets,
      signal: deps.signal,
      requestTimeoutMs: config.requestTimeoutMs ?? undefined,
    };
    const agent = hybrid
      ? new HybridAgent({
          ...options,
          architecture: plan.selection.id as HybridAgentOptions['architecture'],
        })
      : new Agent(options);
    sessionIds.push(agent.sessionId);
    retrieved = new Set<string>();
    return agent;
  };

  // Every run starts with a fresh agent, an empty history and empty strategy state.
  // Controls get a new agent for every scored turn instead.
  let agent = control ? null : newAgent();
  if (agent) {
    injectContext(agent, scenario.injectedContext);
    idsInHistory(agent).forEach((id) => retrieved.add(id));
  }

  const buildRun = (current: RunStatus): RunRecord => {
    const endedAt = current === 'running' ? null : new Date().toISOString();
    return {
      runId: `run-${plan.runIndex}`,
      runIndex: plan.runIndex,
      repetition: plan.repetition,
      positionInRepetition: plan.position,
      model: plan.model,
      modelVersions: [
        ...new Set(allRecords.flatMap((r) => (r.modelVersion ? [r.modelVersion] : []))),
      ],
      architecture,
      cellId: cellIdOf(plan.model, architecture, configId),
      strategyId: plan.selection.id,
      configId,
      strategyName,
      strategySettings: control || hybrid ? {} : strategy.config,
      condition,
      isReference: control,
      searchOrder,
      status: current,
      startedAt,
      endedAt,
      sessionIds: [...sessionIds],
      injectedTurns: control ? 0 : scenario.injectedContext.length,
      turns: [...turns],
      requests: [...allRecords],
      retries: [...retries],
      error,
      failureKind,
      metrics: runMetrics(
        turns,
        allRecords,
        config,
        plannedScored,
        performance.now() - started,
        current,
        control,
      ),
    };
  };

  for (const [index, turn] of scenario.turns.entries()) {
    const stopped = status !== 'running';
    if (stopped || (control && !turn.scored)) {
      turns.push(skippedTurn(turn, index, 'skipped'));
      continue;
    }
    if (gate.cancelled) {
      status = 'cancelled';
      failureKind = 'cancelled';
      turns.push(skippedTurn(turn, index, 'cancelled'));
      continue;
    }
    if (index > 0 && config.delayBetweenTurnsMs > 0) {
      await sleep(config.delayBetweenTurnsMs, deps.signal);
    }
    if (control) {
      agent = newAgent(); // a fresh session for every scored turn: no history at all
    }
    // The informed reference gets a full restatement. The stateless baseline gets the original message.
    const prompt =
      condition === 'informed-reference'
        ? (scenario.referencePrompts[turn.id] ?? turn.prompt)
        : turn.prompt;
    const outcome = await executeTurn(
      agent!,
      turn,
      index,
      prompt,
      config,
      deps,
      gate,
      sleep,
      retries,
      retrieved,
      scenario.turns,
    );
    turns.push(outcome.result);
    allRecords.push(
      ...(config.keepRequestSnapshots ? outcome.records : outcome.records.map(withoutSnapshots)),
    );
    if (outcome.stop) {
      status = outcome.stop;
      error = outcome.result.error;
      failureKind = outcome.result.failureKind;
    }
    report(buildRun('running'), {
      runIndex: plan.runIndex,
      strategyId: plan.selection.id,
      configId,
      model: plan.model,
      strategyName,
      repetition: plan.repetition,
      turnIndex: index + 1,
      totalTurns: scenario.turns.length,
      requestsMade: gate.count,
    });
  }
  const final: RunStatus = status === 'running' ? 'completed' : status;
  return buildRun(final);
}

/** Drops the bulky parts of a record. Usage, timing, purpose and the context report stay. */
function withoutSnapshots(record: RequestRecord): RequestRecord {
  return {
    ...record,
    requestSnapshot: { ...record.requestSnapshot, contents: [] },
    responseSnapshot: null,
    toolExecutions: record.toolExecutions.map((e) => {
      const r = (e.result ?? {}) as Record<string, unknown>;
      return {
        name: e.name,
        args: e.args,
        result: {
          ...(typeof r['count'] === 'number' && { count: r['count'] }),
          ...(r['selected'] === true && {
            selected: true,
            flight: { id: (r['flight'] as { id?: string })?.id },
          }),
          ...(typeof r['error'] === 'string' && { error: r['error'] }),
        },
      };
    }),
  };
}

function skippedTurn(
  turn: ScenarioTurn,
  index: number,
  status: 'skipped' | 'cancelled',
): TurnResult {
  const now = new Date().toISOString();
  return {
    turnId: turn.id,
    index,
    label: turn.label,
    scored: turn.scored,
    prompt: turn.prompt,
    status,
    attempts: 0,
    attemptTurnIds: [],
    requestIds: [],
    startedAt: now,
    endedAt: now,
    durationMs: 0,
    reply: null,
    error: null,
    failure: status === 'cancelled' ? 'cancelled' : null,
    failureKind: status === 'cancelled' ? 'cancelled' : null,
    evaluation: null,
    expectedConstraints: turn.expectedConstraints,
    objective: turn.objective,
    memoryDependent: turn.memory?.dependent ?? null,
    memoryAnalysis: null,
    selectionDiagnostics: null,
    claim: null,
    contextTokensAtStart: null,
    stateMismatches: null,
    extractionDiagnostics: null,
    hybrid: null,
    strategyState: null,
    metrics: summarizeRequests([]),
  };
}

async function executeTurn(
  agent: Agent,
  turn: ScenarioTurn,
  index: number,
  prompt: string,
  config: BenchmarkConfig,
  deps: RunnerDeps,
  gate: RequestGate,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
  retries: RetryRecord[],
  retrieved: Set<string>,
  scenarioTurns: readonly ScenarioTurn[],
): Promise<{
  result: TurnResult;
  records: RequestRecord[];
  stop: 'failed' | 'cancelled' | 'budget-exceeded' | null;
}> {
  const startedAt = new Date().toISOString();
  const before = agent.requests.length;
  const priorSelection = agent.tools.selectedFlightId;
  let durationMs = 0;
  let attempts = 0;
  let outcome = await attempt();

  async function attempt() {
    attempts++;
    const t0 = performance.now();
    const next = await agent.send(prompt);
    durationMs += performance.now() - t0;
    return next;
  }

  const retryable = (kind: FailureKind | undefined) =>
    kind !== undefined && INFRASTRUCTURE_FAILURES.includes(kind);
  // Only transport level failures are retried. Retrying what the model returned would be a
  // best-of-N selection that is applied to some failures and not to others.
  while (
    !outcome.ok &&
    retryable(outcome.kind) &&
    !gate.cancelled &&
    !gate.budgetHit &&
    attempts <= config.maxRetriesPerTurn
  ) {
    const waitedMs = retryDelayMs(outcome.error, attempts, deps.backoffBaseMs ?? 2000);
    retries.push({
      turnId: turn.id,
      attempt: attempts,
      kind: outcome.kind ?? null,
      error: outcome.error,
      waitedMs,
    });
    await sleep(waitedMs, deps.signal); // a deliberate pause: not part of durationMs
    if (gate.cancelled) {
      break;
    }
    outcome = await attempt();
  }

  const records = agent.requests.slice(before);
  const attemptTurnIds = [...new Set(records.map((r) => r.turnId))];
  const lastTurnId = records.at(-1)?.turnId;
  const failureKind: FailureKind | null = outcome.ok
    ? null
    : gate.cancelled
      ? 'cancelled'
      : gate.budgetHit
        ? 'budget'
        : (outcome.kind ?? 'api-error');
  const failure = outcome.ok
    ? null
    : failureKind === 'cancelled'
      ? 'cancelled'
      : failureKind === 'budget'
        ? 'budget'
        : (outcome.failure ?? 'api');

  // Only the successful attempt can have made a selection. Failed attempts were rolled back.
  const finalRecords = outcome.ok ? records.filter((r) => r.turnId === lastTurnId) : [];
  const infrastructureFailed =
    failureKind !== null &&
    (INFRASTRUCTURE_FAILURES.includes(failureKind) ||
      failureKind === 'cancelled' ||
      failureKind === 'budget');
  const modelFailed = failureKind !== null && MODEL_FAILURES.includes(failureKind);
  // A hybrid architecture decides locally. Its deterministic search and selection are recorded as local
  // executions (never as model function calls) and are read through the same selectFlight path.
  const hybrid = agent instanceof HybridAgent ? agent.lastTurn : null;
  const observation = observeSelections(
    finalRecords,
    !infrastructureFailed,
    retrieved,
    modelFailed,
    outcome.ok && hybrid ? hybrid.toolExecutions : [],
  );
  let evaluation: TurnEvaluation | null = null;
  if (failureKind !== 'cancelled' && failureKind !== 'budget') {
    evaluation = evaluateTurn(turn, observation, datasetFor(turn, config));
  }
  const selectionDiagnostics = outcome.ok ? diagnoseSelections(observation, priorSelection) : null;
  const claim = diagnoseClaim(
    outcome.ok ? outcome.reply : null,
    observation.validSelections.at(-1) ?? null,
    outcome.ok && turn.requiresSelection,
  );
  // The measured context size is the prompt of the first request that carries the whole input: the
  // main request of an LLM agent, or the one extraction request of a hybrid architecture.
  const firstMain = finalRecords.find((r) => r.purpose === (hybrid ? 'state-extraction' : 'main'));

  const state = agent.strategy.describeState();
  const stateMismatches =
    outcome.ok &&
    (agent.strategy.id === 'structured-state' || hybrid !== null) &&
    state?.structuredState
      ? compareState(
          state.structuredState as Record<string, unknown>,
          turn.expectedConstraints,
          turn.objective,
        )
      : null;
  // Evaluator side, after the decision: how the extraction compares with the expected requirements.
  const extractionDiagnostics =
    outcome.ok && hybrid
      ? classifyExtraction(
          (state?.structuredState as Record<string, unknown> | undefined) ?? null,
          {
            constraints: turn.expectedConstraints,
            objective: turn.objective,
            requiresSelection: turn.requiresSelection,
          },
          scenarioTurns
            .slice(0, index)
            .map((t) => ({ constraints: t.expectedConstraints, objective: t.objective })),
          hybrid.selectionRequested,
        )
      : null;

  const result: TurnResult = {
    turnId: turn.id,
    index,
    label: turn.label,
    scored: turn.scored,
    prompt,
    status:
      failureKind === 'cancelled' ? 'cancelled' : failureKind !== null ? 'failed' : 'completed',
    attempts,
    attemptTurnIds,
    requestIds: records.map((r) => r.requestId),
    startedAt,
    endedAt: new Date().toISOString(),
    durationMs,
    reply: outcome.ok ? outcome.reply : null,
    error: outcome.ok ? null : outcome.error,
    failure,
    failureKind,
    evaluation,
    expectedConstraints: turn.expectedConstraints,
    objective: turn.objective,
    memoryDependent: turn.memory?.dependent ?? null,
    // Evaluator side only. Computed from the dataset, never from anything the agent produced.
    memoryAnalysis: analyzeMemoryDependence(turn, {
      turns: scenarioTurns,
      candidatesFor: (c) =>
        searchFlightDataset(
          c.origin ?? '',
          c.destination ?? '',
          c.date ?? '',
          config.datasetProfile,
        ),
    }),
    selectionDiagnostics,
    claim,
    contextTokensAtStart: firstMain?.usage?.promptTokens ?? null,
    stateMismatches,
    extractionDiagnostics,
    hybrid,
    strategyState: state ? sanitizeSnapshot(state, deps.getSecrets?.() ?? []) : null,
    metrics: summarizeRequests(records, config.pricing),
  };
  const stop =
    failureKind === null
      ? null
      : failureKind === 'cancelled'
        ? 'cancelled'
        : failureKind === 'budget'
          ? 'budget-exceeded'
          : 'failed';
  return { result, records, stop };
}

export { REFERENCE_ID };
