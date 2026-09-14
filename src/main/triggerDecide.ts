/**
 * The operator's verdict on a held trigger-history row (triggerHistory:decide), as a pure
 * function: main's IPC handler is a thin adapter that supplies the ledger and the
 * per-source release (a webhook/org card + god request, or a Slack replay).
 *
 * t-588v (Dwight, on t-588h): the handler used to answer only "the entry" or null. When
 * the release failed (the hive not writable, no window to hand a Slack message to) it
 * returned the entry still pending and sent no 'updated', so the tab's optimistic
 * "approved" stuck while nothing had been dispatched. Now every miss is an explicit
 * { ok: false, error } and the tab is told to re-read.
 *
 * Answers:
 *   - the updated entry on success (unchanged shape, so callers reading `.decision` still work);
 *   - the entry as it is, when it was already decided (a no-op, never a second dispatch);
 *   - { ok: false, error } when the id is gone or nothing was dispatched.
 */
import type { TriggerHistoryEntry } from '../shared/triggers';
import type { TriggerHistoryPatch } from './triggerHistory';

export type DecideAnswer = TriggerHistoryEntry | { ok: false; error: string };

export interface DecideDeps {
  find: (id: string) => TriggerHistoryEntry | undefined;
  update: (id: string, patch: TriggerHistoryPatch) => TriggerHistoryEntry | null;
  /** Hand an approved row to the hive. false = nothing was dispatched, so it stays pending. */
  release: (entry: TriggerHistoryEntry) => { taskId?: string } | false;
  /** triggerHistory:updated — the tab re-reads the ledger. */
  notify: () => void;
}

export const DECIDE_GONE = 'that message is no longer in the history';
export const DECIDE_NOT_DISPATCHED = 'not dispatched: the hive could not take it (it is still held; try again)';

export function decideHeld(id: string, decision: 'approved' | 'rejected', deps: DecideDeps): DecideAnswer {
  const entry = deps.find(id);
  if (!entry) { deps.notify(); return { ok: false, error: DECIDE_GONE }; }
  if (entry.decision !== 'pending') return entry;

  if (decision === 'rejected') {
    const next = deps.update(id, { decision: 'rejected' });
    deps.notify();
    return next ?? { ok: false, error: DECIDE_GONE };
  }

  const released = deps.release(entry);
  if (!released) { deps.notify(); return { ok: false, error: DECIDE_NOT_DISPATCHED }; }
  const patch: TriggerHistoryPatch = { decision: 'approved', ...(released.taskId ? { taskId: released.taskId } : {}) };
  const next = deps.update(id, patch);
  deps.notify();
  // Dispatched but aged out of the ledger meanwhile: it DID go, so say approved.
  return next ?? { ...entry, ...patch };
}
