import { strategyDefinition } from '../agent/strategies';
import { scenarioById } from '../scenarios';
import { activeModels } from './experiment';
import { planOrder } from './order';
import { isContextStrategy, isControl, type BenchmarkConfig } from './types';

export interface BenchmarkEstimate {
  /** Active models. 1 unless model comparison is enabled. */
  readonly activeModels: number;
  /** Selected conditions (strategy configurations, controls, hybrid architectures) per model. */
  readonly conditionsPerModel: number;
  /** Experimental cells: active models x conditions. */
  readonly cells: number;
  readonly repetitions: number;
  /** Repetitions that make one complete balanced block (1 when the order is not counterbalanced). */
  readonly repetitionsForBalancedBlock: number;
  readonly runs: number;
  /** Conversation turns that will be sent to an agent across all runs. */
  readonly conversationTurns: number;
  readonly scoredTurns: number;
  /** The fewest model requests possible: one per turn, plus the overhead every turn needs. */
  readonly minRequests: number;
  /** The most main and overhead requests if every turn hits its per-turn limit, without retries. */
  readonly maxRequests: number;
  /** The same, if every turn were also retried the maximum number of times. */
  readonly maxRequestsWithRetries: number;
}

/** What starting this benchmark could cost, in conversation turns and model requests. */
export function estimateBenchmark(config: BenchmarkConfig): BenchmarkEstimate {
  const scenario = scenarioById(config.scenarioId).build(config.length, {
    targetContextTokens: config.contextTargetTokens,
  });
  const turns = scenario.turns.length;
  const scored = scenario.turns.filter((t) => t.scored).length;
  const models = activeModels(config).length;
  let conversationTurns = 0;
  let minRequests = 0;
  let maxRequests = 0;
  for (const selection of config.strategies) {
    const perRun = isControl(selection.id) ? scored : turns;
    // Overhead: structured state asks once per turn, summarization at most once per turn.
    const overhead =
      selection.id === 'structured-state' ? 1 : selection.id === 'summarization' ? 1 : 0;
    if (isContextStrategy(selection.id)) {
      strategyDefinition(selection.id); // throws for an unknown strategy
    }
    if (!isContextStrategy(selection.id) && !isControl(selection.id)) {
      // A hybrid architecture sends exactly one extraction request per turn and has no tool loop.
      conversationTurns += perRun * config.repetitions * models;
      minRequests += perRun * config.repetitions * models;
      maxRequests += perRun * config.repetitions * models;
      continue;
    }
    conversationTurns += perRun * config.repetitions * models;
    minRequests +=
      (perRun + (selection.id === 'structured-state' ? perRun : 0)) * config.repetitions * models;
    maxRequests += perRun * (config.maxRequestsPerTurn + overhead) * config.repetitions * models;
  }
  const cells = config.strategies.length * models;
  return {
    activeModels: models,
    conditionsPerModel: config.strategies.length,
    cells,
    repetitions: config.repetitions,
    repetitionsForBalancedBlock:
      config.order === 'counterbalanced' && cells > 1
        ? planOrder({ ...config, repetitions: 1 }).rotations
        : 1,
    runs: cells * config.repetitions,
    conversationTurns,
    scoredTurns: scored,
    minRequests,
    maxRequests,
    maxRequestsWithRetries: maxRequests * (1 + config.maxRetriesPerTurn),
  };
}
