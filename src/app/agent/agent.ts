import { buildContext } from './context';
import { ConversationHistory, textOf } from './conversation-history';
import { FlightTools } from './flights/flight-tools';
import { sanitizeSnapshot, sanitizeText } from './sanitize';
import { normalizeUsage } from './usage';
import type {
  Content,
  LlmClient,
  LlmRequest,
  RequestRecord,
  RequestSnapshot,
  ToolExecution,
  TurnOutcome,
} from './types';

export const DEFAULT_MAX_REQUESTS_PER_TURN = 8;

/** The fields known before the request is sent. */
type RequestBase = Pick<
  RequestRecord,
  | 'sessionId'
  | 'turnId'
  | 'turnIndex'
  | 'requestId'
  | 'requestIndex'
  | 'timestamp'
  | 'model'
  | 'requestSnapshot'
>;

export interface AgentOptions {
  readonly client: LlmClient;
  readonly systemInstruction: string;
  /** Called on every request, so the model can be changed mid-conversation. */
  readonly getModel: () => string;
  /** Safety limit: the most model requests one user message may trigger. */
  readonly maxRequestsPerTurn?: number;
  /** Secrets (such as the API key) that must never appear in snapshots or errors. */
  readonly getSecrets?: () => readonly string[];
  /** Called whenever history, tool state or request records change. */
  readonly onChange?: () => void;
}

/**
 * Steve, in plain TypeScript. No Angular, no agent framework.
 *
 * One user message is one turn. A turn can contain several LLM requests:
 * the model asks for tools, we run them and send the results back, until it answers in text.
 */
export class Agent {
  readonly history = new ConversationHistory();
  readonly tools = new FlightTools();
  private records: RequestRecord[] = [];
  private turnCount = 0;
  private busy = false;
  private id = newSessionId();

  constructor(private readonly options: AgentOptions) {}

  get sessionId(): string {
    return this.id;
  }

  get requests(): readonly RequestRecord[] {
    return this.records;
  }

  /** Starts a fresh session: new session ID, empty history, no selection, no recorded requests. */
  reset(): void {
    this.history.clear();
    this.tools.reset();
    this.records = [];
    this.turnCount = 0;
    this.id = newSessionId();
    this.options.onChange?.();
  }

  async send(userText: string): Promise<TurnOutcome> {
    if (this.busy) {
      return { ok: false, error: 'Steve is still working on the previous message.' };
    }
    this.busy = true;
    const secrets = this.options.getSecrets?.() ?? [];
    const maxRequests = this.options.maxRequestsPerTurn ?? DEFAULT_MAX_REQUESTS_PER_TURN;
    const turnIndex = ++this.turnCount;
    const turnId = `turn-${turnIndex}`;
    // A failed turn is undone completely, including a flight selected during it.
    const historyLengthBefore = this.history.length;
    const selectionBefore = this.tools.selectedFlightId;
    const rollback = () => {
      this.history.truncate(historyLengthBefore);
      this.tools.restore(selectionBefore);
    };

    // 1-2. Receive the user message and append it to the history.
    this.history.append(turnId, 'user', { parts: [{ text: userText }] });
    this.options.onChange?.();

    try {
      for (let requestIndex = 1; requestIndex <= maxRequests; requestIndex++) {
        // 3. Build the effective context (here: the full history).
        const request: LlmRequest = {
          model: this.options.getModel(),
          systemInstruction: this.options.systemInstruction,
          tools: this.tools.declarations,
          contents: buildContext(this.history),
        };
        const requestSnapshot: RequestSnapshot = sanitizeSnapshot(
          {
            model: request.model,
            config: {
              systemInstruction: request.systemInstruction,
              tools: [{ functionDeclarations: request.tools }],
            },
            contents: request.contents,
          },
          secrets,
        );
        const base = {
          sessionId: this.id,
          turnId,
          turnIndex,
          requestId: `${turnId}-req-${requestIndex}`,
          requestIndex,
          timestamp: new Date().toISOString(),
          model: request.model,
          requestSnapshot,
        };

        // 4. Send the request to the model and time it.
        const started = performance.now();
        let response;
        try {
          response = await this.options.client.generate(request);
        } catch (error) {
          const message = sanitizeText(
            error instanceof Error ? error.message : String(error),
            secrets,
          );
          this.recordFailure(base, performance.now() - started, message);
          rollback();
          return { ok: false, error: message };
        }
        const latencyMs = performance.now() - started;
        const content = response.content;
        if (!content?.parts?.length) {
          const message = `The model returned no content (finish reason: ${response.finishReason ?? 'unknown'}).`;
          this.recordFailure(base, latencyMs, message, response);
          rollback();
          return { ok: false, error: message };
        }

        // 6-7. Detect function calls and execute them locally.
        const calls = (content.parts ?? []).flatMap((part) =>
          part.functionCall ? [part.functionCall] : [],
        );
        const executions: ToolExecution[] = calls.map((call) => ({
          name: call.name ?? '',
          args: call.args ?? {},
          result: this.tools.execute(call.name ?? '', call.args),
        }));

        // 5. Record metrics for this request.
        this.records = [
          ...this.records,
          {
            ...base,
            latencyMs,
            status: 'ok',
            error: null,
            finishReason: response.finishReason,
            usage: normalizeUsage(response.usageMetadata),
            rawUsageMetadata: sanitizeSnapshot(response.usageMetadata ?? null, secrets),
            responseSnapshot: sanitizeSnapshot(response.raw, secrets),
            toolExecutions: sanitizeSnapshot(executions, secrets),
          },
        ];

        // Keep the model content exactly as returned, so thought signatures survive.
        this.history.append(turnId, 'model', content);

        // 10. No function calls means this is the final answer.
        if (calls.length === 0) {
          return { ok: true, reply: textOf(content) };
        }

        // 8. Append the tool results to the conversation and go around again (9).
        this.history.append(turnId, 'user', toolResultContent(calls, executions));
        this.options.onChange?.();
      }

      rollback();
      return {
        ok: false,
        error: `Stopped after ${maxRequests} model requests in one turn. This limit prevents runaway loops and cost.`,
      };
    } finally {
      this.busy = false;
      this.options.onChange?.();
    }
  }

  private recordFailure(
    base: RequestBase,
    latencyMs: number,
    error: string,
    response?: { finishReason: string | null; usageMetadata: unknown; raw: unknown },
  ): void {
    const secrets = this.options.getSecrets?.() ?? [];
    this.records = [
      ...this.records,
      {
        ...base,
        latencyMs,
        status: 'error',
        error,
        finishReason: response?.finishReason ?? null,
        usage: normalizeUsage(response?.usageMetadata),
        rawUsageMetadata: sanitizeSnapshot(response?.usageMetadata ?? null, secrets),
        responseSnapshot: response ? sanitizeSnapshot(response.raw, secrets) : null,
        toolExecutions: [],
      },
    ];
  }
}

/** One user-role content holding a functionResponse part per call, in the order the model asked. */
function toolResultContent(
  calls: readonly { id?: string; name?: string }[],
  executions: readonly ToolExecution[],
): Content {
  return {
    parts: calls.map((call, i) => ({
      functionResponse: {
        ...(call.id && { id: call.id }),
        name: call.name ?? '',
        response: executions[i].result as Record<string, unknown>,
      },
    })),
  };
}

function newSessionId(): string {
  return `ses_${crypto.randomUUID().slice(0, 8)}`;
}
