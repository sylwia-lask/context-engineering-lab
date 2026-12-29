import { distanceKm } from '../airports';
import {
  BUSINESS_BAGS,
  CARRY_ON_ONLY,
  ONE_BAG,
  TWO_BAGS,
  minutesOf,
  seg,
  timeOf,
  type Baggage,
  type FlightTemplate,
  type ProfileTier,
  type SegmentTemplate,
} from '../template';
import { Rng, hashSeed } from '../../../shared/rng';

/** Fictional airlines and the two-letter prefix of their flight numbers. */
const AIRLINES: readonly (readonly [string, string])[] = [
  ['Baltic Wing', 'BW'],
  ['SkyNorth', 'SN'],
  ['EuroHop', 'EH'],
  ['Danube Air', 'DA'],
  ['Pyrenees Air', 'PY'],
  ['Alpine Jet', 'AJ'],
  ['Nordic Arrow', 'NA'],
  ['Lagoon Airways', 'LA'],
];

/** Airports the generator may use as connection points. */
const HUBS = ['FRA', 'MUC', 'AMS', 'CDG', 'VIE', 'ZRH', 'CPH', 'WAW', 'BRU', 'CRL', 'BER'];

const MIN_LEG_KM = 250;

/** The latest arrival the generator allows. Keeps every itinerary inside one calendar day. */
const LATEST_ARRIVAL = 23 * 60 + 50;

export interface RouteSpec {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  /** Prefix for template IDs, e.g. "GDN-AMS" gives "GDN-AMS-001". */
  readonly idPrefix: string;
  /** Number of the first generated ID. Lets a second batch continue a first one. */
  readonly firstNumber?: number;
  /** Share of direct itineraries. Defaults to 0.4. */
  readonly directShare?: number;
  readonly tier?: ProfileTier;
}

/** Flight time of one leg in minutes, derived from the distance and a little random variation. */
function legMinutes(from: string, to: string, rng: Rng): number {
  const base = 25 + Math.round(distanceKm(from, to) / 13.3);
  return Math.max(60, Math.round((base + rng.int(-8, 12)) / 5) * 5);
}

function layoverMinutes(rng: Rng): number {
  const band = rng.pickWeighted([
    [[50, 90], 20],
    [[90, 180], 40],
    [[180, 300], 25],
    [[300, 540], 15],
  ] as const);
  return rng.step(band[0], band[1], 5);
}

function pickHub(from: string, to: string, rng: Rng): string {
  const direct = distanceKm(from, to);
  for (const maxDetour of [1.45, 1.8, 3]) {
    const hubs = HUBS.filter(
      (hub) =>
        hub !== from &&
        hub !== to &&
        // A connection needs two real flights, not a 50 km hop to a neighbouring airport.
        distanceKm(from, hub) >= MIN_LEG_KM &&
        distanceKm(hub, to) >= MIN_LEG_KM &&
        distanceKm(from, hub) + distanceKm(hub, to) <= direct * maxDetour,
    );
    if (hubs.length > 0) {
      return rng.pick(hubs);
    }
  }
  throw new Error(`No sensible connection point between ${from} and ${to}`);
}

function economyBaggage(rng: Rng): Baggage {
  const roll = rng.next();
  if (roll < 0.35) {
    return rng.chance(0.3) ? { carryOn: '1 x 10 kg', checked: 'not included' } : CARRY_ON_ONLY;
  }
  return roll < 0.85 ? ONE_BAG : TWO_BAGS;
}

function nextFlightNumber(prefix: string, rng: Rng): string {
  return `${prefix}${rng.int(100, 899)}`;
}

/**
 * Generates fictional itineraries for one route. The result depends only on the spec and the seed.
 * Every itinerary stays inside one day, has layovers of at least 50 minutes and uses a sensible hub.
 */
export function generateRoute(
  spec: RouteSpec,
  seed: number,
  accept: (template: FlightTemplate) => boolean = () => true,
): FlightTemplate[] {
  const rng = new Rng(hashSeed(`${seed}:${spec.idPrefix}:${spec.firstNumber ?? 1}`));
  const distance = distanceKm(spec.from, spec.to);
  const flights: FlightTemplate[] = [];
  for (let n = 0; n < spec.count; n++) {
    flights.push(generateOne(spec, rng, distance, (spec.firstNumber ?? 1) + n, accept));
  }
  return flights;
}

function generateOne(
  spec: RouteSpec,
  rng: Rng,
  distance: number,
  number: number,
  accept: (template: FlightTemplate) => boolean,
): FlightTemplate {
  for (let attempt = 0; attempt < 5000; attempt++) {
    // Everything is drawn inside the loop, so a rejected candidate is replaced by a different kind.
    const direct = rng.chance(spec.directShare ?? 0.4);
    const business = rng.chance(0.18);
    const [airline, prefix] = rng.pick(AIRLINES);
    const departure = rng.step(5 * 60, 20 * 60 + 30, 5);
    let segments: SegmentTemplate[];
    let layover = 0;
    if (direct) {
      segments = [
        seg(
          nextFlightNumber(prefix, rng),
          airline,
          spec.from,
          timeOf(departure),
          spec.to,
          timeOf(departure + legMinutes(spec.from, spec.to, rng)),
        ),
      ];
    } else {
      const hub = pickHub(spec.from, spec.to, rng);
      layover = layoverMinutes(rng);
      const firstArrival = departure + legMinutes(spec.from, hub, rng);
      const secondDeparture = firstArrival + layover;
      const [secondAirline, secondPrefix] = rng.chance(0.7)
        ? [airline, prefix]
        : rng.pick(AIRLINES);
      segments = [
        seg(
          nextFlightNumber(prefix, rng),
          airline,
          spec.from,
          timeOf(departure),
          hub,
          timeOf(firstArrival),
        ),
        seg(
          nextFlightNumber(secondPrefix, rng),
          secondAirline,
          hub,
          timeOf(secondDeparture),
          spec.to,
          timeOf(secondDeparture + legMinutes(hub, spec.to, rng)),
        ),
      ];
    }
    const last = segments[segments.length - 1];
    if (minutesOf(last.arrives) > LATEST_ARRIVAL) {
      continue; // would run into the night. Draw new times.
    }
    const baggage = business ? BUSINESS_BAGS : economyBaggage(rng);
    const template: FlightTemplate = {
      id: `${spec.idPrefix}-${String(number).padStart(3, '0')}`,
      cabin: business ? 'business' : 'economy',
      price: price(distance, direct, layover, business, baggage, rng),
      baggage,
      segments,
      ...(spec.tier && spec.tier !== 'base' && { tier: spec.tier }),
    };
    if (accept(template)) {
      return template;
    }
  }
  throw new Error(`Could not generate a valid itinerary for ${spec.idPrefix}`);
}

function price(
  distance: number,
  direct: boolean,
  layover: number,
  business: boolean,
  baggage: Baggage,
  rng: Rng,
): number {
  let value = 30 + distance * 0.085;
  value *= 0.75 + rng.next() * 0.5; // up to 25% either way
  if (!direct) {
    value *= 0.88;
  }
  if (layover >= 300) {
    value *= 0.92;
  }
  if (baggage.checked === 'not included') {
    value *= 0.86;
  }
  if (business) {
    value *= 2.6 + rng.next() * 0.8;
  }
  return Math.max(business ? 190 : 59, Math.round(value));
}
