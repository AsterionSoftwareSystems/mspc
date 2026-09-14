/**
 * t-496: delete an agent directly (Nicolás: archiving was the only way out, and
 * getting rid of an agent was too cumbersome). The renderer half:
 *
 *   1. god and the prep assistant are refused before anything runs;
 *   2. a live agent's terminal is stopped with the SAME checked kill as the
 *      theme switch (t-494): killPty resolves {ok:false} instead of throwing, so
 *      the answer decides, and a refusal deletes nothing and names the agent;
 *   3. main deletes the record (roster backup FIRST, then the registry entry,
 *      then the hive folder only when asked; main/agentDelete.ts);
 *   4. only once main says ok does the agent leave the store.
 */
import { alreadyGone } from './officeThemeSwitch';
import i18n from '@/i18n';

export interface DeletableAgent { id: string; name: string; ptyId?: string; isGod?: boolean; isAssistant?: boolean }

export interface DeleteFlowDeps {
  killPty: (ptyId: string) => Promise<{ ok: boolean; error?: string }>;
  disposeTerminal: (ptyId: string) => void;
  deleteRecord: (id: string, deleteFolder: boolean) => Promise<{ ok: boolean; error?: string; backup?: string; folderRemoved?: boolean }>;
  removeFromStore: (id: string) => void;
}

export type DeleteFlowResult =
  | { ok: true; backup?: string; folderRemoved?: boolean }
  | { ok: false; stage: 'protected' | 'kill' | 'record'; error: string };

export async function deleteAgentFlow(
  agent: DeletableAgent,
  opts: { deleteFolder: boolean },
  deps: DeleteFlowDeps
): Promise<DeleteFlowResult> {
  if (agent.isGod || agent.isAssistant) return { ok: false, stage: 'protected', error: i18n.t('agentFlow.protectedDelete') };
  if (agent.ptyId) {
    const k = await deps.killPty(agent.ptyId);
    if (!k?.ok && !alreadyGone(k?.error)) return { ok: false, stage: 'kill', error: k?.error || i18n.t('agentFlow.noAnswerTerminal') };
    deps.disposeTerminal(agent.ptyId);
  }
  let r: Awaited<ReturnType<DeleteFlowDeps['deleteRecord']>>;
  try {
    r = await deps.deleteRecord(agent.id, opts.deleteFolder);
  } catch (e) {
    return { ok: false, stage: 'record', error: e instanceof Error ? e.message : String(e) };
  }
  if (!r?.ok) return { ok: false, stage: 'record', error: r?.error || i18n.t('agentFlow.noAnswerHive') };
  deps.removeFromStore(agent.id);
  return { ok: true, backup: r.backup, folderRemoved: r.folderRemoved };
}
