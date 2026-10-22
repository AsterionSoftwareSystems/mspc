/**
 * t-2056 (MSPC packaging, Kevin) — ASTRAL's own `recoverPending({ ifCrashed:
 * true })` (ASTRAL commit c1970d6, Stanley's adapter forward, Kelly's gate —
 * grid 370/370, patcheck 370/0, her real-SIGKILL probe: the first call in a
 * fresh process does a full recovery, the next is skipped, a clean store is
 * skipped) decides, under ASTRAL's OWN store lock, whether anything actually
 * needs the full re-verify pass (a crash marker — pid AND start time — or an
 * interrupted capture/publication) and skips cheaply otherwise.
 *
 * HISTORY: this module used to read `<astralStoreDir>/tmp/active/` and later
 * `tmp/recover-pending` directly, re-deriving ASTRAL's own crash decision from
 * outside — three rounds of real, measured holes (a reused pid read as alive;
 * an earlier locked call clearing the ephemeral marker before this read it;
 * the durable flag not yet written on the very first relaunch after a crash)
 * each needed its own fix, and even the final OR-of-both-signals version could
 * never see an interrupted capture or publication with no crash marker at all
 * (ASTRAL's own internal state, not visible from outside without importing
 * something explicitly NOT part of its public contract). The right fix was
 * always for ASTRAL to decide this itself, under its own lock, with full
 * access to its own state — which is exactly what `ifCrashed` now does. This
 * module is kept only for the one thing MSPC still needs to control: calling
 * it exactly ONCE per process, right after `selectBackend()` resolves and
 * before the first `allocateWorkspace()` reaches it — not once per spawn, of
 * which a single process may have many, each independently resolving the same
 * astral backend.
 */
import type { SourceControlBackend } from './types';

/** One recovery attempt per `astralStoreDir` per process lifetime, however many
 *  spawns ask for it — `recoverPending()` acquires ASTRAL's store lock even to
 *  decide "nothing to do," so a second call right after the first still pays
 *  that much for zero new information. Concurrent callers (two spawns racing
 *  the very first isolate block) share the same in-flight promise rather than
 *  each starting their own pass. */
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
        const pending = await backend.recover!(repoPath, { ifCrashed: true });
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
