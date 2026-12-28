import type { ConversationHistory } from './conversation-history';
import type { Content } from './types';

/**
 * Builds the effective context: the contents that are actually sent to the model.
 *
 * Phase 1 uses the simplest strategy, full history. The result is a deep copy,
 * so any future strategy can drop or rewrite entries without touching the history.
 */
export function buildContext(history: ConversationHistory): Content[] {
  return history.entries.map((entry) => structuredClone(entry.content));
}
