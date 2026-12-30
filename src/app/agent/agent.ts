import { ConversationHistory, textOf } from './conversation-history';
import { RequestAborted, RequestNotSent, classifyApiError, failureKindOf } from './failures';
import { FlightTools } from './flights/flight-tools';
import { ORIGINAL_ORDER, type ResultOrder } from './flights/ordering';
import type { DatasetProfile } from './flights/template';
import { sanitizeSnapshot, sanitizeText } from './sanitize';
import { SnapshotStore } from './snapshot-store';
import { FullHistory } from './strategies/full-history';
import {
  StrategyOutputError,
  type ContextStrategy,
  type OverheadRequest,
} from './strategies/strategy';
import { normalizeUsage } from './usage';
import type {
  Content,
  ContextReport,
  FailureKind,
  GenerationSettings,
  LlmClient,
  LlmRequest,
  LlmResponse,
  RequestPurpose,
  RequestRecord,
  RequestSnapshot,
  ToolExecution,
  TurnFailure,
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
  | 'purpose'
  | 'strategyId'
  | 'contextReport'
  | 'timestamp'
  | 'model'
  | 'requestSnapshot'
>;

export interface AgentOptions {
  readonly client: LlmClient;
  readonly systemInstruction: string;
  /** Called on every request, so the model can be changed mid-conversation. */
  readonly getModel: () => string;
  /** The context strategy. Defaults to full history. It belongs to this agent alone. */
  readonly strategy?: ContextStrategy;
  /** The flight dataset profile. Fixed for the life of the agent. Defaults to "small". */
  readonly datasetProfile?: DatasetProfile;
  /** How searchFlights orders its results. Defaults to the dataset order. */
  readonly resultOrder?: ResultOrder;
  /** Cancels the request in flight, when the provider client supports it. */
  readonly signal?: AbortSignal;
  /** Client-side timeout of one model request. Undefined: no timeout. */
  readonly requestTimeoutMs?: number;
  /** Generation settings sent with every request, including strategy overhead. */
  readonly generation?: GenerationSettings;
  /** Safety limit: the most main model requests one user message may trigger. */
  readonly maxRequestsPerTurn?: number;
  /** Secrets (such as the API key) that must never appear in snapshots or errors. */
  readonly getSecrets?: () => readonly string[];
  /** Called whenever history, tool state or request records change. */
  readonly onChange?: () => void;
}

/** Ends a turn early. The failed request has already been recorded. */
export class TurnAbort extends Error {
  constructor(
    readonly error: string,
    readonly failure: TurnFailure,
    readonly kind: FailureKind,
  ) {
    super(error);
  }
}

/**
 * Steve, in plain TypeScript. No Angular, no agent framework.
 *
 * One user message is one turn. A turn can contain several LLM requests:
 * the model asks for tools, we run them and send the results back, until it answers in text.
 * The context strategy decides what the model sees. The history itself is never changed by it.
 */
export class Agent {
  readonly history = new ConversationHistory();
  readonly tools: FlightTools;
  readonly strategy: ContextStrategy;
  protected records: RequestRecord[] = [];
  protected turnCount = 0;
  protected busy = false;
  protected id = newSessionId();
  /** Incremented by reset(). A turn that started in an earlier epoch must not touch the new session. */
  protected epoch = 0;
  private snapshots: SnapshotStore;

  constructor(protected readonly options: AgentOptions) {
    this.tools = new FlightTools(
      options.datasetProfile ?? 'small',
      options.resultOrder ?? ORIGINAL_ORDER,
    );
    this.strategy = options.strategy ?? new FullHistory();
    this.snapshots = new SnapshotStore(() => this.options.getSecrets?.() ?? []);
  }

  get sessionId(): string {
    return this.id;
  }

  get requests(): readonly RequestRecord[] {
    return this.records;
  }

  /** Starts a fresh session: new session ID, empty history, no selection, no derived strategy state. */
  reset(): void {
    this.history.clear();
    this.tools.reset();
    this.strategy.reset();
    this.records = [];
    this.turnCount = 0;
    this.epoch++;
    this.busy = false;
    this.snapshots = new SnapshotStore(() => this.options.getSecrets?.() ?? []);
    this.id = newSessionId();
    this.options.onChange?.();
  }

  async send(userText: string): Promise<TurnOutcome> {
    if (this.busy) {
      return {
        ok: false,
        error: 'Steve is still working on the previous message.',
        failure: 'busy',
      };
    }
    this.busy = true;
    const epoch = this.epoch;
    const stale = (): boolean => this.epoch !== epoch;
    const staleOutcome = (): TurnOutcome => ({
      ok: false,
      error:
        'The session was reset while this message was being processed. The result was discarded.',
      failure: 'stale',
    });
    const secrets = this.options.getSecrets?.() ?? [];
    const maxRequests = this.options.maxRequestsPerTurn ?? DEFAULT_MAX_REQUESTS_PER_TURN;
    const turnIndex = ++this.turnCount;
    const turnId = `turn-${turnIndex}`;

    // A failed turn is undone completely: history, selection and derived strategy state.
    const historyLengthBefore = this.history.length;
    const selectionBefore = this.tools.selectedFlightId;
    const strategyBefore = this.strategy.saveState();
    const rollback = () => {
      this.history.truncate(historyLengthBefore);
      this.tools.restore(selectionBefore);
      this.strategy.restoreState(strategyBefore);
    };

    let requestIndex = 0;
    let mainRequests = 0;

    // 1-2. Receive the user message and append it to the history.
    this.history.append(turnId, 'user', { parts: [{ text: userText }] });
    this.options.onChange?.();

    try {
      // Strategy overhead (summary, state extraction). Once per turn, never per tool round.
      await this.strategy.prepareTurn?.({
        history: this.history.entries,
        currentTurnId: turnId,
        callModel: async (overhead) => {
          const reply = await this.sendOverhead(
            turnId,
            turnIndex,
            ++requestIndex,
            overhead,
            secrets,
            epoch,
          );
          return reply;
        },
      });
      if (stale()) {
        return staleOutcome();
      }

      while (true) {
        if (mainRequests >= maxRequests) {
          rollback();
          return {
            ok: false,
            error: `Stopped after ${maxRequests} model requests in one turn. This limit prevents runaway loops and cost.`,
            failure: 'request-limit',
            kind: 'loop-exhaustion',
          };
        }
        mainRequests++;
        requestIndex++;
        // 3. Build the effective context with the active strategy.
        const built = this.strategy.build({ history: this.history.entries, currentTurnId: turnId });
        const report: ContextReport = {
          strategyId: this.strategy.id,
          historyEntries: this.history.length,
          sentEntries: built.contents.length,
          turns: built.turns,
          removedToolEntries: built.removedToolEntries,
          summary: built.summary,
          structuredState: built.structuredState,
        };
        const request: LlmRequest = {
          model: this.options.getModel(),
          systemInstruction: this.options.systemInstruction,
          tools: this.tools.declarations,
          contents: built.contents,
          generation: this.options.generation,
          abortSignal: this.options.signal,
          timeoutMs: this.options.requestTimeoutMs,
        };
        const { response, latencyMs, base } = await this.dispatch(
          turnId,
          turnIndex,
          requestIndex,
          'main',
          request,
          report,
          secrets,
          epoch,
        );
        if (stale()) {
          return staleOutcome();
        }
        const content = response.content as Content;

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
        this.recordSuccess(base, latencyMs, response, executions, secrets);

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
    } catch (error) {
      if (stale()) {
        return staleOutcome();
      }
      rollback();
      if (error instanceof TurnAbort) {
        return { ok: false, error: error.error, failure: error.failure, kind: error.kind };
      }
      if (error instanceof StrategyOutputError) {
        return {
          ok: false,
          error: sanitizeText(error.message, secrets),
          failure: 'strategy-output',
          kind: error.failureKind,
        };
      }
      throw error;
    } finally {
      if (!stale()) {
        this.busy = false;
        this.options.onChange?.();
      }
    }
  }

  /** Sends a strategy's own request. It is recorded like any other request. */
  protected async sendOverhead(
    turnId: string,
    turnIndex: number,
    requestIndex: number,
    overhead: OverheadRequest,
    secrets: readonly string[],
    epoch: number,
  ): Promise<string> {
    const request: LlmRequest = {
      model: this.options.getModel(),
      systemInstruction: overhead.systemInstruction,
      tools: [],
      contents: [{ role: 'user', parts: [{ text: overhead.text }] }],
      generation: this.options.generation,
      responseJsonSchema: overhead.responseJsonSchema,
      abortSignal: this.options.signal,
      timeoutMs: this.options.requestTimeoutMs,
    };
    const { response, latencyMs, base } = await this.dispatch(
      turnId,
      turnIndex,
      requestIndex,
      overhead.purpose,
      request,
      null,
      secrets,
      epoch,
    );
    if (this.epoch !== epoch) {
      throw new TurnAbort('stale', 'api', 'api-error');
    }
    this.recordSuccess(base, latencyMs, response, [], secrets);
    return textOf(response.content as Content);
  }

  /**
   * Sends one request and times it. A failure is recorded and ends the turn.
   * Usage reported by a failed or empty response is kept in the record.
   * A request that was refused before anything was sent is not recorded at all.
   */
  private async dispatch(
    turnId: string,
    turnIndex: number,
    requestIndex: number,
    purpose: RequestPurpose,
    request: LlmRequest,
    contextReport: ContextReport | null,
    secrets: readonly string[],
    epoch: number,
  ): Promise<{ response: LlmResponse; latencyMs: number; base: RequestBase }> {
    const base: RequestBase = {
      sessionId: this.id,
      turnId,
      turnIndex,
      requestId: `${turnId}-req-${requestIndex}`,
      requestIndex,
      purpose,
      strategyId: this.strategy.id,
      contextReport,
      timestamp: new Date().toISOString(),
      model: request.model,
      requestSnapshot: this.snapshotOf(request, secrets),
    };
    const started = performance.now();
    let response: LlmResponse;
    try {
      response = await this.options.client.generate(request);
    } catch (error) {
      const message = sanitizeText(error instanceof Error ? error.message : String(error), secrets);
      if (this.epoch !== epoch) {
        throw new TurnAbort(message, 'api', 'api-error');
      }
      if (error instanceof RequestNotSent) {
        throw new TurnAbort(message, 'api', error.failureKind);
      }
      const kind = failureKindOf(error) ?? classifyApiError(message);
      this.recordFailure(base, performance.now() - started, message, undefined, secrets, {
        kind,
        abortedInFlight: error instanceof RequestAborted,
      });
      throw new TurnAbort(message, 'api', kind);
    }
    const latencyMs = performance.now() - started;
    if (!response.content?.parts?.length) {
      const message = `The model returned no content (finish reason: ${response.finishReason ?? 'unknown'}).`;
      this.recordFailure(base, latencyMs, message, response, secrets, {
        kind: 'model-output',
        abortedInFlight: false,
      });
      throw new TurnAbort(message, 'api', 'model-output');
    }
    return { response, latencyMs, base };
  }

  private recordSuccess(
    base: RequestBase,
    latencyMs: number,
    response: LlmResponse,
    executions: readonly ToolExecution[],
    secrets: readonly string[],
  ): void {
    this.records = [
      ...this.records,
      {
        ...base,
        latencyMs,
        status: 'ok',
        error: null,
        failureKind: null,
        finishReason: response.finishReason,
        modelVersion: response.modelVersion ?? null,
        usage: normalizeUsage(response.usageMetadata),
        rawUsageMetadata: sanitizeSnapshot(response.usageMetadata ?? null, secrets),
        responseSnapshot: sanitizeSnapshot(response.raw, secrets),
        toolExecutions: sanitizeSnapshot(executions, secrets),
      },
    ];
  }

  private recordFailure(
    base: RequestBase,
    latencyMs: number,
    error: string,
    response:
      | {
          finishReason: string | null;
          usageMetadata: unknown;
          raw: unknown;
          modelVersion?: string | null;
        }
      | undefined,
    secrets: readonly string[],
    detail: { kind: FailureKind; abortedInFlight: boolean },
  ): void {
    this.records = [
      ...this.records,
      {
        ...base,
        latencyMs,
        status: 'error',
        error,
        failureKind: detail.kind,
        abortedInFlight: detail.abortedInFlight,
        // The request left the client, so the provider may have processed and billed it.
        providerMayHaveProcessed: true,
        finishReason: response?.finishReason ?? null,
        modelVersion: response?.modelVersion ?? null,
        usage: normalizeUsage(response?.usageMetadata),
        rawUsageMetadata: sanitizeSnapshot(response?.usageMetadata ?? null, secrets),
        responseSnapshot: response ? sanitizeSnapshot(response.raw, secrets) : null,
        toolExecutions: [],
      },
    ];
  }

  /**
   * The request as it will be sent to Gemini, shaped like the generateContent call.
   * The messages are shared, frozen copies (see SnapshotStore), so a long conversation does not
   * store its whole history again for every request.
   */
  private snapshotOf(request: LlmRequest, secrets: readonly string[]): RequestSnapshot {
    const g = request.generation;
    const config = sanitizeSnapshot(
      {
        systemInstruction: request.systemInstruction,
        tools: request.tools.length > 0 ? [{ functionDeclarations: request.tools }] : [],
        ...(g?.temperature !== undefined && { temperature: g.temperature }),
        ...(g?.seed !== undefined && { seed: g.seed }),
        ...((g?.thinkingLevel !== undefined || g?.thinkingBudget !== undefined) && {
          thinkingConfig: {
            ...(g.thinkingLevel !== undefined && { thinkingLevel: g.thinkingLevel }),
            ...(g.thinkingBudget !== undefined && { thinkingBudget: g.thinkingBudget }),
          },
        }),
        ...(request.responseJsonSchema && { responseJsonSchema: request.responseJsonSchema }),
      },
      secrets,
    );
    return Object.freeze({
      model: request.model,
      config,
      contents: Object.freeze(request.contents.map((c) => this.snapshots.intern(c))),
    });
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
