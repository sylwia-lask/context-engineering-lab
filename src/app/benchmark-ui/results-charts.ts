import { Component, computed, inject } from '@angular/core';
import { summarizeStrategies } from '../benchmark/aggregate';
import { mean } from '../benchmark/stats';
import type { RunRecord } from '../benchmark/types';
import { formatCount, formatPercent, formatUsd } from '../shared/format';
import { BenchmarkStore } from '../state/benchmark.store';
import { BarChart, LineChart, type ChartBar, type ChartSeries } from './charts';
import { strategyStyle } from './meta';

const nameOf = (r: RunRecord) => r.strategyName;

@Component({
  selector: 'app-results-charts',
  imports: [LineChart, BarChart],
  template: `
    @if (store.result(); as result) {
      @if (result.runs.length > 0) {
        <section class="bm-card" aria-label="Charts">
          <h2>Charts</h2>
          <p class="hint">
            Built only from recorded measurements. Per-turn charts show the mean over repetitions.
            The reference condition is dashed.
          </p>
          <div class="bm-charts">
            <app-line-chart
              title="Input tokens per conversation turn"
              xLabel="Conversation turn"
              yLabel="Input tokens (sum of requests in the turn)"
              [series]="inputPerTurn()"
            />
            <app-line-chart
              title="Cumulative token consumption"
              xLabel="Conversation turn"
              yLabel="Total tokens, cumulative"
              [series]="cumulative()"
            />
            <app-line-chart
              title="Prompt size per model request"
              xLabel="Model request in the run (first repetition)"
              yLabel="Prompt tokens"
              [series]="perRequest()"
            />
            <app-bar-chart
              title="Decision accuracy of complete runs"
              yLabel="Correct among judged decisions (%)"
              [bars]="accuracy()"
              [max]="100"
            />
            <app-bar-chart
              title="Estimated cost per complete run"
              yLabel="Estimated cost (USD), mean per run"
              [bars]="cost()"
              emptyText="Enter prices in the setup to see an estimated cost. Nothing is guessed."
            />
          </div>
        </section>
      }
    }
  `,
})
export class ResultsCharts {
  protected readonly store = inject(BenchmarkStore);

  private readonly groups = computed(() => {
    const runs = this.store.result()?.runs ?? [];
    return [...new Set(runs.map((r) => r.strategyId))].map((id) => {
      const mine = runs.filter((r) => r.strategyId === id);
      const style = strategyStyle(id);
      return {
        id,
        runs: mine,
        label: nameOf(mine[0]),
        color: style.color,
        marker: style.marker,
        dashed: mine[0].isReference,
      };
    });
  });

  protected readonly inputPerTurn = computed<ChartSeries[]>(() =>
    this.groups().map((g) => ({
      id: g.id,
      label: g.label,
      color: g.color,
      marker: g.marker,
      dashed: g.dashed,
      points: this.perTurn(g.runs, (t) => t.metrics.inputTokens).flatMap(([x, y]) =>
        y === null ? [] : [{ x, y, tip: `turn ${x}: ${formatCount(y)} input tokens` }],
      ),
    })),
  );

  protected readonly cumulative = computed<ChartSeries[]>(() =>
    this.groups().map((g) => {
      let running = 0;
      return {
        id: g.id,
        label: g.label,
        color: g.color,
        marker: g.marker,
        dashed: g.dashed,
        points: this.perTurn(g.runs, (t) => t.metrics.totalTokens).flatMap(([x, y]) => {
          if (y === null) {
            return [];
          }
          running += y;
          return [{ x, y: running, tip: `after turn ${x}: ${formatCount(running)} tokens` }];
        }),
      };
    }),
  );

  protected readonly perRequest = computed<ChartSeries[]>(() =>
    this.groups().map((g) => ({
      id: g.id,
      label: g.label,
      color: g.color,
      marker: g.marker,
      dashed: g.dashed,
      points: g.runs[0].requests.flatMap((r, i) =>
        r.usage?.promptTokens == null
          ? []
          : [
              {
                x: i + 1,
                y: r.usage.promptTokens,
                tip: `${r.requestId} (${r.purpose}): ${formatCount(r.usage.promptTokens)} prompt tokens`,
              },
            ],
      ),
    })),
  );

  /** Decision accuracy of COMPLETE runs only. A strategy without a complete run has no bar. */
  protected readonly accuracy = computed<ChartBar[]>(() => {
    const result = this.store.result();
    return result
      ? summarizeStrategies(result).flatMap((s) =>
          s.accuracy.mean === null
            ? []
            : [
                {
                  id: s.strategyId,
                  label: s.isReference ? s.strategyName.split(' (')[0] : s.strategyName,
                  color: strategyStyle(s.strategyId).color,
                  value: s.accuracy.mean * 100,
                  text: `${formatPercent(s.accuracy.mean)} (${s.accuracy.n} run${s.accuracy.n === 1 ? '' : 's'})`,
                  tip: `${s.strategyName}: mean decision accuracy of ${s.accuracy.n} complete run(s); ${s.correctDecisions} of ${s.evaluatedDecisions} judged decisions correct. Decisions of one run are not independent samples.`,
                },
              ],
        )
      : [];
  });

  /** Mean cost per complete run. A cost that is only a lower bound is marked in the tooltip. */
  protected readonly cost = computed<ChartBar[]>(() => {
    const result = this.store.result();
    return result
      ? summarizeStrategies(result).flatMap((s) =>
          s.costUsd.mean === null
            ? []
            : [
                {
                  id: s.strategyId,
                  label: s.isReference ? s.strategyName.split(' (')[0] : s.strategyName,
                  color: strategyStyle(s.strategyId).color,
                  value: s.costUsd.mean,
                  text: `${s.totals.cost.complete ? '' : '≥ '}${formatUsd(s.costUsd.mean)}`,
                  tip: `${s.strategyName}: mean estimated cost of ${s.costUsd.n} complete run(s)${s.totals.cost.complete ? '' : ' (a lower bound: some token counts were unavailable)'}. ${s.totals.cost.notes.join(' ')}`,
                },
              ],
        )
      : [];
  });
  /** Mean over runs of a per-turn value, as [turn number, value] pairs. Unrun turns are left out. */
  private perTurn(
    runs: readonly RunRecord[],
    pick: (turn: RunRecord['turns'][number]) => number | null,
  ): [number, number | null][] {
    const length = Math.max(...runs.map((r) => r.turns.length));
    return Array.from({ length }, (_, i): [number, number | null] => [
      i + 1,
      mean(
        runs.map((r) => (r.turns[i] && r.turns[i].requestIds.length > 0 ? pick(r.turns[i]) : null)),
      ),
    ]);
  }
}
