import { Component, signal } from '@angular/core';
import { ContextTab } from './context-tab';
import { MetricsTab } from './metrics-tab';
import { RequestsTab } from './requests-tab';
import { StrategyTab } from './strategy-tab';

type TabId = 'context' | 'strategy' | 'requests' | 'metrics';

@Component({
  selector: 'app-inspector',
  imports: [ContextTab, StrategyTab, RequestsTab, MetricsTab],
  template: `
    <section class="panel" aria-label="Context Inspector">
      <div class="panel-head">
        <h2>Context Inspector</h2>
        <div class="tabs" role="tablist">
          @for (tab of tabs; track tab.id) {
            <button
              type="button"
              role="tab"
              [attr.aria-selected]="active() === tab.id"
              [class.active]="active() === tab.id"
              (click)="active.set(tab.id)"
            >
              {{ tab.label }}
            </button>
          }
        </div>
      </div>
      <div class="body" role="tabpanel">
        @switch (active()) {
          @case ('context') {
            <app-context-tab />
          }
          @case ('strategy') {
            <app-strategy-tab />
          }
          @case ('requests') {
            <app-requests-tab />
          }
          @case ('metrics') {
            <app-metrics-tab />
          }
        }
      </div>
    </section>
  `,
  styleUrl: './inspector.scss',
})
export class Inspector {
  protected readonly tabs: { id: TabId; label: string }[] = [
    { id: 'context', label: 'Context' },
    { id: 'strategy', label: 'Strategy' },
    { id: 'requests', label: 'Requests' },
    { id: 'metrics', label: 'Metrics' },
  ];
  protected readonly active = signal<TabId>('context');
}
