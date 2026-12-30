import { searchFlightDataset } from '../agent/flights/flights';
import { EMPTY_TRAVEL_STATE } from '../agent/strategies/structured-state';
import type { Content, LlmClient, LlmRequest, LlmResponse } from '../agent/types';
import type { ScenarioTurn } from '../scenarios/types';

/**
 * A deterministic stand-in for Gemini, for tests, demos and development. It makes no network calls.
 * It recognises the scenario turn from the user's message, searches, selects a flight and answers.
 * It is a test double: it is told the expected answers so that tests can show scoring works.
 * It is never used with a real API key.
 */
export interface MockModelOptions {
  /** All turns it may meet. */
  readonly turns: readonly ScenarioTurn[];
  /** Standalone prompts of the reference condition, by turn ID. */
  readonly referencePrompts?: Readonly<Record<string, string>>;
  readonly profile: 'small' | 'medium' | 'large';
  /**
   * What to select for a turn. Default: the first expected flight.
   * Return a flight ID, or null to answer without selecting.
   */
  readonly choose?: (turn: ScenarioTurn, request: LlmRequest) => string | null;
  /** Throw this error on the Nth request (1-based), to test failures and retries. */
  readonly failOnRequest?: (n: number) => Error | undefined;
  /** Omit cachedContentTokenCount, as the API does when nothing was cached. */
  readonly reportCache?: boolean;
}

const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 4);

export function createMockModel(options: MockModelOptions): LlmClient & { calls: number } {
  const client = {
    calls: 0,
    async generate(request: LlmRequest): Promise<LlmResponse> {
      client.calls++;
      const failure = options.failOnRequest?.(client.calls);
      if (failure) {
        throw failure;
      }
      return respond(options, request, client.calls);
    },
  };
  return client;
}

function lastText(contents: readonly Content[]): string {
  for (const content of [...contents].reverse()) {
    const texts = (content.parts ?? []).filter(
      (p) => typeof p.text === 'string' && !p.functionResponse,
    );
    if (content.role === 'user' && texts.length > 0) {
      return texts.at(-1)!.text!;
    }
  }
  return '';
}

function usage(request: LlmRequest, outputTokens: number, n: number, reportCache: boolean) {
  const prompt =
    tokens(request.contents) + tokens(request.systemInstruction) + tokens(request.tools);
  const cached = n > 1 ? Math.floor(prompt * 0.4) : 0;
  return {
    promptTokenCount: prompt,
    ...(reportCache && cached > 0 && { cachedContentTokenCount: cached }),
    candidatesTokenCount: outputTokens,
    thoughtsTokenCount: 7,
    totalTokenCount: prompt + outputTokens + 7,
  };
}

function reply(
  content: Content,
  request: LlmRequest,
  n: number,
  reportCache: boolean,
): LlmResponse {
  const out = tokens(content);
  const usageMetadata = usage(request, out, n, reportCache);
  return {
    content: { role: 'model', ...content },
    finishReason: 'STOP',
    usageMetadata,
    raw: { candidates: [{ content }], usageMetadata },
  };
}

function respond(options: MockModelOptions, request: LlmRequest, n: number): LlmResponse {
  const reportCache = options.reportCache ?? true;
  const text = lastText(request.contents);

  // Strategy overhead requests have no tools.
  if (request.tools.length === 0) {
    if (request.responseJsonSchema) {
      const message = text.split('Latest user message:\n')[1] ?? '';
      const turn = options.turns.find((t) => t.prompt === message);
      // The hybrid architectures also ask whether the message requests a flight.
      const hybrid = JSON.stringify(request.responseJsonSchema).includes('selectionRequested');
      const state = turn
        ? {
            ...EMPTY_TRAVEL_STATE,
            ...turn.expectedConstraints,
            optimizationObjective: turn.objective,
            excludedAirports: [...(turn.expectedConstraints.excludedAirports ?? [])],
            excludedCountries: [...(turn.expectedConstraints.excludedCountries ?? [])],
            excludedAirlines: [...(turn.expectedConstraints.excludedAirlines ?? [])],
          }
        : EMPTY_TRAVEL_STATE;
      const body = hybrid
        ? { ...state, selectionRequested: turn?.requiresSelection ?? false, currentSearchOnly: [] }
        : state;
      return reply({ parts: [{ text: JSON.stringify(body) }] }, request, n, reportCache);
    }
    return reply(
      { parts: [{ text: `Summary: ${text.length} characters of conversation covered.` }] },
      request,
      n,
      reportCache,
    );
  }

  const turn = options.turns.find(
    (t) => text.includes(t.prompt) || text.includes(options.referencePrompts?.[t.id] ?? '\u0000'),
  );
  const last = request.contents.at(-1);
  const response = (last?.parts ?? []).find((p) => p.functionResponse)?.functionResponse;

  if (!turn) {
    return reply(
      { parts: [{ text: 'Happy to help. What do you need?' }] },
      request,
      n,
      reportCache,
    );
  }
  if (!response) {
    // Start of a turn: chat turns just get a reply, decision turns search first.
    if (!turn.requiresSelection) {
      return reply({ parts: [{ text: 'Noted. Ask me anything else.' }] }, request, n, reportCache);
    }
    const c = turn.expectedConstraints;
    return reply(
      {
        parts: [
          {
            functionCall: {
              id: `s${n}`,
              name: 'searchFlights',
              args: { origin: c.origin, destination: c.destination, date: c.date },
            },
          },
        ],
      },
      request,
      n,
      reportCache,
    );
  }
  if (response.name === 'searchFlights') {
    const c = turn.expectedConstraints;
    const flights = searchFlightDataset(c.origin!, c.destination!, c.date!, options.profile);
    const chosen = options.choose
      ? options.choose(turn, request)
      : (turn.expectedFlightIds?.[0] ?? flights[0]?.id ?? null);
    if (chosen === null) {
      return reply(
        { parts: [{ text: 'I looked at the options but cannot decide.' }] },
        request,
        n,
        reportCache,
      );
    }
    return reply(
      {
        parts: [
          { functionCall: { id: `p${n}`, name: 'selectFlight', args: { flightId: chosen } } },
        ],
      },
      request,
      n,
      reportCache,
    );
  }
  return reply(
    { parts: [{ text: `I selected the flight for: ${turn.label}.` }] },
    request,
    n,
    reportCache,
  );
}
