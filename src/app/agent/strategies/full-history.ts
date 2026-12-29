import { buildContext } from '../context';
import { splitCurrent } from './turns';
import type { BuiltContext, ContextStrategy, StrategyDefinition, TurnInput } from './strategy';

/** Strategy A, the baseline: every message, function call and function response is sent. */
export class FullHistory implements ContextStrategy {
  readonly id = 'full-history';
  readonly name = 'Full history';
  readonly config = {};

  build({ history, currentTurnId }: TurnInput): BuiltContext {
    const { completed, current } = splitCurrent(history, currentTurnId);
    return {
      contents: buildContext(history),
      turns: [
        ...completed.map((g) => ({ turnId: g.turnId, status: 'kept' as const, removedEntries: 0 })),
        { turnId: current.turnId, status: 'current' as const, removedEntries: 0 },
      ],
      removedToolEntries: 0,
      summary: null,
      structuredState: null,
    };
  }

  saveState = () => null;
  restoreState = () => undefined;
  reset = () => undefined;
  describeState = () => null;
}

export const FULL_HISTORY: StrategyDefinition = {
  id: 'full-history',
  name: 'Full history',
  description: 'Sends every message, tool call and tool result. The baseline.',
  settings: [],
  create: () => new FullHistory(),
};
