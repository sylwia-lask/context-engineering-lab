/**
 * The dated flight model and the function that builds it from a template.
 * Kept apart from the dataset so the generator and its guard can use it without import cycles.
 */
import { airportByCode } from './airports';
import { minutesOf, type Baggage, type Cabin, type FlightTemplate } from './template';
export interface FlightSegment {
  readonly flightNumber: string;
  readonly airline: string;
  readonly from: string;
  readonly to: string;
  /** Local date and time, "YYYY-MM-DDTHH:mm". */
  readonly departure: string;
  readonly arrival: string;
  readonly durationMinutes: number;
}

export interface Layover {
  readonly airport: string;
  /** ISO country code of the layover airport. */
  readonly countryCode: string;
  readonly durationMinutes: number;
}

export interface Flight {
  readonly id: string;
  readonly origin: string;
  readonly originCountryCode: string;
  readonly destination: string;
  readonly destinationCountryCode: string;
  readonly departure: string;
  readonly arrival: string;
  readonly totalDurationMinutes: number;
  readonly stops: number;
  readonly layovers: readonly Layover[];
  readonly airlines: readonly string[];
  readonly segments: readonly FlightSegment[];
  readonly price: number;
  readonly currency: 'EUR';
  readonly cabin: Cabin;
  readonly baggage: Baggage;
}

export const ID_PATTERN = /^(.+)-(\d{4}-\d{2}-\d{2})$/;

export function isValidDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return false;
  }
  const parsed = new Date(`${date}T00:00:00Z`);
  // Rejects both unparsable dates (month 13) and rolled-over ones (February 31).
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

export function buildFlight(template: FlightTemplate, date: string): Flight {
  const segments = template.segments.map((s): FlightSegment => ({
    flightNumber: s.flightNumber,
    airline: s.airline,
    from: s.from,
    to: s.to,
    departure: `${date}T${s.departs}`,
    arrival: `${date}T${s.arrives}`,
    durationMinutes: minutesOf(s.arrives) - minutesOf(s.departs),
  }));
  const first = template.segments[0];
  const last = template.segments[template.segments.length - 1];
  return {
    id: `${template.id}-${date}`,
    origin: first.from,
    originCountryCode: airportByCode(first.from).countryCode,
    destination: last.to,
    destinationCountryCode: airportByCode(last.to).countryCode,
    departure: `${date}T${first.departs}`,
    arrival: `${date}T${last.arrives}`,
    totalDurationMinutes: minutesOf(last.arrives) - minutesOf(first.departs),
    stops: segments.length - 1,
    layovers: template.segments.slice(1).map((next, i) => ({
      airport: next.from,
      countryCode: airportByCode(next.from).countryCode,
      durationMinutes: minutesOf(next.departs) - minutesOf(template.segments[i].arrives),
    })),
    airlines: [...new Set(template.segments.map((s) => s.airline))],
    segments,
    price: template.price,
    currency: 'EUR',
    cabin: template.cabin,
    baggage: template.baggage,
  };
}
