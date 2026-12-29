import { textOf } from '../conversation-history';
import type { Content, HistoryEntry } from '../types';

/** The messages of one conversation turn, in order. A turn starts with a user message. */
export interface TurnGroup {
  readonly turnId: string;
  readonly entries: readonly HistoryEntry[];
  readonly injected: boolean;
}

/** Splits the history into turns. Entries of one turn are always next to each other. */
export function groupTurns(history: readonly HistoryEntry[]): TurnGroup[] {
  const groups: { turnId: string; entries: HistoryEntry[]; injected: boolean }[] = [];
  for (const entry of history) {
    const last = groups.at(-1);
    if (last && last.turnId === entry.turnId) {
      last.entries.push(entry);
    } else {
      groups.push({ turnId: entry.turnId, entries: [entry], injected: entry.injected });
    }
  }
  return groups;
}

/** Completed turns (everything before the current one) and the current turn. */
export function splitCurrent(
  history: readonly HistoryEntry[],
  currentTurnId: string,
): { completed: TurnGroup[]; current: TurnGroup } {
  const groups = groupTurns(history);
  const current = groups.find((g) => g.turnId === currentTurnId);
  return {
    completed: groups.filter((g) => g.turnId !== currentTurnId),
    current: current ?? { turnId: currentTurnId, entries: [], injected: false },
  };
}

export function hasToolParts(content: Content): boolean {
  return (content.parts ?? []).some((part) => part.functionCall || part.functionResponse);
}

export const copyContents = (entries: readonly HistoryEntry[]): Content[] =>
  entries.map((entry) => structuredClone(entry.content));

/** Adds a text part at the start of the first message, which is always a user message. */
export function prependText(contents: Content[], text: string): Content[] {
  if (contents.length === 0) {
    return [{ role: 'user', parts: [{ text }] }];
  }
  const [first, ...rest] = contents;
  return [{ ...first, parts: [{ text }, ...(first.parts ?? [])] }, ...rest];
}

/** The final answer of a turn: the last model message that is plain text. */
export function finalAnswer(group: TurnGroup): string {
  const answer = [...group.entries]
    .reverse()
    .find((entry) => entry.role === 'model' && !hasToolParts(entry.content));
  return answer ? textOf(answer.content) : '';
}

/** The first user message of a turn, which is what the person typed. */
export function userMessage(group: TurnGroup): string {
  const first = group.entries.find(
    (entry) => entry.role === 'user' && !hasToolParts(entry.content),
  );
  return first ? textOf(first.content) : '';
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text);

/**
 * Renders turns as plain text for a summarization request.
 * Tool calls are listed by name and arguments. Bulky tool results are reduced to one line.
 */
export function renderTranscript(groups: readonly TurnGroup[]): string {
  const lines: string[] = [];
  for (const group of groups) {
    for (const entry of group.entries) {
      for (const part of entry.content.parts ?? []) {
        if (part.functionCall) {
          lines.push(
            `[tool call] ${part.functionCall.name}(${JSON.stringify(part.functionCall.args ?? {})})`,
          );
        } else if (part.functionResponse) {
          lines.push(
            `[tool result] ${part.functionResponse.name}: ${describeResult(part.functionResponse.response)}`,
          );
        } else if (typeof part.text === 'string' && !part.thought) {
          lines.push(`${entry.role === 'user' ? 'User' : 'Assistant'}: ${part.text}`);
        }
      }
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

function describeResult(response: unknown): string {
  const result = (response ?? {}) as Record<string, unknown>;
  if (Array.isArray(result['flights'])) {
    return `returned ${result['flights'].length} flights`;
  }
  if (result['selected'] === true) {
    return `selected ${(result['flight'] as { id?: string } | undefined)?.id ?? 'a flight'}`;
  }
  return clip(JSON.stringify(response ?? null), 300);
}
