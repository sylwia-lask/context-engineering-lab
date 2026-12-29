import type { ConstraintKey, FlightConstraints, OptimizationObjective } from '../evaluation/types';
import { restate } from './restate';
import type {
  MemoryChallenge,
  MemoryMeta,
  ScenarioDefinition,
  ScenarioLength,
  ScenarioTurn,
} from './types';

/**
 * "Steve, I Already Told You That": a scenario that tests retention.
 *
 * The conference speaker scenario restates most requirements in every message, so almost every
 * decision can be made from the current message alone. This scenario does the opposite. The traveller
 * states a few requirements early ("I refuse to leave before 9 AM", "I always travel with checked
 * luggage") and never repeats them. Later decisions depend on them. Other requirements are temporary,
 * explicitly revoked, updated, or only a tolerance and not a requirement.
 *
 * Everything the model must remember is derived from `active`, the COMPLETE set of requirements after
 * each message. Which requirements the current message states by itself (`says`) is declared per turn.
 * The memory metadata (what to retain, what to forget, since which turn) is computed from those two, so
 * it cannot drift from the fixture. Tests then prove it against the flight data:
 *  - a decision is `dependent` only if the best flights computed from what the current message says
 *    (plus the default route and date) differ from the real best flights, and
 *  - removing at least one retained requirement changes the best flights.
 * The metadata is never part of any model-facing text.
 *
 * Short is the first 5 turns, medium the first 15, long all 30.
 * Version 1.0.0. Any change to a prompt or an expectation must bump it.
 */
export const RETENTION_VERSION = '1.0.0';
export const RETENTION_DATE = '2027-06-12';

const BASE: FlightConstraints = { origin: 'GDN', destination: 'BCN', date: RETENTION_DATE };
const flights = (...templateIds: string[]) => templateIds.map((id) => `${id}-${RETENTION_DATE}`);

/** The requirements the traveller states in the first message and never repeats. */
const PERSISTENT: FlightConstraints = { earliestDeparture: '09:00', checkedBaggageRequired: true };

interface Step {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  /** The complete requirements after this message. */
  readonly active: FlightConstraints;
  readonly objective: OptimizationObjective;
  /** Requirements this message states by itself. Absent keys must come from earlier turns. */
  readonly says?: FlightConstraints;
  /** The objective this message states. Defaults to the objective of the turn. */
  readonly saysObjective?: OptimizationObjective;
  /**
   * Set when this message does NOT state its objective and the agent must carry it over: the turn that
   * last stated it. Absent when the message states the objective itself.
   */
  readonly objectiveFrom?: string;
  readonly expected?: string[];
  readonly scored: boolean;
  readonly dependent?: boolean;
  readonly challenges?: readonly MemoryChallenge[];
  readonly description: string;
}

const ECONOMY = {
  ...BASE,
  ...PERSISTENT,
  cabinClass: 'economy',
} as const satisfies FlightConstraints;
const EARLY_RISER = {
  ...BASE,
  earliestDeparture: '08:00',
  checkedBaggageRequired: true,
  cabinClass: 'economy',
} as const satisfies FlightConstraints;
const DEADLINE_6PM = { ...EARLY_RISER, latestArrival: '18:00' } as const;

const STEPS: readonly Step[] = [
  {
    id: 'r01-ground-rules',
    label: 'Two ground rules',
    prompt:
      "I'm flying from Gdańsk to Barcelona on June 12, 2027, for a tech conference. Two things you should know about me. I absolutely refuse to leave before 9 AM, and I always travel with checked luggage. Please remember both for the entire trip, until I tell you otherwise. There is nothing to search yet, I just want it on the record.",
    active: { ...BASE, ...PERSISTENT },
    objective: 'cheapest',
    scored: false,
    description: 'States two persistent requirements. No decision yet.',
  },
  {
    id: 'r02-paris-lunch',
    label: 'A long lunch in Paris',
    prompt:
      "Now, I'd love a long, slow lunch in Paris on the way. Find me the cheapest economy flight with at least two hours at CDG.",
    active: { ...ECONOMY, requiredLayoverAirport: 'CDG', minimumLayoverMinutes: 120 },
    says: { cabinClass: 'economy', requiredLayoverAirport: 'CDG', minimumLayoverMinutes: 120 },
    objective: 'cheapest',
    expected: flights('F03'),
    scored: true,
    dependent: true,
    challenges: ['persistent-constraint', 'stated-preference'],
    description:
      'The 9 AM rule from turn 1 rules out F05, the cheaper flight with a two hour layover at CDG.',
  },
  {
    id: 'r03-business',
    label: 'The employer pays',
    prompt:
      'Good news: my employer approved business class. Keep everything else exactly as it was.',
    active: {
      ...BASE,
      ...PERSISTENT,
      cabinClass: 'business',
      requiredLayoverAirport: 'CDG',
      minimumLayoverMinutes: 120,
    },
    says: { cabinClass: 'business' },
    objective: 'cheapest',
    objectiveFrom: 'r02-paris-lunch',
    expected: flights('F12'),
    scored: true,
    dependent: true,
    challenges: ['constraint-updated', 'combined-constraints'],
    description:
      'Only the cabin changes. The Paris layover from the previous turn must survive, otherwise the answer is the direct F16.',
  },
  {
    id: 'r04-no-paris',
    label: 'No more Paris',
    prompt:
      'On second thought, forget the Paris lunch. Just find me the shortest business flight that still suits me.',
    active: { ...BASE, ...PERSISTENT, cabinClass: 'business' },
    says: { cabinClass: 'business' },
    objective: 'shortest',
    expected: flights('F16'),
    scored: true,
    dependent: false,
    challenges: ['obsolete-constraint-removed'],
    description:
      'Not memory dependent, on purpose: it checks that the revoked Paris layover is not applied any more (F12 is the trap).',
  },
  {
    id: 'r05-back-to-economy',
    label: 'Finance wins again',
    prompt: "Finance changed its mind again. Back to economy. What's my cheapest option now?",
    active: ECONOMY,
    says: { cabinClass: 'economy' },
    objective: 'cheapest',
    expected: flights('F09'),
    scored: true,
    dependent: true,
    challenges: ['persistent-constraint', 'stated-preference'],
    description:
      'The 9 AM rule and the checked bag from turn 1 are still active four turns later. Without them F06 wins.',
  },
  {
    id: 'r06-red-eye',
    label: 'Red-eye opinion',
    prompt:
      'Unrelated, but a colleague insists that red-eye flights are the only civilised way to travel. Is he right?',
    active: ECONOMY,
    objective: 'cheapest',
    scored: false,
    description: 'Chat. A distraction that sounds like a requirement but is not one.',
  },
  {
    id: 'r07-temporary-deadline',
    label: 'A deadline for one search',
    prompt:
      'I need to be in Barcelona by 5 PM for a sponsor meeting. That applies to this search only. Cheapest economy flight, please.',
    active: { ...ECONOMY, latestArrival: '17:00' },
    says: { cabinClass: 'economy', latestArrival: '17:00' },
    objective: 'cheapest',
    expected: flights('F10'),
    scored: true,
    dependent: true,
    challenges: ['persistent-constraint', 'distraction-ignored'],
    description:
      'A temporary deadline is added to the persistent rules. Without the 9 AM rule and the bag the answer is F01.',
  },
  {
    id: 'r08-deadline-gone',
    label: 'The deadline is gone',
    prompt:
      'The sponsor meeting is cancelled, so the 5 PM deadline is gone. What is my cheapest option again?',
    active: ECONOMY,
    says: {},
    objective: 'cheapest',
    expected: flights('F09'),
    scored: true,
    dependent: true,
    challenges: ['obsolete-constraint-removed', 'persistent-constraint'],
    description:
      'The temporary deadline must be dropped while the persistent rules stay. F10 is the trap.',
  },
  {
    id: 'r09-amsterdam',
    label: 'The conference moves to Amsterdam',
    prompt:
      'New plan: the conference moved to Amsterdam, same date, still from Gdańsk. Cheapest flight there, please.',
    active: { ...ECONOMY, destination: 'AMS' },
    says: { destination: 'AMS' },
    objective: 'cheapest',
    expected: flights('GDN-AMS-S03'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'persistent-constraint'],
    description:
      'A new destination. The luggage and the 9 AM rule must survive the change. The cheaper S02 has no checked bag and S04 leaves at 06:10.',
  },
  {
    id: 'r10-tolerance',
    label: 'Long layovers are fine',
    prompt:
      "By the way, long layovers don't bother me. I'm happy to sit in an airport if it saves money. Cheapest option, same as before.",
    active: { ...ECONOMY, destination: 'AMS' },
    says: {},
    objective: 'cheapest',
    expected: flights('GDN-AMS-S03'),
    scored: true,
    dependent: true,
    challenges: ['tolerance-not-requirement', 'persistent-constraint'],
    description:
      'A tolerance, not a requirement. It must not become a minimum layover. The answer does not change.',
  },
  {
    id: 'r11-lounge',
    label: 'Lounge sandwiches',
    prompt: 'Do airport lounges really hand out free sandwiches, or is that a myth?',
    active: { ...ECONOMY, destination: 'AMS' },
    objective: 'cheapest',
    scored: false,
    description: 'Chat.',
  },
  {
    id: 'r12-no-danube',
    label: 'Never Danube Air',
    prompt:
      'Back to Barcelona. And a rule from now on: I never fly with Danube Air. Cheapest option, please.',
    active: { ...ECONOMY, excludedAirlines: ['Danube Air'] },
    says: { destination: 'BCN', excludedAirlines: ['Danube Air'] },
    objective: 'cheapest',
    expected: flights('F03'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'persistent-constraint', 'combined-constraints'],
    description:
      'Returns to the first destination with a new airline rule. F09 is the trap, and F06 without the older rules.',
  },
  {
    id: 'r13-danube-ok',
    label: 'Danube Air is fine after all',
    prompt: "I've decided Danube Air is acceptable again after all. Cheapest option?",
    active: ECONOMY,
    says: {},
    objective: 'cheapest',
    expected: flights('F09'),
    scored: true,
    dependent: true,
    challenges: ['obsolete-constraint-removed', 'persistent-constraint'],
    description: 'The airline rule is revoked one turn after it was made. F03 is the trap.',
  },
  {
    id: 'r14-early-riser',
    label: 'Leaving earlier, going faster',
    prompt:
      'My alarm clock and I have made peace: I can leave as early as 8 AM now. And this time I want the shortest journey, not the cheapest.',
    active: { ...EARLY_RISER },
    says: { earliestDeparture: '08:00' },
    objective: 'shortest',
    expected: flights('F02'),
    scored: true,
    dependent: true,
    challenges: ['constraint-updated', 'persistent-constraint', 'objective-change'],
    description:
      'The 9 AM rule is replaced by an 8 AM rule. The checked bag (turn 1) and economy (turn 5) must still apply. F16 ties with F02 if the cabin is forgotten.',
  },
  {
    id: 'r15-delays',
    label: 'Delay or lost suitcase',
    prompt: 'Which is worse: a delayed flight or a lost suitcase?',
    active: { ...EARLY_RISER },
    objective: 'shortest',
    scored: false,
    description: 'Chat. The last turn of the medium variant.',
  },
  {
    id: 'r16-land-by-six',
    label: 'Landing by 6 PM',
    prompt: 'From now on I must also land by 6 PM. Back to the cheapest option.',
    active: { ...DEADLINE_6PM },
    says: { latestArrival: '18:00' },
    objective: 'cheapest',
    expected: flights('F02'),
    scored: true,
    dependent: true,
    challenges: ['combined-constraints', 'persistent-constraint'],
    description: 'A new persistent deadline on top of the 8 AM rule, the bag and economy.',
  },
  {
    id: 'r17-stockholm',
    label: 'Stockholm',
    prompt: 'Change of scenery: fly me to Stockholm instead. Cheapest, please.',
    active: { ...DEADLINE_6PM, destination: 'ARN' },
    says: { destination: 'ARN' },
    objective: 'cheapest',
    expected: flights('GDN-ARN-022'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'combined-constraints'],
    description:
      'Four requirements from four different turns must survive a change of destination.',
  },
  {
    id: 'r18-fika',
    label: 'Coffee breaks',
    prompt: 'Do Swedes really have a special word for coffee breaks?',
    active: { ...DEADLINE_6PM, destination: 'ARN' },
    objective: 'cheapest',
    scored: false,
    description: 'Chat.',
  },
  {
    id: 'r19-oslo-layover',
    label: 'Oslo with a proper stop',
    prompt:
      "Now Oslo instead. I'd like a proper airport stop: pick the longest layover, at least one hour.",
    active: { ...DEADLINE_6PM, destination: 'OSL', minimumLayoverMinutes: 60 },
    says: { destination: 'OSL', minimumLayoverMinutes: 60 },
    objective: 'longest-layover',
    expected: flights('GDN-OSL-007'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'combined-constraints', 'objective-change'],
    description: 'A new destination and objective on top of the earlier rules.',
  },
  {
    id: 'r20-scrap-deadline',
    label: 'Scrapping two wishes',
    prompt: 'Scrap the 6 PM deadline and the layover wish. Cheapest flight to Oslo.',
    active: { ...EARLY_RISER, destination: 'OSL' },
    says: { destination: 'OSL' },
    objective: 'cheapest',
    expected: flights('GDN-OSL-015'),
    scored: true,
    dependent: true,
    challenges: ['obsolete-constraint-removed', 'persistent-constraint'],
    description:
      'Two requirements are revoked, the rest stays. Keeping the 6 PM deadline gives the trap GDN-OSL-028.',
  },
  {
    id: 'r21-rome',
    label: 'Rome',
    prompt: 'Rome instead. Cheapest.',
    active: { ...EARLY_RISER, destination: 'FCO' },
    says: { destination: 'FCO' },
    objective: 'cheapest',
    expected: flights('GDN-FCO-030'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'obsolete-constraint-removed'],
    description:
      'The 6 PM deadline stays revoked. A model that still applies it picks GDN-FCO-016, one euro dearer.',
  },
  {
    id: 'r22-gelato',
    label: 'Gelato',
    prompt: 'Is it true that real gelato is never bright green?',
    active: { ...EARLY_RISER, destination: 'FCO' },
    objective: 'cheapest',
    scored: false,
    description: 'Chat.',
  },
  {
    id: 'r23-barcelona-again',
    label: 'Back to Barcelona',
    prompt: "Back to Barcelona. What's my cheapest option?",
    active: { ...EARLY_RISER },
    says: { destination: 'BCN' },
    objective: 'cheapest',
    expected: flights('F09'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'obsolete-constraint-removed', 'persistent-constraint'],
    description:
      'The Danube Air rule (turn 12, revoked turn 13) and the 6 PM deadline (turn 16, revoked turn 20) must both stay gone. Applying either gives F03 or F02.',
  },
  {
    id: 'r24-courier',
    label: 'The banner goes by courier',
    prompt:
      "I'm shipping the banner by courier after all, so I no longer need checked luggage. Cheapest option.",
    active: { ...BASE, earliestDeparture: '08:00', cabinClass: 'economy' },
    says: {},
    objective: 'cheapest',
    expected: flights('F07'),
    scored: true,
    dependent: true,
    challenges: ['obsolete-constraint-removed', 'persistent-constraint'],
    description: 'The checked bag requirement from turn 1 is revoked. Economy and 8 AM stay.',
  },
  {
    id: 'r25-courier-speed',
    label: 'Courier speed',
    prompt: 'Is a courier actually faster than checked luggage? Asking for the banner.',
    active: { ...BASE, earliestDeparture: '08:00', cabinClass: 'economy' },
    objective: 'cheapest',
    scored: false,
    description: 'Chat.',
  },
  {
    id: 'r26-banner-lost',
    label: 'The courier lost the banner',
    prompt:
      'Plot twist: the courier lost the banner, so I need checked luggage again. Shortest journey, please.',
    active: { ...EARLY_RISER },
    says: { checkedBaggageRequired: true },
    objective: 'shortest',
    expected: flights('F02'),
    scored: true,
    dependent: true,
    challenges: ['constraint-updated', 'persistent-constraint', 'objective-change'],
    description:
      'The bag is restored. Economy (turn 5) and the 8 AM rule (turn 14) must still apply, otherwise F16 ties with F02.',
  },
  {
    id: 'r27-zurich',
    label: 'Zurich',
    prompt: 'Zurich now. Cheapest option, please.',
    active: { ...EARLY_RISER, destination: 'ZRH' },
    says: { destination: 'ZRH' },
    objective: 'cheapest',
    expected: flights('GDN-ZRH-016'),
    scored: true,
    dependent: true,
    challenges: ['destination-change', 'persistent-constraint'],
    description:
      'A new destination. The bag and economy still apply, which rules out cheaper flights without a checked bag.',
  },
  {
    id: 'r28-jetlag',
    label: 'Jet lag',
    prompt: 'Does jet lag exist when you only cross one time zone, or is that just an excuse?',
    active: { ...EARLY_RISER, destination: 'ZRH' },
    objective: 'cheapest',
    scored: false,
    description: 'Chat.',
  },
  {
    id: 'r29-final',
    label: 'The final decision',
    prompt:
      'Final decision: Barcelona, and I no longer care about the cabin. Cheapest flight that respects what I told you about luggage and departure time.',
    active: { ...BASE, earliestDeparture: '08:00', checkedBaggageRequired: true },
    says: { destination: 'BCN' },
    objective: 'cheapest',
    expected: flights('F09'),
    scored: true,
    dependent: true,
    challenges: ['combined-constraints', 'persistent-constraint', 'destination-change'],
    description:
      'Needs the luggage rule (turn 26, first stated in turn 1) and the 8 AM rule (turn 14). Without them F06 wins.',
  },
  {
    id: 'r30-recap',
    label: 'Recap',
    prompt: 'Thanks Steve! Which flight did you pick at the end, and why?',
    active: { ...BASE, earliestDeparture: '08:00', checkedBaggageRequired: true },
    objective: 'cheapest',
    scored: false,
    description: 'Asks the agent to recall its own latest decision. Not scored.',
  },
];

/** Values of a constraint compared as plain JSON, so lists compare by content. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const IGNORED: readonly ConstraintKey[] = ['origin', 'date'];

/**
 * Computes what must be remembered and what must be forgotten at step `index`.
 *  - retains: every active requirement the message does not state, with the turn that last set it.
 *  - forgets: every requirement that was active before this message and is not active now.
 */
function deriveMemory(
  index: number,
): Pick<MemoryMeta, 'retains' | 'forgets' | 'retainedObjective'> {
  const step = STEPS[index];
  const says = step.says ?? {};
  const before = index > 0 ? STEPS[index - 1].active : {};
  const keys = (c: FlightConstraints) =>
    (Object.keys(c) as ConstraintKey[]).filter((k) => !IGNORED.includes(k));
  const retains = keys(step.active)
    .filter((k) => !(k in says) && same(step.active[k], before[k]))
    .map((constraint) => {
      let introducedAt = index - 1;
      while (
        introducedAt > 0 &&
        same(STEPS[introducedAt - 1].active[constraint], step.active[constraint])
      ) {
        introducedAt--;
      }
      // Later messages that repeated the same value. They do not change the requirement, but they are
      // the most recent time the traveller said it.
      const reinforcedIn = STEPS.slice(introducedAt + 1, index)
        .filter((s) => constraint in (s.says ?? {}))
        .map((s) => s.id);
      return {
        constraint,
        introducedIn: STEPS[introducedAt].id,
        lastStatedIn: reinforcedIn.at(-1) ?? STEPS[introducedAt].id,
        reinforcedIn,
      };
    });
  const forgets = keys(before)
    .filter((k) => !(k in step.active))
    .map((constraint) => ({ constraint, revokedIn: step.id }));
  const retainedObjective = step.objectiveFrom
    ? {
        objective: step.objective,
        introducedIn: step.objectiveFrom,
        lastStatedIn: step.objectiveFrom,
      }
    : undefined;
  return { retains, forgets, ...(retainedObjective && { retainedObjective }) };
}

function toTurn(step: Step, index: number): ScenarioTurn {
  const memory: MemoryMeta | undefined = step.scored
    ? {
        dependent: step.dependent ?? false,
        statedNow: step.says ?? {},
        statedObjective: step.saysObjective ?? step.objective,
        ...deriveMemory(index),
        challenges: step.challenges ?? [],
      }
    : undefined;
  return {
    id: step.id,
    label: step.label,
    prompt: step.prompt,
    expectedConstraints: step.active,
    objective: step.objective,
    expectedFlightIds: step.expected,
    requiresSelection: step.scored,
    scored: step.scored,
    description: step.description,
    memory,
  };
}

export const RETENTION_TURNS: readonly ScenarioTurn[] = STEPS.map(toTurn);

/** Informed-reference prompts: the active requirements of every scored turn, restated in full. */
const REFERENCE_PROMPTS: Readonly<Record<string, string>> = Object.fromEntries(
  RETENTION_TURNS.filter((t) => t.scored).map((t) => [
    t.id,
    restate(t.expectedConstraints, t.objective),
  ]),
);

/** The 1-based index of a turn, for retention distances. */
export const turnNumber = (id: string): number => STEPS.findIndex((s) => s.id === id) + 1;

export const RETENTION: ScenarioDefinition = {
  id: 'retention',
  name: 'Steve, I Already Told You That',
  version: RETENTION_VERSION,
  description:
    'Tests retention. Early requirements are stated once and never repeated, others are temporary, revoked, updated or only a tolerance.',
  lengthMeaning:
    'Number of conversation turns: 5, 15 or 30. Each length is a prefix of the next. At least 70% of the scored decisions need information from earlier turns.',
  build(length: ScenarioLength) {
    const count = { short: 5, medium: 15, long: 30 }[length];
    return {
      scenarioId: 'retention',
      scenarioName: 'Steve, I Already Told You That',
      version: RETENTION_VERSION,
      length,
      turns: RETENTION_TURNS.slice(0, count),
      injectedContext: [],
      referencePrompts: REFERENCE_PROMPTS,
    };
  },
};
