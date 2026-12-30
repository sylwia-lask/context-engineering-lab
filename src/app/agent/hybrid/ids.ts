/**
 * The two hybrid decision architectures. They are NOT context strategies: they are a separate
 * experimental family in which the model only interprets the requirements and deterministic
 * TypeScript searches, filters and selects the flight.
 */
export const HYBRID_FULL_HISTORY_ID = 'hybrid-full-history';
export const HYBRID_INCREMENTAL_STATE_ID = 'hybrid-incremental-state';

export const HYBRID_IDS: readonly string[] = [HYBRID_FULL_HISTORY_ID, HYBRID_INCREMENTAL_STATE_ID];

export const isHybridId = (id: string): boolean => HYBRID_IDS.includes(id);

/** The architecture of every context strategy and control: the LLM chooses the flight with tools. */
export const LLM_AGENT_ARCHITECTURE = 'llm-tool-agent';

export type ArchitectureId =
  | typeof LLM_AGENT_ARCHITECTURE
  | typeof HYBRID_FULL_HISTORY_ID
  | typeof HYBRID_INCREMENTAL_STATE_ID;

export const ARCHITECTURE_NAMES: Record<string, string> = {
  [LLM_AGENT_ARCHITECTURE]: 'LLM agent with tools (context strategy)',
  [HYBRID_FULL_HISTORY_ID]: 'Full history + deterministic selection',
  [HYBRID_INCREMENTAL_STATE_ID]: 'Incremental state + deterministic selection',
};

export function architectureOf(conditionId: string): ArchitectureId {
  return isHybridId(conditionId) ? (conditionId as ArchitectureId) : LLM_AGENT_ARCHITECTURE;
}
