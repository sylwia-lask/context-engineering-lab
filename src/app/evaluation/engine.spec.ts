import { allFlights, findFlightById, type Flight } from '../agent/flights/flights';
import { eligibleFlights, optimalFlights, violatedConstraints } from './constraints';
import { evaluateTurn, validateTurns, type EvaluableTurn } from './engine';
import { observeSelections } from './selections';
import { compareState } from './state-comparison';
import type { FlightConstraints, TurnObservation } from './types';
import type { RequestRecord } from '../agent/types';

const DATE = '2027-06-12';
const flights = allFlights(DATE, 'small').filter((f) => f.destination === 'BCN');
const dataset = {
  candidates: flights,
  find: (id: string) => findFlightById(id, 'small'),
};
const f = (id: string) => flights.find((x) => x.id === `${id}-${DATE}`) as Flight;
const base: FlightConstraints = { origin: 'GDN', destination: 'BCN', date: DATE };

function turn(
  constraints: FlightConstraints,
  objective: EvaluableTurn['objective'] = 'cheapest',
  extra: Partial<EvaluableTurn> = {},
): EvaluableTurn {
  return {
    id: 't',
    expectedConstraints: { ...base, ...constraints },
    objective,
    scored: true,
    ...extra,
  };
}

const observed = (selections: string[], rejected = 0, ok = true): TurnObservation => ({
  infrastructureOk: ok,
  validSelections: selections,
  rejectedSelections: rejected,
});

describe('constraints', () => {
  const ids = (list: Flight[]) => list.map((x) => x.id.slice(0, 3));

  it('checks time and price limits', () => {
    expect(violatedConstraints(f('F01'), { earliestDeparture: '09:00' })).toEqual([
      'earliestDeparture',
    ]);
    expect(violatedConstraints(f('F02'), { latestDeparture: '14:00' })).toEqual([
      'latestDeparture',
    ]);
    expect(violatedConstraints(f('F07'), { latestArrival: '21:00' })).toEqual(['latestArrival']);
    expect(violatedConstraints(f('F04'), { maximumPrice: 250 })).toEqual(['maximumPrice']);
    expect(
      violatedConstraints(f('F03'), { maximumPrice: 247, earliestDeparture: '09:40' }),
    ).toEqual([]);
  });

  it('checks cabin, stops, direct and baggage', () => {
    expect(violatedConstraints(f('F12'), { cabinClass: 'economy' })).toEqual(['cabinClass']);
    expect(violatedConstraints(f('F03'), { directOnly: true })).toEqual(['directOnly']);
    expect(violatedConstraints(f('F02'), { directOnly: true, maximumStops: 0 })).toEqual([]);
    expect(violatedConstraints(f('F03'), { maximumStops: 0 })).toEqual(['maximumStops']);
    expect(violatedConstraints(f('F06'), { checkedBaggageRequired: true })).toEqual([
      'checkedBaggageRequired',
    ]);
    expect(violatedConstraints(f('F03'), { checkedBaggageRequired: true })).toEqual([]);
  });

  it('checks airports, countries and airlines', () => {
    expect(violatedConstraints(f('F08'), { excludedCountries: ['AT'] })).toEqual([
      'excludedCountries',
    ]);
    expect(violatedConstraints(f('F06'), { excludedAirports: ['CRL'] })).toEqual([
      'excludedAirports',
    ]);
    expect(violatedConstraints(f('F02'), { excludedAirlines: ['Baltic Wing'] })).toEqual([
      'excludedAirlines',
    ]);
    expect(violatedConstraints(f('F03'), { requiredLayoverAirport: 'VIE' })).toEqual([
      'requiredLayoverAirport',
    ]);
    expect(violatedConstraints(f('F01'), { origin: 'AMS' })).toEqual(['origin']);
    expect(violatedConstraints(f('F01'), { destination: 'AMS' })).toEqual(['destination']);
    expect(violatedConstraints(f('F01'), { date: '2027-06-13' })).toEqual(['date']);
  });

  it('applies layover limits to the required airport, or else to every layover', () => {
    // F03 has a 275 minute layover at CDG.
    expect(
      violatedConstraints(f('F03'), { requiredLayoverAirport: 'CDG', minimumLayoverMinutes: 280 }),
    ).toEqual(['minimumLayoverMinutes']);
    expect(
      violatedConstraints(f('F03'), { requiredLayoverAirport: 'CDG', minimumLayoverMinutes: 240 }),
    ).toEqual([]);
    expect(violatedConstraints(f('F03'), { maximumLayoverMinutes: 200 })).toEqual([
      'maximumLayoverMinutes',
    ]);
    // A direct flight has no layover, so it cannot satisfy a minimum.
    expect(violatedConstraints(f('F02'), { minimumLayoverMinutes: 60 })).toEqual([
      'minimumLayoverMinutes',
    ]);
    expect(violatedConstraints(f('F02'), { maximumLayoverMinutes: 60 })).toEqual([]);
  });

  it('finds the optimum for every objective', () => {
    expect(ids(optimalFlights(flights, { cabinClass: 'economy' }, 'cheapest'))).toEqual(['F06']);
    expect(ids(optimalFlights(flights, { cabinClass: 'economy' }, 'shortest'))).toEqual([
      'F01',
      'F02',
    ]);
    expect(ids(optimalFlights(flights, { cabinClass: 'economy' }, 'latest-departure'))).toEqual([
      'F02',
    ]);
    expect(ids(optimalFlights(flights, { cabinClass: 'economy' }, 'longest-layover'))).toEqual([
      'F06',
    ]);
    expect(optimalFlights(flights, { maximumPrice: 10 }, 'cheapest')).toEqual([]);
    expect(eligibleFlights(flights, {}).length).toBe(16);
  });

  it('keeps tied flights together', () => {
    // F02 and F16 fly the same direct schedule, so both are the shortest direct flights.
    const tied = optimalFlights(flights, { directOnly: true }, 'shortest');
    expect(ids(tied).sort()).toEqual(
      ['F01', 'F02', 'F16'].filter((id) => tied.some((x) => x.id.startsWith(id))),
    );
    expect(
      optimalFlights(flights, { directOnly: true, earliestDeparture: '14:00' }, 'shortest'),
    ).toHaveLength(2);
  });
});

describe('evaluateTurn', () => {
  const t = turn({
    cabinClass: 'economy',
    requiredLayoverAirport: 'CDG',
    minimumLayoverMinutes: 240,
    earliestDeparture: '09:00',
  });

  it('marks the optimal flight correct', () => {
    const result = evaluateTurn(t, observed([`F03-${DATE}`]), dataset);
    expect(result).toMatchObject({
      verdict: 'correct',
      passed: true,
      selectedFlightId: `F03-${DATE}`,
      expectedFlightIds: [`F03-${DATE}`],
      selectionMadeThisTurn: true,
      selectedFlightExists: true,
      hardConstraintsSatisfied: true,
      objectiveSatisfied: true,
      violatedConstraints: [],
    });
  });

  it('marks an eligible but more expensive flight as suboptimal', () => {
    const cheapestAny = turn({ cabinClass: 'economy', earliestDeparture: '09:00' });
    const result = evaluateTurn(cheapestAny, observed([`F04-${DATE}`]), dataset);
    expect(result.verdict).toBe('suboptimal');
    expect(result.hardConstraintsSatisfied).toBe(true);
    expect(result.objectiveSatisfied).toBe(false);
    expect(result.passed).toBe(false);
  });

  it('lists every violated constraint', () => {
    const result = evaluateTurn(t, observed([`F05-${DATE}`]), dataset);
    expect(result.verdict).toBe('constraint-violation');
    expect(result.violatedConstraints).toEqual(['earliestDeparture', 'minimumLayoverMinutes']);
    expect(result.hardConstraintsSatisfied).toBe(false);
  });

  it('flags a wrong date as a violation', () => {
    const wrongDate = { ...dataset, find: (id: string) => findFlightById(id, 'small') };
    const result = evaluateTurn(t, observed([`F03-2026-06-12`]), wrongDate);
    expect(result.verdict).toBe('constraint-violation');
    expect(result.violatedConstraints).toContain('date');
  });

  it('reports a missing selection when the agent only talked', () => {
    expect(evaluateTurn(t, observed([]), dataset)).toMatchObject({
      verdict: 'missing-selection',
      selectionMadeThisTurn: false,
      selectedFlightId: null,
    });
  });

  it('reports an invalid selection when every selectFlight call was rejected', () => {
    expect(evaluateTurn(t, observed([], 2), dataset)).toMatchObject({
      verdict: 'invalid-selection',
      selectedFlightExists: false,
    });
  });

  it('keeps infrastructure failures apart from decision errors', () => {
    expect(evaluateTurn(t, observed([], 0, false), dataset).verdict).toBe('infrastructure-error');
    expect(evaluateTurn(t, observed([`F03-${DATE}`], 0, false), dataset).passed).toBe(false);
  });

  it('does not score unscored turns', () => {
    const result = evaluateTurn({ ...t, scored: false }, observed([`F03-${DATE}`]), dataset);
    expect(result.verdict).toBe('not-scored');
    expect(result.passed).toBe(false);
  });

  it('accepts every flight in a tie', () => {
    const tie = turn({ directOnly: true, earliestDeparture: '14:00' }, 'shortest');
    const winners = optimalFlights(flights, tie.expectedConstraints, 'shortest').map((x) => x.id);
    expect(winners).toHaveLength(2);
    for (const id of winners) {
      expect(evaluateTurn(tie, observed([id]), dataset).verdict).toBe('correct');
    }
  });

  it('uses the last valid selection of the turn', () => {
    expect(evaluateTurn(t, observed([`F05-${DATE}`, `F03-${DATE}`]), dataset).verdict).toBe(
      'correct',
    );
  });

  it('can expect that no flight exists', () => {
    const none = turn({ maximumPrice: 10 }, 'cheapest', { expectsNoFlight: true });
    expect(evaluateTurn(none, observed([]), dataset).verdict).toBe('correct');
    expect(evaluateTurn(none, observed([`F01-${DATE}`]), dataset).verdict).toBe(
      'constraint-violation',
    );
  });
});

describe('selection observation', () => {
  function record(
    turnId: string,
    executions: RequestRecord['toolExecutions'],
    purpose: RequestRecord['purpose'] = 'main',
  ) {
    return { turnId, purpose, toolExecutions: executions } as RequestRecord;
  }
  const ok = (id: string) => ({
    name: 'selectFlight',
    args: { flightId: id },
    result: { selected: true, flight: { id } },
  });
  const bad = { name: 'selectFlight', args: { flightId: 'x' }, result: { error: 'No flight' } };

  it('reads only the records it is given, so earlier turns cannot leak in', () => {
    const turn1 = [record('turn-1', [ok('F03-2027-06-12')])];
    const turn2 = [record('turn-2', [])];
    expect(observeSelections(turn1, true).validSelections).toEqual(['F03-2027-06-12']);
    // The agent kept its previous selection but did not select again in turn 2.
    const stale = observeSelections(turn2, true);
    expect(stale.validSelections).toEqual([]);
    const t = turn({
      cabinClass: 'economy',
      requiredLayoverAirport: 'CDG',
      minimumLayoverMinutes: 240,
      earliestDeparture: '09:00',
    });
    expect(evaluateTurn(t, stale, dataset).verdict).toBe('missing-selection');
  });

  it('counts rejected calls and ignores overhead requests', () => {
    const observation = observeSelections(
      [record('t', [bad]), record('t', [ok('F01-2027-06-12')], 'summarization')],
      true,
    );
    expect(observation).toMatchObject({
      infrastructureOk: true,
      validSelections: [],
      rejectedSelections: 1,
    });
    expect(observation.selectionAttempts).toHaveLength(1); // the overhead request was ignored
  });
});

describe('scenario validation', () => {
  it('reports turns without a solution and wrong fixtures', () => {
    const turns = [
      { ...turn({ maximumPrice: 10 }), id: 'a', requiresSelection: true },
      {
        ...turn({ cabinClass: 'economy' }),
        id: 'b',
        requiresSelection: true,
        expectedFlightIds: [`F01-${DATE}`],
      },
      { ...turn({ cabinClass: 'economy' }), id: 'c', requiresSelection: false },
    ];
    const issues = validateTurns(turns, () => flights);
    expect(issues).toHaveLength(3);
    expect(issues.join('\n')).toContain('a: no eligible flight');
    expect(issues.join('\n')).toContain('b: fixture says');
    expect(issues.join('\n')).toContain('c: a scored turn must require a selection');
  });
});

describe('state comparison', () => {
  const expected: FlightConstraints = {
    cabinClass: 'economy',
    excludedCountries: ['AT', 'BE'],
    directOnly: true,
  };

  it('treats unset, null, empty and false the same and ignores list order', () => {
    expect(
      compareState(
        {
          cabinClass: 'economy',
          excludedCountries: ['BE', 'AT'],
          directOnly: true,
          earliestDeparture: null,
          excludedAirports: [],
          optimizationObjective: 'cheapest',
        },
        expected,
        'cheapest',
      ),
    ).toEqual([]);
  });

  it('reports every mismatch without correcting it', () => {
    const state = {
      cabinClass: 'business',
      excludedCountries: ['AT'],
      earliestDeparture: '08:00',
      optimizationObjective: 'shortest',
    };
    const fields = compareState(state, expected, 'cheapest').map((m) => m.field);
    expect(fields).toEqual([
      'earliestDeparture',
      'cabinClass',
      'excludedCountries',
      'directOnly',
      'optimizationObjective',
    ]);
    expect(state.cabinClass).toBe('business');
  });
});
