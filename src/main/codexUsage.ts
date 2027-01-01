/**
 * t-792 (D2) — read a Codex worker's token usage from its own rollout.
 *
 * Every usage source the app reads is Claude-Code-only: the OTel export
 * (the OTel usage provider in `telemetry.ts`) and, as fallback, the Claude transcript under
 * `~/.claude/projects` (`readAgentUsage` in `transcript.ts`). Codex exports no OTel and writes no Claude
 * transcript, so a Codex worker reads as zero tokens and no activity however hard it is
 * working — Jim found 1,605 `token_usage_record` events in Toby's rollout while the fleet
 * row showed nothing.
 *
 * The data is there; nothing read it. This is the reader.
 *
 * WHY THE TAIL AND NOT THE FILE. A live rollout is big — the one measured while writing
 * this had ~30k lines, most of them `path` and `input_text` records — and the usage sample
 * is taken on a repeating beat for every agent on the floor. Parsing megabytes per agent
 * per tick to learn one cumulative number is the kind of cost that does not show up until
 * the floor is busy, which is exactly when it hurts. `thread_token_usage` is CUMULATIVE for
 * the thread, so the last record is the whole answer and the tail is all we need.
 */
import { readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { basename, join } from 'node:path';

/** One usage sample, shaped like the one the Claude path produces. */
export interface CodexUsageSample {
  /** Cumulative tokens for the thread (input + output + reasoning, as Codex counts it). */
  tokens: number;
  /** Epoch ms of that record — the activity stamp, which is the half god is missing. */
  ts: number;
}

/**
 * Parse the LAST `token_usage_record` out of a chunk of rollout JSONL.
 *
 * Tolerates a truncated first line by construction: the chunk is a tail, so its opening
 * line is usually half a record. Every line is parsed independently and anything that does
 * not parse is skipped, which is also what makes this safe against a record being appended
 * while we read.
 *
 * Pure and exported so the parsing is testable without a filesystem — the reader below is
 * four fs calls with nothing to get wrong, this is where the decisions are.
 */
export function parseCodexUsage(chunk: string): CodexUsageSample | null {
  const lines = chunk.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line || !line.includes('token_usage_record')) continue;
    let rec: unknown;
    try { rec = JSON.parse(line); } catch { continue; } // truncated or mid-write
    const r = rec as {
      type?: string;
      timestamp?: string;
      payload?: { thread_token_usage?: { total_tokens?: number }; usage?: { total_tokens?: number } };
    };
    if (r?.type !== 'token_usage_record') continue;
    // thread_token_usage is the running total; `usage` is this response alone. Preferring
    // the per-response number would make the gauge jitter down after a small turn.
    const tokens = r.payload?.thread_token_usage?.total_tokens ?? r.payload?.usage?.total_tokens;
    if (typeof tokens !== 'number' || !Number.isFinite(tokens)) continue;
    const ts = Date.parse(r.timestamp ?? '');
    if (!Number.isFinite(ts)) continue;
    return { tokens, ts };
  }
  return null;
}

/** How much of the tail to read. Comfortably more than one record (~700 bytes) even when
 *  the tail lands mid-record, and small enough to be free at the cadence this runs on. */
export const CODEX_TAIL_BYTES = 256 * 1024;

/** Newest `rollout-*.jsonl` under a Codex sessions tree, which is nested `<y>/<m>/<d>/`. */
type RolloutCandidate = { path: string; mtimeMs: number };

/** `a` newer than `b`? Equal mtimes can happen on a filesystem with coarser or cached
 *  write-time resolution (seen on Windows): when they tie, fall back to the filename,
 *  which embeds a sortable timestamp and is itself more trustworthy than a tied mtime.
 *  When mtimes differ, this is exactly the old `>` comparison — unchanged. */
function isNewerRollout(a: RolloutCandidate, b: RolloutCandidate | null): boolean {
  if (!b) return true;
  if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs > b.mtimeMs;
  return basename(a.path) > basename(b.path);
}

function newestRollout(sessionsDir: string, depth = 0): RolloutCandidate | null {
  let best: RolloutCandidate | null = null;
  let entries: string[];
  try { entries = readdirSync(sessionsDir); } catch { return null; }
  for (const name of entries) {
    const full = join(sessionsDir, name);
    let st: ReturnType<typeof statSync>;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      // The tree is year/month/day — bounded, but guarded anyway so a symlink loop
      // (these dirs ARE symlinked into the isolated CODEX_HOME) cannot walk forever.
      if (depth >= 4) continue;
      const inner = newestRollout(full, depth + 1);
      if (inner && isNewerRollout(inner, best)) best = inner;
    } else if (name.startsWith('rollout-') && name.endsWith('.jsonl')) {
      const candidate = { path: full, mtimeMs: st.mtimeMs };
      if (isNewerRollout(candidate, best)) best = candidate;
    }
  }
  return best;
}

/**
 * Latest usage sample for a Codex worker, or null when there is nothing to say.
 *
 * Null is the honest answer and the caller must keep treating it as one: it means "no
 * sample", never "zero tokens". Reporting 0 for an unreadable rollout would recreate the
 * exact blindness this fixes, in a shape that looks like data.
 */
export function readCodexUsage(sessionsDir: string): CodexUsageSample | null {
  const roll = newestRollout(sessionsDir);
  if (!roll) return null;
  let fd: number | null = null;
  try {
    const size = statSync(roll.path).size;
    const start = Math.max(0, size - CODEX_TAIL_BYTES);
    const length = size - start;
    if (length <= 0) return null;
    const buf = Buffer.allocUnsafe(length);
    fd = openSync(roll.path, 'r');
    const read = readSync(fd, buf, 0, length, start);
    return parseCodexUsage(buf.subarray(0, read).toString('utf8'));
  } catch {
    return null; // unreadable is "no sample", never "zero"
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* best effort */ } }
  }
}
