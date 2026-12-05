/**
 * t-2138: what the ENGINE itself recorded about an agent's last turn (Codex, Kimi).
 *
 * The hive could not tell a non-Claude agent that is working from one whose every turn fails.
 * Measured on 0.4.676: Codex ryan ended 97 turns in ~1 s with "You've hit your usage limit … try
 * again at Oct 9th" and Kimi andy ended 5,074 turns with "403 You've reached your weekly (7-day)
 * usage limit". Both were then re-nudged every 60 s for hours, because a failed turn leaves the
 * agent looking idle with its inbox still full. Neither error ever reached the floor.
 *
 * Both CLIs already write the outcome of every turn to their own session record, inside the
 * agent's private engine home (so this works the same on Windows, where the screen tail is the
 * least reliable evidence we have):
 *   - Codex: <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl, `event_msg` payload
 *     `task_complete` with `error: { message, codex_error_info }` on failure.
 *   - Kimi:  <KIMI_CODE_HOME>/sessions/<wd>/<session>/agents/main/wire.jsonl, `turn.ended` with
 *     `reason: 'failed'` and `error: { code, message }`.
 * Only the TAIL of the newest file is read (rollouts reach 100+ MB).
 *
 * Pure parsing is exported separately from the file walk so the tests need no file system.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type EngineErrorClass = 'quota' | 'auth' | 'policy' | 'capacity' | 'connection' | 'other';

export interface EngineTurn {
  /** The turn finished without an engine error. */
  ok: boolean;
  /** When the engine recorded the end of the turn (ms epoch). */
  at: number;
  cls?: EngineErrorClass;
  /** The engine's own words, bounded. */
  message?: string;
  /** When a quota says it resets (ms epoch), if it says so in a form we can read. */
  resetAt?: number;
}

/** Classes that make every further nudge fail the same way until a human or the clock acts. */
export const BLOCKING_ENGINE_ERRORS: ReadonlySet<EngineErrorClass> = new Set(['quota', 'auth']);

const MESSAGE_CAP = 300;

export function classifyEngineError(e: { code?: string; info?: string; name?: string; message?: string }): EngineErrorClass {
  const info = (e.info ?? '').toLowerCase();
  const code = (e.code ?? '').toLowerCase();
  const name = (e.name ?? '').toLowerCase();
  const msg = (e.message ?? '').toLowerCase();
  if (info.includes('usage_limit') || info.includes('quota') || /usage limit|quota|insufficient (balance|credit)|out of credits|exceeded your current/.test(msg)) return 'quota';
  if (info.includes('cyber') || info.includes('policy') || /flagged for possible/.test(msg)) return 'policy';
  if (info.includes('overloaded') || /at capacity|overloaded/.test(msg)) return 'capacity';
  // An OAuth refresh that could not even CONNECT is the network, not the login.
  if (name.includes('connection') || code.includes('connection') || /connect timeout|enotfound|econnrefused|fetch failed|connection error|timed out/.test(msg)) return 'connection';
  if (code.includes('auth') || info.includes('auth') || /\b401\b|\b403\b|unauthori[sz]ed|not logged in|log ?in again|token (has )?expired|subscription/.test(msg)) return 'auth';
  return 'other';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "… try again at Oct 9th, 2026 7:43 PM." (Codex), or the same-day form "… try again at 7:43 PM."
 *  (Jim P3), which is the next such clock time at or after `base` (the failure's own time).
 *  Local time, as the CLI printed it. */
export function parseResetAt(message: string | undefined, base?: number): number | undefined {
  const m = /try again at ([A-Za-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? (\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(message ?? '');
  if (!m) {
    const t = /try again at (\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(message ?? '');
    if (!t || base === undefined) return undefined;
    let hh = Number(t[1]);
    if (t[3]) { const pm = t[3].toUpperCase() === 'PM'; if (hh === 12) hh = pm ? 12 : 0; else if (pm) hh += 12; }
    const d = new Date(base); d.setHours(hh, Number(t[2]), 0, 0);
    if (d.getTime() < base) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const mon = MONTHS.indexOf(m[1].toLowerCase());
  if (mon < 0) return undefined;
  let h = Number(m[4]);
  if (m[6]) { const pm = m[6].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  const t = new Date(Number(m[3]), mon, Number(m[2]), h, Number(m[5])).getTime();
  return Number.isFinite(t) ? t : undefined;
}

function turn(ok: boolean, at: number, err?: { code?: string; info?: string; name?: string; message?: string }): EngineTurn {
  if (ok || !err) return { ok: true, at };
  const message = (err.message ?? '').slice(0, MESSAGE_CAP);
  const cls = classifyEngineError(err);
  const resetAt = cls === 'quota' ? parseResetAt(err.message, at) : undefined;
  return { ok: false, at, cls, message, ...(resetAt ? { resetAt } : {}) };
}

/** Last finished turn in a Codex rollout (lines in file order). */
export function lastCodexTurn(lines: readonly string[]): EngineTurn | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"task_complete"')) continue;
    try {
      const e = JSON.parse(l) as { timestamp?: string; payload?: { type?: string; error?: { message?: unknown; codex_error_info?: unknown } | null } };
      if (e.payload?.type !== 'task_complete') continue;
      const at = Date.parse(e.timestamp ?? '') || 0;
      const err = e.payload.error;
      // Jim P2-a: codex_error_info is not always a string (an object/variant on some errors);
      // a throw here made this line look torn and an OLDER task_complete win.
      const info = err?.codex_error_info;
      return turn(!err, at, err ? { message: typeof err.message === 'string' ? err.message : JSON.stringify(err.message ?? ''), info: typeof info === 'string' ? info : info == null ? undefined : JSON.stringify(info) } : undefined);
    } catch { /* a torn last line: keep looking further up */ }
  }
  return null;
}

/** Last finished turn in a Kimi wire.jsonl (lines in file order). */
export function lastKimiTurn(lines: readonly string[]): EngineTurn | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"turn.ended"')) continue;
    try {
      const e = JSON.parse(l) as { type?: string; time?: number; reason?: string; error?: { code?: string; name?: string; message?: string } };
      if (e.type !== 'turn.ended') continue;
      const failed = e.reason === 'failed' || !!e.error;
      return turn(!failed, e.time ?? 0, failed ? { code: e.error?.code, name: e.error?.name, message: e.error?.message ?? e.reason } : undefined);
    } catch { /* torn line */ }
  }
  return null;
}

/** Jim P3: the evidence poll runs every 100 ms during a hold; walking the sessions tree each time
 *  is wasted work. The newest file is re-resolved at most every NEWEST_TTL_MS per directory (a new
 *  session file appears only on a respawn, and the tail read below is always fresh). */
const NEWEST_TTL_MS = 5000;
const newestCache = new Map<string, { at: number; path: string | null }>();
function newestFile(dir: string, depth: number, pick: (name: string) => boolean, now = Date.now()): string | null {
  const c = newestCache.get(dir);
  if (c && now - c.at < NEWEST_TTL_MS && (c.path === null || existsSync(c.path))) return c.path;
  const p = walkNewest(dir, depth, pick);
  newestCache.set(dir, { at: now, path: p });
  return p;
}

function walkNewest(dir: string, depth: number, pick: (name: string) => boolean): string | null {
  let best: string | null = null; let bestM = -1;
  const walk = (d: string, left: number): void => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (left > 0) walk(p, left - 1); }
      else if (pick(n) && st.mtimeMs > bestM) { best = p; bestM = st.mtimeMs; }
    }
  };
  walk(dir, depth);
  return best;
}

const TAIL_BYTES = 256 * 1024;

function tailLines(file: string): string[] {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const size = statSync(file).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (size > len) lines.shift(); // the first line is cut mid-way
    return lines.filter((l) => l.trim());
  } catch { return []; }
  finally { if (fd !== null) try { closeSync(fd); } catch { /* ignore */ } }
}

/** t-2138 (E): the tail of a Codex worker's newest rollout (for its account's rate_limits). */
export function codexRolloutTail(agentDir: string): string[] {
  const f = newestFile(join(agentDir, '.codex', 'sessions'), 3, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'));
  return f ? tailLines(f) : [];
}

/** The agent's last engine turn, or null when the engine is not Codex/Kimi or left no record. */
export function readLastEngineTurn(provider: string | undefined, agentDir: string): EngineTurn | null {
  if (provider === 'codex') {
    const f = newestFile(join(agentDir, '.codex', 'sessions'), 3, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'));
    return f ? lastCodexTurn(tailLines(f)) : null;
  }
  if (provider === 'kimi') {
    // sessions/<wd>/<session>/agents/main/wire.jsonl
    const f = newestFile(join(agentDir, '.kimi-code', 'sessions'), 4, (n) => n === 'wire.jsonl');
    return f ? lastKimiTurn(tailLines(f)) : null;
  }
  return null;
}

/** Time (ms epoch) the engine STARTED its most recent turn, from its own record: Codex's
 *  `task_started` event, Kimi's `turn.prompt`. 0 when none is in the tail. */
export function lastTurnStartAt(provider: string | undefined, lines: readonly string[]): number {
  const needle = provider === 'codex' ? '"task_started"' : '"turn.prompt"';
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes(needle)) continue;
    try {
      const e = JSON.parse(l) as { timestamp?: string; time?: number; type?: string; payload?: { type?: string } };
      if (provider === 'codex' && e.payload?.type === 'task_started') return Date.parse(e.timestamp ?? '') || 0;
      if (provider === 'kimi' && e.type === 'turn.prompt') return e.time ?? 0;
    } catch { /* torn line */ }
  }
  return 0;
}

/** t-2138: positive submit evidence for an engine with no trusted hook — did the engine record
 *  a turn STARTING at or after `since`? The screen-based floor (draftConsumedByScreen) reads an
 *  append-only output tail, and Codex echoes the submitted message into its transcript, so the
 *  typed text stays in that tail after a SUCCESSFUL submit: ryan logged 664 'released'
 *  (draftConsumed:false) nudges while Codex's own history shows it received them. */
export function engineTurnStartedSince(provider: string | undefined, agentDir: string, since: number): boolean {
  const f = provider === 'codex'
    ? newestFile(join(agentDir, '.codex', 'sessions'), 3, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'))
    : provider === 'kimi' ? newestFile(join(agentDir, '.kimi-code', 'sessions'), 4, (n) => n === 'wire.jsonl') : null;
  if (!f) return false;
  // Allow a little clock skew between the record's timestamp and ours (same machine, but the
  // engine stamps when it accepted the input, which can precede our post-Enter bookkeeping).
  return lastTurnStartAt(provider, tailLines(f)) >= since - 2000;
}

/** How long a blocking error holds nudges when the engine gave no reset time. */
export const ENGINE_BLOCK_RECHECK_MS = 30 * 60_000;

/**
 * Per-agent gate the watchdog asks before typing a nudge. Holds nudges while the agent's last
 * turn failed with a BLOCKING class (quota, auth) — until the quota's own reset time, or for
 * ENGINE_BLOCK_RECHECK_MS when none was given, after which ONE nudge is let through to probe;
 * if that turn fails the same way a newer record restarts the hold. Reports each distinct
 * failure once (`fresh`) so the caller logs and raises its card once, not every beat.
 */
export class EngineErrorGate {
  private seen = new Map<string, number>(); // agentId → `at` of the failure already reported
  /** t-2138 (E): failures recorded at or before this time no longer count (the agent was moved
   *  to another account and respawned; its rollout still ends in the old account's error). */
  private ignoreUntil = new Map<string, number>();

  clearBefore(agentId: string, at: number): void { this.ignoreUntil.set(agentId, at); this.seen.delete(agentId); }

  check(agentId: string, t: EngineTurn | null, now: number): { hold: boolean; fresh: boolean; turn?: EngineTurn } {
    if (t && !t.ok && t.at <= (this.ignoreUntil.get(agentId) ?? 0)) t = null;
    if (!t || t.ok || !t.cls) { this.seen.delete(agentId); return { hold: false, fresh: false }; }
    const fresh = this.seen.get(agentId) !== t.at;
    if (fresh) this.seen.set(agentId, t.at);
    if (!BLOCKING_ENGINE_ERRORS.has(t.cls)) return { hold: false, fresh, turn: t };
    const until = t.resetAt && t.resetAt > t.at ? t.resetAt : t.at + ENGINE_BLOCK_RECHECK_MS;
    return { hold: now < until, fresh, turn: t };
  }

  forget(agentId: string): void { this.seen.delete(agentId); /* ignoreUntil survives a respawn on purpose */ }
}
