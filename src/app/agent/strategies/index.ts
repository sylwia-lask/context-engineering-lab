import { FULL_HISTORY } from './full-history';
import { SLIDING_WINDOW } from './sliding-window';
import { STRUCTURED_STATE } from './structured-state';
import { SUMMARIZATION } from './summarization';
import { TOOL_PRUNING } from './tool-pruning';
import type { ContextStrategy, StrategyDefinition } from './strategy';

/**
 * Every context strategy the app offers. To add one: write a class that implements
 * ContextStrategy, export a StrategyDefinition, and add it to this list. See CONTRIBUTING.md.
 */
export const STRATEGY_DEFINITIONS: readonly StrategyDefinition[] = [
  FULL_HISTORY,
  SLIDING_WINDOW,
  TOOL_PRUNING,
  SUMMARIZATION,
  STRUCTURED_STATE,
];

export const DEFAULT_STRATEGY_ID = FULL_HISTORY.id;

export function strategyDefinition(id: string): StrategyDefinition {
  const definition = STRATEGY_DEFINITIONS.find((d) => d.id === id);
  if (!definition) {
    throw new Error(`Unknown context strategy "${id}".`);
  }
  return definition;
}

/** A new strategy instance with its own empty state. */
export function createStrategy(
  id: string,
  settings?: Readonly<Record<string, number>>,
): ContextStrategy {
  return strategyDefinition(id).create(settings);
}

export type { ContextStrategy, StrategyDefinition } from './strategy';
export { resolveSettings } from './strategy';
