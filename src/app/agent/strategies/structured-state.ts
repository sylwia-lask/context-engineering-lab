import { copyContents, finalAnswer, prependText, splitCurrent, userMessage } from './turns';
import {
  StrategyOutputError,
  resolveSettings,
  type BuiltContext,
  type ContextStrategy,
  type PrepareInput,
  type StrategyDefinition,
  type StrategyStateView,
  type TurnInput,
} from './strategy';

/**
 * The user's current requirements. null (or an empty list) means "no requirement".
 *
 * DOMAIN-SPECIFIC INDUCTIVE BIAS. This schema is written for flight search: it has fields for the
 * kinds of requirement that a traveller states (excluded countries, earliest departure, checked
 * baggage, layover limits, and so on). That is deliberate. Knowing which concepts matter in a domain
 * is the advantage of structured state over a free-form summary, and the benchmark measures it. Two
 * rules keep the comparison honest:
 *  - The schema and the extraction prompt contain general travel concepts only. They contain no
 *    scenario entity, no example answer and no airport or country mapping.
 *  - The strategy does not know the evaluator's expected state. The evaluator compares the extracted
 *    state with the expected requirements afterwards, only to report mismatches.
 * Results for this strategy therefore answer "what does a hand-designed domain schema buy?", not
 * "what does a generic structured memory buy?". See docs/METHODOLOGY.md.
 */
export interface TravelState {
  origin: string | null;
  destination: string | null;
  date: string | null;
  cabinClass: 'economy' | 'business' | null;
  earliestDeparture: string | null;
  latestDeparture: string | null;
  latestArrival: string | null;
  maximumPrice: number | null;
  requiredLayoverAirport: string | null;
  minimumLayoverMinutes: number | null;
  maximumLayoverMinutes: number | null;
  maximumStops: number | null;
  directOnly: boolean | null;
  checkedBaggageRequired: boolean | null;
  excludedAirports: string[];
  excludedCountries: string[];
  excludedAirlines: string[];
  optimizationObjective: 'cheapest' | 'shortest' | 'latest-departure' | 'longest-layover' | null;
}

export const EMPTY_TRAVEL_STATE: TravelState = {
  origin: null,
  destination: null,
  date: null,
  cabinClass: null,
  earliestDeparture: null,
  latestDeparture: null,
  latestArrival: null,
  maximumPrice: null,
  requiredLayoverAirport: null,
  minimumLayoverMinutes: null,
  maximumLayoverMinutes: null,
  maximumStops: null,
  directOnly: null,
  checkedBaggageRequired: null,
  excludedAirports: [],
  excludedCountries: [],
  excludedAirlines: [],
  optimizationObjective: null,
};

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({
  type: [type, 'null'],
  ...extra,
});
const list = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  description,
});

/** The schema the model must follow when it updates the state. */
export const TRAVEL_STATE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    origin: nullable('string', { description: 'Origin airport, IATA code.' }),
    destination: nullable('string', { description: 'Destination airport, IATA code.' }),
    date: nullable('string', { description: 'Travel date, YYYY-MM-DD.' }),
    cabinClass: { type: ['string', 'null'], enum: ['economy', 'business', null] },
    earliestDeparture: nullable('string', { description: 'HH:mm, 24-hour.' }),
    latestDeparture: nullable('string', { description: 'HH:mm, 24-hour.' }),
    latestArrival: nullable('string', { description: 'HH:mm, 24-hour.' }),
    maximumPrice: nullable('number', { description: 'Maximum price in EUR.' }),
    requiredLayoverAirport: nullable('string', {
      description: 'Airport where a layover is required, IATA code.',
    }),
    minimumLayoverMinutes: nullable('integer'),
    maximumLayoverMinutes: nullable('integer'),
    maximumStops: nullable('integer'),
    directOnly: nullable('boolean'),
    checkedBaggageRequired: nullable('boolean'),
    excludedAirports: list('IATA codes of airports to avoid for layovers.'),
    excludedCountries: list('ISO 3166-1 alpha-2 codes of countries to avoid for layovers.'),
    excludedAirlines: list('Names of airlines to avoid.'),
    optimizationObjective: {
      type: ['string', 'null'],
      enum: ['cheapest', 'shortest', 'latest-departure', 'longest-layover', null],
    },
  },
  required: Object.keys(EMPTY_TRAVEL_STATE),
};

export const EXTRACTION_INSTRUCTION = `You maintain the structured travel requirements of a user who is talking to a travel agent.
You receive the previous requirements as JSON and the user's latest message. Return the updated requirements as JSON that follows the schema.
Rules:
- Copy every previous value that the latest message does not change.
- When the user adds or changes a requirement, set the field to the new value. The newest instruction wins.
- When the user cancels, drops or forgets a requirement, set the field to null, or to an empty list for list fields.
- If the message is only conversation and does not change any requirement, return the previous requirements unchanged.
- Use IATA codes for airports, ISO 3166-1 alpha-2 codes for countries, 24-hour HH:mm for times, YYYY-MM-DD for dates and minutes for durations.
- "cheapest", "shortest", "latest-departure" and "longest-layover" are the only objectives.
- Do not add requirements the user did not state.`;

const isString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Reads the model's JSON into a TravelState. Wrong types become null. Nothing else is changed. */
export function parseTravelState(text: string): TravelState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new StrategyOutputError('The state extraction request did not return valid JSON.');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new StrategyOutputError('The state extraction request did not return a JSON object.');
  }
  const r = raw as Record<string, unknown>;
  const str = (k: string) => (isString(r[k]) ? (r[k] as string) : null);
  const num = (k: string) => (isNumber(r[k]) ? (r[k] as number) : null);
  const bool = (k: string) => (typeof r[k] === 'boolean' ? (r[k] as boolean) : null);
  const strings = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]).filter(isString) : []);
  const cabin = str('cabinClass');
  const objective = str('optimizationObjective');
  return {
    origin: str('origin'),
    destination: str('destination'),
    date: str('date'),
    cabinClass: cabin === 'economy' || cabin === 'business' ? cabin : null,
    earliestDeparture: str('earliestDeparture'),
    latestDeparture: str('latestDeparture'),
    latestArrival: str('latestArrival'),
    maximumPrice: num('maximumPrice'),
    requiredLayoverAirport: str('requiredLayoverAirport'),
    minimumLayoverMinutes: num('minimumLayoverMinutes'),
    maximumLayoverMinutes: num('maximumLayoverMinutes'),
    maximumStops: num('maximumStops'),
    directOnly: bool('directOnly'),
    checkedBaggageRequired: bool('checkedBaggageRequired'),
    excludedAirports: strings('excludedAirports'),
    excludedCountries: strings('excludedCountries'),
    excludedAirlines: strings('excludedAirlines'),
    optimizationObjective:
      objective === 'cheapest' ||
      objective === 'shortest' ||
      objective === 'latest-departure' ||
      objective === 'longest-layover'
        ? objective
        : null,
  };
}

/**
 * Strategy E: the conversation is replaced by a structured state that a separate model request
 * updates every turn from the previous state and the latest user message.
 * The main agent sees the state, the current message, the tool calls of the current turn, and (unless
 * includePreviousAssistantResponse is off) its own previous answer, so that "that flight" still has a
 * meaning. Nothing else from the history.
 *
 * includePreviousAssistantResponse exists for one ablation: it measures what the previous answer
 * adds on top of the extracted state. It changes only what the MAIN agent sees. The extraction request
 * is built from the same state and the same user message in both configurations, and it never
 * contains an assistant message. With the setting off, no assistant message of an earlier turn reaches
 * the main agent through any channel. The strategy keeps no record of earlier selections.
 */
export class StructuredState implements ContextStrategy {
  readonly id = 'structured-state';
  readonly name = 'Structured state';
  readonly config: Record<string, number>;
  private state: TravelState = structuredClone(EMPTY_TRAVEL_STATE);

  constructor(private readonly includePreviousAssistantResponse = true) {
    this.config = { [INCLUDE_PREVIOUS_RESPONSE]: includePreviousAssistantResponse ? 1 : 0 };
  }

  async prepareTurn({ history, currentTurnId, callModel }: PrepareInput): Promise<void> {
    const { current } = splitCurrent(history, currentTurnId);
    const reply = await callModel({
      purpose: 'state-extraction',
      systemInstruction: EXTRACTION_INSTRUCTION,
      text: [
        'Previous requirements:',
        JSON.stringify(this.state, null, 2),
        '',
        'Latest user message:',
        userMessage(current),
      ].join('\n'),
      responseJsonSchema: TRAVEL_STATE_SCHEMA,
    });
    this.state = parseTravelState(reply);
  }

  build({ history, currentTurnId }: TurnInput): BuiltContext {
    const { completed, current } = splitCurrent(history, currentTurnId);
    const previous = completed.at(-1);
    const previousAnswer =
      this.includePreviousAssistantResponse && previous ? finalAnswer(previous) : '';
    const header = [
      'Current travel requirements, extracted automatically from the conversation so far. They replace the earlier conversation, which you cannot see:',
      JSON.stringify(this.state, null, 2),
      ...(previousAnswer ? ['', 'Your previous answer to the user:', previousAnswer] : []),
    ].join('\n');
    return {
      contents: prependText(copyContents(current.entries), header),
      turns: [
        ...completed.map((g) => ({
          turnId: g.turnId,
          status: 'discarded' as const,
          removedEntries: g.entries.length,
        })),
        { turnId: current.turnId, status: 'current' as const, removedEntries: 0 },
      ],
      removedToolEntries: 0,
      summary: null,
      structuredState: structuredClone(this.state),
    };
  }

  saveState = (): TravelState => structuredClone(this.state);
  restoreState(saved: unknown): void {
    this.state = structuredClone(saved as TravelState);
  }
  reset(): void {
    this.state = structuredClone(EMPTY_TRAVEL_STATE);
  }
  describeState = (): StrategyStateView => ({ structuredState: structuredClone(this.state) });
}

/** The settings key of the ablation. Stored as 1 (included, the default) or 0 (excluded). */
export const INCLUDE_PREVIOUS_RESPONSE = 'includePreviousAssistantResponse';

export const STRUCTURED_STATE: StrategyDefinition = {
  id: 'structured-state',
  name: 'Structured state',
  description:
    'Replaces the conversation with a JSON state of the current requirements, updated by an extra model request.',
  settings: [
    {
      key: INCLUDE_PREVIOUS_RESPONSE,
      label: 'Include the previous assistant response',
      min: 0,
      max: 1,
      default: 1,
      kind: 'boolean',
    },
  ],
  create: (settings) =>
    new StructuredState(
      resolveSettings(STRUCTURED_STATE, settings)[INCLUDE_PREVIOUS_RESPONSE] === 1,
    ),
  configurationName: (settings) =>
    settings[INCLUDE_PREVIOUS_RESPONSE] === 0
      ? 'Structured state only'
      : 'Structured state + previous response',
};
