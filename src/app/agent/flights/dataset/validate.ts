import { distanceKm, isKnownAirport } from '../airports';
import { minutesOf, type FlightTemplate } from '../template';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MIN_LAYOVER = 45;

/**
 * Checks the dataset for impossible schedules and nonsensical routes.
 * Returns a list of problems. An empty list means the dataset is valid.
 */
export function validateTemplates(templates: readonly FlightTemplate[]): string[] {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const t of templates) {
    const problem = (message: string) => issues.push(`${t.id}: ${message}`);
    if (ids.has(t.id)) {
      problem('duplicate ID');
    }
    ids.add(t.id);
    if (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(t.id) || /\d{4}-\d{2}-\d{2}$/.test(t.id)) {
      problem('ID must be upper case letters, digits and hyphens, without a date');
    }
    if (!Number.isInteger(t.price) || t.price <= 0) {
      problem(`invalid price ${t.price}`);
    }
    if (t.segments.length < 1 || t.segments.length > 3) {
      problem('needs 1 to 3 segments');
      continue;
    }
    if (t.cabin === 'business' && t.baggage.checked === 'not included') {
      problem('business class must include a checked bag');
    }
    const visited = new Set<string>();
    t.segments.forEach((s, i) => {
      if (!isKnownAirport(s.from) || !isKnownAirport(s.to)) {
        problem(`unknown airport in segment ${i + 1}`);
        return;
      }
      if (s.from === s.to) {
        problem(`segment ${i + 1} starts and ends at ${s.from}`);
      }
      if (!TIME.test(s.departs) || !TIME.test(s.arrives)) {
        problem(`segment ${i + 1} has an invalid time`);
        return;
      }
      const duration = minutesOf(s.arrives) - minutesOf(s.departs);
      if (duration <= 0) {
        problem(`segment ${i + 1} arrives before it departs, or crosses midnight`);
        return;
      }
      const km = distanceKm(s.from, s.to);
      if (duration < km / 13 || duration > 40 + km / 5) {
        problem(
          `segment ${i + 1} takes an implausible ${duration} minutes for ${Math.round(km)} km`,
        );
      }
      if (i > 0) {
        const previous = t.segments[i - 1];
        if (previous.to !== s.from) {
          problem(`segment ${i + 1} does not start where segment ${i} ended`);
        }
        const layover = minutesOf(s.departs) - minutesOf(previous.arrives);
        if (layover < MIN_LAYOVER) {
          problem(`layover of ${layover} minutes at ${s.from} is too short`);
        }
      }
      if (visited.has(s.from)) {
        problem(`route visits ${s.from} twice`);
      }
      visited.add(s.from);
    });
    visited.add(t.segments[t.segments.length - 1].to);
    if (t.segments[0].from === t.segments[t.segments.length - 1].to) {
      problem('origin and destination are the same');
    }
    if (t.segments.length > 1) {
      const direct = distanceKm(t.segments[0].from, t.segments[t.segments.length - 1].to);
      const flown = t.segments.reduce((sum, s) => sum + distanceKm(s.from, s.to), 0);
      if (flown > direct * 3) {
        problem('the connection is an absurd detour');
      }
    }
  }
  return issues;
}
