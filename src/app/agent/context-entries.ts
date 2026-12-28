import { textOf } from './conversation-history';
import type { RequestSnapshot } from './types';

export type ContextEntryKind =
  'system' | 'user' | 'assistant' | 'tool-definition' | 'tool-call' | 'tool-result';

/** One item of the context sent to the model, prepared for display. */
export interface ContextEntry {
  readonly kind: ContextEntryKind;
  readonly label: string;
  /** Plain text, or the JSON of a tool call, result or definition. */
  readonly text: string;
  /** The exact object that was sent. */
  readonly raw: unknown;
}

const json = (value: unknown) => JSON.stringify(value) ?? '';

/** Lists everything the model saw in one request, in the order we assembled it. */
export function toContextEntries(snapshot: RequestSnapshot): ContextEntry[] {
  const entries: ContextEntry[] = [
    {
      kind: 'system',
      label: 'System instruction',
      text: snapshot.config.systemInstruction,
      raw: { systemInstruction: snapshot.config.systemInstruction },
    },
  ];

  for (const tool of snapshot.config.tools.flatMap((t) => t.functionDeclarations)) {
    entries.push({
      kind: 'tool-definition',
      label: `Tool definition: ${tool.name}`,
      text: json(tool),
      raw: tool,
    });
  }

  snapshot.contents.forEach((content, index) => {
    const n = index + 1;
    const isUser = content.role === 'user';
    // A function call or result is its own entry. Text parts of a message stay together.
    const text = textOf(content);
    if (text) {
      entries.push({
        kind: isUser ? 'user' : 'assistant',
        label: `${isUser ? 'User' : 'Assistant'} message #${n}`,
        text,
        raw: content,
      });
    }
    for (const part of content.parts ?? []) {
      if (part.functionCall) {
        entries.push({
          kind: 'tool-call',
          label: `Tool call #${n}: ${part.functionCall.name}`,
          text: json(part.functionCall.args ?? {}),
          raw: part,
        });
      } else if (part.functionResponse) {
        entries.push({
          kind: 'tool-result',
          label: `Tool result #${n}: ${part.functionResponse.name}`,
          text: json(part.functionResponse.response),
          raw: part,
        });
      }
    }
  });
  return entries;
}
