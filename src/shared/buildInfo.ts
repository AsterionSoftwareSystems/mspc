/**
 * t-603: which build is running, exactly. The version number alone does not say: two builds of 0.4.653
 * (a release and a dev build off a later commit) print the same "v0.4.653". So Settings shows the short
 * git sha and the build date next to it.
 *
 * Both are fixed at BUILD time by electron.vite.config.ts (`__BUILD_SHA__` / `__BUILD_DATE__`, beside
 * `__APP_VERSION__`) — nothing at runtime shells out to git, and no main-process file is involved.
 * This module is the pure half: resolve the two values from an environment, and format them for display.
 */

export interface BuildInfo {
  /** Short git sha (7-12 lowercase hex), or '' when unknown. */
  sha: string;
  /** Build date as YYYY-MM-DD, or '' when unknown. */
  date: string;
}

const SHA = /^[0-9a-f]{7,12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Accept a value only if it looks like what it claims to be. A build that could not read git (a source
 *  tarball, a shallow CI checkout) must show nothing rather than a stray error string; a full 40-char hash
 *  is cut to its first 12 characters. */
export function cleanBuildInfo(sha: unknown, date: unknown): BuildInfo {
  const s = typeof sha === 'string' ? sha.trim().toLowerCase().slice(0, 12) : '';
  const d = typeof date === 'string' ? date.trim().slice(0, 10) : '';
  return { sha: SHA.test(s) ? s : '', date: DATE.test(d) ? d : '' };
}

/** "a1b2c3d · 2026-09-20", one part alone if only one is known, '' if neither (the UI then draws no line). */
export function formatBuildStamp(info: BuildInfo): string {
  return [info.sha, info.date].filter(Boolean).join(' · ');
}

export interface BuildInfoSources {
  /** Only BUILD_SHA / BUILD_DATE are read; typed loosely so `process.env` is accepted as is. */
  env: Record<string, string | undefined>;
  /** `git rev-parse --short=7 HEAD`; may throw when there is no git or no repo. */
  gitShortSha: () => string;
  now: () => Date;
}

/** Build-time resolution: an explicit env value wins (a CI that builds from an export, or a reproducible
 *  build), then git, then the clock for the date. Never throws. */
export function resolveBuildInfo(src: BuildInfoSources): BuildInfo {
  let fromGit = '';
  try { fromGit = src.gitShortSha(); } catch { /* no git here — the sha is simply unknown */ }
  const sha = cleanBuildInfo(src.env.BUILD_SHA || fromGit, '').sha;
  const date = cleanBuildInfo('', src.env.BUILD_DATE || src.now().toISOString().slice(0, 10)).date;
  return { sha, date };
}
