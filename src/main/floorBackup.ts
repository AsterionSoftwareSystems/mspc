// Floor backup/restore — the main-process half (t-477 stage 1). The package
// rules live in shared/floorPackage.ts; this file only moves text between the
// renderer and a file the USER chose in a dialog.
//
// It never reads the hive tree (so agents/<id>/.codex/auth.json — Jim's "trap",
// an OAuth token inside the hive — cannot reach a package from here), never
// executes anything, refuses to READ a file over the size cap (checked with
// stat BEFORE reading), and refuses to WRITE a package the importer would reject
// (secret-shaped data included), as defence in depth behind the renderer's export.

import type { IpcMain } from 'electron';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { MAX_FLOOR_BYTES, findSecretShapes } from '../shared/floorPackage';

export interface FloorBackupDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  /** Save dialog for `defaultName`; resolves the chosen path or null (cancelled). */
  saveDialog: (evt: unknown, defaultName: string) => Promise<string | null>;
  /** Open dialog; resolves the chosen path or null. */
  openDialog: (evt: unknown) => Promise<string | null>;
  /** hive.ts's cwdValidity — "an ABSOLUTE path that exists as a directory". */
  cwdStatus: (cwd: string) => { valid: boolean; issue: string | null };
  /** Stage 2 (Replace): the append-only backup folder of the open home
   *  (roster-backups/), or null when no home is set. */
  backupDir?: () => string | null;
  /** Stage 2: copy roster.json into that folder now; its path, or null. */
  snapshotRoster?: (reason: string) => string | null;
}

let preRestoreSeq = 0;

export function checkPackageText(text: unknown): string | null {
  if (typeof text !== 'string') return 'not text';
  if (Buffer.byteLength(text, 'utf8') > MAX_FLOOR_BYTES) return 'package too large';
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return 'not valid JSON'; }
  const hits = findSecretShapes(parsed);
  return hits.length ? `refusing to write secret-shaped data (${hits.slice(0, 3).join(', ')})` : null;
}

export function registerFloorBackupIpc(d: FloorBackupDeps): void {
  d.ipcMain.handle('floor:saveFile', async (evt, text: unknown, defaultName: unknown) => {
    const bad = checkPackageText(text);
    if (bad) return { ok: false, error: bad };
    const name = typeof defaultName === 'string' && /^[\w.-]{1,120}$/.test(defaultName) ? defaultName : 'floor.mdfloor.json';
    const path = await d.saveDialog(evt, name);
    if (!path) return { ok: false, cancelled: true };
    writeFileSync(path, text as string, { encoding: 'utf8', mode: 0o600 });
    return { ok: true, path };
  });
  d.ipcMain.handle('floor:openFile', async (evt) => {
    const path = await d.openDialog(evt);
    if (!path) return { ok: false, cancelled: true };
    let size: number;
    try { size = statSync(path).size; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    if (size > MAX_FLOOR_BYTES) return { ok: false, error: `the file is ${size} bytes; a floor package is at most ${MAX_FLOOR_BYTES}` };
    return { ok: true, text: readFileSync(path, 'utf8'), path };
  });
  // Stage 2: a Replace writes the CURRENT floor here, and only goes on if this
  // answered ok. Same folder as the roster's own backups, which is never pruned;
  // 'wx' means a backup is never written over another one.
  d.ipcMain.handle('floor:preRestoreBackup', (_evt, text: unknown) => {
    const bad = checkPackageText(text);
    if (bad) return { ok: false, error: bad };
    const dir = d.backupDir?.() ?? null;
    if (!dir) return { ok: false, error: 'no home folder to back up into' };
    try {
      mkdirSync(dir, { recursive: true });
      preRestoreSeq += 1;
      const path = join(dir, `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}-${preRestoreSeq}.mdfloor.json`);
      writeFileSync(path, text as string, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      return { ok: true, path, rosterCopy: d.snapshotRoster?.('pre-restore') ?? null };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
  d.ipcMain.handle('floor:cwdCheck', (_evt, paths: unknown) => {
    if (!Array.isArray(paths)) return {};
    const out: Record<string, boolean> = {};
    for (const p of paths.slice(0, 1000)) if (typeof p === 'string' && p.length <= 1024) out[p] = d.cwdStatus(p).valid;
    return out;
  });
}
