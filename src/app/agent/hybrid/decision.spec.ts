import { FlightTools } from '../flights/flight-tools';
import { EMPTY_TRAVEL_STATE } from '../strategies/structured-state';
import { decide } from './decision';
import type { HybridOutcome, HybridRequirements } from './types';

const requirements = (over: Partial<HybridRequirements> = {}): HybridRequirements => ({
  ...EMPTY_TRAVEL_STATE,
  origin: 'GDN',
  destination: 'BCN',
  date: '2027-06-12',
  optimizationObjective: 'cheapest',
  selectionRequested: true,
  currentSearchOnly: [],
  ...over,
});

/** Tools whose answers a test controls. Everything else is the real implementation. */
class ScriptedTools extends FlightTools {
  constructor(private readonly override: Record<string, Record<string, unknown>>) {
    super('small');
  }
  override execute(name: string, args: unknown): Record<string, unknown> {
    return this.override[name] ?? super.execute(name, args);
  }
}

describe('hybrid decision outcomes are distinct', () => {
  it('selected', () => {
    const decision = decide(requirements(), new FlightTools('small'));
    expect(decision).toMatchObject({ outcome: 'selected', detail: null });
    expect(decision.flight).not.toBeNull();
  });
  it('not-requested: nothing is searched', () => {
    const decision = decide(requirements({ selectionRequested: false }), new FlightTools('small'));
    expect(decision).toMatchObject({ outcome: 'not-requested', candidatesRetrieved: null });
    expect(decision.executions).toEqual([]);
  });
  it('no-eligible-candidate: the search ran, flights were found, none satisfies the requirements', () => {
    const decision = decide(requirements({ maximumPrice: 1 }), new FlightTools('small'));
    expect(decision).toMatchObject({
      outcome: 'no-eligible-candidate',
      eligibleCandidates: 0,
      detail: null,
    });
    expect(decision.candidatesRetrieved).toBeGreaterThan(0);
    expect(decision.executions.map((e) => e.name)).toEqual(['searchFlights']);
  });
  it('no-eligible-candidate also covers a search that genuinely returned no flights', () => {
    const decision = decide(
      requirements(),
      new ScriptedTools({ searchFlights: { count: 0, flights: [] } }),
    );
    expect(decision).toMatchObject({ outcome: 'no-eligible-candidate', candidatesRetrieved: 0 });
  });
  it('incomplete-route: lists the missing fields and searches nothing', () => {
    const decision = decide(requirements({ origin: null, date: null }), new FlightTools('small'));
    expect(decision).toMatchObject({
      outcome: 'incomplete-route',
      candidatesRetrieved: null,
      detail: { kind: 'incomplete-route', missing: ['origin', 'date'] },
    });
    expect(decision.executions).toEqual([]);
  });
  it('unknown-airport: names the field and the value and searches nothing', () => {
    const decision = decide(requirements({ destination: 'Atlantis' }), new FlightTools('small'));
    expect(decision).toMatchObject({
      outcome: 'unknown-airport',
      detail: { kind: 'unknown-airport', field: 'destination', value: 'Atlantis' },
    });
    expect(decision.executions).toEqual([]);
  });
  it('search-error: the tool failed, so no requirement was applied to any flight', () => {
    const decision = decide(
      requirements(),
      new ScriptedTools({ searchFlights: { error: 'Invalid date.' } }),
    );
    expect(decision).toMatchObject({
      outcome: 'search-error',
      candidatesRetrieved: 0,
      eligibleCandidates: null,
      detail: { kind: 'search-error', error: 'Invalid date.' },
    });
  });
  it('selection-rejected: an eligible flight rejected by the tool is not "no eligible flight"', () => {
    const decision = decide(
      requirements(),
      new ScriptedTools({ selectFlight: { error: 'Unknown flight.' } }),
    );
    expect(decision.outcome).toBe('selection-rejected');
    expect(decision.eligibleCandidates).toBeGreaterThan(0);
    expect(decision.flight).toBeNull();
    expect(decision.detail).toMatchObject({ kind: 'selection-rejected', error: 'Unknown flight.' });
    expect(decision.reply).toMatch(/selection was rejected/);
    expect(decision.executions.map((e) => e.name)).toEqual(['searchFlights', 'selectFlight']);
  });
  it('uses no two outcome names for different situations', () => {
    const outcomes: HybridOutcome[] = [
      decide(requirements(), new FlightTools('small')).outcome,
      decide(requirements({ maximumPrice: 1 }), new FlightTools('small')).outcome,
      decide(requirements({ origin: null }), new FlightTools('small')).outcome,
      decide(requirements({ origin: 'Atlantis' }), new FlightTools('small')).outcome,
      decide(requirements(), new ScriptedTools({ searchFlights: { error: 'x' } })).outcome,
      decide(requirements(), new ScriptedTools({ selectFlight: { error: 'x' } })).outcome,
      decide(requirements({ selectionRequested: false }), new FlightTools('small')).outcome,
    ];
    expect(new Set(outcomes).size).toBe(outcomes.length);
  });
});
