import { collectBuildInfo, renderModule } from '../../../scripts/build-info.mjs';
import { BUILD_INFO, revisionLabel, UNAVAILABLE, type BuildInfo } from './build-info';
import { GENERATED_BUILD_INFO as FALLBACK } from './build-info.fallback';
import { APP_VERSION } from './version';

const SHA = 'a'.repeat(40);
const ROOT = '/project';

/** A fake git. Each key is the joined arguments. A missing key makes git fail. */
const fakeGit =
  (answers: Record<string, string>) =>
  (args: string[]): string => {
    const answer = answers[args.join(' ')];
    if (answer === undefined) {
      throw new Error('git failed');
    }
    return `${answer}\n`;
  };

const REPO = {
  'rev-parse --show-toplevel': ROOT,
  'rev-parse HEAD': SHA,
  'status --porcelain --untracked-files=normal': '',
  'rev-parse --is-shallow-repository': 'false',
};

const pkg = (file: string) =>
  file.endsWith('package.json') && !file.includes('genai')
    ? { version: '9.9.9' }
    : { version: '3.12.0' };

const collect = (answers: Record<string, string> | 'no-git', readJsonFile = pkg) =>
  collectBuildInfo({
    root: ROOT,
    run:
      answers === 'no-git'
        ? () => {
            throw new Error('spawn git ENOENT');
          }
        : fakeGit(answers),
    readJsonFile,
  });

describe('build provenance', () => {
  it('records the commit, a clean tree, the application and the SDK version', () => {
    expect(collect(REPO)).toEqual({
      appVersion: '9.9.9',
      gitCommit: SHA,
      gitCommitShort: 'aaaaaaa',
      workingTreeDirty: false,
      shallowClone: false,
      genaiSdkVersion: '3.12.0',
      unavailableReasons: [],
    });
  });

  it('flags uncommitted changes', () => {
    const info = collect({ ...REPO, 'status --porcelain --untracked-files=normal': ' M src/a.ts' });
    expect(info.workingTreeDirty).toBe(true);
    expect(info.gitCommit).toBe(SHA);
  });

  it('works in a shallow clone', () => {
    const info = collect({ ...REPO, 'rev-parse --is-shallow-repository': 'true' });
    expect(info.shallowClone).toBe(true);
    expect(info.gitCommit).toBe(SHA);
  });

  it('falls back to explicit "unavailable" values when git is not installed', () => {
    const info = collect('no-git');
    expect(info).toMatchObject({
      gitCommit: 'unavailable',
      gitCommitShort: 'unavailable',
      workingTreeDirty: 'unavailable',
      shallowClone: 'unavailable',
      appVersion: '9.9.9',
      genaiSdkVersion: '3.12.0',
    });
    expect(info.unavailableReasons.join(' ')).toMatch(/git is unavailable/);
  });

  it('falls back for a ZIP download (no .git directory)', () => {
    // git fails with "not a git repository".
    expect(collect({}).gitCommit).toBe('unavailable');
  });

  it('does not report a repository above the project (a ZIP unpacked inside another checkout)', () => {
    const info = collect({ ...REPO, 'rev-parse --show-toplevel': '/some/parent/repo' });
    expect(info.gitCommit).toBe('unavailable');
    expect(info.workingTreeDirty).toBe('unavailable');
    expect(info.unavailableReasons.join(' ')).toMatch(/not the root of a git repository/);
  });

  it('survives a repository without commits and a broken status', () => {
    const noCommit = collect({ 'rev-parse --show-toplevel': ROOT });
    expect(noCommit.gitCommit).toBe('unavailable');
    expect(noCommit.workingTreeDirty).toBe('unavailable');
    const garbage = collect({ ...REPO, 'rev-parse HEAD': 'not a sha' });
    expect(garbage.gitCommit).toBe('unavailable');
  });

  it('marks an unreadable SDK or package file as unavailable', () => {
    const info = collect(REPO, () => {
      throw new Error('unreadable');
    });
    expect(info.appVersion).toBe('unavailable');
    expect(info.genaiSdkVersion).toBe('unavailable');
  });

  it('contains no path, remote, author or e-mail address', () => {
    const text = JSON.stringify(collect(REPO));
    expect(text).not.toContain(ROOT);
    expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]+|https?:|git@|\\\\|[A-Za-z]:\\/);
    expect(Object.keys(collect(REPO)).sort()).toEqual([
      'appVersion',
      'genaiSdkVersion',
      'gitCommit',
      'gitCommitShort',
      'shallowClone',
      'unavailableReasons',
      'workingTreeDirty',
    ]);
  });

  it('writes a TypeScript module that exports the information', () => {
    const text = renderModule(collect(REPO));
    expect(text).toContain("import type { BuildInfo } from './build-info';");
    expect(text).toContain(`"gitCommit": "${SHA}"`);
    expect(text).toContain('export const GENERATED_BUILD_INFO: BuildInfo');
  });
});

describe('build info in the application', () => {
  it('the fallback module (used when the script did not run) says "unavailable" everywhere', () => {
    expect(FALLBACK.gitCommit).toBe(UNAVAILABLE);
    expect(FALLBACK.workingTreeDirty).toBe(UNAVAILABLE);
    expect(FALLBACK.genaiSdkVersion).toBe(UNAVAILABLE);
  });

  it('always reports the application version of the code', () => {
    expect(BUILD_INFO.appVersion).toBe(APP_VERSION);
    const fromScript = (BUILD_INFO as BuildInfo).genaiSdkVersion;
    expect(typeof fromScript).toBe('string');
  });

  it('formats a compact label', () => {
    const base: BuildInfo = { ...BUILD_INFO, appVersion: '1.2.3' };
    expect(revisionLabel({ ...base, gitCommitShort: 'abc1234', workingTreeDirty: false })).toBe(
      'v1.2.3 · abc1234',
    );
    expect(revisionLabel({ ...base, gitCommitShort: 'abc1234', workingTreeDirty: true })).toBe(
      'v1.2.3 · abc1234+dirty',
    );
    expect(
      revisionLabel({ ...base, gitCommitShort: UNAVAILABLE, workingTreeDirty: UNAVAILABLE }),
    ).toBe('v1.2.3 · revision unavailable');
  });
});
