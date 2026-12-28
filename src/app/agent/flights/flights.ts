/**
 * The fictional flight dataset. Every airline, flight number, time and price is made up.
 *
 * The schedule repeats every day and is the same for any date, so results never depend
 * on the clock. A concrete flight ID is the template ID plus the date, e.g. "F03-2026-06-12".
 * All airports in the dataset share the same local time zone, and no flight crosses midnight.
 */

export type Cabin = 'economy' | 'business';

export interface Baggage {
  readonly carryOn: string;
  readonly checked: string;
}

interface SegmentTemplate {
  readonly flightNumber: string;
  readonly airline: string;
  readonly from: string;
  readonly to: string;
  /** Local time, "HH:mm". */
  readonly departs: string;
  readonly arrives: string;
}

interface FlightTemplate {
  readonly id: string;
  readonly cabin: Cabin;
  readonly price: number;
  readonly baggage: Baggage;
  readonly segments: readonly SegmentTemplate[];
}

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
  readonly durationMinutes: number;
}

export interface Flight {
  readonly id: string;
  readonly origin: string;
  readonly destination: string;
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

const CARRY_ON_ONLY: Baggage = { carryOn: '1 x 8 kg', checked: 'not included' };
const ONE_BAG: Baggage = { carryOn: '1 x 8 kg', checked: '1 x 23 kg' };
const BUSINESS_BAGS: Baggage = { carryOn: '2 x 8 kg', checked: '2 x 32 kg' };

const BALTIC_WING = 'Baltic Wing';
const SKY_NORTH = 'SkyNorth';
const EURO_HOP = 'EuroHop';
const DANUBE_AIR = 'Danube Air';
const PYRENEES_AIR = 'Pyrenees Air';

function seg(
  flightNumber: string,
  airline: string,
  from: string,
  departs: string,
  to: string,
  arrives: string,
): SegmentTemplate {
  return { flightNumber, airline, from, to, departs, arrives };
}

// Reused segments, so economy and business flights share the same schedule.
const SN210 = seg('SN210', SKY_NORTH, 'GDN', '09:40', 'CDG', '11:55');
const SN512 = seg('SN512', SKY_NORTH, 'CDG', '16:30', 'BCN', '18:20');
const BW104 = seg('BW104', BALTIC_WING, 'GDN', '14:20', 'BCN', '17:45');
const DA77 = seg('DA77', DANUBE_AIR, 'GDN', '08:50', 'VIE', '10:20');
const DA812 = seg('DA812', DANUBE_AIR, 'VIE', '13:30', 'BCN', '15:55');
const SN330 = seg('SN330', SKY_NORTH, 'GDN', '10:15', 'FRA', '12:00');
const SN771 = seg('SN771', SKY_NORTH, 'FRA', '14:30', 'BCN', '16:50');

const TEMPLATES: readonly FlightTemplate[] = [
  // Economy
  {
    id: 'F01',
    cabin: 'economy',
    price: 189,
    baggage: CARRY_ON_ONLY,
    segments: [seg('BW100', BALTIC_WING, 'GDN', '06:05', 'BCN', '09:30')],
  },
  { id: 'F02', cabin: 'economy', price: 259, baggage: ONE_BAG, segments: [BW104] },
  { id: 'F03', cabin: 'economy', price: 247, baggage: ONE_BAG, segments: [SN210, SN512] },
  {
    id: 'F04',
    cabin: 'economy',
    price: 298,
    baggage: ONE_BAG,
    segments: [
      seg('SN214', SKY_NORTH, 'GDN', '13:10', 'CDG', '15:25'),
      seg('SN518', SKY_NORTH, 'CDG', '16:40', 'BCN', '18:30'),
    ],
  },
  {
    id: 'F05',
    cabin: 'economy',
    price: 221,
    baggage: ONE_BAG,
    segments: [
      seg('SN206', SKY_NORTH, 'GDN', '05:50', 'CDG', '08:05'),
      seg('SN506', SKY_NORTH, 'CDG', '10:05', 'BCN', '11:55'),
    ],
  },
  {
    id: 'F06',
    cabin: 'economy',
    price: 96,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('EH300', EURO_HOP, 'GDN', '06:30', 'CRL', '08:25'),
      seg('EH415', EURO_HOP, 'CRL', '20:30', 'BCN', '22:35'),
    ],
  },
  {
    id: 'F07',
    cabin: 'economy',
    price: 118,
    baggage: CARRY_ON_ONLY,
    segments: [
      seg('EH302', EURO_HOP, 'GDN', '10:20', 'CRL', '12:10'),
      seg('EH415', EURO_HOP, 'CRL', '20:30', 'BCN', '22:35'),
    ],
  },
  { id: 'F08', cabin: 'economy', price: 265, baggage: ONE_BAG, segments: [DA77, DA812] },
  {
    id: 'F09',
    cabin: 'economy',
    price: 240,
    baggage: ONE_BAG,
    segments: [
      seg('DA79', DANUBE_AIR, 'GDN', '11:30', 'VIE', '13:00'),
      seg('DA816', DANUBE_AIR, 'VIE', '18:00', 'BCN', '20:25'),
    ],
  },
  { id: 'F10', cabin: 'economy', price: 279, baggage: ONE_BAG, segments: [SN330, SN771] },
  {
    id: 'F11',
    cabin: 'economy',
    price: 312,
    baggage: ONE_BAG,
    segments: [
      seg('BW220', BALTIC_WING, 'GDN', '12:05', 'AMS', '13:50'),
      seg('PY45', PYRENEES_AIR, 'AMS', '17:15', 'BCN', '19:35'),
    ],
  },
  // Business
  { id: 'F12', cabin: 'business', price: 690, baggage: BUSINESS_BAGS, segments: [SN210, SN512] },
  {
    id: 'F13',
    cabin: 'business',
    price: 740,
    baggage: BUSINESS_BAGS,
    segments: [
      seg('SN212', SKY_NORTH, 'GDN', '12:30', 'CDG', '14:45'),
      seg('SN516', SKY_NORTH, 'CDG', '19:45', 'BCN', '21:35'),
    ],
  },
  { id: 'F14', cabin: 'business', price: 720, baggage: BUSINESS_BAGS, segments: [DA77, DA812] },
  { id: 'F15', cabin: 'business', price: 810, baggage: BUSINESS_BAGS, segments: [SN330, SN771] },
  { id: 'F16', cabin: 'business', price: 610, baggage: BUSINESS_BAGS, segments: [BW104] },
];

const ID_PATTERN = /^(F\d{2})-(\d{4}-\d{2}-\d{2})$/;

export function isValidDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return false;
  }
  const parsed = new Date(`${date}T00:00:00Z`);
  // Rejects both unparsable dates (month 13) and rolled-over ones (February 31).
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date);
}

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function build(template: FlightTemplate, date: string): Flight {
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
    destination: last.to,
    departure: `${date}T${first.departs}`,
    arrival: `${date}T${last.arrives}`,
    totalDurationMinutes: minutesOf(last.arrives) - minutesOf(first.departs),
    stops: segments.length - 1,
    layovers: template.segments.slice(1).map((next, i) => ({
      airport: next.from,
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

/** All flights between two airports (IATA codes) on a date, in a fixed order. */
export function searchFlightDataset(origin: string, destination: string, date: string): Flight[] {
  return TEMPLATES.filter(
    (t) => t.segments[0].from === origin && t.segments[t.segments.length - 1].to === destination,
  ).map((t) => build(t, date));
}

/** Looks up one flight by its unique ID, or undefined if no such flight exists. */
export function findFlightById(flightId: unknown): Flight | undefined {
  const match = typeof flightId === 'string' ? ID_PATTERN.exec(flightId.trim()) : null;
  if (!match || !isValidDate(match[2])) {
    return undefined;
  }
  const template = TEMPLATES.find((t) => t.id === match[1]);
  return template ? build(template, match[2]) : undefined;
}

/** Every flight template on one date. Used by tests and documentation. */
export function allFlights(date: string): Flight[] {
  return TEMPLATES.map((t) => build(t, date));
}
