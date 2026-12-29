import type { Agent } from '../agent/agent';
import type { InjectedTurn } from '../scenarios/types';

/**
 * Gemini 3 checks thought signatures on function calls. Fixture calls were never made by the model,
 * so they carry the placeholder that the official thought signature FAQ documents for exactly this case:
 * function calls that the client executed itself or that come from a trace without signatures can carry
 * "skip_thought_signature_validator" (<https://ai.google.dev/gemini-api/docs/thought-signatures>, FAQ 1,
 * read on 2026-12-29). Only the first function call of a message needs one. Calls and responses keep
 * their pairing, and parallel calls are answered together in one message.
 */
const SKIP_SIGNATURE = 'skip_thought_signature_validator';

/**
 * Puts fixture turns at the start of an agent's history, marked as injected.
 * Tool calls in a fixture are executed by the real flight tools, so their results look like real output.
 * No model request is made and nothing is recorded as a request.
 */
export function injectContext(agent: Agent, turns: readonly InjectedTurn[]): void {
  for (const turn of turns) {
    const turnId = `injected-${turn.id}`;
    agent.history.append(turnId, 'user', { parts: [{ text: turn.user }] }, true);
    const calls = (turn.toolCalls ?? []).map((call, i) => ({
      id: `${turn.id}-call-${i + 1}`,
      name: call.name,
      args: call.args,
    }));
    if (calls.length > 0) {
      agent.history.append(
        turnId,
        'model',
        {
          parts: calls.map((functionCall, i) => ({
            functionCall,
            ...(i === 0 && { thoughtSignature: SKIP_SIGNATURE }),
          })),
        },
        true,
      );
      agent.history.append(
        turnId,
        'user',
        {
          parts: calls.map((call) => ({
            functionResponse: {
              id: call.id,
              name: call.name,
              response: agent.tools.execute(call.name, call.args),
            },
          })),
        },
        true,
      );
    }
    agent.history.append(turnId, 'model', { parts: [{ text: turn.assistant }] }, true);
  }
}
