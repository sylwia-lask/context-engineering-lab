import { copyContents, splitCurrent } from './turns';
import {
  resolveSettings,
  type BuiltContext,
  type ContextStrategy,
  type StrategyDefinition,
  type TurnInput,
} from './strategy';

/**
 * Strategy B: keep the last N completed turns plus the whole current turn.
 * Turns are kept or dropped as a unit, so a function call is never separated from its response,
 * and the current turn is never cut. Nothing from a dropped turn is carried over.
 */
export class SlidingWindow implements ContextStrategy {
  readonly id = 'sliding-window';
  readonly name = 'Sliding window';
  readonly config: Record<string, number>;

  constructor(private readonly windowTurns: number) {
    this.config = { windowTurns };
  }

  build({ history, currentTurnId }: TurnInput): BuiltContext {
    const { completed, current } = splitCurrent(history, currentTurnId);
    const firstKept = Math.max(0, completed.length - this.windowTurns);
    const kept = completed.slice(firstKept);
    return {
      contents: copyContents([...kept, current].flatMap((g) => g.entries)),
      turns: [
        ...completed.map((g, i) =>
          i < firstKept
            ? { turnId: g.turnId, status: 'discarded' as const, removedEntries: g.entries.length }
            : { turnId: g.turnId, status: 'kept' as const, removedEntries: 0 },
        ),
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

export const SLIDING_WINDOW: StrategyDefinition = {
  id: 'sliding-window',
  name: 'Sliding window',
  description:
    'Keeps the last N completed turns and the whole current turn. Older turns are dropped.',
  settings: [{ key: 'windowTurns', label: 'Completed turns kept', min: 0, max: 50, default: 2 }],
  create(settings) {
    return new SlidingWindow(resolveSettings(SLIDING_WINDOW, settings)['windowTurns']);
  },
};
