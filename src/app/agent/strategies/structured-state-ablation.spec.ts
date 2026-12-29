import { Agent } from '../agent';
import { configurationId, configurationName } from '../../benchmark/configuration';
import {
  callResponse,
  fakeClient,
  lastUserText,
  textResponse,
  type FakeClient,
} from '../testing/llm-helpers';
import type { Content, LlmRequest } from '../types';
import { createStrategy, resolveSettings, strategyDefinition } from './index';
import { EMPTY_TRAVEL_STATE } from './structured-state';

const SEARCH = {
  name: 'searchFlights',
  args: { origin: 'GDN', destination: 'BCN', date: '2027-06-12' },
};

const OFF = { includePreviousAssistantResponse: 0 };
const ON = { includePreviousAssistantResponse: 1 };

/**
 * A model that searches once per turn and answers "<tag> answer to <message>". The tag lets two
 * conversations give different assistant answers to the same user messages.
 */
function client(tag: string, state: Record<string, unknown> = {}): FakeClient {
  return fakeClient((request: LlmRequest, n: number) => {
    if (request.tools.length === 0) {
      return textResponse(JSON.stringify({ ...EMPTY_TRAVEL_STATE, ...state }));
    }
    const last = request.contents.at(-1)!;
    if (last.parts?.some((p) => p.functionResponse)) {
      return textResponse(`${tag} answer to ${lastUserText(request)}`);
    }
    return callResponse([{ ...SEARCH, id: `c${n}` }]);
  });
}

function agentFor(settings: Record<string, number>, c: FakeClient) {
  return new Agent({
    client: c,
    systemInstruction: 'Be Steve.',
    getModel: () => 'm',
    strategy: createStrategy('structured-state', settings),
  });
}

async function converse(settings: Record<string, number>, tag: string, state = {}) {
  const c = client(tag, state);
  const agent = agentFor(settings, c);
  for (const message of ['m1', 'm2', 'm3']) {
    expect((await agent.send(message)).ok).toBe(true);
  }
  return { agent, client: c };
}

const main = (c: FakeClient) => c.seen.filter((r) => r.tools.length > 0);
const extraction = (c: FakeClient) => c.seen.filter((r) => r.responseJsonSchema);
const textOfContents = (contents: readonly Content[]) => JSON.stringify(contents);

describe('Structured State: includePreviousAssistantResponse', () => {
  it('defaults to true and keeps the identity of the original strategy', () => {
    const definition = strategyDefinition('structured-state');
    const setting = definition.settings.find((s) => s.key === 'includePreviousAssistantResponse')!;
    expect(setting).toMatchObject({ default: 1, kind: 'boolean', min: 0, max: 1 });
    expect(createStrategy('structured-state').config).toEqual(ON);
    expect(resolveSettings(definition, {})).toEqual(ON);
    expect(configurationId('structured-state')).toBe('structured-state');
    expect(configurationId('structured-state', ON)).toBe('structured-state');
  });

  it('gives the two configurations distinct identities and names, and never merges them', () => {
    expect(configurationId('structured-state', OFF)).toBe(
      'structured-state#includePreviousAssistantResponse=0',
    );
    expect(configurationName('structured-state', ON)).toBe('Structured state + previous response');
    expect(configurationName('structured-state', OFF)).toBe('Structured state only');
    expect(configurationId('structured-state', OFF)).not.toBe(
      configurationId('structured-state', ON),
    );
    expect(createStrategy('structured-state', OFF).config).toEqual(OFF);
    // Any value that is not 0 clamps to the allowed range.
    expect(
      createStrategy('structured-state', { includePreviousAssistantResponse: 7 }).config,
    ).toEqual(ON);
  });

  it('enabled: the previous assistant response is present, as before', async () => {
    const { client: c } = await converse(ON, 'A', { cabinClass: 'economy' });
    const second = main(c).filter((r) => textOfContents(r.contents).includes('"m2"'))[0];
    const header = second.contents[0].parts![0].text!;
    expect(header).toContain('Your previous answer to the user:\nA answer to m1');
    expect(second.contents[0].parts![1].text).toBe('m2');
    // Exactly the original wording of the header, line by line.
    expect(header).toBe(
      [
        'Current travel requirements, extracted automatically from the conversation so far. They replace the earlier conversation, which you cannot see:',
        JSON.stringify({ ...EMPTY_TRAVEL_STATE, cabinClass: 'economy' }, null, 2),
        '',
        'Your previous answer to the user:',
        'A answer to m1',
      ].join('\n'),
    );
  });

  it('disabled: no previous assistant response reaches the main agent, through any channel', async () => {
    const { client: c, agent } = await converse(OFF, 'SECRET_ANSWER', { cabinClass: 'economy' });
    for (const request of main(c)) {
      const serialized = textOfContents(request.contents);
      expect(serialized).not.toContain('SECRET_ANSWER');
      expect(serialized).not.toContain('Your previous answer');
      expect(serialized).not.toContain('previous answer');
      // The only model messages are the tool calls of the current turn.
      const modelMessages = request.contents.filter((x) => x.role === 'model');
      for (const message of modelMessages) {
        expect(message.parts!.every((p) => !p.text)).toBe(true);
      }
      expect(request.systemInstruction).toBe('Be Steve.');
    }
    // The state, the current message and the current tool calls are all still there.
    const third = main(c).filter((r) => textOfContents(r.contents).includes('"m3"'));
    expect(third[0].contents).toHaveLength(1);
    expect(third[0].contents[0].parts![0].text).toContain('"cabinClass": "economy"');
    expect(third[0].contents[0].parts![1].text).toBe('m3');
    expect(third[1].contents.filter((x) => x.parts?.some((p) => p.functionCall))).toHaveLength(1);
    expect(third[1].contents.filter((x) => x.parts?.some((p) => p.functionResponse))).toHaveLength(
      1,
    );
    // The full conversation still exists in the history. Only the effective context differs.
    expect(agent.history.entries.some((e) => JSON.stringify(e).includes('SECRET_ANSWER'))).toBe(
      true,
    );
    // And the header says the same as before, minus the previous answer.
    expect(third[0].contents[0].parts![0].text).toBe(
      [
        'Current travel requirements, extracted automatically from the conversation so far. They replace the earlier conversation, which you cannot see:',
        JSON.stringify({ ...EMPTY_TRAVEL_STATE, cabinClass: 'economy' }, null, 2),
      ].join('\n'),
    );
  });

  it('the extraction input is identical in both configurations, even when the answers differ', async () => {
    const on = await converse(ON, 'ANSWER_ON', { cabinClass: 'economy' });
    const off = await converse(OFF, 'ANSWER_OFF', { cabinClass: 'economy' });
    expect(extraction(on.client)).toHaveLength(3);
    expect(extraction(off.client)).toEqual(extraction(on.client));
    for (const request of extraction(off.client)) {
      expect(JSON.stringify(request)).not.toContain('ANSWER');
    }
    // The state the main agent sees is identical too: only the previous answer differs.
    expect(off.agent.strategy.describeState()).toEqual(on.agent.strategy.describeState());
  });

  it('the previous answer is the only difference in the main requests of the first turn and later turns', async () => {
    const on = await converse(ON, 'A');
    const off = await converse(OFF, 'A');
    expect(main(on.client)).toHaveLength(main(off.client).length);
    main(on.client).forEach((withAnswer, i) => {
      const without = main(off.client)[i];
      expect(without.tools).toEqual(withAnswer.tools);
      expect(without.systemInstruction).toBe(withAnswer.systemInstruction);
      const firstWith = withAnswer.contents[0].parts![0].text!;
      const firstWithout = without.contents[0].parts![0].text!;
      expect(firstWith.startsWith(firstWithout)).toBe(true);
      expect(firstWith.slice(firstWithout.length)).toMatch(
        /^(\n\nYour previous answer to the user:\nA answer to m\d)?$/,
      );
      expect(without.contents.slice(1)).toEqual(withAnswer.contents.slice(1));
    });
    // The very first turn has no previous answer: both configurations send the same context.
    expect(main(off.client)[0]).toEqual(main(on.client)[0]);
  });

  it('never keeps a hidden record of earlier selections', async () => {
    const { agent } = await converse(OFF, 'A');
    const strategy = agent.strategy;
    expect(Object.keys(strategy.saveState() as object).sort()).toEqual(
      Object.keys(EMPTY_TRAVEL_STATE).sort(),
    );
    expect(JSON.stringify(strategy.describeState())).not.toMatch(/selectedFlight|F\d\d/);
  });

  it('two instances keep independent state and sessions', async () => {
    const a = await converse(ON, 'A', { cabinClass: 'business' });
    const b = await converse(OFF, 'B', { cabinClass: 'economy' });
    expect(
      (a.agent.strategy.describeState()!.structuredState as { cabinClass: string }).cabinClass,
    ).toBe('business');
    expect(
      (b.agent.strategy.describeState()!.structuredState as { cabinClass: string }).cabinClass,
    ).toBe('economy');
    expect(a.agent.sessionId).not.toBe(b.agent.sessionId);
  });
});
