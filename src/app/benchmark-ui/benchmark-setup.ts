import { Component, computed, inject } from '@angular/core';
import { STRATEGY_DEFINITIONS } from '../agent/strategies';
import type { DatasetProfile } from '../agent/flights/template';
import { describeRange, presetById, type PricingConfig } from '../benchmark/pricing';
import type { ManualPrices } from '../benchmark/pricing-setup';
import { modelProblems } from '../benchmark/experiment';
import {
  ARCHITECTURE_NAMES,
  HYBRID_FULL_HISTORY_ID,
  HYBRID_INCREMENTAL_STATE_ID,
} from '../agent/hybrid/ids';
import { MODEL_SUGGESTIONS } from '../state/models';
import { REFERENCE_ID, STATELESS_ID } from '../benchmark/types';
import { SYSTEM_PROMPT_VARIANTS, type SystemPromptVariant } from '../agent/system-prompt';
import type { ThinkingLevelSetting } from '../agent/types';
import { SCENARIOS, scenarioById } from '../scenarios';
import { SCENARIO_LENGTHS, type ScenarioLength } from '../scenarios/types';
import { BenchmarkStore } from '../state/benchmark.store';
import { SessionStore } from '../state/session.store';
import { strategyStyle } from './meta';

const HYBRID_OPTIONS = [
  {
    id: HYBRID_FULL_HISTORY_ID,
    label: 'Full history + deterministic selection',
    description:
      'Each turn the model reconstructs the active requirements from the whole conversation (your messages and the deterministic replies). TypeScript then searches, filters and selects.',
  },
  {
    id: HYBRID_INCREMENTAL_STATE_ID,
    label: 'Incremental state + deterministic selection',
    description:
      'Each turn the model updates the previous requirements with the latest message only. TypeScript then searches, filters and selects. It sees no conversation history.',
  },
] as const;
void ARCHITECTURE_NAMES;

const num = (event: Event, fallback = 0) => {
  const value = Number((event.target as HTMLInputElement).value);
  return Number.isFinite(value) ? value : fallback;
};

@Component({
  selector: 'app-benchmark-setup',
  template: `
    <section class="bm-card" aria-label="Benchmark setup">
      <h2>Setup</h2>
      <div class="bm-grid">
        <label class="bm-field">
          <span class="label">Scenario</span>
          <select
            class="field"
            [value]="draft().scenarioId"
            (change)="store.update({ scenarioId: val($event) })"
          >
            @for (s of scenarios; track s.id) {
              <option [value]="s.id" [selected]="s.id === draft().scenarioId">{{ s.name }}</option>
            }
          </select>
        </label>
        <label class="bm-field">
          <span class="label">Scenario length</span>
          <select
            class="field"
            [value]="draft().length"
            (change)="store.update({ length: asLength(val($event)) })"
          >
            @for (l of lengths; track l) {
              <option [value]="l" [selected]="l === draft().length">{{ lengthLabel(l) }}</option>
            }
          </select>
        </label>
        <label class="bm-field">
          <span class="label">Dataset size (GDN–BCN)</span>
          <select
            class="field"
            [value]="draft().datasetProfile"
            (change)="store.update({ datasetProfile: asProfile(val($event)) })"
          >
            <option value="small">Small: 16 itineraries</option>
            <option value="medium">Medium: 50 itineraries</option>
            <option value="large">Large: 150 itineraries</option>
          </select>
        </label>
        <div class="bm-field">
          <span class="label">Model</span>
          <span class="mono">{{ session.model() }}</span>
          <small>Change it in the header.</small>
        </div>
      </div>
      <p class="hint">{{ scenarioHint() }}</p>

      <label class="bm-ack bm-compare-toggle">
        <input
          type="checkbox"
          [checked]="draft().compareModels"
          (change)="store.setCompareModels($any($event.target).checked)"
        />
        <strong>Compare models</strong>
      </label>
      <p class="hint">
        Run the same experiment with multiple models to compare decision quality, token usage,
        latency and estimated cost.
      </p>
      @if (draft().compareModels) {
        <div class="bm-panel" role="group" aria-label="Models to compare">
          <h3 class="label">Models in the comparison</h3>
          <ul class="bm-models">
            @for (m of store.activeModels(); track m; let first = $first) {
              <li>
                <span class="mono">{{ m }}</span>
                @if (first) {
                  <span class="bm-tag">selected in the header</span>
                } @else {
                  <button
                    type="button"
                    class="btn"
                    [attr.aria-label]="'Remove ' + m"
                    (click)="store.removeComparisonModel(m)"
                  >
                    Remove
                  </button>
                }
              </li>
            }
          </ul>
          <div class="bm-actions">
            @for (m of addableModels(); track m) {
              <button type="button" class="btn" (click)="store.addComparisonModel(m)">
                Add {{ m }}
              </button>
            }
          </div>
          <div class="bm-actions">
            <input
              #custom
              class="field mono"
              type="text"
              list="model-options"
              spellcheck="false"
              placeholder="Another model ID"
              aria-label="Another model ID to add"
              (keydown.enter)="addCustom(custom)"
            />
            <button type="button" class="btn" (click)="addCustom(custom)">Add model</button>
          </div>
          @if (store.modelError(); as error) {
            <p class="bm-warn" role="alert">{{ error }}</p>
          }
          @for (problem of modelProblems(); track problem) {
            <p class="bm-warn" role="alert">{{ problem }}</p>
          }
          <p class="hint">
            Every model runs the same conditions with the same generation settings. Enabling model
            comparison increases the number of requests and the potential cost. Nothing starts until
            you press Start.
          </p>
        </div>
      }

      <h3 class="label">Context strategies</h3>
      <ul class="bm-strategies">
        @for (d of definitions; track d.id) {
          <li>
            <label>
              <input
                type="checkbox"
                [checked]="store.isSelected(d.id)"
                (change)="store.toggleStrategy(d.id, $any($event.target).checked)"
              />
              <i class="swatch" [style.background]="color(d.id)"></i>
              <strong>{{ d.name }}</strong>
            </label>
            <small>{{ d.description }}</small>
            @if (store.isSelected(d.id)) {
              <div class="bm-settings">
                @for (s of d.settings; track s.key) {
                  @if (s.kind === 'boolean') {
                    <label class="bm-field inline">
                      <span class="label">{{ s.label }}</span>
                      <select
                        class="field"
                        [attr.aria-label]="s.label + ' for ' + d.name"
                        (change)="store.setVariantMode(d.id, s.key, variant(val($event)))"
                      >
                        <option
                          value="on"
                          [selected]="store.variantMode(d.id, s.key, s.default) === 'on'"
                        >
                          Yes (default)
                        </option>
                        <option
                          value="off"
                          [selected]="store.variantMode(d.id, s.key, s.default) === 'off'"
                        >
                          No
                        </option>
                        <option
                          value="both"
                          [selected]="store.variantMode(d.id, s.key, s.default) === 'both'"
                        >
                          Compare both (two conditions)
                        </option>
                      </select>
                    </label>
                  } @else {
                    <label class="bm-field inline">
                      <span class="label">{{ s.label }}</span>
                      <input
                        class="field mono"
                        type="number"
                        [min]="s.min"
                        [max]="s.max"
                        [value]="store.settingValue(d.id, s.key, s.default)"
                        (change)="store.setStrategySetting(d.id, s.key, number($event, s.default))"
                      />
                    </label>
                  }
                }
              </div>
            }
          </li>
        }
        <li class="reference">
          <label>
            <input
              type="checkbox"
              [checked]="store.isSelected(reference)"
              (change)="store.toggleStrategy(reference, $any($event.target).checked)"
            />
            <i class="swatch" [style.background]="color(reference)"></i>
            <strong>Informed reference (fresh context)</strong>
            <span class="bm-tag">control</span>
          </label>
          <small>
            A new agent per scored turn gets a complete, correct restatement of the current
            requirements and no history. It shows what the model does when it is told exactly what
            the traveller needs. It is not a context strategy and is never ranked, and it is not a
            bound that any strategy must stay below.
          </small>
        </li>
        <li class="reference">
          <label>
            <input
              type="checkbox"
              [checked]="store.isSelected(stateless)"
              (change)="store.toggleStrategy(stateless, $any($event.target).checked)"
            />
            <i class="swatch" [style.background]="color(stateless)"></i>
            <strong>Current message only</strong>
            <span class="bm-tag">control</span>
          </label>
          <small>
            A new agent per scored turn gets the same system prompt and tools, the current user
            message and its own tool calls, and nothing else: no earlier conversation, no state, no
            restated requirements. It shows how far a scenario can be solved without memory.
          </small>
        </li>
      </ul>

      <h3 class="label">Hybrid architectures</h3>
      <p class="hint">
        The model interprets travel requirements. TypeScript searches, filters and selects flights
        deterministically.
      </p>
      <ul class="bm-strategies">
        @for (h of hybrids; track h.id) {
          <li class="hybrid">
            <label>
              <input
                type="checkbox"
                [checked]="store.isSelected(h.id)"
                (change)="store.toggleStrategy(h.id, $any($event.target).checked)"
              />
              <i class="swatch" [style.background]="color(h.id)"></i>
              <strong>{{ h.label }}</strong>
              <span class="bm-tag">hybrid</span>
            </label>
            <small>{{ h.description }}</small>
          </li>
        }
      </ul>

      <h3 class="label">Experiment</h3>
      <div class="bm-grid">
        <label class="bm-field">
          <span class="label">Repetitions</span>
          <input
            class="field mono"
            type="number"
            min="1"
            max="50"
            [value]="draft().repetitions"
            (change)="store.update({ repetitions: clamp(number($event, 1), 1, 50) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Strategy order</span>
          <select
            class="field"
            [value]="draft().order"
            (change)="store.update({ order: asOrder(val($event)) })"
          >
            <option value="counterbalanced">Counterbalanced (balanced Latin square)</option>
            <option value="random">Randomized (seeded)</option>
            <option value="fixed">Fixed</option>
          </select>
        </label>
        <label class="bm-field">
          <span class="label">Search result order</span>
          <select
            class="field"
            [value]="draft().searchOrder"
            (change)="
              store.update({
                searchOrder: val($event) === 'original' ? 'original' : 'seeded-shuffle',
              })
            "
          >
            <option value="seeded-shuffle">Seeded shuffle (one permutation per repetition)</option>
            <option value="original">Dataset order (answers near the top)</option>
          </select>
        </label>
        <label class="bm-field">
          <span class="label">System prompt</span>
          <select
            class="field"
            [value]="draft().systemPromptVariant"
            (change)="store.update({ systemPromptVariant: asVariant(val($event)) })"
          >
            @for (v of promptVariants; track v) {
              <option [value]="v">
                {{ v === 'default' ? 'Default' : 'Requirement list (experimental, old behaviour)' }}
              </option>
            }
          </select>
        </label>
        <label class="bm-field">
          <span class="label">Randomization seed</span>
          <input
            class="field mono"
            type="number"
            [value]="draft().seed"
            (change)="store.update({ seed: Math.trunc(number($event, 1)) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Delay between turns (ms)</span>
          <input
            class="field mono"
            type="number"
            min="0"
            [value]="draft().delayBetweenTurnsMs"
            (change)="store.update({ delayBetweenTurnsMs: clamp(number($event), 0, 600000) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Delay between runs (ms)</span>
          <input
            class="field mono"
            type="number"
            min="0"
            [value]="draft().delayBetweenRunsMs"
            (change)="store.update({ delayBetweenRunsMs: clamp(number($event), 0, 600000) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Max total requests</span>
          <input
            class="field mono"
            type="number"
            min="1"
            [value]="draft().maxTotalRequests"
            (change)="
              store.update({ maxTotalRequests: Math.max(1, Math.trunc(number($event, 1))) })
            "
          />
        </label>
        <label class="bm-field">
          <span class="label">Max total reported tokens (blank = no limit)</span>
          <input
            class="field mono"
            type="number"
            min="1"
            [value]="draft().maxTotalTokens ?? ''"
            (change)="store.update({ maxTotalTokens: optionalNumber($event) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Max estimated spend, USD (blank = no limit)</span>
          <input
            class="field mono"
            type="number"
            min="0"
            step="any"
            [value]="draft().maxEstimatedUsd ?? ''"
            (change)="store.update({ maxEstimatedUsd: optionalNumber($event) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Request timeout, seconds (blank = none)</span>
          <input
            class="field mono"
            type="number"
            min="1"
            [value]="draft().requestTimeoutMs === null ? '' : draft().requestTimeoutMs! / 1000"
            (change)="store.update({ requestTimeoutMs: timeoutMs($event) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Model seed (blank = provider default)</span>
          <input
            class="field mono"
            type="number"
            [value]="draft().generation.seed ?? ''"
            (change)="setModelSeed($event)"
          />
        </label>
        <label class="bm-field">
          <span class="label">Thinking level (blank = provider default)</span>
          <select class="field" (change)="setThinkingLevel(val($event))">
            <option value="" [selected]="!draft().generation.thinkingLevel">
              Provider default
            </option>
            @for (l of thinkingLevels; track l) {
              <option [value]="l" [selected]="draft().generation.thinkingLevel === l">
                {{ l }}
              </option>
            }
          </select>
        </label>
        <label class="bm-field">
          <span class="label">Thinking budget, tokens (blank = default)</span>
          <input
            class="field mono"
            type="number"
            min="-1"
            [value]="draft().generation.thinkingBudget ?? ''"
            (change)="setThinkingBudget($event)"
          />
        </label>
        <label class="bm-field">
          <span class="label">Context filler, tokens (blank = scenario size)</span>
          <input
            class="field mono"
            type="number"
            min="0"
            [value]="draft().contextTargetTokens ?? ''"
            (change)="store.update({ contextTargetTokens: optionalNumber($event) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Max requests per turn</span>
          <input
            class="field mono"
            type="number"
            min="1"
            max="30"
            [value]="draft().maxRequestsPerTurn"
            (change)="store.update({ maxRequestsPerTurn: clamp(number($event, 8), 1, 30) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Retries per turn (API errors)</span>
          <input
            class="field mono"
            type="number"
            min="0"
            max="5"
            [value]="draft().maxRetriesPerTurn"
            (change)="store.update({ maxRetriesPerTurn: clamp(number($event), 0, 5) })"
          />
        </label>
        <label class="bm-field">
          <span class="label">Temperature (blank = default)</span>
          <input
            class="field mono"
            type="number"
            min="0"
            max="2"
            step="0.1"
            [value]="draft().generation.temperature ?? ''"
            (change)="setTemperature($event)"
          />
        </label>
      </div>

      <label class="bm-ack">
        <input
          type="checkbox"
          [checked]="draft().keepRequestSnapshots"
          (change)="store.update({ keepRequestSnapshots: $any($event.target).checked })"
        />
        Keep the messages of every request (needed to inspect the exact context and to export them).
        Messages are stored once and shared, so a long conversation is not copied for every request.
      </label>
      <h3 class="label">Cost estimate (optional)</h3>
      <p class="hint">
        Estimated from list prices per million tokens. It is not a bill, and free-tier use still has
        an underlying inference cost. A model with verified official prices uses them automatically.
        You can enter prices by hand or turn the estimate off. The prices are frozen when the
        benchmark starts.
      </p>
      @for (m of store.activeModels(); track m) {
        <div class="bm-model-pricing" role="group" [attr.aria-label]="'Prices for ' + m">
          @if (draft().compareModels) {
            <h4 class="label mono">Prices for {{ m }}</h4>
          }
          <p class="hint" role="note">{{ pricingStatus(m) }}</p>
          <div class="bm-grid">
            @for (f of priceFields; track f.key) {
              <label class="bm-field">
                <span class="label">{{ f.label }}</span>
                <input
                  class="field mono"
                  type="number"
                  min="0"
                  step="any"
                  [value]="price(m, f.key)"
                  (change)="setPrice(m, f.key, $event)"
                />
              </label>
            }
          </div>
          <div class="bm-actions">
            @if (store.applicableFor(m); as preset) {
              <button type="button" class="btn" (click)="store.useAutomaticPricing(m)">
                Use official list prices for {{ m }}
              </button>
              <small
                >Applies today ({{ describeRange(preset) }}). Verified {{ preset.verifiedOn }} at
                {{ preset.sourceUrl }}. {{ preset.note }}</small
              >
            } @else {
              <small
                >No verified price schedule applies today to {{ m }}. Enter prices by hand.</small
              >
            }
            @if (store.resolvedPricing()[m]?.source !== 'off') {
              <button type="button" class="btn" (click)="store.disablePricing(m)">
                Turn off cost estimate
              </button>
            }
          </div>
          @if (store.incompleteMessage(m); as incomplete) {
            <p class="bm-warn" role="alert">
              {{ incomplete }} Enter a price for every category (0 is a valid price), or use
              official prices or turn the estimate off.
            </p>
          }
          @if (pricingNote(m); as note) {
            <p class="bm-warn" role="note">{{ note }}</p>
          }
          @if (draft().maxEstimatedUsd !== null) {
            <p class="hint" role="note">{{ spendSourceText(m) }}</p>
          }
          @if (store.schedulesOf(m).length > 1) {
            <details class="bm-advanced">
              <summary>Advanced pricing: other price schedules for {{ m }}</summary>
              <p class="hint">
                Historical and future schedules exist for reproducible comparisons. The schedule you
                pick is frozen when the benchmark starts. A spend limit never uses it: the limit
                uses the schedule that applies on the start date.
              </p>
              <ul class="bm-schedules">
                @for (s of store.schedulesOf(m); track s.presetId) {
                  <li>
                    <button
                      type="button"
                      class="btn"
                      (click)="store.usePricingPreset(m, s.presetId)"
                    >
                      Use {{ describeRange(s) }}
                    </button>
                    <span class="mono"
                      >{{ s.config.inputPerMillion }} / {{ s.config.cachedInputPerMillion }} /
                      {{ s.config.outputPerMillion }} USD per 1M (input / cached / output)</span
                    >
                    <small>{{ s.presetId }}. Verified {{ s.verifiedOn }}.</small>
                  </li>
                }
              </ul>
            </details>
          }
        </div>
      }
    </section>
  `,
})
export class BenchmarkSetup {
  protected readonly store = inject(BenchmarkStore);
  protected readonly session = inject(SessionStore);
  protected readonly draft = this.store.draft;
  protected readonly scenarios = SCENARIOS;
  protected readonly lengths = SCENARIO_LENGTHS;
  protected readonly definitions = STRATEGY_DEFINITIONS;
  protected readonly reference = REFERENCE_ID;
  protected readonly stateless = STATELESS_ID;
  protected readonly promptVariants = SYSTEM_PROMPT_VARIANTS;
  protected readonly thinkingLevels: readonly ThinkingLevelSetting[] = [
    'MINIMAL',
    'LOW',
    'MEDIUM',
    'HIGH',
  ];
  protected readonly Math = Math;
  protected readonly number = num;
  protected readonly color = (id: string) => strategyStyle(id).color;
  protected readonly priceFields = [
    { key: 'inputPerMillion', label: 'Uncached input $/1M' },
    { key: 'cachedInputPerMillion', label: 'Cached input $/1M' },
    { key: 'outputPerMillion', label: 'Output $/1M (incl. thinking)' },
  ] as const;

  protected readonly scenarioHint = computed(() => {
    const scenario = scenarioById(this.draft().scenarioId);
    const turns = scenario.build(this.draft().length).turns.length;
    return `${scenario.description} ${scenario.lengthMeaning} This run: ${turns} turn(s) of conversation.`;
  });

  protected val(event: Event): string {
    return (event.target as HTMLSelectElement).value;
  }
  protected variant = (v: string) =>
    (v === 'off' || v === 'both' ? v : 'on') as 'on' | 'off' | 'both';
  protected asLength = (v: string) => v as ScenarioLength;
  protected asProfile = (v: string) => v as DatasetProfile;
  protected clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Math.trunc(v)));

  protected lengthLabel(length: ScenarioLength): string {
    const turns = scenarioById(this.draft().scenarioId).build(length).turns.length;
    const injected = scenarioById(this.draft().scenarioId).build(length).injectedContext.length;
    return injected > 0
      ? `${length}: ${injected} turns of injected context`
      : `${length}: ${turns} turns`;
  }

  protected asOrder = (v: string) =>
    (v === 'random' || v === 'fixed' ? v : 'counterbalanced') as
      'fixed' | 'random' | 'counterbalanced';
  protected asVariant = (v: string) => v as SystemPromptVariant;

  /** A number, or null when the field is empty or not a positive number. */
  protected optionalNumber(event: Event): number | null {
    const raw = (event.target as HTMLInputElement).value.trim();
    const value = Number(raw);
    return raw === '' || !Number.isFinite(value) || value <= 0 ? null : value;
  }

  protected timeoutMs(event: Event): number | null {
    const seconds = this.optionalNumber(event);
    return seconds === null ? null : Math.round(seconds * 1000);
  }

  /** Only a chosen thinking level is sent. Choosing "provider default" removes it from the settings. */
  protected setThinkingLevel(value: string): void {
    const { thinkingLevel, ...rest } = this.draft().generation;
    void thinkingLevel;
    this.store.update({
      generation: value ? { ...rest, thinkingLevel: value as ThinkingLevelSetting } : rest,
    });
  }

  protected setModelSeed(event: Event): void {
    const raw = (event.target as HTMLInputElement).value.trim();
    const { seed, ...rest } = this.draft().generation;
    void seed;
    const value = Number(raw);
    this.store.update({
      generation:
        raw === '' || !Number.isFinite(value) ? rest : { ...rest, seed: Math.trunc(value) },
    });
  }
  protected setThinkingBudget(event: Event): void {
    const raw = (event.target as HTMLInputElement).value.trim();
    const { thinkingBudget, ...rest } = this.draft().generation;
    void thinkingBudget;
    const value = Number(raw);
    this.store.update({
      generation:
        raw === '' || !Number.isFinite(value)
          ? rest
          : { ...rest, thinkingBudget: Math.trunc(value) },
    });
  }

  protected setTemperature(event: Event): void {
    const raw = (event.target as HTMLInputElement).value.trim();
    const value = Number(raw);
    const { temperature, ...rest } = this.draft().generation;
    void temperature;
    this.store.update({
      generation:
        raw === '' || !Number.isFinite(value)
          ? rest
          : { ...rest, temperature: Math.min(2, Math.max(0, value)) },
    });
  }

  protected price(model: string, key: keyof PricingConfig): string {
    const choice = this.store.pricingChoices()[model];
    // An incomplete manual entry shows exactly what was entered: a missing price stays empty.
    const value =
      choice?.mode === 'manual'
        ? choice.prices[key as keyof ManualPrices]
        : this.store.pricingOf(model)?.[key];
    return typeof value === 'number' ? String(value) : '';
  }
  /** A hand edit makes the prices manual. An empty input is a missing price, never zero. */
  protected setPrice(model: string, key: keyof PricingConfig, event: Event): void {
    this.store.setManualPrice(
      model,
      key as keyof ManualPrices,
      (event.target as HTMLInputElement).value,
    );
  }
  /** Names the source of the estimate prices of a model and the dates that apply. */
  protected pricingStatus(model: string): string {
    return this.store.resolvedPricing()[model]?.description ?? '';
  }
  /** Which prices a spend limit would use for this model, and whether the experimenter provided them. */
  protected spendSourceText(model: string): string {
    const plan = this.store.startCheck().pricing.models[model];
    if (!plan) {
      return '';
    }
    return plan.spendSource === 'applicable-preset'
      ? `The spend limit for ${model} uses the official schedule "${plan.spend?.label}", whatever the estimate uses.`
      : plan.spendSource === 'manual'
        ? `The spend limit for ${model} uses the prices you entered (user-provided).`
        : `The spend limit cannot be enforced for ${model}: no complete prices.`;
  }
  protected readonly describeRange = describeRange;

  /** Explains a price schedule that is not the one that applies today. */
  protected pricingNote(model: string): string | null {
    const chosen = this.store.pricingOf(model);
    const applicable = this.store.applicableFor(model);
    if (chosen?.presetId) {
      const preset = presetById(chosen.presetId);
      if (preset && preset.model !== model) {
        return `These prices belong to ${preset.model}. They are not used for ${model}.`;
      }
      if (preset && applicable && preset.presetId !== applicable.presetId) {
        return `Estimates will use the schedule ${describeRange(preset)}, which is not the schedule that applies today (${describeRange(applicable)}). They are labelled in the results. A spend limit uses the applicable schedule.`;
      }
    }
    return null;
  }

  protected readonly hybrids = HYBRID_OPTIONS;

  /** Models that can be added with one click: the suggestions that are not in the comparison yet. */
  protected readonly addableModels = computed(() =>
    // Gemini 3.8 Flash first: it is the usual comparison partner of the default model.
    [...MODEL_SUGGESTIONS]
      .sort((a, b) => Number(b === 'gemini-3.8-flash') - Number(a === 'gemini-3.8-flash'))
      .filter((m) => !this.store.activeModels().includes(m)),
  );

  protected readonly modelProblems = computed(() => modelProblems(this.store.effective()));

  protected addCustom(input: HTMLInputElement): void {
    if (this.store.addComparisonModel(input.value) === null) {
      input.value = '';
    }
  }
}
