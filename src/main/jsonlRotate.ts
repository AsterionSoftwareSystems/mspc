/**
 * t-530: size-based rotation for the hive's two append-only logs, `log.jsonl`
 * and `cost-ledger.jsonl`.
 *
 * NUMBERED ARCHIVES, NEVER PRUNED (god's decision, option (A), 2026-09-12).
 * When the active file reaches the size, it is renamed to `<file>.<n>` and the
 * next append starts a fresh one. Nothing is ever deleted or overwritten: the
 * cost ledger is the sole durable cost store, so an archive that replaced an
 * older one would delete spend history. Pruning or compressing archives is a
 * separate decision for Nicolás.
 *
 * t-530c: the number is one past the HIGHEST archive that exists, so a gap left
 * by an archive deleted by hand is never refilled, and a higher number is always
 * newer. Readers follow the numbers that exist, in ascending order: that is the
 * chronological order, gap or no gap. CostLedgerTotals folds them oldest first,
 * then the active file, and logTail tops up from the newest.
 */

import { readdirSync, renameSync, statSync } from 'fs';
import { basename, dirname } from 'path';

/** The active file rolls over once it holds this many bytes. */
export const JSONL_ROTATE_BYTES = 50 * 1024 * 1024;

export function jsonlArchivePath(p: string, n: number): string {
  return `${p}.${n}`;
}

/** The archive numbers of `p` that exist, ascending (oldest first). */
export function jsonlArchiveNumbers(p: string): number[] {
  const prefix = `${basename(p)}.`;
  let names: string[];
  try { names = readdirSync(dirname(p)); } catch { return []; }
  const out: number[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const tail = name.slice(prefix.length);
    if (/^[1-9]\d*$/.test(tail)) out.push(Number(tail));
  }
  return out.sort((a, b) => a - b);
}

/** How many archives `p` has. */
export function jsonlArchiveCount(p: string): number {
  return jsonlArchiveNumbers(p).length;
}

/** Roll `p` into the next numbered archive once it holds `maxBytes`: one past the
 *  highest number that exists, so no archive is overwritten and no gap refilled.
 *  Call it BEFORE an append, so the archive always ends on a whole line.
 *  Best-effort: a failed rename leaves the file where it was, the append goes on
 *  into it, and `onFail` hears why. */
export function rotateJsonlIfLarge(p: string, maxBytes = JSONL_ROTATE_BYTES, onFail?: (err: unknown) => void): boolean {
  let size: number;
  try { size = statSync(p).size; } catch { return false; }
  if (size < maxBytes) return false;
  const numbers = jsonlArchiveNumbers(p);
  const next = (numbers.length ? numbers[numbers.length - 1] : 0) + 1;
  try {
    renameSync(p, jsonlArchivePath(p, next));
    return true;
  } catch (e) {
    try { onFail?.(e); } catch { /* never throw into an append */ }
    return false;
  }
}
