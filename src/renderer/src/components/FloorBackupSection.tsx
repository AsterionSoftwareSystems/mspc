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
 *
 * Stage 3: memories, board and tasks can ride along — three boxes on each side,
 * all OFF by default (D1). The export reads exactly those files through the hive's
 * own readers; the import writes them through main's floor:applyContent, which keeps
 * (merge) or backs up first (replace) whatever already has content.
 */
import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { ProEffectNote } from './ProEffectNote';
import { useStore, type Agent } from '@/store/store';
import type { HarnessConfig } from '@/store/config';
import { THEMES } from '@/scene/office/themeRegistry';
import { accentByName } from '@/design/tokens';
import { appSkin } from '@/design/skin';
import { appTheme } from '@/design/theme';
import { classifyEngineAvailability } from '@shared/engineAvailability';
import {
  applyFloorMerge, buildFloorPackage, floorSettingsPatch, parseFloorPackage, planFloorMerge,
  replaceBlockers, runFloorReplace, type FloorMergeRow, type FloorPackage,
  contentParts, pickFloorContent, planFloorContent, type FloorContent, type FloorContentPart, type FloorContentResult,
  FLOOR_ERRORS_NS
} from '@shared/floorPackage';
import { codedText, type CodedT } from '@shared/codedError';

declare const __APP_VERSION__: string;

const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-mono, monospace)', fontSize: 11, letterSpacing: '.12em',
  textTransform: 'uppercase', color: 'var(--cth-ink-500)', marginBottom: 6
};
const cell: CSSProperties = { padding: '4px 8px', borderTop: '1px solid var(--cth-ink-100)', verticalAlign: 'top', fontSize: 12 };

type Profiles = ReadonlyArray<{ id: string; label: string }>;
type ConfigPatch = Parameters<typeof window.cth.updateConfig>[0];

/** The floor as it is now, as a package: the export, and the pre-restore backup. */
async function currentFloorPackage(profiles: Profiles, content?: FloorContent): Promise<FloorPackage> {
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
    content,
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
async function loadFloorFile(localAccountIds: ReadonlySet<string>, t: CodedT): Promise<{ ok: true; loaded: LoadedFloor } | { ok: false; error?: string }> {
  const o = await window.cth.floorOpenFile();
  if (!o.ok || o.text === undefined) return { ok: false, error: o.cancelled ? undefined : (o.error ?? '') };
  const cats = {
    characters: new Set(Object.values(THEMES).flatMap((th) => (th ? Object.keys(th.cast.byName) : []))),
    accents: new Set(Object.keys(accentByName))
  };
  const p = parseFloorPackage(o.text, cats);
  if (!p.ok) return { ok: false, error: codedText(t, FLOOR_ERRORS_NS, p.error) }; // t-590 S11: a code, rendered here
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

// ─── stage 3: the opt-in content ─────────────────────────────────────────────

const NO_PARTS: Record<FloorContentPart, boolean> = { memories: false, board: false, tasks: false };
const anyPart = (p: Record<FloorContentPart, boolean>): boolean => p.memories || p.board || p.tasks;

/** Export: read ONLY the ticked parts — memory.md of each agent in the package and
 *  board.md through main's floor:readContent (t-477 E3 fix: it refuses the WHOLE
 *  export on a symlink, a non-plain file or a path outside the hive; the hive's
 *  general readers follow links), tasks.json through the hive's reader (every card
 *  then goes through the whitelist). Never a folder. */
async function readFloorContent(parts: Record<FloorContentPart, boolean>, ids: string[]): Promise<ReturnType<typeof pickFloorContent> | { error: string }> {
  const [files, tasks] = await Promise.all([
    parts.memories || parts.board
      ? window.cth.floorReadContent(ids, { memories: parts.memories, board: parts.board }).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
      : undefined,
    parts.tasks ? window.cth.hiveTasks().catch(() => undefined) : undefined
  ]);
  if (files && !files.ok) return { error: files.error };
  return pickFloorContent({ memories: parts.memories ? files?.memories : undefined, board: parts.board ? files?.board : undefined, tasks }, new Set(ids));
}

/** Import, after the agents: plan (only the ticked parts, memories only for the
 *  agents this import added, cards under new ids) → main writes it. null = nothing to do. */
async function applyImportedContent(pkg: FloorPackage, use: Record<FloorContentPart, boolean>, importedIds: ReadonlySet<string>, mode: 'merge' | 'replace'): Promise<FloorContentResult | null> {
  if (!anyPart(use) || !pkg.content) return null;
  const ledger = await window.cth.hiveTasks().catch(() => null) as { tasks?: Array<{ id?: unknown }> } | null;
  const existingTaskIds = new Set((Array.isArray(ledger?.tasks) ? ledger.tasks : []).map((c) => String(c?.id)));
  const plan = planFloorContent(pkg, { use, importedIds, existingTaskIds, stamp: new Date().toISOString().replace(/\D/g, '').slice(0, 14) });
  if (!plan.memories.length && plan.board === undefined && !plan.tasks.length) return null;
  return window.cth.floorApplyContent(plan, mode);
}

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
  // Stage 3 (D1): each content part is its own opt-in, all OFF by default — on the
  // export, and again on the import (a file that carries memories brings none unticked).
  const [include, setInclude] = useState<Record<FloorContentPart, boolean>>(NO_PARTS);
  const [use, setUse] = useState<Record<FloorContentPart, boolean>>(NO_PARTS);
  const profiles = config.claudeProfiles ?? [];

  const contentMsg = (r: FloorContentResult | null): string => {
    if (!r) return '';
    if (!r.ok) return ` ${t('floorBackup.contentFailed', { error: r.error ?? '' })}`;
    let out = ` ${t('floorBackup.contentApplied', { memories: r.memories.length, tasks: r.tasks, boards: r.board ? 1 : 0 })}`;
    if (r.kept.length) out += ` ${t('floorBackup.contentKept', { list: r.kept.join(', ') })}`;
    if (r.backups.length) out += ` ${t('floorBackup.contentBackups', { list: r.backups.join(', ') })}`;
    if (r.problems.length) out += ` ${t('floorBackup.contentFailed', { error: r.problems.join('; ') })}`;
    return out;
  };

  const exportFloor = async () => {
    let content: FloorContent | undefined;
    if (anyPart(include)) {
      const s = useStore.getState();
      const picked = await readFloorContent(include, [...s.agents, ...s.restorableAgents, ...s.archivedAgents].map((a) => a.id));
      if ('error' in picked) {
        setMsg(t('floorBackup.exportFailed', { error: picked.error }));
        return;
      }
      if (picked.tooBig.length) {
        setMsg(t('floorBackup.exportFailed', { error: t('floorBackup.contentTooBig', { parts: picked.tooBig.map((x) => codedText(t, FLOOR_ERRORS_NS, x)).join(', ') }) }));
        return;
      }
      content = picked.content;
    }
    const pkg = await currentFloorPackage(profiles, content);
    const r = await window.cth.floorSaveFile(JSON.stringify(pkg, null, 2), `floor-${new Date().toISOString().slice(0, 10)}.mdfloor.json`);
    if (r.ok) setMsg(t('floorBackup.exported', { path: r.path ?? '' }));
    else if (!r.cancelled) setMsg(t('floorBackup.exportFailed', { error: r.error ?? '' }));
  };

  const importFloor = async () => {
    setMsg(null); setPlan(null); setRemap({}); setMode('merge'); setUse(NO_PARTS);
    const r = await loadFloorFile(new Set(profiles.map((pr) => pr.id)), t);
    if (!r.ok) {
      if (r.error !== undefined) setMsg(t('floorBackup.importFailed', { error: r.error }));
      return;
    }
    const rows = r.loaded.planFor(floorIds('merge'));
    if (!adds(rows) && !adds(r.loaded.planFor(floorIds('replace'))) && !r.loaded.pkg.settings && !r.loaded.pkg.content) {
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

  const confirm = async () => {
    if (!plan) return;
    const records = applyFloorMerge(plan.rows, remap);
    // Validated against this app's cast/accent/engine catalogs by parseFloorPackage.
    const added = useStore.getState().importRestorableAgents(records as unknown as Agent[]);
    // Stage 3, after the agents: memories only for the ones just added.
    const content = await applyImportedContent(plan.loaded.pkg, use, new Set(added), 'merge');
    setPlan(null); setRemap({}); setUse(NO_PARTS);
    setMsg(t('floorBackup.done', { count: added.length }) + contentMsg(content));
  };

  const confirmReplace = async () => {
    if (!plan || busy) return;
    const blockers = replaceBlockers(useStore.getState().agents);
    if (blockers.length) { setMsg(t('floorBackup.replaceBlocked', { names: blockers.join(', ') })); return; }
    setBusy(true);
    const before = await currentFloorPackage(profiles);
    const records = applyFloorMerge(plan.rows, remap);
    const patch = floorSettingsPatch(plan.loaded.pkg);
    let content: FloorContentResult | null = null;
    const r = await runFloorReplace({
      // FIRST, and awaited: nothing below runs unless this answered ok.
      backup: () => window.cth.floorPreRestoreBackup(JSON.stringify(before, null, 2)),
      apply: async () => {
        if (Object.keys(patch).length) await window.cth.updateConfig(patch as ConfigPatch);
        useStore.getState().replaceRestorableAgents(records as unknown as Agent[]);
        // Stage 3, after the floor's backup and the agents: main backs up any
        // memory/board it overwrites before writing it.
        content = await applyImportedContent(plan.loaded.pkg, use, new Set(records.map((a) => a.id)), 'replace');
      }
    });
    setBusy(false); setPlan(null); setRemap({}); setMode('merge'); setUse(NO_PARTS);
    setMsg(r.ok
      ? t('floorBackup.replaced', { count: records.length, path: r.backupPath }) + contentMsg(content)
      : t('floorBackup.replaceFailed', { error: r.backupPath ? `${codedText(t, FLOOR_ERRORS_NS, r.error)} — ${r.backupPath}` : codedText(t, FLOOR_ERRORS_NS, r.error) }));
  };

  const settingsCount = Object.keys(plan?.loaded.pkg.settings ?? {}).length;
  const inFile = contentParts(plan?.loaded.pkg.content);

  return (
    <div>
      <div style={headStyle}>{t('floorBackup.title')}</div>
      <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--cth-ink-700)', marginBottom: 8 }}>{t('floorBackup.desc')}</div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'baseline', fontSize: 12, marginBottom: 8 }}>
        <span style={{ color: 'var(--cth-ink-500)' }}>{t('floorBackup.includeLabel')}</span>
        {([['memories', t('floorBackup.includeMemories')], ['board', t('floorBackup.includeBoard')], ['tasks', t('floorBackup.includeTasks')]] as const).map(([k, label]) => (
          <label key={k} style={{ display: 'flex', gap: 4, alignItems: 'baseline', cursor: 'pointer' }}>
            <input type="checkbox" checked={include[k]} onChange={(e) => setInclude({ ...include, [k]: e.target.checked })} />
            <span>{label}</span>
          </label>
        ))}
      </div>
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
            {inFile.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
                <span style={{ color: 'var(--cth-ink-500)' }}>{t('floorBackup.contentInFile')}</span>
                {inFile.map((k) => (
                  <label key={k} style={{ display: 'flex', gap: 6, alignItems: 'baseline', cursor: 'pointer' }}>
                    <input type="checkbox" checked={use[k]} onChange={(e) => setUse({ ...use, [k]: e.target.checked })} />
                    <span>{k === 'memories' ? t('floorBackup.useMemories', { count: plan.loaded.pkg.content?.memories?.length ?? 0 })
                      : k === 'board' ? t('floorBackup.useBoard')
                        : t('floorBackup.useTasks', { count: plan.loaded.pkg.content?.tasks?.length ?? 0 })}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <FloorPlanTable rows={plan.rows} remap={remap} onPick={(id) => { void pickFolder(id); }} />
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            {mode === 'merge'
              ? <PixelButton variant="primary" size="sm" onClick={() => { void confirm(); }}>{t('floorBackup.confirm', { count: adds(plan.rows) })}</PixelButton>
              : <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => { void confirmReplace(); }}>{t('floorBackup.confirmReplace', { count: adds(plan.rows) })}</PixelButton>}
            <PixelButton variant="ghost" size="sm" onClick={() => { setPlan(null); setRemap({}); setMode('merge'); setUse(NO_PARTS); }}>{t('floorBackup.cancel')}</PixelButton>
          </div>
          {/* t-521: runFloorReplace returns before apply() when the backup is not written. */}
          {mode === 'replace' && <ProEffectNote style={{ marginTop: 6 }}>{t('floorBackup.replaceEffect')}</ProEffectNote>}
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
    const r = await loadFloorFile(new Set(), t);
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
