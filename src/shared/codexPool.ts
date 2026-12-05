/**
 * t-2138 (E): several Codex (ChatGPT) accounts working together, like the Claude accounts.
 *
 * Source of truth for an account's usage windows: Codex itself. Every `token_count` event in a
 * rollout carries `rate_limits` — { primary, secondary: { used_percent, window_minutes,
 * resets_at (epoch s) }, plan_type } — for the account that ran the turn. No token or credential
 * is read; the windows are what the CLI already wrote to its own session file.
 *
 * Decisions only here (pure, testable): parse the windows, order the accounts, pick where an
 * agent that hit its usage limit should go next. main does the reading and the moving.
 */

export interface UsageWindow {
  usedPercent: number;
  windowMinutes: number | null;
  /** epoch ms */
  resetsAt: number | null;
}

export interface AccountWindows {
  account: string;
  planType: string | null;
  primary: UsageWindow | null;
  secondary: UsageWindow | null;
  /** When Codex recorded these (epoch ms). */
  at: number;
  /** Set when a turn on this account ended in a usage-limit error: exhausted until then (epoch ms). */
  exhaustedUntil?: number | null;
}

function win(w: unknown): UsageWindow | null {
  if (!w || typeof w !== 'object') return null;
  const o = w as { used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown };
  if (typeof o.used_percent !== 'number') return null;
  return {
    usedPercent: o.used_percent,
    windowMinutes: typeof o.window_minutes === 'number' ? o.window_minutes : null,
    resetsAt: typeof o.resets_at === 'number' ? o.resets_at * 1000 : null
  };
}

/** The newest rate_limits in a rollout tail (lines in file order), or null. */
export function lastRateLimits(lines: readonly string[]): Omit<AccountWindows, 'account'> | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"rate_limits"')) continue;
    try {
      const e = JSON.parse(l) as { timestamp?: string; payload?: { type?: string; rate_limits?: { primary?: unknown; secondary?: unknown; plan_type?: unknown } | null } };
      const rl = e.payload?.rate_limits;
      if (!rl) continue;
      return {
        planType: typeof rl.plan_type === 'string' ? rl.plan_type : null,
        primary: win(rl.primary),
        secondary: win(rl.secondary),
        at: Date.parse(e.timestamp ?? '') || 0
      };
    } catch { /* torn line */ }
  }
  return null;
}

/** Is this account out of headroom right now? A window at 100% that has not reset, or a recorded
 *  usage-limit error that has not reset. Unknown windows are NOT exhausted (try it). */
export function exhausted(w: AccountWindows | undefined, now: number): { out: boolean; until: number | null } {
  if (!w) return { out: false, until: null };
  const untils: number[] = [];
  if (w.exhaustedUntil && w.exhaustedUntil > now) untils.push(w.exhaustedUntil);
  for (const x of [w.primary, w.secondary]) {
    if (x && x.usedPercent >= 100 && (x.resetsAt === null || x.resetsAt > now)) untils.push(x.resetsAt ?? now + 30 * 60_000);
  }
  return untils.length ? { out: true, until: Math.max(...untils) } : { out: false, until: null };
}

const PLAN_RANK: Record<string, number> = { pro: 0, prolite: 1, team: 2, business: 2, enterprise: 2, plus: 3, free: 9 };

/** The default preference order: Pro first, then Plus (the human's rule), by the plan Codex
 *  reported for each account; accounts with no reported plan last; ties by name. */
export function defaultAccountOrder(accounts: readonly string[], windows: ReadonlyMap<string, AccountWindows>): string[] {
  const rank = (a: string): number => {
    const p = windows.get(a)?.planType?.toLowerCase();
    return p && p in PLAN_RANK ? PLAN_RANK[p] : 5;
  };
  return [...accounts].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The human's saved order, kept to accounts that still exist, with any new account appended in
 *  default order. */
export function effectiveOrder(saved: readonly string[] | undefined, accounts: readonly string[], windows: ReadonlyMap<string, AccountWindows>): string[] {
  const set = new Set(accounts);
  const kept = (saved ?? []).filter((a) => set.has(a));
  const rest = defaultAccountOrder(accounts.filter((a) => !kept.includes(a)), windows);
  return [...kept, ...rest];
}

export type PoolPick =
  | { kind: 'move'; to: string }
  | { kind: 'none'; earliestReset: number | null };

/** Where should an agent on `from` (which just hit its usage limit) go? The first logged-in
 *  account in preference order, other than `from`, that is not exhausted. */
export function pickAccount(
  from: string,
  order: readonly string[],
  loggedIn: ReadonlySet<string>,
  windows: ReadonlyMap<string, AccountWindows>,
  now: number
): PoolPick {
  let earliest: number | null = null;
  for (const a of order) {
    if (!loggedIn.has(a)) continue;
    const ex = exhausted(windows.get(a), now);
    if (a === from || ex.out) {
      if (ex.until !== null && (earliest === null || ex.until < earliest)) earliest = ex.until;
      continue;
    }
    return { kind: 'move', to: a };
  }
  return { kind: 'none', earliestReset: earliest };
}
