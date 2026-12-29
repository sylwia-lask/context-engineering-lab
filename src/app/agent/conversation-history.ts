import type { Content, HistoryEntry } from './types';

/**
 * The original conversation, exactly as it happened.
 * Context strategies read from it but never modify it.
 */
export class ConversationHistory {
  private items: HistoryEntry[] = [];

  get entries(): readonly HistoryEntry[] {
    return this.items;
  }

  get length(): number {
    return this.items.length;
  }

  append(turnId: string, role: 'user' | 'model', content: Content, injected = false): HistoryEntry {
    const entry: HistoryEntry = {
      id: `msg-${this.items.length + 1}`,
      turnId,
      role,
      content: structuredClone({ ...content, role }),
      createdAt: new Date().toISOString(),
      injected,
    };
    this.items.push(entry);
    return entry;
  }

  /** Drops everything after the first `length` entries. Used to undo a turn whose request failed. */
  truncate(length: number): void {
    this.items = this.items.slice(0, length);
  }

  clear(): void {
    this.items = [];
  }
}

/** Returns the plain text of a content object, ignoring non-text parts. */
export function textOf(content: Content): string {
  return (content.parts ?? [])
    .filter((part) => typeof part.text === 'string' && !part.thought)
    .map((part) => part.text)
    .join('');
}
