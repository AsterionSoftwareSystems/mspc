/**
 * t-564 — a hive-level lock so two app instances can never open the same hive at once.
 * Design: research/munder-difflin/t564-hive-lock-kevin.md (approved by god 2026-09-13).
 *
 * Pure, Electron-free module (no `import 'electron'` anywhere here) so every function is
 * directly unit-testable with plain temp dirs and real PIDs — no jsdom/Electron fixture
 * needed. `src/main/hive.ts` is the only caller; it supplies everything Electron-specific
 * (the app identity, `app.getPath('appData')` for the legacy config dir, etc.).
 *
 * Two detectors, because there are two different kinds of "another app has this hive open":
 *
 *  A. LEGACY — 0.4.6, a Kimi-launcher AppImage, or any pre-t-564 packaged MSPC build. All of
 *     these share ONE Electron app identity (`~/.config/munder-difflin`, t-562c's own design),
 *     so they can never write a lock file of their own — this code doesn't exist for them.
 *     `detectLegacyOwner` is read-only: it reads that shared identity's `config.json` and
 *     Electron's own `SingletonLock` symlink (the exact artifact
 *     `hive/bin/cutover-046-to-mspc.sh`'s `lock_pid()` already parses and trusts), never
 *     writes to or signals it.
 *  B. Any OTHER MSPC identity (dev/isolated builds, or a future one) gets its OWN separate
 *     Electron singleton, so nothing stops two of those opening the same hive. `acquireHiveLock`
 *     writes `<hiveRoot>/owner.lock`, using this codebase's existing O_CREAT|O_EXCL ('wx')
 *     convention (see floorContent.ts/floorBackup.ts/skills.ts) rather than a new dependency —
 *     `isAlive`'s `process.kill(pid, 0)` gets the same "gone the instant the process dies"
 *     property a real flock(2) would, cross-platform, with no native module.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, unlinkSync, writeSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { join } from 'node:path';
import type { HiveLockInfo } from '../shared/hiveLock';

export type { HiveLockInfo };

export const LOCK_FILE_NAME = 'owner.lock';

function envMs(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
/** How often the holder rewrites `heartbeatAt` while it holds the lock. Only load-bearing
 *  for a lock file on a DIFFERENT host, where a PID can't be checked for liveness at all. */
export const HIVE_LOCK_HEARTBEAT_MS = envMs('HIVE_LOCK_HEARTBEAT_MS', 15_000);
/** Cross-host staleness: a heartbeat this old (≈3 missed beats) is treated as abandoned. */
export const HIVE_LOCK_STALE_MS = envMs('HIVE_LOCK_STALE_MS', 45_000);

export function lockFilePath(hiveRoot: string): string {
  return join(hiveRoot, LOCK_FILE_NAME);
}

/** Signal 0 asks the kernel "does this pid exist" — it sends nothing, so this never
 *  touches the other process. ESRCH = definitely dead; anything else (no throw, or EPERM
 *  for a pid we don't own) means the pid is still in the process table — cross-platform
 *  (Node emulates signal 0 on Windows too), unlike parsing `/proc/<pid>/stat` the way the
 *  bash cutover script's `alive()` does.
 *
 *  But a pid in the table is not necessarily still RUNNING: an exited-but-unreaped
 *  ZOMBIE (Linux/macOS) keeps its pid until ITS OWN parent collects the exit status —
 *  which is never us (we are not that process's parent, whether it's the legacy 0.4.6
 *  build or another MSPC instance, so `waitpid` is no help against it either way).
 *  Where `/proc` exists (Linux), its own state field is the only way to tell — same
 *  distinction the bash cutover script's `alive()` already makes, for exactly this
 *  reason (its own comment: "An app this script started stays a zombie until reaped").
 *  Off Linux (no `/proc`, or a permission error reading it) this just trusts the
 *  signal-0 result — a narrow, self-resolving gap (the real parent almost always reaps
 *  within moments) rather than a portability regression. */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2).trim()[0];
    return state !== 'Z';
  } catch { return true; }
}

function isWellFormed(j: unknown): j is HiveLockInfo {
  const o = j as Record<string, unknown> | null;
  return !!o && typeof o.pid === 'number' && typeof o.hostname === 'string' &&
    typeof o.appIdentity === 'string' && typeof o.isolated === 'boolean' &&
    typeof o.version === 'string' && typeof o.startedAt === 'string' && typeof o.heartbeatAt === 'string';
}

/** Null for both "no file" and "file exists but is not a well-formed lock" — a caller
 *  treats a corrupt lock exactly like a stale one (nothing is reliably holding it). */
export function readHiveLock(hiveRoot: string): HiveLockInfo | null {
  try {
    const j = JSON.parse(readFileSync(lockFilePath(hiveRoot), 'utf8'));
    return isWellFormed(j) ? j : null;
  } catch { return null; }
}

function isStale(info: HiveLockInfo, now: number, hostname: string): boolean {
  if (info.hostname === hostname) return !isAlive(info.pid);
  const age = now - Date.parse(info.heartbeatAt);
  return !Number.isFinite(age) || age >= HIVE_LOCK_STALE_MS;
}

function writeExclusive(path: string, info: HiveLockInfo): boolean {
  let fd: number;
  try { fd = openSync(path, 'wx', 0o600); } catch { return false; }
  try { writeSync(fd, JSON.stringify(info, null, 2)); } finally { closeSync(fd); }
  return true;
}
function overwrite(path: string, info: HiveLockInfo): void {
  const fd = openSync(path, 'w', 0o600);
  try { writeSync(fd, JSON.stringify(info, null, 2)); } finally { closeSync(fd); }
}

export interface AcquireOpts {
  pid: number;
  appIdentity: string;
  isolated: boolean;
  version: string;
  hostname?: string;
  now?: number;
}

export type AcquireResult =
  | { ok: true; reclaimed: false }
  | { ok: true; reclaimed: true; reason: 'dead' | 'stale-heartbeat' | 'corrupt'; previous: HiveLockInfo | null }
  | { ok: false; info: HiveLockInfo };

/** Become the sole owner of `hiveRoot`'s lock file, or explain who already is. The only
 *  side effect anywhere in this module: one file, inside `hiveRoot`, never touched again
 *  after this returns until `touchHiveLock`/`releaseHiveLock`. */
export function acquireHiveLock(hiveRoot: string, opts: AcquireOpts): AcquireResult {
  const path = lockFilePath(hiveRoot);
  const now = opts.now ?? Date.now();
  const hostname = opts.hostname ?? osHostname();
  const mine: HiveLockInfo = {
    pid: opts.pid, hostname, appIdentity: opts.appIdentity, isolated: opts.isolated,
    version: opts.version, startedAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString()
  };
  mkdirSync(hiveRoot, { recursive: true });
  if (writeExclusive(path, mine)) return { ok: true, reclaimed: false };

  const existing = readHiveLock(hiveRoot);
  if (!existing) { overwrite(path, mine); return { ok: true, reclaimed: true, reason: 'corrupt', previous: null }; }
  if (!isStale(existing, now, hostname)) return { ok: false, info: existing };
  overwrite(path, mine);
  return { ok: true, reclaimed: true, reason: existing.hostname === hostname ? 'dead' : 'stale-heartbeat', previous: existing };
}

/** Rewrite `heartbeatAt` in place, but ONLY if the file still names our own pid — if it was
 *  reclaimed as stale out from under us (a very long GC pause, say), resurrecting it would
 *  steal the hive back from whoever legitimately took it over. */
export function touchHiveLock(hiveRoot: string, pid: number, now = Date.now()): void {
  const existing = readHiveLock(hiveRoot);
  if (!existing || existing.pid !== pid) return;
  overwrite(lockFilePath(hiveRoot), { ...existing, heartbeatAt: new Date(now).toISOString() });
}

/** Same ownership check as `touchHiveLock`, then delete. Never touches a lock another
 *  owner (a reclaimer) has since written. */
export function releaseHiveLock(hiveRoot: string, pid: number): void {
  const existing = readHiveLock(hiveRoot);
  if (!existing || existing.pid !== pid) return;
  try { unlinkSync(lockFilePath(hiveRoot)); } catch { /* already gone */ }
}

// ─── Kind A: the shared-identity legacy group — read-only ──────────────────────────────

export interface LegacyOwner { pid: number; harnessHome: string }

function readJsonSafe(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

/** Electron's own SingletonLock is a symlink whose target is "<hostname>-<pid>" — the same
 *  artifact `hive/bin/cutover-046-to-mspc.sh`'s `lock_pid()` already parses. */
function parseSingletonLock(path: string, hostname: string): number | null {
  let target: string;
  try { target = readlinkSync(path); } catch { return null; }
  const m = /^(.*)-(\d+)$/.exec(target);
  if (!m || m[1] !== hostname) return null;
  const pid = Number(m[2]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** `cfgDir` is the shared legacy identity's userData folder (production:
 *  `join(app.getPath('appData'), 'munder-difflin')`; test-only override elsewhere).
 *  `harnessHomeRealPath` is THIS hive's harnessHome, already realpath'd by the caller —
 *  compared against the legacy build's own config, never written to. */
export function detectLegacyOwner(cfgDir: string, harnessHomeRealPath: string, hostname = osHostname()): LegacyOwner | null {
  if (!existsSync(cfgDir)) return null;
  const cfg = readJsonSafe(join(cfgDir, 'config.json')) as { harnessHome?: unknown } | null;
  const home = cfg?.harnessHome;
  if (typeof home !== 'string' || !home) return null;
  let real: string;
  try { real = realpathSync(home); } catch { return null; }
  if (real !== harnessHomeRealPath) return null;
  const pid = parseSingletonLock(join(cfgDir, 'SingletonLock'), hostname);
  return pid !== null && isAlive(pid) ? { pid, harnessHome: home } : null;
}
