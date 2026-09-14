/**
 * t-524 stage 2: recover a stuck agent without restarting the app (Nicolás).
 * One pure flow for the three actions of the Recover modal, tested like
 * deleteAgentFlow:
 *
 *   restart  forced restart: stop the agent's WHOLE process tree (main's
 *            agent:forceStop, verified gone), then respawn with the same
 *            config, resuming its session if possible, else fresh.
 *   folder   change folder and restart: the same, in a new folder, which is
 *            saved first. Resume is tried; Claude keeps a session under its
 *            ORIGINAL folder, so it may start fresh instead, and the result
 *            says which.
 *   clean    clean start: stop the tree, then a FRESH session (no resume).
 *            Runtime state goes (the pty, a stuck status, a halt or pause, which
 *            forceStop clears); memory, config, folder, tasks and history stay.
 *            Queued messages go only when asked (off by default).
 *
 * Two rules: the folder is checked BEFORE anything is stopped, so a missing
 * folder never turns a stuck-but-alive agent into a dead one; and nothing is
 * respawned unless the stop is verified. Survivors stop the flow and are named.
 */
import i18n from '@/i18n';

export type RecoverAction = 'restart' | 'folder' | 'clean' | 'continue';

export interface RecoverableAgent { id: string; name: string; ptyId?: string; cwd?: string }

export interface RecoverDeps {
  forceStop: (ptyId: string) => Promise<{ ok: boolean; error?: string; survivors?: number[] }>;
  disposeTerminal: (ptyId: string) => void;
  folderExists: (cwd: string) => Promise<boolean>;
  /** Saves the agent's folder (the store persists cwd to the roster; the
   *  respawn's hive metadata rewrites the registry entry). */
  setCwd: (agentId: string, cwd: string) => void;
  clearQueue: (agentId: string) => void;
  /** t-550 "restart and continue": why the session cannot be continued (null = it can).
   *  Checked BEFORE anything is stopped; without it, continuing is refused. */
  canContinue?: () => Promise<string | null>;
  respawn: (opts: { cwd: string; resume: boolean; continue?: boolean }) => Promise<{ ok: boolean; error?: string; resumed?: boolean }>;
}

export type RecoverResult =
  | { ok: true; resumed: boolean; cwd: string }
  | { ok: false; stage: 'folder' | 'continue' | 'kill' | 'spawn'; error: string; survivors?: number[] };

export async function recoverAgentFlow(
  agent: RecoverableAgent,
  action: RecoverAction,
  opts: { newCwd?: string; clearQueue?: boolean },
  deps: RecoverDeps
): Promise<RecoverResult> {
  const cwd = action === 'folder' ? (opts.newCwd ?? '').trim() : (agent.cwd ?? '');
  if (!cwd) return { ok: false, stage: 'folder', error: i18n.t('agentFlow.noFolder') };
  // BEFORE any stop: a respawn into a missing folder would leave the agent dead.
  if (!(await deps.folderExists(cwd))) return { ok: false, stage: 'folder', error: i18n.t('agentFlow.folderNotFound', { path: cwd }) };
  // t-550: continuing is only worth a stop if there is a conversation to continue.
  if (action === 'continue') {
    const why = deps.canContinue ? await deps.canContinue() : i18n.t('agentFlow.cannotCheckSession');
    if (why) return { ok: false, stage: 'continue', error: why };
  }
  if (agent.ptyId) {
    const stopped = await deps.forceStop(agent.ptyId);
    if (!stopped?.ok) {
      return { ok: false, stage: 'kill', error: stopped?.error || i18n.t('agentFlow.couldNotStop'), survivors: stopped?.survivors };
    }
    deps.disposeTerminal(agent.ptyId);
  }
  // The new folder is saved BEFORE the respawn. It was verified above, so a failed
  // respawn keeps it and a retry starts there (Kelly, review of a26a945).
  if (action === 'folder' && cwd !== agent.cwd) deps.setCwd(agent.id, cwd);
  if (action === 'clean' && opts.clearQueue === true) deps.clearQueue(agent.id);
  const r = await deps.respawn({ cwd, resume: action !== 'clean', continue: action === 'continue' });
  if (!r?.ok) return { ok: false, stage: 'spawn', error: r?.error || i18n.t('agentFlow.spawnFailed') };
  return { ok: true, resumed: r.resumed === true, cwd };
}
