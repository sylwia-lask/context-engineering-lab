import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import type { StrategySummary } from '../benchmark/aggregate';
import { describeCost } from '../benchmark/pricing';
import { ARCHITECTURE_NAMES } from '../agent/hybrid/ids';
import { formatCount, formatLatency, formatPercent, formatUsd } from '../shared/format';
import { BenchmarkStore } from '../state/benchmark.store';
import { cellStyle } from './meta';

type Perspective = 'within-model' | 'across-models';

interface Row {
  readonly cellId: string;
  readonly model: string;
  readonly summary: StrategySummary;
}

interface Group {
  readonly title: string;
  readonly production: readonly Row[];
  readonly controls: readonly Row[];
}

const dash = '—';
const ratio = (a: number, b: number) => (b === 0 ? dash : `${a}/${b} (${formatPercent(a / b, 1)})`);

/**
 * The model comparison of an executed benchmark. It only exists for a benchmark that had several
 * active models. It has two perspectives and no overall ranking: ranks that mix model, architecture
 * and context strategy would hide which of them made the difference.
 *
 * Every figure is read from one experimental cell. Nothing is added up across models.
 */
@Component({
  selector: 'app-model-comparison',
  template: `
    @if (store.isMultiModel()) {
      <section class="bm-card" aria-label="Model comparison">
        <h2>Model comparison</h2>
        <p class="hint">
          Complete runs only, one row per experimental cell (model, architecture, condition). There
          is no single ranking: choose a perspective. Resource figures are means per complete run.
          Token counts come from each model's own tokenizer and usage metadata, so they are not
          directly interchangeable, and lower token use does not mean lower cost: the models have
          different prices.
        </p>
        <fieldset class="bm-scope">
          <legend>Perspective</legend>
          <label>
            <input
              type="radio"
              name="perspective"
              [checked]="perspective() === 'within-model'"
              (change)="perspective.set('within-model')"
            />
            Within a model: compare strategies and architectures
          </label>
          <label>
            <input
              type="radio"
              name="perspective"
              [checked]="perspective() === 'across-models'"
              (change)="perspective.set('across-models')"
            />
            Across models: the same condition under each model
          </label>
        </fieldset>
        <div class="bm-grid">
          <label class="bm-field">
            <span class="label">Focus on a model</span>
            <select
              class="field mono"
              aria-label="Focus on a model"
              (change)="setModel($any($event.target).value)"
            >
              <option value="" [selected]="store.focusModel() === null">All models</option>
              @for (m of models(); track m) {
                <option [value]="m" [selected]="store.focusModel() === m">{{ m }}</option>
              }
            </select>
          </label>
          <label class="bm-field">
            <span class="label">Focus on a condition</span>
            <select
              class="field"
              aria-label="Focus on a condition"
              (change)="setCondition($any($event.target).value)"
            >
              <option value="" [selected]="store.focusCondition() === null">All conditions</option>
              @for (c of conditions(); track c.id) {
                <option [value]="c.id" [selected]="store.focusCondition() === c.id">
                  {{ c.name }}
                </option>
              }
            </select>
          </label>
        </div>
        <p class="hint">
          The focus only hides cells in the results, charts and per-turn views. Nothing is rerun or
          recalculated.
        </p>
        @for (g of groups(); track g.title) {
          <h3 class="label mono">{{ g.title }}</h3>
          <div class="table-wrap">
            <table class="bm-table mono">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Architecture</th>
                  <th>Condition</th>
                  <th title="Complete runs / planned runs">Runs</th>
                  <th title="Optimal decisions among judged decisions, mean over complete runs">
                    Decision accuracy
                  </th>
                  <th title="Selections that satisfy every mandatory constraint / judged decisions">
                    Hard constraints
                  </th>
                  <th title="Optimal decisions among strongly memory dependent decisions">
                    Strong-memory accuracy
                  </th>
                  <th>Input tokens</th>
                  <th>Output tokens</th>
                  <th>Thinking tokens</th>
                  <th>Total tokens</th>
                  <th title="Reported cached tokens / all input tokens, with the metadata coverage">
                    Cached input
                  </th>
                  <th>Requests</th>
                  <th>Tool calls</th>
                  <th>Latency</th>
                  <th>Est. cost</th>
                  <th>Tokens / correct</th>
                  <th>Cost / correct</th>
                </tr>
              </thead>
              <tbody>
                @for (r of g.production; track r.cellId) {
                  <ng-container
                    [ngTemplateOutlet]="rowTemplate"
                    [ngTemplateOutletContext]="{ r }"
                  />
                }
                @if (g.controls.length > 0) {
                  <tr class="bm-sep">
                    <th colspan="18" scope="colgroup">
                      Control conditions. Not ranked with the production conditions.
                    </th>
                  </tr>
                  @for (r of g.controls; track r.cellId) {
                    <ng-container
                      [ngTemplateOutlet]="rowTemplate"
                      [ngTemplateOutletContext]="{ r }"
                    />
                  }
                }
              </tbody>
            </table>
          </div>
        }
        @for (note of versionNotes(); track note) {
          <p class="bm-warn" role="note">{{ note }}</p>
        }
      </section>
    }
    <ng-template #rowTemplate let-r="r">
      @let s = r.summary;
      <tr>
        <th scope="row"><i class="swatch" [style.background]="color(s)"></i>{{ s.model }}</th>
        <td>{{ architectureName(s) }}</td>
        <td>{{ s.conditionName }}</td>
        <td>{{ s.completedRuns }}/{{ s.runs.length }}</td>
        <td>{{ accuracy(s) }}</td>
        <td>{{ hard(s) }}</td>
        <td>{{ strong(s) }}</td>
        <td>{{ perRun(s, s.totals.inputTokens) }}</td>
        <td>{{ perRun(s, s.totals.outputTokens) }}</td>
        <td>{{ perRun(s, s.totals.thinkingTokens) }}</td>
        <td>{{ perRun(s, s.totals.totalTokens) }}</td>
        <td [title]="cacheTitle(s)">{{ cached(s) }}</td>
        <td>{{ perRun(s, s.totals.requests) }}</td>
        <td>{{ perRun(s, s.totals.toolCalls) }}</td>
        <td>{{ latency(s) }}</td>
        <td [title]="s.totals.cost.notes.join(' ')">{{ cost(s) }}</td>
        <td>{{ s.tokensPerCorrectPooled === null ? dash : count(s.tokensPerCorrectPooled) }}</td>
        <td>
          {{ s.costPerCorrectPooledUsd === null ? dash : usd(s.costPerCorrectPooledUsd) }}
        </td>
      </tr>
    </ng-template>
  `,
  imports: [NgTemplateOutlet],
})
export class ModelComparison {
  protected readonly store = inject(BenchmarkStore);
  protected readonly perspective = signal<Perspective>('within-model');
  protected readonly dash = dash;
  protected readonly count = formatCount;
  protected readonly usd = formatUsd;

  protected readonly models = computed(
    () => this.store.result()?.modelComparison.activeModels ?? [],
  );

  protected readonly conditions = computed(() => {
    const seen = new Map<string, string>();
    for (const s of this.store.summaries()) {
      seen.set(s.configId, s.conditionName);
    }
    return [...seen].map(([id, name]) => ({ id, name }));
  });

  protected setModel(value: string): void {
    this.store.focusModel.set(value === '' ? null : value);
  }
  protected setCondition(value: string): void {
    this.store.focusCondition.set(value === '' ? null : value);
  }

  protected readonly groups = computed<Group[]>(() => {
    const rows: Row[] = this.store.visibleSummaries().map((summary) => ({
      cellId: summary.cellId,
      model: summary.model,
      summary,
    }));
    const split = (title: string, list: Row[]): Group => ({
      title,
      production: list.filter((r) => !r.summary.isReference),
      controls: list.filter((r) => r.summary.isReference),
    });
    return this.perspective() === 'within-model'
      ? this.models()
          .filter((m) => rows.some((r) => r.model === m))
          .map((m) =>
            split(
              `Within ${m}`,
              rows.filter((r) => r.model === m),
            ),
          )
      : this.conditions()
          .filter((c) => rows.some((r) => r.summary.configId === c.id))
          .map((c) =>
            split(
              `${c.name}, across models`,
              rows.filter((r) => r.summary.configId === c.id),
            ),
          );
  });

  /** A returned model version that differs from the requested ID, or several versions, is shown here. */
  protected readonly versionNotes = computed(() =>
    this.store
      .summaries()
      .filter((s) => s.modelVersionDiffers || s.modelVersions.length > 1)
      .map(
        (s) =>
          `${s.strategyName}: requested ${s.model}, the provider reported ${s.modelVersions.join(', ')}. Interpret this cell with care.`,
      ),
  );

  protected color(s: StrategySummary): string {
    return cellStyle(s.configId, this.store.modelIndex(s.model)).color;
  }

  protected architectureName(s: StrategySummary): string {
    return ARCHITECTURE_NAMES[s.architecture] ?? s.architecture;
  }

  protected accuracy(s: StrategySummary): string {
    return s.accuracy.mean === null
      ? 'no complete run'
      : `${formatPercent(s.accuracy.mean)} (${s.correctDecisions}/${s.evaluatedDecisions})`;
  }

  protected hard(s: StrategySummary): string {
    const h = s.hardConstraints;
    return s.completedRuns === 0 ? dash : ratio(h.satisfied, h.evaluatedDecisions);
  }

  protected strong(s: StrategySummary): string {
    const b = s.memoryBreakdown.strong;
    return s.completedRuns === 0 ? dash : ratio(b.correct, b.evaluated);
  }

  /** A pooled total of the complete runs, as a mean per run. A total nobody reported is a dash, never 0. */
  protected perRun(s: StrategySummary, total: number | null): string {
    return total === null || s.completedRuns === 0 ? dash : formatCount(total / s.completedRuns);
  }

  protected cached(s: StrategySummary): string {
    const t = s.totals;
    return t.reportedCachedRatio === null
      ? 'not reported'
      : `${formatPercent(t.reportedCachedRatio, 1)} (coverage ${formatPercent(t.cacheMetadataCoverage, 1)})`;
  }

  protected cacheTitle(s: StrategySummary): string {
    return `Reported cached tokens / all input tokens. Coverage is the share of input tokens in requests that reported the field.`;
  }

  protected latency(s: StrategySummary): string {
    return s.completedRuns === 0
      ? dash
      : formatLatency(s.totals.cumulativeLatencyMs / s.completedRuns);
  }

  protected cost(s: StrategySummary): string {
    const usd = s.totals.cost.usd;
    return usd === null || s.completedRuns === 0
      ? dash
      : describeCost({ ...s.totals.cost, usd: usd / s.completedRuns }, formatUsd);
  }
}
