/** t-524 banner: the MEASURABLE signs that an agent is stuck, as one pure function
 *  (stage 0 report: row 3, and the closing-time addendum §3). The transcript is never
 *  scanned. A spawn that failed with `cwd does not exist` shows up as cwdMissing: the
 *  folder is checked live, so no spawn error has to be stored. */
import type { ClosingMarker } from './closingTime';

/** Halted and silent for longer than this = the stop never finished. */
export const STUCK_SILENT_MS = 60_000;

export type StuckSignal = 'haltedSilent' | 'cwdMissing' | 'closingSteer' | 'closingInbox' | 'closingNoNewShift';

export interface StuckFacts {
  agentId: string;
  now: number;
  halted: boolean;
  /** The agent's PTY last output (0 = none yet), or null when it has no PTY. */
  lastOutputAt: number | null;
  /** null = unknown (no folder recorded). */
  cwdExists: boolean | null;
  closingActive: boolean;
  steers: string[];
  inboxSubjects: string[];
  marker: ClosingMarker | null;
}

const ORDER = /^\s*CLOSING[-_\s]*TIME\b/i;
/** The cure (cancelled, new shift) and the protocol's own replies (ACK, COMPLETE). */
const CURE_OR_REPLY = /^\s*CLOSING[-_\s]*TIME[-_\s]*(ACK|COMPLETE|CANCELLED|IS OVER)/i;

/** A closing-time ORDER: its steer or its brief. Anchored at the start, because the
 *  worker steer itself names "CLOSING-TIME-ACK" further on. */
export function isClosingOrder(text: string): boolean {
  return ORDER.test(text) && !CURE_OR_REPLY.test(text);
}

export function stuckSignals(f: StuckFacts): StuckSignal[] {
  const out: StuckSignal[] = [];
  if (f.halted && f.lastOutputAt !== null && f.now - f.lastOutputAt > STUCK_SILENT_MS) out.push('haltedSilent');
  if (f.cwdExists === false) out.push('cwdMissing');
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
