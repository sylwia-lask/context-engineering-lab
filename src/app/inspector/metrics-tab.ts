import { Component, inject } from '@angular/core';
import { formatCount, formatLatency } from '../shared/format';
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
}
