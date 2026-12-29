import { CONFERENCE_SPEAKER } from './conference-speaker';
import { CONTROLLED_CONTEXT } from './controlled-context';
import { RETENTION } from './retention';
import { RETENTION_PAIR_A, RETENTION_PAIR_B } from './retention-paired';
import type { ScenarioDefinition } from './types';

/**
 * Every benchmark scenario the app offers. To add one, create a file that exports a
 * ScenarioDefinition and list it here. See CONTRIBUTING.md.
 */
export const SCENARIOS: readonly ScenarioDefinition[] = [
  CONFERENCE_SPEAKER,
  RETENTION,
  CONTROLLED_CONTEXT,
  RETENTION_PAIR_A,
  RETENTION_PAIR_B,
];

export function scenarioById(id: string): ScenarioDefinition {
  const scenario = SCENARIOS.find((s) => s.id === id);
  if (!scenario) {
    throw new Error(`Unknown scenario "${id}".`);
  }
  return scenario;
}
