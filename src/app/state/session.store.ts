import { Injectable, computed, signal } from '@angular/core';
import { Agent } from '../agent/agent';
import { GeminiClient } from '../agent/gemini-client';
import { textOf } from '../agent/conversation-history';
import { describeFlight } from '../agent/flights/flight-tools';
import { aggregateMetrics } from '../agent/metrics';
import { STEVE_SYSTEM_PROMPT } from '../agent/system-prompt';
import type { HistoryEntry, RequestRecord } from '../agent/types';
import { DEFAULT_MODEL } from './models';

/** One row in the chat. Tool calls and results are shown in the chat as collapsible rows. */
export type ChatItem =
  | { readonly id: string; readonly kind: 'user' | 'assistant'; readonly text: string }
  | {
      readonly id: string;
      readonly kind: 'tool-call';
      readonly name: string;
      readonly data: unknown;
    }
  | {
      readonly id: string;
      readonly kind: 'tool-result';
      readonly name: string;
      readonly data: unknown;
    };

function toChatItems(entry: HistoryEntry): ChatItem[] {
  const items: ChatItem[] = [];
  const text = textOf(entry.content);
  if (text) {
    items.push({
      id: `${entry.id}-text`,
      kind: entry.role === 'user' ? 'user' : 'assistant',
      text,
    });
  }
  (entry.content.parts ?? []).forEach((part, i) => {
    if (part.functionCall) {
      items.push({
        id: `${entry.id}-${i}`,
        kind: 'tool-call',
        name: part.functionCall.name ?? '',
        data: part.functionCall.args ?? {},
      });
    } else if (part.functionResponse) {
      items.push({
        id: `${entry.id}-${i}`,
        kind: 'tool-result',
        name: part.functionResponse.name ?? '',
        data: part.functionResponse.response,
      });
    }
  });
  return items;
}

/**
 * Connects the plain-TypeScript Agent to the UI by mirroring its state into signals.
 * The API key lives only in the private `apiKey` field below. Nothing else stores it.
 */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  private apiKey = '';
  private gemini: GeminiClient | null = null;

  private readonly agent = new Agent({
    systemInstruction: STEVE_SYSTEM_PROMPT,
    getModel: () => this.model(),
    getSecrets: () => (this.apiKey ? [this.apiKey] : []),
    onChange: () => this.syncFromAgent(),
    client: {
      generate: (request) => {
        if (!this.gemini) {
          throw new Error('Add a Gemini API key first.');
        }
        return this.gemini.generate(request);
      },
    },
  });

  readonly model = signal(DEFAULT_MODEL);
  readonly hasApiKey = signal(false);
  readonly keyDialogOpen = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Text in the message box. Example prompts write here. */
  readonly draft = signal('');

  readonly sessionId = signal(this.agent.sessionId);
  private readonly history = signal<readonly HistoryEntry[]>([]);
  readonly requests = signal<readonly RequestRecord[]>([]);

  readonly messages = computed<ChatItem[]>(() => this.history().flatMap(toChatItems));

  /** The flight Steve has selected, or null. Looked up in the fictional dataset by its ID. */
  private readonly selectedFlightId = signal<string | null>(null);
  readonly selectedFlight = computed(() => {
    const id = this.selectedFlightId();
    return id ? (describeFlight(id) ?? null) : null;
  });
  readonly metrics = computed(() => aggregateMetrics(this.requests()));

  /** The request the user pinned in the inspector. `null` means "follow the latest". */
  readonly pinnedRequestId = signal<string | null>(null);
  readonly selectedRequest = computed(() => {
    const requests = this.requests();
    return requests.find((r) => r.requestId === this.pinnedRequestId()) ?? requests.at(-1) ?? null;
  });

  setApiKey(key: string): void {
    const trimmed = key.trim();
    if (!trimmed) {
      return;
    }
    this.apiKey = trimmed;
    this.gemini = new GeminiClient(trimmed);
    this.hasApiKey.set(true);
    this.error.set(null);
  }

  clearApiKey(): void {
    this.apiKey = '';
    this.gemini = null;
    this.hasApiKey.set(false);
  }

  async send(): Promise<void> {
    const text = this.draft().trim();
    if (!text || this.busy() || !this.hasApiKey()) {
      return;
    }
    this.error.set(null);
    this.draft.set('');
    this.busy.set(true);
    const outcome = await this.agent.send(text);
    this.busy.set(false);
    if (!outcome.ok) {
      this.error.set(outcome.error);
      this.draft.set(text); // let the user retry without retyping
    }
  }

  reset(): void {
    if (this.busy()) {
      return;
    }
    this.agent.reset();
    this.pinnedRequestId.set(null);
    this.error.set(null);
    this.draft.set('');
  }

  private syncFromAgent(): void {
    this.sessionId.set(this.agent.sessionId);
    this.history.set([...this.agent.history.entries]);
    this.selectedFlightId.set(this.agent.tools.selectedFlightId);
    this.selectedFlightId.set(this.agent.tools.selectedFlightId);
    this.requests.set([...this.agent.requests]);
  }
}
