import { Component, computed, inject, signal } from '@angular/core';
import { toContextEntries } from '../agent/context-entries';
import { describeFlight } from '../agent/flights/flight-tools';
import { describeOutcomeDetail } from '../agent/hybrid/types';
import type { RequestRecord } from '../agent/types';
import type { RunRecord, TurnResult } from '../benchmark/types';
import { formatCount, formatLatency } from '../shared/format';
import { JsonBlock } from '../shared/json-block';
import { BenchmarkStore } from '../state/benchmark.store';
import { describeConstraints } from './describe';
import { VERDICTS, cellStyle } from './meta';

interface Column {
  readonly id: string;
  readonly name: string;
  readonly runs: readonly RunRecord[];
}

type VerdictKey = keyof typeof VERDICTS;

@Component({
  selector: 'app-turn-matrix',
  imports: [JsonBlock],
  template: `
    @if (columns().length > 0) {
      <section class="bm-card" aria-label="Per-turn evaluation">
        <h2>Per-turn evaluation</h2>
        <p class="hint">
          Select a cell to see the prompt, the expected answer, what Steve selected, the tokens used
          and the exact context he saw.
        </p>
        <div class="table-wrap">
          <table class="bm-matrix">
            <thead>
              <tr>
                <th scope="col">Turn</th>
                @for (c of columns(); track c.id) {
                  <th scope="col">
                    <i class="swatch" [style.background]="color(c)"></i>{{ c.name }}
                  </th>
                }
              </tr>
            </thead>
            <tbody>
              @for (row of rows(); track row.index) {
                <tr>
                  <th scope="row" [title]="row.label">{{ row.index + 1 }}. {{ row.label }}</th>
                  @for (c of columns(); track c.id) {
                    @let cell = cellFor(c, row.index);
                    <td>
                      <button
                        type="button"
                        class="bm-cell"
                        [class]="cell.css"
                        [class.active]="isSelected(row.index, c.id)"
                        [attr.aria-pressed]="isSelected(row.index, c.id)"
                        (click)="select(row.index, c.id)"
                      >
                        <span aria-hidden="true">{{ cell.symbol }}</span> {{ cell.label }}
                        @if (cell.reps > 1) {
                          <small>{{ cell.correct }}/{{ cell.reps }}</small>
                        }
                      </button>
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
      @if (detail(); as d) {
        <section class="bm-card" aria-label="Turn detail">
          <h2>
            {{ d.turn.label }} <small class="mono">{{ d.column.name }}</small>
          </h2>
          <h3 class="label">User prompt</h3>
          <p class="bm-quote">{{ d.turn.prompt }}</p>
          <div class="bm-two">
            <div>
              <h3 class="label">Expected requirements</h3>
              <ul>
                @for (line of d.requirements; track line) {
                  <li>{{ line }}</li>
                }
              </ul>
            </div>
            <div>
              <h3 class="label">Expected optimal flight(s)</h3>
              @if (d.expected.length === 0) {
                <p class="hint">Not scored.</p>
              }
              @for (f of d.expected; track f.id) {
                <p class="mono">
                  {{ f.id }}<br /><small>{{ f.text }}</small>
                </p>
              }
            </div>
          </div>
          @if (d.column.runs.length > 1) {
            <div class="bm-reps" role="tablist" aria-label="Repetition">
              @for (r of d.column.runs; track r.runId; let i = $index) {
                <button
                  type="button"
                  class="btn"
                  [class.primary]="i === d.repIndex"
                  (click)="rep.set(i)"
                >
                  Rep {{ r.repetition }}
                </button>
              }
            </div>
          }
          @let t = d.result;
          <dl class="bm-facts mono">
            <dt>Outcome</dt>
            <dd>
              <span class="bm-verdict" [class]="d.cell.css"
                >{{ d.cell.symbol }} {{ d.cell.label }}</span
              >
            </dd>
            @if (t.evaluation; as ev) {
              @if (ev.hardConstraintsSatisfied !== null) {
                <dt>Hard constraints</dt>
                <dd>
                  {{ ev.hardConstraintsSatisfied ? 'satisfied' : 'not satisfied' }}
                  <small>(a valid but suboptimal flight satisfies them)</small>
                </dd>
              }
            }
            <dt>Selected flight</dt>
            <dd>
              {{ t.evaluation?.selectedFlightId ?? 'none selected this turn' }}
              @if (d.selectedText) {
                <br /><small>{{ d.selectedText }}</small>
              }
            </dd>
            @if (t.evaluation?.violatedConstraints?.length) {
              <dt>Violated constraints</dt>
              <dd class="bm-bad">{{ t.evaluation!.violatedConstraints.join(', ') }}</dd>
            }
            @if (t.stateMismatches) {
              <dt>Extracted state vs expected</dt>
              <dd>{{ t.stateMismatches.length === 0 ? 'matches' : mismatchText(t) }}</dd>
            }
            @if (t.extractionDiagnostics; as x) {
              <dt>Extraction diagnostics</dt>
              <dd>
                {{ x.exact ? 'every requirement and the objective match' : extractionText(x) }}
                <br /><small
                  >Evaluator side, never fed back to the model or the solver. A correct selection
                  does not prove a correct extraction, and an incorrect selection is not always an
                  extraction error.</small
                >
              </dd>
              <dt>Selection intent</dt>
              <dd>
                the scenario {{ x.selectionIntent.expected ? 'asks' : 'does not ask' }} for a
                selection; the model extracted
                {{ x.selectionIntent.actual === null ? 'nothing' : x.selectionIntent.actual }}
              </dd>
            }
            @if (t.error) {
              <dt>Error</dt>
              <dd class="bm-bad">{{ t.error }} ({{ t.failureKind ?? t.failure }})</dd>
            }
            @if (t.memoryDependent !== null) {
              <dt>Needs earlier turns</dt>
              <dd>
                {{ t.memoryDependent ? 'yes' : 'no' }}
                <small>(scenario metadata: never sent to the model)</small>
              </dd>
            }
            @if (t.memoryAnalysis; as m) {
              <dt>Memory dependence</dt>
              <dd>
                <span class="bm-class">{{ classLabel(m.classification) }}</span>
                @if (m.decidedBy) {
                  <small>decided by: {{ m.decidedBy }}</small>
                }
                @if (m.overstated) {
                  <br /><small class="bm-bad"
                    >The scenario flags this turn as memory dependent, but no counterfactual test is
                    strong: the flag overstates the need for memory.</small
                  >
                }
                <br /><small
                  >Evaluator metadata, never sent to the agent. Even strong dependence does not
                  prove that a correct answer retrieved the memory: a model can guess or use another
                  cue. Policy: {{ m.policy }}</small
                >
              </dd>
              <dt>Expected optimal flights</dt>
              <dd>{{ m.expectedFlightIds.join(', ') || 'none' }}</dd>
              <dt>Remembered requirements</dt>
              <dd>
                @if (m.retained.length === 0) {
                  nothing to remember
                } @else {
                  <ul>
                    @for (r of m.retained; track r.constraint) {
                      <li>
                        <strong>{{ r.constraint }}</strong>: introduced in turn
                        {{ r.introducedTurn }} ({{ r.introducedIn }})
                        @if (r.reinforcedIn.length > 0) {
                          , repeated in {{ r.reinforcedIn.join(', ') }}
                        }
                        ; last stated in turn {{ r.lastStatedTurn }}. Distance:
                        {{ r.distanceFromIntroduction }} turn(s) from the introduction,
                        {{ r.distanceFromLastStatement }} from the last statement. Forgetting it
                        alone:
                        {{ outcomeLabel(r.singleRemovalOutcome) }}
                      </li>
                    }
                  </ul>
                }
              </dd>
              <dt>Counterfactual tests</dt>
              <dd>
                @if (m.tests.length === 0) {
                  none
                } @else {
                  <ul>
                    @for (c of m.tests; track c.id) {
                      <li>
                        forget <strong>{{ c.id }}</strong> (from
                        {{ c.sourceTurns.join(', ') || '—' }}): optimal [{{
                          c.counterfactualFlightIds.join(', ')
                        }}], {{ outcomeLabel(c.outcome) }}
                      </li>
                    }
                  </ul>
                }
              </dd>
            }
            @if (t.contextTokensAtStart !== null) {
              <dt>Context size</dt>
              <dd>
                {{ count(t.contextTokensAtStart) }} prompt tokens at the first request (measured)
              </dd>
            }
            @if (t.selectionDiagnostics; as s) {
              <dt>selectFlight use</dt>
              <dd>
                {{ selectionText(s) }}
                <br /><small
                  >Diagnostics only. The verdict uses the last successful selectFlight call.</small
                >
              </dd>
            }
            @if (t.claim; as c) {
              <dt>Claim in the reply</dt>
              <dd>
                {{ claimLabel(c.classification) }}
                @if (c.claimedFlightIds.length > 0) {
                  <br />claimed: {{ c.claimedFlightIds.join(', ') }}; actual:
                  {{ c.actualFlightId ?? 'none' }}
                }
                @if (c.excerpt) {
                  <br /><small>"{{ c.excerpt }}"</small>
                }
                <br /><small
                  >Heuristic text check, not a metric. A mismatch is not counted as an error.</small
                >
              </dd>
            }
            <dt>Tokens (this turn)</dt>
            <dd>
              input {{ count(t.metrics.inputTokens) }}, output {{ count(t.metrics.outputTokens) }},
              thinking {{ count(t.metrics.thinkingTokens) }}, total
              {{ count(t.metrics.totalTokens) }}
            </dd>
            <dt>Requests</dt>
            <dd>
              {{ t.metrics.requests }} ({{ t.metrics.requestsByPurpose.main }} main,
              {{ t.metrics.requestsByPurpose.summarization }} summary,
              {{ t.metrics.requestsByPurpose['state-extraction'] }} state),
              {{ t.attempts }} attempt(s)
            </dd>
            <dt>Tool calls</dt>
            <dd>{{ t.metrics.toolCalls }} ({{ t.metrics.searchFlightsCalls }} searchFlights)</dd>
            <dt>Time</dt>
            <dd>
              {{ latency(t.durationMs) }} turn, {{ latency(t.metrics.cumulativeLatencyMs) }} in
              model requests
            </dd>
          </dl>
          @if (t.hybrid; as h) {
            <h3 class="label">Hybrid architecture: {{ d.column.name }}</h3>
            <dl class="bm-facts mono">
              <dt>Outcome</dt>
              <dd>{{ h.outcome ?? 'no response' }}</dd>
              @if (h.outcomeDetail; as od) {
                <dt>Outcome detail</dt>
                <dd>{{ describeDetail(od) }}</dd>
              }
              <dt>Selection requested (model)</dt>
              <dd>{{ h.selectionRequested ?? 'unknown' }}</dd>
              <dt>Limited to this search (model)</dt>
              <dd>{{ (h.currentSearchOnly ?? []).join(', ') || 'none' }}</dd>
              @if (h.expiredFields.length > 0) {
                <dt>Ended after this search</dt>
                <dd>{{ h.expiredFields.join(', ') }}</dd>
              }
              <dt>Extracted objective</dt>
              <dd>
                {{ h.objective ?? 'none' }}
                @if (h.objectiveDefaulted) {
                  <small>(none extracted: the solver used its documented default)</small>
                }
              </dd>
              <dt>Candidates retrieved / eligible</dt>
              <dd>{{ h.candidatesRetrieved ?? '-' }} / {{ h.eligibleCandidates ?? '-' }}</dd>
              <dt>Selected flight</dt>
              <dd>{{ h.selectedFlightId ?? 'none' }}</dd>
              <dt>Deterministic explanation</dt>
              <dd>{{ h.explanation ?? '-' }}</dd>
              <dt>Model request latency</dt>
              <dd>{{ h.modelLatencyMs === null ? '-' : latency(h.modelLatencyMs) }}</dd>
              <dt>Local computation</dt>
              <dd>
                {{ latency(h.localComputationMs) }}
                <small>(not counted as model latency)</small>
              </dd>
              <dt>End-to-end turn</dt>
              <dd>{{ latency(t.durationMs) }}</dd>
              <dt>Local operations</dt>
              <dd>
                <ul>
                  @for (o of h.localOperations; track $index) {
                    <li>{{ o.name }}: {{ o.summary }} ({{ latency(o.durationMs) }})</li>
                  }
                </ul>
              </dd>
            </dl>
            @if (h.previousState) {
              <h3 class="label">Previous state given to the model</h3>
              <pre class="bm-pre">{{ json(h.previousState) }}</pre>
            }
            <h3 class="label">Exact extraction input</h3>
            <pre class="bm-pre">{{ h.extractionInput ?? 'not available' }}</pre>
            <h3 class="label">Raw extraction output</h3>
            <pre class="bm-pre">{{ h.rawOutput ?? 'no response' }}</pre>
            @if (h.requirements) {
              <h3 class="label">Validated requirements</h3>
              <pre class="bm-pre">{{ json(h.requirements) }}</pre>
            }
          }
          @if (d.strategyText) {
            <h3 class="label">{{ d.strategyTitle }}</h3>
            <pre class="bm-pre">{{ d.strategyText }}</pre>
          }
          <h3 class="label">Exact effective context sent to the model</h3>
          @if (d.requests.length === 0) {
            <p class="hint">No request was made for this turn.</p>
          } @else if (d.entries.length === 0) {
            <p class="hint">
              Request snapshots were not kept for this benchmark. Turn on "Keep every request in
              memory" in the setup to inspect the context.
            </p>
          } @else {
            <label class="bm-field inline">
              <span class="label">Request</span>
              <select class="field mono" (change)="requestIndex.set(+$any($event.target).value)">
                @for (q of d.requests; track q.requestId; let i = $index) {
                  <option [value]="i" [selected]="i === d.requestPick">
                    {{ q.requestId }} ({{ q.purpose }}, in {{ count(q.usage?.promptTokens) }})
                  </option>
                }
              </select>
            </label>
            <ol class="bm-entries">
              @for (e of d.entries; track $index) {
                <li [attr.data-kind]="e.kind">
                  <span class="tag" [attr.data-kind]="e.kind">{{ e.label }}</span>
                  <span class="mono dim">{{ count(e.text.length) }} chars</span>
                  <div class="preview">
                    {{ e.text.length > 240 ? e.text.slice(0, 240) + '…' : e.text }}
                  </div>
                  <app-json-block label="raw" [value]="e.raw" />
                </li>
              }
            </ol>
          }
        </section>
      }
    }
  `,
})
export class TurnMatrix {
  private readonly store = inject(BenchmarkStore);
  protected readonly rep = signal(0);
  protected readonly requestIndex = signal(0);
  private readonly picked = signal<{ turn: number; column: string } | null>(null);
  protected readonly count = formatCount;
  protected readonly latency = formatLatency;
  protected readonly describeDetail = describeOutcomeDetail;
  protected readonly color = (c: Column) =>
    cellStyle(c.runs[0].configId, this.store.modelIndex(c.runs[0].model)).color;

  /** One column per experimental cell (model, architecture and condition), so models never merge. */
  protected readonly columns = computed<Column[]>(() => {
    const runs = this.store.visibleRuns();
    const multi = this.store.isMultiModel();
    return [...new Set(runs.map((r) => r.cellId))].map((id) => {
      const mine = runs.filter((r) => r.cellId === id);
      return {
        id,
        name: multi ? `${mine[0].strategyName} · ${mine[0].model}` : mine[0].strategyName,
        runs: mine,
      };
    });
  });

  protected readonly rows = computed(() =>
    (this.columns()[0]?.runs[0]?.turns ?? []).map((t) => ({ index: t.index, label: t.label })),
  );

  protected cellFor(column: Column, index: number) {
    const results = column.runs.map((r) => r.turns[index]).filter((t): t is TurnResult => !!t);
    const keys = results.map((t) => verdictKey(t));
    const counts = new Map<VerdictKey, number>();
    keys.forEach((k) => counts.set(k, (counts.get(k) ?? 0) + 1));
    const dominant = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'skipped';
    return {
      ...VERDICTS[dominant],
      reps: keys.filter((k) => k !== 'not-scored' && k !== 'skipped').length,
      correct: keys.filter((k) => k === 'correct').length,
    };
  }

  protected isSelected(turn: number, column: string): boolean {
    const p = this.picked();
    return p?.turn === turn && p.column === column;
  }

  protected select(turn: number, column: string): void {
    this.picked.set({ turn, column });
    this.rep.set(0);
    this.requestIndex.set(0);
  }

  protected selectionText(s: NonNullable<TurnResult['selectionDiagnostics']>): string {
    if (s.noSelectionCall) {
      return 'no selectFlight call';
    }
    const parts = [
      `${s.attempts} call(s)`,
      `${s.acceptedSelections} accepted`,
      ...(s.rejectedSelections > 0 ? [`${s.rejectedSelections} rejected`] : []),
      ...(s.multipleSelections ? ['several selections, the last one counts'] : []),
      ...(s.replacedWithinTurn ? ['changed its mind inside the turn'] : []),
      ...(s.repeatedSameWithinTurn ? ['selected the same flight twice'] : []),
      ...(s.replacedPriorSelection ? ['replaced the earlier selection'] : []),
      ...(s.repeatedPriorSelection ? ['selected the same flight as before'] : []),
      ...(s.finalSelectionNotRetrieved ? ['final flight was never retrieved in this session'] : []),
    ];
    return parts.join('; ');
  }

  protected classLabel(c: string): string {
    return (
      (
        { strong: 'Strong', weak: 'Weak', independent: 'Memory independent' } as Record<
          string,
          string
        >
      )[c] ?? c
    );
  }

  protected outcomeLabel(o: string | null): string {
    return o === null
      ? 'not tested'
      : ((
          {
            strong: 'strong (optimal sets are disjoint)',
            weak: 'weak (optimal sets overlap)',
            independent: 'independent (optimal set unchanged)',
            'no-feasible-candidate': 'no feasible flight without it (not counted as strong)',
            'not-testable': 'not testable (the fallback objective is the same)',
          } as Record<string, string>
        )[o] ?? o);
  }

  protected claimLabel(c: string): string {
    return (
      (
        {
          consistent: 'Consistent with the selection',
          'explicit-mismatch': 'Explicit mismatch: the reply names another flight',
          'no-explicit-claim': 'No explicit claim',
          ambiguous: 'Ambiguous or several claims',
          'not-applicable': 'Not applicable',
        } as Record<string, string>
      )[c] ?? c
    );
  }

  protected json = (value: unknown) => JSON.stringify(value, null, 2);

  protected extractionText(x: NonNullable<TurnResult['extractionDiagnostics']>): string {
    return x.mismatches
      .map(
        (m) =>
          `${m.kind} ${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`,
      )
      .join('; ');
  }

  protected mismatchText(t: TurnResult): string {
    return (t.stateMismatches ?? [])
      .map(
        (m) =>
          `${m.field}: expected ${JSON.stringify(m.expected)}, got ${JSON.stringify(m.actual)}`,
      )
      .join('; ');
  }

  protected readonly detail = computed(() => {
    const pick = this.picked();
    const result = this.store.result();
    if (!pick || !result) {
      return null;
    }
    const column = this.columns().find((c) => c.id === pick.column);
    const repIndex = Math.min(this.rep(), (column?.runs.length ?? 1) - 1);
    const run = column?.runs[repIndex];
    const turn = run?.turns[pick.turn];
    if (!column || !run || !turn) {
      return null;
    }
    const profile = result.config.datasetProfile;
    const flight = (id: string) => {
      const f = describeFlight(id, profile);
      return f
        ? `${f.route}, ${f.cabin}, ${f.price} EUR, ${f.departure.slice(11)}-${f.arrival.slice(11)}`
        : '';
    };
    const requests = run.requests.filter((r) => turn.requestIds.includes(r.requestId));
    const requestPick = Math.min(this.requestIndex(), Math.max(0, requests.length - 1));
    const state = turn.strategyState;
    const strategyText = turn.hybrid
      ? '' // shown in the hybrid section above, where it is not mistaken for a memory channel
      : state?.summary
        ? state.summary
        : state?.structuredState
          ? JSON.stringify(state.structuredState, null, 2)
          : '';
    const selected = turn.evaluation?.selectedFlightId;
    return {
      column,
      turn,
      result: turn,
      repIndex,
      cell: { ...VERDICTS[verdictKey(turn)] },
      requirements: describeConstraints(turn.expectedConstraints, turn.objective),
      expected: (turn.evaluation?.expectedFlightIds ?? []).map((id) => ({ id, text: flight(id) })),
      selectedText: selected ? flight(selected) : '',
      requests,
      requestPick,
      entries: requests[requestPick]
        ? toContextEntries((requests[requestPick] as RequestRecord).requestSnapshot)
        : [],
      strategyTitle: state?.summary
        ? 'Generated summary after this turn'
        : 'Structured state after this turn',
      strategyText,
    };
  });
}

function verdictKey(t: TurnResult): VerdictKey {
  if (t.status === 'skipped' || t.status === 'cancelled') {
    return 'skipped';
  }
  return t.evaluation?.verdict ?? 'skipped';
}
