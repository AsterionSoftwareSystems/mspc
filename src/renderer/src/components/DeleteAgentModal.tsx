import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { disposeTerminal } from './terminalPool';
import { useStore, type Agent } from '@/store/store';
import { deleteAgentFlow } from './deleteAgentFlow';
import { useAppSkin } from '@/design/skin';

/**
 * t-496: the one confirm for a direct delete. It says exactly what goes: the
 * agent leaves the floor and the roster, and its hive registry entry is removed.
 * Its hive folder goes ONLY if the box is ticked; the box is off by default and
 * the path is shown. The engine config inside that folder always stays, and
 * engine transcripts are never touched. The roster is backed up first.
 */
export function DeleteAgentModal({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const deleteAgent = useStore((s) => s.deleteAgent);
  const [folder, setFolder] = useState<string | null>(null);
  const [kept, setKept] = useState<string[]>([]);
  const [alsoFolder, setAlsoFolder] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    window.cth.hiveDeletePreview(agent.id)
      .then((r) => { if (alive && r.ok) { setFolder(r.folder ?? null); setKept(r.kept ?? []); } })
      .catch(() => { /* no preview: the box stays hidden */ });
    return () => { alive = false; };
  }, [agent.id]);

  const confirm = async () => {
    setBusy(true);
    setError('');
    const r = await deleteAgentFlow(agent, { deleteFolder: alsoFolder && !!folder }, {
      killPty: (ptyId) => window.cth.killPty(ptyId),
      disposeTerminal,
      deleteRecord: (id, withFolder) => window.cth.hiveDeleteAgent(id, withFolder),
      removeFromStore: deleteAgent
    });
    setBusy(false);
    if (r.ok) { onClose(); return; }
    setError(r.stage === 'protected'
      ? t('deleteAgent.protected', { name: agent.name })
      : r.stage === 'kill'
        ? t('deleteAgent.killFailed', { name: agent.name, error: r.error })
        : t('deleteAgent.failed', { error: r.error }));
  };

  const line = { fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' } as const;
  const quiet = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' } as const;
  return (
    <div
      onClick={busy ? undefined : onClose}
      style={{
        position: 'fixed', inset: 0, background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 600
      }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ width: 500, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" title={t('deleteAgent.title', { name: agent.name.toUpperCase() })} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={line}>{t('deleteAgent.goes', { name: agent.name })}</div>
            {agent.ptyId && <div style={line}>{t('deleteAgent.stopsFirst')}</div>}
            <div style={line}>{t('deleteAgent.transcripts')}</div>
            {folder
              ? (
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer', ...line }}>
                  <input type="checkbox" checked={alsoFolder} disabled={busy} onChange={(e) => setAlsoFolder(e.target.checked)} />
                  <span>
                    {t('deleteAgent.folderLabel')}
                    <span style={{ display: 'block', fontFamily: 'var(--cth-font-mono)', fontSize: 12, color: 'var(--cth-ink-500)', wordBreak: 'break-all' }}>{folder}</span>
                    {kept.length > 0 && <span style={{ display: 'block', ...quiet }}>{t('deleteAgent.folderKeeps', { names: kept.join(', ') })}</span>}
                  </span>
                </label>
              )
              : <div style={quiet}>{t('deleteAgent.folderNone')}</div>}
            <div style={quiet}>{t('deleteAgent.backup')}</div>
            {error && <div style={{ fontSize: 12, color: 'var(--cth-coral)', wordBreak: 'break-word' }}>{error}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <PixelButton variant="secondary" size="md" onClick={onClose} disabled={busy}>{t('common.cancel')}</PixelButton>
              <PixelButton variant="destructive" size="md" onClick={() => { void confirm(); }} disabled={busy}>
                {busy ? t('deleteAgent.deleting') : t('deleteAgent.confirm', { name: agent.name })}
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
