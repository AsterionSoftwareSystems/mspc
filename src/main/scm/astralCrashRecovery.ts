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
 * REVISION (Stanley, 2026-10-22, ASTRAL commit 221d608 / ADR-037, landed on
 * ASTRAL main — superseding this module's first version): the first attempt
 * here read `<astralStoreDir>/tmp/active/` directly and re-derived ASTRAL's own
 * pid+start-time liveness decision (porting `verify.ts`'s `markerState()`/
 * `processStart()`). Jim's first-pass review (research/astral/
 * review-t-2056-mspc-pkg-jim.md) measured TWO holes in that approach:
 *  (1) [fixed in that same round] a pid-only check mistakes a reused pid
 *      (reboot/power-cut) for "still alive" — needs the start-time comparison.
 *  (2) [fixed by THIS revision] any OTHER locked call that happens to run
 *      `noteCrashes()` before this check does (a resumed agent's own first
 *      `checkpoint()`/`status()`, `confirmDelete`, etc.) already DECIDES the
 *      crash and promptly deletes the dead marker — clearing the very evidence
 *      a later, separate `tmp/active/` scan depends on.
 *
 * ASTRAL's fix removes the need for this module to re-derive anything at all:
 * `noteCrashes()` now ALSO writes a durable flag (`<astralStoreDir>/tmp/
 * recover-pending`) the moment it decides a crash happened — by pid AND start
 * time, under the store lock, the one authoritative place that decision can be
 * made correctly — and that flag survives until a FULL `recoverPending()` pass
 * actually clears it. Reading its mere presence is therefore strictly better
 * than the marker scan it replaces: hole (2) cannot recur (the flag is durable,
 * not an ephemeral per-marker file another call can race to clean up), and hole
 * (1) is no longer this module's problem to get right (ASTRAL's own lock-held
 * decision already is). `AstralBackend.recover(repoPath)` does not yet forward
 * `{ ifCrashed: true }` to ASTRAL's core `recoverPending()` — irrelevant here,
 * since this module's OWN gate already decides whether to call `recover()` at
 * all, the same cost-avoidance outcome either way.
 *
 * Reads the flag file directly (the on-disk convention `verify.ts`'s
 * `recoverFlag()` uses — `<storeDir>/tmp/recover-pending`), rather than
 * importing anything from astral-scm — that path is internal, not part of its
 * public contract, same tradeoff this module always made for `tmp/active/`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SourceControlBackend } from './types';

/** True if ASTRAL has recorded, durably, that a crash happened since the last
 *  full recovery for this store — `verify.ts`'s `noteCrashes()` writes this the
 *  moment it decides (under the store lock, by pid AND start time) that some
 *  other process died mid-operation; `Astral.recoverPending()` is the only
 *  thing that clears it, and only once it has actually run the full recovery.
 *  Best-effort, synchronous, never throws: a missing/unreadable store dir reads
 *  as "nothing to detect," same as a store that never crashed. */
export function astralStoreHasPendingCrashRecovery(astralStoreDir: string): boolean {
  try {
    return fs.existsSync(path.join(astralStoreDir, 'tmp', 'recover-pending'));
  } catch {
    return false;
  }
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
        if (!astralStoreHasPendingCrashRecovery(astralStoreDir)) return;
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
