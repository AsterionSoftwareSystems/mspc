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
 * so MSPC can decide, ONCE per process lifetime and BEFORE the first spawn
 * reaches a normal operation, whether the extra, explicit, store-wide
 * `recover()` pass is worth its cost this time.
 *
 * Deliberately a coarse, best-effort heuristic, not a correctness boundary: a
 * false negative here (skipping `recover()` after a real crash) loses nothing —
 * ASTRAL's own per-op reconciliation still runs regardless — it only means this
 * process doesn't eagerly pay for a full re-verify pass. A false positive just
 * costs one unnecessary `recover()` call.
 *
 * HISTORY (all from Jim's first-pass review, research/astral/
 * review-t-2056-mspc-pkg-jim.md, and the back-and-forth that followed it on
 * 2026-10-22 — kept here because each revision fixed a REAL, MEASURED hole the
 * previous one had, and the next person touching this needs the whole story,
 * not just the final shape):
 *
 * v1: read `<astralStoreDir>/tmp/active/` directly and re-derived ASTRAL's own
 *     pid+start-time liveness decision (ported `verify.ts`'s `markerState()`/
 *     `processStart()`). P1 (fixed in that same round): a pid-only check
 *     mistakes a reused pid (reboot/power-cut) for "still alive".
 *
 * v2 (Stanley/Jim landed ASTRAL 221d608, ADR-037 — `noteCrashes()` now ALSO
 *     writes a durable flag, `<astralStoreDir>/tmp/recover-pending`, the moment
 *     it decides a crash happened, cleared only once a FULL `recoverPending()`
 *     runs): switched to reading ONLY that flag, dropping v1's marker-scan
 *     entirely. This closed P2 (any OTHER locked call running `noteCrashes()`
 *     first already cleans the ephemeral `tmp/active/` marker v1 depended on —
 *     the durable flag survives that race) — but introduced a NEW, WORSE hole
 *     Jim measured immediately: `noteCrashes()` only runs from INSIDE a locked
 *     call, so right after a crash, before ANYTHING has called it yet (the
 *     exact "previous process died, this is the very first relaunch" case this
 *     whole feature exists for), the flag has never been written. Flag-only
 *     is a false negative in the main scenario.
 *
 * v3 (this version): OR the two signals. The flag catches "a locked call
 *     already ran and recorded the crash, but then cleaned the ephemeral
 *     marker" (v2's fix, still needed). The restored marker scan catches
 *     "nothing has run yet — the flag was never written" (v1's mechanism,
 *     needed again for exactly the case v2 missed). Neither alone is
 *     sufficient; together they cover both.
 *
 * The right long-term fix (Jim, pending Stanley) is for `AstralBackend.recover`
 * /`SourceControlBackend.recover` to accept and forward `{ ifCrashed: true }`
 * straight to ASTRAL's own `Astral.recoverPending(opts)` — which ALSO sees
 * interrupted captures/publications this external heuristic has no visibility
 * into at all — so ASTRAL decides the whole question itself, under its own
 * lock, and this entire module stops existing. Confirmed on ASTRAL main
 * (ff5e550, past 221d608) that neither `AstralBackend.recover(repoPath)`
 * (adapter.ts) nor the `SourceControlBackend.recover` contract signature
 * forwards any options yet — until that lands, this v3 OR is the best MSPC can
 * do from outside.
 *
 * Reads both on-disk conventions directly (`tmp/active/` and `tmp/
 * recover-pending` — `verify.ts`'s `markerPrefix`/`recoverFlag`), rather than
 * importing anything from astral-scm — both are internal, not part of its
 * public contract.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SourceControlBackend } from './types';

const DEFAULT_PROC_DIR = '/proc';

/** True if ASTRAL has recorded, durably, that a crash happened since the last
 *  full recovery for this store — `verify.ts`'s `noteCrashes()` writes this the
 *  moment it decides (under the store lock, by pid AND start time) that some
 *  other process died mid-operation; `Astral.recoverPending()` is the only
 *  thing that clears it, and only once it has actually run the full recovery.
 *  v2's fix (see module doc): survives an earlier locked call having already
 *  cleaned the ephemeral `tmp/active/` marker this alone cannot see. */
function astralStoreHasPendingCrashRecoveryFlag(astralStoreDir: string): boolean {
  try {
    return fs.existsSync(path.join(astralStoreDir, 'tmp', 'recover-pending'));
  } catch {
    return false;
  }
}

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
 *  marker file vs. not), since MSPC's crash-detection is read-only.
 *  v1's mechanism, restored in v3: this is the ONLY signal available right
 *  after a crash, before anything has run `noteCrashes()` to write the v2
 *  flag — see module doc. */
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

/** Scans `<astralStoreDir>/tmp/active/` for any marker that is NOT provably
 *  the still-live process it names — the v1 mechanism, restored in v3 to
 *  cover the case the v2 durable flag cannot (nothing has run `noteCrashes()`
 *  yet to write it). Best-effort, synchronous: a missing/unreadable dir reads
 *  as "nothing to detect", same as a store that never crashed. */
function astralStoreHasDeadMarker(astralStoreDir: string, procDir: string = DEFAULT_PROC_DIR): boolean {
  const dir = path.join(astralStoreDir, 'tmp', 'active');
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((name) => markerIsCrashEvidence(name, procDir));
}

/** v3 (see module doc): the union of both signals. Either one alone has a
 *  real, measured hole; together they don't. */
export function astralStoreNeedsRecovery(astralStoreDir: string, procDir: string = DEFAULT_PROC_DIR): boolean {
  return astralStoreHasPendingCrashRecoveryFlag(astralStoreDir) || astralStoreHasDeadMarker(astralStoreDir, procDir);
}

/** One recovery attempt per `astralStoreDir` per process lifetime, however many
 *  spawns ask for it — `recoverPending()` is store-wide, so a second call right
 *  after the first re-pays the full cost for zero new information. Concurrent
 *  callers (two spawns racing the very first isolate block) share the same
 *  in-flight promise rather than each starting their own pass. */
const attempted = new Map<string, Promise<void>>();

/** Called right after `selectBackend()` resolves an astral backend, before the
 *  first `allocateWorkspace()` of this process reaches it. Best-effort: a
 *  `recover()` failure is logged, never thrown — a spawn must never fail
 *  because the UNRELATED crash-recovery pass it triggered had trouble, and
 *  git/auto's existing fail-open posture stays intact. */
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
        if (!astralStoreNeedsRecovery(astralStoreDir)) return;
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
