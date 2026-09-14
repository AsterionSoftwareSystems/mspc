// t-549: bring an ARCHIVED agent back with its ORIGINAL folder, model and command,
// through the same path as any spawn: spawnPty({ hive }) → spawnAgentCore →
// hive.ensureAgent, which writes archived:false and disconnected:false. A folder that
// is gone (or was never set) spawns nothing: the caller opens Recover with "change
// folder" preselected. One path for the Command Center's ARCHIVED list and for voice.

import type { Agent } from '@/store/store';
import { buildSpawnCommand, inferAgentProvider, tokenizeCommand, type HarnessConfig } from '@/store/config';
import { roleForHiveSpawn } from '@shared/agentRole';
import i18n from '@/i18n';

export type RestoreArchivedResult =
  | { ok: true; agent: Agent }
  | { ok: false; folderMissing: true }
  | { ok: false; error: string };

export interface RestoreArchivedDeps {
  /** floor:cwdCheck for one folder: true = there, false = gone, undefined = not answered. */
  folderExists: (cwd: string) => Promise<boolean | undefined>;
  spawnPty: Window['cth']['spawnPty'];
  /** Rebuilds a spawn command for an entry saved before `command` existed. */
  config: HarnessConfig | null;
  /** The store's addAgent: it also drops the id from archivedAgents. */
  addAgent: (agent: Agent) => void;
}

export async function restoreArchivedAgent(a: Agent, d: RestoreArchivedDeps): Promise<RestoreArchivedResult> {
  if (!a.cwd || (await d.folderExists(a.cwd).catch(() => undefined)) === false) return { ok: false, folderMissing: true };
  const provider = inferAgentProvider(a.command, a.provider);
  const command = (a.command ?? '').trim() || (d.config ? buildSpawnCommand(d.config, a.model, provider) : '');
  if (!command) return { ok: false, error: i18n.t('agentFlow.noSavedCommand') };
  const [exe, ...args] = tokenizeCommand(command);
  const ptyId = a.ptyId ?? `pty-${a.id}`;
  const res = await d.spawnPty({
    id: ptyId,
    cwd: a.cwd,
    command: exe,
    provider,
    args,
    cols: 100,
    rows: 30,
    // An archived agent's worktree was torn down when its tab closed: its own folder.
    isolate: false,
    // Continue its recorded CLI session, as the team restore does.
    resume: true,
    account: a.account ?? null,
    hive: { id: a.id, name: a.name, provider, cwd: a.cwd, role: roleForHiveSpawn(a) }
  });
  if (!res.ok) return { ok: false, error: res.error ?? i18n.t('agentFlow.spawnFailed') };
  const agent: Agent = {
    ...a,
    provider,
    ptyId,
    archived: false,
    status: 'idle',
    action: 'starting up',
    worktreePath: undefined,
    seedPrompt: res.seedPrompt,
    carrying: undefined,
    currentStation: 'desk',
    recentTextTs: Date.now()
  };
  d.addAgent(agent);
  return { ok: true, agent };
}

/** The live wiring (window.cth + the store's actions), shared by the ARCHIVED list's
 *  restore button and voice "unarchive": a folder that is gone opens Recover. */
export async function restoreArchivedLive(
  a: Agent,
  deps: { addAgent: (agent: Agent) => void; requestRecover: (agent: Agent) => void }
): Promise<RestoreArchivedResult> {
  const config = (await window.cth.getConfig().catch(() => null)) as HarnessConfig | null;
  const r = await restoreArchivedAgent(a, {
    folderExists: async (p) => (await window.cth.floorCwdCheck([p]).catch(() => ({} as Record<string, boolean>)))[p],
    spawnPty: (opts) => window.cth.spawnPty(opts),
    config,
    addAgent: deps.addAgent
  });
  if (!r.ok && 'folderMissing' in r) deps.requestRecover(a);
  return r;
}
