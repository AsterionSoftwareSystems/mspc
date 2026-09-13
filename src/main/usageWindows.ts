/**
 * Each Claude account's real usage window (t-583 S1).
 *
 * Claude Code puts `rate_limits` on every statusLine tick for a Pro/Max login,
 * from the last API response, with no extra call: `five_hour` and `seven_day`,
 * each `{ used_percentage: 0-100, resets_at: epoch seconds }` (verified live on
 * the fork, claude 2.1.270 — hive/research note of t-583). The window belongs to
 * the ACCOUNT, not the agent: every agent on one login reports the same numbers.
 *
 * The HookServer hands each tick here; this keeps one entry per account in
 * `<hive>/usage.json` and rewrites the file only when an account's numbers,
 * reset or plan change (ticks arrive every few seconds while an agent works).
 * Nothing but percentages, reset times, the plan and which agent last reported
 * is stored — no tokens, no paths, no credentials.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedPlan } from '../shared/providerPlans';

export interface UsageWindow {
  /** 0-100, as Claude reports it. */
  usedPercentage: number;
  /** Epoch SECONDS when the window resets. */
  resetsAt: number;
}

export interface AccountWindows {
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
}

export interface UsageEntry extends AccountWindows {
  provider: 'claude';
  /** Claude account id: a profile id, 'default' or 'unregistered'. */
  account: string;
  plan?: ResolvedPlan;
  /** When these numbers were first seen (ms). */
  observedAt: number;
  /** The agent whose tick reported them. */
  agentId: string;
}

export interface UsageFile {
  version: 1;
  updatedAt: number;
  accounts: Record<string, UsageEntry>;
}

function pickWindow(raw: unknown): UsageWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { used_percentage: used, resets_at: resets } = raw as Record<string, unknown>;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return undefined;
  if (typeof resets !== 'number' || !Number.isFinite(resets) || resets <= 0) return undefined;
  return { usedPercentage: used, resetsAt: Math.trunc(resets) };
}

/** The statusLine's `rate_limits`, down to what the harness keeps. Null when
 *  there is no valid window (absent before a session's first API response). */
export function parseRateLimits(raw: unknown): AccountWindows | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const fiveHour = pickWindow(r.five_hour);
  const sevenDay = pickWindow(r.seven_day);
  if (!fiveHour && !sevenDay) return null;
  return { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
}

/** t-583 S2: the prefix of the ONE line main keeps at the top of each agent's memory.md. */
export const USAGE_LINE_PREFIX = '> **Plan & usage window**';

/** Used-% thresholds whose crossing is a MATERIAL change — worth rewriting every
 *  agent's memory.md line. Between them a tick only updates usage.json. */
export const USAGE_BANDS = [50, 75, 85, 95];
const band = (w?: UsageWindow): number => (w ? USAGE_BANDS.filter((b) => w.usedPercentage >= b).length : -1);

/** t-583 S2: did an account's window change enough to tell its agents? First sight,
 *  a plan change, a window appearing or disappearing, a reset, or a band crossed. */
export function isMaterialChange(prev: UsageEntry | undefined, next: UsageEntry | undefined): boolean {
  if (!next) return false;
  if (!prev) return true;
  if (prev.plan?.id !== next.plan?.id) return true;
  for (const k of ['fiveHour', 'sevenDay'] as const) {
    const a = prev[k];
    const b = next[k];
    if (!a !== !b) return true;
    if (a && b && (a.resetsAt !== b.resetsAt || band(a) !== band(b))) return true;
  }
  return false;
}

const utc = (seconds: number): string => `${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** t-583 S2: the memory.md line — the plan, then the account's live window (or why
 *  there is none). Volatile on purpose: it lives in memory.md, never in the prompt. */
export function usageLineText(plan: ResolvedPlan | undefined, windows: AccountWindows | undefined, hasWindow: boolean): string {
  const head = `${USAGE_LINE_PREFIX} — kept current by the harness, do not edit: ${plan ? plan.label : 'plan unknown'}`;
  if (!hasWindow) return `${head} · this engine reports no live usage window.`;
  const parts: string[] = [];
  if (windows?.fiveHour) parts.push(`5-hour window ${windows.fiveHour.usedPercentage}% used, resets ${utc(windows.fiveHour.resetsAt)}`);
  if (windows?.sevenDay) parts.push(`weekly ${windows.sevenDay.usedPercentage}% used, resets ${utc(windows.sevenDay.resetsAt)}`);
  return parts.length
    ? `${head} · ${parts.join(' · ')}.`
    : `${head} · live usage window not known yet (it appears after this account's first reply).`;
}

/** t-583 S2b (Kelly's S3 note 3): the window brake's threshold as main stores it —
 *  a number rounded into 0-100; anything else is unset (the breaker's default 85). */
export function clampWindowTripPercent(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : undefined;
}

/** t-583 S2b (Kelly's S3 note 4): the live 5-hour window the brake may act on — the entry
 *  of the account an agent's OWN ticks report (`key`), and only while its reset is ahead
 *  (a stale high reading must not keep braking). Undefined otherwise. */
export function liveFiveHour(
  key: string | undefined,
  entryFor: (key: string) => UsageEntry | undefined,
  nowMs: number
): UsageWindow | undefined {
  const w = key ? entryFor(key)?.fiveHour : undefined;
  return w && w.resetsAt * 1000 > nowMs ? { usedPercentage: w.usedPercentage, resetsAt: w.resetsAt } : undefined;
}

const sameWindow = (a?: UsageWindow, b?: UsageWindow): boolean =>
  (!a && !b) || (!!a && !!b && a.usedPercentage === b.usedPercentage && a.resetsAt === b.resetsAt);
const samePlan = (a?: ResolvedPlan, b?: ResolvedPlan): boolean =>
  (!a && !b) || (!!a && !!b && a.id === b.id && a.source === b.source);

export class UsageWindowStore {
  private accounts: Record<string, UsageEntry> = {};
  private loadedRoot: string | null = null;

  constructor(private getHiveRoot: () => string | null, private now: () => number = Date.now) {}

  /** Record one tick for an account. Returns true when usage.json was rewritten
   *  (first sight, or the windows/plan changed); false otherwise. Never throws. */
  note(key: string, windows: AccountWindows, meta: { account: string; agentId: string; plan?: ResolvedPlan }): boolean {
    try {
      const root = this.getHiveRoot();
      if (!root) return false;
      this.load(root);
      const prev = this.accounts[key];
      if (prev && sameWindow(prev.fiveHour, windows.fiveHour) && sameWindow(prev.sevenDay, windows.sevenDay)
        && samePlan(prev.plan, meta.plan)) return false;
      this.accounts[key] = {
        provider: 'claude',
        account: meta.account,
        ...(windows.fiveHour ? { fiveHour: { ...windows.fiveHour } } : {}),
        ...(windows.sevenDay ? { sevenDay: { ...windows.sevenDay } } : {}),
        ...(meta.plan ? { plan: { ...meta.plan } } : {}),
        observedAt: this.now(),
        agentId: meta.agentId
      };
      const file = join(root, 'usage.json');
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.snapshot(), null, 2)}\n`);
      renameSync(tmp, file);
      return true;
    } catch {
      return false; // telemetry: a failed write never reaches the hook path
    }
  }

  /** t-583 S3: would these windows change nothing for this account? (numbers only —
   *  lets a tick with the same numbers return before reading config for the plan). */
  isUnchanged(key: string, windows: AccountWindows): boolean {
    const e = this.entry(key);
    return !!e && sameWindow(e.fiveHour, windows.fiveHour) && sameWindow(e.sevenDay, windows.sevenDay);
  }

  /** The last-known entry for an account (t-583 S2), or undefined. A copy. */
  entry(key: string): UsageEntry | undefined {
    try {
      const root = this.getHiveRoot();
      if (!root) return undefined;
      this.load(root);
      const e = this.accounts[key];
      return e ? { ...e } : undefined;
    } catch {
      return undefined;
    }
  }

  snapshot(): UsageFile {
    return { version: 1, updatedAt: this.now(), accounts: { ...this.accounts } };
  }

  /** Read the existing file once per hive, so an app restart keeps every other
   *  account's last-known window. A corrupt or foreign file starts empty. */
  private load(root: string): void {
    if (this.loadedRoot === root) return;
    this.loadedRoot = root;
    this.accounts = {};
    try {
      const file = join(root, 'usage.json');
      if (!existsSync(file)) return;
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<UsageFile>;
      if (parsed && parsed.version === 1 && parsed.accounts && typeof parsed.accounts === 'object') {
        this.accounts = { ...parsed.accounts };
      }
    } catch { /* start empty */ }
  }
}
