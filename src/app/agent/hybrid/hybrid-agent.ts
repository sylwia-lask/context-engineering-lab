import { Agent, TurnAbort, type AgentOptions } from '../agent';
import { textOf } from '../conversation-history';
import { sanitizeText } from '../sanitize';
import { StrategyOutputError } from '../strategies/strategy';
import type { BuiltContext, ContextStrategy, StrategyStateView } from '../strategies/strategy';
import { EMPTY_TRAVEL_STATE, type TravelState } from '../strategies/structured-state';
import type { HistoryEntry, TurnOutcome } from '../types';
import { decide } from './decision';
import { HYBRID_FULL_HISTORY_ID, HYBRID_INCREMENTAL_STATE_ID } from './ids';
import {
  HYBRID_FULL_HISTORY_INSTRUCTION,
  HYBRID_INCREMENTAL_INSTRUCTION,
  HYBRID_REQUIREMENTS_SCHEMA,
  carryForward,
  parseHybridRequirements,
  type PendingExpiry,
} from './requirements';
import { SEARCH_APPLIED_OUTCOMES, type HybridRequirements, type HybridTurnDetails } from './types';

/**
 * The turn loop of the hybrid architectures. One ordinary turn is:
 *
 *   1. one schema-constrained model request that interprets the requirements (the ONLY model request);
 *   2. strict validation of its output;
 *   3. deterministic search, filtering, ranking and selection in TypeScript (`decide`);
 *   4. a deterministic answer, appended to the history.
 *
 * What the extraction request contains is the whole difference between the two architectures:
 *
 *  - hybrid-full-history (F): the earlier conversation as text (the user's messages and the previous
 *    deterministic answers) plus the latest message. No previous extraction output is passed on, so
 *    the requirements are rebuilt from the conversation every turn.
 *  - hybrid-incremental-state (G): the previous extracted state and the latest message, formatted
 *    exactly as Strategy E formats them. No conversation history and no previous answer.
 *
 * Both run on EVERY turn, scored or not. Whether a message asks for a flight is decided by the model
 * (`selectionRequested`), never by a scenario flag. The agent knows nothing about scenarios,
 * evaluation, expected answers or the flight database contents: the model never receives a flight.
 *
 * Injected context (controlled context length experiments): F reads the text of injected user and
 * assistant messages and does NOT read injected tool calls or tool output (they hold flight lists).
 * G ignores injected context entirely, because it has no history channel. Both are documented in
 * docs/METHODOLOGY.md.
 */
class HybridMemory implements ContextStrategy {
  readonly name: string;
  readonly config = {};
  /** G only: the previous extracted state. This is the architecture's one memory. */
  state: TravelState = structuredClone(EMPTY_TRAVEL_STATE);
  /**
   * G only: requirements the user limited to the current search that no search has applied yet, with the
   * value that returns when they end. Derived from the model's own extraction, never from a scenario.
   */
  pending: PendingExpiry = {};
  /** The latest validated extraction, kept only for the inspector and the evaluator. Never read back. */
  last: HybridRequirements | null = null;

  constructor(
    readonly id: string,
    readonly incremental: boolean,
  ) {
    this.name = incremental
      ? 'Incremental state + deterministic selection'
      : 'Full history + deterministic selection';
  }

  build(): BuiltContext {
    throw new Error('A hybrid architecture builds no effective context for a tool-using agent.');
  }
  saveState(): unknown {
    return this.incremental ? structuredClone(this.state) : null;
  }
  restoreState(saved: unknown): void {
    if (this.incremental) {
      this.state = structuredClone(saved as TravelState);
    }
    this.last = null;
  }
  /** Everything a failed turn must undo: the state and the pending expiries. */
  snapshot(): { state: TravelState; pending: PendingExpiry } {
    return { state: structuredClone(this.state), pending: structuredClone(this.pending) };
  }
  restore(saved: { state: TravelState; pending: PendingExpiry }): void {
    this.state = structuredClone(saved.state);
    this.pending = structuredClone(saved.pending);
    this.last = null;
  }
  reset(): void {
    this.state = structuredClone(EMPTY_TRAVEL_STATE);
    this.pending = {};
    this.last = null;
  }
  describeState(): StrategyStateView | null {
    return this.last ? { structuredState: structuredClone(this.last) } : null;
  }
}

/** One conversation message as a line of text. Tool parts and thoughts are not part of the conversation. */
function lines(entries: readonly HistoryEntry[]): string[] {
  return entries.flatMap((entry) => {
    const text = textOf(entry.content).trim();
    return text === '' ? [] : [`${entry.role === 'user' ? 'User' : 'Assistant'}: ${text}`];
  });
}

export interface HybridAgentOptions extends Omit<AgentOptions, 'strategy'> {
  readonly architecture: typeof HYBRID_FULL_HISTORY_ID | typeof HYBRID_INCREMENTAL_STATE_ID;
}

export class HybridAgent extends Agent {
  private readonly memory: HybridMemory;
  /** The record of the latest turn, for the inspector. Production data only. */
  lastTurn: HybridTurnDetails | null = null;

  constructor(options: HybridAgentOptions) {
    const memory = new HybridMemory(
      options.architecture,
      options.architecture === HYBRID_INCREMENTAL_STATE_ID,
    );
    super({ ...options, strategy: memory });
    this.memory = memory;
  }

  get architecture(): string {
    return this.memory.id;
  }

  override reset(): void {
    super.reset();
    this.lastTurn = null;
  }

  /** The exact text of the extraction request, and the previous state when the architecture has one. */
  private extractionInput(turnId: string, userText: string) {
    if (this.memory.id === HYBRID_FULL_HISTORY_ID) {
      const earlier = lines(this.history.entries.filter((e) => e.turnId !== turnId));
      return {
        instruction: HYBRID_FULL_HISTORY_INSTRUCTION,
        previousState: null,
        text: [
          'Earlier conversation:',
          earlier.length > 0 ? earlier.join('\n') : '(none)',
          '',
          'Latest user message:',
          userText,
        ].join('\n'),
      };
    }
    // The same layout as Strategy E's extraction request, so the two extractions stay comparable.
    const previousState = structuredClone(this.memory.state);
    return {
      instruction: HYBRID_INCREMENTAL_INSTRUCTION,
      previousState,
      text: [
        'Previous requirements:',
        JSON.stringify(previousState, null, 2),
        '',
        'Latest user message:',
        userText,
      ].join('\n'),
    };
  }

  override async send(userText: string): Promise<TurnOutcome> {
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
    const turnIndex = ++this.turnCount;
    const turnId = `turn-${turnIndex}`;

    // A failed turn is undone completely: history, selection and the incremental state.
    const historyLengthBefore = this.history.length;
    const selectionBefore = this.tools.selectedFlightId;
    const memoryBefore = this.memory.snapshot();
    const rollback = () => {
      this.history.truncate(historyLengthBefore);
      this.tools.restore(selectionBefore);
      this.memory.restore(memoryBefore);
    };

    this.history.append(turnId, 'user', { parts: [{ text: userText }] });
    this.options.onChange?.();
    this.memory.last = null;
    const input = this.extractionInput(turnId, userText);
    const blank: HybridTurnDetails = {
      architectureId: this.memory.id,
      extractionInput: input.text,
      previousState: input.previousState,
      rawOutput: null,
      requirements: null,
      objective: null,
      objectiveDefaulted: false,
      selectionRequested: null,
      currentSearchOnly: null,
      expiredFields: [],
      candidatesRetrieved: null,
      eligibleCandidates: null,
      selectedFlightId: null,
      outcome: null,
      outcomeDetail: null,
      explanation: null,
      modelLatencyMs: null,
      localComputationMs: 0,
      localOperations: [],
      toolExecutions: [],
    };
    this.lastTurn = blank;

    try {
      const raw = await this.sendOverhead(
        turnId,
        turnIndex,
        1,
        {
          purpose: 'state-extraction',
          systemInstruction: input.instruction,
          text: input.text,
          responseJsonSchema: HYBRID_REQUIREMENTS_SCHEMA,
        },
        secrets,
        epoch,
      );
      if (stale()) {
        return staleOutcome();
      }
      const modelLatencyMs = this.records.at(-1)?.latencyMs ?? null;
      this.lastTurn = { ...blank, rawOutput: sanitizeText(raw, secrets), modelLatencyMs };

      // Strict validation. Unusable output is a model failure and is not retried or repaired.
      let requirements: HybridRequirements;
      try {
        requirements = parseHybridRequirements(raw);
      } catch (error) {
        this.lastTurn = {
          ...this.lastTurn,
          outcome: 'invalid-output',
          outcomeDetail: {
            kind: 'invalid-output',
            reason: sanitizeText(error instanceof Error ? error.message : String(error), secrets),
          },
        };
        throw error;
      }
      this.memory.last = requirements;

      const decision = decide(requirements, this.tools);
      // Incremental architecture: a requirement limited to one search ends once a search applied it.
      const carried = carryForward(
        this.memory.state,
        this.memory.pending,
        requirements,
        SEARCH_APPLIED_OUTCOMES.includes(decision.outcome),
      );
      this.lastTurn = {
        ...this.lastTurn,
        requirements,
        objective: decision.objective ?? requirements.optimizationObjective,
        objectiveDefaulted: decision.objectiveDefaulted,
        selectionRequested: requirements.selectionRequested,
        currentSearchOnly: requirements.currentSearchOnly,
        expiredFields: this.memory.incremental ? carried.expired : [],
        candidatesRetrieved: decision.candidatesRetrieved,
        eligibleCandidates: decision.eligibleCandidates,
        selectedFlightId: decision.flight?.id ?? null,
        outcome: decision.outcome,
        outcomeDetail: decision.detail,
        explanation: decision.explanation,
        localComputationMs: decision.localComputationMs,
        localOperations: decision.operations,
        toolExecutions: decision.executions,
      };
      this.history.append(turnId, 'model', { parts: [{ text: decision.reply }] });
      if (this.memory.id === HYBRID_INCREMENTAL_STATE_ID) {
        this.memory.state = carried.state;
        this.memory.pending = { ...carried.pending };
      }
      this.options.onChange?.();
      return { ok: true, reply: decision.reply };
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
}
