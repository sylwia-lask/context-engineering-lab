import type { RequestRecord, ToolExecution } from '../agent/types';
import type { SelectionAttempt, SelectionDiagnostics, TurnObservation } from './types';

/** Flight IDs that appear in a tool result: search results, flight details and selections. */
function flightIdsIn(name: string, result: unknown): string[] {
  const r = (result ?? {}) as {
    flights?: { id?: unknown }[];
    id?: unknown;
    flight?: { id?: unknown };
  };
  if (name === 'searchFlights' && Array.isArray(r.flights)) {
    return r.flights.flatMap((f) => (typeof f?.id === 'string' ? [f.id] : []));
  }
  if (name === 'getFlightDetails' && typeof r.id === 'string') {
    return [r.id];
  }
  return [];
}

/**
 * Reads the flights the agent selected from recorded tool executions.
 * Pass only the records of the turn being judged, so earlier selections cannot leak in.
 *
 * `retrieved` is the set of flight IDs the session has seen in tool results so far. It is updated
 * as the records are read, so a later turn knows what an earlier one retrieved. A selection of an ID
 * that is not in the set is reported in the attempt, never rejected: the tool decides validity.
 *
 * `localExecutions` are tool calls that the application itself made during the turn, in order, without
 * a model function call (the deterministic search and selection of a hybrid architecture). They go
 * through the same selectFlight action path and are read exactly like a model's calls.
 */
export function observeSelections(
  records: readonly RequestRecord[],
  infrastructureOk: boolean,
  retrieved: Set<string> = new Set(),
  modelFailure = false,
  localExecutions: readonly ToolExecution[] = [],
): TurnObservation {
  const validSelections: string[] = [];
  const selectionAttempts: SelectionAttempt[] = [];
  let rejectedSelections = 0;
  const executionGroups: (readonly ToolExecution[])[] = [
    ...records.filter((r) => r.purpose === 'main').map((r) => r.toolExecutions),
    localExecutions,
  ];
  for (const executions of executionGroups) {
    for (const execution of executions) {
      if (execution.name === 'selectFlight') {
        const result = execution.result as { selected?: unknown; flight?: { id?: unknown } } | null;
        const args = execution.args as { flightId?: unknown } | null;
        const requested = typeof args?.flightId === 'string' ? args.flightId.trim() : null;
        const accepted = result?.selected === true && typeof result.flight?.id === 'string';
        const acceptedId = accepted ? (result!.flight!.id as string) : null;
        selectionAttempts.push({
          requestedId: requested,
          accepted,
          acceptedId,
          retrievedBefore: acceptedId !== null ? retrieved.has(acceptedId) : false,
        });
        if (acceptedId !== null) {
          validSelections.push(acceptedId);
        } else {
          rejectedSelections++;
        }
      } else {
        flightIdsIn(execution.name, execution.result).forEach((id) => retrieved.add(id));
      }
    }
  }
  return { infrastructureOk, modelFailure, validSelections, rejectedSelections, selectionAttempts };
}

/** Describes how selectFlight was used in a turn. `priorSelection` is the selection standing before the turn. */
export function diagnoseSelections(
  observation: TurnObservation,
  priorSelection: string | null,
): SelectionDiagnostics {
  const attempts = observation.selectionAttempts ?? [];
  const accepted = attempts.filter((a) => a.accepted);
  const final = accepted.at(-1) ?? null;
  const ids = accepted.map((a) => a.acceptedId);
  return {
    attempts: attempts.length,
    acceptedSelections: accepted.length,
    rejectedSelections: attempts.length - accepted.length,
    noSelectionCall: attempts.length === 0,
    multipleSelections: accepted.length > 1,
    replacedWithinTurn: ids.some((id, i) => i > 0 && id !== ids[i - 1]),
    repeatedSameWithinTurn: ids.some((id, i) => i > 0 && id === ids[i - 1]),
    replacedPriorSelection:
      final && priorSelection !== null ? final.acceptedId !== priorSelection : null,
    repeatedPriorSelection:
      final && priorSelection !== null ? final.acceptedId === priorSelection : null,
    finalSelectionNotRetrieved: final ? !final.retrievedBefore : null,
  };
}
