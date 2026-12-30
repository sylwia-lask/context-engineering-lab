import { findAirport, AIRPORTS } from '../flights/airports';
import type { Flight } from '../flights/flights';
import { checkedBagCount } from '../flights/template';
import type { TravelState } from '../strategies/structured-state';

/**
 * The deterministic flight solver of the hybrid architectures.
 *
 * PRODUCTION CODE. It consumes only the requirements that the model extracted and the flights that the
 * flight database returned. It is independent of the evaluation layer: it imports nothing from it, it
 * does not know a scenario, an expected answer, a counterfactual class or a score, and it never repairs
 * the requirements it is given. A test enforces the import boundary. The ground-truth evaluator
 * (src/app/evaluation) has its own, separately written implementation of the same domain rules, so
 * that judging a decision never reuses the code that made it.
 *
 * Domain rules (the same definitions that the whole app documents):
 *  - every constraint is a hard constraint: a flight that violates one is not eligible;
 *  - layover limits apply to the layover at the required airport when one is required, else to every
 *    layover. A direct flight has no layover, so it fails a minimum and passes a maximum;
 *  - excluded airports and countries concern layovers, not the origin or the destination;
 *  - nothing is relaxed. If no flight is eligible, nothing is selected.
 *
 * Ranking: the eligible flights are ordered by the extracted objective. When no objective was
 * extracted the documented default (cheapest) applies, and the result says so. Ties are broken by, in
 * this order: lower price, shorter total duration, flight ID in ascending code-unit order. The order
 * of the candidates never matters, so a seeded shuffle of the search results cannot change the answer.
 */
export const SOLVER_VERSION = '1.0.0';

export type Objective = 'cheapest' | 'shortest' | 'latest-departure' | 'longest-layover';

/** Used only when the model extracted no objective. Reported with the result. */
export const DEFAULT_OBJECTIVE: Objective = 'cheapest';

export interface SolverResult {
  readonly outcome: 'selected' | 'no-eligible';
  readonly selected: Flight | null;
  readonly considered: number;
  readonly eligible: number;
  readonly objective: Objective;
  /** True when no objective was extracted and the default was used. */
  readonly objectiveDefaulted: boolean;
  /** Candidates that violate each constraint. One candidate can violate several. */
  readonly violations: Readonly<Record<string, number>>;
  readonly explanation: string;
}

const timeOfDay = (dateTime: string): string => dateTime.slice(11, 16);
const minutesOfDay = (dateTime: string): number => {
  const [h, m] = timeOfDay(dateTime).split(':').map(Number);
  return h * 60 + m;
};

/** An airport as an IATA code, from a code or a city name. An unknown value keeps its upper-case form. */
export function airportCode(value: string): string {
  return findAirport(value)?.code ?? value.trim().toUpperCase();
}

/** A country as an ISO code, from a code or an English country name. */
export function countryCode(value: string): string {
  const wanted = value.trim().toLowerCase();
  return (
    AIRPORTS.find((a) => a.country.toLowerCase() === wanted)?.countryCode ??
    value.trim().toUpperCase()
  );
}

const airline = (value: string): string => value.trim().toLowerCase();

/** The layovers a layover limit applies to. */
function relevantLayovers(flight: Flight, requiredAirport: string | null) {
  return requiredAirport
    ? flight.layovers.filter((l) => l.airport === requiredAirport)
    : flight.layovers;
}

/** The names of the constraints a flight violates. Empty: the flight is eligible. */
export function violations(flight: Flight, state: TravelState): string[] {
  const failed: string[] = [];
  const check = (name: string, ok: boolean) => {
    if (!ok) {
      failed.push(name);
    }
  };
  const required = state.requiredLayoverAirport ? airportCode(state.requiredLayoverAirport) : null;
  const relevant = relevantLayovers(flight, required);
  const excludedAirports = state.excludedAirports.map(airportCode);
  const excludedCountries = state.excludedCountries.map(countryCode);
  const excludedAirlines = state.excludedAirlines.map(airline);

  check(
    'earliestDeparture',
    state.earliestDeparture === null || timeOfDay(flight.departure) >= state.earliestDeparture,
  );
  check(
    'latestDeparture',
    state.latestDeparture === null || timeOfDay(flight.departure) <= state.latestDeparture,
  );
  check(
    'latestArrival',
    state.latestArrival === null || timeOfDay(flight.arrival) <= state.latestArrival,
  );
  check('maximumPrice', state.maximumPrice === null || flight.price <= state.maximumPrice);
  check('cabinClass', state.cabinClass === null || flight.cabin === state.cabinClass);
  check('requiredLayoverAirport', required === null || relevant.length > 0);
  check('excludedAirports', !flight.layovers.some((l) => excludedAirports.includes(l.airport)));
  check(
    'excludedCountries',
    !flight.layovers.some((l) => excludedCountries.includes(l.countryCode)),
  );
  check('excludedAirlines', !flight.airlines.some((a) => excludedAirlines.includes(airline(a))));
  check(
    'minimumLayoverMinutes',
    state.minimumLayoverMinutes === null ||
      (relevant.length > 0 &&
        relevant.every((l) => l.durationMinutes >= state.minimumLayoverMinutes!)),
  );
  check(
    'maximumLayoverMinutes',
    state.maximumLayoverMinutes === null ||
      relevant.every((l) => l.durationMinutes <= state.maximumLayoverMinutes!),
  );
  check('maximumStops', state.maximumStops === null || flight.stops <= state.maximumStops);
  check('directOnly', state.directOnly !== true || flight.stops === 0);
  check(
    'checkedBaggageRequired',
    state.checkedBaggageRequired !== true || checkedBagCount(flight.baggage) > 0,
  );
  return failed;
}

/** How good a flight is for an objective. Lower is better. */
function score(flight: Flight, objective: Objective, requiredAirport: string | null): number {
  switch (objective) {
    case 'cheapest':
      return flight.price;
    case 'shortest':
      return flight.totalDurationMinutes;
    case 'latest-departure':
      return -minutesOfDay(flight.departure);
    case 'longest-layover': {
      const layovers = relevantLayovers(flight, requiredAirport).map((l) => l.durationMinutes);
      return -(layovers.length > 0 ? Math.max(...layovers) : 0);
    }
  }
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Total order over flights for one objective. No two different flights compare as equal. */
export function rank(objective: Objective, requiredAirport: string | null) {
  return (a: Flight, b: Flight): number =>
    score(a, objective, requiredAirport) - score(b, objective, requiredAirport) ||
    a.price - b.price ||
    a.totalDurationMinutes - b.totalDurationMinutes ||
    compareText(a.id, b.id);
}

/** Filters and ranks the candidates and picks the best one. Pure: the same input gives the same output. */
export function solve(state: TravelState, candidates: readonly Flight[]): SolverResult {
  const objective: Objective = state.optimizationObjective ?? DEFAULT_OBJECTIVE;
  const objectiveDefaulted = state.optimizationObjective === null;
  const required = state.requiredLayoverAirport ? airportCode(state.requiredLayoverAirport) : null;
  const counts: Record<string, number> = {};
  const eligible: Flight[] = [];
  for (const flight of candidates) {
    const failed = violations(flight, state);
    if (failed.length === 0) {
      eligible.push(flight);
    }
    for (const name of failed) {
      counts[name] = (counts[name] ?? 0) + 1;
    }
  }
  const best = [...eligible].sort(rank(objective, required))[0] ?? null;
  const violated = Object.entries(counts)
    .sort(([a], [b]) => compareText(a, b))
    .map(([name, n]) => `${name} ${n}`)
    .join(', ');
  const header = `Objective: ${objective}${objectiveDefaulted ? ' (none extracted, default used)' : ''}. ${candidates.length} candidate(s), ${eligible.length} eligible.`;
  const explanation = best
    ? `${header} Violations among candidates: ${violated || 'none'}. Selected ${best.id} (${best.price} EUR, ${best.totalDurationMinutes} min). Ties are broken by price, then duration, then flight ID.`
    : `${header} Violations among candidates: ${violated || 'none'}. No candidate satisfies every requirement, so nothing was selected and no requirement was relaxed.`;
  return {
    outcome: best ? 'selected' : 'no-eligible',
    selected: best,
    considered: candidates.length,
    eligible: eligible.length,
    objective,
    objectiveDefaulted,
    violations: counts,
    explanation,
  };
}
