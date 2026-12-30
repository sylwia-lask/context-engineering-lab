import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import {
  ACCOUNTING_NOTE,
  RESOURCE_SCOPES,
  SCOPE_LABELS,
  type ResourceScope,
} from '../benchmark/accounting';
import { splitReference, type StrategySummary } from '../benchmark/aggregate';
import { constraintRows, MEMORY_GROUPS } from '../benchmark/decision-quality';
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
import { cellStyle } from './meta';

const ratio = (a: number, b: number) => `${a}/${b} (${formatPercent(b === 0 ? null : a / b, 1)})`;

const MEMORY_LABELS: Record<string, string> = {
  all: 'All evaluated decisions',
  strong: 'Strongly memory dependent',
  weak: 'Weakly memory dependent',
  independent: 'Memory independent',
  unclassified: 'Not classified (no memory metadata)',
};

const MEASURES = [
  { key: 'inputTokens', label: 'Input tokens' },
  { key: 'cachedTokens', label: 'Reported cached input tokens' },
  { key: 'outputTokens', label: 'Output tokens' },
  { key: 'thinkingTokens', label: 'Thinking tokens' },
  { key: 'totalTokens', label: 'Total tokens' },
  { key: 'requests', label: 'Model requests' },
  { key: 'toolCalls', label: 'Tool calls' },
  { key: 'searchFlightsCalls', label: 'searchFlights calls' },
  { key: 'cumulativeLatencyMs', label: 'Cumulative model latency' },
] as const;

@Component({
  selector: 'app-results-table',
  imports: [NgTemplateOutlet],
  template: `
    @if (groups(); as g) {
      <section class="bm-card" aria-label="Results by strategy">
        <h2>Results by strategy</h2>
        @if (store.result(); as executed) {
          <p class="hint mono" aria-label="Executed models">
            {{ executed.modelComparison.enabled ? 'Models compared' : 'Model' }}:
            {{ executed.modelComparison.activeModels.join(', ') }}
          </p>
        }
        @if (g.strategies.length === 0 && g.reference.length === 0) {
          <p class="hint">No results yet. Configure a benchmark and press Start.</p>
        } @else {
          <p class="hint">
            Only <strong>complete runs</strong> (finished, every planned decision judged) are ranked
            below. Incomplete runs are never dropped: see "Reliability" further down, where every
            run counts. The unit of replication is a run. The decisions of one conversation are not
            independent samples. Open a row for the resource breakdown, constraint diagnostics and
            the accuracy by memory dependence.
          </p>
          <fieldset class="bm-scope">
            <legend>Resource accounting shown in the table</legend>
            @for (sc of scopes; track sc) {
              <label>
                <input
                  type="radio"
                  name="resource-scope"
                  [value]="sc"
                  [checked]="scope() === sc"
                  (change)="scope.set(sc)"
                />
                {{ scopeLabels[sc] }}
              </label>
            }
          </fieldset>
          <p class="hint">
            Showing: <strong>{{ scopeLabels[scope()] }}</strong>.
            @if (g.reference.length > 0) {
              Control conditions execute only the scored turns, so the full-conversation totals of
              strategies and controls do not cover the same work.
            }
            {{ accountingNote }}
          </p>
          <div class="table-wrap">
            <table class="bm-table mono">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th title="Complete runs / all runs">Runs</th>
                  <th
                    title="Optimal decisions: the selection is eligible AND optimal. Correct decisions / judged decisions, per run. Mean over complete runs, with the standard deviation when there are at least two."
                  >
                    Decision accuracy (optimal)
                  </th>
                  <th
                    title="The final selection satisfies every mandatory constraint, optimal or not. Evaluated decisions of complete runs, pooled."
                  >
                    Hard constraints satisfied
                  </th>
                  <th>Total tokens</th>
                  <th
                    title="Cached tokens the API reported / all input tokens. Not an exact cache hit ratio: requests that omit the field count as not reported. Hover a value for the metadata coverage."
                  >
                    Reported cached input %
                  </th>
                  <th>Model requests</th>
                  <th>Latency</th>
                  <th>Est. cost</th>
                </tr>
              </thead>
              <tbody>
                @for (s of g.strategies; track s.cellId) {
                  <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ s }" />
                }
                @if (g.reference.length > 0) {
                  <tr class="bm-sep">
                    <th colspan="9" scope="colgroup">
                      Control conditions. Not context strategies, not ranked. The informed reference
                      is given a correct restatement of the requirements. The current-message-only
                      baseline sees nothing but the current message. Controls execute fewer turns:
                      they skip the unscored turns on purpose.
                    </th>
                  </tr>
                  @for (s of g.reference; track s.cellId) {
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
            the runs. Totals include strategy overhead requests and failed attempts, attributed to
            the turn that triggered them.
          </p>
          <p class="hint">{{ orderNote() }}</p>
          @for (note of pricingNotes(); track note) {
            <p class="bm-warn" role="note">{{ note }}</p>
          }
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
                  <th title="Selections that satisfy every mandatory constraint / judged decisions">
                    Hard constraints satisfied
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
                @for (s of g.strategies.concat(g.reference); track s.cellId) {
                  <tr>
                    <th scope="row">
                      <i class="swatch" [style.background]="color(s)"></i>{{ s.strategyName }}
                    </th>
                    <td>{{ runStates(s) }}</td>
                    <td>
                      {{ ratio(s.reliability.correctDecisions, s.reliability.evaluatedDecisions) }}
                    </td>
                    <td>
                      {{
                        ratio(
                          s.hardConstraintsAllRuns.satisfied,
                          s.hardConstraintsAllRuns.evaluatedDecisions
                        )
                      }}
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
        <section class="bm-card" aria-label="Accuracy by memory dependence">
          <h2>Optimal decisions by counterfactual memory dependence (complete runs)</h2>
          <div class="table-wrap">
            <table class="bm-table mono">
              <thead>
                <tr>
                  <th>Condition</th>
                  <th>All evaluated</th>
                  <th
                    title="Removing a remembered requirement gives an optimal set disjoint from the real one"
                  >
                    Strong
                  </th>
                  <th
                    title="Removing a remembered requirement changes the optimal set, but the sets overlap"
                  >
                    Weak
                  </th>
                  <th title="Removing the remembered information leaves the optimal set unchanged">
                    Memory independent
                  </th>
                  <th title="Turns of scenarios without memory metadata">Not classified</th>
                </tr>
              </thead>
              <tbody>
                @for (s of g.strategies.concat(g.reference); track s.cellId) {
                  <tr>
                    <th scope="row">
                      <i class="swatch" [style.background]="color(s)"></i>{{ s.strategyName }}
                    </th>
                    @for (k of memoryColumns; track k) {
                      <td>
                        {{ ratio(s.memoryBreakdown[k].correct, s.memoryBreakdown[k].evaluated) }}
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <p class="hint">
            Raw counts (optimal / evaluated) next to percentages. Classes come from counterfactual
            tests against the flight data, never from the model. Strong dependence means that no
            flight is optimal both with and without the remembered requirement. It does not prove
            that a correct answer retrieved the memory: a model can still guess or use another cue.
            A weakly dependent decision can be answered correctly without remembering.
          </p>
        </section>
      }
    }
    <ng-template #row let-s="s">
      <tr [class.open]="isOpen(s.cellId)">
        <th scope="row">
          <button
            type="button"
            class="bm-link"
            [attr.aria-expanded]="isOpen(s.cellId)"
            (click)="toggle(s.cellId)"
          >
            <span aria-hidden="true">{{ isOpen(s.cellId) ? '▾' : '▸' }}</span>
            <i class="swatch" [style.background]="color(s)"></i>{{ s.strategyName }}
          </button>
          @if (executionNote(s); as note) {
            <span class="bm-tag" [title]="note.title">{{ note.text }}</span>
          }
          @if (s.architecture !== 'llm-tool-agent') {
            <span
              class="bm-tag"
              title="A hybrid architecture: the model interprets requirements and TypeScript selects the flight. Not a context strategy."
              >hybrid</span
            >
          }
          @if (s.modelVersionDiffers) {
            <span
              class="bm-tag warn"
              [title]="
                'Requested ' + s.model + ', the provider reported ' + s.modelVersions.join(', ')
              "
              >version differs</span
            >
          }
          @if (s.incompleteRuns > 0) {
            <span class="bm-tag warn">{{ s.incompleteRuns }} incomplete</span>
          }
          @if (s.usageIncomplete) {
            <span class="bm-tag warn">usage incomplete</span>
          }
        </th>
        <td>{{ s.completedRuns }}/{{ s.runs.length }}</td>
        <td>{{ accuracy(s) }}</td>
        <td>{{ hardConstraints(s) }}</td>
        <td>{{ scoped(s, 'totalTokens') }}</td>
        <td [title]="cacheTitle(scopeTotals(s))">{{ cached(scopeTotals(s)) }}</td>
        <td>{{ scoped(s, 'requests') }}</td>
        <td>{{ scopedLatency(s) }}</td>
        <td [title]="costNote(scopeTotals(s))">{{ scopedCost(s) }}</td>
      </tr>
      @if (isOpen(s.cellId)) {
        <tr class="bm-detail">
          <td colspan="9">
            <div class="bm-panel" role="group" [attr.aria-label]="'Details of ' + s.strategyName">
              <h3 class="label">Resource breakdown (complete runs, summed)</h3>
              <table class="bm-table mono inner">
                <thead>
                  <tr>
                    <th>Measure</th>
                    @for (sc of scopes; track sc) {
                      <th>{{ scopeLabels[sc] }}</th>
                    }
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Turns executed (of planned)</th>
                    <td>{{ s.accounting.turns.executed }} of {{ s.accounting.turns.planned }}</td>
                    <td>
                      {{ s.accounting.turns.executedScored }} of
                      {{ s.accounting.turns.plannedScored }}
                    </td>
                    <td>
                      {{ s.accounting.turns.executedUnscored }} of
                      {{ s.accounting.turns.plannedUnscored }}
                    </td>
                  </tr>
                  @for (m of measures; track m.key) {
                    <tr>
                      <th scope="row">{{ m.label }}</th>
                      @for (sc of scopes; track sc) {
                        <td>{{ measure(s, sc, m.key) }}</td>
                      }
                    </tr>
                  }
                  <tr>
                    <th scope="row">Estimated cost</th>
                    @for (sc of scopes; track sc) {
                      <td [title]="costNote(s.accounting[sc])">{{ cost(s.accounting[sc]) }}</td>
                    }
                  </tr>
                </tbody>
              </table>
              <p class="hint">
                Skipped turns: {{ s.accounting.turns.skipped }} ({{
                  s.accounting.turns.skippedByDesign
                }}
                skipped on purpose by a control, {{ s.accounting.turns.notReached }} not reached). A
                skipped turn is not an executed turn with zero cost. A dash means no executed turn
                or no reported value, never zero.
              </p>
              <h3 class="label">Efficiency (complete runs, pooled)</h3>
              <table class="bm-table mono inner">
                <tbody>
                  <tr>
                    <th scope="row">Total conversation tokens per correct decision</th>
                    <td>{{ perCorrect(s.efficiency.totalTokensPerCorrectDecision) }}</td>
                  </tr>
                  <tr>
                    <th scope="row">Scored-turn tokens per correct decision</th>
                    <td>{{ perCorrect(s.efficiency.scoredTokensPerCorrectDecision) }}</td>
                  </tr>
                  <tr>
                    <th scope="row">Total conversation cost per correct decision</th>
                    <td>{{ usd(s.efficiency.totalCostPerCorrectDecisionUsd) }}</td>
                  </tr>
                  <tr>
                    <th scope="row">Scored-turn cost per correct decision</th>
                    <td>{{ usd(s.efficiency.scoredCostPerCorrectDecisionUsd) }}</td>
                  </tr>
                </tbody>
              </table>
              <p class="hint">
                Scored-turn figures do not isolate the cost of decision making: unscored turns still
                shape the context that later scored requests carry.
              </p>

              <h3 class="label">Optimal decisions and hard constraints</h3>
              @let h = s.hardConstraints;
              <dl class="bm-facts mono">
                <dt>Optimal decisions</dt>
                <dd>{{ ratio(h.optimal, h.evaluatedDecisions) }}</dd>
                <dt>Hard constraints satisfied</dt>
                <dd>{{ ratio(h.satisfied, h.evaluatedDecisions) }}</dd>
                <dt>Valid but suboptimal</dt>
                <dd>{{ h.validButSuboptimal }}</dd>
                <dt>Constraint violations</dt>
                <dd>{{ h.constraintViolations }}</dd>
                <dt>Missing selections</dt>
                <dd>{{ h.missingSelections }}</dd>
                <dt>Invalid selections</dt>
                <dd>{{ h.invalidSelections }}</dd>
                <dt>Model failures (judged, failed)</dt>
                <dd>{{ h.modelFailures }}</dd>
                <dt>Unavailable (not judged)</dt>
                <dd>
                  {{ h.unavailable }}
                  <small
                    >of which infrastructure, cancellation or budget:
                    {{ h.infrastructureUnavailable }}</small
                  >
                </dd>
                <dt>Conditional optimality</dt>
                <dd>
                  {{ ratio(h.optimal, h.satisfied) }}
                  <small>optimal among decisions that satisfy every constraint</small>
                </dd>
              </dl>
              <h3 class="label">Violations by constraint</h3>
              @if (constraintList(s).length === 0) {
                <p class="hint">No evaluated decision yet.</p>
              } @else {
                <table class="bm-table mono inner">
                  <thead>
                    <tr>
                      <th>Constraint</th>
                      <th title="Evaluated decisions in which the constraint applied">Active</th>
                      <th title="Of those, decisions with a valid selection to check">
                        Selections
                      </th>
                      <th>Violations</th>
                      <th>Violation rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (c of constraintList(s); track c.constraint) {
                      <tr [class.bad]="c.violations > 0">
                        <th scope="row">{{ c.constraint }}</th>
                        <td>{{ c.activeDecisions }}</td>
                        <td>{{ c.selections }}</td>
                        <td>{{ c.violations }}</td>
                        <td>{{ ratio(c.violations, c.selections) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
                <p class="hint">
                  A decision can violate several constraints, so violations do not add up to the
                  number of failed decisions. Missing and invalid selections are counted above and
                  never as a violation of a specific constraint. A constraint that was never active
                  is not listed.
                </p>
              }
              <h3 class="label">Accuracy by counterfactual memory dependence</h3>
              <table class="bm-table mono inner">
                <thead>
                  <tr>
                    <th>Decisions</th>
                    <th>Evaluated</th>
                    <th>Optimal</th>
                    <th>Hard constraints satisfied</th>
                  </tr>
                </thead>
                <tbody>
                  @for (k of memoryGroups; track k) {
                    <tr>
                      <th scope="row">{{ memoryLabels[k] }}</th>
                      <td>{{ s.memoryBreakdown[k].evaluated }}</td>
                      <td>
                        {{ ratio(s.memoryBreakdown[k].correct, s.memoryBreakdown[k].evaluated) }}
                      </td>
                      <td>
                        {{
                          ratio(
                            s.memoryBreakdown[k].hardConstraintsSatisfied,
                            s.memoryBreakdown[k].evaluated
                          )
                        }}
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
              <p class="hint">
                Strong: removing a remembered requirement gives an optimal set that does not overlap
                the real one. Weak: the sets overlap, so the same flight can be right either way.
                Independent: nothing changes. Even strong dependence does not prove that a correct
                answer retrieved the memory: a model can guess or use another cue.
              </p>

              <h3 class="label">Runs</h3>
              <table class="bm-table mono inner">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Rep / position</th>
                    <th>Status</th>
                    <th>Decision accuracy</th>
                    <th>Completion</th>
                    <th>End-to-end</th>
                    <th>Input ({{ scopeLabels[scope()] }})</th>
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
                      <td>{{ count(r.metrics.accounting[scope()].inputTokens) }}</td>
                      <td [title]="cacheTitle(r.metrics.accounting[scope()])">
                        {{ cached(r.metrics.accounting[scope()]) }}
                      </td>
                      <td>{{ r.metrics.accounting[scope()].requests }}</td>
                      <td>{{ overhead(r) }}</td>
                      <td>{{ latency(r.metrics.accounting[scope()].cumulativeLatencyMs) }}</td>
                      <td>{{ r.retries.length }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          </td>
        </tr>
      }
    </ng-template>
  `,
})
export class ResultsTable {
  protected readonly store = inject(BenchmarkStore);
  private readonly open = signal<ReadonlySet<string>>(new Set());
  protected readonly scope = signal<ResourceScope>('all');
  protected readonly scopes = RESOURCE_SCOPES;
  protected readonly scopeLabels = SCOPE_LABELS;
  protected readonly accountingNote = ACCOUNTING_NOTE;
  protected readonly memoryGroups = MEMORY_GROUPS;
  protected readonly memoryColumns = MEMORY_GROUPS;
  protected readonly memoryLabels = MEMORY_LABELS;
  protected readonly measures = MEASURES;
  protected readonly groups = computed(() => {
    const result = this.store.result();
    return result ? splitReference(this.store.visibleSummaries()) : null;
  });
  /** Notes about frozen prices that are not the schedule applying on the start date. */
  protected readonly pricingNotes = computed(() =>
    Object.values(this.store.result()?.pricingPlan.models ?? {}).flatMap((m) =>
      m.differsFromApplicable ? m.notes.filter((n) => n.startsWith('Estimates use')) : [],
    ),
  );
  protected readonly orderNote = computed(() => this.store.result()?.orderBalance.note ?? '');
  protected readonly count = formatCount;
  protected readonly latency = formatLatency;
  protected readonly ratio = ratio;
  protected readonly usd = (v: number | null) => (v === null ? '—' : formatUsd(v));
  protected readonly perCorrect = (v: number | null) => (v === null ? '—' : formatCount(v));
  protected readonly color = (s: StrategySummary) =>
    cellStyle(s.configId, this.store.modelIndex(s.model)).color;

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

  /** Totals of the selected scope, pooled over the complete runs of a condition. */
  protected scopeTotals(s: StrategySummary): UsageTotals {
    return s.accounting[this.scope()];
  }

  /** Mean and spread over complete runs of one per-run figure in the selected scope. */
  private scopeSpread(
    s: StrategySummary,
    pick: (t: UsageTotals) => number | null,
  ): { mean: number | null; sd: number | null } {
    const values = s.completeRuns.map((r) => pick(r.metrics.accounting[this.scope()]));
    const known = values.filter((v): v is number => v !== null);
    if (known.length === 0) {
      return { mean: null, sd: null };
    }
    const mean = known.reduce((a, b) => a + b, 0) / known.length;
    const sd =
      known.length < 2
        ? null
        : Math.sqrt(known.reduce((a, b) => a + (b - mean) ** 2, 0) / (known.length - 1));
    return { mean, sd };
  }

  protected scoped(s: StrategySummary, key: 'totalTokens' | 'requests'): string {
    const v = this.scopeSpread(s, (t) => t[key]);
    // A scope in which nothing was executed has no tokens: say so instead of showing a number.
    return v.mean === null || this.scopeEmpty(s) ? this.dash : formatSpread(v, formatCount);
  }

  protected scopedLatency(s: StrategySummary): string {
    const v = this.scopeSpread(s, (t) => t.cumulativeLatencyMs);
    return v.mean === null || this.scopeEmpty(s) ? this.dash : formatSpread(v, formatLatency);
  }

  protected scopedCost(s: StrategySummary): string {
    const v = this.scopeSpread(s, (t) => t.cost.usd);
    return v.mean === null || this.scopeEmpty(s) ? this.dash : formatSpread(v, formatUsd);
  }

  /** True when no turn of the selected scope was executed (a control and "unscored turns"). */
  private scopeEmpty(s: StrategySummary): boolean {
    const turns = s.accounting.turns;
    const scope = this.scope();
    return (
      (scope === 'all'
        ? turns.executed
        : scope === 'scored'
          ? turns.executedScored
          : turns.executedUnscored) === 0
    );
  }

  protected measure(
    s: StrategySummary,
    scope: ResourceScope,
    key: (typeof MEASURES)[number]['key'],
  ): string {
    const turns = s.accounting.turns;
    const executed =
      scope === 'all'
        ? turns.executed
        : scope === 'scored'
          ? turns.executedScored
          : turns.executedUnscored;
    if (executed === 0) {
      return this.dash;
    }
    const value = s.accounting[scope][key];
    return key === 'cumulativeLatencyMs' ? formatLatency(value) : formatCount(value);
  }

  protected executionNote(s: StrategySummary): { text: string; title: string } | null {
    const first = s.runs[0]?.metrics.accounting.turns;
    if (!first || first.skippedByDesign === 0) {
      return null;
    }
    return {
      text: `executes ${first.executed}/${first.planned} turns`,
      title:
        'This control skips the unscored turns on purpose: it starts every scored turn in a fresh session. Its full-conversation totals cover fewer turns than a strategy that processes the whole conversation.',
    };
  }

  protected constraintList(s: StrategySummary) {
    return constraintRows(s.hardConstraints);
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

  /** Pooled hard constraint satisfaction of complete runs, as raw counts and a percentage. */
  protected hardConstraints(s: StrategySummary): string {
    const h = s.hardConstraints;
    return s.completedRuns === 0 || h.evaluatedDecisions === 0
      ? this.dash
      : ratio(h.satisfied, h.evaluatedDecisions);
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
    // A hybrid architecture has no strategy overhead: its one extraction request per turn is the request.
    if (r.architecture !== 'llm-tool-agent') {
      return 0;
    }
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
