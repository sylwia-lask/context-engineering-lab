import type { FlightConstraints, OptimizationObjective } from '../evaluation/types';

const OBJECTIVES: Record<OptimizationObjective, string> = {
  cheapest: 'Cheapest eligible flight',
  shortest: 'Shortest eligible journey',
  'latest-departure': 'Latest eligible departure',
  'longest-layover': 'Longest eligible layover',
};

const hm = (minutes: number) =>
  `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;

/** Expected requirements as short readable lines, for the per-turn detail view. */
export function describeConstraints(
  c: FlightConstraints,
  objective: OptimizationObjective,
): string[] {
  const lines: string[] = [];
  if (c.origin || c.destination) {
    lines.push(
      `Route ${c.origin ?? '?'} to ${c.destination ?? '?'}${c.date ? ` on ${c.date}` : ''}`,
    );
  }
  if (c.cabinClass) lines.push(`Cabin: ${c.cabinClass}`);
  if (c.directOnly) lines.push('Direct flights only');
  if (c.maximumStops !== undefined) lines.push(`At most ${c.maximumStops} stop(s)`);
  if (c.earliestDeparture) lines.push(`Departure no earlier than ${c.earliestDeparture}`);
  if (c.latestDeparture) lines.push(`Departure no later than ${c.latestDeparture}`);
  if (c.latestArrival) lines.push(`Arrival no later than ${c.latestArrival}`);
  if (c.maximumPrice !== undefined) lines.push(`Price at most ${c.maximumPrice} EUR`);
  if (c.requiredLayoverAirport) lines.push(`Layover at ${c.requiredLayoverAirport}`);
  if (c.minimumLayoverMinutes !== undefined)
    lines.push(`Layover at least ${hm(c.minimumLayoverMinutes)}`);
  if (c.maximumLayoverMinutes !== undefined)
    lines.push(`Layover at most ${hm(c.maximumLayoverMinutes)}`);
  if (c.excludedAirports?.length) lines.push(`Avoid airports: ${c.excludedAirports.join(', ')}`);
  if (c.excludedCountries?.length) lines.push(`Avoid countries: ${c.excludedCountries.join(', ')}`);
  if (c.excludedAirlines?.length) lines.push(`Avoid airlines: ${c.excludedAirlines.join(', ')}`);
  if (c.checkedBaggageRequired) lines.push('Checked baggage included');
  lines.push(`Objective: ${OBJECTIVES[objective]}`);
  return lines;
}
