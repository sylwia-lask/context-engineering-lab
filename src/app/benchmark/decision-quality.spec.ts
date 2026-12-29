import {
  activeConstraints,
  constraintRows,
  hardConstraintMetrics,
  memoryBreakdown,
  mergeHardConstraintMetrics,
  mergeMemoryBreakdowns,
} from './decision-quality';
import { runMetrics } from './runner';
import { fakeTurn, PRICES } from './testing/fixtures';
import type { MemoryAnalysis } from '../scenarios/memory-dependence';

const route = { origin: 'GDN', destination: 'BCN', date: '2027-06-12' };

describe('Hard Constraint Satisfaction Rate', () => {
  const optimal = fakeTurn({
    scored: true,
    verdict: 'correct',
    constraints: { ...route, earliestDeparture: '09:00', cabinClass: 'economy' },
  });
  const suboptimal = fakeTurn({
    scored: true,
    verdict: 'suboptimal',
    constraints: { ...route, earliestDeparture: '09:00', cabinClass: 'economy' },
  });
  const twoViolations = fakeTurn({
    scored: true,
    verdict: 'constraint-violation',
    constraints: { ...route, earliestDeparture: '09:00', checkedBaggageRequired: true },
    violated: ['earliestDeparture', 'checkedBaggageRequired'],
  });
  const missing = fakeTurn({
    scored: true,
    verdict: 'missing-selection',
    constraints: { ...route, cabinClass: 'economy' },
  });
  const invalid = fakeTurn({
    scored: true,
    verdict: 'invalid-selection',
    constraints: { ...route, cabinClass: 'economy' },
  });
  const modelFailure = fakeTurn({ scored: true, verdict: 'model-failure', constraints: route });
  const infrastructure = fakeTurn({
    scored: true,
    verdict: 'infrastructure-error',
    attempts: 1,
    constraints: route,
  });

  it('passes an optimal flight and a valid but suboptimal flight', () => {
    const m = hardConstraintMetrics([optimal, suboptimal], 2);
    expect(m.evaluatedDecisions).toBe(2);
    expect(m.satisfied).toBe(2);
    expect(m.optimal).toBe(1);
    expect(m.validButSuboptimal).toBe(1);
    expect(m.rate).toBe(1);
    expect(m.conditionalOptimalityRate).toBe(0.5);
  });

  it('fails a violation, a missing selection and an invalid selection, and keeps them apart', () => {
    const m = hardConstraintMetrics([optimal, suboptimal, twoViolations, missing, invalid], 5);
    expect(m.evaluatedDecisions).toBe(5);
    expect(m.satisfied).toBe(2);
    expect(m.constraintViolations).toBe(1);
    expect(m.missingSelections).toBe(1);
    expect(m.invalidSelections).toBe(1);
    expect(m.rate).toBeCloseTo(0.4, 12);
  });

  it('every evaluated decision is in exactly one outcome', () => {
    const turns = [optimal, suboptimal, twoViolations, missing, invalid, modelFailure];
    const m = hardConstraintMetrics(turns, 6);
    expect(
      m.satisfied +
        m.constraintViolations +
        m.missingSelections +
        m.invalidSelections +
        m.modelFailures,
    ).toBe(m.evaluatedDecisions);
    expect(m.modelFailures).toBe(1);
  });

  it('uses the evaluated denominator of the accuracy metric and shows unavailable decisions apart', () => {
    const m = hardConstraintMetrics([optimal, infrastructure], 4);
    expect(m.evaluatedDecisions).toBe(1);
    expect(m.unavailable).toBe(3); // one infrastructure error and two never reached
    expect(m.infrastructureUnavailable).toBe(1);
    expect(m.rate).toBe(1); // 1/1: the unavailable decisions are neither a pass nor a failure
  });

  it('returns N/A, not zero, without a denominator', () => {
    const none = hardConstraintMetrics([infrastructure], 1);
    expect(none.evaluatedDecisions).toBe(0);
    expect(none.rate).toBeNull();
    expect(none.conditionalOptimalityRate).toBeNull();
    const allFail = hardConstraintMetrics([twoViolations, missing], 2);
    expect(allFail.rate).toBe(0);
    expect(allFail.conditionalOptimalityRate).toBeNull(); // nothing satisfies the constraints
  });

  it('does not change the primary decision accuracy', () => {
    const turns = [optimal, suboptimal, twoViolations];
    const metrics = runMetrics(turns, [], { pricing: PRICES }, 3, 1, 'completed');
    expect(metrics.decisionAccuracy).toBeCloseTo(1 / 3, 12);
    expect(metrics.hardConstraints.rate).toBeCloseTo(2 / 3, 12);
    expect(metrics.correctDecisions).toBe(1);
    expect(metrics.hardConstraints.optimal).toBe(metrics.correctDecisions);
  });
});

describe('constraint-level diagnostics', () => {
  const a = fakeTurn({
    scored: true,
    verdict: 'constraint-violation',
    constraints: {
      earliestDeparture: '09:00',
      checkedBaggageRequired: true,
      cabinClass: 'economy',
    },
    violated: ['earliestDeparture', 'checkedBaggageRequired'],
  });
  const b = fakeTurn({
    scored: true,
    verdict: 'constraint-violation',
    constraints: { earliestDeparture: '09:00', maximumPrice: 300 },
    violated: ['earliestDeparture'],
  });
  const ok = fakeTurn({
    scored: true,
    verdict: 'correct',
    constraints: { earliestDeparture: '09:00', cabinClass: 'economy' },
  });
  const missing = fakeTurn({
    scored: true,
    verdict: 'missing-selection',
    constraints: { earliestDeparture: '09:00', cabinClass: 'economy' },
  });

  it('counts a decision once per violated constraint, so one decision can count several times', () => {
    const m = hardConstraintMetrics([a, b, ok], 3);
    expect(m.byConstraint.earliestDeparture).toEqual({
      activeDecisions: 3,
      selections: 3,
      violations: 2,
      violationRate: 2 / 3,
    });
    expect(m.byConstraint.checkedBaggageRequired).toEqual({
      activeDecisions: 1,
      selections: 1,
      violations: 1,
      violationRate: 1,
    });
    expect(m.constraintViolations).toBe(2);
    const total = constraintRows(m).reduce((n, r) => n + r.violations, 0);
    expect(total).toBe(3); // more than the two violating decisions
  });

  it('never lists, and never credits, a constraint that was not active', () => {
    const m = hardConstraintMetrics([a, b, ok], 3);
    expect(m.byConstraint.excludedCountries).toBeUndefined();
    expect(m.byConstraint.latestArrival).toBeUndefined();
    expect(m.byConstraint.maximumPrice?.activeDecisions).toBe(1);
    expect(m.byConstraint.maximumPrice?.violations).toBe(0);
  });

  it('keeps a missing selection apart from a violation of a specific constraint', () => {
    const m = hardConstraintMetrics([a, missing], 2);
    expect(m.missingSelections).toBe(1);
    // The missing decision made the constraint active but offered nothing to check.
    expect(m.byConstraint.earliestDeparture).toEqual({
      activeDecisions: 2,
      selections: 1,
      violations: 1,
      violationRate: 1,
    });
    expect(m.byConstraint.cabinClass?.activeDecisions).toBe(2);
    expect(m.byConstraint.cabinClass?.selections).toBe(1);
    expect(m.byConstraint.cabinClass?.violations).toBe(0);
  });

  it('a constraint active only in decisions without a selection has no rate', () => {
    const m = hardConstraintMetrics([missing], 1);
    expect(m.byConstraint.earliestDeparture).toEqual({
      activeDecisions: 1,
      selections: 0,
      violations: 0,
      violationRate: null,
    });
  });

  it('ignores false flags and empty lists as inactive requirements', () => {
    expect(
      activeConstraints({
        expectedConstraints: {
          checkedBaggageRequired: false,
          excludedAirlines: [],
          excludedCountries: ['DE'],
          directOnly: true,
          earliestDeparture: '08:00',
        },
      }),
    ).toEqual(['excludedCountries', 'directOnly', 'earliestDeparture']);
  });

  it('pools runs from counts and recomputes the rates', () => {
    const one = hardConstraintMetrics([a, ok], 2);
    const two = hardConstraintMetrics([b], 1);
    const pooled = mergeHardConstraintMetrics([one, two]);
    expect(pooled.evaluatedDecisions).toBe(3);
    expect(pooled.byConstraint.earliestDeparture?.violations).toBe(2);
    expect(pooled.byConstraint.earliestDeparture?.violationRate).toBe(2 / 3);
    expect(pooled.rate).toBe(1 / 3);
    expect(mergeHardConstraintMetrics([]).rate).toBeNull();
  });
});

describe('accuracy by counterfactual memory dependence', () => {
  const analysis = (classification: MemoryAnalysis['classification']): MemoryAnalysis => ({
    turnId: 't',
    classification,
    decidedBy: null,
    policy: '',
    scenarioDependent: true,
    overstated: false,
    expectedFlightIds: [],
    tests: [],
    retained: [],
    noFeasibleTests: 0,
    maxDistanceFromIntroduction: null,
    maxDistanceFromLastStatement: null,
  });
  const turns = [
    fakeTurn({ scored: true, verdict: 'correct', analysis: analysis('strong') }),
    fakeTurn({ scored: true, verdict: 'constraint-violation', analysis: analysis('strong') }),
    fakeTurn({ scored: true, verdict: 'suboptimal', analysis: analysis('weak') }),
    fakeTurn({ scored: true, verdict: 'correct', analysis: analysis('independent') }),
    fakeTurn({ scored: true, verdict: 'correct', analysis: null }),
    fakeTurn({ scored: true, verdict: 'infrastructure-error', analysis: analysis('strong') }),
  ];

  it('reports raw counts for every class and leaves unavailable decisions out', () => {
    const b = memoryBreakdown(turns);
    expect(b.all).toMatchObject({ evaluated: 5, correct: 3, hardConstraintsSatisfied: 4 });
    expect(b.strong).toMatchObject({ evaluated: 2, correct: 1, accuracy: 0.5 });
    expect(b.weak).toMatchObject({
      evaluated: 1,
      correct: 0,
      accuracy: 0,
      hardConstraintsSatisfied: 1,
    });
    expect(b.independent).toMatchObject({ evaluated: 1, correct: 1 });
    expect(b.unclassified).toMatchObject({ evaluated: 1, correct: 1 });
    expect(
      b.strong.evaluated + b.weak.evaluated + b.independent.evaluated + b.unclassified.evaluated,
    ).toBe(b.all.evaluated);
  });

  it('has no accuracy for an empty class, and pools from counts', () => {
    const b = memoryBreakdown([turns[0]]);
    expect(b.weak.accuracy).toBeNull();
    const pooled = mergeMemoryBreakdowns([memoryBreakdown(turns), memoryBreakdown(turns)]);
    expect(pooled.strong).toMatchObject({ evaluated: 4, correct: 2 });
  });
});
