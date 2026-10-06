/**
 * t-783 — the hive's full-text search, off the main thread's blocking path.
 *
 * The handler this replaces (`hive:textSearch` in index.ts) did, per invocation:
 * `existsSync` + `readFileSync(path,'utf8').split('\n')` over `board.md`, `tasks.json`
 * and EVERY `agents/<id>/memory.md`. Three things made that worse than it looks:
 *
 *   - `readFileSync` on the main thread blocks EVERY window (and the router tick, and
 *     the PTY pumps) for the duration of the read, not just the window that searched.
 *   - the `if (hits >= 3) break` guard caps how many MATCHES are collected. The file has
 *     already been read whole and split into a string array before that loop starts, so
 *     the early exit saves comparisons and never saves a byte of I/O.
 *   - `memory.md` is append-only by protocol — every agent appends after every task — so
 *     this cost HAS NO CEILING. Measured against the live hive on 2026-09-22: 20 agent
 *     files, the largest 148-164 KB, ~2-3 MB read and split synchronously per search.
 *
 * What this module changes, and what it deliberately does not:
 *
 *   - the READ is async (`node:fs/promises`), so the bytes come off the libuv pool and
 *     the main thread is free while they do. That is the whole point of the card.
 *   - the scan walks `\n` boundaries instead of materialising a ~3000-entry array per
 *     file. Same lines, same order, same early exit — just no array.
 *   - it does NOT cap the scan or truncate the file. Search that quietly stops looking
 *     partway is worse than search that is slow, and the per-file scan is the small half
 *     of the cost. Files are read ONE AT A TIME for the same reason the whole thing is
 *     no longer sync: 22 small turns on the event loop, never one 3 MB block.
 *
 * MATCH SEMANTICS ARE UNCHANGED, on purpose — this is a performance card, and a card
 * that moves the numbers and the results at the same time cannot prove it moved either.
 * At most 3 matching lines per file; the first match in a line only; ~40 characters of
 * context on each side, clamped to the line, trimmed.
 */

import { join } from 'node:path';
import { TASK_ARCHIVE_FILE } from '../shared/taskArchive';

/** At most this many matching lines are reported per file. */
const MAX_HITS_PER_FILE = 3;
/** Characters of context kept on either side of the match, clamped to the line. */
const CONTEXT = 40;

export interface TextSearchResult {
  source: string;
  excerpt: string;
}

export interface TextSearchDeps {
  /** Agent directory names under `<root>/agents`. Unreadable => empty, never a throw. */
  listAgents(): Promise<string[]>;
  /** File contents, or `null` when the file is missing or unreadable. Never throws. */
  readText(path: string): Promise<string | null>;
}

/**
 * Collect up to `MAX_HITS_PER_FILE` excerpts from `text`, walking line boundaries
 * without allocating a line array.
 */
export function scanText(text: string, q: string, source: string): TextSearchResult[] {
  const out: TextSearchResult[] = [];
  let pos = 0;
  while (out.length < MAX_HITS_PER_FILE && pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl === -1) nl = text.length;
    const line = text.slice(pos, nl);
    pos = nl + 1;
    const idx = line.toLowerCase().indexOf(q);
    if (idx === -1) continue;
    out.push({
      source,
      excerpt: line.slice(Math.max(0, idx - CONTEXT), idx + q.length + CONTEXT).trim()
    });
  }
  return out;
}

/**
 * The targets, in the order the results are reported: the board, the task ledger,
 * the card ARCHIVE, then one `memory.md` per agent directory.
 *
 * t-2004: the archive is searched because archiving MOVES cards out of
 * `tasks.json`. Without this line, the feature that makes the ledger small would
 * silently delete 144 finished cards from the floor's search results — and
 * "where did t-123 go" is exactly the question someone asks after a card leaves
 * the board. The added read costs nothing on balance: it is the other half of a
 * file that was being read whole already, and the ledger it is split from
 * shrank by the same bytes.
 */
async function targetsOf(deps: TextSearchDeps, root: string): Promise<Array<{ path: string; source: string }>> {
  const targets = [
    { path: join(root, 'board.md'), source: 'board.md' },
    { path: join(root, 'tasks.json'), source: 'tasks.json' },
    { path: join(root, TASK_ARCHIVE_FILE), source: TASK_ARCHIVE_FILE }
  ];
  for (const id of await deps.listAgents()) {
    targets.push({ path: join(root, 'agents', id, 'memory.md'), source: `${id}/memory.md` });
  }
  return targets;
}

export async function hiveTextSearch(
  deps: TextSearchDeps,
  root: string | null,
  query: unknown
): Promise<{ ok: boolean; results: TextSearchResult[] }> {
  if (typeof query !== 'string' || !query.trim()) return { ok: false, results: [] };
  if (!root) return { ok: false, results: [] };
  const q = query.toLowerCase();
  const results: TextSearchResult[] = [];
  // Sequential on purpose: one file in memory at a time, and an event-loop turn between
  // each scan. Fanning these out would rebuild the stall this card exists to remove.
  for (const { path, source } of await targetsOf(deps, root)) {
    const text = await deps.readText(path);
    if (text === null) continue;
    results.push(...scanText(text, q, source));
  }
  return { ok: true, results };
}
