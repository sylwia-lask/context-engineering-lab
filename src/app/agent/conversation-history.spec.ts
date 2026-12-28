import { buildContext } from './context';
import { ConversationHistory, textOf } from './conversation-history';

describe('ConversationHistory', () => {
  it('appends messages in order with the right roles', () => {
    const history = new ConversationHistory();
    history.append('turn-1', 'user', { parts: [{ text: 'Hi' }] });
    history.append('turn-1', 'model', { parts: [{ text: 'Hello' }] });
    expect(history.entries.map((e) => e.content.role)).toEqual(['user', 'model']);
    expect(history.entries.map((e) => textOf(e.content))).toEqual(['Hi', 'Hello']);
  });

  it('keeps provider parts such as thought signatures untouched', () => {
    const history = new ConversationHistory();
    const content = {
      role: 'model',
      parts: [{ text: 'Answer', thoughtSignature: 'c2lnbmF0dXJl' }],
    };
    history.append('turn-1', 'model', content);
    expect(history.entries[0].content.parts?.[0]).toEqual({
      text: 'Answer',
      thoughtSignature: 'c2lnbmF0dXJl',
    });
  });

  it('truncates back to an earlier length', () => {
    const history = new ConversationHistory();
    history.append('turn-1', 'user', { parts: [{ text: 'a' }] });
    history.append('turn-2', 'user', { parts: [{ text: 'b' }] });
    history.truncate(1);
    expect(history.length).toBe(1);
  });

  it('clears everything', () => {
    const history = new ConversationHistory();
    history.append('turn-1', 'user', { parts: [{ text: 'a' }] });
    history.clear();
    expect(history.length).toBe(0);
  });
});

describe('buildContext', () => {
  it('returns the full history as a copy, so the original is never modified', () => {
    const history = new ConversationHistory();
    history.append('turn-1', 'user', { parts: [{ text: 'Hi' }] });
    const context = buildContext(history);
    expect(context).toEqual([{ role: 'user', parts: [{ text: 'Hi' }] }]);

    context[0].parts![0].text = 'changed';
    context.pop();
    expect(textOf(history.entries[0].content)).toBe('Hi');
    expect(history.length).toBe(1);
  });
});
