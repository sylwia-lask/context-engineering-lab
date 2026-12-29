import type { ConversationHistory } from './conversation-history';
import type { Content, HistoryEntry } from './types';

/**
 * Builds the context of the full-history strategy: every recorded message, unchanged.
 * The result is a deep copy, so strategies can drop or rewrite entries without touching the history.
 */
export function buildContext(source: ConversationHistory | readonly HistoryEntry[]): Content[] {
  const entries: readonly HistoryEntry[] = Array.isArray(source)
    ? source
    : (source as ConversationHistory).entries;
  return entries.map((entry) => structuredClone(entry.content));
}
