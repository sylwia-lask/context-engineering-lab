import { resolveSettings, strategyDefinition } from '../agent/strategies';
import { ARCHITECTURE_NAMES } from '../agent/hybrid/ids';
import { isContextStrategy, type StrategySelection } from './types';

/**
 * The identity of one comparison condition.
 *
 * A strategy ID names an implementation. A configuration ID names an implementation together with
 * the settings that change its behaviour. Two configurations of one strategy (the Structured State
 * ablation, or two window sizes) must never share a row, a chart series or a ranking, so everything
 * that groups results groups by configuration ID.
 *
 * The ID of a configuration whose settings all equal the defaults is the plain strategy ID, so a run
 * with default settings keeps the identity it always had. Otherwise it is the strategy ID, `#`, and
 * the settings that differ from the defaults, sorted by key (`structured-state#includePreviousAssistantResponse=0`).
 * Controls and hybrid architectures have no settings: their configuration ID is their ID.
 */
export function configurationId(
  id: string,
  settings: Readonly<Record<string, number>> = {},
): string {
  if (!isContextStrategy(id)) {
    return id;
  }
  const definition = strategyDefinition(id);
  const resolved = resolveSettings(definition, settings);
  const changed = definition.settings
    .filter((s) => resolved[s.key] !== s.default)
    .map((s) => `${s.key}=${resolved[s.key]}`)
    .sort();
  return changed.length === 0 ? id : `${id}#${changed.join(',')}`;
}

/** The strategy ID inside a configuration ID. */
export const baseStrategyId = (configId: string): string => configId.split('#')[0];

/** The display name of a selection: the strategy name, or the name of its configuration. */
export function configurationName(
  id: string,
  settings: Readonly<Record<string, number>> = {},
): string {
  if (!isContextStrategy(id)) {
    return ARCHITECTURE_NAMES[id] ?? id;
  }
  const definition = strategyDefinition(id);
  const resolved = resolveSettings(definition, settings);
  const named = definition.configurationName?.(resolved);
  if (named) {
    return named;
  }
  const changed = definition.settings.filter((s) => resolved[s.key] !== s.default);
  return changed.length === 0
    ? definition.name
    : `${definition.name} (${changed.map((s) => `${s.key}=${resolved[s.key]}`).join(', ')})`;
}

export const selectionConfigurationId = (s: StrategySelection): string =>
  configurationId(s.id, s.settings);

/** Duplicate configurations would run the same condition twice under one identity. */
export function duplicateConfigurations(selections: readonly StrategySelection[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const s of selections) {
    const id = selectionConfigurationId(s);
    if (seen.has(id)) {
      duplicates.add(id);
    }
    seen.add(id);
  }
  return [...duplicates];
}
