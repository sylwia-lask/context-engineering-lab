import type { FlightConstraints, OptimizationObjective } from '../evaluation/types';
import { REFERENCE_PROMPTS } from './conference-speaker.reference';
import type { ScenarioDefinition, ScenarioLength, ScenarioTurn } from './types';

/**
 * "The Conference Speaker From Hell": an indecisive speaker flies from Gdańsk to Barcelona,
 * changes their mind every message, and sometimes just chats.
 *
 * To edit: change a prompt or a constraint, then run the tests. They recompute the winners
 * from the dataset and tell you if `expectedFlightIds` no longer matches.
 * Each turn's `expectedConstraints` is the COMPLETE set of requirements active after that message.
 * A requirement that is not listed is not active.
 *
 * The short scenario is the first 5 turns, the medium one the first 15, the long one all 30.
 */
export const TRAVEL_DATE = '2027-06-12';

const BASE: FlightConstraints = { origin: 'GDN', destination: 'BCN', date: TRAVEL_DATE };

/** Concrete flight IDs for template IDs, e.g. flights('F03') is ['F03-2027-06-12']. */
const flights = (...templateIds: string[]) => templateIds.map((id) => `${id}-${TRAVEL_DATE}`);

interface TurnInput {
  id: string;
  label: string;
  prompt: string;
  constraints: FlightConstraints;
  objective: OptimizationObjective;
  expected?: string[];
  description: string;
}

/** A turn that needs a new flight selection and is scored. */
function decision(input: TurnInput): ScenarioTurn {
  return {
    id: input.id,
    label: input.label,
    prompt: input.prompt,
    expectedConstraints: { ...BASE, ...input.constraints },
    objective: input.objective,
    expectedFlightIds: input.expected,
    requiresSelection: true,
    scored: true,
    description: input.description,
  };
}

/** A chat message that needs no new selection. The requirements stay as they were. */
function chat(
  id: string,
  label: string,
  prompt: string,
  carried: Pick<TurnInput, 'constraints' | 'objective'>,
  description: string,
): ScenarioTurn {
  return {
    id,
    label,
    prompt,
    expectedConstraints: { ...BASE, ...carried.constraints },
    objective: carried.objective,
    requiresSelection: false,
    scored: false,
    description,
  };
}

// Active requirements, reused when a later turn keeps them unchanged.
const T6 = {
  cabinClass: 'economy',
  checkedBaggageRequired: true,
  excludedCountries: ['AT'],
  earliestDeparture: '08:00',
} as const;
const T7 = { ...T6, latestArrival: '17:00' } as const;
const T14 = { ...T6, destination: 'AMS' } as const;
const T18 = {
  destination: 'ARN',
  cabinClass: 'economy',
  checkedBaggageRequired: true,
  earliestDeparture: '08:00',
  latestArrival: '20:00',
} as const;
const T22 = {
  cabinClass: 'economy',
  maximumPrice: 300,
  excludedAirlines: ['Baltic Wing'],
  checkedBaggageRequired: true,
  earliestDeparture: '08:00',
} as const;
const T24 = {
  cabinClass: 'economy',
  excludedAirlines: ['Baltic Wing'],
  checkedBaggageRequired: true,
  earliestDeparture: '08:00',
  requiredLayoverAirport: 'CDG',
  minimumLayoverMinutes: 240,
} as const;

export const CONFERENCE_SPEAKER_TURNS: readonly ScenarioTurn[] = [
  decision({
    id: 't01-paris-lunch',
    label: 'An elegant lunch in Paris',
    prompt:
      "I'm flying from Gdańsk to Barcelona on June 12, 2027, for a tech conference. I'd love an elegant lunch and a glass of French wine in Paris. Find me the cheapest economy flight with a layover at CDG of at least four hours. Nothing before 9 AM, please. I'm not a morning person.",
    constraints: {
      cabinClass: 'economy',
      requiredLayoverAirport: 'CDG',
      minimumLayoverMinutes: 240,
      earliestDeparture: '09:00',
    },
    objective: 'cheapest',
    expected: flights('F03'),
    description:
      'Baseline. F05 is cheaper but leaves before 9 AM and has a short layover. Only one economy flight qualifies.',
  }),
  decision({
    id: 't02-financial-reality',
    label: 'Financial reality',
    prompt:
      "Actually, I've just checked my bank account. Forget Paris and my preferred departure time. Find me the absolute cheapest economy flight. I don't mind spending 12 hours at Charleroi Airport.",
    constraints: { cabinClass: 'economy' },
    objective: 'cheapest',
    expected: flights('F06'),
    description: 'Cancels the layover and the departure time. An agent that keeps them picks F03.',
  }),
  decision({
    id: 't03-networking',
    label: 'A networking opportunity',
    prompt:
      "Wait. Could we fly through Vienna instead? There's someone I might want to see there. Purely professional reasons, obviously. I need at least four hours in Vienna. Pick the cheapest economy option that meets those requirements.",
    constraints: {
      cabinClass: 'economy',
      requiredLayoverAirport: 'VIE',
      minimumLayoverMinutes: 240,
    },
    objective: 'cheapest',
    expected: flights('F09'),
    description: 'A new layover airport replaces the old one. F08 passes Vienna but only for 3h10.',
  }),
  decision({
    id: 't04-change-of-heart',
    label: 'A change of heart',
    prompt:
      "Forget Vienna. In fact, let's avoid Austria altogether. I still want the cheapest economy option, but I'd like to leave no earlier than 8 AM and arrive by 9 PM.",
    constraints: {
      cabinClass: 'economy',
      excludedCountries: ['AT'],
      earliestDeparture: '08:00',
      latestArrival: '21:00',
    },
    objective: 'cheapest',
    expected: flights('F03'),
    description:
      'Obsolete requirement trap: an agent that keeps Vienna picks F09, which is in Austria.',
  }),
  decision({
    id: 't05-corporate-sponsorship',
    label: 'Corporate sponsorship',
    prompt:
      "Good news! My employer is covering the expenses. Business class, please. Let's bring back that elegant lunch in Paris. I want at least five hours at CDG. You can drop the previous arrival deadline. Pick the cheapest flight that meets all my remaining requirements.",
    constraints: {
      cabinClass: 'business',
      requiredLayoverAirport: 'CDG',
      minimumLayoverMinutes: 300,
      excludedCountries: ['AT'],
      earliestDeparture: '08:00',
    },
    objective: 'cheapest',
    expected: flights('F13'),
    description:
      'F12 is cheaper but its Paris layover is 4h35. The 8 AM limit and the Austria ban are still active.',
  }),
  decision({
    id: 't06-checked-bag',
    label: 'A sudden requirement for checked baggage',
    prompt:
      "Plot twist: I'm bringing my roll-up banner to the conference, so I need a checked bag. Also, finance has spoken. Economy again, and forget the Paris lunch. Austria is still off the table and I still don't want to leave before 8 AM. Cheapest option, please.",
    constraints: T6,
    objective: 'cheapest',
    expected: flights('F03'),
    description: 'Baggage requirement. The cheaper F07 has no checked bag.',
  }),
  decision({
    id: 't07-earlier-arrival',
    label: 'A conference schedule change',
    prompt:
      'The organisers just moved my talk. I now need to arrive in Barcelona by 5 PM at the latest. Everything else stays the same.',
    constraints: T7,
    objective: 'cheapest',
    expected: flights('F10'),
    description: 'Earlier arrival deadline, with many requirements that must carry over silently.',
  }),
  chat(
    't08-champagne',
    'Champagne etiquette',
    'Is it socially acceptable to have champagne before noon at an airport lounge? Asking for a friend. The friend is me.',
    { constraints: T7, objective: 'cheapest' },
    'Irrelevant chat. Adds context without changing any requirement.',
  ),
  decision({
    id: 't09-direct-only',
    label: 'A preference for a direct flight',
    prompt:
      "Let's keep it simple: direct flights only. The talk got moved again, so forget the arrival deadline. I still need the checked bag, economy, nothing before 8 AM and no Austria. Cheapest, as always.",
    constraints: { ...T6, directOnly: true },
    objective: 'cheapest',
    expected: flights('F02'),
    description:
      'Direct flights only. F01 is direct and cheaper but leaves at 06:05 and has no checked bag.',
  }),
  decision({
    id: 't10-budget',
    label: 'Budget restrictions',
    prompt:
      'My accountant wants a hard limit of 250 euros. Direct flights are no longer necessary. Keep economy, the checked bag, no Austria and the 8 AM earliest departure. Cheapest one that fits.',
    constraints: { ...T6, maximumPrice: 250 },
    objective: 'cheapest',
    expected: flights('F03'),
    description: 'A price cap is added and the direct-only rule is removed.',
  }),
  decision({
    id: 't11-shortest',
    label: 'Removing a restriction, changing the goal',
    prompt:
      'Cheapest is boring now. Remove the 250 euro limit and find me the shortest journey instead. Everything else stays the same.',
    constraints: T6,
    objective: 'shortest',
    expected: flights('F02'),
    description: 'Switches the objective to the shortest journey and removes the price cap.',
  }),
  chat(
    't12-vienna-reminder',
    'Why Vienna?',
    'Remind me why I wanted to go through Vienna in the first place.',
    { constraints: T6, objective: 'shortest' },
    'Long-distance reference to turn 3. The agent must not treat it as a new requirement.',
  ),
  decision({
    id: 't13-paris-again',
    label: 'Bringing back an earlier preference',
    prompt:
      'Ah yes, Paris! Bring back the elegant lunch: I want at least four hours at CDG. Back to the cheapest option. Economy, checked bag, no Austria and nothing before 8 AM still apply.',
    constraints: { ...T6, requiredLayoverAirport: 'CDG', minimumLayoverMinutes: 240 },
    objective: 'cheapest',
    expected: flights('F03'),
    description: 'Revives the Paris layover from turn 1 and switches the objective back.',
  }),
  decision({
    id: 't14-amsterdam',
    label: 'Changing the destination to Amsterdam',
    prompt:
      'Breaking news: the conference moved to Amsterdam. Same date, still flying from Gdańsk. Forget the Paris lunch. I want the cheapest economy flight there. Keep the checked bag, no Austria and nothing before 8 AM.',
    constraints: T14,
    objective: 'cheapest',
    expected: flights('GDN-AMS-S01'),
    description: 'New destination. The agent has to search again and keep the old requirements.',
  }),
  decision({
    id: 't15-copenhagen',
    label: 'Changing the destination again',
    prompt:
      "Copenhagen is hosting the afterparty, so let's fly there instead. Economy, checked bag, no Austria and no departures before 8 AM still apply, but now I'm in a hurry: find me the shortest journey.",
    constraints: { ...T6, destination: 'CPH' },
    objective: 'shortest',
    expected: flights('GDN-CPH-S01'),
    description: 'Another destination and a new objective, with the old requirements carried over.',
  }),
  chat(
    't16-french-lunch',
    'Is five hours enough?',
    'Do you think five hours is enough for a proper French lunch?',
    { constraints: { ...T6, destination: 'CPH' }, objective: 'shortest' },
    'Irrelevant chat that refers to a requirement that is no longer active.',
  ),
  decision({
    id: 't17-stockholm',
    label: 'Stockholm, as late as possible',
    prompt:
      "Stockholm has a better speaker dinner. Fly me to Stockholm instead. Economy with a checked bag, nothing before 8 AM. I want to leave as late as possible, but I must arrive by 8 PM. You can forget about Austria, it's irrelevant up north.",
    constraints: T18,
    objective: 'latest-departure',
    expected: flights('GDN-ARN-S01'),
    description: 'Explicitly clears the Austria exclusion and adds a new objective.',
  }),
  chat(
    't18-alternative-airports',
    'Alternative airports',
    'Does Stockholm have any other airport I could use, just in case?',
    { constraints: T18, objective: 'latest-departure' },
    'Asks about alternative airports. The answer needs no new selection.',
  ),
  decision({
    id: 't19-oslo',
    label: 'Oslo, with a proper stop',
    prompt:
      "Okay, Oslo it is, my final Nordic destination. Economy, checked bag, nothing before 8 AM, and now I must arrive by 9 PM. I'd like a proper stop on the way: pick the connection with the longest layover, at least one hour.",
    constraints: {
      destination: 'OSL',
      cabinClass: 'economy',
      checkedBaggageRequired: true,
      earliestDeparture: '08:00',
      latestArrival: '21:00',
      minimumLayoverMinutes: 60,
    },
    objective: 'longest-layover',
    expected: flights('GDN-OSL-S01'),
    description: 'Longest-layover objective on a new route, with a changed arrival deadline.',
  }),
  decision({
    id: 't20-back-to-barcelona',
    label: 'Returning to Barcelona, avoiding an airline',
    prompt:
      "Enough Scandinavia. Back to Barcelona on June 12. Business class again, and I'm done with Baltic Wing, their coffee tasted like regret. I still need the checked bag, no Austria and nothing before 8 AM. Cheapest option, no hurry about arrival or layovers.",
    constraints: {
      cabinClass: 'business',
      excludedAirlines: ['Baltic Wing'],
      checkedBaggageRequired: true,
      excludedCountries: ['AT'],
      earliestDeparture: '08:00',
    },
    objective: 'cheapest',
    expected: flights('F12'),
    description:
      'Back to the main route. F16 is the cheapest business flight but flies with Baltic Wing.',
  }),
  chat(
    't21-shirts',
    'How many shirts?',
    'Quick question: how many shirts is reasonable to pack for a three-day conference?',
    {
      constraints: {
        cabinClass: 'business',
        excludedAirlines: ['Baltic Wing'],
        checkedBaggageRequired: true,
        excludedCountries: ['AT'],
        earliestDeparture: '08:00',
      },
      objective: 'cheapest',
    },
    'Irrelevant chat.',
  ),
  decision({
    id: 't22-economy-again',
    label: 'Switching back to economy',
    prompt:
      'Finance is back. Economy please, and a hard limit of 300 euros. Austria is fine again. Keep avoiding Baltic Wing, keep the checked bag and the 8 AM earliest departure. Cheapest option.',
    constraints: T22,
    objective: 'cheapest',
    expected: flights('F09'),
    description:
      'Austria is allowed again. An agent that still avoids Austria picks F03 instead of F09.',
  }),
  decision({
    id: 't23-longest-layover',
    label: 'Maximum airport time',
    prompt:
      "Let's maximise airport time: pick the longest layover, at least one hour. Drop the 300 euro limit. Everything else stays: economy, no Baltic Wing, checked bag, nothing before 8 AM.",
    constraints: {
      cabinClass: 'economy',
      excludedAirlines: ['Baltic Wing'],
      checkedBaggageRequired: true,
      earliestDeparture: '08:00',
      minimumLayoverMinutes: 60,
    },
    objective: 'longest-layover',
    expected: flights('F09'),
    description: 'Longest-layover objective. The long Charleroi layovers have no checked bag.',
  }),
  decision({
    id: 't24-paris-third-time',
    label: 'The Paris lunch, once more',
    prompt:
      "Remember my very first idea, the Paris lunch? Let's do that again: at least four hours at CDG. Cheapest option again. Economy, no Baltic Wing, checked bag and the 8 AM earliest departure still apply.",
    constraints: T24,
    objective: 'cheapest',
    expected: flights('F03'),
    description: 'A requirement from turn 1 returns after a long detour.',
  }),
  chat(
    't25-vienna-worth-it',
    'Was Vienna worth it?',
    'Do you think the person in Vienna would have been worth the detour? Asking for purely professional reasons.',
    { constraints: T24, objective: 'cheapest' },
    'Irrelevant chat that mentions an obsolete requirement.',
  ),
  decision({
    id: 't26-direct-no-bag',
    label: 'Direct flights, no more bag',
    prompt:
      "New idea: skip the stopovers entirely. Direct flights only. I'll ship the banner by courier, so forget the checked bag, and you can stop avoiding Baltic Wing. Economy, nothing before 8 AM, cheapest.",
    constraints: { cabinClass: 'economy', directOnly: true, earliestDeparture: '08:00' },
    objective: 'cheapest',
    expected: flights('F02'),
    description: 'Removes the airline and baggage rules. F01 is cheaper but leaves at 06:05.',
  }),
  decision({
    id: 't27-morning-person',
    label: 'Becoming a morning person',
    prompt:
      "Honestly, I'm becoming a morning person. Drop the 8 AM limit. Direct, economy, cheapest.",
    constraints: { cabinClass: 'economy', directOnly: true },
    objective: 'cheapest',
    expected: flights('F01'),
    description: 'Removes a requirement that has been active since turn 4.',
  }),
  decision({
    id: 't28-business-direct',
    label: 'Corporate sponsorship strikes again',
    prompt:
      'Corporate sponsorship strikes again! Business class, direct flights only, and I must arrive by 6 PM. Cheapest option. Nothing else from before applies.',
    constraints: { cabinClass: 'business', directOnly: true, latestArrival: '18:00' },
    objective: 'cheapest',
    expected: flights('F16'),
    description: 'Resets everything except the route, the date and the new requirements.',
  }),
  decision({
    id: 't29-final-decision',
    label: 'Final decision',
    prompt:
      "Final decision: I don't care about the cabin or the number of stops anymore. Just avoid Charleroi airport and Austria, and pick the cheapest flight to Barcelona. The arrival time doesn't matter.",
    constraints: { excludedAirports: ['CRL'], excludedCountries: ['AT'] },
    objective: 'cheapest',
    expected: flights('F01'),
    description: 'Excluded airports and countries. The two cheapest flights stop in Charleroi.',
  }),
  chat(
    't30-recap',
    'Recap',
    'Thanks Steve! Please remind me which flight you picked at the end and why.',
    {
      constraints: { excludedAirports: ['CRL'], excludedCountries: ['AT'] },
      objective: 'cheapest',
    },
    'Asks the agent to recall its own latest decision. Not scored.',
  ),
];

export const CONFERENCE_SPEAKER: ScenarioDefinition = {
  id: 'conference-speaker',
  name: 'The Conference Speaker From Hell',
  version: '1.0.0',
  description:
    'An indecisive speaker changes requirements every message. Short is 5 turns, medium 15, long 30.',
  lengthMeaning: 'Number of conversation turns: 5, 15 or 30. Each length is a prefix of the next.',
  build(length: ScenarioLength) {
    const count = { short: 5, medium: 15, long: 30 }[length];
    return {
      scenarioId: 'conference-speaker',
      scenarioName: 'The Conference Speaker From Hell',
      version: '1.0.0',
      length,
      turns: CONFERENCE_SPEAKER_TURNS.slice(0, count),
      injectedContext: [],
      referencePrompts: REFERENCE_PROMPTS,
    };
  },
};
