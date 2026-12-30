import { Agent } from '../agent';
import { classifyApiError } from '../failures';
import {
  EXTRACTION_INSTRUCTION,
  EMPTY_TRAVEL_STATE,
  StructuredState,
  TRAVEL_STATE_SCHEMA,
} from '../strategies/structured-state';
import { buildSystemPrompt } from '../system-prompt';
import { fakeClient, textResponse, type Handler } from '../testing/llm-helpers';
import type { LlmRequest } from '../types';
import { HybridAgent } from './hybrid-agent';
import { HYBRID_FULL_HISTORY_ID, HYBRID_INCREMENTAL_STATE_ID } from './ids';
import { HYBRID_INCREMENTAL_INSTRUCTION, HYBRID_REQUIREMENTS_SCHEMA } from './requirements';
import type { HybridRequirements } from './types';

const requirements = (over: Partial<HybridRequirements> = {}): HybridRequirements => ({
  ...EMPTY_TRAVEL_STATE,
  origin: 'GDN',
  destination: 'BCN',
  date: '2027-06-12',
  optimizationObjective: 'cheapest',
  selectionRequested: true,
  currentSearchOnly: [],
  ...over,
});

/** A scripted model: one extraction output per call. */
function scripted(outputs: (HybridRequirements | string | Error)[]) {
  let n = 0;
  const client = fakeClient(((_request: LlmRequest) => {
    const next = outputs[n++] ?? outputs.at(-1)!;
    return next instanceof Error
      ? next
      : textResponse(typeof next === 'string' ? next : JSON.stringify(next), {
          promptTokenCount: 50,
          candidatesTokenCount: 20,
          thoughtsTokenCount: 5,
          totalTokenCount: 75,
        });
  }) as Handler);
  return client;
}

const agentFor = (
  architecture: typeof HYBRID_FULL_HISTORY_ID | typeof HYBRID_INCREMENTAL_STATE_ID,
  client = scripted([requirements()]),
  over: Partial<ConstructorParameters<typeof HybridAgent>[0]> = {},
) =>
  new HybridAgent({
    client,
    systemInstruction: buildSystemPrompt('default'),
    getModel: () => 'test-model',
    architecture,
    datasetProfile: 'small',
    ...over,
  });

const textOfRequest = (r: LlmRequest) =>
  r.contents.map((c) => c.parts?.map((p) => p.text).join('')).join('\n');

describe('hybrid architectures: one request per turn, deterministic decision', () => {
  for (const architecture of [HYBRID_FULL_HISTORY_ID, HYBRID_INCREMENTAL_STATE_ID] as const) {
    describe(architecture, () => {
      it('makes exactly one model request, selects through the real selectFlight path and answers by code', async () => {
        const client = scripted([requirements({ maximumPrice: 250 })]);
        const agent = agentFor(architecture, client);
        const outcome = await agent.send('Find me the cheapest flight under 250 euros.');
        expect(outcome.ok).toBe(true);
        expect(client.seen).toHaveLength(1);
        expect(agent.requests).toHaveLength(1);
        const record = agent.requests[0];
        expect(record.purpose).toBe('state-extraction');
        expect(record.toolExecutions).toEqual([]); // no model function call was fabricated
        expect(record.requestSnapshot.config.tools).toEqual([]);
        expect(client.seen[0].tools).toEqual([]);
        expect(record.usage?.totalTokens).toBe(75);
        // The decision is a local, deterministic action.
        const turn = agent.lastTurn!;
        expect(turn.outcome).toBe('selected');
        expect(turn.localOperations.map((o) => o.name)).toEqual([
          'searchFlights',
          'filter-and-rank',
          'selectFlight',
          'compose-response',
        ]);
        expect(turn.toolExecutions.map((e) => e.name)).toEqual(['searchFlights', 'selectFlight']);
        expect(agent.tools.selectedFlightId).toBe(turn.selectedFlightId);
        expect(outcome.ok && outcome.reply).toContain(turn.selectedFlightId!);
        expect(turn.candidatesRetrieved).toBe(16);
        expect(turn.eligibleCandidates).toBeGreaterThan(0);
        expect(turn.modelLatencyMs).toBe(record.latencyMs);
        expect(turn.localComputationMs).toBeGreaterThanOrEqual(0);
        // The answer is in the history, as the assistant's message.
        expect(agent.history.entries.map((e) => e.role)).toEqual(['user', 'model']);
      });

      it('never gives the model a flight, a tool, a flight list or a candidate', async () => {
        const client = scripted([requirements(), requirements(), requirements()]);
        const agent = agentFor(architecture, client);
        for (const text of ['Find a flight.', 'Make it business.', 'Thanks!']) {
          await agent.send(text);
        }
        for (const request of client.seen) {
          const sent = JSON.stringify(request);
          expect(request.tools).toEqual([]);
          expect(sent).not.toMatch(/"flights"|functionCall|functionResponse|"layovers"|"baggage"/);
          expect(sent).not.toMatch(/\bF\d{2}-\d{4}-\d{2}-\d{2}\b.*"price"/);
        }
      });

      it('makes no request and no selection when the model says no flight is requested, and still extracts', async () => {
        const client = scripted([requirements({ selectionRequested: false })]);
        const agent = agentFor(architecture, client);
        const outcome = await agent.send('Just saying hello.');
        expect(outcome.ok && outcome.reply).toMatch(/did not select/);
        expect(client.seen).toHaveLength(1);
        expect(agent.tools.selectedFlightId).toBeNull();
        expect(agent.lastTurn).toMatchObject({
          outcome: 'not-requested',
          selectionRequested: false,
          candidatesRetrieved: null,
        });
        expect(agent.lastTurn!.toolExecutions).toEqual([]); // nothing was searched
      });

      it('reports a valid interpretation without an eligible flight apart from other failures', async () => {
        const client = scripted([requirements({ maximumPrice: 1 })]);
        const agent = agentFor(architecture, client);
        const outcome = await agent.send('Find a flight for one euro.');
        expect(outcome.ok).toBe(true);
        expect(outcome.ok && outcome.reply).toMatch(/No flight satisfies/);
        expect(agent.lastTurn).toMatchObject({
          outcome: 'no-eligible-candidate',
          eligibleCandidates: 0,
          selectedFlightId: null,
        });
        expect(agent.lastTurn!.toolExecutions.map((e) => e.name)).toEqual(['searchFlights']); // no selectFlight
        expect(agent.tools.selectedFlightId).toBeNull();
        expect(agent.lastTurn!.explanation).toContain('no requirement was relaxed');
      });

      it('does not reuse an earlier selection as a new selection', async () => {
        const client = scripted([requirements(), requirements({ maximumPrice: 1 })]);
        const agent = agentFor(architecture, client);
        await agent.send('Find a flight.');
        const first = agent.tools.selectedFlightId;
        expect(first).not.toBeNull();
        await agent.send('Now under one euro.');
        // The old selection still stands in the tool state, but this turn made no selection.
        expect(agent.lastTurn!.selectedFlightId).toBeNull();
        expect(agent.lastTurn!.toolExecutions.some((e) => e.name === 'selectFlight')).toBe(false);
      });

      it('does not search when the route is incomplete, and says why', async () => {
        const agent = agentFor(architecture, scripted([requirements({ origin: null })]));
        const outcome = await agent.send('Find a flight.');
        expect(outcome.ok && outcome.reply).toContain('origin');
        expect(agent.lastTurn).toMatchObject({
          outcome: 'incomplete-route',
          candidatesRetrieved: null,
          outcomeDetail: { kind: 'incomplete-route', missing: ['origin'] },
        });
        const unknown = agentFor(
          architecture,
          scripted([requirements({ destination: 'Atlantis' })]),
        );
        const reply = await unknown.send('Find a flight.');
        expect(reply.ok && reply.reply).toContain('Atlantis');
      });

      it('treats invalid structured output as a model failure: no retry, no repair, rolled back', async () => {
        const bad = [
          'not json',
          JSON.stringify({ ...requirements(), maximumPrice: 'cheap' }),
          JSON.stringify({ ...requirements(), earliestDeparture: '9am' }),
          JSON.stringify({ ...requirements(), selectionRequested: 'yes' }),
          JSON.stringify({ ...requirements(), optimizationObjective: 'comfiest' }),
          JSON.stringify((({ origin, ...rest }) => (void origin, rest))(requirements())),
        ];
        for (const output of bad) {
          const client = scripted([output]);
          const agent = agentFor(architecture, client);
          const outcome = await agent.send('Find a flight.');
          expect(outcome).toMatchObject({
            ok: false,
            failure: 'strategy-output',
            kind: 'invalid-structured-output',
          });
          expect(client.seen).toHaveLength(1); // the model's mistake is not retried
          expect(agent.history.length).toBe(0); // rolled back
          expect(agent.tools.selectedFlightId).toBeNull();
          expect(agent.lastTurn).toMatchObject({ outcome: 'invalid-output', rawOutput: output });
          expect(agent.requests).toHaveLength(1); // the request and its usage still count
        }
      });

      it('records an infrastructure failure as such and rolls the turn back', async () => {
        const agent = agentFor(architecture, scripted([new Error('429 RESOURCE_EXHAUSTED')]));
        const outcome = await agent.send('Find a flight.');
        expect(outcome).toMatchObject({
          ok: false,
          kind: classifyApiError('429 RESOURCE_EXHAUSTED'),
        });
        expect(agent.history.length).toBe(0);
        expect(agent.requests[0]).toMatchObject({ status: 'error', purpose: 'state-extraction' });
      });

      it('does not repair a wrong interpretation: the solver follows the extracted requirements', async () => {
        // The user asked for the cheapest flight. The model wrongly extracts "latest departure".
        const wrong = scripted([requirements({ optimizationObjective: 'latest-departure' })]);
        const right = scripted([requirements({ optimizationObjective: 'cheapest' })]);
        const a = agentFor(architecture, wrong);
        const b = agentFor(architecture, right);
        await a.send('Find me the cheapest flight.');
        await b.send('Find me the cheapest flight.');
        expect(a.lastTurn!.selectedFlightId).not.toBe(b.lastTurn!.selectedFlightId);
        expect(a.lastTurn!.objective).toBe('latest-departure');
      });

      it('starts from nothing after reset', async () => {
        const agent = agentFor(architecture, scripted([requirements()]));
        await agent.send('Find a flight.');
        agent.reset();
        expect(agent.history.length).toBe(0);
        expect(agent.lastTurn).toBeNull();
        expect(agent.tools.selectedFlightId).toBeNull();
      });
    });
  }
});

describe('Architecture F: full history, no hidden previous state', () => {
  it('rebuilds the requirements from the conversation: messages and deterministic replies, no previous JSON', async () => {
    const client = scripted([
      requirements({ maximumPrice: 300 }),
      requirements({ maximumPrice: 300, cabinClass: 'business' }),
    ]);
    const agent = agentFor(HYBRID_FULL_HISTORY_ID, client);
    await agent.send('Find a flight under 300 euros.');
    const firstReply = agent.history.entries.at(-1)!.content.parts![0].text!;
    await agent.send('Make it business class.');
    const second = textOfRequest(client.seen[1]);
    expect(second).toContain('User: Find a flight under 300 euros.');
    expect(second).toContain(`Assistant: ${firstReply}`);
    expect(second).toContain('Latest user message:\nMake it business class.');
    expect(second).not.toContain('Previous requirements');
    expect(second).not.toContain('"maximumPrice"'); // the previous extraction JSON is not passed on
    expect(second).not.toContain('selectionRequested');
    expect(second).not.toContain('currentSearchOnly');
    expect(client.seen[1].systemInstruction).toContain(
      'Reconstruct the complete set of requirements',
    );
    expect(client.seen[1].responseJsonSchema).toEqual(HYBRID_REQUIREMENTS_SCHEMA);
    // The first turn has no earlier conversation.
    expect(textOfRequest(client.seen[0])).toContain('Earlier conversation:\n(none)');
  });

  it('keeps no memory of its own: the previous extraction cannot reach the next request', async () => {
    const marker = requirements({ requiredLayoverAirport: 'ZZZ-MARKER' });
    const client = scripted([marker, requirements()]);
    const agent = agentFor(HYBRID_FULL_HISTORY_ID, client);
    await agent.send('Find a flight with a long layover.');
    await agent.send('Hello again.');
    expect(JSON.stringify(client.seen[1])).not.toContain('ZZZ-MARKER');
    expect(agent.strategy.saveState()).toBeNull();
  });

  it('shows injected user and assistant text but no injected tool call or tool output', async () => {
    const client = scripted([requirements()]);
    const agent = agentFor(HYBRID_FULL_HISTORY_ID, client);
    agent.history.append(
      'injected-1',
      'user',
      { parts: [{ text: 'Tell me about trains.' }] },
      true,
    );
    agent.history.append(
      'injected-1',
      'model',
      { parts: [{ functionCall: { id: 'c', name: 'searchFlights', args: { origin: 'GDN' } } }] },
      true,
    );
    agent.history.append(
      'injected-1',
      'user',
      {
        parts: [
          {
            functionResponse: {
              id: 'c',
              name: 'searchFlights',
              response: { flights: [{ id: 'F99-2027-01-01', price: 1 }] },
            },
          },
        ],
      },
      true,
    );
    agent.history.append('injected-1', 'model', { parts: [{ text: 'Trains are lovely.' }] }, true);
    await agent.send('Find a flight.');
    const sent = textOfRequest(client.seen[0]);
    expect(sent).toContain('User: Tell me about trains.');
    expect(sent).toContain('Assistant: Trains are lovely.');
    expect(sent).not.toContain('F99');
    expect(sent).not.toContain('searchFlights');
  });
});

describe('Architecture G: incremental state, no hidden history', () => {
  it('sends the previous state and the latest message, and no conversation or previous answer', async () => {
    const first = requirements({ maximumPrice: 300, excludedCountries: ['FR'] });
    const client = scripted([
      first,
      requirements({ maximumPrice: 300, excludedCountries: ['FR'], cabinClass: 'business' }),
    ]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    await agent.send('Find me a flight under 300 euros, no French layovers please.');
    const reply = agent.history.entries.at(-1)!.content.parts![0].text!;
    await agent.send('Make it business class.');
    const second = textOfRequest(client.seen[1]);
    expect(second).toContain('Previous requirements:');
    expect(second).toContain('"maximumPrice": 300');
    expect(second).toContain('"excludedCountries": [\n    "FR"\n  ]');
    expect(second).toContain('Latest user message:\nMake it business class.');
    // No earlier user message, no previous assistant answer, no per-turn flag as memory.
    expect(second).not.toContain('no French layovers');
    expect(second).not.toContain(reply);
    expect(second).not.toContain('selectionRequested');
    expect(second).not.toContain('currentSearchOnly');
    expect(client.seen[1].contents).toHaveLength(1);
    // The carried state is the validated state without the per-turn flag.
    expect(agent.strategy.saveState()).not.toHaveProperty('selectionRequested');
    expect(agent.strategy.saveState()).toMatchObject({ cabinClass: 'business' });
  });

  it('uses exactly the extraction request of Structured State: same layout, instruction plus common rules', async () => {
    const client = scripted([requirements()]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    await agent.send('Find a flight.');
    // What Strategy E would send for the same state and message.
    let eText = '';
    await new StructuredState().prepareTurn({
      history: [
        {
          id: 'm1',
          turnId: 'turn-1',
          role: 'user',
          content: { role: 'user', parts: [{ text: 'Find a flight.' }] },
          createdAt: '',
          injected: false,
        },
      ],
      currentTurnId: 'turn-1',
      callModel: async (request) => {
        eText = request.text;
        return JSON.stringify(EMPTY_TRAVEL_STATE);
      },
    });
    expect(textOfRequest(client.seen[0])).toBe(eText);
    expect(client.seen[0].systemInstruction.startsWith(EXTRACTION_INSTRUCTION)).toBe(true);
    expect(client.seen[0].systemInstruction).toBe(HYBRID_INCREMENTAL_INSTRUCTION);
    // The schema differs by exactly one added field.
    const added = Object.keys(
      (client.seen[0].responseJsonSchema as { properties: object }).properties,
    ).filter((k) => !(k in (TRAVEL_STATE_SCHEMA as { properties: object }).properties));
    expect(added).toEqual(['selectionRequested', 'currentSearchOnly']);
  });

  it('updates its state on turns that do not ask for a flight', async () => {
    const client = scripted([
      requirements({ selectionRequested: false, maximumPrice: 200 }),
      requirements({ selectionRequested: true, maximumPrice: 200 }),
    ]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    await agent.send('I never spend more than 200 euros.');
    expect(agent.tools.selectedFlightId).toBeNull();
    await agent.send('Find a flight.');
    expect(textOfRequest(client.seen[1])).toContain('"maximumPrice": 200');
    expect(agent.lastTurn!.outcome).toBe('selected');
  });

  it('restores its state when a turn fails', async () => {
    const client = scripted([
      requirements({ maximumPrice: 200 }),
      'garbage',
      requirements({ maximumPrice: 200 }),
    ]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    await agent.send('Under 200 euros.');
    await agent.send('Something else.'); // fails
    expect(agent.strategy.saveState()).toMatchObject({ maximumPrice: 200 });
    await agent.send('Again.');
    expect(textOfRequest(client.seen[2])).toContain('"maximumPrice": 200');
  });

  it('ignores injected context: it has no history channel', async () => {
    const client = scripted([requirements()]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    agent.history.append(
      'injected-1',
      'user',
      { parts: [{ text: 'Tell me about trains.' }] },
      true,
    );
    agent.history.append('injected-1', 'model', { parts: [{ text: 'Trains are lovely.' }] }, true);
    await agent.send('Find a flight.');
    expect(textOfRequest(client.seen[0])).not.toContain('trains');
  });
});

describe('cancellation, replacement and tolerance reach the solver only through the extracted state', () => {
  it('applies a replaced value, honours a cancellation and ignores a tolerance', async () => {
    // What a model that reads the three messages correctly would extract, turn by turn.
    const outputs = [
      requirements({ maximumPrice: 200, excludedCountries: ['FR'] }), // "under 200, no French layovers"
      requirements({ maximumPrice: 300, excludedCountries: ['FR'] }), // "make that 300" replaces the price
      requirements({ maximumPrice: 300, excludedCountries: ['FR'] }), // "a stop is fine" is a tolerance
      requirements({ maximumPrice: null, excludedCountries: [] }), // "forget the limits" cancels both
    ];
    const client = scripted(outputs);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    const eligible: (number | null)[] = [];
    for (const text of [
      'Under 200, no French layovers.',
      'Make that 300.',
      'A stop is fine by me.',
      'Forget the limits.',
    ]) {
      await agent.send(text);
      eligible.push(agent.lastTurn!.eligibleCandidates);
    }
    // Each request carried the state of the turn before it, and only that.
    expect(textOfRequest(client.seen[1])).toContain('"maximumPrice": 200');
    expect(textOfRequest(client.seen[2])).toContain('"maximumPrice": 300');
    expect(textOfRequest(client.seen[3])).toContain('"maximumPrice": 300');
    expect(agent.strategy.saveState()).toMatchObject({ maximumPrice: null, excludedCountries: [] });
    // The solver follows: a looser limit admits more flights, the tolerance changes nothing, the cancellation admits all.
    expect(eligible[1]!).toBeGreaterThan(eligible[0]!);
    expect(eligible[2]).toBe(eligible[1]);
    expect(eligible[3]).toBe(16);
  });
});

describe('both architectures share the decision', () => {
  it('select the same flight from the same extraction', async () => {
    const same = requirements({
      excludedCountries: ['FR'],
      maximumPrice: 280,
      optimizationObjective: 'shortest',
    });
    const f = agentFor(HYBRID_FULL_HISTORY_ID, scripted([same]));
    const g = agentFor(HYBRID_INCREMENTAL_STATE_ID, scripted([same]));
    const a = await f.send('Find something.');
    const b = await g.send('Find something.');
    expect(a).toEqual(b);
    expect(f.lastTurn!.explanation).toBe(g.lastTurn!.explanation);
    expect(f.lastTurn!.selectedFlightId).toBe(g.lastTurn!.selectedFlightId);
  });

  it('are not tool-using agents: they never call the model with tools and never make a main request', async () => {
    const llm = new Agent({
      client: scripted([requirements()]),
      systemInstruction: 's',
      getModel: () => 'm',
    });
    expect(llm).not.toBeInstanceOf(HybridAgent);
    const agent = agentFor(HYBRID_FULL_HISTORY_ID);
    await agent.send('Find a flight.');
    expect(agent.requests.every((r) => r.purpose !== 'main')).toBe(true);
  });
});

describe('requirement scope: limited to the current search, until revoked, replaced, cancelled', () => {
  const limited = (over: Partial<HybridRequirements> = {}) =>
    requirements({ latestArrival: '17:00', currentSearchOnly: ['latestArrival'], ...over });
  const carried = (agent: HybridAgent) => agent.strategy.saveState() as Record<string, unknown>;
  it('Architecture G ends a requirement limited to one search after that search, without the user lifting it', async () => {
    const client = scripted([
      limited({ maximumPrice: 400 }), // "<deadline>, this search only. Find a flight."
      requirements({ maximumPrice: 400 }), // the next search: the limit is gone, the price limit stays
    ]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    await agent.send('Arrive early, this search only. Find a flight.');
    const withDeadline = agent.lastTurn!;
    expect(withDeadline.requirements!.latestArrival).toBe('17:00'); // the search used it
    expect(withDeadline.currentSearchOnly).toEqual(['latestArrival']);
    expect(withDeadline.expiredFields).toEqual(['latestArrival']);
    expect(carried(agent)).toMatchObject({ latestArrival: null, maximumPrice: 400 });
    await agent.send('Search again.');
    expect(textOfRequest(client.seen[1])).toContain('"latestArrival": null');
    expect(textOfRequest(client.seen[1])).toContain('"maximumPrice": 400');
    expect(agent.lastTurn!.expiredFields).toEqual([]);
    expect(agent.lastTurn!.eligibleCandidates!).toBeGreaterThan(withDeadline.eligibleCandidates!);
  });
  it('keeps a limited requirement until a search happens, then ends it', async () => {
    const client = scripted([
      limited({ selectionRequested: false }), // stated, no search yet
      limited({ currentSearchOnly: [] }), // "Find a flight." The model copies the previous state.
      requirements(),
    ]);
    const agent = agentFor(HYBRID_INCREMENTAL_STATE_ID, client);
    await agent.send('Arrive early, this search only.');
    expect(carried(agent)).toMatchObject({ latestArrival: '17:00' });
    expect(agent.lastTurn!.expiredFields).toEqual([]);
    await agent.send('Now find a flight.');
    expect(textOfRequest(client.seen[1])).toContain('"latestArrival": "17:00"');
    expect(agent.lastTurn!.expiredFields).toEqual(['latestArrival']);
    expect(carried(agent)).toMatchObject({ latestArrival: null });
  });
  it('does not end it when no search ran (incomplete route, unknown airport, search error)', async () => {
    const agent = agentFor(
      HYBRID_INCREMENTAL_STATE_ID,
      scripted([limited({ origin: null }), limited({ origin: null, currentSearchOnly: [] })]),
    );
    await agent.send('Arrive early, this search only. Find a flight.');
    expect(agent.lastTurn!.outcome).toBe('incomplete-route');
    expect(agent.lastTurn!.expiredFields).toEqual([]);
    expect(carried(agent)).toMatchObject({ latestArrival: '17:00' });
  });
  it('restores the value that was active before the limited one', async () => {
    const agent = agentFor(
      HYBRID_INCREMENTAL_STATE_ID,
      scripted([
        requirements({ latestArrival: '20:00', selectionRequested: false }), // persistent
        limited({ currentSearchOnly: ['latestArrival'] }), // 17:00 for this search only
      ]),
    );
    await agent.send('I must arrive before eight in the evening.');
    await agent.send('Before five this time only. Find a flight.');
    expect(agent.lastTurn!.requirements!.latestArrival).toBe('17:00');
    expect(carried(agent)).toMatchObject({ latestArrival: '20:00' });
  });
  it('keeps a requirement that the user replaced with an unlimited value', async () => {
    const agent = agentFor(
      HYBRID_INCREMENTAL_STATE_ID,
      scripted([
        limited({ selectionRequested: false }),
        requirements({ latestArrival: '19:00' }), // replaced, no longer limited
      ]),
    );
    await agent.send('Arrive early, this search only.');
    await agent.send('Actually make it seven in the evening for good. Find a flight.');
    expect(agent.lastTurn!.expiredFields).toEqual([]);
    expect(carried(agent)).toMatchObject({ latestArrival: '19:00' });
  });
  it('drops a limited requirement the user cancelled and restores nothing', async () => {
    const agent = agentFor(
      HYBRID_INCREMENTAL_STATE_ID,
      scripted([
        requirements({ latestArrival: '20:00', selectionRequested: false }),
        limited({ selectionRequested: false }),
        requirements({ latestArrival: null, selectionRequested: false }), // cancelled
        requirements({ latestArrival: null }), // a later search
      ]),
    );
    await agent.send('Arrive before eight.');
    await agent.send('Before five, this search only.');
    await agent.send('Forget the arrival limit.');
    expect(carried(agent)).toMatchObject({ latestArrival: null });
    await agent.send('Find a flight.');
    expect(agent.lastTurn!.requirements!.latestArrival).toBeNull();
    expect(carried(agent)).toMatchObject({ latestArrival: null });
  });
  it('keeps a requirement that is active until revoked, and a persistent one, across searches', async () => {
    const agent = agentFor(
      HYBRID_INCREMENTAL_STATE_ID,
      scripted([
        requirements({ maximumPrice: 300, maximumStops: 1 }), // "temporary, until I say so", no limit to one search
        requirements({ maximumPrice: 300, maximumStops: 1 }),
        requirements({ maximumPrice: 300, maximumStops: null }),
      ]),
    );
    await agent.send('A stop at most for now, and under 300. Find a flight.');
    await agent.send('Find another.');
    expect(carried(agent)).toMatchObject({ maximumPrice: 300, maximumStops: 1 });
    await agent.send('The stop limit is lifted. Find a flight.');
    expect(carried(agent)).toMatchObject({ maximumPrice: 300, maximumStops: null });
  });
  it('restores the pending expiry when a turn fails', async () => {
    const agent = agentFor(
      HYBRID_INCREMENTAL_STATE_ID,
      scripted([
        limited({ selectionRequested: false }),
        'garbage',
        limited({ currentSearchOnly: [] }),
      ]),
    );
    await agent.send('Arrive early, this search only.');
    await agent.send('Find a flight.'); // fails
    await agent.send('Find a flight.');
    expect(agent.lastTurn!.expiredFields).toEqual(['latestArrival']);
  });
  it('Architecture F carries no expiry state: the scope is rebuilt from the conversation', async () => {
    const client = scripted([limited(), requirements()]);
    const agent = agentFor(HYBRID_FULL_HISTORY_ID, client);
    await agent.send('Arrive early, this search only. Find a flight.');
    expect(agent.lastTurn!.expiredFields).toEqual([]);
    expect(agent.strategy.saveState()).toBeNull();
    await agent.send('Search again.');
    expect(client.seen[1].systemInstruction).toContain('limited to the current search');
  });
});
