// Floor backup/restore, stage 3 (t-477 E3) — the main-process half that WRITES an
// import's opt-in content into the hive. floorBackup.ts never touches the hive
// tree; this file touches exactly three targets and nothing else:
// agents/<id>/memory.md, board.md, and the task ledger (through hive's own
// writer, which merges and commits).
//
// The plan comes from the renderer and is untrusted: it is re-checked here with
// the import's own validators (size, secret shapes, shape, id charset). No
// directory is listed; the only file read is the target about to be replaced,
// to back it up. A target that is not a plain file (a symlink, a folder) is left
// alone. Merge never overwrites a memory or board that has content; Replace
// overwrites only after that content is written to the home's append-only backup
// folder ('wx': a backup never lands on another one). Nothing is executed.

import type { IpcMain } from 'electron';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve, sep } from 'path';
import { checkContentPayload, type FloorContentResult, type FloorTask } from '../shared/floorPackage';

export interface FloorContentDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  /** The open hive folder (<home>/hive), or null. */
  hiveRoot: () => string | null;
  /** The home's append-only backup folder (roster-backups/), or null. */
  backupDir: () => string | null;
  /** Append cards to the ledger — never over a card whose id is taken; how many landed. */
  appendTasks: (tasks: FloorTask[]) => number;
  /** Commit the hive after a memory/board write (the ledger commits on its own). */
  commit?: (message: string) => void;
}

/** A seeded memory.md or board.md is under 100 characters; this is hive.hasMemory's
 *  own line between "just the seed" and "has real content". */
export const TRIVIAL_CHARS = 200;

let backupSeq = 0;
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function applyFloorContent(d: Omit<FloorContentDeps, 'ipcMain'>, payload: unknown, mode: unknown): FloorContentResult {
  const res: FloorContentResult = { ok: false, memories: [], board: false, tasks: 0, kept: [], backups: [], problems: [] };
  if (mode !== 'merge' && mode !== 'replace') return { ...res, error: 'unknown import mode' };
  const checked = checkContentPayload(payload);
  if (!checked.ok) return { ...res, error: checked.error };
  const root = d.hiveRoot();
  if (!root) return { ...res, error: 'no hive folder is open' };
  const plan = checked.plan;
  const rootAbs = resolve(root);
  const inside = (p: string): boolean => resolve(p).startsWith(rootAbs + sep);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  /** Write one target by the rules above; true = written. */
  const put = (target: string, text: string, label: string, backupName: string): boolean => {
    if (!inside(target)) { res.problems.push(`${label}: outside the hive folder`); return false; }
    let st: ReturnType<typeof lstatSync> | null = null;
    try { st = lstatSync(target); } catch { st = null; }
    if (st && !st.isFile()) { res.problems.push(`${label}: not a plain file, left alone`); return false; }
    if (st) {
      const current = readFileSync(target, 'utf8');
      if (mode === 'merge' && current.trim().length > TRIVIAL_CHARS) { res.kept.push(label); return false; }
      if (current.length) {
        const dir = d.backupDir();
        if (!dir) { res.problems.push(`${label}: no backup folder, left alone`); return false; }
        try {
          mkdirSync(dir, { recursive: true });
          backupSeq += 1;
          const b = join(dir, `pre-restore-${backupName}-${stamp}-${backupSeq}.md`);
          writeFileSync(b, current, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
          res.backups.push(b);
        } catch (e) { res.problems.push(`${label}: backup failed (${why(e)}), left alone`); return false; }
      }
    }
    try {
      writeFileSync(target, text, st ? { encoding: 'utf8' } : { encoding: 'utf8', flag: 'wx' });
      return true;
    } catch (e) { res.problems.push(`${label}: ${why(e)}`); return false; }
  };

  for (const m of plan.memories) {
    const dir = join(root, 'agents', m.id);
    const label = `memory of ${m.id}`;
    if (!inside(dir)) { res.problems.push(`${label}: outside the hive folder`); continue; }
    try {
      mkdirSync(dir, { recursive: true });
      const st = lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) { res.problems.push(`${label}: its folder is not a plain folder, left alone`); continue; }
    } catch (e) { res.problems.push(`${label}: ${why(e)}`); continue; }
    if (put(join(dir, 'memory.md'), m.text, label, `memory-${m.id}`)) res.memories.push(m.id);
  }
  if (plan.board !== undefined) res.board = put(join(root, 'board.md'), plan.board, 'board.md', 'board');
  if (plan.tasks.length) {
    try { res.tasks = d.appendTasks(plan.tasks); } catch (e) { res.problems.push(`tasks: ${why(e)}`); }
  }
  if (res.memories.length || res.board) {
    try { d.commit?.(`hive: floor import (${res.memories.length} memories${res.board ? ', board' : ''})`); } catch { /* the files are written; a failed commit is retried by the next one */ }
  }
  return { ...res, ok: true };
}

export function registerFloorContentIpc(d: FloorContentDeps): void {
  d.ipcMain.handle('floor:applyContent', (_evt, payload: unknown, mode: unknown) => applyFloorContent(d, payload, mode));
}
