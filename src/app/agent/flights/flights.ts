/**
 * The fictional flight database. Every airline, flight number, time and price is made up.
 *
 * The schedule repeats every day and is the same for any date, so results never depend
 * on the clock. A concrete flight ID is the template ID plus the date, e.g. "F03-2027-06-12".
 * All airports in the dataset share the same local time zone, and no flight crosses midnight.
 *
 * The templates live in ./dataset. This file answers queries about them.
 */
import { templateById, templatesForProfile } from './dataset';
import { ID_PATTERN, buildFlight, isValidDate, type Flight } from './flight-model';
import type { DatasetProfile } from './template';

export { buildFlight, isValidDate };
export type { Flight, FlightSegment, Layover } from './flight-model';
export type { Baggage, Cabin, DatasetProfile } from './template';
/** All flights between two airports (IATA codes) on a date, in a fixed order. */
export function searchFlightDataset(
  origin: string,
  destination: string,
  date: string,
  profile: DatasetProfile = 'small',
): Flight[] {
  return templatesForProfile(profile)
    .filter(
      (t) => t.segments[0].from === origin && t.segments[t.segments.length - 1].to === destination,
    )
    .map((t) => buildFlight(t, date));
}

/** Looks up one flight by its unique ID, or undefined if no such flight exists in the profile. */
export function findFlightById(
  flightId: unknown,
  profile: DatasetProfile = 'small',
): Flight | undefined {
  const match = typeof flightId === 'string' ? ID_PATTERN.exec(flightId.trim()) : null;
  if (!match || !isValidDate(match[2])) {
    return undefined;
  }
  const template = templateById(profile, match[1]);
  return template ? buildFlight(template, match[2]) : undefined;
}

/** Every flight in a profile on one date. Used by the evaluation engine, tests and documentation. */
export function allFlights(date: string, profile: DatasetProfile = 'large'): Flight[] {
  return templatesForProfile(profile).map((t) => buildFlight(t, date));
}
