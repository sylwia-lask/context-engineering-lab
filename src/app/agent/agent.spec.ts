import { Agent } from './agent';
import { toContextEntries } from './context-entries';
import { sanitizeSnapshot } from './sanitize';
import type { LlmClient, LlmRequest, LlmResponse } from './types';

const FAKE_KEY = 'AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12';

function fakeClient(replies: (LlmResponse | Error)[]): LlmClient & { seen: LlmRequest[] } {
  const seen: LlmRequest[] = [];
  return {
    seen,
    async generate(request) {
      seen.push(structuredClone(request));
      const next = replies.shift();
      if (next instanceof Error) {
        throw next;
      }
      return next!;
    },
  };
}

function reply(
  text: string,
  usageMetadata: unknown = { promptTokenCount: 10, totalTokenCount: 12 },
): LlmResponse {
  const content = { role: 'model', parts: [{ text, thoughtSignature: 'sig' }] };
  return {
    content,
    finishReason: 'STOP',
    usageMetadata,
    raw: { candidates: [{ content }], usageMetadata },
  };
}

function makeAgent(client: LlmClient) {
  return new Agent({
    client,
    systemInstruction: 'Be Steve.',
    getModel: () => 'test-model',
    getSecrets: () => [FAKE_KEY],
  });
}

describe('Agent', () => {
  it('sends the full history on each turn and records one request per turn', async () => {
    const client = fakeClient([reply('one'), reply('two')]);
    const agent = makeAgent(client);

    await agent.send('first');
    const outcome = await agent.send('second');

    expect(outcome).toEqual({ ok: true, reply: 'two' });
    expect(client.seen[1].contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(agent.requests.map((r) => r.requestId)).toEqual(['turn-1-req-1', 'turn-2-req-1']);
    expect(agent.requests[1].usage?.promptTokens).toBe(10);
  });

  it('preserves model parts, including thought signatures, in the history', async () => {
    const agent = makeAgent(fakeClient([reply('hi')]));
    await agent.send('hello');
    expect(agent.history.entries[1].content.parts?.[0].thoughtSignature).toBe('sig');
  });

  it('records a failed request and rolls the turn back', async () => {
    const agent = makeAgent(fakeClient([new Error('network down')]));
    const outcome = await agent.send('hello');
    expect(outcome).toEqual({ ok: false, error: 'network down', failure: 'api', kind: 'network' });
    expect(agent.history.length).toBe(0);
    expect(agent.requests).toHaveLength(1);
    expect(agent.requests[0].status).toBe('error');
    expect(agent.requests[0].usage).toBeNull();
  });

  it('treats an empty model response as a failure', async () => {
    const empty: LlmResponse = {
      content: null,
      finishReason: 'SAFETY',
      usageMetadata: null,
      raw: {},
    };
    const agent = makeAgent(fakeClient([empty]));
    const outcome = await agent.send('hello');
    expect(outcome.ok).toBe(false);
    expect(agent.history.length).toBe(0);
  });

  it('starts a new session on reset', async () => {
    const agent = makeAgent(fakeClient([reply('hi')]));
    const before = agent.sessionId;
    await agent.send('hello');
    agent.reset();
    expect(agent.sessionId).not.toBe(before);
    expect(agent.history.length).toBe(0);
    expect(agent.requests).toHaveLength(0);
  });

  it('never exposes the API key in snapshots, usage or errors', async () => {
    const leaky = new Error(`request failed for key ${FAKE_KEY}`);
    const agent = makeAgent(fakeClient([reply(`echo ${FAKE_KEY}`), leaky]));
    await agent.send(`my key is ${FAKE_KEY}`);
    const outcome = await agent.send('again');

    expect(JSON.stringify(agent.requests)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(outcome)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(toContextEntries(agent.requests[0].requestSnapshot))).not.toContain(
      FAKE_KEY,
    );
  });

  it('makes snapshots immutable', async () => {
    const agent = makeAgent(fakeClient([reply('hi')]));
    await agent.send('hello');
    expect(Object.isFrozen(agent.requests[0].requestSnapshot)).toBe(true);
  });
});

function callReply(
  calls: { name: string; args: Record<string, unknown>; id?: string }[],
): LlmResponse {
  const content = {
    role: 'model',
    parts: calls.map((functionCall, i) => ({
      functionCall,
      ...(i === 0 && { thoughtSignature: 'call-sig' }),
    })),
  };
  const usageMetadata = { promptTokenCount: 20, candidatesTokenCount: 3, totalTokenCount: 23 };
  return {
    content,
    finishReason: 'STOP',
    usageMetadata,
    raw: { candidates: [{ content }], usageMetadata },
  };
}

describe('Agent tool loop', () => {
  const search = {
    name: 'searchFlights',
    args: { origin: 'GDN', destination: 'BCN', date: '2026-06-12' },
    id: 'c1',
  };
  const select = { name: 'selectFlight', args: { flightId: 'F03-2026-06-12' }, id: 'c2' };

  it('runs tools, feeds results back and repeats until the model answers', async () => {
    const client = fakeClient([
      callReply([search]),
      callReply([select]),
      reply('Booked F03, sort of.'),
    ]);
    const agent = makeAgent(client);

    const outcome = await agent.send('Find me a flight');

    expect(outcome).toEqual({ ok: true, reply: 'Booked F03, sort of.' });
    expect(agent.requests.map((r) => r.requestId)).toEqual([
      'turn-1-req-1',
      'turn-1-req-2',
      'turn-1-req-3',
    ]);
    expect(new Set(agent.requests.map((r) => r.turnId)).size).toBe(1);
    expect(agent.tools.selectedFlightId).toBe('F03-2026-06-12');
    expect(agent.requests[0].toolExecutions[0].name).toBe('searchFlights');
    expect(agent.requests[2].toolExecutions).toEqual([]);

    // The third request carries the whole turn: user, call, result, call, result.
    const roles = client.seen[2].contents.map((c) => c.role);
    expect(roles).toEqual(['user', 'model', 'user', 'model', 'user']);
    const result = client.seen[2].contents[2].parts![0].functionResponse!;
    expect(result.name).toBe('searchFlights');
    expect(result.id).toBe('c1');
    expect(client.seen[0].tools.map((t) => t.name)).toContain('selectFlight');
  });

  it('keeps thought signatures on function call parts', async () => {
    const agent = makeAgent(fakeClient([callReply([search]), reply('done')]));
    await agent.send('go');
    expect(agent.history.entries[1].content.parts![0].thoughtSignature).toBe('call-sig');
  });

  it('answers parallel calls with one result per call, in order', async () => {
    const details = { name: 'getFlightDetails', args: { flightId: 'F01-2026-06-12' }, id: 'c9' };
    const agent = makeAgent(fakeClient([callReply([search, details]), reply('ok')]));
    await agent.send('go');
    const parts = agent.history.entries[2].content.parts!;
    expect(parts.map((p) => p.functionResponse?.name)).toEqual([
      'searchFlights',
      'getFlightDetails',
    ]);
    expect(agent.requests[0].toolExecutions).toHaveLength(2);
  });

  it('stops at the request limit and undoes the turn, including the flight selection', async () => {
    const forever = Array.from({ length: 5 }, () => callReply([select]));
    const agent = new Agent({
      client: fakeClient(forever),
      systemInstruction: 's',
      getModel: () => 'm',
      maxRequestsPerTurn: 3,
    });
    const outcome = await agent.send('loop');
    expect(outcome.ok).toBe(false);
    expect(agent.requests).toHaveLength(3);
    expect(agent.history.length).toBe(0);
    expect(agent.tools.selectedFlightId).toBeNull();
  });

  it('keeps the previous selection when a later turn fails', async () => {
    const agent = makeAgent(
      fakeClient([
        callReply([select]),
        reply('ok'),
        callReply([{ ...select, args: { flightId: 'F13-2026-06-12' } }]),
        new Error('boom'),
      ]),
    );
    await agent.send('one');
    await agent.send('two');
    expect(agent.tools.selectedFlightId).toBe('F03-2026-06-12');
  });

  it('lets the model recover from a tool error', async () => {
    const bad = { name: 'getFlightDetails', args: { flightId: 'nope' } };
    const client = fakeClient([callReply([bad]), reply('Sorry, wrong ID.')]);
    const agent = makeAgent(client);
    const outcome = await agent.send('details');
    expect(outcome.ok).toBe(true);
    expect(client.seen[1].contents[2].parts![0].functionResponse!.response).toHaveProperty('error');
  });
});

describe('sanitizeSnapshot', () => {
  it('shortens long thought signatures but not the original', () => {
    const original = { parts: [{ thoughtSignature: 'x'.repeat(500) }] };
    const result = sanitizeSnapshot(original);
    expect(result.parts[0].thoughtSignature.length).toBeLessThan(60);
    expect(original.parts[0].thoughtSignature).toHaveLength(500);
  });
});
