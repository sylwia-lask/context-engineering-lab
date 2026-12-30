import type { RequestRecord } from '../../agent/types';
import { normalizeUsage } from '../../agent/usage';
import type {
  ConstraintKey,
  FlightConstraints,
  TurnEvaluation,
  Verdict,
} from '../../evaluation/types';
import type { MemoryAnalysis } from '../../scenarios/memory-dependence';
import type { PricingConfig } from '../pricing';
import type { TurnResult } from '../types';
import { summarizeRequests } from '../usage-totals';

/** Test fixtures: hand-built request records and turn results with exactly known numbers. */

export const PRICES: PricingConfig = {
  label: 'test prices',
  inputPerMillion: 1,
  cachedInputPerMillion: 0.5,
  outputPerMillion: 2,
  thinkingPerMillion: null,
};

/** A request record built from raw usageMetadata, the way the agent does. */
export function record(
  patch: Partial<RequestRecord> & { usageMetadata?: unknown } = {},
): RequestRecord {
  const { usageMetadata, ...rest } = patch;
  return {
    sessionId: 's',
    turnId: 'turn-1',
    turnIndex: 1,
    requestId: 'turn-1-req-1',
    requestIndex: 1,
    purpose: 'main',
    strategyId: 'full-history',
    contextReport: null,
    timestamp: '2027-01-01T00:00:00Z',
    model: 'm',
    latencyMs: 100,
    status: 'ok',
    error: null,
    finishReason: 'STOP',
    usage: normalizeUsage(usageMetadata ?? null),
    rawUsageMetadata: usageMetadata ?? null,
    requestSnapshot: { model: 'm', config: { systemInstruction: '', tools: [] }, contents: [] },
    responseSnapshot: null,
    toolExecutions: [],
    ...rest,
  };
}

/** A request that reported complete usage: prompt, cached, output (candidates) and total tokens. */
export const usageRecord = (
  prompt: number,
  output: number,
  extra: Partial<RequestRecord> = {},
  cached: number | null = 0,
) =>
  record({
    usageMetadata: {
      promptTokenCount: prompt,
      ...(cached !== null && { cachedContentTokenCount: cached }),
      candidatesTokenCount: output,
      thoughtsTokenCount: 0,
      totalTokenCount: prompt + output,
    },
    ...extra,
  });

export interface FakeTurn {
  readonly id?: string;
  readonly scored: boolean;
  /** 0 marks a skipped turn. */
  readonly attempts?: number;
  readonly records?: readonly RequestRecord[];
  readonly verdict?: Verdict | null;
  readonly constraints?: FlightConstraints;
  readonly violated?: readonly ConstraintKey[];
  readonly selected?: string | null;
  readonly expected?: readonly string[];
  readonly analysis?: MemoryAnalysis | null;
  readonly status?: TurnResult['status'];
  readonly pricing?: PricingConfig | null;
}

let counter = 0;

/** A turn result whose metrics are summed from the given records. */
export function fakeTurn(t: FakeTurn): TurnResult {
  const attempts = t.attempts ?? (t.records?.length ? 1 : 0);
  const verdict =
    t.verdict === undefined ? (t.scored && attempts > 0 ? 'correct' : null) : t.verdict;
  const evaluation: TurnEvaluation | null =
    verdict === null
      ? null
      : {
          turnId: t.id ?? `t${counter}`,
          scored: t.scored,
          verdict,
          passed: verdict === 'correct',
          selectedFlightId: t.selected ?? (verdict === 'missing-selection' ? null : 'F01'),
          expectedFlightIds: t.expected ?? ['F01'],
          selectionMadeThisTurn: verdict !== 'missing-selection',
          selectedFlightExists: verdict !== 'invalid-selection' && verdict !== 'missing-selection',
          hardConstraintsSatisfied:
            verdict === 'correct' || verdict === 'suboptimal'
              ? true
              : verdict === 'constraint-violation'
                ? false
                : null,
          objectiveSatisfied: verdict === 'correct',
          violatedConstraints: [...(t.violated ?? [])],
        };
  const index = counter++;
  return {
    turnId: t.id ?? `t${index}`,
    index,
    label: `turn ${index}`,
    scored: t.scored,
    prompt: 'prompt',
    status: t.status ?? (attempts > 0 ? 'completed' : 'skipped'),
    attempts,
    attemptTurnIds: [],
    requestIds: (t.records ?? []).map((r) => r.requestId),
    startedAt: '2027-01-01T00:00:00Z',
    endedAt: '2027-01-01T00:00:01Z',
    durationMs: 1,
    reply: null,
    error: null,
    failure: null,
    failureKind: null,
    evaluation,
    expectedConstraints: t.constraints ?? {},
    objective: 'cheapest',
    memoryDependent: null,
    memoryAnalysis: t.analysis ?? null,
    selectionDiagnostics: null,
    claim: null,
    contextTokensAtStart: null,
    stateMismatches: null,
    extractionDiagnostics: null,
    hybrid: null,
    strategyState: null,
    metrics: summarizeRequests(t.records ?? [], t.pricing === undefined ? PRICES : t.pricing),
  };
}
