import { strategyDefinition } from '../agent/strategies';
import { scenarioById } from '../scenarios';
import { isControl, type BenchmarkConfig } from './types';

export interface BenchmarkEstimate {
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
  let conversationTurns = 0;
  let minRequests = 0;
  let maxRequests = 0;
  for (const selection of config.strategies) {
    const perRun = isControl(selection.id) ? scored : turns;
    // Overhead: structured state asks once per turn, summarization at most once per turn.
    const overhead =
      selection.id === 'structured-state' ? 1 : selection.id === 'summarization' ? 1 : 0;
    if (!isControl(selection.id)) {
      strategyDefinition(selection.id); // throws for an unknown strategy
    }
    conversationTurns += perRun * config.repetitions;
    minRequests +=
      (perRun + (selection.id === 'structured-state' ? perRun : 0)) * config.repetitions;
    maxRequests += perRun * (config.maxRequestsPerTurn + overhead) * config.repetitions;
  }
  return {
    runs: config.strategies.length * config.repetitions,
    conversationTurns,
    scoredTurns: scored,
    minRequests,
    maxRequests,
    maxRequestsWithRetries: maxRequests * (1 + config.maxRetriesPerTurn),
  };
}
