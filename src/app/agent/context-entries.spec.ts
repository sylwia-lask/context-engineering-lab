import { toContextEntries } from './context-entries';
import type { RequestSnapshot } from './types';

describe('toContextEntries', () => {
  it('lists system, tool definitions, messages, tool calls and tool results in order', () => {
    const snapshot: RequestSnapshot = {
      model: 'm',
      config: {
        systemInstruction: 'Be Steve.',
        tools: [
          {
            functionDeclarations: [
              { name: 'searchFlights', description: 'd', parametersJsonSchema: {} },
            ],
          },
        ],
      },
      contents: [
        { role: 'user', parts: [{ text: 'Find a flight' }] },
        {
          role: 'model',
          parts: [{ functionCall: { name: 'searchFlights', args: { origin: 'GDN' } } }],
        },
        {
          role: 'user',
          parts: [{ functionResponse: { name: 'searchFlights', response: { count: 1 } } }],
        },
        { role: 'model', parts: [{ text: 'Found one.' }] },
      ],
    };
    expect(toContextEntries(snapshot).map((e) => e.kind)).toEqual([
      'system',
      'tool-definition',
      'user',
      'tool-call',
      'tool-result',
      'assistant',
    ]);
  });
});
