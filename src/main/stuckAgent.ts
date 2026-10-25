/** t-524 banner: the MEASURABLE signs that an agent is stuck, as one pure function
 *  (stage 0 report: row 3, and the closing-time addendum §3). The transcript is never
 *  scanned. A spawn that failed with `cwd does not exist` shows up as cwdMissing: the
 *  folder is checked live, so no spawn error has to be stored. */
import { CLOSING_BRIEF_SUBJECT, CLOSING_STEER_GOD, CLOSING_STEER_WORKER, type ClosingMarker } from './closingTime';
import { isWedged, type BlockedState } from '../shared/deliveryBackoff';

/** Halted and silent for longer than this = the stop never finished. */
export const STUCK_SILENT_MS = 60_000;

/** t-2077: an unsubmitted-nudge/Enter-retry hold (workerWake's unsubmittedAt) older than this
 *  counts as stuck. retryUnsubmittedEnter's own backoff is 10s/30s/1m/2m then every 2m forever
 *  (t-2021 — the human's own call: no stuck card, no human intervention, just keep pressing
 *  Enter) — this threshold is well past that first cycle, so it never flags a hold still
 *  inside its own normal early retries, only one that has settled into the long tail with
 *  nothing resolving it. Matches WORKER_WAKE_HITL_REARM_MS's existing 5-minute grace in the
 *  same file this reads from, rather than inventing a new number. */
export const DELIVERY_HELD_STUCK_MS = 5 * 60_000;

export type StuckSignal = 'haltedSilent' | 'cwdMissing' | 'terminalBlocked' | 'deliveryHeld' | 'closingSteer' | 'closingInbox' | 'closingNoNewShift';

export interface StuckFacts {
  agentId: string;
  now: number;
  halted: boolean;
  /** When the operator halted it (null = not halted), and whether a hook enforced it. */
  haltedAt: number | null;
  haltEnforced: boolean;
  /** The agent's PTY last output (0 = none yet), or null when it has no PTY. */
  lastOutputAt: number | null;
  /** null = unknown (no folder recorded). */
  cwdExists: boolean | null;
  /** t-653: the agent's screen has been REFUSING delivery (a dialog, not a prompt), or null. */
  terminalBlocked: BlockedState | null;
  /** t-2077: when the agent's current unsubmitted/enter-retry hold started (0 = not held). */
  unsubmittedSince: number;
  closingActive: boolean;
  steers: string[];
  inboxSubjects: string[];
  marker: ClosingMarker | null;
}

/** The closing-time ORDERS are fixed texts closingTime.ts itself emits (god's brief subject
 *  and the two steers), so they are matched EXACTLY (fb502f8 review): a prefix match flagged
 *  ordinary chatter about the feature ("Closing time fix: …"). God's own free-text broadcast
 *  is not matched by text; its recipients are covered per agent by closingNoNewShift. */
const CLOSING_ORDERS = new Set([CLOSING_BRIEF_SUBJECT, CLOSING_STEER_GOD, CLOSING_STEER_WORKER]);
export function isClosingOrder(text: string): boolean {
  return CLOSING_ORDERS.has(text.trim());
}

export function stuckSignals(f: StuckFacts): StuckSignal[] {
  const out: StuckSignal[] = [];
  // Kelly (fb502f8): a halt a hook ENFORCED is an agent stopped as asked, not a wedge. Only
  // a halt asked for over a minute ago that no hook boundary has enforced, with nothing
  // printing for over a minute, counts.
  if (f.halted && !f.haltEnforced && f.haltedAt !== null && f.now - f.haltedAt > STUCK_SILENT_MS
    && f.lastOutputAt !== null && f.now - f.lastOutputAt > STUCK_SILENT_MS) out.push('haltedSilent');
  if (f.cwdExists === false) out.push('cwdMissing');
  // t-653: a PTY that cannot RECEIVE input is stuck, whatever it last said. UNSTICK re-checks these
  // signals before acting, so without this its resend answered "no stuck signal" about the one
  // genuinely wedged agent on the floor.
  if (isWedged(f.terminalBlocked, f.now)) out.push('terminalBlocked');
  // t-2077: an unsubmitted nudge or a stalled Enter-retry held the agent's whole queue for
  // hours on 0.4.676 with NO stuck signal at all — UNSTICK's resend answered "no stuck
  // signal" every time, so restart (which only runs after a successful resend) was
  // unreachable too. This is god-initiated only (UNSTICK still has to be called): it does
  // not touch the retry loop itself, which keeps running exactly as t-2021 decided.
  if (f.unsubmittedSince > 0 && f.now - f.unsubmittedSince > DELIVERY_HELD_STUCK_MS) out.push('deliveryHeld');
  // While a closing time IS active its order is current, not old.
  if (!f.closingActive) {
    if (f.steers.some(isClosingOrder)) out.push('closingSteer');
    if (f.inboxSubjects.some(isClosingOrder)) out.push('closingInbox');
    const m = f.marker;
    // Per recipient (t-524 stage 3 fix): flagged until THIS agent is in `notified`, whatever
    // the reason, so one a cancel failed to reach is flagged, and one already told is not.
    if (m && !m.notifiedAt && m.recipients.includes(f.agentId) && !(m.notified ?? []).includes(f.agentId)) out.push('closingNoNewShift');
  }
  return out;
}

/** Everything stuckSignals needs, read from main's own state. The folder is the agent's
 *  REGISTERED one: nothing the renderer sends is ever probed (fb502f8 review: a renderer
 *  path made existsSync an existence oracle for arbitrary paths). */
export interface StuckDeps {
  now: () => number;
  registeredCwd: (agentId: string) => string | undefined;
  expand: (p: string) => string;
  exists: (p: string) => boolean;
  halted: (agentId: string) => boolean;
  haltInfo: (agentId: string) => { haltedAt: number | null; enforced: boolean };
  lastOutputAt: (agentId: string) => number | null;
  closingActive: () => boolean;
  steers: (agentId: string) => string[];
  inboxSubjects: (agentId: string) => string[];
  /** t-653: the agent's delivery back-off state (main's watchdog owns it). */
  terminalBlocked: (agentId: string) => BlockedState | null;
  /** t-2077: workerWake's unsubmittedSince (main's watchdog owns it, same as terminalBlocked). */
  unsubmittedSince: (agentId: string) => number;
  marker: () => ClosingMarker | null;
}
export function stuckFactsFor(agentId: string, d: StuckDeps): StuckFacts {
  const cwd = d.registeredCwd(agentId);
  const h = d.haltInfo(agentId);
  return {
    agentId,
    now: d.now(),
    halted: d.halted(agentId),
    haltedAt: h.haltedAt,
    haltEnforced: h.enforced,
    lastOutputAt: d.lastOutputAt(agentId),
    cwdExists: cwd ? d.exists(d.expand(cwd)) : null,
    terminalBlocked: d.terminalBlocked(agentId),
    unsubmittedSince: d.unsubmittedSince(agentId),
    closingActive: d.closingActive(),
    steers: d.steers(agentId),
    inboxSubjects: d.inboxSubjects(agentId),
    marker: d.marker()
  };
}
