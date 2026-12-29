import { Injectable, computed, inject, signal } from '@angular/core';
import { Agent } from '../agent/agent';
import { GeminiClient } from '../agent/gemini-client';
import { textOf } from '../agent/conversation-history';
import { describeFlight } from '../agent/flights/flight-tools';
import type { DatasetProfile } from '../agent/flights/template';
import { aggregateMetrics } from '../agent/metrics';
import { sanitizeText } from '../agent/sanitize';
import { DEFAULT_STRATEGY_ID, createStrategy } from '../agent/strategies';
import type { StrategyStateView } from '../agent/strategies/strategy';
import { STEVE_SYSTEM_PROMPT } from '../agent/system-prompt';
import type { HistoryEntry, LlmClient, RequestRecord } from '../agent/types';
import { DEFAULT_MODEL } from './models';
import { ViewStore } from './view.store';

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
      /** For searchFlights: how many itineraries came back. */
      readonly count: number | null;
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
      const response = part.functionResponse.response as { count?: unknown } | undefined;
      items.push({
        id: `${entry.id}-${i}`,
        kind: 'tool-result',
        name: part.functionResponse.name ?? '',
        data: part.functionResponse.response,
        count: typeof response?.count === 'number' ? response.count : null,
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
  private readonly view = inject(ViewStore);
  private apiKey = '';
  private gemini: GeminiClient | null = null;
  private agent: Agent;

  readonly model = signal(DEFAULT_MODEL);
  readonly hasApiKey = signal(false);
  readonly keyDialogOpen = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** Text in the message box. Example prompts write here. */
  readonly draft = signal('');
  readonly sessionId = signal('');

  /** The context strategy and its settings, and the flight dataset profile. Fixed once a conversation starts. */
  readonly strategyId = signal(DEFAULT_STRATEGY_ID);
  readonly strategySettings = signal<Readonly<Record<string, Record<string, number>>>>({});
  readonly datasetProfile = signal<DatasetProfile>('small');

  private readonly history = signal<readonly HistoryEntry[]>([]);
  readonly requests = signal<readonly RequestRecord[]>([]);
  readonly messages = computed<ChatItem[]>(() => this.history().flatMap(toChatItems));
  /** True while the strategy and dataset can still be changed. */
  readonly canReconfigure = computed(() => this.history().length === 0 && !this.busy());

  /** The strategy's own derived state: the summary or the structured state. */
  readonly strategyState = signal<StrategyStateView | null>(null);

  /** The flight Steve has selected, or null. Looked up in the fictional dataset by its ID. */
  private readonly selectedFlightId = signal<string | null>(null);
  readonly selectedFlight = computed(() => {
    const id = this.selectedFlightId();
    return id ? (describeFlight(id, this.datasetProfile()) ?? null) : null;
  });

  readonly metrics = computed(() => aggregateMetrics(this.requests()));

  /** The request the user pinned in the inspector. `null` means "follow the latest". */
  readonly pinnedRequestId = signal<string | null>(null);
  readonly selectedRequest = computed(() => {
    const requests = this.requests();
    return requests.find((r) => r.requestId === this.pinnedRequestId()) ?? requests.at(-1) ?? null;
  });

  /** The latest main request: its context report shows how the strategy transformed the history. */
  readonly latestContextReport = computed(
    () => [...this.requests()].reverse().find((r) => r.contextReport)?.contextReport ?? null,
  );

  constructor() {
    this.agent = this.createAgent();
    this.sessionId.set(this.agent.sessionId);
  }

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

  /**
   * A client for the benchmark. It uses the key held here, so the key itself never leaves this class.
   */
  readonly client: LlmClient = {
    generate: (request) => {
      if (!this.gemini) {
        throw new Error('Add a Gemini API key first.');
      }
      return this.gemini.generate(request);
    },
  };

  /** Removes the API key from text. Used for anything that could be displayed or exported. */
  redact(text: string): string {
    return sanitizeText(text, this.apiKey ? [this.apiKey] : []);
  }

  /** The secrets to redact. Only used to sanitize records, never stored or shown. */
  readonly secrets = (): readonly string[] => (this.apiKey ? [this.apiKey] : []);

  /** Changes the strategy and dataset. Only possible before the conversation starts. */
  configure(change: {
    strategyId?: string;
    settings?: Record<string, number>;
    datasetProfile?: DatasetProfile;
  }): void {
    if (!this.canReconfigure()) {
      return;
    }
    if (change.strategyId) {
      this.strategyId.set(change.strategyId);
    }
    if (change.settings) {
      this.strategySettings.update((all) => ({ ...all, [this.strategyId()]: change.settings! }));
    }
    if (change.datasetProfile) {
      this.datasetProfile.set(change.datasetProfile);
    }
    this.agent = this.createAgent();
    this.pinnedRequestId.set(null);
    this.syncFromAgent();
  }

  async send(): Promise<void> {
    const text = this.draft().trim();
    if (!text || this.busy() || !this.hasApiKey()) {
      return;
    }
    this.error.set(null);
    if (this.view.benchmarkRunning()) {
      this.error.set('A benchmark is running. Wait for it to finish or cancel it before you chat.');
      return;
    }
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

  private createAgent(): Agent {
    return new Agent({
      systemInstruction: STEVE_SYSTEM_PROMPT,
      getModel: () => this.model(),
      getSecrets: () => (this.apiKey ? [this.apiKey] : []),
      onChange: () => this.syncFromAgent(),
      strategy: createStrategy(this.strategyId(), this.strategySettings()[this.strategyId()]),
      datasetProfile: this.datasetProfile(),
      client: this.client,
    });
  }

  private syncFromAgent(): void {
    this.sessionId.set(this.agent.sessionId);
    this.history.set([...this.agent.history.entries]);
    this.selectedFlightId.set(this.agent.tools.selectedFlightId);
    this.requests.set([...this.agent.requests]);
    this.strategyState.set(this.agent.strategy.describeState());
  }
}
