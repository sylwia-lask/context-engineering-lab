import { copyContents, prependText, renderTranscript, splitCurrent, type TurnGroup } from './turns';
import {
  StrategyOutputError,
  resolveSettings,
  type BuiltContext,
  type ContextStrategy,
  type PrepareInput,
  type StrategyDefinition,
  type StrategyStateView,
  type TurnInput,
} from './strategy';

export const SUMMARY_INSTRUCTION = `You keep a running summary of a conversation between a user and an AI travel agent.
You receive the current summary (if any) and a new excerpt of the conversation. Write one updated summary that covers both.
Keep: the trip details the user gave, every requirement and preference that is currently active, requirements that were changed or cancelled (say clearly that they no longer apply), flights the agent recommended with their IDs and the reasons, and any open question or undecided point.
Leave out small talk and anything that does not help continue the conversation.
Write plain text in under 250 words. Do not invent facts.`;

interface SummaryState {
  summary: string;
  /** How many completed turns are covered by the summary. */
  summarizedTurns: number;
  /** How many completed turns existed when a summary was last considered. */
  lastCheckedTurns: number;
}

const EMPTY: SummaryState = { summary: '', summarizedTurns: 0, lastCheckedTurns: 0 };

/**
 * Strategy D: older turns are replaced by a rolling summary written by a separate model request.
 * After every `triggerEveryTurns` completed turns, the turns that fall out of the most recent
 * `keepRecentTurns` are folded into the summary. Until then they stay in the context verbatim,
 * so nothing is lost between summaries. The current turn is never summarized, and the summary
 * is written once per turn, not once per tool-calling request.
 */
export class Summarization implements ContextStrategy {
  readonly id = 'summarization';
  readonly name = 'Conversation summarization';
  readonly config: Record<string, number>;
  private state: SummaryState = { ...EMPTY };

  constructor(
    private readonly triggerEveryTurns: number,
    private readonly keepRecentTurns: number,
  ) {
    this.config = { triggerEveryTurns, keepRecentTurns };
  }

  async prepareTurn({ history, currentTurnId, callModel }: PrepareInput): Promise<void> {
    const { completed } = splitCurrent(history, currentTurnId);
    if (completed.length - this.state.lastCheckedTurns < this.triggerEveryTurns) {
      return;
    }
    const upTo = Math.max(this.state.summarizedTurns, completed.length - this.keepRecentTurns);
    const toSummarize: TurnGroup[] = completed.slice(this.state.summarizedTurns, upTo);
    this.state = { ...this.state, lastCheckedTurns: completed.length };
    if (toSummarize.length === 0) {
      return;
    }
    const reply = await callModel({
      purpose: 'summarization',
      systemInstruction: SUMMARY_INSTRUCTION,
      text: [
        'Current summary:',
        this.state.summary || '(none yet)',
        '',
        'New conversation excerpt:',
        renderTranscript(toSummarize),
      ].join('\n'),
    });
    if (!reply.trim()) {
      throw new StrategyOutputError(
        'The summarization request returned an empty summary.',
        'model-output',
      );
    }
    this.state = { ...this.state, summary: reply.trim(), summarizedTurns: upTo };
  }

  build({ history, currentTurnId }: TurnInput): BuiltContext {
    const { completed, current } = splitCurrent(history, currentTurnId);
    const verbatim = completed.slice(this.state.summarizedTurns);
    let contents = copyContents([...verbatim, current].flatMap((g) => g.entries));
    if (this.state.summary) {
      contents = prependText(
        contents,
        `Summary of the earlier conversation (written automatically):\n${this.state.summary}`,
      );
    }
    return {
      contents,
      turns: [
        ...completed.map((g, i) =>
          i < this.state.summarizedTurns
            ? { turnId: g.turnId, status: 'summarized' as const, removedEntries: g.entries.length }
            : { turnId: g.turnId, status: 'kept' as const, removedEntries: 0 },
        ),
        { turnId: current.turnId, status: 'current' as const, removedEntries: 0 },
      ],
      removedToolEntries: 0,
      summary: this.state.summary || null,
      structuredState: null,
    };
  }

  saveState = (): SummaryState => ({ ...this.state });
  restoreState(saved: unknown): void {
    this.state = { ...(saved as SummaryState) };
  }
  reset(): void {
    this.state = { ...EMPTY };
  }
  describeState = (): StrategyStateView => ({ summary: this.state.summary || null });
}

export const SUMMARIZATION: StrategyDefinition = {
  id: 'summarization',
  name: 'Conversation summarization',
  description:
    'Replaces older turns with a rolling summary written by an extra model request. Recent turns stay verbatim.',
  settings: [
    {
      key: 'triggerEveryTurns',
      label: 'Summarize every N completed turns',
      min: 1,
      max: 50,
      default: 3,
    },
    { key: 'keepRecentTurns', label: 'Recent turns kept verbatim', min: 0, max: 50, default: 2 },
  ],
  create(settings) {
    const s = resolveSettings(SUMMARIZATION, settings);
    return new Summarization(s['triggerEveryTurns'], s['keepRecentTurns']);
  },
};
