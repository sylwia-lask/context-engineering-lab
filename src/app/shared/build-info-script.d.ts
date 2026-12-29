/** Types of scripts/build-info.mjs, which is plain JavaScript. */
declare module '*/scripts/build-info.mjs' {
  export const UNAVAILABLE: 'unavailable';
  export interface CollectedBuildInfo {
    appVersion: string;
    gitCommit: string;
    gitCommitShort: string;
    workingTreeDirty: boolean | 'unavailable';
    shallowClone: boolean | 'unavailable';
    genaiSdkVersion: string;
    unavailableReasons: string[];
  }
  export function collectBuildInfo(options: {
    root: string;
    run?: (args: string[], cwd: string) => string;
    readJsonFile?: (file: string) => unknown;
  }): CollectedBuildInfo;
  export function renderModule(info: unknown): string;
}
