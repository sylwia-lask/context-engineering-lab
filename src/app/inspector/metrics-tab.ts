import { Component, computed, inject } from '@angular/core';
import { formatCount, formatLatency, formatPercent } from '../shared/format';
import { SessionStore } from '../state/session.store';
import { EmptyState } from './empty-state';

@Component({
  selector: 'app-metrics-tab',
  imports: [EmptyState],
  templateUrl: './metrics-tab.html',
  styleUrl: './metrics-tab.scss',
})
export class MetricsTab {
  protected readonly store = inject(SessionStore);
  protected readonly count = formatCount;
  protected readonly latency = formatLatency;
  protected readonly ratio = (value: number | null) =>
    value === null ? 'not reported' : formatPercent(value, 1);
  protected cacheTitle(): string {
    const m = this.store.metrics();
    return `Reported cached tokens / all input tokens. Cache metadata covers ${formatPercent(m.cacheMetadataCoverage, 1)} of the input tokens. A request without the field is not reported, which is not the same as zero cached tokens.`;
  }
  protected readonly overhead = computed(
    () => this.store.requests().filter((r) => r.purpose !== 'main').length,
  );
}
