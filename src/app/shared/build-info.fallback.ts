import type { BuildInfo } from './build-info';

/**
 * Used when scripts/build-info.mjs has not run (for instance `ng build` was called directly). The
 * build still succeeds, and every revision field says "unavailable".
 */
export const GENERATED_BUILD_INFO: BuildInfo = {
  appVersion: 'unavailable',
  gitCommit: 'unavailable',
  gitCommitShort: 'unavailable',
  workingTreeDirty: 'unavailable',
  shallowClone: 'unavailable',
  genaiSdkVersion: 'unavailable',
  unavailableReasons: ['build metadata was not generated for this build'],
};
