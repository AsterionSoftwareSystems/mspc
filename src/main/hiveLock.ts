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

/** TYPES ONLY, deliberately. t-2085 P3 (Kelly): do NOT move the heartbeat/ticks/bootId PARSING in
 *  here to "tidy it up". A lock this function rejects makes readHiveLock return null, and a caller
 *  treats null as a corrupt lock, which it RECLAIMS — so refusing an unparseable heartbeat here
 *  turns the very input P3 closed back into a stolen hive. This is the type gate; `staleReason` is
 *  the one place that decides what a lock MEANS. */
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

/** t-2085 (#3): when did the process holding this pid start, counted FROM BOOT? A pid whose process
 *  started after the lock was written cannot be the process that wrote it — that is pid REUSE, and
 *  unlike the heartbeat it is not a heuristic.
 *
 *  t-2085 M2 (Kelly): boot-relative ticks, and no clock anywhere in this comparison. My first cut
 *  derived a WALL-CLOCK start (`Date.now() - uptime + ticks`) and compared it with the lock's
 *  `startedAt`. A forward wall-clock step after the lock was written — NTP correcting a drifted or
 *  RTC-less clock, a VM resuming, a human changing the time — shifts that derived start forward by
 *  the whole step, and once the step passes the margin the LIVE holder is judged 'pid-reused' and
 *  its hive is taken. Two instances writing one hive is the exact outcome the ten-minute heartbeat
 *  is argued around, so the reuse rule must not be the thing that reintroduces it.
 *
 *  Linux only (/proc). Everywhere else this answers null, the lock carries no ticks to compare
 *  against, and the heartbeat is the only same-host rule — which is what clears the incident's
 *  recycled-pid lock on Windows, in at most ten minutes, with the banner's heartbeat age explaining
 *  the wait. */
/** Seconds since boot, or null where the platform will not say. This is the monotonic NOW that
 *  `heartbeatBootS` needs: no wall-clock step, NTP correction or timezone change can move it, which
 *  is the entire reason that field exists beside the ISO beat.
 *
 *  NOT `processStartTicks`, which is a process START time and never changes while the process runs.
 *  My own t-2093 design note had the two confused, and a heartbeat built on a start time would
 *  simply never advance — the staleness rule could never fire, and nothing would ever look wrong. */
export function bootSeconds(): number | null {
  try {
    const up = osUptime();
    return Number.isFinite(up) && up >= 0 ? up : null;
  } catch { return null; }
}

export function processStartTicks(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22 (1-based) counted AFTER the comm field, which may itself contain spaces or ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    const ticks = Number(fields[19]);
    return Number.isFinite(ticks) ? ticks : null;
  } catch { return null; }
}

/** This boot's identity. Two locks written in different boots cannot name the same process, and
 *  boot-relative ticks are only comparable within one boot — so the id is what makes the comparison
 *  legal, not decoration. Linux only, like the ticks; null elsewhere. */
export function bootId(): string | null {
  try { return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null; } catch { return null; }
}

/** How many more ticks after the lock's own recorded start a process may have begun and still be
 *  believed to be the holder. USER_HZ is 100 on every Linux Node runs on, so this is 5 s. The margin
 *  is not about clock noise any more (there is no clock in the comparison) but about the gap between
 *  a process starting and the hive it opens being locked — which is a startup's worth of work, and
 *  can be much more than milliseconds. It only ever makes this rule MORE conservative. */
const PID_REUSE_MARGIN_TICKS = 500;

/** Why this lock may be taken, or `null` if it may not. One function so the reason the caller
 *  reports and the decision it reports on cannot drift apart. */
function staleReason(
  info: HiveLockInfo,
  now: number,
  hostname: string,
  startedTicksOf: (pid: number) => number | null,
  thisBoot: string | null,
  // No default here, deliberately. m35 mutated `= bootSeconds` to `= () => null` and SURVIVED with
  // 48/48 green, where I had predicted a kill — so I went looking for the missing test and found
  // instead that the default was UNREACHABLE: there is exactly one call site and it always passes
  // this explicitly. A default nothing can reach is not a safety net, it is a second definition of
  // the production behaviour that no test can hold to account. Required now, so the compiler is
  // what guarantees the one call site keeps passing it.
  bootSecondsOf: () => number | null
): 'dead' | 'pid-reused' | 'stale-heartbeat' | null {
  if (info.hostname !== hostname) {
    const age = now - Date.parse(info.heartbeatAt);
    return !Number.isFinite(age) || age >= HIVE_LOCK_STALE_MS ? 'stale-heartbeat' : null;
  }
  if (!isAlive(info.pid)) return 'dead';
  // Alive — but is it the same process? Both numbers below are counted from the same boot, so no
  // clock can move them relative to each other (t-2085 M2). A lock from a DIFFERENT boot cannot be
  // held by any live process at all — every process died with that boot — so its pid is somebody
  // else's too. Both facts need the fields, and an old lock or a non-Linux host has neither: there
  // the heartbeat below is the whole same-host rule, deliberately.
  // t-2085 K3 (Kelly, executed): `info.bootId !== undefined` is ALSO true for null, '', 0, {} and
  // [], and none of those equals thisBoot — so a lock whose bootId was serialised as null read as a
  // DIFFERENT boot and a live same-host holder with a fresh heartbeat was reclaimed. Same shape as
  // M2's startedTicks (a missing value written as null), in the branch three lines down from it. A
  // bootId is a value only when it is a non-empty string; anything else is "this lock does not say",
  // which falls through to the heartbeat exactly like an old lock or a non-Linux host.
  const lockBoot = typeof info.bootId === 'string' && info.bootId !== '' ? info.bootId : null;
  if (thisBoot !== null && lockBoot !== null && lockBoot !== thisBoot) return 'pid-reused';
  // t-2085 P2 (Kelly, one step past K3): `typeof === 'number'` still accepts 0, negatives and
  // fractions. A writer that defaults a missing int to 0 — a Go or C# struct serialised to JSON —
  // gives `started > 0 + 500`, which holds for ANY real process, so a live holder is stolen again.
  // Field ticks are a count since boot: an integer greater than zero, or the lock does not say.
  const lockTicks = Number.isInteger(info.startedTicks) && (info.startedTicks as number) > 0
    ? (info.startedTicks as number) : null;
  const started = startedTicksOf(info.pid);
  if (started !== null && lockTicks !== null
      && (thisBoot === null || lockBoot === null || lockBoot === thisBoot)
      && started > lockTicks + PID_REUSE_MARGIN_TICKS) return 'pid-reused';
  // Same host, alive, and either the same process or an OS that cannot tell us: fall back to the
  // heartbeat. A holder that has not written one in ten minutes is not running this app's beat.
  //
  // t-2085 P3 (Kelly): heartbeatAt is the THIRD value-or-nothing field in this function, and on this
  // path it was failing OPEN. isWellFormed only requires a string, so '' or any unparseable date
  // gives NaN, and `!Number.isFinite(age)` then read as 'stale-heartbeat' — reclaiming a hive from a
  // LIVE process on this host. That fail-open is new in this card: before t-2085 the same host never
  // consulted the heartbeat at all, it trusted the pid. An unreadable timestamp is not evidence of
  // abandonment; it is the lock declining to say, and a live pid keeps its hive. The cross-host path
  // above keeps NaN = stale, which is its own older rule and is right there: no pid to ask.
  // t-2093: prefer a beat that NO CLOCK CAN MOVE. Both sides must carry one and the boot ids must
  // agree — a count since boot from another boot is a different origin, not a smaller number (K3's
  // lesson, reused rather than rediscovered). Anything missing falls through to the SAME ISO
  // comparison below, shared and not copied, so the fallback cannot rot on its own.
  //
  // The predicate is `isFinite && >= 0`, deliberately NOT P2's `isInteger && > 0`: os.uptime()
  // returns FRACTIONAL seconds, and 0 is a legitimate value (a lock taken in the first second after
  // boot). P2's lesson is "parse the field once with the right predicate FOR THAT FIELD", not "reuse
  // the predicate" — copying it here would have rejected every real beat.
  // SCOPE (Jim): this branch needs a bootId on both sides, and `bootId()` reads /proc — so the
  // monotonic rule is LINUX-ONLY. Windows and macOS keep the wall-clock rule, which is not a gap on
  // macOS: there `os.uptime()` is computed as now - boottime, so it MOVES WITH THE CLOCK and would
  // have given a "monotonic" beat that is nothing of the kind. A rule that silently degrades to
  // wall clock would be worse than one that says it does not apply.
  const lockBeatS = Number.isFinite(info.heartbeatBootS) && (info.heartbeatBootS as number) >= 0
    ? (info.heartbeatBootS as number) : null;
  const myBeatS = bootSecondsOf();
  if (lockBeatS !== null && myBeatS !== null
      && thisBoot !== null && lockBoot !== null && lockBoot === thisBoot) {
    const elapsedMs = (myBeatS - lockBeatS) * 1000;
    // A beat AHEAD of ours is not evidence of abandonment (a restored snapshot can do it), and
    // neither is a NaN: both fail the `>=` below, so both KEEP the lock — the same fail-closed
    // choice as P3, made by the comparison itself rather than by a guard above it.
    // There was an explicit `if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return null;` here.
    // Mutant m32 proved no input could tell the two versions apart (46/46 green with it deleted),
    // Jim agreed it was truly equivalent, and it is gone: a line no test can redden is not a check,
    // and leaving it would invite the next reader to trust a guard that was only decoration.
    return elapsedMs >= HIVE_LOCK_SAME_HOST_STALE_MS ? 'stale-heartbeat' : null;
  }
  const hb = Date.parse(info.heartbeatAt);
  if (!Number.isFinite(hb)) return null;
  if (now - hb >= HIVE_LOCK_SAME_HOST_STALE_MS) return 'stale-heartbeat';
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
  /** t-2085 (#3) test seam: how to ask when a pid's process started, in ticks since boot.
   *  Production passes nothing and gets `processStartTicks` (Linux /proc, `null` everywhere else). */
  startedTicksOf?: (pid: number) => number | null;
  /** t-2093 test seam: this host's seconds-since-boot. Production passes nothing and gets
   *  `bootSeconds()`. Injected so the tests move no clock at all. */
  bootSecondsOf?: () => number | null;
  /** t-2085 M2 test seam: this boot's id. Production passes nothing and gets `bootId()`. */
  bootId?: string | null;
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
  // t-2085 M2: the two clock-free fields a later reclaim decision needs. Optional in the type and
  // absent on every lock written before this version, which is exactly why the rule above falls
  // back to the heartbeat when they are missing rather than guessing.
  const myTicks = (opts.startedTicksOf ?? processStartTicks)(opts.pid);
  const myBoot = opts.bootId !== undefined ? opts.bootId : bootId();
  // t-2093: the monotonic beat, written at acquire time so a lock is comparable from its first
  // moment. Absent where os.uptime() will not answer, exactly like the two fields above.
  const myBootS = (opts.bootSecondsOf ?? bootSeconds)();
  const mine: HiveLockInfo = {
    pid: opts.pid, hostname, appIdentity: opts.appIdentity, isolated: opts.isolated,
    version: opts.version, startedAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString(),
    ...(myTicks !== null ? { startedTicks: myTicks } : {}),
    ...(myBoot !== null ? { bootId: myBoot } : {}),
    ...(myBootS !== null ? { heartbeatBootS: myBootS } : {})
  };
  mkdirSync(hiveRoot, { recursive: true });
  if (writeExclusive(path, mine)) return { ok: true, reclaimed: false };

  const existing = readHiveLock(hiveRoot);
  if (!existing) { overwrite(path, mine); return { ok: true, reclaimed: true, reason: 'corrupt', previous: null }; }
  // t-2085 (#3): the reason now comes from the decision itself. It used to be re-derived from the
  // hostname afterwards, which could only ever say 'dead' for our own host — so a same-host
  // reclaim could not report WHY, and the two same-host reasons this card adds had nowhere to go.
  const reason = staleReason(existing, now, hostname, opts.startedTicksOf ?? processStartTicks,
    opts.bootId !== undefined ? opts.bootId : bootId(), opts.bootSecondsOf ?? bootSeconds);
  if (!reason) return { ok: false, info: existing };
  overwrite(path, mine);
  return { ok: true, reclaimed: true, reason, previous: existing };
}

/** Rewrite `heartbeatAt` in place, but ONLY if the file still names our own pid — if it was
 *  reclaimed as stale out from under us (a very long GC pause, say), resurrecting it would
 *  steal the hive back from whoever legitimately took it over. */
export function touchHiveLock(hiveRoot: string, pid: number, now = Date.now(),
                              bootSecondsOf: () => number | null = bootSeconds): void {
  const existing = readHiveLock(hiveRoot);
  if (!existing || existing.pid !== pid) return;
  // t-2093: the monotonic beat is written HERE, inside the same-pid guard above, and nowhere else.
  // Outside it we would refresh a lock somebody else now owns — the precise thing that guard was
  // added to prevent — and we would do it with a beat that looks authoritative.
  // t-2093 P3-1 (Jim, executed): when os.uptime() will not answer, the OLD beat must GO, not stay.
  // Keeping it while heartbeatAt advances means the monotonic branch subtracts an ever-older beat
  // from a live reader's uptime and convicts a RUNNING holder — the exact steal this card exists to
  // prevent, committed by the heartbeat itself. Dropping the field falls the decision back to the
  // ISO beat that this same call just refreshed. Jim measured that Node's os.uptime() does not even
  // throw under EMFILE on Linux (libuv falls back to sysinfo()), so this is close to unreachable —
  // and the fix is one line, which is the wrong argument to have about a self-eviction.
  const s = bootSecondsOf();
  const next: HiveLockInfo = { ...existing, heartbeatAt: new Date(now).toISOString() };
  if (s !== null) next.heartbeatBootS = s;
  else delete next.heartbeatBootS;
  overwrite(lockFilePath(hiveRoot), next);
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
