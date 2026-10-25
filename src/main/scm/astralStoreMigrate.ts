/**
 * t-2062 S9 — MSPC drives the ASTRAL store migration explicitly, once, on open.
 *
 * WHY THIS EXISTS AT ALL, since ASTRAL already migrates: `Astral.migrate()`'s own doc says a
 * schema-1 store is migrated by "the first mutating call" if nobody asks first. That was fine
 * while `astral` was opt-in — someone who turned it on was watching. From 0.4.677 ASTRAL is the
 * DEFAULT, so the first upgrade on a real floor would migrate a user's store as a side effect of
 * some unrelated checkpoint, with the report going nowhere.
 *
 * What MSPC owns here is therefore NOT data safety — ASTRAL owns that, and owns it better than a
 * second mechanism would: `MigrationReport.backup` is "the complete copy of the schema-1 store
 * taken before anything was added", and `rollbackMigration()` puts a store back for an older
 * binary (refused once anything has been written after, which is the honest answer). Re-copying
 * the store here would duplicate that at the cost of the disk of a second copy, and a copy MSPC
 * made would be the one nobody maintains.
 *
 * What MSPC owns is the MOMENT and the RECORD: the migration happens when the app opens the
 * store, not in the middle of an agent's first checkpoint, and the report — above all the backup
 * path and anything `unresolved` — reaches the log where a human can find it. A migration nobody
 * can point at afterwards is the part that would hurt during a 667 -> 677 upgrade.
 *
 * No electron, so the decision and the reporting are testable without an app.
 */

/** Just the slice of `Astral` this needs. Optional members: a build of astral-scm without them
 *  must degrade to "not migrated" rather than throw. */
export interface MigratableStore {
  schema?: number;
  migrate?: () => Promise<MigrationReportLike | undefined>;
}

export interface MigrationReportLike {
  from?: number;
  to?: number;
  /** ASTRAL's own complete pre-migration copy. The one path a human needs if this goes wrong. */
  backup?: string;
  states?: number;
  refs?: string[];
  /** Records that could not get a State (e.g. their repository is gone). Nothing about them was
   *  changed and recovery retries them — so this is a WARNING, never a failure. */
  unresolved?: { kind: string; id: string; reason: string }[];
}

export type StoreMigrationOutcome =
  /** Already current: `migrate()` resolves undefined. The common case, and silent by design. */
  | { kind: 'current' }
  /** This build of astral-scm cannot be asked. */
  | { kind: 'unsupported'; reason: string }
  | { kind: 'migrated'; from?: number; to?: number; backup?: string; states?: number; unresolved: number }
  | { kind: 'failed'; error: string };

/** One pass. Never throws: a store that will not migrate is a finding to report, and the caller
 *  (a spawn, or startup) must not die because of it — ASTRAL will refuse to serve a store it
 *  cannot read, which is the fail-closed behaviour that actually protects the data. */
export async function migrateAstralStore(store: MigratableStore | undefined): Promise<StoreMigrationOutcome> {
  if (typeof store?.migrate !== 'function') {
    return { kind: 'unsupported', reason: 'this build of astral-scm has no migrate()' };
  }
  try {
    const report = await store.migrate();
    if (!report) return { kind: 'current' };
    return {
      kind: 'migrated',
      from: report.from,
      to: report.to,
      backup: report.backup,
      states: report.states,
      unresolved: Array.isArray(report.unresolved) ? report.unresolved.length : 0
    };
  } catch (e) {
    return { kind: 'failed', error: e instanceof Error ? e.message : String(e) };
  }
}

/** The log event for an outcome, and whether a human should be told now.
 *  `unresolved > 0` is deliberately NOT a failure: the records are untouched and recovery retries
 *  them. It is still the one success case worth saying out loud, because "migrated, and N records
 *  could not be resolved" is a different sentence from "migrated". */
export function migrationLogEvent(outcome: StoreMigrationOutcome): {
  event: Record<string, unknown>;
  speak: boolean;
} {
  const base = { kind: 'scm', op: 'store-migrate', backend: 'astral' } as const;
  switch (outcome.kind) {
    case 'current':
      return { event: { ...base, ok: true, migrated: false }, speak: false };
    case 'unsupported':
      return { event: { ...base, ok: false, reason: outcome.reason }, speak: false };
    case 'failed':
      return { event: { ...base, ok: false, error: outcome.error }, speak: true };
    case 'migrated':
      return {
        event: {
          ...base, ok: true, migrated: true,
          from: outcome.from, to: outcome.to, states: outcome.states,
          backup: outcome.backup, unresolved: outcome.unresolved
        },
        speak: outcome.unresolved > 0
      };
  }
}
