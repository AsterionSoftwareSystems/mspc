/**
 * Settings → General: floor backup, stage 1 (t-477). Two buttons and, after an
 * import is read, the remap table. The rules — whitelist export, untrusted
 * import, merge plan — live in @shared/floorPackage; this is only the surface.
 *
 * Imported agents land as RESTORABLE (dormant, no terminal): nothing is spawned
 * here. An agent whose folder does not exist on this machine waits, onHold,
 * until a folder is picked; an engine that cannot be installed from here imports
 * onHold with its install command in view — it never blocks the import.
 */
import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { useStore, type Agent } from '@/store/store';
import type { HarnessConfig } from '@/store/config';
import { THEMES } from '@/scene/office/themeRegistry';
import { accentByName } from '@/design/tokens';
import { classifyEngineAvailability } from '@shared/engineAvailability';
import {
  applyFloorMerge, buildFloorPackage, parseFloorPackage, planFloorMerge, type FloorMergeRow
} from '@shared/floorPackage';

declare const __APP_VERSION__: string;

const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-mono, monospace)', fontSize: 11, letterSpacing: '.12em',
  textTransform: 'uppercase', color: 'var(--cth-ink-500)', marginBottom: 6
};
const cell: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--cth-ink-100)', verticalAlign: 'top', fontSize: 12 };

export function FloorBackupSection({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  const [msg, setMsg] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ rows: FloorMergeRow[]; file: string } | null>(null);
  const [remap, setRemap] = useState<Record<string, string>>({});
  const profiles = config.claudeProfiles ?? [];

  const exportFloor = async () => {
    const s = useStore.getState();
    const pkg = buildFloorPackage({
      agents: [...s.agents, ...s.restorableAgents],
      archived: s.archivedAgents,
      godId: s.agents.find((a) => a.isGod)?.id,
      appVersion: __APP_VERSION__,
      platform: window.cth.platform,
      profiles
    });
    const r = await window.cth.floorSaveFile(JSON.stringify(pkg, null, 2), `floor-${new Date().toISOString().slice(0, 10)}.mdfloor.json`);
    if (r.ok) setMsg(t('floorBackup.exported', { path: r.path ?? '' }));
    else if (!r.cancelled) setMsg(t('floorBackup.exportFailed', { error: r.error ?? '' }));
  };

  const importFloor = async () => {
    setMsg(null); setPlan(null); setRemap({});
    const o = await window.cth.floorOpenFile();
    if (!o.ok || o.text === undefined) {
      if (!o.cancelled) setMsg(t('floorBackup.importFailed', { error: o.error ?? '' }));
      return;
    }
    const cats = {
      characters: new Set(Object.values(THEMES).flatMap((th) => (th ? Object.keys(th.cast.byName) : []))),
      accents: new Set(Object.keys(accentByName))
    };
    const p = parseFloorPackage(o.text, cats);
    if (!p.ok) { setMsg(t('floorBackup.importFailed', { error: p.error })); return; }
    const hints = p.pkg.floor.agents.map((a) => a.cwdHint).filter((h): h is string => !!h);
    const [valid, tools] = await Promise.all([
      window.cth.floorCwdCheck(hints),
      window.cth.toolsStatus().catch(() => undefined)
    ]);
    const s = useStore.getState();
    const rows = planFloorMerge(p.pkg, {
      existingIds: new Set([...s.agents, ...s.archivedAgents, ...s.restorableAgents].map((a) => a.id)),
      cwdValid: (h) => valid[h] === true,
      engine: (prov) => {
        const e = classifyEngineAvailability(tools, prov);
        return { state: e.state, installCommand: e.installCommand };
      },
      localAccountIds: new Set(profiles.map((pr) => pr.id))
    });
    if (!rows.some((r) => r.action === 'add')) { setMsg(t('floorBackup.nothing')); return; }
    setPlan({ rows, file: (o.path ?? '').split(/[\\/]/).pop() ?? '' });
  };

  const pickFolder = async (id: string) => {
    const r = await window.cth.chooseFolder();
    if (r.ok) setRemap((m) => ({ ...m, [id]: r.path }));
  };

  const confirm = () => {
    if (!plan) return;
    const records = applyFloorMerge(plan.rows, remap);
    // Validated against this app's cast/accent/engine catalogs by parseFloorPackage.
    const added = useStore.getState().importRestorableAgents(records as unknown as Agent[]);
    setPlan(null); setRemap({});
    setMsg(t('floorBackup.done', { count: added.length }));
  };

  const skipText = (r: FloorMergeRow): string =>
    r.skipReason === 'god' ? t('floorBackup.skipGod')
      : r.skipReason === 'assistant' ? t('floorBackup.skipAssistant') : t('floorBackup.skipExists');
  const engineText = (r: FloorMergeRow): string =>
    r.engine === 'installed' ? t('floorBackup.engineInstalled')
      : r.engine === 'installs-on-first-run' ? t('floorBackup.engineFirstRun')
        : r.engine === 'not-installable' ? t('floorBackup.engineManual', { command: r.installCommand ?? '' })
          : t('floorBackup.engineUnknown');
  const accountText = (r: FloorMergeRow): string =>
    r.account === 'none' ? t('floorBackup.accountNone')
      : r.account === 'matched' ? t('floorBackup.accountMatched', { label: r.agent.account?.label ?? '' })
        : t('floorBackup.accountUnknown', { label: r.agent.account?.label ?? '' });
  const adds = plan?.rows.filter((r) => r.action === 'add').length ?? 0;

  return (
    <div>
      <div style={headStyle}>{t('floorBackup.title')}</div>
      <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--cth-ink-700)', marginBottom: 8 }}>{t('floorBackup.desc')}</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <PixelButton variant="secondary" size="sm" onClick={() => { void exportFloor(); }}>{t('floorBackup.exportBtn')}</PixelButton>
        <PixelButton variant="secondary" size="sm" onClick={() => { void importFloor(); }}>{t('floorBackup.importBtn')}</PixelButton>
      </div>
      {msg && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--cth-ink-700)', wordBreak: 'break-word' }}>{msg}</div>}
      {plan && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--cth-ink-900)', marginBottom: 6 }}>
            {t('floorBackup.planTitle', { count: plan.rows.length, file: plan.file })}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead>
                <tr>
                  {(['colAgent', 'colFolder', 'colEngine', 'colAccount'] as const).map((k) => (
                    <th key={k} style={{ ...cell, textAlign: 'left', color: 'var(--cth-ink-500)', fontWeight: 400 }}>{t(`floorBackup.${k}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {plan.rows.map((r) => (
                  <tr key={r.agent.id} style={{ opacity: r.action === 'skip' ? 0.55 : 1 }}>
                    <td style={cell}><b>{r.agent.name}</b>{r.action === 'skip' && <div>{skipText(r)}</div>}</td>
                    <td style={{ ...cell, wordBreak: 'break-all' }}>
                      {r.action === 'add' && (remap[r.agent.id]
                        ? <code>{remap[r.agent.id]}</code>
                        : r.cwdValid
                          ? <><code>{r.agent.cwdHint}</code> · {t('floorBackup.folderOk')}</>
                          : <>
                              {r.agent.cwdHint && <code>{r.agent.cwdHint}</code>} {t('floorBackup.folderMissing')}{' '}
                              <PixelButton variant="ghost" size="sm" onClick={() => { void pickFolder(r.agent.id); }}>{t('floorBackup.pickFolder')}</PixelButton>
                            </>)}
                    </td>
                    <td style={cell}>{r.action === 'add' && engineText(r)}</td>
                    <td style={cell}>{r.action === 'add' && accountText(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <PixelButton variant="primary" size="sm" onClick={confirm}>{t('floorBackup.confirm', { count: adds })}</PixelButton>
            <PixelButton variant="ghost" size="sm" onClick={() => { setPlan(null); setRemap({}); }}>{t('floorBackup.cancel')}</PixelButton>
          </div>
        </div>
      )}
    </div>
  );
}
