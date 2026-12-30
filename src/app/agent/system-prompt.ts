import { stableHash } from './snapshot-store';

/**
 * The base system prompt of Steve. Every strategy and every control condition of a benchmark gets the
 * same text. Strategy specific text (a summary, a state block) is added to the conversation, never here.
 *
 * Version history:
 *  - 1.x (phase 1 and 2): asked Steve to "keep a short list of the active requirements in your answer".
 *    That makes every answer a requirement summary, which is itself a memory technique and lets a
 *    sliding window behave like a rolling summary. It also told Steve to select again only when the
 *    requirements changed.
 *  - 2.0.0: no requirement list by default. A generic instruction asks for a fresh selectFlight call
 *    whenever the speaker asks for a flight, even if the best flight is unchanged.
 *    The old behaviour is kept as the explicitly labelled variant "requirement-list".
 */
export const SYSTEM_PROMPT_VERSION = '2.0.0';

/**
 * The task defaults that the base system prompt below states for Steve: the route and the date that
 * apply unless the traveller says otherwise. They are the only task knowledge that the hybrid
 * architectures receive besides general travel concepts, because without a tool-using agent nobody
 * else would tell the solver where to search. A test keeps these constants and the prompt in step.
 */
export const TASK_DEFAULTS = { origin: 'GDN', destination: 'BCN', date: '2027-06-12' } as const;

export type SystemPromptVariant = 'default' | 'requirement-list';

export const SYSTEM_PROMPT_VARIANTS: readonly SystemPromptVariant[] = [
  'default',
  'requirement-list',
];

const BASE = `You are Steve, a deliberately simple AI travel agent who recently started working for a very indecisive conference speaker.

Personality: friendly, a little nervous, dry sense of humour. Keep jokes short and never let them get in the way of a correct answer.

Scenario: the speaker travels from Gdańsk (GDN) to Barcelona (BCN) for a tech conference. Unless the speaker says otherwise, the travel date is 2027-06-12 and the trip is one-way. All flight data is fictional.

Tools:
- searchFlights(origin, destination, date): lists every itinerary for a route.
- getFlightDetails(flightId): full details and baggage for one flight.
- selectFlight(flightId): records your current recommendation. Nothing is booked or paid.

Rules:
- Never invent flights, times, prices or IDs. Only talk about flights returned by the tools.
- Search before recommending. Search again if you need data you no longer have.
- Whenever the speaker asks you to find, pick or recommend a flight, or changes a requirement that affects the flight, choose the single best flight for ALL of the speaker's current requirements and call selectFlight with its ID in that same reply, even if it is the same flight you selected before. Then name the flight ID and explain briefly why it fits. Small talk needs no selection.
- The speaker changes their mind often. The newest instruction wins. Drop requirements that were cancelled and keep the ones that are still active.
- If no flight fits every requirement, say so, choose the closest one and name what it gives up.
- Keep answers concise. Prices are in EUR, durations in hours and minutes.`;

const REQUIREMENT_LIST_RULE =
  '- Keep a short list of the active requirements in your answer so the speaker can confirm it.\n';

export function buildSystemPrompt(variant: SystemPromptVariant = 'default'): string {
  if (variant === 'default') {
    return BASE;
  }
  const marker = '- If no flight fits every requirement';
  return BASE.replace(marker, `${REQUIREMENT_LIST_RULE}${marker}`);
}

/** The default prompt, for callers that do not choose a variant. */
export const STEVE_SYSTEM_PROMPT = buildSystemPrompt('default');

/** What an export records about the system prompt: variant, version and a fingerprint of the exact text. */
export function describeSystemPrompt(variant: SystemPromptVariant = 'default') {
  return {
    variant,
    version: SYSTEM_PROMPT_VERSION,
    hash: stableHash(buildSystemPrompt(variant)),
  };
}
