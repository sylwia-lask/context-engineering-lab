import { expectedFlights } from '../../evaluation/engine';
import type { FlightConstraints, OptimizationObjective } from '../../evaluation/types';
import { SCENARIOS } from '../../scenarios';
import { SCENARIO_LENGTHS } from '../../scenarios/types';
import { Rng } from '../../shared/rng';
import { searchFlightDataset, type Flight } from '../flights/flights';
import { DATASET_PROFILES } from '../flights/template';
import { EMPTY_TRAVEL_STATE, type TravelState } from '../strategies/structured-state';
import { DEFAULT_OBJECTIVE, rank, solve, violations } from './solver';

/** Hand-built flights: the expected answers below are worked out by hand, not by any app code. */
function flight(over: {
  id: string;
  dep: string;
  arr: string;
  price: number;
  cabin?: 'economy' | 'business';
  airlines?: string[];
  layovers?: { airport: string; countryCode: string; minutes: number }[];
  checked?: boolean;
  duration?: number;
}): Flight {
  const layovers = (over.layovers ?? []).map((l) => ({
    airport: l.airport,
    countryCode: l.countryCode,
    durationMinutes: l.minutes,
  }));
  const [dh, dm] = over.dep.split(':').map(Number);
  const [ah, am] = over.arr.split(':').map(Number);
  return {
    id: over.id,
    origin: 'GDN',
    originCountryCode: 'PL',
    destination: 'BCN',
    destinationCountryCode: 'ES',
    departure: `2027-06-12T${over.dep}`,
    arrival: `2027-06-12T${over.arr}`,
    totalDurationMinutes: over.duration ?? ah * 60 + am - (dh * 60 + dm),
    stops: layovers.length,
    layovers,
    airlines: over.airlines ?? ['Alpha Air'],
    segments: [],
    price: over.price,
    currency: 'EUR',
    cabin: over.cabin ?? 'economy',
    baggage: { carryOn: '1 x 8 kg', checked: over.checked ? '1 x 23 kg' : 'not included' },
  };
}

const state = (over: Partial<TravelState> = {}): TravelState => ({
  ...EMPTY_TRAVEL_STATE,
  origin: 'GDN',
  destination: 'BCN',
  date: '2027-06-12',
  ...over,
});

const pick = (s: TravelState, flights: Flight[]) => solve(s, flights).selected?.id ?? null;

describe('the deterministic solver: every supported constraint', () => {
  const direct = flight({ id: 'DIRECT', dep: '10:00', arr: '13:00', price: 300, checked: true });
  const viaParis = flight({
    id: 'PARIS',
    dep: '07:30',
    arr: '16:00',
    price: 200,
    airlines: ['Beta Air'],
    layovers: [{ airport: 'CDG', countryCode: 'FR', minutes: 120 }],
  });
  const viaVienna = flight({
    id: 'VIENNA',
    dep: '12:00',
    arr: '20:30',
    price: 250,
    checked: true,
    airlines: ['Alpha Air', 'Gamma Air'],
    layovers: [{ airport: 'VIE', countryCode: 'AT', minutes: 300 }],
  });
  const business = flight({
    id: 'BUSINESS',
    dep: '09:00',
    arr: '12:00',
    price: 700,
    cabin: 'business',
    checked: true,
  });
  const twoStops = flight({
    id: 'TWOSTOPS',
    dep: '06:00',
    arr: '21:00',
    price: 100,
    layovers: [
      { airport: 'FRA', countryCode: 'DE', minutes: 60 },
      { airport: 'AMS', countryCode: 'NL', minutes: 200 },
    ],
  });
  const all = [direct, viaParis, viaVienna, business, twoStops];

  it('earliest and latest departure and latest arrival', () => {
    expect(
      pick(state({ earliestDeparture: '09:00', optimizationObjective: 'cheapest' }), all),
    ).toBe('VIENNA');
    expect(pick(state({ latestDeparture: '07:30', optimizationObjective: 'cheapest' }), all)).toBe(
      'TWOSTOPS',
    );
    expect(pick(state({ latestArrival: '13:00', optimizationObjective: 'cheapest' }), all)).toBe(
      'DIRECT',
    );
    // The boundary is inclusive.
    expect(
      violations(viaParis, state({ earliestDeparture: '07:30', latestDeparture: '07:30' })),
    ).toEqual([]);
  });

  it('maximum price and cabin class', () => {
    expect(pick(state({ maximumPrice: 250, optimizationObjective: 'shortest' }), all)).toBe(
      'PARIS',
    );
    expect(pick(state({ maximumPrice: 199 }), [viaParis])).toBeNull();
    expect(pick(state({ cabinClass: 'business', optimizationObjective: 'cheapest' }), all)).toBe(
      'BUSINESS',
    );
    expect(pick(state({ cabinClass: 'economy', optimizationObjective: 'shortest' }), all)).toBe(
      'DIRECT',
    );
  });

  it('required layover airport, excluded airports, countries and airlines', () => {
    expect(
      pick(state({ requiredLayoverAirport: 'VIE', optimizationObjective: 'cheapest' }), all),
    ).toBe('VIENNA');
    // Cities are understood too.
    expect(
      pick(state({ requiredLayoverAirport: 'Vienna', optimizationObjective: 'cheapest' }), all),
    ).toBe('VIENNA');
    expect(
      pick(state({ excludedAirports: ['CDG', 'FRA'], optimizationObjective: 'cheapest' }), all),
    ).toBe('VIENNA');
    expect(
      pick(state({ excludedCountries: ['FR', 'DE'], optimizationObjective: 'cheapest' }), all),
    ).toBe('VIENNA');
    expect(
      pick(state({ excludedCountries: ['France'], optimizationObjective: 'cheapest' }), all),
    ).toBe('TWOSTOPS');
    expect(
      pick(state({ excludedAirlines: ['beta air'], optimizationObjective: 'cheapest' }), all),
    ).toBe('TWOSTOPS');
    expect(
      pick(state({ excludedAirlines: ['Gamma Air'], optimizationObjective: 'cheapest' }), all),
    ).toBe('TWOSTOPS');
    // A country exclusion concerns layovers, not the destination.
    expect(pick(state({ excludedCountries: ['ES'] }), [direct])).toBe('DIRECT');
  });

  it('minimum and maximum layover, with the layover at the required airport deciding', () => {
    const s = (over: Partial<TravelState>) => state({ optimizationObjective: 'cheapest', ...over });
    expect(pick(s({ minimumLayoverMinutes: 240 }), all)).toBe('VIENNA');
    // A direct flight has no layover: it fails a minimum and passes a maximum.
    expect(pick(s({ minimumLayoverMinutes: 1 }), [direct])).toBeNull();
    expect(pick(s({ maximumLayoverMinutes: 60 }), [direct])).toBe('DIRECT');
    expect(pick(s({ maximumLayoverMinutes: 130 }), all)).toBe('PARIS');
    // The limit applies to every layover: TWOSTOPS has a 200 minute layover.
    expect(violations(twoStops, s({ maximumLayoverMinutes: 130 }))).toEqual([
      'maximumLayoverMinutes',
    ]);
    // With a required airport, only the layover there counts.
    expect(
      violations(twoStops, s({ requiredLayoverAirport: 'FRA', maximumLayoverMinutes: 130 })),
    ).toEqual([]);
    expect(
      violations(twoStops, s({ requiredLayoverAirport: 'AMS', maximumLayoverMinutes: 130 })),
    ).toEqual(['maximumLayoverMinutes']);
  });

  it('maximum stops, direct only and checked baggage', () => {
    expect(pick(state({ maximumStops: 1, optimizationObjective: 'cheapest' }), all)).toBe('PARIS');
    expect(pick(state({ maximumStops: 0, optimizationObjective: 'cheapest' }), all)).toBe('DIRECT');
    expect(pick(state({ directOnly: true, optimizationObjective: 'cheapest' }), all)).toBe(
      'DIRECT',
    );
    // directOnly false is "no requirement", not "no direct flights".
    expect(pick(state({ directOnly: false, optimizationObjective: 'cheapest' }), all)).toBe(
      'TWOSTOPS',
    );
    expect(
      pick(state({ checkedBaggageRequired: true, optimizationObjective: 'cheapest' }), all),
    ).toBe('VIENNA');
    expect(
      pick(state({ checkedBaggageRequired: false, optimizationObjective: 'cheapest' }), all),
    ).toBe('TWOSTOPS');
  });

  it('combines every constraint, and never relaxes one when nothing is eligible', () => {
    const none = state({ cabinClass: 'business', maximumPrice: 500 });
    const result = solve(none, all);
    expect(result.selected).toBeNull();
    expect(result.outcome).toBe('no-eligible');
    expect(result.eligible).toBe(0);
    expect(result.violations['maximumPrice']).toBeGreaterThan(0);
    expect(result.explanation).toContain('no requirement was relaxed');
    expect(solve(state(), [])).toMatchObject({ outcome: 'no-eligible', considered: 0 });
  });
});

describe('the deterministic solver: objectives and ties', () => {
  const a = flight({
    id: 'A',
    dep: '08:00',
    arr: '12:00',
    price: 200,
    layovers: [{ airport: 'CDG', countryCode: 'FR', minutes: 90 }],
  });
  const b = flight({
    id: 'B',
    dep: '15:00',
    arr: '17:00',
    price: 300,
    layovers: [{ airport: 'VIE', countryCode: 'AT', minutes: 240 }],
  });
  const c = flight({ id: 'C', dep: '11:00', arr: '17:00', price: 250 });
  const all = [a, b, c];

  it('ranks by each objective', () => {
    expect(pick(state({ optimizationObjective: 'cheapest' }), all)).toBe('A');
    expect(pick(state({ optimizationObjective: 'shortest' }), all)).toBe('B'); // 120 min
    expect(pick(state({ optimizationObjective: 'latest-departure' }), all)).toBe('B');
    expect(pick(state({ optimizationObjective: 'longest-layover' }), all)).toBe('B'); // 240 min
    // Without an objective the documented default applies, and the result says so.
    const defaulted = solve(state(), all);
    expect(defaulted.objective).toBe(DEFAULT_OBJECTIVE);
    expect(defaulted.objectiveDefaulted).toBe(true);
    expect(solve(state({ optimizationObjective: 'shortest' }), all).objectiveDefaulted).toBe(false);
  });

  it('longest layover uses the layover at the required airport', () => {
    const x = flight({
      id: 'X',
      dep: '08:00',
      arr: '20:00',
      price: 100,
      layovers: [
        { airport: 'FRA', countryCode: 'DE', minutes: 200 },
        { airport: 'CDG', countryCode: 'FR', minutes: 50 },
      ],
    });
    const y = flight({
      id: 'Y',
      dep: '08:00',
      arr: '20:00',
      price: 100,
      layovers: [{ airport: 'CDG', countryCode: 'FR', minutes: 120 }],
    });
    expect(
      pick(state({ optimizationObjective: 'longest-layover', requiredLayoverAirport: 'CDG' }), [
        x,
        y,
      ]),
    ).toBe('Y');
    expect(pick(state({ optimizationObjective: 'longest-layover' }), [x, y])).toBe('X');
  });

  it('breaks ties by price, then duration, then flight ID, whatever the search order', () => {
    const s = state({ optimizationObjective: 'latest-departure' });
    const t1 = flight({ id: 'Z-late', dep: '14:00', arr: '17:00', price: 200 });
    const t2 = flight({ id: 'M-late', dep: '14:00', arr: '17:00', price: 200 });
    const t3 = flight({ id: 'A-late-expensive', dep: '14:00', arr: '17:00', price: 210 });
    const t4 = flight({ id: 'B-late-long', dep: '14:00', arr: '18:00', price: 200 });
    const set = [t1, t2, t3, t4];
    const rng = new Rng(3);
    const chosen = new Set<string | null>();
    for (let i = 0; i < 50; i++) {
      const shuffled = [...set];
      for (let j = shuffled.length - 1; j > 0; j--) {
        const k = rng.int(0, j);
        [shuffled[j], shuffled[k]] = [shuffled[k], shuffled[j]];
      }
      chosen.add(pick(s, shuffled));
    }
    expect([...chosen]).toEqual(['M-late']);
    expect([...set].sort(rank('latest-departure', null)).map((f) => f.id)).toEqual([
      'M-late',
      'Z-late',
      'B-late-long',
      'A-late-expensive',
    ]);
  });

  it('is a total order: different flights never compare as equal', () => {
    const twins = [
      flight({ id: 'P', dep: '08:00', arr: '10:00', price: 100 }),
      flight({ id: 'Q', dep: '08:00', arr: '10:00', price: 100 }),
    ];
    for (const objective of [
      'cheapest',
      'shortest',
      'latest-departure',
      'longest-layover',
    ] as const) {
      expect(rank(objective, null)(twins[0], twins[1])).not.toBe(0);
    }
  });

  it('uses only what it is given: the candidates, not the dataset', () => {
    // A flight that the search did not return can never be selected.
    expect(pick(state({ optimizationObjective: 'cheapest' }), [b])).toBe('B');
  });
});

describe('the solver against the real dataset, independently judged', () => {
  /** What a model that extracted the requirements perfectly would return for a turn. */
  const perfectState = (turn: {
    expectedConstraints: FlightConstraints;
    objective: OptimizationObjective;
  }): TravelState => {
    const c = turn.expectedConstraints;
    return {
      ...EMPTY_TRAVEL_STATE,
      origin: c.origin ?? null,
      destination: c.destination ?? null,
      date: c.date ?? null,
      cabinClass: c.cabinClass ?? null,
      earliestDeparture: c.earliestDeparture ?? null,
      latestDeparture: c.latestDeparture ?? null,
      latestArrival: c.latestArrival ?? null,
      maximumPrice: c.maximumPrice ?? null,
      requiredLayoverAirport: c.requiredLayoverAirport ?? null,
      minimumLayoverMinutes: c.minimumLayoverMinutes ?? null,
      maximumLayoverMinutes: c.maximumLayoverMinutes ?? null,
      maximumStops: c.maximumStops ?? null,
      directOnly: c.directOnly ?? null,
      checkedBaggageRequired: c.checkedBaggageRequired ?? null,
      excludedAirports: [...(c.excludedAirports ?? [])],
      excludedCountries: [...(c.excludedCountries ?? [])],
      excludedAirlines: [...(c.excludedAirlines ?? [])],
      optimizationObjective: turn.objective,
    };
  };

  for (const profile of DATASET_PROFILES) {
    it(`selects an optimal flight for every scored decision of every scenario (${profile} dataset)`, () => {
      let checked = 0;
      for (const scenario of SCENARIOS) {
        for (const length of SCENARIO_LENGTHS) {
          for (const turn of scenario.build(length).turns) {
            if (!turn.scored) {
              continue;
            }
            const c = turn.expectedConstraints;
            const candidates = searchFlightDataset(c.origin!, c.destination!, c.date!, profile);
            const expected = expectedFlights(turn, candidates).map((f) => f.id);
            const result = solve(perfectState(turn), candidates);
            if (turn.expectsNoFlight) {
              expect(result.selected).toBeNull();
            } else {
              expect(expected, `${scenario.id}/${length}/${turn.id}`).toContain(
                result.selected?.id,
              );
            }
            // The answer never depends on the order of the search results.
            const reversed = solve(perfectState(turn), [...candidates].reverse());
            expect(reversed.selected?.id).toBe(result.selected?.id);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(80);
    });
  }
});
