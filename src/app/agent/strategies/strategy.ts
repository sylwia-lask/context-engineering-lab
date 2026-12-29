import type { Content, ContextReport, HistoryEntry, RequestPurpose } from '../types';

/**
 * A context strategy decides what the model sees. The conversation history is never changed.
 * A strategy reads the history and builds the effective context for each request.
 * Some strategies keep their own derived state, which must be restorable so a failed turn can be undone.
 */
export interface ContextStrategy {
  readonly id: string;
  readonly name: string;
  /** The settings this instance was created with. Recorded in benchmark exports. */
  readonly config: Readonly<Record<string, number>>;

  /**
   * Called once per user turn, after the user message is in the history and before the first
   * main request. A strategy may spend overhead requests here through `input.callModel`.
   * Never called again while the agent loops over tool calls in the same turn.
   */
  prepareTurn?(input: PrepareInput): Promise<void>;

  /** Builds the effective context for one main request. Pure with respect to the history. */
  build(input: TurnInput): BuiltContext;

  /** Copies the derived state, for rollback. Stateless strategies return null. */
  saveState(): unknown;
  restoreState(saved: unknown): void;
  /** Forgets all derived state. */
  reset(): void;
  /** The derived state in a displayable form, or null for stateless strategies. */
  describeState(): StrategyStateView | null;
}

export interface TurnInput {
  /** The complete recorded history, including the messages of the current turn so far. */
  readonly history: readonly HistoryEntry[];
  readonly currentTurnId: string;
}

/** A request a strategy makes on its own behalf. The agent sends and records it. */
export interface OverheadRequest {
  readonly purpose: Exclude<RequestPurpose, 'main'>;
  readonly systemInstruction: string;
  readonly text: string;
  readonly responseJsonSchema?: Record<string, unknown>;
}

export interface PrepareInput extends TurnInput {
  /** Sends an overhead request and returns the reply text. Throws if the request fails. */
  readonly callModel: (request: OverheadRequest) => Promise<string>;
}

export interface BuiltContext {
  readonly contents: Content[];
  readonly turns: ContextReport['turns'];
  readonly removedToolEntries: number;
  readonly summary: string | null;
  readonly structuredState: unknown;
}

export interface StrategyStateView {
  readonly summary?: string | null;
  readonly structuredState?: unknown;
}

/** Thrown when a strategy's own request returned something it cannot use. */
export class StrategyOutputError extends Error {
  constructor(
    message: string,
    /** "invalid-structured-output" for unparsable JSON, "model-output" for an empty reply. */
    readonly failureKind:
      'invalid-structured-output' | 'model-output' = 'invalid-structured-output',
  ) {
    super(message);
  }
}

/** A tunable setting, described so the UI can render a field for it. */
export interface StrategySetting {
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  /**
   * oolean settings are stored as 0 or 1 (like every setting, as a number, so that they fit the
   * same exports) and are shown as a checkbox. Absent means a plain number.
   */
  readonly kind?: 'number' | 'boolean';
}

export interface StrategyDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly settings: readonly StrategySetting[];
  /** Builds a fresh strategy with its own empty state. Missing settings use the defaults. */
  create(settings?: Readonly<Record<string, number>>): ContextStrategy;
  /**
   * The display name of one configuration of this strategy, when the configurations must be told
   * apart by name (for instance two ablation conditions in one benchmark). Absent: 
ame.
   * settings is already resolved (defaults filled in).
   */
  configurationName?(settings: Readonly<Record<string, number>>): string;
}

/** Fills in defaults and clamps values, so a bad setting can never break a strategy. */
export function resolveSettings(
  definition: Pick<StrategyDefinition, 'settings'>,
  given: Readonly<Record<string, number>> = {},
): Record<string, number> {
  return Object.fromEntries(
    definition.settings.map((s) => {
      const value = Number.isFinite(given[s.key]) ? Math.round(given[s.key]) : s.default;
      return [s.key, Math.min(s.max, Math.max(s.min, value))];
    }),
  );
}
