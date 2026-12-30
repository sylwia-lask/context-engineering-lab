import { Injectable, computed, inject, signal } from '@angular/core';
import { resolveSettings, strategyDefinition } from '../agent/strategies';
import { estimateBenchmark } from '../benchmark/estimate';
import {
  exportDetailedJson,
  exportDiagnosticNdjson,
  exportRunsCsv,
  exportStrategiesCsv,
  exportSummaryJson,
  exportTurnsCsv,
} from '../benchmark/export';
import { summarizeStrategies } from '../benchmark/aggregate';
import { duplicateConfigurations } from '../benchmark/configuration';
import { activeModels, checkBeforeStart } from '../benchmark/experiment';
import { applicablePreset, presetsFor, type PricingConfig } from '../benchmark/pricing';
import { runBenchmark } from '../benchmark/runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  isContextStrategy,
  type BenchmarkConfig,
  type BenchmarkResult,
  type Progress,
} from '../benchmark/types';
import { SessionStore } from './session.store';
import { ViewStore } from './view.store';

/** Runs benchmarks and holds their results. The runner itself is plain TypeScript. */
@Injectable({ providedIn: 'root' })
export class BenchmarkStore {
  private readonly session = inject(SessionStore);
  private readonly view = inject(ViewStore);
  private controller: AbortController | null = null;

  /** The settings the user edits. The model comes from the header, so it is added in `effective`. */
  readonly draft = signal<BenchmarkConfig>({ ...DEFAULT_BENCHMARK_CONFIG });
  readonly effective = computed<BenchmarkConfig>(() => {
    const draft = this.draft();
    return {
      ...draft,
      model: this.session.model().trim(),
      // Models configured earlier are kept in the draft, but they only take part while comparing.
      comparisonModels: draft.compareModels ? draft.comparisonModels : [],
      strategies: draft.strategies.map((s) =>
        isContextStrategy(s.id)
          ? { id: s.id, settings: resolveSettings(strategyDefinition(s.id), s.settings) }
          : s,
      ),
    };
  });
  readonly estimate = computed(() => estimateBenchmark(this.effective()));
  /** The models that will take part: just the header model unless comparison is enabled. */
  readonly activeModels = computed(() => activeModels(this.effective()));
  /** Everything that can be checked before the first request (models, generation settings, prices). */
  readonly startCheck = computed(() => checkBeforeStart(this.effective()));
  /** Why a model cannot be added, or null. Set by `addComparisonModel`. */
  readonly modelError = signal<string | null>(null);

  /** The user must confirm that the benchmark spends real API quota before it can start. */
  readonly acknowledged = signal(false);
  readonly running = signal(false);
  readonly result = signal<BenchmarkResult | null>(null);

  /**
   * Views of the EXECUTED benchmark. They read the result only, never the draft: changing the setup
   * after a run cannot change what the results show.
   */
  readonly summaries = computed(() => {
    const result = this.result();
    return result ? summarizeStrategies(result) : [];
  });
  /** True only when the executed benchmark had several active models. */
  readonly isMultiModel = computed(
    () => (this.result()?.modelComparison.activeModels.length ?? 0) > 1,
  );
  /** Focus filters. They only hide cells in the views: nothing is recomputed or rerun. */
  readonly focusModel = signal<string | null>(null);
  readonly focusCondition = signal<string | null>(null);
  readonly visibleSummaries = computed(() =>
    this.summaries().filter(
      (s) =>
        (this.focusModel() === null || s.model === this.focusModel()) &&
        (this.focusCondition() === null || s.configId === this.focusCondition()),
    ),
  );
  /** The runs of the cells that are in focus, in execution order. */
  readonly visibleRuns = computed(() => {
    const cells = new Set(this.visibleSummaries().map((s) => s.cellId));
    return (this.result()?.runs ?? []).filter((r) => cells.has(r.cellId));
  });
  /** Position of a model among the executed models. Used to tell models apart in charts. */
  modelIndex(model: string): number {
    return Math.max(0, this.result()?.modelComparison.activeModels.indexOf(model) ?? 0);
  }

  readonly progress = signal<Progress | null>(null);
  readonly error = signal<string | null>(null);

  readonly canStart = computed(
    () =>
      !this.running() &&
      this.acknowledged() &&
      this.session.hasApiKey() &&
      this.draft().strategies.length > 0 &&
      duplicateConfigurations(this.effective().strategies).length === 0 &&
      this.startCheck().errors.length === 0,
  );

  /** Turns model comparison on or off. Nothing else in the configuration changes. */
  setCompareModels(on: boolean): void {
    this.modelError.set(null);
    this.update({ compareModels: on });
  }

  /** Adds an additional model. Returns the problem when it cannot be added. */
  addComparisonModel(raw: string): string | null {
    const id = raw.trim();
    const current = this.activeModels();
    const problem =
      id === ''
        ? 'Enter a model ID.'
        : current.includes(id)
          ? `${id} is already in the comparison.`
          : this.draft().comparisonModels.includes(id)
            ? `${id} is already in the comparison.`
            : null;
    this.modelError.set(problem);
    if (!problem) {
      this.update({ comparisonModels: [...this.draft().comparisonModels, id] });
    }
    return problem;
  }

  removeComparisonModel(id: string): void {
    this.modelError.set(null);
    this.update({ comparisonModels: this.draft().comparisonModels.filter((m) => m !== id) });
  }

  update(patch: Partial<BenchmarkConfig>): void {
    this.draft.update((c) => ({ ...c, ...patch }));
    this.acknowledged.set(false);
  }

  isSelected(id: string): boolean {
    return this.draft().strategies.some((s) => s.id === id);
  }

  /** The state of a boolean setting across the selected configurations of a strategy. */
  variantMode(id: string, key: string, fallback: number): 'on' | 'off' | 'both' {
    const values = new Set(
      this.draft()
        .strategies.filter((s) => s.id === id)
        .map((s) => s.settings[key] ?? fallback),
    );
    return values.size > 1 ? 'both' : values.has(0) ? 'off' : 'on';
  }

  /**
   * Sets a boolean setting of a strategy. `both` selects two configurations of the same strategy
   * (for an ablation). They stay independent conditions with their own identity.
   */
  setVariantMode(id: string, key: string, mode: 'on' | 'off' | 'both'): void {
    const current = this.draft().strategies.filter((s) => s.id === id);
    const base = { ...(current[0]?.settings ?? {}) };
    const variants = mode === 'both' ? [1, 0] : [mode === 'on' ? 1 : 0];
    const others = this.draft().strategies.filter((s) => s.id !== id);
    this.update({
      strategies: [...others, ...variants.map((v) => ({ id, settings: { ...base, [key]: v } }))],
    });
  }

  toggleStrategy(id: string, on: boolean): void {
    const current = this.draft().strategies;
    this.update({
      strategies: on
        ? [...current.filter((s) => s.id !== id), { id, settings: {} }]
        : current.filter((s) => s.id !== id),
    });
  }

  setStrategySetting(id: string, key: string, value: number): void {
    this.update({
      strategies: this.draft().strategies.map((s) =>
        s.id === id ? { ...s, settings: { ...s.settings, [key]: value } } : s,
      ),
    });
  }

  settingValue(id: string, key: string, fallback: number): number {
    return this.draft().strategies.find((s) => s.id === id)?.settings[key] ?? fallback;
  }

  /** Sets the prices of the primary (header) model. */
  setPricing(pricing: PricingConfig | null): void {
    this.update({ pricing });
  }

  /** Sets the prices of a model of the comparison. For the primary model it is `setPricing`. */
  setModelPricing(model: string, pricing: PricingConfig | null): void {
    if (model === this.effective().model) {
      this.setPricing(pricing);
    } else {
      this.update({ pricingByModel: { ...this.draft().pricingByModel, [model]: pricing } });
    }
  }

  /** The prices the experimenter chose for a model. */
  pricingOf(model: string): PricingConfig | null {
    return model === this.effective().model
      ? this.draft().pricing
      : (this.draft().pricingByModel[model] ?? null);
  }

  /** The official list price that applies today to the header model, if there is a verified preset. */
  readonly preset = computed(() => applicablePreset(this.session.model()));

  /** Every verified price schedule of a model (historical and future ones included). */
  schedulesOf(model: string) {
    return presetsFor(model);
  }

  /** The schedule that applies today to a model, if one is verified. */
  applicableFor(model: string) {
    return applicablePreset(model);
  }

  async start(): Promise<void> {
    if (!this.canStart()) {
      return;
    }
    const config = this.effective();
    this.controller = new AbortController();
    this.error.set(null);
    this.result.set(null);
    this.focusModel.set(null);
    this.focusCondition.set(null);
    this.running.set(true);
    this.view.benchmarkRunning.set(true);
    try {
      const result = await runBenchmark(config, {
        client: this.session.client,
        getSecrets: this.session.secrets,
        signal: this.controller.signal,
        onUpdate: (partial, progress) => {
          this.result.set(partial);
          this.progress.set(progress);
        },
      });
      this.result.set(result);
    } catch (error) {
      this.error.set(this.session.redact(error instanceof Error ? error.message : String(error)));
    } finally {
      this.running.set(false);
      this.view.benchmarkRunning.set(false);
      this.controller = null;
      this.acknowledged.set(false);
    }
  }

  cancel(): void {
    this.controller?.abort();
  }

  /**
   * Downloads a file made in the browser. Nothing is uploaded. Large files are assembled from many
   * small pieces (a Blob of strings), never from one string, so they cannot hit the string length limit.
   */
  download(kind: ExportKind): void {
    const result = this.result();
    if (!result) {
      return;
    }
    const secrets = this.session.secrets();
    const files: Record<ExportKind, () => [BlobPart[], string, string]> = {
      summary: () => [
        [exportSummaryJson(result, { secrets })],
        'application/json',
        'benchmark-summary.json',
      ],
      detailed: () => [
        [exportDetailedJson(result, { secrets })],
        'application/json',
        'benchmark-detailed.json',
      ],
      diagnostic: () => [
        exportDiagnosticNdjson(result, { secrets }),
        'application/x-ndjson',
        'benchmark-diagnostic.ndjson',
      ],
      'diagnostic-snapshots': () => [
        exportDiagnosticNdjson(result, { secrets, includeSnapshots: true }),
        'application/x-ndjson',
        'benchmark-diagnostic-with-snapshots.ndjson',
      ],
      runs: () => [[exportRunsCsv(result)], 'text/csv', 'benchmark-runs.csv'],
      turns: () => [[exportTurnsCsv(result)], 'text/csv', 'benchmark-turns.csv'],
      strategies: () => [[exportStrategiesCsv(result)], 'text/csv', 'benchmark-strategies.csv'],
    };
    const [parts, type, name] = files[kind]();
    const url = URL.createObjectURL(new Blob(parts, { type: `${type};charset=utf-8` }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  }
}

export type ExportKind =
  'summary' | 'detailed' | 'diagnostic' | 'diagnostic-snapshots' | 'runs' | 'turns' | 'strategies';
