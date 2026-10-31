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
import { hostname as osHostname, uptime as osUptime } from 'node:os';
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
/** t-2085 (#3, the t-2084 incident): SAME-host staleness. Until now the same host trusted the pid
 *  alone, so a RECYCLED pid — Windows hands pids out again quickly — held a hive for ever, and the
 *  human's only way out was to delete owner.lock by hand (the incident's orphan lock named a pid
 *  they believed dead, which means `process.kill(pid, 0)` was answering "alive" for whatever had
 *  inherited it).
 *  Ten minutes, not forty-five seconds, because on this host a live pid is nearly always a real
 *  holder and the cost of being wrong is two instances writing one hive. It has to clear the
 *  longest plausible main-thread stall: the oversize-ledger freezes of this very incident were
 *  19-106 s, and a `git gc` on a big hive repo has blocked this app for minutes. 40x the longest
 *  measured freeze is a margin a slow machine does not cross by being slow. */
export const HIVE_LOCK_SAME_HOST_STALE_MS = envMs('HIVE_LOCK_SAME_HOST_STALE_MS', 600_000);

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

/** t-2085 (#3): when did the process holding this pid actually start? A pid that started AFTER the
 *  lock was written cannot be the process that wrote it — that is pid REUSE, and unlike the
 *  heartbeat it is not a heuristic. Linux only, from /proc: it is where the incident's fix matters
 *  least (pids wrap slowly) but it is also the only place a start time is free, and the seam below
 *  is what lets the tests drive every OS's answer, including "no answer".
 *  USER_HZ is 100 on every Linux Node runs on; it is a kernel compile-time constant, and getting it
 *  wrong by a factor would only move an answer that is already compared with a 5 s margin. */
export function processStartMs(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22 (1-based) counted AFTER the comm field, which may itself contain spaces or ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    const ticks = Number(fields[19]);
    if (!Number.isFinite(ticks)) return null;
    const bootMs = Date.now() - osUptime() * 1000;
    return bootMs + (ticks / 100) * 1000;
  } catch { return null; }
}

/** How much later than `startedAt` a process may have started and still be believed to be the
 *  holder. The lock is written within milliseconds of the process starting, but boot time is
 *  derived from `os.uptime()` (whole seconds on some kernels) so the two disagree by a second or
 *  two routinely. 5 s is far below any real reuse interval and far above that noise. */
const PID_REUSE_MARGIN_MS = 5_000;

/** Why this lock may be taken, or `null` if it may not. One function so the reason the caller
 *  reports and the decision it reports on cannot drift apart. */
function staleReason(
  info: HiveLockInfo,
  now: number,
  hostname: string,
  startedMsOf: (pid: number) => number | null
): 'dead' | 'pid-reused' | 'stale-heartbeat' | null {
  if (info.hostname !== hostname) {
    const age = now - Date.parse(info.heartbeatAt);
    return !Number.isFinite(age) || age >= HIVE_LOCK_STALE_MS ? 'stale-heartbeat' : null;
  }
  if (!isAlive(info.pid)) return 'dead';
  // Alive — but is it the same process? A pid that began after this lock did is somebody else's.
  const started = startedMsOf(info.pid);
  const wrote = Date.parse(info.startedAt);
  if (started !== null && Number.isFinite(wrote) && started > wrote + PID_REUSE_MARGIN_MS) return 'pid-reused';
  // Same host, alive, and either the same process or an OS that cannot tell us: fall back to the
  // heartbeat. A holder that has not written one in ten minutes is not running this app's beat.
  const age = now - Date.parse(info.heartbeatAt);
  if (!Number.isFinite(age) || age >= HIVE_LOCK_SAME_HOST_STALE_MS) return 'stale-heartbeat';
  return null;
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
  /** t-2085 (#3) test seam: how to ask when a pid's process started. Production passes nothing and
   *  gets `processStartMs` (Linux /proc, `null` everywhere else). */
  startedMsOf?: (pid: number) => number | null;
}

export type AcquireResult =
  | { ok: true; reclaimed: false }
  | { ok: true; reclaimed: true; reason: 'dead' | 'pid-reused' | 'stale-heartbeat' | 'corrupt'; previous: HiveLockInfo | null }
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
  // t-2085 (#3): the reason now comes from the decision itself. It used to be re-derived from the
  // hostname afterwards, which could only ever say 'dead' for our own host — so a same-host
  // reclaim could not report WHY, and the two same-host reasons this card adds had nowhere to go.
  const reason = staleReason(existing, now, hostname, opts.startedMsOf ?? processStartMs);
  if (!reason) return { ok: false, info: existing };
  overwrite(path, mine);
  return { ok: true, reclaimed: true, reason, previous: existing };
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
