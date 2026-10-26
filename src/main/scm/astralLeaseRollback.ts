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
  /** t-2080: the targeted call. Preferred whenever the vendored astral-scm has it. */
  rollbackLockLease?: () => Promise<{ removed: 'lockLease' | null }>;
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
    } else if (typeof t.store.rollbackLockLease !== 'function' && typeof t.store.rollbackMigration !== 'function') {
      plan.push({ storeDir: t.storeDir, act: false, why: 'this build of astral-scm can undo neither the lease nor the migration' });
    } else {
      plan.push({ storeDir: t.storeDir, act: true, store: t.store });
    }
  }
  return plan;
}

export type LeaseRollbackOutcome =
  /** `already` = the store did not have the lease (t-2080's `{removed:null}`). Nothing was
   *  changed and nothing was broken: for a human about to downgrade that is the same good news
   *  as having removed it, so it counts as ok and says which it was. */
  | { storeDir: string; ok: true; already?: true; via?: 'targeted' | 'staged' }
  | { storeDir: string; ok: false; error: string }
  /** It did something, but not the thing we asked for. Never counted as a success. */
  | { storeDir: string; ok: false; error: string; unexpected: string };

/** One store. Never throws: a hatch that dies half way through a list is worse than one that
 *  reports which stores it reached. */
export async function rollbackLeaseOnStore(entry: { storeDir: string; store: RollbackableStore }): Promise<LeaseRollbackOutcome> {
  try {
    // t-2080, and this is the fix at the ROOT rather than a guard around the wound: the targeted
    // call works under the lock from FRESH features, removes only the lease, and CANNOT cascade.
    // The staged `rollbackMigration` below is kept for a vendored astral-scm that predates it,
    // with the guards that make it survivable — but once this member exists, the hazard that
    // produced Kelly's K1 and Jim's correction is gone rather than reported after the fact.
    if (typeof entry.store.rollbackLockLease === 'function') {
      const r = await entry.store.rollbackLockLease();
      if (r?.removed === 'lockLease') return { storeDir: entry.storeDir, ok: true, via: 'targeted' };
      if (r?.removed === null) return { storeDir: entry.storeDir, ok: true, already: true, via: 'targeted' };
      return {
        storeDir: entry.storeDir, ok: false,
        error: 'astral answered rollbackLockLease with something that is neither the lease nor null',
        unexpected: JSON.stringify(r ?? null)
      };
    }
    const result = await entry.store.rollbackMigration!();
    const removed = (result as { removed?: unknown } | null)?.removed;
    if (removed === 'lockLease') return { storeDir: entry.storeDir, ok: true, via: 'staged' };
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
  plan: readonly LeasePlanEntry[],
  outcomes: readonly LeaseRollbackOutcome[]
): { removed: number; already: number; failed: number; skipped: number; lines: string[] } {
  const skipped = plan.filter((p) => !p.act) as Extract<LeasePlanEntry, { act: false }>[];
  // Kelly: `removed` counted an ALREADY-OFF store as removed, so the headline said "removed
  // from 1 of 1" for a store nothing was done to. They are both good news for someone about to
  // downgrade and neither is a failure — but they are different facts, so they are counted
  // separately and the headline says both.
  const removed = outcomes.filter((o) => o.ok && !o.already).length;
  const already = outcomes.filter((o) => o.ok && o.already).length;
  const failed = outcomes.length - removed - already;
  const lines = [
    ...outcomes.map((o) => (o.ok
      ? `${'already' in o && o.already ? 'already off' : 'removed'}: ${o.storeDir}`
      : `FAILED: ${o.storeDir} — ${o.error}${'unexpected' in o ? ` (${o.unexpected})` : ''}`)),
    ...skipped.map((s) => `skipped: ${s.storeDir} — ${s.why}`)
  ];
  return { removed, already, failed, skipped: skipped.length, lines };
}

/** The handles this process has open, as the hatch sees them before it plans anything. */
export interface LeaseRollbackHandle {
  storeDir: string;
  lease: { ok: boolean; reason?: string } | undefined;
  store: RollbackableStore;
}

/**
 * t-2062 S9 (Jim's re-check P2) — plan, act, and REMEMBER, in one place that executes.
 *
 * The previous shape split those three across index.ts, and Jim's mutants proved the split was
 * the hole: deleting `if (outcome.ok) noteRolledBack(...)` from the wiring, or hard-coding
 * `alreadyRolledBack: false`, both left 48/48 green while restoring the second-click cascade.
 * The function was pinned; the wiring that makes it hold in the product was not. Lifting the
 * whole sequence here means a test can run the real thing TWICE and watch the second run refuse.
 *
 * The memory is injected rather than imported so the test can supply a fresh one; in the product
 * both come from `scm/select.ts`, which owns it because `armLockLease` has to consult it too.
 */
/**
 * t-2062 S9 (Kelly's K2) — ONE handle per store, and the RIGHT one.
 *
 * MSPC holds several handles on the same store: the boot preflight's, the quarantine dashboard's,
 * and one per spawn. The hatch used `openAstralStores()`, which keeps the FIRST — and on the one
 * run that matters, the 676 -> 677 upgrade, the first is the boot preflight's, whose arm FAILED
 * because the store was still at schema 1. The plan then refused its own target with "this run
 * could not arm the lease here", so the hatch was useless on exactly the upgrade it exists for.
 *
 * The lease is a property of the STORE, so any handle that armed it is evidence the store has
 * it. Prefer such a handle; fall back to the first when none armed, so the refusal that follows
 * still names a real reason rather than silently dropping the store.
 */
export function pickHandlePerStore(handles: readonly LeaseRollbackHandle[]): LeaseRollbackHandle[] {
  const best = new Map<string, LeaseRollbackHandle>();
  const order: string[] = [];
  for (const h of handles) {
    const seen = best.get(h.storeDir);
    if (!seen) { best.set(h.storeDir, h); order.push(h.storeDir); continue; }
    if (seen.lease?.ok !== true && h.lease?.ok === true) best.set(h.storeDir, h);
  }
  return order.map((d) => best.get(d)!);
}

export function planLeaseRollbackFor(
  handles: readonly LeaseRollbackHandle[],
  wasRolledBack: (storeDir: string) => boolean
): LeasePlanEntry[] {
  return planLeaseRollback(pickHandlePerStore(handles).map((h) => ({ ...h, alreadyRolledBack: wasRolledBack(h.storeDir) })));
}

/**
 * Act on a plan, and remember what was changed.
 *
 * It takes the PLAN rather than the handles on purpose. The caller has to show that plan in a
 * confirmation before anything happens, and a version of this that re-planned internally left
 * two plans in the system — at which point hard-coding the caller's one to "nothing was rolled
 * back yet" changed what the human was asked about while the action quietly did the right
 * thing, and no test could see the difference. One plan, computed once, shown and then acted on.
 */
export async function runLeaseRollback(
  plan: readonly LeasePlanEntry[],
  deps: {
    noteRolledBack: (storeDir: string) => void;
    /** Kelly's K1: drop every OTHER handle on that store, so none of them can write the lease
     *  back from a stale feature cache. Optional only so a test can leave it out and say so. */
    closeOtherHandles?: (storeDir: string, keep: RollbackableStore) => void;
    rollback?: (entry: { storeDir: string; store: RollbackableStore }) => Promise<LeaseRollbackOutcome>;
  }
): Promise<{ plan: readonly LeasePlanEntry[]; outcomes: LeaseRollbackOutcome[] }> {
  const run = deps.rollback ?? rollbackLeaseOnStore;
  const outcomes: LeaseRollbackOutcome[] = [];
  for (const entry of plan) {
    if (!entry.act) continue;
    const outcome = await run({ storeDir: entry.storeDir, store: entry.store });
    // On SUCCESS, obviously: a second call would undo the journal instead of the lease.
    // On an UNEXPECTED result too (Jim's optional P3): the store did something we did not ask
    // for and we no longer know what it has, so asking again would compound it. Unreachable
    // today, and cheap. A plain FAILURE — a throw, a refusal — changed nothing, so a retry
    // stays available.
    if (outcome.ok || 'unexpected' in outcome) deps.noteRolledBack(entry.storeDir);
    // Kelly's K1: a handle we did NOT act through still believes the lease is on, and ASTRAL's
    // addFeature writes the feature list from that cache — so its next mutation (a native
    // workspace, the journal, tree2) puts the lease straight back and 0.4.676 refuses a store
    // the human was just told was cleared. MSPC cannot refresh another handle's cache; it can
    // stop it existing. Only after a SUCCESS: a store we did not change has nothing to protect.
    // Kelly's K4: only on the FALLBACK path. Closing a sibling makes ASTRAL answer CLOSED to the
    // agent using it until a restart, which is a real cost to someone who is not downgrading
    // yet. With t-2080 present it buys nothing anyway — add/removeFeature re-read FEATURES, so a
    // stale sibling cannot resurrect the lease (she probed it: the store ends ["journal",
    // "nativeWs"]). On the staged path K1 is real and the close is the only defence there is.
    if (outcome.ok && outcome.via === 'staged') deps.closeOtherHandles?.(entry.storeDir, entry.store);
    outcomes.push(outcome);
  }
  return { plan, outcomes };
}
