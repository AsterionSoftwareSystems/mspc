/**
 * t-496: the main half of a direct agent delete (the renderer half is
 * components/deleteAgentFlow.ts, which stops a live terminal first).
 *
 * ORDER, and every step refuses before the next one runs:
 *   1. the id must be a safe folder name (the floor package's rule: AGENT_ID_RE,
 *      so no '/', no leading dot, and no '..');
 *   2. god and the prep assistant are never deletable;
 *   3. when the folder is to go, it must be a plain folder exactly at
 *      <hive>/agents/<id> (not a symlink, not anywhere else), checked BEFORE
 *      anything is removed;
 *   4. the roster is backed up (RosterStore.backupNow). No backup, no delete;
 *   5. the registry entry is removed;
 *   6. only then, and only when asked, the folder's contents go.
 *
 * WHAT IS NEVER TOUCHED: anything outside that one folder, and inside it the
 * engine config homes. `.codex` is the agent's own CODEX_HOME, holding its
 * rollouts and their index, and another agent's resume may be pointed at it
 * (findCodexHomeForSession); `.claude` holds its skills. Those stay, and the
 * folder itself stays with them. Account profiles live elsewhere and are not
 * reachable from here.
 */
import { lstatSync, readdirSync, rmSync, rmdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AGENT_ID_RE } from '../shared/floorPackage';

/** Engine config homes inside an agent folder: never deleted. */
export const KEEP_IN_AGENT_FOLDER: readonly string[] = ['.codex', '.claude'];

export interface AgentDeleteDeps {
  hiveRoot: () => string | null;
  registry: () => { godId: string | null; agents: Record<string, { isGod?: boolean; isAssistant?: boolean }> };
  removeRegistryEntry: (id: string) => void;
  backupNow: (reason: string) => string | null;
}

export interface DeletePreview { ok: boolean; folder?: string | null; kept?: string[]; error?: string }
export interface DeleteResult { ok: boolean; backup?: string; folderRemoved?: boolean; kept?: string[]; error?: string }

export function isSafeAgentId(id: unknown): id is string {
  return typeof id === 'string' && AGENT_ID_RE.test(id) && !id.includes('..');
}

/** <root>/agents/<id>, or null when the id would land anywhere else. */
export function agentFolderPath(root: string, id: string): string | null {
  if (!isSafeAgentId(id)) return null;
  const base = resolve(root, 'agents');
  const dir = resolve(base, id);
  return dirname(dir) === base ? dir : null;
}

function folderKind(dir: string): 'plain' | 'absent' | 'not-plain' {
  let st;
  try { st = lstatSync(dir); } catch { return 'absent'; }
  return st.isDirectory() && !st.isSymbolicLink() ? 'plain' : 'not-plain';
}

function refusal(d: AgentDeleteDeps, id: unknown): string | null {
  if (!isSafeAgentId(id)) return 'not a safe agent id';
  if (!d.hiveRoot()) return 'hive disabled (no harnessHome)';
  const reg = d.registry();
  const entry = reg.agents[id];
  if (reg.godId === id || entry?.isGod || entry?.isAssistant) return 'the orchestrator and the prep assistant cannot be deleted';
  return null;
}

/** What a delete would take: the folder (null when there is none) and the
 *  engine config homes inside it that stay. Removes nothing. */
export function previewAgentDelete(d: AgentDeleteDeps, id: unknown): DeletePreview {
  const bad = refusal(d, id);
  if (bad) return { ok: false, error: bad };
  const dir = agentFolderPath(d.hiveRoot()!, id as string);
  if (!dir || folderKind(dir) !== 'plain') return { ok: true, folder: null, kept: [] };
  const names = readdirSync(dir);
  return { ok: true, folder: dir, kept: KEEP_IN_AGENT_FOLDER.filter((k) => names.includes(k)) };
}

export function deleteAgentRecord(d: AgentDeleteDeps, id: unknown, deleteFolder: boolean): DeleteResult {
  const bad = refusal(d, id);
  if (bad) return { ok: false, error: bad };
  const safeId = id as string;

  // Settle the folder BEFORE anything is removed, so a refusal leaves it all as it was.
  let dir: string | null = null;
  if (deleteFolder) {
    dir = agentFolderPath(d.hiveRoot()!, safeId);
    const kind = dir ? folderKind(dir) : 'not-plain';
    if (kind === 'not-plain') return { ok: false, error: 'the agent folder is not a plain folder inside agents/, so nothing was deleted' };
    if (kind === 'absent') dir = null;
  }

  const backup = d.backupNow('delete-agent');
  if (!backup) return { ok: false, error: 'the roster could not be backed up, so nothing was deleted' };

  d.removeRegistryEntry(safeId);
  if (!dir) return { ok: true, backup, folderRemoved: false, kept: [] };

  const kept: string[] = [];
  for (const name of readdirSync(dir)) {
    if (KEEP_IN_AGENT_FOLDER.includes(name)) { kept.push(name); continue; }
    // fs.rm never follows a symlink: a link inside the folder goes, its target stays.
    rmSync(join(dir, name), { recursive: true, force: true });
  }
  if (kept.length === 0) rmdirSync(dir);
  return { ok: true, backup, folderRemoved: true, kept };
}
