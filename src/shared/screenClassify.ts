/**
 * t-2160: god cannot see WHY a failing agent stopped — fleet.json read ACTIVE for a Claude
 * session sitting on a usage-limit screen, a Codex CLI stuck at a login prompt, a Kimi turn
 * refusing on a dead connection. main already reads the terminal as text for the submit
 * verifier (screenText(ptyManager.tail(ptyId))) — this is the SAME text, classified by
 * deterministic regex (no LLM, no vision tokens) into a reason, so fleet.json and the roster
 * can finally say why, and the wake watchdog can stop hammering an agent that cannot answer.
 *
 * Pure: no fs, no electron. src/main/screenCapture.ts is the fs-facing half (the atomic
 * screen.txt write); this half is the classifier and the in-memory availability book, both
 * plain data so they are testable with nothing but node:test.
 */

export type ScreenReason =
  | 'usage-limit'
  | 'weekly-limit'
  | 'login-required'
  | 'api-error'
  | 'connection-lost'
  | 'menu-prompt'
  | 'crash'
  | 'unknown';

export interface ScreenClassification {
  reason: ScreenReason;
  /** Epoch ms the provider says the limit resets, when the screen states one. */
  resetAt?: number;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Same phrasing engineTurns.ts's parseResetAt reads from Codex's own error JSON — duplicated
 *  here (not imported) because shared/ stays free of main/'s dependency graph; a provider's
 *  reset phrasing is a fact about its product, not about which process reads it, so the two
 *  copies drifting apart is not a realistic risk worth a cross-boundary import for. */
function parseResetPhrase(text: string, base: number): number | undefined {
  const m = /try again at ([A-Za-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? (\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(text);
  if (m) {
    const mon = MONTHS.indexOf(m[1].toLowerCase());
    if (mon < 0) return undefined;
    let h = Number(m[4]);
    if (m[6]) { const pm = m[6].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    const t = new Date(Number(m[3]), mon, Number(m[2]), h, Number(m[5])).getTime();
    return Number.isFinite(t) ? t : undefined;
  }
  // Claude's own wording: "resets 17:30 UTC" / "resets at 5:30 PM" — a bare clock time, today
  // or tomorrow if that time has already passed relative to `base`.
  const t = /resets?\s*(?:at\s*)?(\d{1,2}):(\d{2})\s*(AM|PM)?\s*(UTC)?/i.exec(text);
  if (!t) return undefined;
  let hh = Number(t[1]);
  if (t[3]) { const pm = t[3].toUpperCase() === 'PM'; if (hh === 12) hh = pm ? 12 : 0; else if (pm) hh += 12; }
  const d = new Date(base);
  if (t[4]) d.setUTCHours(hh, Number(t[2]), 0, 0); else d.setHours(hh, Number(t[2]), 0, 0);
  if (d.getTime() < base) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** Checked in order: a specific diagnosis before a generic one, so "weekly (7-day) usage
 *  limit" (which also contains the words "usage limit") classifies as weekly, not usage-limit. */
const RULES: Array<{ reason: ScreenReason; re: RegExp }> = [
  { reason: 'weekly-limit', re: /weekly\s*\(?7-day\)?\s*usage limit|7-day usage limit|weekly usage limit|weekly limit/i },
  { reason: 'usage-limit', re: /usage limit|rate limit exceeded|5-hour limit|hit your usage limit|usage window.*\d+%\s*used/i },
  { reason: 'login-required', re: /\/login\b|please\s+log\s*in|not authenticated|authentication required|session (has )?expired|please run ['"`]?\/login/i },
  { reason: 'connection-lost', re: /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network error|fetch failed|getaddrinfo|could not connect|connection error/i },
  { reason: 'api-error', re: /overloaded|at capacity|server_overloaded|internal server error|\b(500|502|503|529)\b|capacity exceeded/i },
  { reason: 'crash', re: /segmentation fault|core dumped|panic:|uncaught exception|FATAL ERROR/i },
  { reason: 'menu-prompt', re: /Enter to .* · Esc to |password:\s*$/im }
];

/** Classify a screen tail into a reason, deterministically. `now` anchors a bare clock-time
 *  reset phrase ("resets 17:30 UTC") to today or tomorrow. */
export function classifyScreen(text: string, now: number): ScreenClassification {
  for (const { reason, re } of RULES) {
    if (re.test(text)) {
      if (reason === 'usage-limit' || reason === 'weekly-limit') {
        const resetAt = parseResetPhrase(text, now);
        return resetAt !== undefined ? { reason, resetAt } : { reason };
      }
      return { reason };
    }
  }
  return { reason: 'unknown' };
}

export type AvailabilityState = 'blocked' | 'available';

export interface ScreenAvailability {
  state: AvailabilityState;
  reason: ScreenReason;
  resetAt?: number;
  /** When the wake watchdog may resume nudging: resetAt (+ jitter) for a quota, now + backoff
   *  for a transient error, absent for login-required (needs a human, not a clock). */
  availableAt?: number;
  /** Epoch ms this screen-sourced block was first observed (stable across re-captures of the
   *  SAME reason, like AvailabilityBook.mark's `since`). */
  since: number;
  source: 'screen';
}

/** After a usage-limit resetAt, a small jitter before the one planned wake, so it does not
 *  race the provider's own reset instant (the same instant a dozen other things tick on too). */
export const SCREEN_WAKE_JITTER_MS = 30_000;
/** api-error / connection-lost back-off ladder: 1, 2, 4, 8, 16, 30 min (capped). */
export const SCREEN_ERROR_BACKOFF_MS = [60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000];

/** In-memory per-agent book: the latest screen-sourced availability, and the error-backoff
 *  strike count that decides how long the NEXT api-error/connection-lost block lasts. Pure
 *  (no fs, no timers) — index.ts owns the clock and the capture cadence; this just folds one
 *  classification into a decision. */
export class ScreenCaptureBook {
  private current = new Map<string, ScreenAvailability>();
  private errorStrikes = new Map<string, number>();

  /** Fold one classification into this agent's availability. Returns the new state, or null
   *  when the reason clears any screen-sourced block (recovered, or a reason with no
   *  actionable pacing — menu-prompt/crash/unknown, already covered by other signals). */
  record(agentId: string, c: ScreenClassification, now: number): ScreenAvailability | null {
    if (c.reason === 'usage-limit' || c.reason === 'weekly-limit') {
      this.errorStrikes.delete(agentId);
      const since = this.current.get(agentId)?.reason === c.reason ? this.current.get(agentId)!.since : now;
      const a: ScreenAvailability = {
        state: 'blocked', reason: c.reason, since, source: 'screen',
        ...(c.resetAt !== undefined ? { resetAt: c.resetAt, availableAt: c.resetAt + SCREEN_WAKE_JITTER_MS } : {})
      };
      this.current.set(agentId, a);
      return a;
    }
    if (c.reason === 'login-required') {
      this.errorStrikes.delete(agentId);
      const since = this.current.get(agentId)?.reason === c.reason ? this.current.get(agentId)!.since : now;
      const a: ScreenAvailability = { state: 'blocked', reason: c.reason, since, source: 'screen' };
      this.current.set(agentId, a);
      return a;
    }
    if (c.reason === 'api-error' || c.reason === 'connection-lost') {
      const strikes = this.errorStrikes.get(agentId) ?? 0;
      this.errorStrikes.set(agentId, strikes + 1);
      const backoff = SCREEN_ERROR_BACKOFF_MS[Math.min(strikes, SCREEN_ERROR_BACKOFF_MS.length - 1)];
      const since = this.current.get(agentId)?.reason === c.reason ? this.current.get(agentId)!.since : now;
      const a: ScreenAvailability = { state: 'blocked', reason: c.reason, since, source: 'screen', availableAt: now + backoff };
      this.current.set(agentId, a);
      return a;
    }
    // menu-prompt / crash / unknown: not this book's business to pace (other signals own
    // those), and it is evidence the earlier block cleared — drop it so fleet.json stops
    // reporting a reason the screen no longer shows.
    this.current.delete(agentId);
    this.errorStrikes.delete(agentId);
    return null;
  }

  /** Current availability, with `state` recomputed against `now` — a block whose availableAt
   *  has passed reads 'available' without needing a fresh capture to say so. */
  availabilityFor(agentId: string, now: number): ScreenAvailability | null {
    const a = this.current.get(agentId);
    if (!a) return null;
    if (a.availableAt !== undefined && now >= a.availableAt) return { ...a, state: 'available' };
    return a;
  }

  /** True while this agent's screen-sourced availability is still 'blocked' at `now` — the
   *  wake watchdog's pacing gate (t-2160a: every provider, Claude included). */
  isBlocked(agentId: string, now: number): boolean {
    return this.availabilityFor(agentId, now)?.state === 'blocked';
  }

  forget(agentId: string): void {
    this.current.delete(agentId);
    this.errorStrikes.delete(agentId);
  }
}

/** The one ADDITIVE fleet.json row field (t-2160b), mirroring availabilityFields' shape in
 *  src/main/availability.ts. Absent entirely when there is no screen-sourced reason. */
export function screenAvailabilityField(a: ScreenAvailability | null): { availability?: ScreenAvailability } {
  return a ? { availability: a } : {};
}
