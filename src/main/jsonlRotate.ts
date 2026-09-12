/**
 * t-530: size-based rotation for the hive's two append-only logs, `log.jsonl`
 * and `cost-ledger.jsonl`.
 *
 * NUMBERED ARCHIVES, NEVER PRUNED (god's decision, option (A), 2026-09-12).
 * When the active file reaches the size, it is renamed to `<file>.<n+1>` and the
 * next append starts a fresh one. `.1` is the OLDEST archive, the highest number
 * the newest, and the active file is newer than all of them. Nothing is ever
 * deleted or overwritten: the cost ledger is the sole durable cost store, so an
 * archive that replaced an older one would delete spend history. Pruning or
 * compressing archives is a separate decision for Nicolás.
 *
 * Readers follow the chain: CostLedgerTotals folds every archive oldest first,
 * then the active file, and logTail tops up from the newest archive.
 */

import { existsSync, renameSync, statSync } from 'fs';

/** The active file rolls over once it holds this many bytes. */
export const JSONL_ROTATE_BYTES = 50 * 1024 * 1024;

export function jsonlArchivePath(p: string, n: number): string {
  return `${p}.${n}`;
}

/** How many archives `p` has: `.1` … `.n`, contiguous from 1. */
export function jsonlArchiveCount(p: string): number {
  let n = 0;
  while (existsSync(jsonlArchivePath(p, n + 1))) n++;
  return n;
}

/** Roll `p` into the next numbered archive once it holds `maxBytes`. Call it
 *  BEFORE an append, so the archive always ends on a whole line. The target is
 *  the first number past a contiguous run, so it never exists and no archive is
 *  overwritten. Best-effort: a failed rename leaves the file where it was and the
 *  append goes on into it. */
export function rotateJsonlIfLarge(p: string, maxBytes = JSONL_ROTATE_BYTES): boolean {
  let size: number;
  try { size = statSync(p).size; } catch { return false; }
  if (size < maxBytes) return false;
  try {
    renameSync(p, jsonlArchivePath(p, jsonlArchiveCount(p) + 1));
    return true;
  } catch {
    return false;
  }
}
