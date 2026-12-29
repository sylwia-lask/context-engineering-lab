import { Agent } from '../agent';
import { ConversationHistory, textOf } from '../conversation-history';
import {
  callResponse,
  fakeClient,
  lastUserText,
  textResponse,
  type FakeClient,
  type Handler,
} from '../testing/llm-helpers';
import type { Content, LlmRequest, LlmResponse } from '../types';
import { createStrategy, STRATEGY_DEFINITIONS } from './index';
import { EMPTY_TRAVEL_STATE, parseTravelState } from './structured-state';
import type { ContextStrategy } from './strategy';

const SEARCH = {
  name: 'searchFlights',
  args: { origin: 'GDN', destination: 'BCN', date: '2027-06-12' },
};

type Extra = (request: LlmRequest, callNumber: number) => LlmResponse | Error | undefined;

/** A model that searches once per turn, then answers "answer: <user text>". */
function scripted(extra?: Extra): Handler {
  return (request: LlmRequest, n: number) => {
    const special = extra?.(request, n);
    if (special) {
      return special;
    }
    if (request.tools.length === 0) {
      return textResponse(
        request.responseJsonSchema ? JSON.stringify(EMPTY_TRAVEL_STATE) : 'SUMMARY TEXT',
      );
    }
    const last = request.contents.at(-1)!;
    if (last.parts?.some((p) => p.functionResponse)) {
      return textResponse(`answer: ${lastUserText(request)}`);
    }
    return callResponse([{ ...SEARCH, id: `c${n}` }]);
  };
}

function agentWith(strategy: ContextStrategy, client: FakeClient) {
  return new Agent({ client, systemInstruction: 'Be Steve.', getModel: () => 'm', strategy });
}

/** Sends messages "m1".."mN" and returns the requests the model received. */
async function sendMany(agent: Agent, count: number) {
  for (let i = 1; i <= count; i++) {
    const outcome = await agent.send(`m${i}`);
    expect(outcome.ok).toBe(true);
  }
}

const userTexts = (contents: readonly Content[]) =>
  contents
    .filter((c) => c.role === 'user')
    .flatMap((c) => (c.parts ?? []).filter((p) => typeof p.text === 'string').map((p) => p.text!));

const countParts = (contents: readonly Content[], kind: 'functionCall' | 'functionResponse') =>
  contents.reduce((n, c) => n + (c.parts ?? []).filter((p) => p[kind]).length, 0);

/** Main requests only, in order. */
const mainRequests = (client: FakeClient) => client.seen.filter((r) => r.tools.length > 0);

describe('strategy registry', () => {
  it('offers the five strategies with their default settings', () => {
    expect(STRATEGY_DEFINITIONS.map((d) => d.id)).toEqual([
      'full-history',
      'sliding-window',
      'tool-pruning',
      'summarization',
      'structured-state',
    ]);
    expect(createStrategy('sliding-window').config).toEqual({ windowTurns: 2 });
    expect(createStrategy('summarization').config).toEqual({
      triggerEveryTurns: 3,
      keepRecentTurns: 2,
    });
    expect(createStrategy('sliding-window', { windowTurns: 99999 }).config).toEqual({
      windowTurns: 50,
    });
    expect(() => createStrategy('nope')).toThrow(/Unknown context strategy/);
  });
});

describe('full history', () => {
  it('sends every message, call and result unchanged', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('full-history'), client);
    await sendMany(agent, 3);
    const last = mainRequests(client).at(-1)!;
    // The last request is made before the final answer is appended.
    expect(last.contents).toEqual(agent.history.entries.slice(0, -1).map((e) => e.content));
    expect(agent.requests.every((r) => r.contextReport?.strategyId === 'full-history')).toBe(true);
  });
});

describe('sliding window', () => {
  it('keeps the last N completed turns plus the whole current turn', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('sliding-window', { windowTurns: 2 }), client);
    await sendMany(agent, 5);
    const finalTurn = mainRequests(client).filter((r) => userTexts(r.contents).includes('m5'));
    // The first request of turn 5 holds m3, m4 and m5 only.
    expect(userTexts(finalTurn[0].contents)).toEqual(['m3', 'm4', 'm5']);
    // The second request of turn 5 also holds the current tool call and result.
    expect(countParts(finalTurn[1].contents, 'functionCall')).toBe(3);
    expect(countParts(finalTurn[1].contents, 'functionResponse')).toBe(3);
  });

  it('never splits a function call from its response, in any request', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('sliding-window', { windowTurns: 1 }), client);
    await sendMany(agent, 6);
    for (const request of mainRequests(client)) {
      const calls = countParts(request.contents, 'functionCall');
      const responses = countParts(request.contents, 'functionResponse');
      // A request in the middle of a loop ends with the results of its calls.
      expect(calls).toBe(responses);
    }
  });

  it('keeps the current turn intact even with a window of zero', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('sliding-window', { windowTurns: 0 }), client);
    await sendMany(agent, 3);
    const requests = mainRequests(client).filter((r) => userTexts(r.contents).includes('m3'));
    expect(userTexts(requests[0].contents)).toEqual(['m3']);
    expect(requests[1].contents).toHaveLength(3);
  });

  it('reports discarded turns and injects nothing from them', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('sliding-window', { windowTurns: 1 }), client);
    await sendMany(agent, 4);
    const report = agent.requests.at(-1)!.contextReport!;
    expect(report.turns.map((t) => t.status)).toEqual([
      'discarded',
      'discarded',
      'kept',
      'current',
    ]);
    expect(report.summary).toBeNull();
    expect(report.historyEntries).toBe(agent.history.length - 1);
    expect(JSON.stringify(mainRequests(client).at(-1)!.contents)).not.toContain('m1');
    expect(
      client.seen.every((r) => r.systemInstruction === 'Be Steve.' || r.tools.length === 0),
    ).toBe(true);
    expect(mainRequests(client).every((r) => r.tools.length === 3)).toBe(true);
  });

  it('leaves the recorded history complete', async () => {
    const agent = agentWith(
      createStrategy('sliding-window', { windowTurns: 1 }),
      fakeClient(scripted()),
    );
    await sendMany(agent, 4);
    expect(agent.history.entries.filter((e) => textOf(e.content).startsWith('m'))).toHaveLength(4);
  });
});

describe('tool result pruning', () => {
  it('keeps user messages and final answers of completed turns but drops their tool output', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('tool-pruning'), client);
    await sendMany(agent, 3);
    const first = mainRequests(client).filter((r) => userTexts(r.contents).includes('m3'))[0];
    expect(first.contents.map((c) => c.role)).toEqual(['user', 'model', 'user', 'model', 'user']);
    expect(userTexts(first.contents)).toEqual(['m1', 'm2', 'm3']);
    expect(countParts(first.contents, 'functionCall')).toBe(0);
    expect(countParts(first.contents, 'functionResponse')).toBe(0);
    expect(textOf(first.contents[1])).toBe('answer: m1');
  });

  it('keeps the whole current turn until the final answer', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('tool-pruning'), client);
    await sendMany(agent, 3);
    const second = mainRequests(client).filter((r) => userTexts(r.contents).includes('m3'))[1];
    expect(countParts(second.contents, 'functionCall')).toBe(1);
    expect(countParts(second.contents, 'functionResponse')).toBe(1);
  });

  it('has no hidden cache: old search results are gone from every later request', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('tool-pruning'), client);
    await sendMany(agent, 3);
    const first = mainRequests(client).filter((r) => userTexts(r.contents).includes('m3'))[0];
    expect(JSON.stringify(first.contents)).not.toContain('F03-2027-06-12');
    const report = agent.requests.at(-1)!.contextReport!;
    expect(report.removedToolEntries).toBe(4);
    expect(report.turns.map((t) => t.status)).toEqual([
      'tool-output-removed',
      'tool-output-removed',
      'current',
    ]);
  });
});

describe('summarization', () => {
  const summaries = (client: FakeClient) => client.seen.filter((r) => r.tools.length === 0);

  it('summarizes only after three completed turns and keeps the two latest verbatim', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('summarization'), client);
    await sendMany(agent, 3);
    expect(summaries(client)).toHaveLength(0);
    await sendMany(agent, 1); // this is message 4: three turns are complete before it
    expect(summaries(client)).toHaveLength(1);
  });

  it('summarizes only the material that leaves the context, never the current turn', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('summarization'), client);
    await agent.send('m1');
    await agent.send('m2');
    await agent.send('m3');
    await agent.send('m4');
    const request = summaries(client)[0];
    const text = request.contents[0].parts![0].text!;
    expect(text).toContain('User: m1');
    expect(text).not.toContain('m2');
    expect(text).not.toContain('m3');
    expect(text).not.toContain('m4');
    expect(request.tools).toHaveLength(0);
    // Turns 2 and 3 stay verbatim, the summary replaces turn 1.
    const main = mainRequests(client).filter((r) => JSON.stringify(r.contents).includes('m4'))[0];
    expect(userTexts(main.contents).filter((t) => /^m\d$/.test(t))).toEqual(['m2', 'm3', 'm4']);
    expect(userTexts(main.contents).join('\n')).toContain('SUMMARY TEXT');
    expect(JSON.stringify(main.contents)).not.toContain('"m1"');
  });

  it('writes one summary per turn even when the agent calls tools several times', async () => {
    const client = fakeClient(scripted());
    const agent = agentWith(createStrategy('summarization'), client);
    await sendMany(agent, 4);
    // Turn 4 made two main requests (search, answer) but only one summary.
    expect(summaries(client)).toHaveLength(1);
    expect(agent.requests.filter((r) => r.turnId === 'turn-4').map((r) => r.purpose)).toEqual([
      'summarization',
      'main',
      'main',
    ]);
  });

  it('rolls the summary into the next one and respects configuration', async () => {
    const client = fakeClient(
      scripted((request) => (request.tools.length === 0 ? textResponse('NEW SUMMARY') : undefined)),
    );
    const agent = agentWith(
      createStrategy('summarization', { triggerEveryTurns: 2, keepRecentTurns: 1 }),
      client,
    );
    await sendMany(agent, 5);
    // Triggers before m3 (2 completed) and before m5 (4 completed).
    expect(summaries(client)).toHaveLength(2);
    const second = summaries(client)[1].contents[0].parts![0].text!;
    expect(second).toContain('NEW SUMMARY'); // the previous summary is carried forward
    expect(second).toContain('User: m2');
    expect(second).toContain('User: m3');
    expect(second).not.toContain('User: m4');
  });

  it('records overhead requests with real usage and shows the summary in the report', async () => {
    const usage = { promptTokenCount: 77, candidatesTokenCount: 5, totalTokenCount: 82 };
    const client = fakeClient(
      scripted((r) => (r.tools.length === 0 ? textResponse('S', usage) : undefined)),
    );
    const agent = agentWith(createStrategy('summarization'), client);
    await sendMany(agent, 4);
    const overhead = agent.requests.filter((r) => r.purpose === 'summarization');
    expect(overhead).toHaveLength(1);
    expect(overhead[0].usage?.promptTokens).toBe(77);
    expect(overhead[0].contextReport).toBeNull();
    expect(agent.requests.at(-1)!.contextReport?.summary).toBe('S');
    expect(agent.requests.at(-1)!.contextReport?.turns[0].status).toBe('summarized');
  });

  it('undoes the summary when the turn fails', async () => {
    let failMain = false;
    const client = fakeClient(
      scripted((request) => (failMain && request.tools.length > 0 ? new Error('boom') : undefined)),
    );
    const strategy = createStrategy('summarization');
    const agent = agentWith(strategy, client);
    await sendMany(agent, 3);
    failMain = true;
    const outcome = await agent.send('m4');
    expect(outcome.ok).toBe(false);
    // The summary request itself was made and recorded, but its result was rolled back.
    expect(agent.requests.filter((r) => r.purpose === 'summarization')).toHaveLength(1);
    expect(strategy.describeState()).toEqual({ summary: null });
    failMain = false;
    await agent.send('m4');
    expect(strategy.describeState()).toEqual({ summary: 'SUMMARY TEXT' });
  });
});

describe('structured state', () => {
  const stateJson = (patch: Record<string, unknown>) =>
    JSON.stringify({ ...EMPTY_TRAVEL_STATE, ...patch });

  /** The extraction model reads "Latest user message" and returns a prepared state. */
  function extractor(states: Record<string, Record<string, unknown>>) {
    return scripted((request) => {
      if (request.responseJsonSchema) {
        const message = request.contents[0].parts![0].text!.split('Latest user message:\n')[1];
        return textResponse(stateJson(states[message] ?? {}), {
          promptTokenCount: 50,
          candidatesTokenCount: 20,
          totalTokenCount: 70,
        });
      }
      return undefined;
    });
  }

  it('updates the state each turn: add, change, remove and clear', async () => {
    const strategy = createStrategy('structured-state');
    let previous = '';
    const client = fakeClient(
      scripted((request) => {
        if (!request.responseJsonSchema) {
          return undefined;
        }
        const text = request.contents[0].parts![0].text!;
        const message = text.split('Latest user message:\n')[1];
        previous = text.split('Previous requirements:\n')[1].split('\n\nLatest')[0];
        const next: Record<string, Record<string, unknown>> = {
          add: { cabinClass: 'economy', excludedCountries: ['AT'] },
          change: { cabinClass: 'business', excludedCountries: ['AT'] },
          clear: { cabinClass: 'business', excludedCountries: [] },
          chat: { cabinClass: 'business', excludedCountries: [] },
        };
        return textResponse(stateJson(next[message]));
      }),
    );
    const agent = agentWith(strategy, client);
    await agent.send('add');
    expect((strategy.describeState()!.structuredState as { cabinClass: string }).cabinClass).toBe(
      'economy',
    );
    await agent.send('change');
    expect(JSON.parse(previous).cabinClass).toBe('economy'); // the previous state was the input
    expect((strategy.describeState()!.structuredState as { cabinClass: string }).cabinClass).toBe(
      'business',
    );
    await agent.send('clear');
    expect(
      (strategy.describeState()!.structuredState as { excludedCountries: string[] })
        .excludedCountries,
    ).toEqual([]);
  });

  it('sends the state, the current message and its tool calls, not the earlier conversation', async () => {
    const client = fakeClient(extractor({ m2: { cabinClass: 'business' } }));
    const agent = agentWith(createStrategy('structured-state'), client);
    await sendMany(agent, 2);
    const requests = mainRequests(client).filter((r) => JSON.stringify(r.contents).includes('m2'));
    const first = requests[0].contents;
    expect(first).toHaveLength(1);
    const texts = first[0].parts!.map((p) => p.text);
    expect(texts[0]).toContain('"cabinClass": "business"');
    expect(texts[0]).toContain('Your previous answer to the user:\nanswer: m1');
    expect(texts[1]).toBe('m2');
    expect(JSON.stringify(first)).not.toContain('"m1"');
    // Within the turn the tool call and result are kept.
    expect(countParts(requests[1].contents, 'functionCall')).toBe(1);
    expect(countParts(requests[1].contents, 'functionResponse')).toBe(1);
  });

  it('asks for schema-constrained JSON and tracks the extraction as overhead', async () => {
    const client = fakeClient(extractor({}));
    const agent = agentWith(createStrategy('structured-state'), client);
    await sendMany(agent, 1);
    const extraction = client.seen.find((r) => r.responseJsonSchema)!;
    expect(extraction.tools).toHaveLength(0);
    expect(
      Object.keys((extraction.responseJsonSchema as { properties: object }).properties),
    ).toContain('earliestDeparture');
    const records = agent.requests.filter((r) => r.turnId === 'turn-1');
    expect(records.map((r) => r.purpose)).toEqual(['state-extraction', 'main', 'main']);
    expect(records[0].usage?.promptTokens).toBe(50);
    expect(records[1].contextReport?.structuredState).toEqual(EMPTY_TRAVEL_STATE);
  });

  it('fails the turn and restores the state when the model returns invalid JSON', async () => {
    const strategy = createStrategy('structured-state');
    let broken = false;
    const client = fakeClient(
      scripted((r) => (r.responseJsonSchema && broken ? textResponse('not json') : undefined)),
    );
    const agent = agentWith(strategy, client);
    await agent.send('one');
    broken = true;
    const outcome = await agent.send('two');
    expect(outcome).toMatchObject({ ok: false, failure: 'strategy-output' });
    expect(agent.history.entries.every((e) => !textOf(e.content).includes('two'))).toBe(true);
  });

  it('turns wrong types into null and never invents values', () => {
    const state = parseTravelState(
      JSON.stringify({
        origin: 'GDN',
        cabinClass: 'first',
        maximumPrice: '300',
        excludedCountries: ['AT', 5],
      }),
    );
    expect(state).toEqual({ ...EMPTY_TRAVEL_STATE, origin: 'GDN', excludedCountries: ['AT'] });
    expect(() => parseTravelState('[]')).toThrow();
  });
});

describe('strategy state isolation and reset', () => {
  it('gives every agent its own strategy state', async () => {
    const a = createStrategy('summarization');
    const b = createStrategy('summarization');
    const agentA = agentWith(a, fakeClient(scripted()));
    agentWith(b, fakeClient(scripted()));
    await sendMany(agentA, 4);
    expect(a.describeState()).toEqual({ summary: 'SUMMARY TEXT' });
    expect(b.describeState()).toEqual({ summary: null });
  });

  it('forgets derived state on reset', async () => {
    const strategy = createStrategy('summarization');
    const agent = agentWith(strategy, fakeClient(scripted()));
    await sendMany(agent, 4);
    agent.reset();
    expect(strategy.describeState()).toEqual({ summary: null });
    expect(agent.history.length).toBe(0);
  });

  it('does not change the history object: strategies only read it', () => {
    const history = new ConversationHistory();
    history.append('t1', 'user', { parts: [{ text: 'a' }] });
    history.append('t1', 'model', { parts: [{ text: 'b' }] });
    history.append('t2', 'user', { parts: [{ text: 'c' }] });
    const before = JSON.stringify(history.entries);
    for (const d of STRATEGY_DEFINITIONS) {
      const built = d.create().build({ history: history.entries, currentTurnId: 't2' });
      built.contents.forEach((c) => (c.parts = []));
    }
    expect(JSON.stringify(history.entries)).toBe(before);
  });
});
