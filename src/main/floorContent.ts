// Floor backup/restore, stage 3 (t-477 E3) — the main-process half that WRITES an
// import's opt-in content into the hive, and (E3 fix) READS memory.md / board.md for
// an export. floorBackup.ts never touches the hive tree; this file touches exactly
// three targets and nothing else: agents/<id>/memory.md, board.md, and the task
// ledger (through hive's own writer, which merges and commits).
//
// The plan comes from the renderer and is untrusted: it is re-checked here with
// the import's own validators (size, secret shapes, shape, id charset). No
// directory is listed. Every read and write of a target goes through readPlain /
// writePlain: opened with O_NOFOLLOW (the open itself refuses a symlink, so there is
// no check-then-use gap) and used only if it is a plain file. Merge never overwrites
// a memory or board that holds anything but its seed; Replace overwrites only after
// that content is written to the home's append-only backup folder ('wx': a backup
// never lands on another one). Nothing is executed.
//
// E3 fix (Oscar's review): the export read through hive.memory()/board(), which
// follow a symlink, so a memory.md linked to the agent's own .codex/auth.json put
// its tokens in the package. The export now reads through readFloorExportContent,
// which refuses the WHOLE export on a link, a non-plain file or a real path outside
// the hive. hive.memory()/board() are unchanged for every other caller.

import type { IpcMain } from 'electron';
import { closeSync, constants as FS, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { join } from 'path';
import { AGENT_ID_RE, FLOOR_ERRORS_NS, checkContentPayload, type FloorContentResult, type FloorTask } from '../shared/floorPackage';
import { codedText } from '../shared/codedError';
import { mainT } from './i18n';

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

/** The seeds hive.ts writes: board.md in ensureHive and memory.md in
 *  ensureAgent ("# Memory — <name> (<id>)" + this tail). A target that
 *  is empty or byte-equal to its seed holds nothing real; ANYTHING else does, however
 *  short. The old "200 characters or fewer is trivial" line let a merge overwrite a
 *  75-character hand-written board. */
export const BOARD_SEED = '# Hive board\n\n_Shared plans live here. The god agent is the scribe._\n';
export const MEMORY_SEED_TAIL = '\n\n_Append durable facts, decisions, and context below._\n';

export function holdsNothingReal(text: string, of: { board: true } | { memoryOf: string }): boolean {
  if (!text.trim()) return true;
  if ('board' in of) return text === BOARD_SEED;
  const head = '# Memory — ';
  const tail = ` (${of.memoryOf})${MEMORY_SEED_TAIL}`;
  if (!text.startsWith(head) || !text.endsWith(tail)) return false;
  const name = text.slice(head.length, text.length - tail.length);
  return name.length > 0 && !name.includes('\n');
}

const NOFOLLOW = FS.O_NOFOLLOW ?? 0;
const NONBLOCK = FS.O_NONBLOCK ?? 0;

type Plain = { kind: 'none' } | { kind: 'refused' } | { kind: 'file'; text: string };
/** Read p only if it is a plain file, never through a symlink. */
function readPlain(p: string): Plain {
  let fd: number;
  try { fd = openSync(p, FS.O_RDONLY | NOFOLLOW | NONBLOCK); } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'none' } : { kind: 'refused' };
  }
  try { return fstatSync(fd).isFile() ? { kind: 'file', text: readFileSync(fd, 'utf8') } : { kind: 'refused' }; } finally { closeSync(fd); }
}
/** Write p as a plain file, never through a symlink. create: it must not exist yet
 *  (the 'wx' of before); otherwise the plain file that is there is truncated. */
function writePlain(p: string, text: string, create: boolean): void {
  // O_CREAT is required on both branches: Windows' open()/CreateFile translation throws EINVAL
  // for bare O_TRUNC without O_CREAT, even though that's ordinary POSIX usage for overwriting an
  // existing file. O_CREAT is a no-op here regardless -- the caller already confirmed via lstat
  // whether the target exists (t-2155).
  const fd = openSync(p, FS.O_CREAT | (create ? FS.O_EXCL : FS.O_TRUNC) | FS.O_WRONLY | NOFOLLOW | NONBLOCK, 0o666);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a plain file');
    writeFileSync(fd, text, 'utf8');
  } finally { closeSync(fd); }
}
const errCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

let backupSeq = 0;
const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What an export read: memory.md per id and board.md, or why the export is refused. */
export type FloorExportRead = { ok: true; memories: Array<{ id: string; text: string }>; board?: string } | { ok: false; error: string };

/** Export side (E3 fix): memory.md of each id and board.md, read for a floor export.
 *  A target whose real path is not exactly where the hive keeps it (a link anywhere
 *  below the root), or that is not a plain file, refuses the WHOLE export, never a
 *  silent skip. A missing file is simply not exported. */
export function readFloorExportContent(d: Pick<FloorContentDeps, 'hiveRoot'>, ids: unknown, parts: unknown): FloorExportRead {
  const root = d.hiveRoot();
  if (!root) return { ok: false, error: 'no hive folder is open' };
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { return { ok: false, error: 'no hive folder is open' }; }
  const want = parts && typeof parts === 'object' ? parts as { memories?: unknown; board?: unknown } : {};
  const list = want.memories === true ? ids : [];
  if (!Array.isArray(list) || list.length > 5000) return { ok: false, error: 'not a list of agent ids' };
  const refused: string[] = [];
  const one = (rel: string[]): string | undefined => {
    const p = join(realRoot, ...rel);
    let real: string;
    try { real = realpathSync(p); } catch (e) {
      if (errCode(e) !== 'ENOENT') refused.push(rel.join('/'));
      return undefined;
    }
    if (real !== p) { refused.push(rel.join('/')); return undefined; }
    const got = readPlain(p);
    if (got.kind === 'refused') refused.push(rel.join('/'));
    return got.kind === 'file' ? got.text : undefined;
  };
  const memories: Array<{ id: string; text: string }> = [];
  for (const id of new Set(list as unknown[])) {
    if (typeof id !== 'string' || !AGENT_ID_RE.test(id) || id.includes('..')) return { ok: false, error: 'not a list of agent ids' };
    const text = one(['agents', id, 'memory.md']);
    if (text !== undefined) memories.push({ id, text });
  }
  const board = want.board === true ? one(['board.md']) : undefined;
  if (refused.length) return { ok: false, error: `refusing to export ${refused.join(', ')}: a link, not a plain file, or outside the hive folder` };
  return { ok: true, memories, ...(board !== undefined ? { board } : {}) };
}

export function applyFloorContent(d: Omit<FloorContentDeps, 'ipcMain'>, payload: unknown, mode: unknown): FloorContentResult {
  const res: FloorContentResult = { ok: false, memories: [], board: false, tasks: 0, kept: [], backups: [], problems: [] };
  if (mode !== 'merge' && mode !== 'replace') return { ...res, error: 'unknown import mode' };
  const checked = checkContentPayload(payload);
  if (!checked.ok) return { ...res, error: codedText(mainT, FLOOR_ERRORS_NS, checked.error) }; // t-590 S11
  const root = d.hiveRoot();
  if (!root) return { ...res, error: 'no hive folder is open' };
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { return { ...res, error: 'no hive folder is open' }; }
  const plan = checked.plan;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  /** Write one target by the rules above; true = written. */
  const put = (target: string, text: string, label: string, backupName: string, seed: { board: true } | { memoryOf: string }): boolean => {
    let st: ReturnType<typeof lstatSync> | null = null;
    try { st = lstatSync(target); } catch { st = null; }
    if (st && !st.isFile()) { res.problems.push(`${label}: not a plain file, left alone`); return false; }
    if (st) {
      const cur = readPlain(target);
      if (cur.kind !== 'file') { res.problems.push(`${label}: not a plain file, left alone`); return false; }
      const current = cur.text;
      if (mode === 'merge' && !holdsNothingReal(current, seed)) { res.kept.push(label); return false; }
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
      writePlain(target, text, !st);
      return true;
    } catch (e) { res.problems.push(`${label}: ${why(e)}`); return false; }
  };

  // The hive's own agents/ must BE <real root>/agents: a link there would carry
  // every memory below it out of the hive, which a lexical path check cannot see.
  const agentsDir = join(root, 'agents');
  const agentsHome = (): boolean => {
    try { return realpathSync(agentsDir) === join(realRoot, 'agents'); } catch (e) {
      if (errCode(e) !== 'ENOENT') return false;
      try { lstatSync(agentsDir); return false; } catch { return true; } // a dangling link is not "not there"
    }
  };
  const agentsOk = plan.memories.length ? agentsHome() : true;
  for (const m of plan.memories) {
    const dir = join(root, 'agents', m.id);
    const label = `memory of ${m.id}`;
    if (!agentsOk) { res.problems.push(`${label}: the hive's agents folder is a link, left alone`); continue; }
    try {
      mkdirSync(dir, { recursive: true });
      const st = lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) { res.problems.push(`${label}: its folder is not a plain folder, left alone`); continue; }
    } catch (e) { res.problems.push(`${label}: ${why(e)}`); continue; }
    if (put(join(dir, 'memory.md'), m.text, label, `memory-${m.id}`, { memoryOf: m.id })) res.memories.push(m.id);
  }
  if (plan.board !== undefined) res.board = put(join(root, 'board.md'), plan.board, 'board.md', 'board', { board: true });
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
  d.ipcMain.handle('floor:readContent', (_evt, ids: unknown, parts: unknown) => readFloorExportContent(d, ids, parts));
}
