import type { Content, HistoryEntry } from '../types';
import { copyContents, hasToolParts, splitCurrent } from './turns';
import type { BuiltContext, ContextStrategy, StrategyDefinition, TurnInput } from './strategy';

/**
 * Removes the function call and function response PARTS of a message and keeps everything else.
 * A model message such as [text, functionCall] keeps its text. A message that has nothing left
 * (a pure function call or a pure function response) disappears.
 */
function withoutToolParts(entry: HistoryEntry): Content | null {
  const parts = (entry.content.parts ?? []).filter((p) => !p.functionCall && !p.functionResponse);
  return parts.length === 0
    ? null
    : { ...structuredClone(entry.content), parts: structuredClone(parts) };
}

/** Joins neighbouring messages of the same role, so removing tool messages leaves a normal dialogue. */
function mergeSameRole(contents: Content[]): Content[] {
  const merged: Content[] = [];
  for (const content of contents) {
    const last = merged.at(-1);
    if (last && last.role === content.role) {
      merged[merged.length - 1] = {
        ...last,
        parts: [...(last.parts ?? []), ...(content.parts ?? [])],
      };
    } else {
      merged.push(content);
    }
  }
  return merged;
}

/**
 * Strategy C: completed turns keep what the user typed and everything the assistant said in text.
 * Their tool calls and tool results are removed. The current turn stays complete.
 * There is no hidden cache of earlier search results: once removed, they are gone.
 */
export class ToolPruning implements ContextStrategy {
  readonly id = 'tool-pruning';
  readonly name = 'Tool result pruning';
  readonly config = {};

  build({ history, currentTurnId }: TurnInput): BuiltContext {
    const { completed, current } = splitCurrent(history, currentTurnId);
    let removedToolEntries = 0;
    const kept: Content[] = [];
    for (const group of completed) {
      for (const entry of group.entries) {
        if (hasToolParts(entry.content)) {
          removedToolEntries++;
        }
        const stripped = withoutToolParts(entry);
        if (stripped) {
          kept.push(stripped);
        }
      }
    }
    return {
      contents: [...mergeSameRole(kept), ...copyContents(current.entries)],
      turns: [
        ...completed.map((g) => {
          const removed = g.entries.filter((e) => hasToolParts(e.content)).length;
          return {
            turnId: g.turnId,
            status: removed > 0 ? ('tool-output-removed' as const) : ('kept' as const),
            removedEntries: removed,
          };
        }),
        { turnId: current.turnId, status: 'current' as const, removedEntries: 0 },
      ],
      removedToolEntries,
      summary: null,
      structuredState: null,
    };
  }

  saveState = () => null;
  restoreState = () => undefined;
  reset = () => undefined;
  describeState = () => null;
}

export const TOOL_PRUNING: StrategyDefinition = {
  id: 'tool-pruning',
  name: 'Tool result pruning',
  description:
    'Keeps every user message and all assistant text, but removes tool calls and results from completed turns.',
  settings: [],
  create: () => new ToolPruning(),
};
