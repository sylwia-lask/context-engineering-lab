import { Agent } from '../agent';
import { fakeClient, textResponse, callResponse } from '../testing/llm-helpers';
import type { Content, LlmRequest } from '../types';
import { createStrategy } from './index';

const SEARCH = {
  name: 'searchFlights',
  args: { origin: 'GDN', destination: 'BCN', date: '2027-06-12' },
};

/** A model that, in every turn, says something, calls a tool, and then answers. */
function chattyModel() {
  return fakeClient((request: LlmRequest) => {
    const last = request.contents.at(-1);
    if (last?.parts?.some((p) => p.functionResponse)) {
      return textResponse('The final answer.');
    }
    const call = callResponse([SEARCH]);
    (call.content as Content).parts!.unshift({ text: 'Let me check the Paris options first.' });
    return call;
  });
}

const shape = (contents: readonly Content[]) =>
  contents.map(
    (c) =>
      `${c.role}[${(c.parts ?? [])
        .map((p) => (p.functionCall ? 'call' : p.functionResponse ? 'response' : `"${p.text}"`))
        .join(' | ')}]`,
  );

describe('tool result pruning keeps what the assistant said', () => {
  it('removes only the function parts, so the text of a message that also called a tool survives', async () => {
    const client = chattyModel();
    const agent = new Agent({
      client,
      systemInstruction: 's',
      getModel: () => 'm',
      strategy: createStrategy('tool-pruning'),
    });
    await agent.send('turn one');
    await agent.send('turn two');
    const sent = client.seen.at(-2)!.contents; // the first request of turn two
    expect(shape(sent)).toEqual([
      'user["turn one"]',
      // The intermediate text and the final answer are one assistant message now.
      'model["Let me check the Paris options first." | "The final answer."]',
      'user["turn two"]',
    ]);
    // The recorded history is untouched.
    expect(agent.history.entries.some((e) => e.content.parts?.some((p) => p.functionCall))).toBe(
      true,
    );
  });

  it('leaves no two neighbouring messages with the same role', async () => {
    const client = chattyModel();
    const agent = new Agent({
      client,
      systemInstruction: 's',
      getModel: () => 'm',
      strategy: createStrategy('tool-pruning'),
    });
    for (let i = 0; i < 4; i++) {
      await agent.send(`turn ${i}`);
    }
    for (const request of client.seen) {
      request.contents.forEach((c, i) => {
        if (i > 0) {
          expect(
            c.role === 'user' &&
              request.contents[i - 1].role === 'user' &&
              !c.parts!.some((p) => p.functionResponse),
          ).toBe(false);
          expect(c.role === 'model' && request.contents[i - 1].role === 'model').toBe(false);
        }
      });
    }
  });

  it('keeps the current turn whole, function calls and their responses included', async () => {
    const client = chattyModel();
    const agent = new Agent({
      client,
      systemInstruction: 's',
      getModel: () => 'm',
      strategy: createStrategy('tool-pruning'),
    });
    await agent.send('turn one');
    await agent.send('turn two');
    const second = client.seen.at(-1)!.contents;
    expect(shape(second).slice(-3)).toEqual([
      'user["turn two"]',
      'model["Let me check the Paris options first." | call]',
      'user[response]',
    ]);
  });

  it('counts the tool messages that it touched, and a pure tool message disappears', async () => {
    const strategy = createStrategy('tool-pruning');
    const client = fakeClient((request: LlmRequest) =>
      request.contents.at(-1)?.parts?.some((p) => p.functionResponse)
        ? textResponse('done')
        : callResponse([SEARCH]),
    );
    const agent = new Agent({ client, systemInstruction: 's', getModel: () => 'm', strategy });
    await agent.send('one');
    await agent.send('two');
    const report = agent.requests.at(-2)!.contextReport!;
    expect(report.removedToolEntries).toBe(2); // the call and its response in turn one
    expect(shape(client.seen.at(-2)!.contents)).toEqual([
      'user["one"]',
      'model["done"]',
      'user["two"]',
    ]);
  });
});
