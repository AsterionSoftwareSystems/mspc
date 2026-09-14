import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { acquireTerminal, disposeTerminal } from './terminalPool';
import { useStore, type Agent } from '@/store/store';
import { buildSpawnCommand, inferAgentProvider, tokenizeCommand, type HarnessConfig } from '@/store/config';
import { roleForHiveSpawn } from '@shared/agentRole';
import { useAppSkin } from '@/design/skin';
import { recoverAgentFlow, type RecoverAction } from './recoverAgentFlow';

/**
 * t-524 stage 2: recover a stuck agent without restarting the app (Nicolás).
 * Three actions, each saying exactly what it does:
 *
 *   forced restart           stop the WHOLE process tree (main's agent:forceStop,
 *                            verified gone), then start it again with the same
 *                            settings, resuming its session if it can;
 *   change folder + restart  the same in a folder the user picks, which is saved;
 *                            resume is tried and it starts fresh if the engine
 *                            cannot find the session there;
 *   clean start              stop the tree and start a FRESH session. forceStop
 *                            already cleared any pending stop, pause and queued
 *                            steer (an old closing-time order included). Memory,
 *                            settings, folder, tasks and history stay. Queued
 *                            messages go only when the box is ticked (off).
 *
 * A folder that no longer exists preselects "change folder" and shows the old
 * path. The folder is checked BEFORE anything is stopped (recoverAgentFlow), so a
 * missing folder never turns a stuck-but-alive agent into a dead one. The god can
 * be recovered too; the modal says the floor waits while it restarts.
 */
/** t-549: Recover opened from anywhere (the ARCHIVED list's restore or voice, when the
 *  agent's folder is gone): renders the modal for the store's recoverRequest. Mounted
 *  once at the App root, so it works in Pro and Office alike. */
export function RecoverHost() {
  const agent = useStore((s) => s.recoverRequest);
  const requestRecover = useStore((s) => s.requestRecover);
  return agent ? <RecoverAgentModal agent={agent} onClose={() => requestRecover(null)} /> : null;
}

export function RecoverAgentModal({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const updateAgent = useStore((s) => s.updateAgent);
  const clearQueue = useStore((s) => s.clearQueue);
  const queued = useStore((s) => s.messageQueues[agent.id]?.length ?? 0);
  const [action, setAction] = useState<RecoverAction>('restart');
  const [newCwd, setNewCwd] = useState('');
  const [dropQueue, setDropQueue] = useState(false);
  const [cwdMissing, setCwdMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // A folder that no longer exists preselects "change folder" and shows the old path.
  useEffect(() => {
    let alive = true;
    if (!agent.cwd) { setCwdMissing(true); setAction('folder'); return; }
    window.cth.floorCwdCheck([agent.cwd])
      .then((r) => { if (alive && r[agent.cwd as string] === false) { setCwdMissing(true); setAction('folder'); } })
      .catch(() => { /* unknown: keep the default */ });
    return () => { alive = false; };
  }, [agent.cwd]);

  const pick = async () => {
    const r = await window.cth.chooseFolder();
    if (r.ok) setNewCwd(r.path);
  };

  const run = async () => {
    setBusy(true);
    setError('');
    const cfg = (await window.cth.getConfig().catch(() => null)) as HarnessConfig | null;
    // t-550 "restart and continue", the monitor button's contract: the live terminal size
    // is read before anything is replaced, and the session is checked before any stop.
    let size = { cols: 100, rows: 30 };
    if (action === 'continue' && agent.ptyId) {
      try {
        const entry = acquireTerminal(agent.ptyId);
        entry.fit.fit();
        size = { cols: entry.term.cols || 100, rows: entry.term.rows || 30 };
      } catch { /* host not sized yet: the default */ }
    }
    let sessionId: string | undefined;
    const r = await recoverAgentFlow(agent, action, { newCwd, clearQueue: dropQueue }, {
      forceStop: (ptyId) => window.cth.agentForceStop(ptyId),
      disposeTerminal,
      folderExists: async (p) => (await window.cth.floorCwdCheck([p]).catch(() => ({} as Record<string, boolean>)))[p] === true,
      setCwd: (id, cwd) => updateAgent(id, { cwd }),
      clearQueue,
      // t-550: continuing needs a recorded session (and, for Claude, its transcript).
      canContinue: async () => {
        const provider = inferAgentProvider(agent.command, agent.provider);
        const registry = await window.cth.hiveRegistry();
        sessionId = registry.agents[agent.id]?.sessionId;
        if (!sessionId) return t('recoverAgent.continueNoSession', { name: agent.name });
        if (provider === 'claude' && !(await window.cth.resolveSessionCwd(sessionId))) return t('recoverAgent.continueNoTranscript', { name: agent.name });
        return null;
      },
      respawn: async ({ cwd, resume, continue: cont }) => {
        const provider = inferAgentProvider(agent.command, agent.provider);
        // t-550: continuing rebuilds the command from the CURRENT settings, as the monitor's
        // "restart & continue" does; the other options keep the saved command.
        const command = cont && cfg
          ? buildSpawnCommand(cfg, agent.model, provider)
          : (agent.command ?? '').trim() || (cfg ? buildSpawnCommand(cfg, agent.model, provider) : '');
        if (!command) return { ok: false, error: t('agentFlow.noSavedCommand') };
        const [exe, ...args] = tokenizeCommand(command);
        const ptyId = agent.ptyId ?? `pty-${agent.id}`;
        // t-550: the replacement terminal listens BEFORE the spawn, so whatever the engine
        // shows at startup (a prompt waiting for an answer included) is on screen.
        if (cont) acquireTerminal(ptyId);
        const res = await window.cth.spawnPty({
          id: ptyId, cwd, command: exe, provider, args, cols: cont ? size.cols : 100, rows: cont ? size.rows : 30, isolate: false,
          resume, account: agent.account ?? null,
          hive: { id: agent.id, name: agent.name, provider, cwd, role: roleForHiveSpawn(agent), ...(cont ? { isGod: agent.isGod, isAssistant: agent.isAssistant } : {}) },
          ...(cont ? { resumeSessionId: sessionId, requireResume: true } : {})
        });
        // t-550: continuing that did not resume the conversation is a failure, never a fresh start.
        if (cont && res.ok && res.resumed !== true) return { ok: false, error: t('recoverAgent.continueRefused') };
        if (res.ok) {
          // t-549: an ARCHIVED agent (a restore whose folder was gone) is not on the floor
          // yet, so updateAgent would change nothing: put its card on the floor instead.
          if (!useStore.getState().agents.some((x) => x.id === agent.id)) {
            useStore.getState().addAgent({
              ...agent, ptyId, cwd, provider, archived: false, status: 'idle', action: 'starting up',
              carrying: undefined, seedPrompt: res.seedPrompt, currentStation: 'desk', worktreePath: undefined, recentTextTs: Date.now(),
              // t-550b: a continue runs the rebuilt command; save it, as the monitor does
              ...(cont ? { command: command.trim() } : {})
            });
          } else updateAgent(agent.id, {
            ptyId, cwd, provider, archived: false, status: 'idle', action: 'starting up',
            blockReason: undefined, carrying: undefined, seedPrompt: res.seedPrompt,
            terminalGeneration: (agent.terminalGeneration ?? 0) + 1,
            // t-550b: a continue runs the rebuilt command; save it, as the monitor does
            ...(cont ? { command: command.trim() } : {})
          });
        }
        return { ok: res.ok, error: res.error, resumed: res.resumed };
      }
    });
    setBusy(false);
    if (r.ok) { onClose(); return; }
    setError(r.stage === 'continue'
      ? r.error // t-550: already worded ("Nothing was stopped: …")
      : r.stage === 'folder'
      ? t('recoverAgent.folderFailed', { error: r.error })
      : r.stage === 'kill'
        ? t('recoverAgent.killFailed', { name: agent.name, count: r.survivors?.length ?? 0, pids: (r.survivors ?? []).join(', ') })
        : t('recoverAgent.spawnFailed', { error: r.error }));
  };

  const line = { fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' } as const;
  const quiet = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' } as const;
  const option = (value: RecoverAction, label: string, effect: string, extra?: React.ReactNode) => (
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: busy ? 'default' : 'pointer' }}>
      <input type="radio" name={`recover-${agent.id}`} checked={action === value} disabled={busy} onChange={() => setAction(value)} style={{ marginTop: 3 }} />
      <span style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ ...line, fontWeight: 600 }}>{label}</span>
        <span style={quiet}>{effect}</span>
        {extra}
      </span>
    </label>
  );
  return (
    <div
      onClick={busy ? undefined : onClose}
      style={{
        position: 'fixed', inset: 0, background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 600
      }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ width: 540, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" title={t('recoverAgent.title', { name: agent.name.toUpperCase() })} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={line}>{t('recoverAgent.intro')}</div>
            {agent.isGod && <div style={{ ...line, color: 'var(--cth-coral)' }}>{t('recoverAgent.godNote', { name: agent.name })}</div>}
            {option('restart', t('recoverAgent.restartLabel'), t('recoverAgent.restartEffect', { name: agent.name }))}
            {option('continue', t('recoverAgent.continueLabel'), t('recoverAgent.continueEffect', { name: agent.name }))}
            {option('folder', t('recoverAgent.folderLabel'), t('recoverAgent.folderEffect', { name: agent.name }), (
              <span style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
                {cwdMissing && <span style={{ ...quiet, color: 'var(--cth-coral)' }}>{t('recoverAgent.folderMissing', { path: agent.cwd ?? '' })}</span>}
                <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <PixelButton variant="secondary" size="sm" disabled={busy} onClick={() => { setAction('folder'); void pick(); }}>{t('recoverAgent.folderPick')}</PixelButton>
                  {newCwd && <code style={quiet}>{t('recoverAgent.folderChosen', { path: newCwd })}</code>}
                </span>
              </span>
            ))}
            {option('clean', t('recoverAgent.cleanLabel'), t('recoverAgent.cleanEffect'), queued > 0 ? (
              <label style={{ ...quiet, display: 'flex', gap: 6, alignItems: 'center', marginTop: 2 }}>
                <input type="checkbox" checked={dropQueue} disabled={busy || action !== 'clean'} onChange={(e) => setDropQueue(e.target.checked)} />
                {t('recoverAgent.clearQueueLabel', { count: queued })}
              </label>
            ) : undefined)}
            {error && <div style={{ ...line, color: 'var(--cth-coral)' }}>{error}</div>}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
              <PixelButton variant="ghost" size="sm" disabled={busy} onClick={onClose}>{t('recoverAgent.cancel')}</PixelButton>
              <PixelButton variant="primary" size="sm" disabled={busy || (action === 'folder' && !newCwd)} onClick={() => { void run(); }}>
                {busy ? t('recoverAgent.working') : t('recoverAgent.confirm', { name: agent.name })}
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
