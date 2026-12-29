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
import { duplicateConfigurations } from '../benchmark/configuration';
import { presetFor, type PricingConfig } from '../benchmark/pricing';
import { runBenchmark } from '../benchmark/runner';
import {
  DEFAULT_BENCHMARK_CONFIG,
  isControl,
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
  readonly effective = computed<BenchmarkConfig>(() => ({
    ...this.draft(),
    model: this.session.model(),
    strategies: this.draft().strategies.map((s) =>
      isControl(s.id)
        ? s
        : { id: s.id, settings: resolveSettings(strategyDefinition(s.id), s.settings) },
    ),
  }));
  readonly estimate = computed(() => estimateBenchmark(this.effective()));

  /** The user must confirm that the benchmark spends real API quota before it can start. */
  readonly acknowledged = signal(false);
  readonly running = signal(false);
  readonly result = signal<BenchmarkResult | null>(null);
  readonly progress = signal<Progress | null>(null);
  readonly error = signal<string | null>(null);

  readonly canStart = computed(
    () =>
      !this.running() &&
      this.acknowledged() &&
      this.session.hasApiKey() &&
      this.draft().strategies.length > 0 &&
      duplicateConfigurations(this.effective().strategies).length === 0,
  );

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

  setPricing(pricing: PricingConfig | null): void {
    this.update({ pricing });
  }

  /** The official list price for the current model, if there is a verified preset. */
  readonly preset = computed(() => presetFor(this.session.model()));

  async start(): Promise<void> {
    if (!this.canStart()) {
      return;
    }
    const config = this.effective();
    this.controller = new AbortController();
    this.error.set(null);
    this.result.set(null);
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
