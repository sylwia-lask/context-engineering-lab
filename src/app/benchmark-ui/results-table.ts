import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { summarizeStrategies, splitReference, type StrategySummary } from '../benchmark/aggregate';
import { describeCost } from '../benchmark/pricing';
import type { RunRecord } from '../benchmark/types';
import type { UsageTotals } from '../benchmark/usage-totals';
import {
  formatCount,
  formatLatency,
  formatPercent,
  formatSpread,
  formatUsd,
} from '../shared/format';
import { BenchmarkStore } from '../state/benchmark.store';
import { strategyStyle } from './meta';

const ratio = (a: number, b: number) => `${a}/${b} (${formatPercent(b === 0 ? null : a / b, 1)})`;

@Component({
  selector: 'app-results-table',
  imports: [NgTemplateOutlet],
  template: `
    @if (groups(); as g) {
      <section class="bm-card" aria-label="Results by strategy">
        <h2>Results by strategy</h2>
        @if (g.strategies.length === 0 && g.reference.length === 0) {
          <p class="hint">No results yet. Configure a benchmark and press Start.</p>
        } @else {
          <p class="hint">
            Only <strong>complete runs</strong> (finished, every planned decision judged) are ranked
            below. Incomplete runs are never dropped: see "Reliability" further down, where every
            run counts. The unit of replication is a run. The decisions of one conversation are not
            independent samples.
          </p>
          <div class="table-wrap">
            <table class="bm-table mono">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th title="Complete runs / all runs">Runs</th>
                  <th
                    title="Correct decisions / judged decisions, per run. Mean over complete runs, with the standard deviation when there are at least two."
                  >
                    Decision accuracy
                  </th>
                  <th>Input tokens</th>
                  <th
                    title="Cached tokens the API reported / all input tokens. Not an exact cache hit ratio: requests that omit the field count as not reported. Hover a value for the metadata coverage."
                  >
                    Reported cached input %
                  </th>
                  <th>Output tokens</th>
                  <th
                    title="Thinking tokens are reported apart from output tokens and billed at the output price."
                  >
                    Thinking tokens
                  </th>
                  <th>Total tokens</th>
                  <th>LLM requests</th>
                  <th>Tool calls</th>
                  <th>Latency</th>
                  <th>Est. cost</th>
                  <th title="Total cost of complete runs / total correct decisions">
                    Cost / correct
                  </th>
                </tr>
              </thead>
              <tbody>
                @for (s of g.strategies; track s.strategyId) {
                  <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ s }" />
                }
                @if (g.reference.length > 0) {
                  <tr class="bm-sep">
                    <th colspan="13" scope="colgroup">
                      Control conditions. Not context strategies, not ranked. The informed reference
                      is given a correct restatement of the requirements. The current-message-only
                      baseline sees nothing but the current message.
                    </th>
                  </tr>
                  @for (s of g.reference; track s.strategyId) {
                    <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ s }" />
                  }
                }
              </tbody>
            </table>
          </div>
          <p class="hint">
            Values are mean ± standard deviation over complete runs. With a single complete run no
            spread is shown, because none exists. "Reported cached input %" is a lower bound of the
            cached share when omitted fields may hide cached tokens. Provider caching is shared
            across requests, runs and strategies, so cached % and cost also depend on the order of
            the runs. Totals include strategy overhead requests and failed attempts.
          </p>
          <p class="hint">{{ orderNote() }}</p>
        }
      </section>
      @if (g.strategies.length + g.reference.length > 0) {
        <section class="bm-card" aria-label="Reliability">
          <h2>Reliability (every run, complete or not)</h2>
          <div class="table-wrap">
            <table class="bm-table mono">
              <thead>
                <tr>
                  <th>Condition</th>
                  <th>Runs</th>
                  <th title="Correct / decisions that could be judged, all runs pooled">
                    Decision accuracy
                  </th>
                  <th title="Judged decisions / planned decisions">Completion</th>
                  <th
                    title="Correct decisions / planned decisions. Unanswered counts as not successful."
                  >
                    End-to-end success
                  </th>
                  <th>Failure types</th>
                  <th>Retries</th>
                  <th>Total tokens (all runs)</th>
                  <th>Est. cost (all runs)</th>
                </tr>
              </thead>
              <tbody>
                @for (s of g.strategies.concat(g.reference); track s.strategyId) {
                  <tr>
                    <th scope="row">
                      <i class="swatch" [style.background]="color(s.strategyId)"></i
                      >{{ s.strategyName }}
                    </th>
                    <td>{{ runStates(s) }}</td>
                    <td>
                      {{ ratio(s.reliability.correctDecisions, s.reliability.evaluatedDecisions) }}
                    </td>
                    <td>
                      {{ ratio(s.reliability.evaluatedDecisions, s.reliability.plannedDecisions) }}
                    </td>
                    <td>
                      {{ ratio(s.reliability.correctDecisions, s.reliability.plannedDecisions) }}
                    </td>
                    <td>{{ failureText(s) }}</td>
                    <td>{{ s.reliability.retries }}</td>
                    <td>{{ count(s.totalsAllRuns.totalTokens) }}</td>
                    <td [title]="costNote(s.totalsAllRuns)">{{ cost(s.totalsAllRuns) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="hint">
            An unavailable decision (infrastructure failure, cancellation, budget, or a decision the
            run never reached) is neither correct nor incorrect. A run with unavailable decisions is
            <strong>incomplete</strong>, whatever its decision accuracy is.
          </p>
        </section>
      }
    }
    <ng-template #row let-s="s">
      <tr [class.open]="isOpen(s.strategyId)">
        <th scope="row">
          <button
            type="button"
            class="bm-link"
            [attr.aria-expanded]="isOpen(s.strategyId)"
            (click)="toggle(s.strategyId)"
          >
            <span aria-hidden="true">{{ isOpen(s.strategyId) ? '▾' : '▸' }}</span>
            <i class="swatch" [style.background]="color(s.strategyId)"></i>{{ s.strategyName }}
          </button>
          @if (s.incompleteRuns > 0) {
            <span class="bm-tag warn">{{ s.incompleteRuns }} incomplete</span>
          }
          @if (s.usageIncomplete) {
            <span class="bm-tag warn">usage incomplete</span>
          }
        </th>
        <td>{{ s.completedRuns }}/{{ s.runs.length }}</td>
        <td>{{ accuracy(s) }}</td>
        <td>{{ spread(s.inputTokens) }}</td>
        <td [title]="cacheTitle(s.totals)">{{ cached(s.totals) }}</td>
        <td>{{ spread(s.outputTokens) }}</td>
        <td>{{ thinking(s) }}</td>
        <td>{{ spread(s.totalTokens) }}</td>
        <td>{{ spread(s.requests) }}</td>
        <td>{{ spread(s.toolCalls) }}</td>
        <td>{{ spreadLatency(s) }}</td>
        <td [title]="costNote(s.totals)">{{ completeCost(s) }}</td>
        <td>{{ pooledCost(s) }}</td>
      </tr>
      @if (isOpen(s.strategyId)) {
        <tr class="bm-detail">
          <td colspan="13">
            <table class="bm-table mono inner">
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Rep / position</th>
                  <th>Status</th>
                  <th>Decision accuracy</th>
                  <th>Completion</th>
                  <th>End-to-end</th>
                  <th>Input</th>
                  <th>Cached</th>
                  <th>Requests</th>
                  <th>Overhead</th>
                  <th>Latency</th>
                  <th>Retries</th>
                </tr>
              </thead>
              <tbody>
                @for (r of s.runs; track r.runId) {
                  <tr [class.bad]="!r.metrics.complete">
                    <th scope="row">{{ r.runId }}</th>
                    <td>{{ r.repetition }} / {{ r.positionInRepetition }}</td>
                    <td>
                      {{ r.metrics.complete ? 'Complete' : 'Incomplete (' + r.status + ')' }}
                      @if (r.error) {
                        <span class="bm-err" [title]="r.failureKind + ': ' + r.error">!</span>
                      }
                    </td>
                    <td>
                      {{ ratio(r.metrics.correctDecisions, r.metrics.evaluatedDecisions) }}
                      <small>of judged</small>
                    </td>
                    <td>{{ ratio(r.metrics.evaluatedDecisions, r.metrics.plannedDecisions) }}</td>
                    <td>{{ ratio(r.metrics.correctDecisions, r.metrics.plannedDecisions) }}</td>
                    <td>{{ count(r.metrics.inputTokens) }}</td>
                    <td [title]="cacheTitle(r.metrics)">{{ cached(r.metrics) }}</td>
                    <td>{{ r.metrics.requests }}</td>
                    <td>{{ overhead(r) }}</td>
                    <td>{{ latency(r.metrics.cumulativeLatencyMs) }}</td>
                    <td>{{ r.retries.length }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </td>
        </tr>
      }
    </ng-template>
  `,
})
export class ResultsTable {
  private readonly store = inject(BenchmarkStore);
  private readonly open = signal<ReadonlySet<string>>(new Set());
  protected readonly groups = computed(() => {
    const result = this.store.result();
    return result ? splitReference(summarizeStrategies(result)) : null;
  });
  protected readonly orderNote = computed(() => this.store.result()?.orderBalance.note ?? '');
  protected readonly count = formatCount;
  protected readonly latency = formatLatency;
  protected readonly ratio = ratio;
  protected readonly color = (id: string) => strategyStyle(id).color;

  protected isOpen(id: string): boolean {
    return this.open().has(id);
  }
  protected toggle(id: string): void {
    const next = new Set(this.open());
    if (!next.delete(id)) {
      next.add(id);
    }
    this.open.set(next);
  }
  private readonly dash = '—';
  protected spread = (s: { mean: number | null; sd: number | null }) =>
    s.mean === null ? this.dash : formatSpread(s, formatCount);
  protected thinking(s: StrategySummary): string {
    return s.completeRuns.length === 0 || s.totals.thinkingTokens === null
      ? this.dash
      : formatCount(s.totals.thinkingTokens / s.completeRuns.length);
  }

  protected spreadLatency(s: StrategySummary): string {
    return s.latencyMs.mean === null ? this.dash : formatSpread(s.latencyMs, formatLatency);
  }

  /** Mean decision accuracy of complete runs, with the spread only when two or more runs exist. */
  protected accuracy(s: StrategySummary): string {
    if (s.accuracy.mean === null) {
      return s.runs.length > 0 ? 'no complete run' : this.dash;
    }
    const spreadText = s.accuracy.sd === null ? '' : ` ± ${formatPercent(s.accuracy.sd)}`;
    const runs = s.accuracy.n === 1 ? '1 run' : `${s.accuracy.n} runs`;
    return `${formatPercent(s.accuracy.mean)}${spreadText} (${runs}; ${s.correctDecisions}/${s.evaluatedDecisions} decisions)`;
  }

  protected cached(t: UsageTotals): string {
    return t.reportedCachedRatio === null
      ? 'not reported'
      : formatPercent(t.reportedCachedRatio, 1);
  }

  protected cacheTitle(t: UsageTotals): string {
    return (
      `Cache metadata covers ${formatPercent(t.cacheMetadataCoverage, 1)} of input tokens ` +
      `(${count(t.inputTokensWithCacheMetadata)} reported with, ${count(t.inputTokensWithoutCacheMetadata)} without). ` +
      `Conditional ratio among requests that reported it: ${formatPercent(t.conditionalCachedRatio, 1)}. ` +
      `Reported cached tokens: ${count(t.cachedTokens)} of ${count(t.inputTokens)} input tokens.`
    );
  }

  protected cost(t: UsageTotals): string {
    return describeCost(t.cost, formatUsd);
  }

  protected completeCost(s: StrategySummary): string {
    return s.costUsd.mean === null ? this.dash : formatSpread(s.costUsd, formatUsd);
  }

  protected pooledCost(s: StrategySummary): string {
    return s.costPerCorrectPooledUsd === null ? this.dash : formatUsd(s.costPerCorrectPooledUsd);
  }

  protected runStates(s: StrategySummary): string {
    const r = s.reliability;
    return `${r.completeRuns} complete, ${r.incompleteRuns} incomplete of ${r.runs}`;
  }

  protected failureText(s: StrategySummary): string {
    const kinds = Object.entries(s.reliability.turnFailureKinds);
    const requests = Object.entries(s.reliability.requestFailureKinds);
    const turns = kinds.map(([k, n]) => `${k} ×${n}`).join(', ');
    const reqs = requests.map(([k, n]) => `${k} ×${n}`).join(', ');
    return kinds.length + requests.length === 0
      ? 'none'
      : `${turns || 'no turn lost'}${reqs ? ` (requests: ${reqs})` : ''}`;
  }

  protected overhead(r: RunRecord): number {
    return (
      r.metrics.requestsByPurpose.summarization + r.metrics.requestsByPurpose['state-extraction']
    );
  }

  protected costNote(t: UsageTotals): string {
    return t.cost.notes.join(' ') || 'No pricing configured.';
  }
}

function count(value: number | null): string {
  return formatCount(value);
}
