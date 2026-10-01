/**
 * t-620a — "accepts work" as its own signal, separate from alive / breaker.
 *
 * fleet.json used to answer "alive? spending? looping? on hold?" and nothing else, so an
 * agent told to stop taking work (the closing-time steer, a constrained breaker, a budget
 * trip) still read ACTIVE and healthy, and a dispatch to it burned a turn only to be
 * declined. This is the in-main record of WHY an agent is not accepting work right now,
 * modeled on ON HOLD (the one mechanism that already did this end to end):
 *
 *   - closing time marks every steered worker and clears on cancel / completion;
 *   - the breaker beat marks an agent at `constrained` or `stopped` (source `budget` when
 *     the trip came from the floor cost / token caps) and clears it on recovery;
 *   - ON HOLD stays in the registry (the human's record) and is folded in at read time;
 *   - `markUnavailable` is the generic hook for any future directive sender.
 *
 * In-memory on purpose: after a restart every closing time is over (closingTime.ts tells the
 * recipients it is a new shift) and the breaker starts healthy, so there is nothing to keep.
 * Design: hive/research/munder-difflin/t620-roster-availability.md §3. Pure, no electron.
 */

export type AvailabilitySource = 'hold' | 'paused' | 'config' | 'terminal' | 'closing-time' | 'budget' | 'breaker' | 'directive';

export interface Unavailability {
  source: AvailabilitySource;
  /** Detail after the source label; '' when the label says it all (closing time, hold). */
  reason: string;
  /** Epoch ms the condition started, or null when unknown (a hold carries no timestamp). */
  since: number | null;
}

/** Which reason wins when several apply: what the human did beats what the harness inferred,
 *  and a named cause beats a generic one. */
// t-637: 'config' (no claude can start at all) comes right after the human's own hold.
// t-653: then 'terminal' — the agent's screen is a dialog, so it cannot RECEIVE work at all. t-620a
// covered an agent that declines work; this one is a layer lower and just as final from outside.
// t-951: 'paused' (the human paused delivery, usually by answering a stuck-terminal card) right after
// the hold: it is the human's decision too, and it is the explanation the roster must give INSTEAD of
// "terminal menu open" for an agent the human already knows about.
const PRIORITY: AvailabilitySource[] = ['hold', 'paused', 'config', 'terminal', 'closing-time', 'budget', 'breaker', 'directive'];

const LABEL: Record<AvailabilitySource, string> = {
  hold: 'on hold',
  paused: 'PAUSED',
  config: 'claude config',
  terminal: 'terminal menu open',
  'closing-time': 'closing time',
  budget: 'budget cap',
  breaker: 'circuit breaker',
  directive: 'directive'
};

export class AvailabilityBook {
  private marks = new Map<string, Map<AvailabilitySource, Unavailability>>();

  /** Record that an agent is not accepting work for `source`. Re-marking the same source keeps
   *  its original `since`, so a breaker that stays constrained for an hour reads an hour. */
  mark(agentId: string, source: AvailabilitySource, reason: string, now = Date.now()): void {
    let m = this.marks.get(agentId);
    if (!m) { m = new Map(); this.marks.set(agentId, m); }
    m.set(source, { source, reason, since: m.get(source)?.since ?? now });
  }

  /** The generic writer for a session-level directive that implies unavailability (M5). */
  markUnavailable(agentId: string, reason: string, now = Date.now()): void {
    this.mark(agentId, 'directive', reason, now);
  }

  /** Clear one source for an agent, or every source when none is given. */
  clear(agentId: string, source?: AvailabilitySource): void {
    const m = this.marks.get(agentId);
    if (!m) return;
    if (source) m.delete(source); else m.clear();
    if (m.size === 0) this.marks.delete(agentId);
  }

  /** Clear one source for every agent (closing time ended). */
  clearSource(source: AvailabilitySource): void {
    for (const id of [...this.marks.keys()]) this.clear(id, source);
  }

  marksFor(agentId: string): Unavailability[] {
    return [...(this.marks.get(agentId)?.values() ?? [])];
  }
}

/** The floor cost / token caps trip the SAME ladder as a loop (breaker.ts); only the reason
 *  text tells them apart, and it is the breaker's own wording. */
export function breakerSource(reason: string): 'budget' | 'breaker' {
  return /^(cost cap|token cap)\b/.test(reason) ? 'budget' : 'breaker';
}

/** The breaker levels whose message tells the agent to stop active work. */
export function breakerBlocksWork(level: string): boolean {
  return level === 'constrained' || level === 'stopped';
}

/** The one reason an agent is not accepting work, or null when it is. */
export function resolveAvailability(marks: Unavailability[], onHold: boolean): Unavailability | null {
  const all: Unavailability[] = onHold ? [{ source: 'hold', reason: '', since: null }, ...marks] : marks;
  for (const s of PRIORITY) {
    const hit = all.find((m) => m.source === s);
    if (hit) return hit;
  }
  return null;
}

/** Short human/model-readable form: `closing time`, `budget cap — cost cap: …`. */
export function unavailableText(u: Unavailability): string {
  return u.reason ? `${LABEL[u.source]} — ${u.reason}` : LABEL[u.source];
}

/** The two ADDITIVE fleet.json row fields. */
export function availabilityFields(u: Unavailability | null): { accepting: boolean; unavailableReason: string | null } {
  return u ? { accepting: false, unavailableReason: unavailableText(u) } : { accepting: true, unavailableReason: null };
}

/** t-951: two more ADDITIVE fleet.json row fields — which source won and since when — so the roster
 *  can say PAUSED (why, since) rather than NOT ACCEPTING without parsing its own prose back. */
export function availabilitySourceFields(u: Unavailability | null): { unavailableSource?: AvailabilitySource; unavailableSince?: number } {
  return u ? { unavailableSource: u.source, ...(u.since !== null ? { unavailableSince: u.since } : {}) } : {};
}
