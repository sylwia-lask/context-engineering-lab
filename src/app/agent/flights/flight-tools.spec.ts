import { findAirport } from './airports';
import { FlightTools } from './flight-tools';
import { allFlights, findFlightById, isValidDate } from './flights';

const DATE = '2026-06-12';

describe('flight dataset', () => {
  const flights = allFlights(DATE);

  it('has unique IDs', () => {
    expect(new Set(flights.map((f) => f.id)).size).toBe(flights.length);
  });

  it('is internally consistent', () => {
    for (const flight of flights) {
      expect(flight.segments.length).toBe(flight.stops + 1);
      expect(flight.segments[0].from).toBe(flight.origin);
      expect(flight.segments.at(-1)!.to).toBe(flight.destination);
      for (const segment of flight.segments) {
        expect(segment.durationMinutes).toBeGreaterThan(0);
      }
      flight.layovers.forEach((layover, i) => {
        expect(layover.airport).toBe(flight.segments[i].to);
        expect(layover.durationMinutes).toBeGreaterThanOrEqual(45);
      });
      const parts =
        flight.segments.reduce((sum, s) => sum + s.durationMinutes, 0) +
        flight.layovers.reduce((sum, l) => sum + l.durationMinutes, 0);
      expect(flight.totalDurationMinutes).toBe(parts);
    }
  });

  it('covers direct and connecting flights, both cabins, and the scenario airports', () => {
    expect(flights.some((f) => f.stops === 0)).toBe(true);
    expect(flights.some((f) => f.stops === 1)).toBe(true);
    expect(new Set(flights.map((f) => f.cabin))).toEqual(new Set(['economy', 'business']));
    const via = new Set(flights.flatMap((f) => f.layovers.map((l) => l.airport)));
    expect(via.has('CDG') && via.has('CRL') && via.has('VIE')).toBe(true);
  });

  it('has a long Paris layover that is not early, in both cabins', () => {
    const lunch = flights.filter(
      (f) =>
        f.layovers[0]?.airport === 'CDG' &&
        f.layovers[0].durationMinutes >= 180 &&
        f.departure.slice(11) >= '09:00',
    );
    expect(lunch.map((f) => f.cabin).sort()).toContain('business');
    expect(lunch.map((f) => f.cabin)).toContain('economy');
  });
});

describe('airport lookup', () => {
  it('accepts codes and city names without diacritics', () => {
    expect(findAirport('gdańsk')?.code).toBe('GDN');
    expect(findAirport('Gdansk')?.code).toBe('GDN');
    expect(findAirport(' bcn ')?.code).toBe('BCN');
    expect(findAirport('Brussels Charleroi')?.code).toBe('CRL');
    expect(findAirport('Atlantis')).toBeUndefined();
  });
});

describe('FlightTools', () => {
  it('declares the three tools with required parameters', () => {
    const tools = new FlightTools();
    expect(tools.declarations.map((d) => d.name)).toEqual([
      'searchFlights',
      'getFlightDetails',
      'selectFlight',
    ]);
  });

  it('searches deterministically', () => {
    const tools = new FlightTools();
    const a = tools.execute('searchFlights', { origin: 'Gdańsk', destination: 'BCN', date: DATE });
    const b = tools.execute('searchFlights', {
      origin: 'GDN',
      destination: 'Barcelona',
      date: DATE,
    });
    expect(a).toEqual(b);
    expect(a['count']).toBe(16);
    expect((a['flights'] as { id: string }[])[0].id).toBe(`F01-${DATE}`);
  });

  it('returns an empty result for a route without flights', () => {
    const result = new FlightTools().execute('searchFlights', {
      origin: 'BCN',
      destination: 'GDN',
      date: DATE,
    });
    expect(result['count']).toBe(0);
    expect(result['note']).toBeDefined();
  });

  it('returns errors instead of throwing for bad input', () => {
    const tools = new FlightTools();
    expect(
      tools.execute('searchFlights', { origin: 'Atlantis', destination: 'BCN', date: DATE })[
        'error'
      ],
    ).toBeDefined();
    expect(
      tools.execute('searchFlights', { origin: 'GDN', destination: 'BCN', date: '2026-02-31' })[
        'error'
      ],
    ).toBeDefined();
    expect(tools.execute('searchFlights', undefined)['error']).toBeDefined();
    expect(tools.execute('getFlightDetails', { flightId: 'nope' })['error']).toBeDefined();
    expect(tools.execute('selectFlight', {})['error']).toBeDefined();
    expect(tools.execute('bookEverything', {})['error']).toBeDefined();
  });

  it('returns segments and baggage in flight details', () => {
    const result = new FlightTools().execute('getFlightDetails', { flightId: `F03-${DATE}` });
    expect((result['segments'] as unknown[]).length).toBe(2);
    expect(result['baggage']).toEqual({ carryOn: '1 x 8 kg', checked: '1 x 23 kg' });
  });

  it('selects a flight by ID and replaces the earlier selection', () => {
    const tools = new FlightTools();
    expect(tools.selectedFlightId).toBeNull();
    tools.execute('selectFlight', { flightId: `F03-${DATE}` });
    expect(tools.selectedFlightId).toBe(`F03-${DATE}`);
    tools.execute('selectFlight', { flightId: `F13-${DATE}` });
    expect(tools.selectedFlightId).toBe(`F13-${DATE}`);
    tools.execute('selectFlight', { flightId: 'F99-2026-06-12' });
    expect(tools.selectedFlightId).toBe(`F13-${DATE}`);
    tools.reset();
    expect(tools.selectedFlightId).toBeNull();
  });
});

describe('flight IDs and dates', () => {
  it('only resolves real flights on real dates', () => {
    expect(findFlightById(`F01-${DATE}`)?.price).toBe(189);
    expect(findFlightById('F01-2026-13-01')).toBeUndefined();
    expect(findFlightById('F77-2026-06-12')).toBeUndefined();
    expect(findFlightById(42)).toBeUndefined();
    expect(isValidDate('2026-06-12')).toBe(true);
    expect(isValidDate('12/06/2026')).toBe(false);
  });
});
