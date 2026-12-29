import { FlightTools } from '../agent/flights/flight-tools';
import { airportByCode } from '../agent/flights/airports';
import type { InjectedTurn } from './types';

/**
 * Deterministic, neutral filler for the "same task, more context" scenario.
 *
 * Rules that keep the filler from becoming a second experimental variable:
 *  - It never mentions the Gdańsk to Barcelona task, a flight ID, a preference of the traveller or
 *    one of the requirements of the decision.
 *  - The assistant's lines neither refuse to select a flight nor select one, and they do not repeat
 *    requirements. They only acknowledge, so the filler does not teach the model to skip selectFlight.
 *  - Tool results are produced by the real flight tools, on routes other than the decision route, so
 *    they look exactly like real tool output.
 *  - The amount is configurable. The filler grows turn by turn until an estimate of its size reaches
 *    the target. The estimate is only a way to choose a length. The size that matters is the prompt
 *    token count that the API reports, which the benchmark records per turn (contextTokensAtStart).
 *
 * Version 2.0.0 replaced the first filler, whose assistant lines said "I will not recommend" and
 * "I am not selecting any of these". Results from the old filler are not comparable.
 */
const DATE = '2027-06-12';
const CHARS_PER_TOKEN = 3.5;

const CHAT: readonly (readonly [string, string])[] = [
  [
    'What is a good icebreaker for a talk about prompt caching?',
    'Mention the invoice. Everyone wakes up when money is involved.',
  ],
  [
    'Do you think a conference lanyard counts as a fashion accessory?',
    'Only if it is worn with confidence.',
  ],
  [
    'Is it rude to rehearse a talk in the airport lounge?',
    'Only if you do the dramatic pauses out loud.',
  ],
  ['How many slides is too many slides?', 'If the audience can hear the clicking, it is too many.'],
  [
    'Should I bring a backup laptop?',
    'Yes. And a backup for the backup, because conference Wi-Fi has a sense of humour.',
  ],
  [
    'What is the best way to survive a three-hour panel discussion?',
    'Water, a notebook, and a firm belief that the moderator will wrap up soon.',
  ],
  [
    'Is it okay to skip the conference dinner?',
    'Socially, no. Medically, a quiet room is sometimes the better choice.',
  ],
  [
    'Do you think my slides need more cat pictures?',
    'Yes. Cats improve every deck. This is not legal advice.',
  ],
  [
    'What should I do if my adapter does not fit the socket?',
    'Ask the hotel reception. They always have a drawer full of adapters.',
  ],
  ['Is a hoodie acceptable stage wear?', 'At a tech conference, it is practically a uniform.'],
  [
    'How do you keep a demo from failing live?',
    'You do not. You keep a recording and a calm face.',
  ],
  [
    'Is it better to open with a joke or with a diagram?',
    'A diagram that looks like a joke covers both.',
  ],
  [
    'What do you say to someone who asks a question that is really a comment?',
    'Thank them, then answer the part that ended with a question mark.',
  ],
  [
    'How early should I arrive at a venue before my session?',
    'Early enough to find the room and late enough to avoid the sound check.',
  ],
  [
    'Are conference tote bags still a thing?',
    'They are the only thing that has survived every trend.',
  ],
  [
    'Should I put my phone number on my last slide?',
    'Put a link. Phone numbers attract surprises.',
  ],
];

/** Routes the filler searches. None of them is the route of the decision (GDN to BCN). */
const SEARCH_ROUTES: readonly (readonly [string, string])[] = [
  ['AMS', 'GDN'],
  ['PRG', 'GDN'],
  ['FCO', 'GDN'],
  ['ZRH', 'GDN'],
  ['MXP', 'GDN'],
  ['MAD', 'GDN'],
  ['BER', 'GDN'],
  ['BRU', 'GDN'],
  ['CPH', 'GDN'],
  ['ARN', 'GDN'],
  ['OSL', 'GDN'],
  ['GRZ', 'GDN'],
  ['GDN', 'PRG'],
  ['GDN', 'FCO'],
  ['GDN', 'ZRH'],
  ['GDN', 'MXP'],
  ['GDN', 'MAD'],
  ['GDN', 'BER'],
];

const city = (code: string) => airportByCode(code).city;

const chat = (id: string, [user, assistant]: readonly [string, string]): InjectedTurn => ({
  id,
  user,
  assistant,
});

const search = (
  id: string,
  [origin, destination]: readonly [string, string],
  round: number,
): InjectedTurn => ({
  id,
  user:
    round === 0
      ? `Out of curiosity, what flights are there from ${city(origin)} to ${city(destination)}?`
      : `Could you check ${city(origin)} to ${city(destination)} once more? I am curious (check ${round + 1}).`,
  toolCalls: [{ name: 'searchFlights', args: { origin, destination, date: DATE } }],
  assistant: 'Here is what the search returned for that route.',
});

/** The i-th filler turn. Even positions search, odd positions chat, so every size has tool output. */
function fillerTurn(i: number): InjectedTurn {
  const id = `f${String(i + 1).padStart(3, '0')}`;
  if (i % 2 === 0) {
    const k = i / 2;
    return search(
      id,
      SEARCH_ROUTES[k % SEARCH_ROUTES.length],
      Math.floor(k / SEARCH_ROUTES.length),
    );
  }
  return chat(id, CHAT[((i - 1) / 2) % CHAT.length]);
}

const tools = new FlightTools('small');
const sizeCache = new Map<string, number>();

/** Rough size of one filler turn in tokens, from the characters of the messages and the real tool result. */
export function estimateTurnTokens(turn: InjectedTurn): number {
  let chars = turn.user.length + turn.assistant.length;
  for (const call of turn.toolCalls ?? []) {
    const key = JSON.stringify(call);
    let size = sizeCache.get(key);
    if (size === undefined) {
      size = JSON.stringify(tools.execute(call.name, call.args)).length;
      sizeCache.set(key, size);
    }
    chars += size + key.length;
  }
  return chars / CHARS_PER_TOKEN;
}

/** The first `count` filler turns. */
export function fillerByCount(count: number): InjectedTurn[] {
  return Array.from({ length: count }, (_, i) => fillerTurn(i));
}

/** Filler that grows until its estimated size reaches `targetTokens`. At least two turns. */
export function fillerByTokens(targetTokens: number): InjectedTurn[] {
  const turns: InjectedTurn[] = [];
  let total = 0;
  while (total < targetTokens || turns.length < 2) {
    const turn = fillerTurn(turns.length);
    turns.push(turn);
    total += estimateTurnTokens(turn);
    if (turns.length > 5000) {
      break;
    }
  }
  return turns;
}

export const FILLER_COUNTS = { short: 2, medium: 8, long: 20 } as const;
