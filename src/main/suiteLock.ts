/**
 * t-2126: does an agent currently hold, or have a LIVE ticket waiting for, the shared
 * `bin/heavy` suite lock? Both are genuine ongoing work from that agent's side — running the
 * shared heavy suite, or waiting its FIFO turn for it (t-2103) — never "no progress", but the
 * circuit breaker's no-progress arm (breaker.ts) had no way to see either: it only reads
 * coordination-file mtimes and OTel tool spans, neither of which moves while an agent sits
 * inside a multi-minute `heavy` run or queued behind someone else's. Oscar hit this twice
 * (msg 2026-11-06T07-42-00-000Z-oscar-god-breaker) — steered mid-suite, for doing exactly what
 * the floor rule (t-2063) requires.
 *
 * Reuses bin/heavy's OWN formats and OWN liveness mechanism rather than re-deriving either:
 *  - the suite.lock / suite.queue ticket TEXT format is `heavy`'s own printed line (`LINE`,
 *    the ticket template) — "agent <id>, worktree <path>, since/queued <ts> (pid <pid>,
 *    namespace-local): <cmd>", or "free since <ts> (last held by agent <id>, released)" once
 *    released. parseLockAgent reads exactly that shape.
 *  - LIVENESS is never the pid (t-817: namespace-local, meaningless across sandboxes) and
 *    never "the file still has the old text" (a SIGKILL leaves that text standing even though
 *    the kernel already released the flock) — it is the flock itself, read-only, non-blocking,
 *    on the EXISTING file: the exact mechanism `bin/lockstat` documents and `bin/heavy`'s own
 *    queue-liveness check (`flock -n "$tfd"`) already uses to decide a ticket is dead.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const AGENT_LINE_RE = /^agent (\S+),/;

/** The agent id named by a suite.lock / suite.queue ticket's first line, or null for an
 *  unparseable line, a released lock ("free since …"), or no line at all. */
export function parseLockAgent(line: string | undefined): string | null {
  const m = AGENT_LINE_RE.exec(line ?? '');
  return m ? m[1] : null;
}

/** Non-blocking flock test on an EXISTING file, read-only — never creates it (unlike
 *  `flock -n <path> -c …`, which opens-and-creates the path itself; bin/lockstat's own
 *  header warns against exactly that). True = someone currently holds an flock on it
 *  (HELD); false = free, including "no such file" (an orphaned ticket already cleaned up,
 *  or a lock that was never taken). */
function isFlockHeld(absPath: string): boolean {
  try {
    execFileSync(
      'bash',
      ['-c', 'exec 9<"$1" 2>/dev/null || exit 3; if flock -n 9; then flock -u 9; exit 1; else exit 0; fi', 'isFlockHeld', absPath],
      { stdio: 'ignore' }
    );
    return true; // reached only on exit 0: flock -n FAILED to acquire -> HELD
  } catch {
    return false; // exit 1 (free) or exit 3 (no such file) or any other failure -> not held
  }
}

function defaultReadFirstLine(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8').split('\n', 1)[0];
  } catch {
    return undefined;
  }
}

/** bin/heavy's own ticket glob (`"$SUITE_QUEUE"/[0-9]*`) — names starting with a digit; the
 *  counter and its lock (`.counter.lock`, `next`) are dotfiles and never match it. */
function defaultListTickets(queueDir: string): string[] {
  try {
    return readdirSync(queueDir)
      .filter((name) => /^[0-9]/.test(name))
      .map((name) => join(queueDir, name));
  } catch {
    return [];
  }
}

/** t-2126: true when `agentId` currently holds `<locksDir>/suite.lock`, OR has a LIVE ticket
 *  waiting in `<locksDir>/suite.queue` for it. `locksDir` is null when the hive has no home
 *  configured (hive.root() returning null) — always false then, same as "no lock info at all".
 *  The three IO hooks default to the real filesystem/flock; tests swap them in to drive every
 *  scenario (held, waiting, dead ticket, no ticket) without a real lock directory. */
export function holdsSuiteSlot(
  agentId: string,
  locksDir: string | null,
  readFirstLine: (path: string) => string | undefined = defaultReadFirstLine,
  listTickets: (queueDir: string) => string[] = defaultListTickets,
  isHeld: (path: string) => boolean = isFlockHeld
): boolean {
  if (!locksDir) return false;
  const lockPath = join(locksDir, 'suite.lock');
  if (parseLockAgent(readFirstLine(lockPath)) === agentId && isHeld(lockPath)) return true;
  for (const ticket of listTickets(join(locksDir, 'suite.queue'))) {
    if (parseLockAgent(readFirstLine(ticket)) === agentId && isHeld(ticket)) return true;
  }
  return false;
}
