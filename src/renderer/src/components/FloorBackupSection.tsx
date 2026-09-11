/**
 * Floor backup (t-477). Settings → General: two buttons and, after an import is
 * read, the remap table — stage 2 adds Merge/Replace (merge preselected) and the
 * first-run wizard's entry (FloorWizardImport). The rules — whitelist export,
 * untrusted import, merge plan, replace order — live in @shared/floorPackage; this
 * is only the surface, and both entries go through the ONE loadFloorFile below.
 *
 * Imported agents land as RESTORABLE (dormant, no terminal): nothing is spawned
 * here. An agent whose folder does not exist on this machine waits, onHold,
 * until a folder is picked; an engine that cannot be installed from here imports
 * onHold with its install command in view — it never blocks the import.
 *
 * Replace never runs without its backup: the CURRENT floor (roster + whitelisted
 * settings) is written to the home's append-only roster-backups/ first, and the
 * path is shown. That file is a normal package, so importing it with Replace puts
 * the old floor back.
 */
import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { useStore, type Agent } from '@/store/store';
import type { HarnessConfig } from '@/store/config';
import { THEMES } from '@/scene/office/themeRegistry';
import { accentByName } from '@/design/tokens';
import { appSkin } from '@/design/skin';
import { appTheme } from '@/design/theme';
import { classifyEngineAvailability } from '@shared/engineAvailability';
import {
  applyFloorMerge, buildFloorPackage, floorSettingsPatch, parseFloorPackage, planFloorMerge,
  replaceBlockers, runFloorReplace, type FloorMergeRow, type FloorPackage
} from '@shared/floorPackage';

declare const __APP_VERSION__: string;

const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-mono, monospace)', fontSize: 11, letterSpacing: '.12em',
  textTransform: 'uppercase', color: 'var(--cth-ink-500)', marginBottom: 6
};
const cell: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--cth-ink-100)', verticalAlign: 'top', fontSize: 12 };

type Profiles = ReadonlyArray<{ id: string; label: string }>;
type ConfigPatch = Parameters<typeof window.cth.updateConfig>[0];

/** The floor as it is now, as a package: the export, and the pre-restore backup. */
async function currentFloorPackage(profiles: Profiles): Promise<FloorPackage> {
  const s = useStore.getState();
  const cfg = await window.cth.getConfig().catch(() => null);
  return buildFloorPackage({
    agents: [...s.agents, ...s.restorableAgents],
    archived: s.archivedAgents,
    godId: s.agents.find((a) => a.isGod)?.id,
    appVersion: __APP_VERSION__,
    platform: window.cth.platform,
    settings: cfg as unknown as Record<string, unknown> | null,
    appearance: { appSkin: appSkin(), appTheme: appTheme() },
    profiles
  });
}

interface LoadedFloor {
  pkg: FloorPackage;
  file: string;
  /** Plan against a set of ids already on this floor (merge: all; replace: live). */
  planFor: (existingIds: ReadonlySet<string>) => FloorMergeRow[];
}

/** Pick → size-gated read (main) → parse → validate → plan. The one path both
 *  entries take. `error` undefined = the user cancelled. */
async function loadFloorFile(localAccountIds: ReadonlySet<string>): Promise<{ ok: true; loaded: LoadedFloor } | { ok: false; error?: string }> {
  const o = await window.cth.floorOpenFile();
  if (!o.ok || o.text === undefined) return { ok: false, error: o.cancelled ? undefined : (o.error ?? '') };
  const cats = {
    characters: new Set(Object.values(THEMES).flatMap((th) => (th ? Object.keys(th.cast.byName) : []))),
    accents: new Set(Object.keys(accentByName))
  };
  const p = parseFloorPackage(o.text, cats);
  if (!p.ok) return { ok: false, error: p.error };
  const hints = p.pkg.floor.agents.map((a) => a.cwdHint).filter((h): h is string => !!h);
  const [valid, tools] = await Promise.all([
    window.cth.floorCwdCheck(hints),
    window.cth.toolsStatus().catch(() => undefined)
  ]);
  const planFor = (existingIds: ReadonlySet<string>): FloorMergeRow[] => {
    const rows = planFloorMerge(p.pkg, {
      existingIds,
      cwdValid: (h) => valid[h] === true,
      engine: (prov) => {
        const e = classifyEngineAvailability(tools, prov);
        return { state: e.state, installCommand: e.installCommand };
      },
      localAccountIds
    });
    return rows;
  };
  return { ok: true, loaded: { pkg: p.pkg, file: (o.path ?? '').split(/[\\/]/).pop() ?? '', planFor } };
}

/** Ids a plan must skip. Merge: everyone on this floor. Replace: only the live
 *  ones — the dormant floor is what gets replaced. */
function floorIds(mode: 'merge' | 'replace'): Set<string> {
  const s = useStore.getState();
  return new Set((mode === 'merge' ? [...s.agents, ...s.archivedAgents, ...s.restorableAgents] : s.agents).map((a) => a.id));
}

const adds = (rows: FloorMergeRow[] | undefined): number => rows?.filter((r) => r.action === 'add').length ?? 0;

/** The remap table, shared by Settings and the wizard. */
function FloorPlanTable({ rows, remap, onPick }: {
  rows: FloorMergeRow[]; remap: Readonly<Record<string, string>>; onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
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
  return (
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
          {rows.map((r) => (
            <tr key={r.agent.id} style={{ opacity: r.action === 'skip' ? 0.55 : 1 }}>
              <td style={cell}><b>{r.agent.name}</b>{r.action === 'skip' && <div>{skipText(r)}</div>}</td>
              <td style={{ ...cell, wordBreak: 'break-all' }}>
                {r.action === 'add' && (remap[r.agent.id]
                  ? <code>{remap[r.agent.id]}</code>
                  : r.cwdValid
                    ? <><code>{r.agent.cwdHint}</code> · {t('floorBackup.folderOk')}</>
                    : <>
                        {r.agent.cwdHint && <code>{r.agent.cwdHint}</code>} {t('floorBackup.folderMissing')}{' '}
                        <PixelButton variant="ghost" size="sm" onClick={() => onPick(r.agent.id)}>{t('floorBackup.pickFolder')}</PixelButton>
                      </>)}
              </td>
              <td style={cell}>{r.action === 'add' && engineText(r)}</td>
              <td style={cell}>{r.action === 'add' && accountText(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FloorBackupSection({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  const [msg, setMsg] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ loaded: LoadedFloor; rows: FloorMergeRow[] } | null>(null);
  const [remap, setRemap] = useState<Record<string, string>>({});
  // D2: merge is preselected; replace is one deliberate click away.
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [busy, setBusy] = useState(false);
  const profiles = config.claudeProfiles ?? [];

  const exportFloor = async () => {
    const pkg = await currentFloorPackage(profiles);
    const r = await window.cth.floorSaveFile(JSON.stringify(pkg, null, 2), `floor-${new Date().toISOString().slice(0, 10)}.mdfloor.json`);
    if (r.ok) setMsg(t('floorBackup.exported', { path: r.path ?? '' }));
    else if (!r.cancelled) setMsg(t('floorBackup.exportFailed', { error: r.error ?? '' }));
  };

  const importFloor = async () => {
    setMsg(null); setPlan(null); setRemap({}); setMode('merge');
    const r = await loadFloorFile(new Set(profiles.map((pr) => pr.id)));
    if (!r.ok) {
      if (r.error !== undefined) setMsg(t('floorBackup.importFailed', { error: r.error }));
      return;
    }
    const rows = r.loaded.planFor(floorIds('merge'));
    if (!adds(rows) && !adds(r.loaded.planFor(floorIds('replace'))) && !r.loaded.pkg.settings) {
      setMsg(t('floorBackup.nothing'));
      return;
    }
    setPlan({ loaded: r.loaded, rows });
  };

  const switchMode = (next: 'merge' | 'replace') => {
    if (!plan) return;
    setMode(next);
    setPlan({ ...plan, rows: plan.loaded.planFor(floorIds(next)) });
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

  const confirmReplace = async () => {
    if (!plan || busy) return;
    const blockers = replaceBlockers(useStore.getState().agents);
    if (blockers.length) { setMsg(t('floorBackup.replaceBlocked', { names: blockers.join(', ') })); return; }
    setBusy(true);
    const before = await currentFloorPackage(profiles);
    const records = applyFloorMerge(plan.rows, remap);
    const patch = floorSettingsPatch(plan.loaded.pkg);
    const r = await runFloorReplace({
      // FIRST, and awaited: nothing below runs unless this answered ok.
      backup: () => window.cth.floorPreRestoreBackup(JSON.stringify(before, null, 2)),
      apply: async () => {
        if (Object.keys(patch).length) await window.cth.updateConfig(patch as ConfigPatch);
        useStore.getState().replaceRestorableAgents(records as unknown as Agent[]);
      }
    });
    setBusy(false); setPlan(null); setRemap({}); setMode('merge');
    setMsg(r.ok
      ? t('floorBackup.replaced', { count: records.length, path: r.backupPath })
      : t('floorBackup.replaceFailed', { error: r.backupPath ? `${r.error} — ${r.backupPath}` : r.error }));
  };

  const settingsCount = Object.keys(plan?.loaded.pkg.settings ?? {}).length;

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
            {t('floorBackup.planTitle', { count: plan.rows.length, file: plan.loaded.file })}
          </div>
          <div role="radiogroup" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8, fontSize: 12 }}>
            {(['merge', 'replace'] as const).map((m) => (
              <label key={m} style={{ display: 'flex', gap: 6, alignItems: 'baseline', cursor: 'pointer' }}>
                <input type="radio" name="floor-import-mode" checked={mode === m} onChange={() => switchMode(m)} />
                <span>{m === 'merge' ? t('floorBackup.modeMerge') : t('floorBackup.modeReplace')}</span>
              </label>
            ))}
            {settingsCount > 0 && <div style={{ color: 'var(--cth-ink-500)' }}>{t('floorBackup.settingsInFile', { count: settingsCount })}</div>}
          </div>
          <FloorPlanTable rows={plan.rows} remap={remap} onPick={(id) => { void pickFolder(id); }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            {mode === 'merge'
              ? <PixelButton variant="primary" size="sm" onClick={confirm}>{t('floorBackup.confirm', { count: adds(plan.rows) })}</PixelButton>
              : <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => { void confirmReplace(); }}>{t('floorBackup.confirmReplace', { count: adds(plan.rows) })}</PixelButton>}
            <PixelButton variant="ghost" size="sm" onClick={() => { setPlan(null); setRemap({}); setMode('merge'); }}>{t('floorBackup.cancel')}</PixelButton>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── the first-run wizard's entry (home step) ────────────────────────────────

/** A package read on the wizard's home step, waiting for Finish. */
export interface WizardFloorImport {
  pkg: FloorPackage;
  file: string;
  rows: FloorMergeRow[];
  remap: Record<string, string>;
}

/** "Import a floor…" on the wizard's home step: the same loadFloorFile → plan as
 *  Settings. It only READS; the wizard applies it on Finish (applyWizardFloorImport),
 *  after config — and with it the home folder — has been written. */
export function FloorWizardImport({ value, onChange }: {
  value: WizardFloorImport | null;
  onChange: (next: WizardFloorImport | null) => void;
}) {
  const { t } = useTranslation();
  const [err, setErr] = useState<string | null>(null);
  const pick = async () => {
    setErr(null);
    // No accounts exist on a first run, so every account shows as not on this machine.
    const r = await loadFloorFile(new Set());
    if (!r.ok) {
      if (r.error !== undefined) setErr(t('floorBackup.importFailed', { error: r.error }));
      return;
    }
    onChange({ pkg: r.loaded.pkg, file: r.loaded.file, rows: r.loaded.planFor(floorIds('merge')), remap: {} });
  };
  const pickFolder = async (id: string) => {
    const r = await window.cth.chooseFolder();
    if (r.ok && value) onChange({ ...value, remap: { ...value.remap, [id]: r.path } });
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('floorBackup.wizardImportDesc')}</div>
      {!value
        ? <div><PixelButton variant="secondary" size="sm" onClick={() => { void pick(); }}>{t('floorBackup.wizardImport')}</PixelButton></div>
        : <>
            <div style={{ fontSize: 12.5 }}>{t('floorBackup.wizardLoaded', { count: adds(value.rows), file: value.file })}</div>
            <FloorPlanTable rows={value.rows} remap={value.remap} onPick={(id) => { void pickFolder(id); }} />
            <div><PixelButton variant="ghost" size="sm" onClick={() => onChange(null)}>{t('floorBackup.wizardClear')}</PixelButton></div>
          </>}
      {err && <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', wordBreak: 'break-word' }}>{err}</div>}
    </div>
  );
}

/** The wizard's Finish, for an imported floor: the package's settings go in the
 *  same config write as the wizard's own answers (which win). */
export function wizardFloorSettings(v: WizardFloorImport | null): Record<string, unknown> {
  return v ? floorSettingsPatch(v.pkg) : {};
}

/** …and after that write, the agents land dormant, exactly as a Settings merge. */
export function applyWizardFloorImport(v: WizardFloorImport): string[] {
  const records = applyFloorMerge(v.rows, v.remap);
  return useStore.getState().importRestorableAgents(records as unknown as Agent[]);
}
