import { sanitizeSnapshot } from '../agent/sanitize';
import { describeOutcomeDetail } from '../agent/hybrid/types';
import type { Content, RequestRecord } from '../agent/types';
import { APP_VERSION, EXPORT_SCHEMA_VERSION } from '../shared/version';
import { ACCOUNTING_NOTE } from './accounting';
import { summarizeStrategies, type StrategySummary } from './aggregate';
import { constraintRows } from './decision-quality';
import { CLASSIFICATION_POLICY } from '../scenarios/memory-dependence';
import type { Efficiency, ResourceAccounting } from './accounting';
import type { HardConstraintMetrics, MemoryBreakdown } from './decision-quality';
import type { BenchmarkResult, RunRecord, TurnResult } from './types';
import type { UsageTotals } from './usage-totals';

/**
 * Three levels of export, so a small question never needs the large file:
 *
 *  1. Summary (JSON + strategy CSV): configuration, provenance, per-condition reliability and results.
 *  2. Detailed (JSON + run CSV + turn CSV): every run and every turn with verdicts and diagnostics.
 *  3. Diagnostic (NDJSON): every request, optionally with the exact messages that were sent.
 *
 * The diagnostic export is a stream of one JSON object per line, written in pieces and never as one
 * string. Messages are stored once per run (`type: "content"`) and each request lists the IDs of the
 * messages it sent, so the file grows linearly with the conversation instead of quadratically.
 */

export interface ExportOptions {
  /** Extra secrets to redact, such as the loaded API key. */
  readonly secrets?: readonly string[];
  /** Diagnostic export only: include the exact messages and raw responses of every request. */
  readonly includeSnapshots?: boolean;
}

/** Keys that could carry credentials. They are removed wherever they appear. */
const CREDENTIAL_KEY =
  /^(api[-_]?key|x-goog-api-key|authorization|proxy-authorization|credentials?|secret|password|bearer|cookie)$/i;

function dropCredentials(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(dropCredentials);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !CREDENTIAL_KEY.test(key))
        .map(([key, v]) => [key, dropCredentials(v)]),
    );
  }
  return value;
}

/**
 * Removes credential-like keys and redacts key-shaped strings and the given secrets.
 * `keepKeys` is for message content and tool results, which are data: a field that happens to be
 * called "password" in a tool result is not a credential of this app and must not disappear from the
 * record. Key-shaped strings and the loaded key are still redacted there, by value.
 */
function clean(value: unknown, options: ExportOptions, keepKeys = false): unknown {
  return sanitizeSnapshot(keepKeys ? value : dropCredentials(value), options.secrets ?? []);
}

function header(result: BenchmarkResult, kind: string, options: ExportOptions) {
  return {
    format: 'context-engineering-lab-benchmark',
    kind,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    includesRequestSnapshots: kind === 'diagnostic' ? (options.includeSnapshots ?? false) : false,
    status: result.status,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    config: result.config,
    modelComparison: result.modelComparison,
    pricingPlan: result.pricingPlan,
    provenance: result.provenance,
    versions: result.versions,
    executionOrder: result.executionOrder,
    orderBalance: result.orderBalance,
    spend: result.spend,
    cancellation: result.cancellation,
    totalRequestsMade: result.totalRequestsMade,
    notes: result.notes,
    methodology: {
      accountingNote: ACCOUNTING_NOTE,
      memoryClassificationPolicy: CLASSIFICATION_POLICY,
      memoryClassificationCaveat:
        'Even strong counterfactual dependence does not prove that a correct answer involved memory retrieval. A model can guess correctly or use another cue.',
      hardConstraintSatisfaction:
        'Satisfied when the final successful selection exists and meets every mandatory constraint, optimal or not. Same evaluated denominator as decision accuracy.',
      compatibility:
        'Schema 5 changes the hybrid turn diagnostics only: the hybrid outcome "no-eligible" is split into no-eligible-candidate, incomplete-route, unknown-airport, search-error and selection-rejected (selected, not-requested and invalid-output keep their meaning), turn details gain outcomeDetail, currentSearchOnly and expiredFields, and the turns CSV gains hybrid_outcome_detail, hybrid_current_search_only and hybrid_expired_fields. The config gains incompletePricing (models whose manual prices were incomplete, with the missing categories; they have no cost estimate). In the pricing plan, the spend limit of a model with a verified applicable preset now always uses that preset, even when the estimate uses edited manual prices. Estimates and spend limits of a model are never completed with zero prices. No evaluation field changed. Schema 4 adds the experimental cell (model, architecture, condition): modelComparison, pricingPlan (frozen per-model prices), cellId, model, modelVersions and architecture on every run and condition, and hybrid turn details. Schema 3 fields keep their names and meaning. Breaking changes of schema 4: schemaVersion is 4; config gains compareModels, comparisonModels and pricingByModel; summaries group by cellId (identical to configId when one model is active); executionOrder entries gain model, architecture and cellId; the runs CSV column "model" is now the model of the run and "pricing_config" the prices of that run model; the strategies CSV has one row per cell. A benchmark without model comparison has exactly one active model and one cell per condition.',
    },
  };
}

function summarizeResult(result: unknown) {
  const r = (result ?? {}) as Record<string, unknown>;
  return {
    ...(typeof r['count'] === 'number' && { count: r['count'] }),
    ...(r['selected'] === true && { selectedFlightId: (r['flight'] as { id?: string })?.id }),
    ...(typeof r['error'] === 'string' && { error: r['error'] }),
  };
}

const runHeader = ({ turns, requests, ...rest }: RunRecord) => rest;

function strategyBrief(s: StrategySummary) {
  return {
    cellId: s.cellId,
    model: s.model,
    architecture: s.architecture,
    modelVersions: s.modelVersions,
    modelVersionDiffers: s.modelVersionDiffers,
    strategyId: s.strategyId,
    configId: s.configId,
    settings: s.settings,
    strategyName: s.strategyName,
    conditionName: s.conditionName,
    condition: s.condition,
    isReference: s.isReference,
    reliability: s.reliability,
    completeRuns: s.completedRuns,
    incompleteRuns: s.incompleteRuns,
    accuracyOfCompleteRuns: s.accuracy,
    inputTokens: s.inputTokens,
    outputTokens: s.outputTokens,
    totalTokens: s.totalTokens,
    requests: s.requests,
    latencyMs: s.latencyMs,
    costUsd: s.costUsd,
    costPerCorrectPooledUsd: s.costPerCorrectPooledUsd,
    tokensPerCorrectPooled: s.tokensPerCorrectPooled,
    totalsOfCompleteRuns: s.totals,
    totalsOfAllRuns: s.totalsAllRuns,
    resourceAccounting: {
      completeRuns: s.accounting,
      allRuns: s.accountingAllRuns,
      efficiencyOfCompleteRuns: s.efficiency,
    },
    hardConstraintSatisfaction: s.hardConstraints,
    accuracyByMemoryDependence: s.memoryBreakdown,
  };
}

/** Level 1. Small and easy to consume. */
export function exportSummaryJson(result: BenchmarkResult, options: ExportOptions = {}): string {
  const body = {
    ...header(result, 'summary', options),
    strategies: summarizeStrategies(result).map(strategyBrief),
    runs: result.runs.map(runHeader),
  };
  return JSON.stringify(clean(body, options), null, 2);
}

/** Level 2. Every run with every turn, verdict and diagnostic. No individual requests. */
export function exportDetailedJson(result: BenchmarkResult, options: ExportOptions = {}): string {
  const body = {
    ...header(result, 'detailed', options),
    runs: result.runs.map(({ requests, ...run }) => ({
      ...run,
      requestIds: requests.map((r) => r.requestId),
    })),
  };
  return JSON.stringify(clean(body, options), null, 2);
}

/** Splits `text` lines into a list of strings, one per line, each ending with a newline. */
const line = (value: unknown, options: ExportOptions, keepKeys = false): string =>
  `${JSON.stringify(clean(value, options, keepKeys))}\n`;

function exportRequest(
  record: RequestRecord,
  includeSnapshots: boolean,
  ids: Map<Content, number>,
) {
  const { requestSnapshot, responseSnapshot, toolExecutions, ...rest } = record;
  return {
    ...rest,
    toolExecutions: includeSnapshots
      ? toolExecutions
      : toolExecutions.map((e) => ({
          name: e.name,
          args: e.args,
          resultSummary: summarizeResult(e.result),
        })),
    ...(includeSnapshots && {
      requestSnapshot: {
        model: requestSnapshot.model,
        config: requestSnapshot.config,
        contentIds: requestSnapshot.contents.map((c) => ids.get(c as Content)),
      },
      responseSnapshot,
    }),
  };
}

/**
 * Level 3. Returns the file as a list of lines. Join them into a Blob, never into one string:
 * `new Blob(exportDiagnosticNdjson(result))`.
 */
export function exportDiagnosticNdjson(
  result: BenchmarkResult,
  options: ExportOptions = {},
): string[] {
  const includeSnapshots = options.includeSnapshots ?? false;
  const lines: string[] = [line(header(result, 'diagnostic', options), options)];
  for (const run of result.runs) {
    lines.push(line({ type: 'run', ...runHeader(run) }, options));
    for (const turn of run.turns) {
      lines.push(line({ type: 'turn', runId: run.runId, ...turn }, options));
    }
    const ids = new Map<Content, number>();
    for (const record of run.requests) {
      if (includeSnapshots) {
        for (const content of record.requestSnapshot.contents) {
          if (!ids.has(content as Content)) {
            ids.set(content as Content, ids.size + 1);
            lines.push(
              line({ type: 'content', runId: run.runId, id: ids.size, content }, options, true),
            );
          }
        }
      }
      // Metadata loses credential-like keys. The data parts (tool results, raw response) keep their
      // keys and are only redacted by value.
      const { toolExecutions, responseSnapshot, ...metadata } = exportRequest(
        record,
        includeSnapshots,
        ids,
      ) as ReturnType<typeof exportRequest> & { responseSnapshot?: unknown };
      lines.push(
        `${JSON.stringify({
          type: 'request',
          runId: run.runId,
          ...(clean(metadata, options) as object),
          toolExecutions: clean(toolExecutions, options, true),
          ...(responseSnapshot !== undefined && {
            responseSnapshot: clean(responseSnapshot, options, true),
          }),
        })}\n`,
      );
    }
  }
  return lines;
}

/** Spreadsheet programs run text that starts with one of these characters as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value: unknown): string {
  if (value === null || value === undefined) {
    return ''; // absent stays empty, so it is never confused with 0
  }
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (typeof value !== 'number' && typeof value !== 'boolean' && FORMULA_START.test(text)) {
    text = `'${text}`; // a leading apostrophe makes spreadsheets show it as text
  }
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  return [header.join(','), ...rows.map((row) => row.map(cell).join(','))].join('\n') + '\n';
}

const TOTAL_HEADER = [
  'requests',
  'main_requests',
  'summarization_requests',
  'state_extraction_requests',
  'failed_requests',
  'tool_calls',
  'search_flights_calls',
  'input_tokens',
  'reported_cached_tokens',
  'input_tokens_with_cache_metadata',
  'input_tokens_without_cache_metadata',
  'cache_metadata_coverage',
  'reported_cached_input_ratio',
  'conditional_cached_ratio',
  'confirmed_uncached_input_tokens',
  'estimated_uncached_input_tokens_missing_as_zero',
  'output_tokens',
  'thinking_tokens',
  'tool_use_prompt_tokens',
  'total_tokens',
  'cumulative_latency_ms',
  'latest_prompt_tokens',
  'max_prompt_tokens',
  'usage_incomplete',
  'incomplete_usage_requests',
  'estimated_cost_usd',
  'assumed_cost_usd',
  'cost_complete',
];

function totalCells(t: UsageTotals): unknown[] {
  return [
    t.requests,
    t.requestsByPurpose.main,
    t.requestsByPurpose.summarization,
    t.requestsByPurpose['state-extraction'],
    t.failedRequests,
    t.toolCalls,
    t.searchFlightsCalls,
    t.inputTokens,
    t.cachedTokens,
    t.inputTokensWithCacheMetadata,
    t.inputTokensWithoutCacheMetadata,
    t.cacheMetadataCoverage,
    t.reportedCachedRatio,
    t.conditionalCachedRatio,
    t.confirmedUncachedInputTokens,
    t.estimatedUncachedInputTokens,
    t.outputTokens,
    t.thinkingTokens,
    t.toolUseTokens,
    t.totalTokens,
    Math.round(t.cumulativeLatencyMs),
    t.latestPromptTokens,
    t.maxPromptTokens,
    t.usageIncomplete,
    t.incompleteUsageRequests,
    t.cost.usd,
    t.cost.assumedUsd,
    t.cost.complete,
  ];
}

const SCOPE_FIELDS = [
  'requests',
  'tool_calls',
  'search_flights_calls',
  'input_tokens',
  'reported_cached_tokens',
  'output_tokens',
  'thinking_tokens',
  'total_tokens',
  'cumulative_latency_ms',
  'estimated_cost_usd',
  'cost_complete',
];

const scopeHeader = (prefix: string) => SCOPE_FIELDS.map((f) => `${prefix}_${f}`);

const scopeCells = (t: UsageTotals): unknown[] => [
  t.requests,
  t.toolCalls,
  t.searchFlightsCalls,
  t.inputTokens,
  t.cachedTokens,
  t.outputTokens,
  t.thinkingTokens,
  t.totalTokens,
  Math.round(t.cumulativeLatencyMs),
  t.cost.usd,
  t.cost.complete,
];

const ACCOUNTING_HEADER = [
  'planned_turns',
  'executed_turns',
  'executed_scored_turns',
  'executed_unscored_turns',
  'skipped_turns',
  'skipped_by_design_turns',
  'not_reached_turns',
  ...scopeHeader('all'),
  ...scopeHeader('scored'),
  ...scopeHeader('unscored'),
  'total_conversation_tokens',
  'scored_turn_tokens',
  'unscored_turn_tokens',
  'total_conversation_cost_usd',
  'scored_turn_cost_usd',
  'unscored_turn_cost_usd',
  'total_tokens_per_correct_decision',
  'scored_tokens_per_correct_decision',
  'total_cost_per_correct_decision_usd',
  'scored_cost_per_correct_decision_usd',
];

function accountingCells(a: ResourceAccounting, e: Efficiency): unknown[] {
  return [
    a.turns.planned,
    a.turns.executed,
    a.turns.executedScored,
    a.turns.executedUnscored,
    a.turns.skipped,
    a.turns.skippedByDesign,
    a.turns.notReached,
    ...scopeCells(a.all),
    ...scopeCells(a.scored),
    ...scopeCells(a.unscored),
    e.totalConversationTokens,
    e.scoredTurnTokens,
    e.unscoredTurnTokens,
    e.totalConversationCostUsd,
    e.scoredTurnCostUsd,
    e.unscoredTurnCostUsd,
    e.totalTokensPerCorrectDecision,
    e.scoredTokensPerCorrectDecision,
    e.totalCostPerCorrectDecisionUsd,
    e.scoredCostPerCorrectDecisionUsd,
  ];
}

const QUALITY_HEADER = [
  'hcsr_evaluated_decisions',
  'hcsr_satisfied',
  'hcsr_rate',
  'hcsr_optimal',
  'hcsr_valid_but_suboptimal',
  'hcsr_constraint_violations',
  'hcsr_missing_selections',
  'hcsr_invalid_selections',
  'hcsr_model_failures',
  'hcsr_unavailable_decisions',
  'hcsr_infrastructure_unavailable',
  'conditional_optimality_rate',
  'constraint_diagnostics',
  'memory_strong_evaluated',
  'memory_strong_correct',
  'memory_weak_evaluated',
  'memory_weak_correct',
  'memory_independent_evaluated',
  'memory_independent_correct',
  'memory_unclassified_evaluated',
  'memory_unclassified_correct',
];

function qualityCells(h: HardConstraintMetrics, b: MemoryBreakdown): unknown[] {
  return [
    h.evaluatedDecisions,
    h.satisfied,
    h.rate,
    h.optimal,
    h.validButSuboptimal,
    h.constraintViolations,
    h.missingSelections,
    h.invalidSelections,
    h.modelFailures,
    h.unavailable,
    h.infrastructureUnavailable,
    h.conditionalOptimalityRate,
    constraintRows(h),
    b.strong.evaluated,
    b.strong.correct,
    b.weak.evaluated,
    b.weak.correct,
    b.independent.evaluated,
    b.independent.correct,
    b.unclassified.evaluated,
    b.unclassified.correct,
  ];
}

function context(result: BenchmarkResult, model: string = result.modelComparison.primaryModel) {
  const c = result.config;
  const p = result.provenance;
  const plan = result.pricingPlan.models[model];
  return {
    header: [
      'app_version',
      'export_schema_version',
      'model_comparison_enabled',
      'active_models',
      'model',
      'dataset_version',
      'dataset_seed',
      'dataset_fingerprint',
      'dataset_profile',
      'scenario_id',
      'scenario_version',
      'scenario_length',
      'order_policy',
      'randomization_seed',
      'order_balanced',
      'search_order_policy',
      'system_prompt_variant',
      'system_prompt_version',
      'system_prompt_hash',
      'tool_declarations_hash',
      'git_commit',
      'git_working_tree_dirty',
      'genai_sdk_version',
      'generation_settings_configured',
      'pricing_config',
      'pricing_preset_id',
      'pricing_source',
      'pricing_schedule_differs_from_applicable',
      'pricing_start_date',
      'cache_interpretation',
    ],
    cells: [
      p.appVersion,
      p.exportSchemaVersion,
      result.modelComparison.enabled,
      result.modelComparison.activeModels.join(';'),
      model,
      result.versions.datasetVersion,
      result.versions.datasetSeed,
      result.versions.datasetFingerprint,
      c.datasetProfile,
      c.scenarioId,
      result.versions.scenarioVersion,
      c.length,
      c.order,
      c.seed,
      result.orderBalance.balanced,
      c.searchOrder,
      p.systemPrompt.variant,
      p.systemPrompt.version,
      p.systemPrompt.hash,
      p.toolDeclarations.hash,
      p.build.gitCommit,
      p.build.workingTreeDirty,
      p.build.genaiSdkVersion,
      c.generation,
      plan?.estimate ?? null,
      plan?.estimatePresetId ?? null,
      plan?.estimateSource ?? null,
      plan?.differsFromApplicable ?? null,
      result.pricingPlan.startDate,
      'reported-cached-over-all-input-v1',
    ] as unknown[],
  };
}

/** One row per run, with the full configuration, so a run can be analysed on its own. */
export function exportRunsCsv(result: BenchmarkResult): string {
  const ctx = context(result); // the column names are the same for every model
  const header = [
    'run_id',
    'execution_position',
    'repetition',
    'position_in_repetition',
    'strategy_id',
    'config_id',
    'cell_id',
    'architecture',
    'requested_model_id',
    'returned_model_versions',
    'strategy_name',
    'condition',
    'is_control',
    'strategy_settings',
    'include_previous_assistant_response',
    ...ctx.header,
    'search_order_seed',
    'status',
    'complete',
    'failure_kind',
    'started_at',
    'ended_at',
    'planned_decisions',
    'attempted_decisions',
    'evaluated_decisions',
    'correct_decisions',
    'incorrect_decisions',
    'unavailable_decisions',
    'infrastructure_errors',
    'model_failures',
    'cancelled_decisions',
    'decision_accuracy',
    'completion_rate',
    'end_to_end_success',
    'end_to_end_ms',
    'tokens_per_correct_decision',
    'cost_per_correct_decision_usd',
    'retries',
    'error',
    ...TOTAL_HEADER,
    ...ACCOUNTING_HEADER,
    ...QUALITY_HEADER,
  ];
  const rows = result.runs.map((r) => [
    r.runId,
    r.runIndex,
    r.repetition,
    r.positionInRepetition,
    r.strategyId,
    r.configId,
    r.cellId,
    r.architecture,
    r.model,
    r.modelVersions.join(';'),
    r.strategyName,
    r.condition,
    r.isReference,
    r.strategySettings,
    r.strategySettings['includePreviousAssistantResponse'] === undefined
      ? null
      : r.strategySettings['includePreviousAssistantResponse'] === 1,
    ...context(result, r.model).cells,
    r.searchOrder.seed,
    r.status,
    r.metrics.complete,
    r.failureKind,
    r.startedAt,
    r.endedAt,
    r.metrics.plannedDecisions,
    r.metrics.attemptedDecisions,
    r.metrics.evaluatedDecisions,
    r.metrics.correctDecisions,
    r.metrics.incorrectDecisions,
    r.metrics.unavailableDecisions,
    r.metrics.infrastructureErrors,
    r.metrics.modelFailures,
    r.metrics.cancelledDecisions,
    r.metrics.decisionAccuracy,
    r.metrics.completionRate,
    r.metrics.endToEndSuccess,
    Math.round(r.metrics.endToEndMs),
    r.metrics.tokensPerCorrectDecision,
    r.metrics.costPerCorrectDecisionUsd,
    r.retries.length,
    r.error,
    ...totalCells(r.metrics),
    ...accountingCells(r.metrics.accounting, r.metrics.efficiency),
    ...qualityCells(r.metrics.hardConstraints, r.metrics.memoryBreakdown),
  ]);
  return csv(header, rows);
}

/** One row per turn of every run. */
export function exportTurnsCsv(result: BenchmarkResult): string {
  const header = [
    'run_id',
    'repetition',
    'strategy_id',
    'config_id',
    'cell_id',
    'architecture',
    'model',
    'condition',
    'turn_index',
    'turn_id',
    'label',
    'scored',
    'memory_dependent',
    'memory_class',
    'memory_class_decided_by',
    'memory_scenario_flag_overstated',
    'counterfactual_expected_flight_ids',
    'counterfactual_tests',
    'retained_requirements',
    'max_retention_distance_from_introduction',
    'max_retention_distance_from_last_statement',
    'hard_constraints_pass',
    'status',
    'attempts',
    'failure',
    'failure_kind',
    'verdict',
    'passed',
    'selected_flight_id',
    'expected_flight_ids',
    'selection_made_this_turn',
    'selected_flight_exists',
    'hard_constraints_satisfied',
    'objective_satisfied',
    'violated_constraints',
    'selection_attempts',
    'selection_rejected',
    'selection_no_call',
    'selection_multiple',
    'selection_replaced_within_turn',
    'selection_repeated_same_within_turn',
    'selection_replaced_prior',
    'selection_repeated_prior',
    'selection_final_not_retrieved',
    'claim_classification',
    'claimed_flight_ids',
    'claim_excerpt',
    'context_tokens_at_start',
    'state_mismatch_fields',
    'duration_ms',
    'error',
    'hybrid_selection_requested',
    'hybrid_selection_intent_correct',
    'hybrid_outcome',
    'hybrid_outcome_detail',
    'hybrid_current_search_only',
    'hybrid_expired_fields',
    'hybrid_candidates_retrieved',
    'hybrid_eligible_candidates',
    'hybrid_objective',
    'hybrid_objective_defaulted',
    'hybrid_model_latency_ms',
    'hybrid_local_computation_ms',
    'hybrid_local_operations',
    'extraction_missing',
    'extraction_obsolete_retained',
    'extraction_wrong_value',
    'extraction_unexpected',
    'extraction_objective_mismatch',
    ...TOTAL_HEADER,
  ];
  const rows = result.runs.flatMap((run) =>
    run.turns.map((t: TurnResult) => [
      run.runId,
      run.repetition,
      run.strategyId,
      run.configId,
      run.cellId,
      run.architecture,
      run.model,
      run.condition,
      t.index + 1,
      t.turnId,
      t.label,
      t.scored,
      t.memoryDependent,
      t.memoryAnalysis?.classification,
      t.memoryAnalysis?.decidedBy,
      t.memoryAnalysis?.overstated,
      t.memoryAnalysis?.expectedFlightIds.join(';'),
      t.memoryAnalysis?.tests,
      t.memoryAnalysis?.retained,
      t.memoryAnalysis?.maxDistanceFromIntroduction,
      t.memoryAnalysis?.maxDistanceFromLastStatement,
      t.scored && t.evaluation ? t.evaluation.hardConstraintsSatisfied : null,
      t.status,
      t.attempts,
      t.failure,
      t.failureKind,
      t.evaluation?.verdict,
      t.evaluation?.passed,
      t.evaluation?.selectedFlightId,
      t.evaluation?.expectedFlightIds.join(';'),
      t.evaluation?.selectionMadeThisTurn,
      t.evaluation?.selectedFlightExists,
      t.evaluation?.hardConstraintsSatisfied,
      t.evaluation?.objectiveSatisfied,
      t.evaluation?.violatedConstraints.join(';'),
      t.selectionDiagnostics?.attempts,
      t.selectionDiagnostics?.rejectedSelections,
      t.selectionDiagnostics?.noSelectionCall,
      t.selectionDiagnostics?.multipleSelections,
      t.selectionDiagnostics?.replacedWithinTurn,
      t.selectionDiagnostics?.repeatedSameWithinTurn,
      t.selectionDiagnostics?.replacedPriorSelection,
      t.selectionDiagnostics?.repeatedPriorSelection,
      t.selectionDiagnostics?.finalSelectionNotRetrieved,
      t.claim?.classification,
      t.claim?.claimedFlightIds.join(';'),
      t.claim?.excerpt,
      t.contextTokensAtStart,
      t.stateMismatches?.map((m) => m.field).join(';'),
      Math.round(t.durationMs),
      t.error,
      t.hybrid?.selectionRequested,
      t.extractionDiagnostics?.selectionIntent.correct,
      t.hybrid?.outcome,
      t.hybrid?.outcomeDetail ? describeOutcomeDetail(t.hybrid.outcomeDetail) : null,
      t.hybrid?.currentSearchOnly?.join(';'),
      t.hybrid?.expiredFields.join(';'),
      t.hybrid?.candidatesRetrieved,
      t.hybrid?.eligibleCandidates,
      t.hybrid?.objective,
      t.hybrid?.objectiveDefaulted,
      t.hybrid?.modelLatencyMs === null || t.hybrid === null
        ? null
        : Math.round(t.hybrid.modelLatencyMs),
      t.hybrid ? Math.round(t.hybrid.localComputationMs) : null,
      t.hybrid?.localOperations.map((o) => o.name).join(';'),
      t.extractionDiagnostics?.counts.missing,
      t.extractionDiagnostics?.counts['obsolete-retained'],
      t.extractionDiagnostics?.counts['wrong-value'],
      t.extractionDiagnostics?.counts.unexpected,
      t.extractionDiagnostics?.counts.objective,
      ...totalCells(t.metrics),
    ]),
  );
  return csv(header, rows);
}

/** One row per condition. Ranking figures use complete runs only. Reliability uses every run. */
export function exportStrategiesCsv(result: BenchmarkResult): string {
  const header = [
    'cell_id',
    'model',
    'architecture',
    'returned_model_versions',
    'model_version_differs',
    'pricing_preset_id',
    'pricing_schedule_differs_from_applicable',
    'strategy_id',
    'config_id',
    'strategy_settings',
    'strategy_name',
    'condition_name',
    'condition',
    'is_control',
    'runs',
    'complete_runs',
    'incomplete_runs',
    'planned_decisions_all_runs',
    'evaluated_decisions_all_runs',
    'correct_decisions_all_runs',
    'completion_rate_all_runs',
    'end_to_end_success_all_runs',
    'decision_accuracy_all_runs',
    'turn_failure_kinds',
    'request_failure_kinds',
    'retries',
    'n_complete_runs',
    'decision_accuracy_complete_mean',
    'decision_accuracy_complete_sd',
    'input_tokens_complete_mean',
    'input_tokens_complete_sd',
    'output_tokens_complete_mean',
    'total_tokens_complete_mean',
    'total_tokens_complete_sd',
    'requests_complete_mean',
    'tool_calls_complete_mean',
    'latency_ms_complete_mean',
    'latency_ms_complete_sd',
    'reported_cached_input_ratio_complete',
    'cache_metadata_coverage_complete',
    'conditional_cached_ratio_complete',
    'reported_cached_input_ratio_all_runs',
    'cost_usd_complete_mean',
    'cost_per_correct_pooled_usd',
    'tokens_per_correct_pooled',
    'total_tokens_all_runs',
    'estimated_cost_all_runs_usd',
    'cost_complete_all_runs',
    'usage_incomplete',
    ...ACCOUNTING_HEADER.map((h) => `complete_runs_${h}`),
    ...QUALITY_HEADER.map((h) => `complete_runs_${h}`),
  ];
  const rows = summarizeStrategies(result).map((s) => [
    s.cellId,
    s.model,
    s.architecture,
    s.modelVersions.join(';'),
    s.modelVersionDiffers,
    result.pricingPlan.models[s.model]?.estimatePresetId ?? null,
    result.pricingPlan.models[s.model]?.differsFromApplicable ?? null,
    s.strategyId,
    s.configId,
    s.settings,
    s.strategyName,
    s.conditionName,
    s.condition,
    s.isReference,
    s.runs.length,
    s.completedRuns,
    s.incompleteRuns,
    s.reliability.plannedDecisions,
    s.reliability.evaluatedDecisions,
    s.reliability.correctDecisions,
    s.reliability.completionRate,
    s.reliability.endToEndSuccess,
    s.reliability.decisionAccuracy,
    s.reliability.turnFailureKinds,
    s.reliability.requestFailureKinds,
    s.reliability.retries,
    s.accuracy.n,
    s.accuracy.mean,
    s.accuracy.sd,
    s.inputTokens.mean,
    s.inputTokens.sd,
    s.outputTokens.mean,
    s.totalTokens.mean,
    s.totalTokens.sd,
    s.requests.mean,
    s.toolCalls.mean,
    s.latencyMs.mean,
    s.latencyMs.sd,
    s.totals.reportedCachedRatio,
    s.totals.cacheMetadataCoverage,
    s.totals.conditionalCachedRatio,
    s.totalsAllRuns.reportedCachedRatio,
    s.costUsd.mean,
    s.costPerCorrectPooledUsd,
    s.tokensPerCorrectPooled,
    s.totalsAllRuns.totalTokens,
    s.totalsAllRuns.cost.usd,
    s.totalsAllRuns.cost.complete,
    s.usageIncomplete,
    ...accountingCells(s.accounting, s.efficiency),
    ...qualityCells(s.hardConstraints, s.memoryBreakdown),
  ]);
  return csv(header, rows);
}
