import { Component, ElementRef, effect, inject, viewChild } from '@angular/core';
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
  protected readonly duration = formatDuration;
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
