import { AIRPORTS } from '../airports';
import { FlightTools } from '../flight-tools';
import { allFlights, findFlightById, searchFlightDataset } from '../flights';
import { DATASET_PROFILES, type FlightTemplate } from '../template';
import {
  DATASET_SEED,
  DATASET_VERSION,
  DESTINATIONS,
  allTemplates,
  templatesForProfile,
} from './index';
import { generateRoute } from './generator';
import { ORIGINAL_FLIGHTS } from './original-flights';
import { Rng, hashSeed } from '../../../shared/rng';
import { validateTemplates } from './validate';
import { PROTECTED_DECISIONS } from './guard-fixtures';
import { CONFERENCE_SPEAKER_TURNS } from '../../../scenarios/conference-speaker';
import { CONTROLLED_TURN } from '../../../scenarios/controlled-context';
import { RETENTION_TURNS } from '../../../scenarios/retention';
import { RETENTION_PAIR_A, RETENTION_PAIR_B } from '../../../scenarios/retention-paired';

const DATE = '2027-06-12';

function fingerprint(templates: readonly FlightTemplate[]): string {
  const text = JSON.stringify(templates);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  }
  return hash.toString(16);
}

describe('seeded random numbers', () => {
  it('repeats the same sequence for the same seed', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(
      Array.from({ length: 5 }, () => b.next()),
    );
    expect(new Rng(1).next()).not.toBe(new Rng(2).next());
    expect(hashSeed('a')).toBe(hashSeed('a'));
  });
});

describe('dataset generation', () => {
  it('is reproducible: the same version and seed give identical flights', () => {
    const route = { from: 'GDN', to: 'AMS', count: 20, idPrefix: 'GDN-AMS' };
    expect(generateRoute(route, DATASET_SEED)).toEqual(generateRoute(route, DATASET_SEED));
    expect(generateRoute(route, DATASET_SEED)).not.toEqual(generateRoute(route, DATASET_SEED + 1));
  });

  it('has a stable fingerprint. If this fails, bump DATASET_VERSION and update the value', () => {
    expect(DATASET_VERSION).toBe('3.0.0');
    expect(allTemplates().length).toBe(766);
    expect(fingerprint(allTemplates())).toBe(EXPECTED_FINGERPRINT);
  });

  it('keeps all 16 original flights with their IDs and properties', () => {
    const summary = ORIGINAL_FLIGHTS.map((t) => {
      const f = allFlights(DATE, 'small').find((x) => x.id === `${t.id}-${DATE}`)!;
      return [
        t.id,
        f.cabin,
        f.price,
        [f.origin, ...f.layovers.map((l) => l.airport), f.destination].join('>'),
        f.departure.slice(11),
        f.arrival.slice(11),
      ].join(' ');
    });
    expect(summary).toEqual([
      'F01 economy 189 GDN>BCN 06:05 09:30',
      'F02 economy 259 GDN>BCN 14:20 17:45',
      'F03 economy 247 GDN>CDG>BCN 09:40 18:20',
      'F04 economy 298 GDN>CDG>BCN 13:10 18:30',
      'F05 economy 221 GDN>CDG>BCN 05:50 11:55',
      'F06 economy 96 GDN>CRL>BCN 06:30 22:35',
      'F07 economy 118 GDN>CRL>BCN 10:20 22:35',
      'F08 economy 265 GDN>VIE>BCN 08:50 15:55',
      'F09 economy 240 GDN>VIE>BCN 11:30 20:25',
      'F10 economy 279 GDN>FRA>BCN 10:15 16:50',
      'F11 economy 312 GDN>AMS>BCN 12:05 19:35',
      'F12 business 690 GDN>CDG>BCN 09:40 18:20',
      'F13 business 740 GDN>CDG>BCN 12:30 21:35',
      'F14 business 720 GDN>VIE>BCN 08:50 15:55',
      'F15 business 810 GDN>FRA>BCN 10:15 16:50',
      'F16 business 610 GDN>BCN 14:20 17:45',
    ]);
  });

  it('passes validation: no impossible schedules, duplicate IDs or nonsensical routes', () => {
    expect(validateTemplates(allTemplates())).toEqual([]);
  });

  it('has unique, stable IDs that do not depend on the profile', () => {
    const ids = allTemplates().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const profile of DATASET_PROFILES) {
      for (const t of templatesForProfile(profile)) {
        expect(findFlightById(`${t.id}-${DATE}`, profile)?.id).toBe(`${t.id}-${DATE}`);
      }
    }
  });

  it('has between 500 and 1000 itineraries', () => {
    expect(allTemplates().length).toBeGreaterThanOrEqual(500);
    expect(allTemplates().length).toBeLessThanOrEqual(1000);
  });

  it('covers every required destination from GdaÅ„sk, with return routes', () => {
    const flights = allFlights(DATE, 'large');
    for (const code of DESTINATIONS) {
      expect(flights.some((f) => f.origin === 'GDN' && f.destination === code)).toBe(true);
      expect(flights.some((f) => f.origin === code && f.destination === 'GDN')).toBe(true);
    }
    expect(DESTINATIONS).toHaveLength(15);
  });

  it('includes country information for every airport and varied attributes', () => {
    expect(AIRPORTS.every((a) => /^[A-Z]{2}$/.test(a.countryCode))).toBe(true);
    const flights = allFlights(DATE, 'large');
    expect(new Set(flights.map((f) => f.cabin)).size).toBe(2);
    expect(new Set(flights.map((f) => f.baggage.checked)).size).toBeGreaterThan(2);
    expect(new Set(flights.map((f) => f.stops))).toContain(0);
    expect(new Set(flights.map((f) => f.stops))).toContain(1);
    expect(new Set(flights.map((f) => f.airlines[0])).size).toBeGreaterThan(5);
    expect(flights.every((f) => f.layovers.every((l) => l.countryCode.length === 2))).toBe(true);
  });

  it('has consistent schedules: positive layovers, durations that add up, same-day arrival', () => {
    for (const f of allFlights(DATE, 'large')) {
      expect(f.arrival.slice(0, 10)).toBe(DATE);
      f.layovers.forEach((l) => expect(l.durationMinutes).toBeGreaterThanOrEqual(45));
      const parts =
        f.segments.reduce((sum, s) => sum + s.durationMinutes, 0) +
        f.layovers.reduce((sum, l) => sum + l.durationMinutes, 0);
      expect(f.totalDurationMinutes).toBe(parts);
    }
  });
});

describe('dataset profiles', () => {
  const bcn = (profile: 'small' | 'medium' | 'large') =>
    searchFlightDataset('GDN', 'BCN', DATE, profile);

  it('has 16, about 50 and about 150 GDN-BCN itineraries', () => {
    expect(bcn('small')).toHaveLength(16);
    expect(bcn('medium')).toHaveLength(50);
    expect(bcn('large')).toHaveLength(150);
  });

  it('nests the profiles and keeps the original 16 first and unchanged', () => {
    const small = bcn('small').map((f) => f.id);
    const medium = bcn('medium').map((f) => f.id);
    const large = bcn('large').map((f) => f.id);
    expect(medium.slice(0, 16)).toEqual(small);
    expect(large.filter((id) => medium.includes(id))).toHaveLength(medium.length);
    expect(small).toEqual(
      Array.from({ length: 16 }, (_, i) => `F${String(i + 1).padStart(2, '0')}-${DATE}`),
    );
  });

  it('does not change other routes between profiles', () => {
    const route = (p: 'small' | 'large') =>
      searchFlightDataset('GDN', 'AMS', DATE, p).map((f) => f.id);
    expect(route('small')).toEqual(route('large'));
  });

  it('makes the search tool return every itinerary of the selected profile', () => {
    for (const [profile, count] of [
      ['small', 16],
      ['medium', 50],
      ['large', 150],
    ] as const) {
      const result = new FlightTools(profile).execute('searchFlights', {
        origin: 'GDN',
        destination: 'BCN',
        date: DATE,
      });
      expect(result['count']).toBe(count);
      expect((result['flights'] as unknown[]).length).toBe(count);
    }
  });

  it('only accepts flights of the selected profile', () => {
    const large = searchFlightDataset('GDN', 'BCN', DATE, 'large').at(-1)!;
    expect(new FlightTools('small').execute('selectFlight', { flightId: large.id })).toHaveProperty(
      'error',
    );
    expect(new FlightTools('large').execute('selectFlight', { flightId: large.id })).toHaveProperty(
      'selected',
      true,
    );
  });
});

const EXPECTED_FINGERPRINT = '8d89c99a';
/** Fingerprint of everything that is not a medium or large GDN-BCN extra. Unchanged since dataset 2.0.0. */
const BASE_AND_OTHER_ROUTES_FINGERPRINT = '895ccba3';

describe('guard fixtures and dataset independence', () => {
  it('the frozen guard decisions equal the scored GDN to BCN turns of the scenarios that they protect', () => {
    const scenarioTurns = [
      ...CONFERENCE_SPEAKER_TURNS,
      CONTROLLED_TURN,
      ...RETENTION_TURNS,
      ...[RETENTION_PAIR_A, RETENTION_PAIR_B].flatMap((p) => p.build('short').turns),
    ].filter(
      (turn) =>
        turn.scored &&
        turn.expectedConstraints.origin === 'GDN' &&
        turn.expectedConstraints.destination === 'BCN',
    );
    const fixture = PROTECTED_DECISIONS.map((d) => ({
      id: d.id,
      objective: d.objective,
      constraints: d.constraints,
    }));
    const live = scenarioTurns.map((turn) => ({
      id: turn.id,
      objective: turn.objective,
      constraints: turn.expectedConstraints,
    }));
    // If this fails, a scenario changed. Decide on purpose: bump DATASET_VERSION and regenerate the
    // guard fixtures, or revert the scenario change. The dataset itself never reads the scenarios.
    expect(JSON.parse(JSON.stringify(fixture))).toEqual(JSON.parse(JSON.stringify(live)));
  });

  it('the base flights and every other route do not depend on the guard', () => {
    const rest = allTemplates().filter((t) => !/^GDN-BCN-(M|L|X)/.test(t.id));
    expect(rest.length).toBe(766 - 134);
    expect(fingerprint(rest)).toBe(BASE_AND_OTHER_ROUTES_FINGERPRINT);
  });
});
