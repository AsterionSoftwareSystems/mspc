/**
 * t-2062 S9 (god's D2) — the escape hatch that lets a 0.4.677 floor go back to 0.4.676.
 *
 * `armLockLease` sets the PN-1 feature on every existing store on the first 677 run, which is
 * what this card asks for. The consequence Jim surfaced: after that, an ASTRAL binary without the
 * lease refuses the store, so a downgrade needs a way to take it off again. The human's rule is
 * that migrations are recoverable and read compatibility is kept, so the hatch exists.
 *
 * WHY THIS IS NOT JUST "call rollbackMigration() on every store".
 *
 * ASTRAL's `rollbackMigration()` is a STAGED undo: it removes the newest feature present and
 * returns what it removed. With the lease on, the first call removes exactly that and stops. With
 * the lease OFF, the same call keeps going — nativeWs, then tree2, then the journal, then the
 * schema-1 migration itself. Pointed at the wrong store it is destructive, and MSPC cannot read a
 * store's feature list to tell the difference (ASTRAL exposes `schema`, not `features`).
 *
 * So the hatch acts only where MSPC itself armed the lease and KNOWS it is on — `leaseState` on
 * the handle, recorded by `armLockLease` in select.ts. Every other store is skipped with a reason
 * the human can read and act on, rather than guessed at. The result is checked too: anything but
 * `{ removed: 'lockLease' }` means the premise was wrong, and that is reported loudly rather than
 * folded into a success count.
 */

/** The narrow slice of ASTRAL this needs. Optional, like every other member MSPC calls: a build
 *  that predates `rollbackMigration` must say so, not throw. */
export interface RollbackableStore {
  storeDir?: unknown;
  rollbackMigration?: () => Promise<unknown>;
}

export interface LeaseRollbackTarget {
  /** The store, for the report and for de-duplication. */
  storeDir: string;
  /** What `leaseState()` says about the handle: undefined when nothing was attempted. */
  lease: { ok: boolean; reason?: string } | undefined;
  /** t-2062 S9 (Jim's P1): this process already took the lease off this store. A SECOND call does
   *  not no-op — ASTRAL decides from the handle's in-memory feature list, which no longer has the
   *  lease, so the next call undoes the JOURNAL instead ({from:3,to:2}, measured). There is no
   *  "ask the store" that avoids this: a features getter would read the same stale cache. The
   *  only safe answer is to remember and refuse. */
  alreadyRolledBack: boolean;
  store: RollbackableStore;
}

export type LeasePlanEntry =
  | { storeDir: string; act: true; store: RollbackableStore }
  | { storeDir: string; act: false; why: string };

/**
 * Which stores this process may safely take the lease off, and why not for the rest.
 *
 * The refusals are the valuable part: each one names a condition the human can check, because the
 * alternative to a refusal here is a `rollbackMigration()` that silently undoes something else.
 */
export function planLeaseRollback(targets: LeaseRollbackTarget[]): LeasePlanEntry[] {
  const seen = new Set<string>();
  const plan: LeasePlanEntry[] = [];
  for (const t of targets) {
    if (seen.has(t.storeDir)) continue; // one pass per STORE: the lease is a store-wide feature
    seen.add(t.storeDir);
    if (t.alreadyRolledBack) {
      plan.push({
        storeDir: t.storeDir, act: false,
        why: 'this run already took the lease off this store — asking again would roll back the journal instead, not the lease'
      });
    } else if (t.lease === undefined) {
      plan.push({ storeDir: t.storeDir, act: false, why: 'this platform never arms the lock lease, so there is nothing to undo' });
    } else if (!t.lease.ok) {
      plan.push({
        storeDir: t.storeDir, act: false,
        // `astral migrate --rollback` is the SAME staged call (Jim), so the advice has to carry
        // its conditions or it is the cascade again with a different hand on it.
        why: `this run could not arm the lease here (${t.lease.reason ?? 'unknown'}), so it cannot tell whether the store has it — quit Munder Difflin and run \`astral migrate --rollback\` ONCE against this store, and only if its FEATURES file lists lockLease`
      });
    } else if (typeof t.store.rollbackMigration !== 'function') {
      plan.push({ storeDir: t.storeDir, act: false, why: 'this build of astral-scm has no rollbackMigration()' });
    } else {
      plan.push({ storeDir: t.storeDir, act: true, store: t.store });
    }
  }
  return plan;
}

export type LeaseRollbackOutcome =
  | { storeDir: string; ok: true }
  | { storeDir: string; ok: false; error: string }
  /** It did something, but not the thing we asked for. Never counted as a success. */
  | { storeDir: string; ok: false; error: string; unexpected: string };

/** One store. Never throws: a hatch that dies half way through a list is worse than one that
 *  reports which stores it reached. */
export async function rollbackLeaseOnStore(entry: { storeDir: string; store: RollbackableStore }): Promise<LeaseRollbackOutcome> {
  try {
    const result = await entry.store.rollbackMigration!();
    const removed = (result as { removed?: unknown } | null)?.removed;
    if (removed === 'lockLease') return { storeDir: entry.storeDir, ok: true };
    return {
      storeDir: entry.storeDir, ok: false,
      error: 'astral rolled something back, but not the lock lease',
      unexpected: JSON.stringify(result ?? null)
    };
  } catch (e) {
    return { storeDir: entry.storeDir, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The one line the human reads when it is over. Counts, never a bare "done". */
export function leaseRollbackSummary(
  plan: LeasePlanEntry[],
  outcomes: LeaseRollbackOutcome[]
): { removed: number; failed: number; skipped: number; lines: string[] } {
  const skipped = plan.filter((p) => !p.act) as Extract<LeasePlanEntry, { act: false }>[];
  const removed = outcomes.filter((o) => o.ok).length;
  const failed = outcomes.length - removed;
  const lines = [
    ...outcomes.map((o) => (o.ok
      ? `removed: ${o.storeDir}`
      : `FAILED: ${o.storeDir} — ${o.error}${'unexpected' in o ? ` (${o.unexpected})` : ''}`)),
    ...skipped.map((s) => `skipped: ${s.storeDir} — ${s.why}`)
  ];
  return { removed, failed, skipped: skipped.length, lines };
}
