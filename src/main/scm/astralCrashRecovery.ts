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
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SourceControlBackend } from './types';

/** True if `pid` names no live process (mirrors verify.ts's `alive()`: EPERM
 *  means it exists under another user, ESRCH means it's gone). An unreadable or
 *  malformed marker name resolves to "can't tell, assume live" — never triggers
 *  a recovery it can't justify. */
function pidIsDead(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Best-effort, synchronous (this only ever runs once, before any spawn
 *  proceeds — not worth the complexity of an async readdir for a handful of
 *  small marker files). Never throws: a missing/unreadable `tmp/active` dir
 *  means "nothing to detect", the same as a store that just never crashed. */
export function astralStoreHasDeadMarker(astralStoreDir: string): boolean {
  const dir = path.join(astralStoreDir, 'tmp', 'active');
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of names) {
    const pidStr = name.split('-')[0]?.split('@')[0];
    if (pidStr !== undefined && pidIsDead(Number(pidStr))) return true;
  }
  return false;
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
