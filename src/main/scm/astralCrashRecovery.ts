/**
 * t-2056 (MSPC packaging, Kevin) — ASTRAL's own `recoverPending()` re-hashes the
 * ENTIRE store (Jim's profiling, research/astral/t-2054-bin-profile.md: ~4.6s for
 * 532 MiB on a machine with no SHA-NI) — safe to call any time, but far too
 * expensive to pay on EVERY normal launch. His recommendation for the wiring:
 * call it only after evidence of an actual crash (MSPC's previous process dying
 * mid-op), never unconditionally at start.
 *
 * ASTRAL already detects and reconciles a crash internally, on every mutating
 * call (verify.ts's `noteCrashes`, under the store lock) — that guarantee is
 * unconditional and does not depend on anything here. This module exists purely
 * so MSPC can decide, ONCE per process lifetime and BEFORE any such call runs
 * (which would otherwise clear the very evidence this looks for), whether the
 * extra, explicit, store-wide `recover()` pass is worth its cost this time.
 *
 * Deliberately a coarse, best-effort heuristic, not a correctness boundary: a
 * false negative here (skipping `recover()` after a real crash) loses nothing —
 * ASTRAL's own per-op reconciliation still runs regardless — it only means this
 * process doesn't eagerly pay for a full re-verify pass. A false positive just
 * costs one unnecessary `recover()` call. Reads `<astralStoreDir>/tmp/active/`
 * directly (the on-disk marker convention `verify.ts`'s `noteCrashes`/
 * `markerPrefix`/`writerMarker`/`captureMarker` use: `<pid>@<startTime>[-suffix]`,
 * or the older bare `<pid>[-suffix]`), rather than importing anything from
 * astral-scm — those functions are internal, not part of its public contract.
 *
 * P1 (Jim's first-pass, measured against the real ASTRAL source, research/
 * astral/review-t-2056-mspc-pkg-jim.md): a pid-only liveness check is wrong
 * for the ONE case this feature exists for. ASTRAL names markers `<pid>@
 * <startTime>` specifically so a pid the OS has since handed to a DIFFERENT
 * process — exactly what happens to low pids right after a reboot or a power
 * cut — never reads as "still alive". A pid-only check sees that other
 * process, concludes "alive", and skips `recover()` precisely when a crash is
 * most likely and most needs it (unflushed `prepared`/`push_pending`
 * publications, a checkpoint stuck `capturing`). Fixed by porting `verify.ts`'s
 * own `markerState()`/`processStart()` (not exported from astral-scm's public
 * API, so duplicated here rather than imported — same tradeoff the module
 * doc above already made for the marker-name format itself): compare BOTH pid
 * and start time (`/proc/<pid>/stat` field 22, read the same way), and treat
 * anything short of a PROVEN match — a different process, or a start time
 * either side can't read — as crash evidence. This mirrors `noteCrashes()`'s
 * own policy exactly (`st !== 'live'`, i.e. 'dead' OR 'unknown' both count) —
 * never the "assume alive when uncertain" default a liveness-only check falls
 * into by construction.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SourceControlBackend } from './types';

const DEFAULT_PROC_DIR = '/proc';

/** True if `pid` names a process that exists right now (mirrors verify.ts's
 *  `alive()`: EPERM means it exists under another user, ESRCH means it's
 *  gone). Existing is NOT the same as "is the SAME process the marker named"
 *  — that's what the start-time comparison below is for. */
function pidExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Ported verbatim from ASTRAL's `verify.ts`/`journal.ts` (`processStart`):
 *  `/proc/<pid>/stat` field 22 (start time in clock ticks since boot) — with
 *  the pid, names one specific process no matter what later reuses that pid.
 *  `stat.lastIndexOf(')')` skips past the `comm` field, which can itself
 *  contain spaces or parens. `undefined` when it cannot be read (process
 *  gone, or a kernel/procfs quirk) — the caller must treat that as "can't
 *  prove liveness", never as "assume alive". */
function processStart(procDir: string, pid: number): string | undefined {
  try {
    const stat = fs.readFileSync(path.join(procDir, String(pid), 'stat'), 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}

/** Mirrors `verify.ts`'s `markerState()` closely enough for this one purpose:
 *  whether a marker should count as crash evidence. Collapses its three-way
 *  'live'/'dead'/'unknown' result to a boolean matching `noteCrashes()`'s own
 *  `st !== 'live'` policy (both 'dead' and 'unknown' count) — this function
 *  never needs the distinction `noteCrashes` draws between them (clearing the
 *  marker file vs. not), since MSPC's crash-detection is read-only. */
function markerIsCrashEvidence(name: string, procDir: string): boolean {
  const [pidStr, start] = (name.split('-')[0] ?? '').split('@');
  const pid = Number(pidStr);
  if (!Number.isInteger(pid) || pid <= 0) return false; // not a pid-shaped marker at all
  if (pid === process.pid) {
    // Our own marker, from a process that started before this crash-scan ran
    // (should not happen in normal operation — this scan runs before this
    // process's own first locked() call — but mirror markerState's own
    // self-check rather than assume it can't).
    if (start === undefined) return false;
    const mine = processStart(procDir, pid) ?? 'u';
    return start !== mine; // an exact match is 'live'; 'u' on either side is a mismatch too
  }
  if (!pidExists(pid)) return true; // dead: definite crash evidence
  if (start === undefined) return false; // older marker format, no start recorded, pid alive: 'live'
  const now = processStart(procDir, pid);
  if (start === 'u' || now === undefined) return true; // can't prove it's the SAME process: 'unknown'
  return now !== start; // a DIFFERENT process now holds this pid: 'dead'
}

/** Best-effort, synchronous (this only ever runs once, before any spawn
 *  proceeds — not worth the complexity of an async readdir for a handful of
 *  small marker files). Never throws: a missing/unreadable `tmp/active` dir
 *  means "nothing to detect", the same as a store that just never crashed.
 *  `procDir` defaults to the real `/proc` (ASTRAL's own OpenOptions
 *  convention); overridable for tests, same reasoning as its `procDir`. */
export function astralStoreHasDeadMarker(astralStoreDir: string, procDir: string = DEFAULT_PROC_DIR): boolean {
  const dir = path.join(astralStoreDir, 'tmp', 'active');
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((name) => markerIsCrashEvidence(name, procDir));
}

/** One recovery attempt per `astralStoreDir` per process lifetime, however many
 *  spawns ask for it — `recoverPending()` is store-wide, so a second call right
 *  after the first re-pays the full cost for zero new information. Concurrent
 *  callers (two spawns racing the very first isolate block) share the same
 *  in-flight promise rather than each starting their own pass. */
const attempted = new Map<string, Promise<void>>();

/** Called right after `selectBackend()` resolves an astral backend, before the
 *  first `allocateWorkspace()` of this process reaches it (which is itself the
 *  first thing that would run `noteCrashes()` and clear the marker this looks
 *  for). Best-effort: a `recover()` failure is logged, never thrown — a spawn
 *  must never fail because the UNRELATED crash-recovery pass it triggered had
 *  trouble, and git/auto's existing fail-open posture stays intact. */
export async function maybeRecoverAstralAfterCrash(
  backend: SourceControlBackend,
  repoPath: string,
  astralStoreDir: string,
  log: (event: Record<string, unknown>) => void = () => {}
): Promise<void> {
  try {
    if (backend.id !== 'astral' || typeof backend.recover !== 'function') return;
    const cached = attempted.get(astralStoreDir);
    if (cached) return cached;

    const run = (async () => {
      try {
        if (!astralStoreHasDeadMarker(astralStoreDir)) return;
        const pending = await backend.recover!(repoPath);
        log({ kind: 'scm', op: 'recover-after-crash', backend: 'astral', ok: true, pending: pending.length });
      } catch (e) {
        log({ kind: 'scm', op: 'recover-after-crash', backend: 'astral', ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    })();
    attempted.set(astralStoreDir, run);
    return run;
  } catch (e) {
    // Never reachable by the catches above (they're internal to `run`); guards
    // this function's OWN synchronous setup (the Map ops, the id/typeof checks)
    // so a caller can rely on this NEVER throwing, full stop — matching the
    // doc comment above and git/auto's existing fail-open posture.
    log({ kind: 'scm', op: 'recover-after-crash', backend: 'astral', ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Tests only: the memo above is module-level and otherwise persists for the
 *  whole process. */
export function resetAstralCrashRecoveryMemoForTests(): void {
  attempted.clear();
}
