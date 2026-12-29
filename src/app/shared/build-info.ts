/**
 * Where the code of this build came from. Recorded in every benchmark export so a result can be traced
 * to the exact revision that produced it.
 *
 * Every field that could not be obtained is the string "unavailable", never an empty value or a guess.
 * Nothing here contains a path, a remote, an author or an e-mail address.
 */
export type Unavailable = 'unavailable';

export interface BuildInfo {
  readonly appVersion: string;
  /** Full 40 character commit SHA of HEAD at build time. */
  readonly gitCommit: string | Unavailable;
  readonly gitCommitShort: string | Unavailable;
  /** True when the working tree had uncommitted changes (tracked or untracked, not ignored files). */
  readonly workingTreeDirty: boolean | Unavailable;
  readonly shallowClone: boolean | Unavailable;
  /** The installed @google/genai version. */
  readonly genaiSdkVersion: string | Unavailable;
  /** Why something is unavailable. Plain sentences, no paths. */
  readonly unavailableReasons: readonly string[];
}

export const UNAVAILABLE: Unavailable = 'unavailable';

// "@build-info" resolves to build-info.generated.ts when the prebuild script has written it, and to
// build-info.fallback.ts otherwise (see tsconfig.json "paths").
import { GENERATED_BUILD_INFO } from '@build-info';
import { APP_VERSION } from './version';

/** The application version is the constant in version.ts. The generated one (package.json) must agree with it. */
export const BUILD_INFO: BuildInfo = { ...GENERATED_BUILD_INFO, appVersion: APP_VERSION };

/** A short label for the UI, for instance "v0.4.0 · 1a2b3c4+dirty" or "v0.4.0 · revision unavailable". */
export function revisionLabel(info: BuildInfo = BUILD_INFO): string {
  const revision =
    info.gitCommitShort === UNAVAILABLE
      ? 'revision unavailable'
      : `${info.gitCommitShort}${info.workingTreeDirty === true ? '+dirty' : ''}`;
  return `v${info.appVersion} · ${revision}`;
}
