import { optimalFlights } from '../../../evaluation/constraints';
import { buildFlight } from '../flight-model';
import type { FlightTemplate } from '../template';
import { PROTECTED_DECISIONS } from './guard-fixtures';

/**
 * Keeps the dataset profile a controlled variable.
 *
 * Medium and large add extra GDN-BCN itineraries. Those must be plausible distractors, never a
 * better answer. A candidate is accepted only if, for every protected GDN-BCN decision, adding
 * it to the original flights leaves the set of optimal flights unchanged.
 * This reads constraints only. It never sees what any agent answered.
 *
 * DESIGN DECISION, documented in docs/METHODOLOGY.md: the extras are conditioned on the answers. They are
 * distractors that were chosen so that the correct answers do not change between profiles. That keeps
 * the profile a controlled variable. It also means the extras are not a natural sample of flights:
 * every extra that is cheaper than the winner of a turn breaks one of that turn's requirements.
 */
export function createBenchmarkGuard(
  originals: readonly FlightTemplate[],
): (candidate: FlightTemplate) => boolean {
  const winners = PROTECTED_DECISIONS.map((decision) => {
    const date = decision.constraints.date!;
    const flights = originals.map((t) => buildFlight(t, date));
    return {
      decision,
      date,
      flights,
      expected: optimalFlights(flights, decision.constraints, decision.objective)
        .map((f) => f.id)
        .join(','),
    };
  });
  return (candidate) =>
    winners.every(({ decision, date, flights, expected }) => {
      const result = optimalFlights(
        [...flights, buildFlight(candidate, date)],
        decision.constraints,
        decision.objective,
      );
      return result.map((f) => f.id).join(',') === expected;
    });
}
