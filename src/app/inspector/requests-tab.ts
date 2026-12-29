import { Component, computed, inject, signal } from '@angular/core';
import type { RequestRecord } from '../agent/types';
import { formatCount, formatLatency, formatTime } from '../shared/format';
import { JsonBlock } from '../shared/json-block';
import { SessionStore } from '../state/session.store';
import { EmptyState } from './empty-state';

interface TurnGroup {
  readonly turnId: string;
  readonly turnIndex: number;
  readonly requests: readonly RequestRecord[];
}

@Component({
  selector: 'app-requests-tab',
  imports: [JsonBlock, EmptyState],
  templateUrl: './requests-tab.html',
  styleUrl: './requests-tab.scss',
})
export class RequestsTab {
  protected readonly store = inject(SessionStore);
  protected readonly count = formatCount;
  protected readonly latency = formatLatency;
  protected readonly time = formatTime;
  private readonly expanded = signal<ReadonlySet<string>>(new Set());

  protected readonly turns = computed<TurnGroup[]>(() => {
    const groups = new Map<string, RequestRecord[]>();
    for (const request of this.store.requests()) {
      groups.set(request.turnId, [...(groups.get(request.turnId) ?? []), request]);
    }
    return [...groups].map(([turnId, requests]) => ({
      turnId,
      turnIndex: requests[0].turnIndex,
      requests,
    }));
  });

  /** Itineraries returned by searchFlights calls in this request. 0 when there were none. */
  protected itineraries(request: RequestRecord): number {
    return request.toolExecutions.reduce((sum, execution) => {
      const count = (execution.result as { count?: unknown } | null)?.count;
      return execution.name === 'searchFlights' && typeof count === 'number' ? sum + count : sum;
    }, 0);
  }

  protected isOpen(requestId: string): boolean {
    return this.expanded().has(requestId);
  }

  protected toggle(requestId: string): void {
    const next = new Set(this.expanded());
    if (!next.delete(requestId)) {
      next.add(requestId);
    }
    this.expanded.set(next);
  }

  protected inspect(request: RequestRecord): void {
    this.store.pinnedRequestId.set(request.requestId);
  }
}
