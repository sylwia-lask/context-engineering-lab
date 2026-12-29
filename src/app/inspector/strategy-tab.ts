import { Component, computed, inject } from '@angular/core';
import { strategyDefinition } from '../agent/strategies';
import type { TurnContextStatus } from '../agent/types';
import { JsonBlock } from '../shared/json-block';
import { SessionStore } from '../state/session.store';
import { EmptyState } from './empty-state';

const STATUS_TEXT: Record<TurnContextStatus, string> = {
  kept: 'sent in full',
  current: 'current turn, sent in full',
  discarded: 'not sent',
  summarized: 'replaced by the summary',
  'tool-output-removed': 'sent without tool calls and results',
};

@Component({
  selector: 'app-strategy-tab',
  imports: [EmptyState, JsonBlock],
  template: `
    <h3 class="label">Active strategy</h3>
    <p class="name">
      <strong>{{ definition().name }}</strong>
      @for (s of settings(); track s.key) {
        <span class="mono chip">{{ s.label }}: {{ s.value }}</span>
      }
    </p>
    <p class="hint">{{ definition().description }}</p>

    @if (store.selectedRequest(); as request) {
      @if (request.contextReport; as report) {
        <h3 class="label">Full recorded history vs effective context ({{ request.requestId }})</h3>
        <div class="compare">
          <div class="box">
            <span class="label">Full recorded history</span>
            <b class="mono">{{ report.historyEntries }}</b> messages
          </div>
          <div class="box sent">
            <span class="label">Effective context sent</span>
            <b class="mono">{{ report.sentEntries }}</b> messages
          </div>
          @if (report.removedToolEntries > 0) {
            <div class="box">
              <span class="label">Tool messages removed</span>
              <b class="mono">{{ report.removedToolEntries }}</b>
            </div>
          }
        </div>
        <p class="hint">
          The history is never changed. Each row below is what this strategy did to one turn of it
          for this request.
        </p>
        <ol class="turns">
          @for (t of report.turns; track t.turnId) {
            <li [attr.data-status]="t.status">
              <span class="mono">{{ t.turnId }}</span>
              <span class="status">{{ statusText(t.status) }}</span>
              @if (t.removedEntries > 0) {
                <span class="mono dim">{{ t.removedEntries }} message(s) removed</span>
              }
            </li>
          }
        </ol>
        @if (report.summary) {
          <h3 class="label">Summary sent with this request</h3>
          <div class="box text">{{ report.summary }}</div>
        }
        @if (report.structuredState) {
          <h3 class="label">Structured state sent with this request</h3>
          <pre class="state">{{ json(report.structuredState) }}</pre>
        }
      } @else {
        <h3 class="label">Strategy overhead request ({{ request.purpose }})</h3>
        <p class="hint">
          This request was made by the strategy, not by Steve. Its tokens and latency count towards
          the strategy's total. Select a main request to see how the context was built.
        </p>
        <app-json-block label="input: request snapshot" [value]="request.requestSnapshot" />
      }
    } @else {
      <app-empty-state
        >No request yet. Send a message to see how the strategy builds the context.</app-empty-state
      >
    }
  `,
  styles: `
    .name {
      margin: 0;
    }
    .chip {
      margin-left: 8px;
      padding: 1px 8px;
      font-size: 12px;
      border: 1px solid var(--border-strong);
      border-radius: 999px;
      color: var(--muted);
    }
    .hint {
      margin: 6px 0 12px;
      font-size: 12.5px;
      color: var(--faint);
    }
    .compare {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .box {
      padding: 8px 12px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      &.sent {
        border-color: var(--ctx-summary);
      }
      &.text {
        white-space: pre-wrap;
        font-size: 13px;
      }
      b {
        display: block;
        font-size: 20px;
      }
    }
    .turns {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .turns li {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      padding: 4px 10px;
      border: 1px solid var(--border);
      border-left: 4px solid var(--ctx-assistant);
      border-radius: 4px;
      font-size: 12.5px;
    }
    li[data-status='discarded'] {
      border-left-color: var(--danger);
      color: var(--muted);
      text-decoration: line-through;
      text-decoration-color: var(--faint);
    }
    li[data-status='summarized'] {
      border-left-color: var(--ctx-summary);
    }
    li[data-status='tool-output-removed'] {
      border-left-color: var(--ctx-tool-call);
    }
    li[data-status='current'] {
      border-left-color: var(--accent);
    }
    .status {
      text-decoration: none;
      display: inline-block;
    }
    .dim {
      color: var(--faint);
    }
    .state {
      padding: 10px 12px;
      max-height: 280px;
      overflow: auto;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
    }
  `,
})
export class StrategyTab {
  protected readonly store = inject(SessionStore);
  protected readonly definition = computed(() => strategyDefinition(this.store.strategyId()));
  protected readonly settings = computed(() => {
    const given = this.store.strategySettings()[this.store.strategyId()] ?? {};
    return this.definition().settings.map((s) => ({
      key: s.key,
      label: s.label,
      value: given[s.key] ?? s.default,
    }));
  });
  protected statusText = (status: TurnContextStatus) => STATUS_TEXT[status];
  protected json = (value: unknown) => JSON.stringify(value, null, 2);
}
