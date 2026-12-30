import { EMPTY_TRAVEL_STATE } from '../strategies/structured-state';
import { StrategyOutputError } from '../strategies/strategy';
import { parseHybridRequirements, stateOf } from './requirements';

const valid = {
  ...EMPTY_TRAVEL_STATE,
  origin: 'GDN',
  destination: 'BCN',
  date: '2027-06-12',
  earliestDeparture: '09:00',
  maximumPrice: 250.5,
  maximumStops: 1,
  cabinClass: 'economy',
  checkedBaggageRequired: true,
  excludedCountries: ['FR'],
  optimizationObjective: 'shortest',
  selectionRequested: true,
};

describe('strict validation of the extracted requirements', () => {
  it('accepts a complete, well-formed extraction and trims strings', () => {
    const parsed = parseHybridRequirements(JSON.stringify({ ...valid, origin: ' GDN ' }));
    expect(parsed).toMatchObject({ origin: 'GDN', maximumPrice: 250.5, selectionRequested: true });
  });

  it('rejects anything it would otherwise have to guess', () => {
    const bad: Record<string, unknown>[] = [
      { ...valid, date: '2027-02-30' },
      { ...valid, latestArrival: '24:00' },
      { ...valid, maximumStops: 1.5 },
      { ...valid, maximumPrice: -1 },
      { ...valid, directOnly: 'true' },
      { ...valid, excludedAirlines: [1] },
      { ...valid, excludedAirports: null },
      { ...valid, cabinClass: 'first' },
      { ...valid, origin: '' },
    ];
    for (const value of bad) {
      expect(() => parseHybridRequirements(JSON.stringify(value))).toThrow(StrategyOutputError);
    }
    expect(() => parseHybridRequirements('[]')).toThrow(/not a JSON object/);
    try {
      parseHybridRequirements('nope');
    } catch (error) {
      expect((error as StrategyOutputError).failureKind).toBe('invalid-structured-output');
    }
  });

  it('carries the state forward without the per-turn selection flag', () => {
    const state = stateOf(parseHybridRequirements(JSON.stringify(valid)));
    expect(state).not.toHaveProperty('selectionRequested');
    expect(state.excludedCountries).toEqual(['FR']);
  });
});
