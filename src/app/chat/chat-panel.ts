import { Component, ElementRef, effect, inject, viewChild } from '@angular/core';
import { STRATEGY_DEFINITIONS, strategyDefinition } from '../agent/strategies';
import { formatDuration } from '../shared/format';
import { JsonBlock } from '../shared/json-block';
import { EXAMPLE_PROMPTS } from '../state/example-prompts';
import { SessionStore } from '../state/session.store';

@Component({
  selector: 'app-chat-panel',
  imports: [JsonBlock],
  templateUrl: './chat-panel.html',
  styleUrl: './chat-panel.scss',
})
export class ChatPanel {
  protected readonly store = inject(SessionStore);
  protected readonly prompts = EXAMPLE_PROMPTS;
  protected readonly definitions = STRATEGY_DEFINITIONS;
  protected readonly duration = formatDuration;
  protected activeDefinition() {
    return strategyDefinition(this.store.strategyId());
  }

  protected settingValue(key: string, fallback: number): number {
    return this.store.strategySettings()[this.store.strategyId()]?.[key] ?? fallback;
  }

  protected setSetting(key: string, raw: string): void {
    const current = this.store.strategySettings()[this.store.strategyId()] ?? {};
    this.store.configure({ settings: { ...current, [key]: Number(raw) } });
  }

  protected stateJson(value: unknown): string {
    return JSON.stringify(value, null, 2);
  }

  private readonly log = viewChild.required<ElementRef<HTMLElement>>('log');

  constructor() {
    // Keep the newest message in view.
    effect(() => {
      this.store.messages();
      this.store.busy();
      queueMicrotask(() => {
        const el = this.log().nativeElement;
        el.scrollTop = el.scrollHeight;
      });
    });
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.store.send();
    }
  }
}
