import { allTemplates } from '../../agent/flights/dataset';
import { AIRPORTS } from '../../agent/flights/airports';
import type { DatasetProfile } from '../../agent/flights/template';
import type { FlightConstraints, OptimizationObjective } from '../../evaluation/types';

// ---------------------------------------------------------------------------------------------
// An independent solver. It reads the raw flight templates and re-implements every rule from the
// definition of the requirement, so a mistake in evaluation/constraints.ts cannot hide here.
// ---------------------------------------------------------------------------------------------
const TIERS: Record<DatasetProfile, string[]> = {
  small: ['base'],
  medium: ['base', 'medium'],
  large: ['base', 'medium', 'large'],
};
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const countryOf = (code: string) => AIRPORTS.find((a) => a.code === code)!.countryCode;

export function independentWinners(
  profile: DatasetProfile,
  c: FlightConstraints,
  objective: OptimizationObjective,
): string[] {
  const scoredFlights: { id: string; key: number }[] = [];
  for (const t of allTemplates()) {
    if (!TIERS[profile].includes(t.tier ?? 'base')) continue;
    const s = t.segments;
    if (s[0].from !== c.origin || s.at(-1)!.to !== c.destination) continue;
    const dep = minutes(s[0].departs);
    const arr = minutes(s.at(-1)!.arrives);
    const stops = s.slice(1).map((leg, i) => ({
      airport: leg.from,
      wait: minutes(leg.departs) - minutes(s[i].arrives),
    }));
    if (c.cabinClass && t.cabin !== c.cabinClass) continue;
    if (c.earliestDeparture && dep < minutes(c.earliestDeparture)) continue;
    if (c.latestDeparture && dep > minutes(c.latestDeparture)) continue;
    if (c.latestArrival && arr > minutes(c.latestArrival)) continue;
    if (c.maximumPrice !== undefined && t.price > c.maximumPrice) continue;
    if (c.directOnly && s.length !== 1) continue;
    if (c.maximumStops !== undefined && s.length - 1 > c.maximumStops) continue;
    if (c.checkedBaggageRequired && !/^[1-9]/.test(t.baggage.checked)) continue;
    if (c.excludedAirlines?.some((a) => s.some((leg) => leg.airline === a))) continue;
    if (c.excludedAirports?.some((a) => stops.some((x) => x.airport === a))) continue;
    if (c.excludedCountries?.some((k) => stops.some((x) => countryOf(x.airport) === k))) continue;
    const relevant = c.requiredLayoverAirport
      ? stops.filter((x) => x.airport === c.requiredLayoverAirport)
      : stops;
    if (c.requiredLayoverAirport && relevant.length === 0) continue;
    if (c.minimumLayoverMinutes !== undefined) {
      if (relevant.length === 0 || relevant.some((x) => x.wait < c.minimumLayoverMinutes!))
        continue;
    }
    if (
      c.maximumLayoverMinutes !== undefined &&
      relevant.some((x) => x.wait > c.maximumLayoverMinutes!)
    ) {
      continue;
    }
    const key =
      objective === 'cheapest'
        ? t.price
        : objective === 'shortest'
          ? arr - dep
          : objective === 'latest-departure'
            ? -dep
            : -(relevant.length ? Math.max(...relevant.map((x) => x.wait)) : 0);
    scoredFlights.push({ id: `${t.id}-${c.date}`, key });
  }
  const best = Math.min(...scoredFlights.map((f) => f.key));
  return scoredFlights
    .filter((f) => f.key === best)
    .map((f) => f.id)
    .sort();
}
