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
import { applicablePreset, presetById, presetsFor, type PricingConfig } from '../benchmark/pricing';
import {
  AUTO_PRICING,
  NO_MANUAL_PRICES,
  categoryLabel,
  manualFromConfig,
  parsePriceInput,
  resolveChoice,
  type ManualPrices,
  type PricingChoice,
  type ResolvedPricing,
} from '../benchmark/pricing-setup';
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
  /**
   * What the experimenter chose for the cost estimate of each model, by model ID. A model without an
   * entry is on automatic pricing. The entries belong to the model, so switching the header model back
   * and forth restores its own choice, and one model's prices never reach another.
   */
  readonly pricingChoices = signal<Readonly<Record<string, PricingChoice>>>({});
  /**
   * The moment prices are resolved at. It moves forward whenever the setup changes and again when a
   * benchmark starts, so a setup that stays open across a price change never starts with stale prices.
   */
  private readonly clock = signal(new Date());
  /** The models in the order the benchmark will use them, derived from the draft and the header. */
  private readonly modelsInUse = computed(() =>
    activeModels({
      model: this.session.model(),
      compareModels: this.draft().compareModels,
      comparisonModels: this.draft().comparisonModels,
    }),
  );
  /** The resolved estimate prices of every ACTIVE model. Inactive models are not resolved at all. */
  readonly resolvedPricing = computed<Readonly<Record<string, ResolvedPricing>>>(() => {
    const choices = this.pricingChoices();
    const now = this.clock();
    return Object.fromEntries(
      this.modelsInUse().map((m) => [m, resolveChoice(m, choices[m], now)]),
    );
  });
  readonly effective = computed<BenchmarkConfig>(() => {
    const draft = this.draft();
    const models = this.modelsInUse();
    const resolved = this.resolvedPricing();
    return {
      ...draft,
      model: this.session.model().trim(),
      // Models configured earlier are kept in the draft, but they only take part while comparing.
      comparisonModels: draft.compareModels ? draft.comparisonModels : [],
      // Prices come from the per-model choices, for the active models only.
      pricing: resolved[models[0]]?.config ?? null,
      pricingByModel: Object.fromEntries(
        models.slice(1).map((m) => [m, resolved[m]?.config ?? null]),
      ),
      incompletePricing: Object.fromEntries(
        models.flatMap((m) =>
          resolved[m]?.source === 'manual-incomplete' ? [[m, resolved[m].missing]] : [],
        ),
      ),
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
  readonly startCheck = computed(() => checkBeforeStart(this.effective(), this.clock()));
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
    this.clock.set(new Date());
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

  /** Sets how the cost of one model is estimated. The choice belongs to that model only. */
  setPricingChoice(model: string, choice: PricingChoice): void {
    this.pricingChoices.update((c) => ({ ...c, [model]: choice }));
    this.clock.set(new Date());
    this.acknowledged.set(false);
  }
  /** Back to the automatic, currently applicable official prices (if the model has any). */
  useAutomaticPricing(model: string): void {
    this.setPricingChoice(model, AUTO_PRICING);
  }
  /** One explicitly chosen schedule, historical or future ones included. It never follows the date. */
  usePricingPreset(model: string, presetId: string): void {
    if (presetById(presetId)?.model === model) {
      this.setPricingChoice(model, { mode: 'preset', presetId });
    }
  }
  /** Turns the cost estimate of a model off. Nothing restores its prices afterwards. */
  disablePricing(model: string): void {
    this.setPricingChoice(model, { mode: 'off' });
  }
  /**
   * Enters one manual price of a model. The other categories keep the values the model has now (a
   * copy of the preset it started from, or nothing). An empty input is a missing price, never zero.
   */
  setManualPrice(model: string, key: keyof ManualPrices, raw: string): void {
    const current = this.pricingChoices()[model] ?? AUTO_PRICING;
    const resolved = this.resolvedPricing()[model] ?? resolveChoice(model, current, this.clock());
    const base: ManualPrices =
      current.mode === 'manual'
        ? current.prices
        : resolved.config
          ? manualFromConfig(resolved.config)
          : NO_MANUAL_PRICES;
    this.setPricingChoice(model, {
      mode: 'manual',
      prices: { ...base, [key]: parsePriceInput(raw) },
    });
  }
  /** The prices the cost estimate of a model uses now, or null when it has none. */
  pricingOf(model: string): PricingConfig | null {
    return this.resolvedPricing()[model]?.config ?? null;
  }
  /** Why a model has no complete manual prices, in words. Null when it has no such problem. */
  incompleteMessage(model: string): string | null {
    const resolved = this.resolvedPricing()[model];
    return resolved?.source === 'manual-incomplete'
      ? `Prices for ${model} are incomplete. Missing: ${resolved.missing.map(categoryLabel).join(', ')}.`
      : null;
  } /** The official list price that applies today to the header model, if there is a verified preset. */
  readonly preset = computed(() => applicablePreset(this.session.model(), this.clock()));

  /** Every verified price schedule of a model (historical and future ones included). */
  schedulesOf(model: string) {
    return presetsFor(model);
  }

  /** The schedule that applies today to a model, if one is verified. */
  applicableFor(model: string) {
    return applicablePreset(model, this.clock());
  }

  async start(): Promise<void> {
    // Prices are resolved again at this moment: a schedule that changed while the setup was open applies.
    const now = new Date();
    this.clock.set(now);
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
        now,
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
