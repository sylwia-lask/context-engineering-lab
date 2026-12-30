import { Component, computed, inject, signal } from '@angular/core';
import { REFERENCE_ID } from '../benchmark/types';
import { BenchmarkStore } from '../state/benchmark.store';
import { SessionStore } from '../state/session.store';
import { formatCount } from '../shared/format';

@Component({
  selector: 'app-benchmark-run',
  template: `
    <section class="bm-card" aria-label="Run benchmark">
      <h2>Run</h2>
      @let e = store.estimate();
      <dl class="bm-facts mono">
        <dt>Runs</dt>
        <dd>{{ e.runs }}</dd>
        <dt>Conversation turns</dt>
        <dd>{{ e.conversationTurns }} ({{ e.scoredTurns }} scored per conversation)</dd>
        <dt>Model requests</dt>
        <dd>
          {{ fmt(e.minRequests) }} to {{ fmt(e.maxRequests) }} (up to
          {{ fmt(e.maxRequestsWithRetries) }} with retries)
        </dd>
        @if (store.draft().compareModels) {
          <dt>Active models</dt>
          <dd>{{ e.activeModels }}: {{ store.activeModels().join(', ') }}</dd>
          <dt>Conditions per model</dt>
          <dd>{{ e.conditionsPerModel }}</dd>
          <dt>Experimental cells</dt>
          <dd>
            {{ e.cells }} ({{ e.activeModels }} models x {{ e.conditionsPerModel }} conditions)
          </dd>
          <dt>Repetitions</dt>
          <dd>
            {{ e.repetitions }}
            @if (e.repetitionsForBalancedBlock > 1) {
              (a balanced block needs {{ e.repetitionsForBalancedBlock }})
            }
          </dd>
          <dt>Planned runs</dt>
          <dd>{{ e.runs }}</dd>
          <dt>Applicable prices</dt>
          <dd>
            @for (m of store.activeModels(); track m) {
              <div>{{ priceText(m) }}</div>
            }
          </dd>
        }
        <dt>Limits</dt>
        <dd>
          {{ fmt(store.draft().maxTotalRequests) }} requests
          @if (store.draft().maxTotalTokens !== null) {
            , {{ fmt(store.draft().maxTotalTokens) }} reported tokens
          }
          @if (store.draft().maxEstimatedUsd !== null) {
            , {{ store.draft().maxEstimatedUsd }} USD estimated
          }
        </dd>
      </dl>
      @if (store.draft().compareModels) {
        <p class="bm-warn" role="note">
          Model comparison is enabled. It runs every condition with every active model, so it
          increases the number of requests and the potential cost: {{ e.cells }} cells instead of
          {{ e.conditionsPerModel }}. Limits apply to the whole benchmark.
        </p>
      }
      @for (problem of store.startCheck().errors; track problem) {
        <p class="bm-warn" role="alert">{{ problem }}</p>
      }
      @for (warning of store.startCheck().warnings; track warning) {
        <p class="hint" role="note">{{ warning }}</p>
      }
      <p class="hint">
        Limits are checked before each request is sent. A request that is already in flight can
        still take the total past a token or spend limit. The spend limit needs prices, and it stops
        the benchmark when the spend can no longer be estimated (a response without usage, or a
        request that timed out), because it would otherwise continue blindly.
      </p>
      @if (store.draft().maxEstimatedUsd !== null && !store.draft().pricing) {
        <p class="bm-warn" role="alert">
          An estimated spend limit needs prices. Choose a price preset or enter prices, or clear the
          limit. Without prices the benchmark will not send a request.
        </p>
      }
      <p class="bm-warn" role="note">
        A benchmark sends real requests with your API key. It consumes API quota and may incur
        charges. Nothing starts until you press Start. The maximum counts include strategy overhead:
        every summary and every state extraction is one more request.
      </p>
      @if (e.maxRequests > store.draft().maxTotalRequests) {
        <p class="bm-warn" role="alert">
          The hard request cap is below the possible maximum. The benchmark stops when it is reached
          and its last run is marked incomplete.
        </p>
      }
      @if (!session.hasApiKey()) {
        <p class="bm-warn" role="alert">Add your Gemini API key first.</p>
      }
      @if (hasReference()) {
        <p class="hint">The fresh-context reference uses one new session per scored turn.</p>
      }
      <p class="hint">
        Every run starts with a fresh agent and empty strategy state. That does not make the
        provider's cache cold. Implicit caching is project wide and best effort: runs, repetitions
        and strategies can share cache entries, and the app does not try to prevent it. Cached
        tokens are recorded as the API reports them, together with the execution order and
        timestamps.
      </p>
      <label class="bm-ack">
        <input
          type="checkbox"
          [checked]="store.acknowledged()"
          [disabled]="store.running()"
          (change)="store.acknowledged.set($any($event.target).checked)"
        />
        I understand this uses real API quota and may cost money.
      </label>
      <div class="bm-actions">
        @if (store.running()) {
          <button type="button" class="btn danger" (click)="store.cancel()">
            Cancel benchmark
          </button>
        } @else {
          <button
            type="button"
            class="btn primary"
            [disabled]="!store.canStart()"
            (click)="store.start()"
          >
            Start benchmark
          </button>
        }
      </div>
      @if (store.progress(); as p) {
        @if (store.running()) {
          <div class="bm-progress" aria-live="polite">
            <progress
              [max]="p.totalRuns * p.totalTurns"
              [value]="p.completedRuns * p.totalTurns + p.turnIndex"
            ></progress>
            <span class="mono">
              Run {{ p.runIndex }} / {{ p.totalRuns }} · {{ p.strategyName || p.strategyId }} ·
              {{ store.isMultiModel() && p.model ? p.model + ' ·' : '' }}
              repetition {{ p.repetition }} · turn {{ p.turnIndex }} / {{ p.totalTurns }} ·
              {{ p.completedRuns }} run(s) done · {{ p.requestsMade }} requests sent
            </span>
          </div>
        }
      }
      @if (store.error(); as error) {
        <p class="bm-warn" role="alert">{{ error }}</p>
      }
      @if (store.result(); as r) {
        <p class="hint">
          Status: <strong>{{ r.status }}</strong>. {{ r.totalRequestsMade }} requests sent. Partial
          results are shown while the benchmark runs.
          @if (r.spend.budgetReason) {
            <br /><strong>Stopped by limit: {{ r.spend.budgetReason }}.</strong>
          }
          <br />Reported tokens so far: {{ fmt(r.spend.reportedTokens) }}.
          @for (n of r.notes; track n) {
            <br />{{ n }}
          }
        </p>
      }
    </section>
  `,
})
export class BenchmarkRun {
  protected readonly store = inject(BenchmarkStore);
  protected readonly session = inject(SessionStore);
  protected readonly fmt = formatCount;
  protected readonly hasReference = computed(() => this.store.isSelected(REFERENCE_ID));
  protected readonly expanded = signal(false);

  /** The price schedule that is applicable to a model today, or the chosen manual prices. */
  protected priceText(model: string): string {
    const plan = this.store.startCheck().pricing.models[model];
    if (!plan) {
      return `${model}: unknown`;
    }
    if (plan.estimateSource === 'none') {
      return `${model}: no prices chosen (costs unknown)${plan.applicablePresetId ? `. Applicable schedule: ${plan.applicablePresetId}` : ''}`;
    }
    const label = plan.estimate?.label ?? '';
    return `${model}: ${label}${plan.differsFromApplicable ? ' (differs from the schedule that applies today)' : ''}`;
  }
}
