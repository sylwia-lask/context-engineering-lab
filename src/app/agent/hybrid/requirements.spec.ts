import { EMPTY_TRAVEL_STATE } from '../strategies/structured-state';
import { StrategyOutputError } from '../strategies/strategy';
import {
  HYBRID_COMMON_RULES,
  HYBRID_FULL_HISTORY_INSTRUCTION,
  HYBRID_INCREMENTAL_INSTRUCTION,
  HYBRID_REQUIREMENTS_SCHEMA,
  carryForward,
  parseHybridRequirements,
  stateOf,
} from './requirements';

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
  currentSearchOnly: [],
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

describe('the scope of a requirement', () => {
  it('validates currentSearchOnly strictly: required, a list of known field names', () => {
    const ok = parseHybridRequirements(
      JSON.stringify({ ...valid, currentSearchOnly: ['latestArrival', 'latestArrival'] }),
    );
    expect(ok.currentSearchOnly).toEqual(['latestArrival']);
    const { currentSearchOnly, ...without } = valid;
    void currentSearchOnly;
    for (const value of [
      without,
      { ...valid, currentSearchOnly: 'latestArrival' },
      { ...valid, currentSearchOnly: ['nonsense'] },
      { ...valid, currentSearchOnly: [1] },
    ]) {
      expect(() => parseHybridRequirements(JSON.stringify(value))).toThrow(StrategyOutputError);
    }
  });
  it('declares currentSearchOnly as a required array restricted to the state fields', () => {
    const schema = HYBRID_REQUIREMENTS_SCHEMA as {
      required: string[];
      properties: Record<string, { items: { enum: string[] } }>;
    };
    expect(schema.required).toContain('currentSearchOnly');
    expect(schema.properties['currentSearchOnly'].items.enum).toEqual(
      Object.keys(EMPTY_TRAVEL_STATE),
    );
  });
  it('no longer says that a temporary requirement always stays active until it is lifted', () => {
    for (const text of [
      HYBRID_COMMON_RULES,
      HYBRID_INCREMENTAL_INSTRUCTION,
      HYBRID_FULL_HISTORY_INSTRUCTION,
    ]) {
      expect(text).not.toContain('calls temporary stays active until the user lifts it');
      expect(text).toContain('Persistent');
      expect(text).toContain('Limited to the current search');
      expect(text).toContain('Active until revoked');
      expect(text).toContain('tolerance');
    }
  });
  it('tells each architecture only what applies to it', () => {
    expect(HYBRID_INCREMENTAL_INSTRUCTION).toContain('the application ends it after the search');
    expect(HYBRID_FULL_HISTORY_INSTRUCTION).not.toContain('the application ends it');
    expect(HYBRID_FULL_HISTORY_INSTRUCTION).toContain('A search took place when');
    expect(HYBRID_INCREMENTAL_INSTRUCTION).not.toContain('A search took place when');
  });
  describe('carryForward (Architecture G)', () => {
    const none = { ...EMPTY_TRAVEL_STATE };
    const req = (over: Record<string, unknown>) =>
      parseHybridRequirements(JSON.stringify({ ...valid, ...over }));
    it('ends a limited requirement once a search applied it, and restores the earlier value', () => {
      const previous = { ...none, latestArrival: '20:00' };
      const result = carryForward(
        previous,
        {},
        req({ latestArrival: '17:00', currentSearchOnly: ['latestArrival'] }),
        true,
      );
      expect(result.state.latestArrival).toBe('20:00');
      expect(result.expired).toEqual(['latestArrival']);
      expect(result.pending).toEqual({});
    });
    it('keeps it pending while no search has applied it', () => {
      const result = carryForward(
        none,
        {},
        req({ latestArrival: '17:00', currentSearchOnly: ['latestArrival'] }),
        false,
      );
      expect(result.state.latestArrival).toBe('17:00');
      expect(result.pending).toEqual({ latestArrival: null });
      expect(result.expired).toEqual([]);
    });
    it('treats a changed, unflagged value as a replacement or a cancellation', () => {
      const pending = { latestArrival: null };
      const previous = { ...none, latestArrival: '17:00' };
      expect(
        carryForward(previous, pending, req({ latestArrival: '19:00' }), true).state.latestArrival,
      ).toBe('19:00');
      expect(
        carryForward(previous, pending, req({ latestArrival: null }), true).state.latestArrival,
      ).toBeNull();
      expect(
        carryForward(previous, pending, req({ latestArrival: '19:00' }), false).pending,
      ).toEqual({});
    });
    it('keeps the first restore value when the same field is limited again', () => {
      const previous = { ...none, latestArrival: '17:00' };
      const result = carryForward(
        previous,
        { latestArrival: '20:00' },
        req({ latestArrival: '16:00', currentSearchOnly: ['latestArrival'] }),
        true,
      );
      expect(result.state.latestArrival).toBe('20:00');
    });
    it('restores list fields as lists', () => {
      const previous = { ...none, excludedCountries: ['FR'] };
      const result = carryForward(
        previous,
        {},
        req({ excludedCountries: ['FR', 'DE'], currentSearchOnly: ['excludedCountries'] }),
        true,
      );
      expect(result.state.excludedCountries).toEqual(['FR']);
    });
    it('never carries the per-turn fields', () => {
      const result = carryForward(none, {}, req({}), true);
      expect(result.state).not.toHaveProperty('currentSearchOnly');
      expect(result.state).not.toHaveProperty('selectionRequested');
    });
  });
});
