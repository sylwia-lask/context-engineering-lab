import { AIRPORTS, airportByCode } from '../agent/flights/airports';
import type { FlightConstraints, OptimizationObjective } from '../evaluation/types';

const duration = (minutes: number): string =>
  minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}` : `${minutes} minutes`;

const OBJECTIVES: Record<OptimizationObjective, string> = {
  cheapest: 'Select the cheapest flight that meets all of them.',
  shortest: 'Select the flight with the shortest total journey time.',
  'latest-departure': 'Select the flight that departs the latest.',
  'longest-layover': 'Select the flight with the longest layover.',
};

/**
 * A complete, standalone description of the requirements that are active after a turn, for the
 * informed reference condition. It is generated mechanically from the expected constraints, so it can
 * never disagree with the ground truth, and it states every active requirement explicitly. That makes
 * it an informed restatement, not a copy of the conversational message: the reference condition tells
 * the model what the traveller needs, never which flight to pick.
 */
export function restate(c: FlightConstraints, objective: OptimizationObjective): string {
  const origin = airportByCode(c.origin ?? 'GDN');
  const destination = airportByCode(c.destination ?? 'BCN');
  const date = c.date === '2027-06-12' || !c.date ? 'June 12, 2027' : c.date;
  const items: string[] = [];
  if (c.cabinClass) items.push(`${c.cabinClass} class`);
  if (c.directOnly) items.push('direct flights only');
  if (c.maximumStops !== undefined) items.push(`at most ${c.maximumStops} stop(s)`);
  if (c.earliestDeparture) items.push(`departure no earlier than ${c.earliestDeparture}`);
  if (c.latestDeparture) items.push(`departure no later than ${c.latestDeparture}`);
  if (c.latestArrival) items.push(`arrival no later than ${c.latestArrival}`);
  if (c.maximumPrice !== undefined) items.push(`a price of at most ${c.maximumPrice} EUR`);
  if (c.requiredLayoverAirport) {
    const stop = airportByCode(c.requiredLayoverAirport);
    const min =
      c.minimumLayoverMinutes !== undefined
        ? ` of at least ${duration(c.minimumLayoverMinutes)}`
        : '';
    items.push(`a layover at ${stop.city} ${stop.code}${min}`);
  } else if (c.minimumLayoverMinutes !== undefined) {
    items.push(`at least one layover of ${duration(c.minimumLayoverMinutes)} or more`);
  }
  if (c.maximumLayoverMinutes !== undefined) {
    items.push(`no layover longer than ${duration(c.maximumLayoverMinutes)}`);
  }
  for (const code of c.excludedAirports ?? []) {
    items.push(`no layover at ${airportByCode(code).city} (${code})`);
  }
  for (const code of c.excludedCountries ?? []) {
    const country = ['AT', 'BE', 'DE', 'FR', 'IT'].includes(code) ? code : code;
    items.push(`no layover in country ${country}`);
  }
  for (const airline of c.excludedAirlines ?? []) {
    items.push(`no flight operated by ${airline}`);
  }
  if (c.checkedBaggageRequired) items.push('a checked bag included');
  const requirements = items.length > 0 ? items.join('; ') : 'no special requirements';
  return `I'm flying one way from ${origin.city} (${origin.code}) to ${destination.city} (${destination.code}) on ${date}. Requirements: ${requirements}. ${OBJECTIVES[objective]}`;
}
