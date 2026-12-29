import { searchFlightDataset } from '../agent/flights/flights';
import { DATASET_PROFILES, type DatasetProfile } from '../agent/flights/template';
import type { FlightConstraints } from '../evaluation/types';
import {
  analyzeMemoryDependence,
  classifyOutcome,
  FALLBACK_OBJECTIVE,
  forgetRequirements,
  type AnalysisContext,
  type MemoryAnalysis,
} from './memory-dependence';
import { RETENTION } from './retention';
import { RETENTION_PAIR_A, RETENTION_PAIR_B } from './retention-paired';
import { independentWinners } from './testing/independent-solver';
import type { ScenarioInstance, ScenarioTurn } from './types';

const ROUTE: FlightConstraints = { origin: 'GDN', destination: 'BCN', date: '2027-06-12' };

const contextFor = (
  scenario: ScenarioInstance,
  profile: DatasetProfile,
  candidatesFor?: AnalysisContext['candidatesFor'],
): AnalysisContext => ({
  turns: scenario.turns,
  candidatesFor:
    candidatesFor ??
    ((c) => searchFlightDataset(c.origin ?? '', c.destination ?? '', c.date ?? '', profile)),
});

const LONG = RETENTION.build('long');
const analyze = (
  id: string,
  profile: DatasetProfile = 'small',
  scenario = LONG,
): MemoryAnalysis => {
  const turn = scenario.turns.find((t) => t.id === id)!;
  return analyzeMemoryDependence(turn, contextFor(scenario, profile))!;
};
const test = (a: MemoryAnalysis, id: string) => a.tests.find((t) => t.id === id)!;

describe('counterfactual outcome classes', () => {
  it('strong: a non-empty counterfactual optimal set that is disjoint from the real one', () => {
    expect(classifyOutcome(['F03'], ['F06'])).toBe('strong');
    expect(classifyOutcome(['F03', 'F04'], ['F06', 'F07'])).toBe('strong');
  });

  it('weak: the optimal set changes, but the two sets overlap', () => {
    expect(classifyOutcome(['F02'], ['F02', 'F16'])).toBe('weak');
    expect(classifyOutcome(['F02', 'F16'], ['F02'])).toBe('weak');
    expect(classifyOutcome(['A', 'B'], ['B', 'C'])).toBe('weak');
  });

  it('independent: the optimal set is unchanged', () => {
    expect(classifyOutcome(['F03'], ['F03'])).toBe('independent');
    expect(classifyOutcome(['A', 'B'], ['A', 'B'])).toBe('independent');
  });

  it('no feasible candidate is its own outcome and is never strong', () => {
    expect(classifyOutcome(['F03'], [])).toBe('no-feasible-candidate');
  });
});

describe('counterfactual classification of the retention scenario (small dataset)', () => {
  it('strong: without the 9 AM rule the optimal flight changes to a different one (r02)', () => {
    const a = analyze('r02-paris-lunch');
    expect(a.classification).toBe('strong');
    expect(a.expectedFlightIds).toEqual(['F03-2027-06-12']);
    expect(test(a, 'earliestDeparture')).toMatchObject({
      kind: 'single-requirement',
      outcome: 'strong',
      counterfactualFlightIds: ['F05-2027-06-12'],
      sourceTurns: ['r01-ground-rules'],
    });
    // The bag rule alone changes nothing here. Mixed outcomes are visible, not hidden.
    expect(test(a, 'checkedBaggageRequired').outcome).toBe('independent');
    expect(a.overstated).toBe(false);
  });

  it('weak: the optimal set changes but the real answer stays optimal (r14, the example of the brief)', () => {
    const a = analyze('r14-early-riser');
    expect(a.expectedFlightIds).toEqual(['F02-2027-06-12']);
    expect(test(a, 'cabinClass')).toMatchObject({
      outcome: 'weak',
      counterfactualFlightIds: ['F02-2027-06-12', 'F16-2027-06-12'],
    });
    expect(a.classification).toBe('weak');
    // The scenario flags the turn as memory dependent: it changes the set, but cannot prove retention.
    expect(a.scenarioDependent).toBe(true);
    expect(a.overstated).toBe(true);
  });

  it('memory independent: removing the remembered information changes nothing (r04)', () => {
    const a = analyze('r04-no-paris');
    expect(a.classification).toBe('independent');
    expect(a.tests.every((t) => t.outcome === 'independent')).toBe(true);
    expect(a.scenarioDependent).toBe(false);
    expect(a.overstated).toBe(false);
  });

  it('mixed outcomes: one turn can be strongly dependent on one requirement and weakly on another (r17)', () => {
    const a = analyze('r17-stockholm');
    expect(test(a, 'earliestDeparture').outcome).toBe('strong');
    expect(test(a, 'checkedBaggageRequired').outcome).toBe('weak');
    expect(test(a, 'cabinClass').outcome).toBe('independent');
    // The turn-level class is the strongest demonstrated one, and says which test decided it.
    expect(a.classification).toBe('strong');
    expect(a.decidedBy).not.toBeNull();
    expect(test(a, a.decidedBy!).outcome).toBe('strong');
    // And every per-requirement result is exposed.
    const bag = a.retained.find((r) => r.constraint === 'checkedBaggageRequired')!;
    expect(bag.singleRemovalOutcome).toBe('weak');
  });

  it('a combination can matter when no single requirement does (the Paris layover wish, r03)', () => {
    const a = analyze('r03-business');
    expect(test(a, 'requiredLayoverAirport').outcome).toBe('independent');
    expect(test(a, 'minimumLayoverMinutes').outcome).toBe('independent');
    expect(test(a, 'requiredLayoverAirport+minimumLayoverMinutes')).toMatchObject({
      kind: 'requirement-group',
      outcome: 'strong',
      counterfactualFlightIds: ['F16-2027-06-12'],
    });
    expect(a.classification).toBe('strong');
  });

  it('a retained destination is a separate kind of dependence (r10)', () => {
    const a = analyze('r10-tolerance');
    expect(test(a, 'destination')).toMatchObject({
      kind: 'destination',
      outcome: 'strong',
      sourceTurns: ['r09-amsterdam'],
    });
    // A route that equals the default route of the system prompt is not memory.
    expect(analyze('r16-land-by-six').tests.some((t) => t.id.includes('destination'))).toBe(false);
  });

  it('matches the scenario flag everywhere: dependent exactly when forgetting changes the answer', () => {
    for (const turn of LONG.turns.filter((t) => t.scored)) {
      const a = analyze(turn.id);
      const all = test(a, 'all-retained');
      expect(a.scenarioDependent, turn.id).toBe(turn.memory!.dependent);
      expect(all.outcome !== 'independent', turn.id).toBe(turn.memory!.dependent);
    }
  });

  it('is deterministic', () => {
    expect(analyze('r17-stockholm')).toEqual(analyze('r17-stockholm'));
  });
});

describe('counterfactual tests agree with the independent solver in every dataset profile', () => {
  for (const scenario of [LONG, RETENTION_PAIR_A.build('short'), RETENTION_PAIR_B.build('short')]) {
    it(`${scenario.scenarioId}: every expected and counterfactual set`, () => {
      for (const profile of DATASET_PROFILES) {
        for (const turn of scenario.turns.filter((t) => t.scored)) {
          const a = analyze(turn.id, profile, scenario);
          expect(a.expectedFlightIds, `${turn.id} ${profile}`).toEqual(
            independentWinners(profile, turn.expectedConstraints, turn.objective),
          );
          for (const t of a.tests) {
            if (t.outcome === 'not-testable') {
              expect(t.counterfactualFlightIds).toEqual([]);
              continue;
            }
            const constraints = forgetRequirements(turn.expectedConstraints, t.removedConstraints);
            const objective = t.removedObjective ? FALLBACK_OBJECTIVE : turn.objective;
            expect(t.counterfactualFlightIds, `${turn.id} ${profile} ${t.id}`).toEqual(
              independentWinners(profile, constraints, objective),
            );
          }
        }
      }
    });
  }
});

describe('counterfactual classes per scenario length and dataset profile', () => {
  const count = (scenario: ScenarioInstance, profile: DatasetProfile) => {
    const result = { strong: 0, weak: 0, independent: 0 };
    for (const turn of scenario.turns.filter((t) => t.scored)) {
      result[analyzeMemoryDependence(turn, contextFor(scenario, profile))!.classification]++;
    }
    return result;
  };

  it('classifies every scored decision of the retention scenario', () => {
    const expected = {
      short: {
        small: { strong: 3, weak: 0, independent: 1 },
        medium: { strong: 4, weak: 0, independent: 0 },
        large: { strong: 4, weak: 0, independent: 0 },
      },
      medium: {
        small: { strong: 9, weak: 1, independent: 1 },
        medium: { strong: 11, weak: 0, independent: 0 },
        large: { strong: 11, weak: 0, independent: 0 },
      },
      long: {
        small: { strong: 18, weak: 2, independent: 1 },
        medium: { strong: 21, weak: 0, independent: 0 },
        large: { strong: 21, weak: 0, independent: 0 },
      },
    } as const;
    for (const length of ['short', 'medium', 'long'] as const) {
      for (const profile of DATASET_PROFILES) {
        expect(count(RETENTION.build(length), profile), `${length} ${profile}`).toEqual(
          expected[length][profile],
        );
      }
    }
  });

  it('the paired variants are strongly dependent in every profile', () => {
    for (const pair of [RETENTION_PAIR_A, RETENTION_PAIR_B]) {
      for (const profile of DATASET_PROFILES) {
        expect(count(pair.build('short'), profile)).toEqual({
          strong: 1,
          weak: 0,
          independent: 0,
        });
      }
    }
  });

  it('names the metadata that overstates the need for memory (small dataset only)', () => {
    const overstated = (profile: DatasetProfile) =>
      LONG.turns
        .filter((t) => t.scored)
        .filter((t) => analyze(t.id, profile).overstated)
        .map((t) => t.id);
    expect(overstated('small')).toEqual(['r14-early-riser', 'r26-banner-lost']);
    expect(overstated('medium')).toEqual([]);
    expect(overstated('large')).toEqual([]);
  });
});

describe('what the counterfactual tests may remove', () => {
  it('never removes a requirement that the current message states', () => {
    for (const turn of LONG.turns.filter((t) => t.scored)) {
      const stated = Object.keys(turn.memory!.statedNow);
      for (const profile of DATASET_PROFILES) {
        const a = analyze(turn.id, profile);
        for (const t of a.tests) {
          for (const removed of t.removedConstraints) {
            expect(stated, `${turn.id} removed ${removed}`).not.toContain(removed);
          }
        }
      }
    }
  });

  it('ignores a retained entry that the current message repeats', () => {
    const base = LONG.turns.find((t) => t.id === 'r02-paris-lunch')!;
    const turn: ScenarioTurn = {
      ...base,
      memory: {
        ...base.memory!,
        statedNow: { ...base.memory!.statedNow, earliestDeparture: '09:00' },
      },
    };
    const a = analyzeMemoryDependence(turn, contextFor(LONG, 'small'))!;
    expect(a.tests.some((t) => t.removedConstraints.includes('earliestDeparture'))).toBe(false);
    expect(a.retained.map((r) => r.constraint)).not.toContain('earliestDeparture');
  });

  it('returns nothing for a turn without memory metadata and for unscored turns', () => {
    const chat = LONG.turns.find((t) => !t.scored)!;
    expect(analyzeMemoryDependence(chat, contextFor(LONG, 'small'))).toBeNull();
    const base = LONG.turns.find((t) => t.id === 'r02-paris-lunch')!;
    expect(
      analyzeMemoryDependence({ ...base, memory: undefined }, contextFor(LONG, 'small')),
    ).toBeNull();
  });
});

describe('counterfactuals without a feasible candidate, and objective dependence', () => {
  it('reports a counterfactual with no feasible flight apart, and does not count it as strong', () => {
    // Pretend that the default route has no flight at all.
    const noBarcelona: AnalysisContext['candidatesFor'] = (c) =>
      c.destination === 'BCN'
        ? []
        : searchFlightDataset(c.origin ?? '', c.destination ?? '', c.date ?? '', 'small');
    const turn = LONG.turns.find((t) => t.id === 'r10-tolerance')!;
    const a = analyzeMemoryDependence(turn, contextFor(LONG, 'small', noBarcelona))!;
    expect(test(a, 'destination')).toMatchObject({
      outcome: 'no-feasible-candidate',
      counterfactualFlightIds: [],
    });
    expect(a.noFeasibleTests).toBeGreaterThanOrEqual(1);
    expect(a.retained.find((r) => r.constraint === 'destination')?.singleRemovalOutcome).toBe(
      'no-feasible-candidate',
    );
  });

  it('a turn whose only tests have no feasible flight is not classified as strong', () => {
    const base = LONG.turns.find((t) => t.id === 'r10-tolerance')!;
    const turn: ScenarioTurn = {
      ...base,
      memory: {
        ...base.memory!,
        retains: base.memory!.retains.filter((r) => r.constraint === 'destination'),
      },
    };
    const none: AnalysisContext['candidatesFor'] = (c) =>
      c.destination === 'BCN'
        ? []
        : searchFlightDataset(c.origin ?? '', c.destination ?? '', c.date ?? '', 'small');
    const a = analyzeMemoryDependence(turn, contextFor(LONG, 'small', none))!;
    expect(a.tests.every((t) => t.outcome === 'no-feasible-candidate')).toBe(true);
    expect(a.classification).toBe('independent');
    expect(a.decidedBy).toBeNull();
  });

  it('dependence on the previous optimization objective is its own test', () => {
    const base = LONG.turns.find((t) => t.id === 'r05-back-to-economy')!;
    const turn: ScenarioTurn = {
      ...base,
      id: 'synthetic-objective',
      objective: 'shortest',
      expectedConstraints: { ...ROUTE, cabinClass: 'economy' },
      memory: {
        dependent: true,
        statedNow: {},
        statedObjective: 'cheapest',
        retains: [],
        forgets: [],
        retainedObjective: { objective: 'shortest', introducedIn: 'r04-no-paris' },
        challenges: [],
      },
    };
    const a = analyzeMemoryDependence(turn, contextFor(LONG, 'small'))!;
    const objective = test(a, 'objective');
    expect(objective).toMatchObject({ kind: 'objective', removedObjective: true });
    expect(objective.counterfactualFlightIds).toEqual(
      independentWinners('small', turn.expectedConstraints, FALLBACK_OBJECTIVE),
    );
    expect(objective.outcome).toBe(
      classifyOutcome(
        independentWinners('small', turn.expectedConstraints, 'shortest'),
        objective.counterfactualFlightIds,
      ),
    );
    expect(objective.outcome).not.toBe('independent');
    expect(a.retained.map((r) => r.constraint)).toEqual(['objective']);
    expect(a.classification).toBe(objective.outcome === 'strong' ? 'strong' : 'weak');
  });

  it('cannot test a retained objective that equals the fallback (r03 carries "cheapest")', () => {
    const a = analyze('r03-business');
    expect(test(a, 'objective')).toMatchObject({
      outcome: 'not-testable',
      removedObjective: true,
      sourceTurns: ['r02-paris-lunch'],
    });
    expect(a.classification).toBe('strong'); // decided by the layover wish, not by the objective
  });
});

describe('retention distance', () => {
  it('measures from the introduction and from the most recent explicit statement', () => {
    // The economy cabin was introduced in turn 5, repeated in turn 7, and is needed in turn 8.
    const a = analyze('r08-deadline-gone');
    const cabin = a.retained.find((r) => r.constraint === 'cabinClass')!;
    expect(cabin).toMatchObject({
      introducedIn: 'r05-back-to-economy',
      introducedTurn: 5,
      reinforcedIn: ['r07-temporary-deadline'],
      lastStatedIn: 'r07-temporary-deadline',
      lastStatedTurn: 7,
      distanceFromIntroduction: 3,
      distanceFromLastStatement: 1,
    });
    // Never repeated: both distances are the same.
    const rule = a.retained.find((r) => r.constraint === 'earliestDeparture')!;
    expect(rule).toMatchObject({
      introducedIn: 'r01-ground-rules',
      reinforcedIn: [],
      lastStatedIn: 'r01-ground-rules',
      distanceFromIntroduction: 7,
      distanceFromLastStatement: 7,
    });
  });

  it('exposes the longest distance of a requirement that really matters', () => {
    const a = analyze('r29-final');
    expect(a.maxDistanceFromIntroduction).toBe(15); // the 8 AM rule of turn 14
    const bag = a.retained.find((r) => r.constraint === 'checkedBaggageRequired')!;
    expect(bag).toMatchObject({ introducedIn: 'r26-banner-lost', distanceFromIntroduction: 3 });
    expect(analyze('r02-paris-lunch').maxDistanceFromIntroduction).toBe(1);
  });

  it('records the scenario retention metadata of the paired variants too', () => {
    const scenario = RETENTION_PAIR_A.build('short');
    const a = analyzeMemoryDependence(scenario.turns[1], contextFor(scenario, 'small'))!;
    expect(a.retained.every((r) => r.introducedIn === 'pair-intro')).toBe(true);
    expect(a.retained.every((r) => r.distanceFromIntroduction === 1)).toBe(true);
  });
});
