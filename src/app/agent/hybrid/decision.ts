import { findFlightById, type Flight } from '../flights/flights';
import { findAirport } from '../flights/airports';
import type { FlightTools } from '../flights/flight-tools';
import type { ToolExecution } from '../types';
import { composeResponse } from './response';
import { solve, type SolverResult } from './solver';
import type { HybridOutcome, HybridRequirements, LocalOperation, OutcomeDetail } from './types';

/**
 * The deterministic half of a hybrid turn. Both architectures call this one function with the
 * requirements the model extracted, so they search, filter, rank, select and answer identically.
 *
 * It uses the same local tools as the LLM agent (`searchFlights`, `selectFlight`), so the evaluation
 * engine judges a hybrid decision from the same kind of action. Those calls are recorded as local
 * operations. They are not model function calls and no model request is made for them.
 */
export const DECISION_VERSION = '1.1.0';

export interface Decision {
  readonly outcome: Exclude<HybridOutcome, 'invalid-output'>;
  readonly reply: string;
  readonly flight: Flight | null;
  readonly candidatesRetrieved: number | null;
  readonly eligibleCandidates: number | null;
  readonly objective: string | null;
  readonly objectiveDefaulted: boolean;
  readonly explanation: string;
  /** The facts behind an outcome that has any. Null for selected, no-eligible-candidate and not-requested. */
  readonly detail: OutcomeDetail | null;
  readonly operations: LocalOperation[];
  /** The local tool calls, with compact results. Evaluation reads selections from here. */
  readonly executions: ToolExecution[];
  readonly localComputationMs: number;
}

function timed<T>(
  operations: LocalOperation[],
  name: LocalOperation['name'],
  run: () => T,
  summarize: (value: T) => string,
): T {
  const started = performance.now();
  const value = run();
  operations.push({ name, durationMs: performance.now() - started, summary: summarize(value) });
  return value;
}

export function decide(requirements: HybridRequirements, tools: FlightTools): Decision {
  const operations: LocalOperation[] = [];
  const executions: ToolExecution[] = [];
  const started = performance.now();
  const finish = (
    outcome: Decision['outcome'],
    reply: string,
    extra: Partial<Decision> & { explanation: string },
  ): Decision => ({
    outcome,
    reply,
    flight: null,
    candidatesRetrieved: null,
    eligibleCandidates: null,
    objective: null,
    objectiveDefaulted: false,
    detail: null,
    operations,
    executions,
    localComputationMs: performance.now() - started,
    ...extra,
  });
  const compose = (message: Parameters<typeof composeResponse>[0]) =>
    timed(
      operations,
      'compose-response',
      () => composeResponse(message),
      (r) => `${r.length} characters`,
    );

  if (!requirements.selectionRequested) {
    return finish('not-requested', compose({ kind: 'not-requested' }), {
      explanation:
        'The model reported that this message does not ask for a flight. Nothing was searched.',
    });
  }

  const { origin, destination, date } = requirements;
  if (origin === null || destination === null || date === null) {
    const missing = [
      ...(origin === null ? ['origin'] : []),
      ...(destination === null ? ['destination'] : []),
      ...(date === null ? ['date'] : []),
    ];
    return finish('incomplete-route', compose({ kind: 'incomplete-route', missing }), {
      detail: { kind: 'incomplete-route', missing },
      explanation: `The extracted requirements lack ${missing.join(', ')}, so no search was possible. Nothing was assumed.`,
    });
  }
  for (const [label, value] of [
    ['origin', origin],
    ['destination', destination],
  ] as const) {
    if (!findAirport(value)) {
      return finish('unknown-airport', compose({ kind: 'unknown-airport', label, value }), {
        detail: { kind: 'unknown-airport', field: label, value },
        explanation: `The extracted ${label} "${value}" is not an airport in the flight database, so no search was possible.`,
      });
    }
  }

  const args = { origin, destination, date };
  const search = timed(
    operations,
    'searchFlights',
    () => tools.execute('searchFlights', args),
    (r) => (typeof r['error'] === 'string' ? `error: ${r['error']}` : `${r['count']} flight(s)`),
  );
  const found = Array.isArray(search['flights']) ? (search['flights'] as { id: string }[]) : [];
  executions.push({
    name: 'searchFlights',
    args,
    // Only the IDs are kept: the full list is the database's answer, not a result of this experiment.
    result: {
      ...(typeof search['error'] === 'string' && { error: search['error'] }),
      count: found.length,
      flights: found.map((f) => ({ id: f.id })),
    },
  });
  if (typeof search['error'] === 'string') {
    return finish('search-error', compose({ kind: 'search-error', error: search['error'] }), {
      candidatesRetrieved: 0,
      detail: { kind: 'search-error', error: search['error'] },
      explanation: `The flight search failed: ${search['error']}`,
    });
  }
  // Only flights that the database returned and that exist in the active dataset profile are candidates.
  const candidates = found.flatMap((f) => {
    const flight = findFlightById(f.id, tools.profile);
    return flight ? [flight] : [];
  });

  const solved: SolverResult = timed(
    operations,
    'filter-and-rank',
    () => solve(requirements, candidates),
    (r) => `${r.eligible} of ${r.considered} eligible, objective ${r.objective}`,
  );
  const base = {
    candidatesRetrieved: candidates.length,
    eligibleCandidates: solved.eligible,
    objective: solved.objective,
    objectiveDefaulted: solved.objectiveDefaulted,
    explanation: solved.explanation,
  };
  if (!solved.selected) {
    return finish('no-eligible-candidate', compose({ kind: 'no-eligible' }), base);
  }

  const selectArgs = { flightId: solved.selected.id };
  const selection = timed(
    operations,
    'selectFlight',
    () => tools.execute('selectFlight', selectArgs),
    (r) => (r['selected'] === true ? `selected ${solved.selected!.id}` : 'rejected'),
  );
  executions.push({ name: 'selectFlight', args: selectArgs, result: selection });
  if (selection['selected'] !== true) {
    const error = String(selection['error'] ?? 'selection rejected');
    return finish('selection-rejected', compose({ kind: 'selection-rejected', error }), {
      ...base,
      detail: { kind: 'selection-rejected', flightId: solved.selected.id, error },
    });
  }
  return finish('selected', compose({ kind: 'selected', flight: solved.selected }), {
    ...base,
    flight: solved.selected,
  });
}
