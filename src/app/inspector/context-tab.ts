import { Component, computed, inject } from '@angular/core';
import { toContextEntries } from '../agent/context-entries';
import { JsonBlock } from '../shared/json-block';
import { formatCount } from '../shared/format';
import { SessionStore } from '../state/session.store';
import { EmptyState } from './empty-state';

const PREVIEW_CHARS = 280;

@Component({
  selector: 'app-context-tab',
  imports: [JsonBlock, EmptyState],
  templateUrl: './context-tab.html',
  styleUrl: './context-tab.scss',
})
export class ContextTab {
  protected readonly store = inject(SessionStore);
  protected readonly format = formatCount;
  protected readonly previewChars = PREVIEW_CHARS;

  protected readonly entries = computed(() => {
    const request = this.store.selectedRequest();
    return request ? toContextEntries(request.requestSnapshot) : [];
  });

  protected readonly kinds = computed(() => [
    ...new Set(this.entries().map((entry) => entry.kind)),
  ]);

  protected select(value: string): void {
    this.store.pinnedRequestId.set(value === '' ? null : value);
  }
}
