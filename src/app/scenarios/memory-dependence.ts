import type { Flight } from '../agent/flights/flights';
import { optimalFlights } from '../evaluation/constraints';
import type { ConstraintKey, FlightConstraints, OptimizationObjective } from '../evaluation/types';
import type { ScenarioTurn } from './types';

/**
 * Counterfactual memory dependence of a scored turn. EVALUATOR AND INSPECTOR ONLY: nothing in this
 * file is ever part of a prompt, a tool result, a strategy input or an extraction request.
 *
 * The question: if the agent had forgotten some information that was stated in an EARLIER turn, would
 * the set of optimal flights change, and would the original answer still be a correct answer?
 *
 *  - strong: the counterfactual optimal set is non-empty and disjoint from the real one. No flight is
 *    optimal both with and without the information, so a correct answer cannot be explained by a
 *    memoryless agent that happened to pick the same flight under both conditions.
 *  - weak: the optimal set changes but the two sets overlap. A flight in the overlap is optimal either
 *    way, so choosing it does not show that the information was retained.
 *  - independent: removing the information leaves the optimal set unchanged.
 *  - no-feasible-candidate: without the information no flight is eligible. Reported apart. It is not
 *    counted as strong dependence, because "nothing is optimal" does not say which flight a forgetful
 *    agent would pick.
 *  - not-testable: the removal cannot be modelled (the retained objective equals the fallback
 *    objective, so forgetting it changes nothing that can be observed).
 *
 * Requirements that the CURRENT message states are never removed: only entries of `memory.retains`
 * (and the retained objective) are candidates. What a forgetful agent falls back to is the system
 * prompt: its default route, and no requirement.
 *
 * Even strong dependence does not prove that a correct answer used memory. A model can guess, or use
 * another cue (the tool results, the structure of the question). It only proves that a memoryless
 * agent cannot be correct by construction.
 */
export type MemoryClass = 'strong' | 'weak' | 'independent';
export type CounterfactualOutcome = MemoryClass | 'no-feasible-candidate' | 'not-testable';

export type RemovalKind =
  | 'single-requirement'
  | 'requirement-group'
  | 'combination'
  | 'destination'
  | 'objective'
  | 'all-retained';

export interface CounterfactualTest {
  /** Stable ID, for example `earliestDeparture`, `requiredLayoverAirport+minimumLayoverMinutes`, `objective`, `all-retained`. */
  readonly id: string;
  readonly kind: RemovalKind;
  /** The historical requirements that were removed. */
  readonly removedConstraints: readonly ConstraintKey[];
  /** True when the retained optimization objective was removed. */
  readonly removedObjective: boolean;
  /** The turns that introduced the removed information. */
  readonly sourceTurns: readonly string[];
  readonly counterfactualFlightIds: readonly string[];
  readonly outcome: CounterfactualOutcome;
}

/** One requirement a turn must remember, with its distance in turns. */
export interface RetainedRequirementReport {
  readonly constraint: ConstraintKey | 'objective';
  readonly introducedIn: string;
  /** 1-based number of the introducing turn in the scenario. */
  readonly introducedTurn: number;
  /** The most recent turn that stated it explicitly: the introduction or a later repetition. */
  readonly lastStatedIn: string;
  readonly lastStatedTurn: number;
  /** Later messages that repeated the same value. */
  readonly reinforcedIn: readonly string[];
  /** This turn's number minus `introducedTurn`. */
  readonly distanceFromIntroduction: number;
  /** This turn's number minus `lastStatedTurn`. */
  readonly distanceFromLastStatement: number;
  /** Outcome of removing only this requirement (or its group). Null for the objective when untestable. */
  readonly singleRemovalOutcome: CounterfactualOutcome | null;
}

export interface MemoryAnalysis {
  readonly turnId: string;
  /**
   * The strongest demonstrated dependency over all counterfactual tests (strong > weak > independent).
   * Outcomes without a feasible candidate or without a testable removal do not count. A turn that has
   * nothing to remember is `independent`.
   */
  readonly classification: MemoryClass;
  /** The test that determined the classification, or null when there was none. */
  readonly decidedBy: string | null;
  readonly policy: string;
  /** The scenario's own flag: the answer from the current message alone differs from the real one. */
  readonly scenarioDependent: boolean;
  /** True when the scenario flags the turn as dependent but no counterfactual test is strong. */
  readonly overstated: boolean;
  readonly expectedFlightIds: readonly string[];
  readonly tests: readonly CounterfactualTest[];
  readonly retained: readonly RetainedRequirementReport[];
  readonly noFeasibleTests: number;
  /** Over requirements whose single removal changed the optimal set. Null when there are none. */
  readonly maxDistanceFromIntroduction: number | null;
  readonly maxDistanceFromLastStatement: number | null;
}

export const CLASSIFICATION_POLICY =
  'The turn takes the strongest class demonstrated by any counterfactual test (strong > weak > independent). ' +
  'Tests without a feasible candidate or without a testable removal are reported separately and never count as strong.';

/** What the system prompt says when the traveller has not said anything else. */
export const DEFAULT_ROUTE = { origin: 'GDN', destination: 'BCN', date: '2027-06-12' } as const;
/** The objective a forgetful agent falls back to. The system prompt names none, so this is a modelling choice. */
export const FALLBACK_OBJECTIVE: OptimizationObjective = 'cheapest';

/** Requirements that are one wish in the traveller's mind, so forgetting one forgets the other. */
const LINKED_GROUPS: readonly (readonly ConstraintKey[])[] = [
  ['requiredLayoverAirport', 'minimumLayoverMinutes'],
];

const RANK: Record<MemoryClass, number> = { independent: 0, weak: 1, strong: 2 };

/** Compares two sorted-ID sets and says what removing the information did. */
export function classifyOutcome(
  original: readonly string[],
  counterfactual: readonly string[],
): CounterfactualOutcome {
  if (counterfactual.length === 0) {
    return 'no-feasible-candidate';
  }
  const a = new Set(original);
  const overlap = counterfactual.filter((id) => a.has(id)).length;
  if (overlap === 0) {
    return 'strong';
  }
  const same = overlap === a.size && counterfactual.length === a.size;
  return same ? 'independent' : 'weak';
}

const sorted = (ids: readonly string[]) => [...ids].sort();

export interface AnalysisContext {
  /** Every flight of a route and date, in the dataset profile under test. */
  readonly candidatesFor: (constraints: FlightConstraints) => readonly Flight[];
  /** The complete turn list of the scenario, for turn numbers. */
  readonly turns: readonly ScenarioTurn[];
}

/** Removes some requirements. A forgotten destination falls back to the default route. */
export function forgetRequirements(
  constraints: FlightConstraints,
  removed: readonly ConstraintKey[],
): FlightConstraints {
  const rest = { ...constraints } as Record<string, unknown>;
  for (const key of removed) {
    delete rest[key];
  }
  if (removed.includes('destination')) {
    rest['destination'] = DEFAULT_ROUTE.destination;
  }
  return rest as FlightConstraints;
}

/**
 * Runs every counterfactual test of one scored turn. Returns null for a turn without memory metadata
 * (the naturalistic scenarios do not declare what must be remembered).
 */
export function analyzeMemoryDependence(
  turn: ScenarioTurn,
  context: AnalysisContext,
): MemoryAnalysis | null {
  const memory = turn.memory;
  if (!memory || !turn.scored) {
    return null;
  }
  const current = context.turns.findIndex((t) => t.id === turn.id) + 1;
  const numberOf = (id: string) => context.turns.findIndex((t) => t.id === id) + 1;
  const solve = (constraints: FlightConstraints, objective: OptimizationObjective) =>
    sorted(
      optimalFlights(context.candidatesFor(constraints), constraints, objective).map((f) => f.id),
    );
  const expected = solve(turn.expectedConstraints, turn.objective);

  // Only requirements the current message does not state. A restated requirement is never removed.
  // A destination equal to the default route is no memory: the system prompt states it.
  const retained = memory.retains.filter(
    ({ constraint }) =>
      !(constraint in memory.statedNow) &&
      !(
        constraint === 'destination' &&
        turn.expectedConstraints.destination === DEFAULT_ROUTE.destination
      ),
  );
  const keys = retained.map((r) => r.constraint);
  const sourceOf = (removed: readonly ConstraintKey[]) => [
    ...new Set(retained.filter((r) => removed.includes(r.constraint)).map((r) => r.introducedIn)),
  ];

  const tests: CounterfactualTest[] = [];
  const addConstraintTest = (kind: RemovalKind, removed: readonly ConstraintKey[]) => {
    const ids = solve(forgetRequirements(turn.expectedConstraints, removed), turn.objective);
    tests.push({
      id: removed.join('+'),
      kind,
      removedConstraints: removed,
      removedObjective: false,
      sourceTurns: sourceOf(removed),
      counterfactualFlightIds: ids,
      outcome: classifyOutcome(expected, ids),
    });
  };

  for (const key of keys) {
    addConstraintTest(key === 'destination' ? 'destination' : 'single-requirement', [key]);
  }
  for (const group of LINKED_GROUPS) {
    if (group.every((k) => keys.includes(k))) {
      addConstraintTest('requirement-group', group);
    }
  }
  if (memory.retainedObjective) {
    const retainedObjective = memory.retainedObjective;
    const testable = retainedObjective.objective !== FALLBACK_OBJECTIVE;
    const ids = testable ? solve(turn.expectedConstraints, FALLBACK_OBJECTIVE) : [];
    tests.push({
      id: 'objective',
      kind: 'objective',
      removedConstraints: [],
      removedObjective: true,
      sourceTurns: [retainedObjective.introducedIn],
      counterfactualFlightIds: ids,
      outcome: testable ? classifyOutcome(expected, ids) : 'not-testable',
    });
  }
  // Pairs, only where neither member shows strong dependence alone: the combination may be needed.
  const strongAlone = (key: ConstraintKey) =>
    tests.find((t) => t.removedConstraints.length === 1 && t.removedConstraints[0] === key)
      ?.outcome === 'strong';
  const candidates = keys.filter((k) => !strongAlone(k));
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const pair = [candidates[i], candidates[j]];
      const grouped = LINKED_GROUPS.some((g) => pair.every((k) => g.includes(k)));
      if (!grouped && keys.length > 2) {
        addConstraintTest('combination', pair);
      }
    }
  }
  if (keys.length > 0 || memory.retainedObjective) {
    const objectiveRemoved = memory.retainedObjective?.objective !== FALLBACK_OBJECTIVE;
    const ids = solve(
      forgetRequirements(turn.expectedConstraints, keys),
      memory.retainedObjective && objectiveRemoved ? FALLBACK_OBJECTIVE : turn.objective,
    );
    tests.push({
      id: 'all-retained',
      kind: 'all-retained',
      removedConstraints: keys,
      removedObjective: !!memory.retainedObjective && objectiveRemoved,
      sourceTurns: [
        ...new Set([
          ...retained.map((r) => r.introducedIn),
          ...(memory.retainedObjective ? [memory.retainedObjective.introducedIn] : []),
        ]),
      ],
      counterfactualFlightIds: ids,
      outcome: classifyOutcome(expected, ids),
    });
  }

  let classification: MemoryClass = 'independent';
  let decidedBy: string | null = null;
  for (const test of tests) {
    if (test.outcome === 'strong' || test.outcome === 'weak' || test.outcome === 'independent') {
      if (decidedBy === null || RANK[test.outcome] > RANK[classification]) {
        classification = test.outcome;
        decidedBy = test.id;
      }
    }
  }

  const reports: RetainedRequirementReport[] = [
    ...retained.map((r) => {
      const last = r.lastStatedIn ?? r.introducedIn;
      const single = tests.find(
        (t) => t.removedConstraints.length === 1 && t.removedConstraints[0] === r.constraint,
      );
      const grouped = tests.find(
        (t) => t.kind === 'requirement-group' && t.removedConstraints.includes(r.constraint),
      );
      return report(
        r.constraint,
        r.introducedIn,
        last,
        r.reinforcedIn ?? [],
        mostDependent(single?.outcome, grouped?.outcome),
      );
    }),
    ...(memory.retainedObjective
      ? [
          report(
            'objective',
            memory.retainedObjective.introducedIn,
            memory.retainedObjective.lastStatedIn ?? memory.retainedObjective.introducedIn,
            [],
            tests.find((t) => t.kind === 'objective')?.outcome ?? null,
          ),
        ]
      : []),
  ];
  function report(
    constraint: ConstraintKey | 'objective',
    introducedIn: string,
    lastStatedIn: string,
    reinforcedIn: readonly string[],
    outcome: CounterfactualOutcome | null,
  ): RetainedRequirementReport {
    return {
      constraint,
      introducedIn,
      introducedTurn: numberOf(introducedIn),
      lastStatedIn,
      lastStatedTurn: numberOf(lastStatedIn),
      reinforcedIn,
      distanceFromIntroduction: current - numberOf(introducedIn),
      distanceFromLastStatement: current - numberOf(lastStatedIn),
      singleRemovalOutcome: outcome,
    };
  }
  const changing = reports.filter(
    (r) => r.singleRemovalOutcome === 'strong' || r.singleRemovalOutcome === 'weak',
  );
  return {
    turnId: turn.id,
    classification,
    decidedBy,
    policy: CLASSIFICATION_POLICY,
    scenarioDependent: memory.dependent,
    overstated: memory.dependent && classification !== 'strong',
    expectedFlightIds: expected,
    tests,
    retained: reports,
    noFeasibleTests: tests.filter((t) => t.outcome === 'no-feasible-candidate').length,
    maxDistanceFromIntroduction: changing.length
      ? Math.max(...changing.map((r) => r.distanceFromIntroduction))
      : null,
    maxDistanceFromLastStatement: changing.length
      ? Math.max(...changing.map((r) => r.distanceFromLastStatement))
      : null,
  };
}

/** The stronger of two outcomes of single and group removal, for the per-requirement report. */
function mostDependent(
  a: CounterfactualOutcome | undefined,
  b: CounterfactualOutcome | undefined,
): CounterfactualOutcome | null {
  const order: CounterfactualOutcome[] = [
    'strong',
    'weak',
    'independent',
    'no-feasible-candidate',
    'not-testable',
  ];
  const known = [a, b].filter((x): x is CounterfactualOutcome => x !== undefined);
  return known.length === 0 ? null : known.sort((x, y) => order.indexOf(x) - order.indexOf(y))[0];
}

export const MEMORY_CLASSES: readonly MemoryClass[] = ['strong', 'weak', 'independent'];
