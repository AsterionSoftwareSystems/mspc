// t-620 S3: what the roster shows in place of a `role` once an agent never got
// (or lost, via migrateTransientRoles) a durable job title. Pieced together
// from what is actually on disk, so a seasoned agent — hundreds of memory.md
// lines, a real worktree, a long history of handled inbox messages — never
// reads as brand new just because no one wrote it a role.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface AgentProfileInput {
  memoryLines: number;
  cwdExists: boolean;
  /** mtime (ms) of the newest inbox/.done entry, or null if there is none. */
  doneMtimeMs: number | null;
  now: number;
}

function agoCaption(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

/** Pure formatter — no fs, so it is trivial to unit test every branch. */
export function agentProfileCaption(input: AgentProfileInput): string {
  const bits: string[] = [];
  bits.push(input.memoryLines > 0 ? `${input.memoryLines}-line memory` : 'no memory yet');
  if (input.cwdExists) bits.push('has a worktree');
  bits.push(
    input.doneMtimeMs != null
      ? `last handled message ${agoCaption(input.doneMtimeMs, input.now)}`
      : 'no handled messages yet'
  );
  return `no written role — ${bits.join(', ')}`;
}

/** Reads the raw signals off disk for one agent. Best-effort: a missing dir or
 *  file just reads as the "nothing yet" value for that signal, never throws —
 *  writeFleetSnapshot runs on a timer and must never crash it. */
export function readAgentProfileInput(agentDir: string, cwd: string | undefined, now = Date.now()): AgentProfileInput {
  let memoryLines = 0;
  try {
    const text = readFileSync(join(agentDir, 'memory.md'), 'utf8');
    // A trailing newline (the normal case for a file ending cleanly) must not count
    // as an extra blank line — "a\nb\n" is 2 lines, not 3 (angela's review nit).
    memoryLines = text.length ? text.replace(/\n$/, '').split('\n').length : 0;
  } catch { /* no memory.md yet */ }

  let cwdExists = false;
  try { cwdExists = !!cwd && existsSync(cwd); } catch { /* ignore */ }

  let doneMtimeMs: number | null = null;
  try {
    const doneDir = join(agentDir, 'inbox', '.done');
    for (const f of readdirSync(doneDir)) {
      const m = statSync(join(doneDir, f)).mtimeMs;
      if (doneMtimeMs === null || m > doneMtimeMs) doneMtimeMs = m;
    }
  } catch { /* no inbox/.done yet */ }

  return { memoryLines, cwdExists, doneMtimeMs, now };
}

/** buildAgentProfile: the one call site (writeFleetSnapshot) uses. */
export function buildAgentProfile(agentDir: string, cwd: string | undefined, now = Date.now()): string {
  return agentProfileCaption(readAgentProfileInput(agentDir, cwd, now));
}
