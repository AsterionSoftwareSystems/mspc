/**
 * SKILLS — what the coding agents here can already do, and 1,200 more they could.
 *
 * Two modes behind one toggle rather than two tabs: "installed" answers "why did
 * my agent just do that?", "browse" answers "what else is out there?", and they
 * share the same search box because the user's question is usually just a word.
 *
 * Nothing here installs anything. A skill is instructions that run inside an
 * agent holding the user's tools and keys, so adding one is a decision, not a
 * click — the catalog links out and the user chooses.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { SpritePortrait } from './SpritePortrait';
import { useStore } from '@/store/store';
import { useAppSkin } from '@/design/skin';
import { inferAgentProvider } from '@shared/agentProvider';
import { skillHolders, skillKey } from '@shared/skillHolders';
import { OFFICIAL_SKILLS, DOCUMENT_SKILLS } from '@shared/officialSkills';
import type { LocalSkill, CatalogSkill } from '../../../preload';
import type { OnDemandAppView } from '../../../preload';
import type { CuratedSkillView } from '../../../preload';
import { curatedShelfState, shelfVisible, type CuratedReply } from './curatedShelf';

/** Binary units, the same reading the catalog's diskBytes uses and the same the disk reports, so "30 GB" on
 *  screen is the "30GB" upstream wrote rather than a figure 7% away from it. */
function humanSize(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : Number(v.toFixed(1))} ${u[i]}`;
}

type Mode = 'installed' | 'browse';

const PROVIDER_LABEL: Record<LocalSkill['provider'], string> = {
  claude: 'Claude Code',
  opencode: 'OpenCode',
  codex: 'Codex'
};

/** t-616: each official/document skill's one-line description in the UI
 *  language, by id — same pattern as McpDefaultsSettings' MCP_DESCRIPTION_KEYS.
 *  officialSkills.ts keeps the English (it is the fallback, and the "Learn
 *  more" target's own words); an id not listed here would show it verbatim. */
const SKILL_DESCRIPTION_KEYS: Record<string, string> = {
  'skill-creator': 'skillsTab.officialDescriptions.skillCreator',
  'mcp-builder': 'skillsTab.officialDescriptions.mcpBuilder',
  'frontend-design': 'skillsTab.officialDescriptions.frontendDesign',
  'webapp-testing': 'skillsTab.officialDescriptions.webappTesting',
  'doc-coauthoring': 'skillsTab.officialDescriptions.docCoauthoring',
  'canvas-design': 'skillsTab.officialDescriptions.canvasDesign',
  'algorithmic-art': 'skillsTab.officialDescriptions.algorithmicArt',
  'brand-guidelines': 'skillsTab.officialDescriptions.brandGuidelines',
  'claude-api': 'skillsTab.officialDescriptions.claudeApi',
  'academy-guide': 'skillsTab.officialDescriptions.academyGuide',
  'discernment-nudge': 'skillsTab.officialDescriptions.discernmentNudge',
  'internal-comms': 'skillsTab.officialDescriptions.internalComms',
  'slack-gif-creator': 'skillsTab.officialDescriptions.slackGifCreator',
  'theme-factory': 'skillsTab.officialDescriptions.themeFactory',
  'web-artifacts-builder': 'skillsTab.officialDescriptions.webArtifactsBuilder',
  'docx-anthropic': 'skillsTab.documentDescriptions.docxAnthropic',
  'docx-manipulation': 'skillsTab.documentDescriptions.docxManipulation',
  'pdf-anthropic': 'skillsTab.documentDescriptions.pdfAnthropic',
  'pdf-extraction': 'skillsTab.documentDescriptions.pdfExtraction',
  'pptx-anthropic': 'skillsTab.documentDescriptions.pptxAnthropic',
  'pptx-manipulation': 'skillsTab.documentDescriptions.pptxManipulation',
  'xlsx-anthropic': 'skillsTab.documentDescriptions.xlsxAnthropic',
  'xlsx-manipulation': 'skillsTab.documentDescriptions.xlsxManipulation'
};

/** t-616: DocumentSkillEntry.note is an id (e.g. 'extractionOnly'), not prose —
 *  looked up here rather than built by string concatenation. */
const SKILL_NOTE_KEYS: Record<string, string> = {
  extractionOnly: 'skillsTab.noteExtractionOnly'
};

function Chip({ text, tone = 'quiet' }: { text: string; tone?: 'quiet' | 'accent' }) {
  return (
    <span style={{
      fontSize: 10, fontFamily: 'var(--cth-font-display)', letterSpacing: 0.4,
      padding: '2px 6px', flexShrink: 0, textTransform: 'uppercase',
      color: 'var(--cth-ink-900)',
      background: tone === 'accent' ? 'var(--cth-mint-light)' : 'var(--cth-cream-200)',
      boxShadow: `inset 0 0 0 1px ${tone === 'accent' ? 'var(--cth-mint)' : 'var(--cth-ink-300)'}`
    }}>{text}</span>
  );
}

export function SkillsTab({ agentCwd }: { agentCwd?: string }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('installed');
  const [query, setQuery] = useState('');
  const [local, setLocal] = useState<LocalSkill[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogSkill[] | null>(null);
  // t-769: the curated third-party skills that ship inside the app, and the switch the spawn path honours.
  const [curatedSkills, setCuratedSkills] = useState<CuratedSkillView[]>([]);
  const [curatedError, setCuratedError] = useState(false);
  // t-774: what main said went wrong, when it said anything. Separate from the flag so a
  // failure with no reason of its own still gets the general message.
  const [curatedReason, setCuratedReason] = useState('');
  // t-774 (5), Kelly's t-769 gate: this READ was `if (r.ok) set...` and nothing else. A
  // catalog that will not validate returns `{ ok: false }`, which left the list empty —
  // and the shelf is drawn behind `length > 0`, so the whole section vanished with no
  // word. A build that ships no curated skills and a build whose catalog was refused
  // looked identical. Both failure shapes now reach the same message the WRITE already
  // shows, and the shelf is drawn when there is a failure to report even with no rows.
  useEffect(() => {
    let alive = true;
    const apply = (reply: CuratedReply | null): void => {
      if (!alive) return;
      const shelf = curatedShelfState(reply, []);
      setCuratedSkills(shelf.skills);
      setCuratedError(shelf.failed);
      setCuratedReason(shelf.reason);
    };
    window.cth.skillsCuratedSkills().then(apply, () => apply(null));
    return () => { alive = false; };
  }, []);
  // The list is replaced with what main PERSISTED, never with a locally flipped copy: if the write did not
  // happen, the switch must go back, not sit there claiming a state the next spawn will contradict.
  const toggleCurated = async (id: string, enabled: boolean): Promise<void> => {
    // Both ways this can fail have to reach the same visible message: a refusal that came back as a value, and
    // a bridge that rejected outright (main threw, or it is gone). The click discards this promise, so an
    // uncaught rejection here is a switch that silently does nothing — which is the one outcome a consent
    // control must never have. The rows are left exactly as they were, because nothing was saved.
    try {
      const r = await window.cth.skillsSetCuratedEnabled(id, enabled);
      if (r.ok) { setCuratedSkills(r.skills); setCuratedError(false); } else { setCuratedError(true); }
    } catch {
      setCuratedError(true);
    }
  };
  // t-762 B6: apps this product pins but never installs. Read once; there is nothing here to press.
  const [onDemandApps, setOnDemandApps] = useState<OnDemandAppView[]>([]);
  useEffect(() => {
    void window.cth.skillsOnDemandApps().then((r) => { if (r.ok) setOnDemandApps(r.apps); });
  }, []);
  const [catalogMeta, setCatalogMeta] = useState<{ stale: boolean; error?: string; fetchedAt: number } | null>(null);
  const [owner, setOwner] = useState<string>('all');
  const [category, setCategory] = useState<string>('all');
  const [busy, setBusy] = useState(false);
  /** Per-row action state, keyed by catalog url / local path. Keeps one row's
   *  spinner or error from being mistaken for the whole tab failing. */
  const [action, setAction] = useState<Record<string, { busy?: boolean; error?: string; done?: string }>>({});
  /** Uninstall is destructive, so it is two clicks: the first arms this, the
   *  second does it. No modal — the row itself becomes the confirmation. */
  const [confirming, setConfirming] = useState<string | null>(null);
  // t-535 (Pro only, 0.5.2 sec-08): the installed skills as a grid of cards with
  // "who has what", behind a Grid | List switch. List is the rows below,
  // unchanged. Office never scans, never switches: the list, as before.
  const pro = useAppSkin() === 'professional';
  const agents = useStore((s) => s.agents);
  const [installedView, setInstalledView] = useState<'grid' | 'list'>('grid');
  const [holders, setHolders] = useState<Map<string, string[]>>(() => new Map());
  // Keyed on what the join reads (id, cwd, provider), so a status tick on the
  // roster does not re-scan the disk.
  const rosterKey = agents.map((a) => `${a.id}\t${a.cwd}\t${inferAgentProvider(a.command, a.provider)}`).join('\n');
  const holderAgents = useMemo(() => (rosterKey
    ? rosterKey.split('\n').map((l) => { const [id, cwd, provider] = l.split('\t'); return { id, cwd, provider }; })
    : []), [rosterKey]);
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const loadHolders = useCallback(async () => {
    if (!pro) return;
    try {
      const scans = await window.cth.skillsPerCwd([...new Set(holderAgents.map((a) => a.cwd).filter(Boolean))]);
      setHolders(skillHolders(holderAgents, scans));
    } catch { setHolders(new Map()); }
  }, [pro, holderAgents]);
  useEffect(() => { void loadHolders(); }, [loadHolders]);

  const loadLocal = useCallback(async () => {
    try { setLocal(await window.cth.skillsLocal(agentCwd)); } catch { setLocal([]); }
  }, [agentCwd]);

  const loadCatalog = useCallback(async (force = false) => {
    setBusy(true);
    try {
      const res = await window.cth.skillsCatalog(force);
      setCatalog(res.skills);
      setCatalogMeta({ stale: res.stale, error: res.error, fetchedAt: res.fetchedAt });
    } catch {
      setCatalog([]);
      setCatalogMeta({ stale: true, error: t('skillsTab.catalogUnreachable'), fetchedAt: 0 });
    } finally { setBusy(false); }
  }, [t]);

  useEffect(() => { void loadLocal(); }, [loadLocal]);
  // The catalog is fetched only when the user actually opens Browse — no network
  // call for someone who just wanted to see what is installed.
  useEffect(() => { if (mode === 'browse' && catalog === null) void loadCatalog(); }, [mode, catalog, loadCatalog]);

  const q = query.trim().toLowerCase();

  const shownLocal = useMemo(() => {
    const list = local ?? [];
    if (!q) return list;
    return list.filter((s) =>
      s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
  }, [local, q]);

  const owners = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of catalog ?? []) counts.set(s.owner, (counts.get(s.owner) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [catalog]);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of catalog ?? []) counts.set(s.category, (counts.get(s.category) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [catalog]);

  const shownCatalog = useMemo(() => {
    let list = catalog ?? [];
    if (owner !== 'all') list = list.filter((s) => s.owner === owner);
    if (category !== 'all') list = list.filter((s) => s.category === category);
    if (q) {
      list = list.filter((s) =>
        s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
    }
    // Bounded render: 1,200 rows in a DOM list makes the panel janky, and nobody
    // scrolls past a few hundred. The count below always states the real total.
    return list.slice(0, 300);
  }, [catalog, owner, category, q]);

  const totalMatching = useMemo(() => {
    let list = catalog ?? [];
    if (owner !== 'all') list = list.filter((s) => s.owner === owner);
    if (category !== 'all') list = list.filter((s) => s.category === category);
    if (!q) return list.length;
    return list.filter((s) =>
      s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)).length;
  }, [catalog, owner, category, q]);

  const install = async (c: CatalogSkill) => {
    setAction((a) => ({ ...a, [c.url]: { busy: true } }));
    try {
      const res = await window.cth.skillsInstall(c.url, c.name);
      if (res.ok) {
        setAction((a) => ({ ...a, [c.url]: { done: t('skillsTab.installed') } }));
        void loadLocal(); // the installed pane must reflect it immediately
      } else {
        setAction((a) => ({ ...a, [c.url]: { error: res.error } }));
      }
    } catch (e) {
      setAction((a) => ({ ...a, [c.url]: { error: e instanceof Error ? e.message : t('skillsTab.installFailed') } }));
    }
  };

  const uninstall = async (sk: LocalSkill) => {
    setConfirming(null);
    setAction((a) => ({ ...a, [sk.path]: { busy: true } }));
    try {
      const res = await window.cth.skillsUninstall(sk.path);
      if (res.ok) { setAction((a) => { const n = { ...a }; delete n[sk.path]; return n; }); void loadLocal(); }
      else setAction((a) => ({ ...a, [sk.path]: { error: res.error ?? t('skillsTab.removeFailed') } }));
    } catch (e) {
      setAction((a) => ({ ...a, [sk.path]: { error: e instanceof Error ? e.message : t('skillsTab.uninstallFailed') } }));
    }
  };

  const actionBtn = (kind: 'primary' | 'quiet' | 'danger'): React.CSSProperties => ({
    padding: '3px 9px 2px', border: 'none', cursor: 'pointer', flexShrink: 0,
    fontFamily: 'var(--cth-font-ui)', fontSize: 11,
    color: 'var(--cth-ink-900)',
    background:
      kind === 'primary' ? 'var(--cth-mint-light)'
      : kind === 'danger' ? 'var(--cth-coral-light)'
      : 'var(--cth-cream-200)',
    boxShadow: `inset 0 0 0 1px ${
      kind === 'primary' ? 'var(--cth-mint)' : kind === 'danger' ? 'var(--cth-coral)' : 'var(--cth-ink-300)'
    }`
  });

  const tabBtn = (m: Mode, label: string): React.CSSProperties => ({
    padding: '4px 10px 3px', border: 'none', cursor: 'pointer',
    fontFamily: 'var(--cth-font-ui)', fontSize: 12,
    background: mode === m ? 'var(--cth-lemon-light)' : 'var(--cth-cream-200)',
    boxShadow: `inset 0 0 0 1px ${mode === m ? 'var(--cth-lemon)' : 'var(--cth-ink-300)'}`,
    color: 'var(--cth-ink-900)'
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      {/* Controls */}
      <div style={{
        flexShrink: 0, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap',
        padding: 10, borderBottom: '1px solid var(--cth-ink-300)'
      }}>
        <button onClick={() => setMode('installed')} className="cth-hoverable" style={tabBtn('installed', t('skillsTab.installed'))}>
          {t('skillsTab.installed')}{local ? ` (${local.length})` : ''}
        </button>
        <button onClick={() => setMode('browse')} className="cth-hoverable" style={tabBtn('browse', t('skillsTab.browse'))}>
          {t('skillsTab.browse')}{catalog ? ` (${catalog.length})` : ''}
        </button>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={mode === 'installed' ? t('skillsTab.searchInstalled') : t('skillsTab.searchCatalog')}
          style={{
            flex: 1, minWidth: 140, padding: '4px 8px',
            background: 'var(--cth-paper-100)', color: 'var(--cth-ink-900)',
            border: 'none', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            fontFamily: 'var(--cth-font-ui)', fontSize: 12
          }}
        />
        {mode === 'browse' && (
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            title={t('skillsTab.categoryTitle')}
            style={{
              padding: '4px 6px', maxWidth: 210,
              background: 'var(--cth-paper-100)', color: 'var(--cth-ink-900)',
              border: 'none', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              fontFamily: 'var(--cth-font-ui)', fontSize: 12
            }}
          >
            <option value="all">{t('skillsTab.allCategories')}</option>
            {categories.map(([c, n]) => <option key={c} value={c}>{c} ({n})</option>)}
          </select>
        )}
        {mode === 'browse' && (
          <select
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            style={{
              padding: '4px 6px', maxWidth: 190,
              background: 'var(--cth-paper-100)', color: 'var(--cth-ink-900)',
              border: 'none', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              fontFamily: 'var(--cth-font-ui)', fontSize: 12
            }}
          >
            <option value="all">{t('skillsTab.allPublishers')}</option>
            {owners.map(([o, n]) => <option key={o} value={o}>{o} ({n})</option>)}
          </select>
        )}
        <PixelButton
          variant="ghost"
          size="sm"
          onClick={() => (mode === 'installed' ? void loadLocal() : void loadCatalog(true))}
          disabled={busy}
        >{busy ? t('skillsTab.loading') : t('skillsTab.refresh')}</PixelButton>
      </div>

      {/* Body */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 10 }}>
        {mode === 'installed' ? (
          local === null ? <Muted>{t('skillsTab.scanning')}</Muted>
          : shownLocal.length === 0 ? (
            <Muted>
              {local.length === 0
                ? t('skillsTab.noSkillsInstalled')
                : t('skillsTab.nothingMatches')}
            </Muted>
          ) : (
            <>
            {/* t-535 (Pro only): "Skills on this machine N", the Grid | List switch,
                and the grid. Each card: name, badges, description, who has it,
                Open folder (the SAME skills:reveal the list uses). */}
            {pro && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <span style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)' }}>
                  {t('skillsTab.onThisMachine')}
                </span>
                <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{local.length}</span>
                <div role="tablist" aria-label={t('skillsTab.viewLabel')} style={{ marginLeft: 'auto', display: 'flex', gap: 2 }}>
                  {(['grid', 'list'] as const).map((v) => (
                    <button
                      key={v}
                      role="tab"
                      aria-selected={installedView === v}
                      onClick={() => setInstalledView(v)}
                      className="cth-hoverable"
                      style={{
                        padding: '3px 10px', border: 'none', cursor: 'pointer', fontSize: 12,
                        fontFamily: 'var(--cth-font-ui)', color: 'var(--cth-ink-900)',
                        fontWeight: installedView === v ? 700 : 400,
                        background: installedView === v ? 'var(--cth-chip-active)' : 'var(--cth-chip-inactive)',
                        boxShadow: installedView === v ? 'inset 0 0 0 1px var(--cth-ink-700)' : 'none'
                      }}
                    >{v === 'grid' ? t('skillsTab.viewGrid') : t('skillsTab.viewList')}</button>
                  ))}
                </div>
              </div>
            )}
            {pro && installedView === 'grid' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
                {shownLocal.map((s) => {
                  const ids = holders.get(skillKey(s)) ?? [];
                  const shown = ids.slice(0, 8);
                  return (
                    <div key={s.id + s.path} style={{
                      display: 'flex', flexDirection: 'column', gap: 6, padding: 12, minHeight: 140,
                      background: 'var(--cth-surface-card)', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)',
                      borderRadius: 'var(--cth-radius-md)'
                    }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{
                          flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)'
                        }}>{s.name}</span>
                        <Chip text={t('skillsTab.badgeSkill')} tone="accent" />
                        <Chip text={PROVIDER_LABEL[s.provider]} />
                        <Chip text={s.scope === 'bundled' ? t('skillsTab.shipsWithApp') : t('skillsTab.thisMachine')} />
                      </div>
                      {s.description && (
                        <div style={{
                          fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45,
                          display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden'
                        }}>{s.description}</div>
                      )}
                      <div style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('skillsTab.foundOnMachine')}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 'auto' }}>
                        {shown.map((id) => {
                          const a = agentById.get(id);
                          return a ? (
                            <span key={id} role="img" aria-label={a.name} title={a.name} style={{
                              width: 24, height: 24, flexShrink: 0, overflow: 'hidden',
                              display: 'inline-flex', alignItems: 'flex-end', justifyContent: 'center',
                              background: `var(--cth-${a.accent}-light)`, boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
                            }}><SpritePortrait character={a.character} scale={1} /></span>
                          ) : null;
                        })}
                        {ids.length > shown.length && (
                          <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>+{ids.length - shown.length}</span>
                        )}
                        <button onClick={() => void window.cth.skillsReveal(s.path)} className="cth-hoverable" style={{ ...actionBtn('quiet'), marginLeft: 'auto' }}>
                          {t('skillsTab.openFolder')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {shownLocal.map((s) => (
                <div key={s.id + s.path} style={rowStyle}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>
                      {s.name.toUpperCase()}
                    </span>
                    <Chip text={PROVIDER_LABEL[s.provider]} />
                    <Chip text={s.scope} tone={s.scope === 'project' ? 'accent' : 'quiet'} />
                  </div>
                  {s.description && (
                    <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>
                      {s.description.length > 220 ? `${s.description.slice(0, 220)}…` : s.description}
                    </div>
                  )}
                  <div style={{
                    fontFamily: 'var(--cth-font-mono)', fontSize: 10.5,
                    color: 'var(--cth-ink-500)', wordBreak: 'break-all'
                  }}>{s.path}</div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button onClick={() => void window.cth.skillsReveal(s.path)} className="cth-hoverable" style={actionBtn('quiet')}>
                      {t('skillsTab.openFolder')}
                    </button>
                    {s.scope === 'bundled' ? (
                      // Bundled skills ship inside the app and are re-copied into
                      // every agent on spawn, so "removing" one would silently come
                      // back. Say that instead of offering a button that lies.
                      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
                        {t('skillsTab.shipsWithApp')}
                      </span>
                    ) : confirming === s.path ? (
                      <>
                        <button onClick={() => void uninstall(s)} className="cth-hoverable" style={actionBtn('danger')}>
                          {t('skillsTab.deleteConfirm', { name: s.name })}
                        </button>
                        <button onClick={() => setConfirming(null)} className="cth-hoverable" style={actionBtn('quiet')}>{t('common.cancel')}</button>
                      </>
                    ) : (
                      <button
                        onClick={() => setConfirming(s.path)}
                        disabled={action[s.path]?.busy}
                        className="cth-hoverable"
                        style={actionBtn('quiet')}
                      >{action[s.path]?.busy ? t('skillsTab.removing') : t('skillsTab.uninstall')}</button>
                    )}
                    {action[s.path]?.error && (
                      <span style={{ fontSize: 11, color: 'var(--cth-coral)' }}>{action[s.path]?.error}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            )}
            </>
          )
        ) : catalog === null ? <Muted>{t('skillsTab.loadingCatalog')}</Muted>
        : (
          <>
            {catalogMeta?.error && (
              <div style={{
                marginBottom: 8, padding: 8, fontSize: 12, color: 'var(--cth-ink-900)',
                background: 'var(--cth-coral-light)', boxShadow: 'inset 0 0 0 1px var(--cth-coral)'
              }}>
                {t('skillsTab.cachedCopy', { error: catalogMeta.error })}
              </div>
            )}
            {/* t-616a: "Local / custom" — read-only surfacing of what the Installed
                scan already found (excluding bundled: that has its own badge there).
                No publish path; a shadow marker replaces the silent precedence rule. */}
            {(local ?? []).filter((s) => s.scope !== 'bundled').length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>
                  {t('skillsTab.localCustom')}
                </div>
                <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>
                  {t('skillsTab.localCustomHint')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(local ?? []).filter((s) => s.scope !== 'bundled').map((s) => (
                    <div key={'local:' + s.id + s.path} style={rowStyle}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>
                          {s.name.toUpperCase()}
                        </span>
                        <Chip text={t('skillsTab.localBadge')} tone="accent" />
                        <Chip text={PROVIDER_LABEL[s.provider]} />
                        <Chip text={s.scope} />
                        {s.shadows.includes('bundled') && <Chip text={t('skillsTab.shadowsBundled')} />}
                      </div>
                      {s.description && (
                        <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>
                          {s.description.length > 220 ? `${s.description.slice(0, 220)}…` : s.description}
                        </div>
                      )}
                      <div style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('skillsTab.localUnreviewed')}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {/* t-616b: pinned Anthropic-official shelf. The 15 Apache-2.0 example
                skills install through the SAME installSkill route any catalog row
                uses. The 4 document skills are source-available, not open source —
                link only, never installed by this app. */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>
                {t('skillsTab.officialShelf')}
              </div>
              <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>
                {t('skillsTab.officialShelfHint')}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {OFFICIAL_SKILLS.map((o) => {
                  const c: CatalogSkill = { name: o.name, description: o.description, url: o.url, category: 'Official (Anthropic)', owner: 'anthropics' };
                  return (
                    <div key={'official:' + o.id} style={rowStyle}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>
                          {o.name.toUpperCase()}
                        </span>
                        {o.pinned && <Chip text={t('skillsTab.pinned')} tone="accent" />}
                        <Chip text={t('skillsTab.officialBadge')} tone="accent" />
                        <Chip text={t('skillsTab.apache2Badge')} />
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>
                        {SKILL_DESCRIPTION_KEYS[o.id] ? t(SKILL_DESCRIPTION_KEYS[o.id]) : o.description}
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          onClick={() => void install(c)}
                          disabled={!!action[o.url]?.busy || !!action[o.url]?.done}
                          className="cth-hoverable"
                          style={actionBtn(action[o.url]?.done ? 'quiet' : 'primary')}
                        >
                          {action[o.url]?.busy ? t('skillsTab.installing') : action[o.url]?.done ?? t('skillsTab.install')}
                        </button>
                        <button onClick={() => void window.cth.openExternal(o.url)} className="cth-hoverable" style={actionBtn('quiet')}>
                          {t('skillsTab.learnMore')}
                        </button>
                        {action[o.url]?.error && (
                          <span style={{ fontSize: 11, color: 'var(--cth-coral)', flex: 1, minWidth: 0 }}>{action[o.url]?.error}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 12, color: 'var(--cth-ink-900)', margin: '10px 0 4px' }}>
                {t('skillsTab.documentSkills')}
              </div>
              <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>
                {t('skillsTab.documentSkillsHint')}
              </div>
              {/* One group per format; each entry is its own row, so a format
                  carries BOTH Anthropic's link-only row AND, since t-617, a
                  vendored/bundled row — 'link' gets Learn more only, 'bundled'
                  needs no action at all, it already ships with the app. */}
              {DOCUMENT_SKILLS.map((group) => (
                <div key={'docfmt:' + group.format} style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
                  {group.entries.map((o) => (
                    <div key={'doc:' + o.id} style={rowStyle}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>
                          {group.format.toUpperCase()}{o.note && SKILL_NOTE_KEYS[o.note] ? ` · ${t(SKILL_NOTE_KEYS[o.note])}` : ''} · {o.publisher}
                        </span>
                        <Chip text={t('skillsTab.officialBadge')} tone="accent" />
                        <Chip text={o.license} />
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>
                        {SKILL_DESCRIPTION_KEYS[o.id] ? t(SKILL_DESCRIPTION_KEYS[o.id]) : o.description}
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button onClick={() => void window.cth.openExternal(o.url)} className="cth-hoverable" style={actionBtn('quiet')}>
                          {t('skillsTab.learnMore')}
                        </button>
                        <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
                          {o.kind === 'bundled' ? t('skillsTab.shipsWithApp') : t('skillsTab.notBundled')}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
            {/* t-769: the curated third-party skills that ship INSIDE this app, inert, until the user turns one
                on. B3 already enforces that consent at spawn (copy when on, remove when off); what was missing was
                any way to say yes. Each row shows whose terms come with it, because "third-party" is the whole
                reason this shelf is opt-in. */}
            {/* t-774 (5): drawn when there is something to SHOW or something to SAY. Behind
                `length > 0` alone, a refused read had zero rows by definition, so the one
                error line the screen could offer was unreachable in exactly the case that
                needed it — the fix in the handler would have stayed invisible here. */}
            {shelfVisible({ skills: curatedSkills, failed: curatedError, reason: curatedReason }) && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>
                  {t('skillsTab.curatedSkills')}
                </div>
                <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>
                  {t('skillsTab.curatedSkillsHint')}
                </div>
                {curatedError && (
                  <div data-curated-error style={{ fontSize: 11, color: 'var(--cth-coral)', marginBottom: 6 }}>
                    {curatedSkills.length === 0 ? t('skillsTab.curatedReadFailed') : t('skillsTab.curatedToggleFailed')}
                    {curatedReason ? ' ' + curatedReason : ''}
                  </div>
                )}
                {curatedSkills.map((c) => (
                  <div key={'curated:' + c.id} style={{ ...rowStyle, marginBottom: 6 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>{c.title}</span>
                      {c.enabled && <Chip text={t('skillsTab.skillEnabled')} tone="accent" />}
                      <Chip text={c.license} />
                      {c.advisory === 'authorized-use-only' && <Chip text={t('skillsTab.authorizedUseOnly')} />}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>{c.oneLiner}</div>
                    {c.licenseNote && (
                      <div style={{ fontSize: 11, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>{c.licenseNote}</div>
                    )}
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        onClick={() => void toggleCurated(c.id, !c.enabled)}
                        className="cth-hoverable"
                        style={actionBtn(c.enabled ? 'quiet' : 'primary')}
                      >
                        {c.enabled ? t('skillsTab.disableSkill') : t('skillsTab.enableSkill')}
                      </button>
                      <button onClick={() => void window.cth.openExternal(c.origin)} className="cth-hoverable" style={actionBtn('quiet')}>
                        {t('skillsTab.learnMore')}
                      </button>
                      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
                        {t('skillsTab.skillFootprint', { files: c.files, size: humanSize(c.bytes) })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {/* t-762 B6: what an app we PIN but never install costs, said before the person goes and gets it.
                olmocr wants 30 GB of disk and a 12 GB NVIDIA card; being surprised by that after the fact is the
                whole reason this block exists. The figure is never shown bare — the link next to it opens the
                pinned file the number was read from, and the quote is upstream's own words. */}
            {onDemandApps.length > 0 && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>
                  {t('skillsTab.onDemandApps')}
                </div>
                <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>
                  {t('skillsTab.onDemandAppsHint')}
                </div>
                {onDemandApps.map((a) => (
                  <div key={'ondemand:' + a.id} style={{ ...rowStyle, marginBottom: 6 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>{a.title}</span>
                      <Chip text={a.license} />
                      <Chip text={t('skillsTab.installedByYou')} />
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>{a.oneLiner}</div>
                    {a.footprint && (
                      <div style={{ fontSize: 11, color: 'var(--cth-ink-700)', lineHeight: 1.5 }}>
                        <span style={{ fontWeight: 700 }}>{t('skillsTab.needsDisk', { size: humanSize(a.footprint.diskBytes) })}</span>
                        {a.disk?.state === 'ok' && <span style={{ color: 'var(--cth-ink-500)' }}>{' · '}{t('skillsTab.youHaveFree', { free: humanSize(a.disk.free) })}</span>}
                        {a.disk?.state === 'short' && <span style={{ color: 'var(--cth-coral)' }}>{' · '}{t('skillsTab.notEnoughSpace', { short: humanSize(a.disk.shortfall) })}</span>}
                        {a.disk?.state === 'unknown' && <span style={{ color: 'var(--cth-ink-500)' }}>{' · '}{t('skillsTab.spaceUnknown')}</span>}
                        {a.footprint.requires && a.footprint.requires.length > 0 && (
                          <div style={{ color: 'var(--cth-ink-500)' }}>{t('skillsTab.requiresLabel')}: {a.footprint.requires.join(' · ')}</div>
                        )}
                        <div style={{ color: 'var(--cth-ink-500)', fontStyle: 'italic' }}>“{a.footprint.quote}”</div>
                      </div>
                    )}
                    {a.licenseNote && (
                      <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', lineHeight: 1.45 }}>{a.licenseNote}</div>
                    )}
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button onClick={() => void window.cth.openExternal(a.origin)} className="cth-hoverable" style={actionBtn('quiet')}>
                        {t('skillsTab.learnMore')}
                      </button>
                      {a.footprint && (
                        <button onClick={() => void window.cth.openExternal(a.footprint!.source)} className="cth-hoverable" style={actionBtn('quiet')}>
                          {t('skillsTab.sizeSource')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>
              {t('skillsTab.communityCatalog')}
            </div>
            <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>
              {totalMatching > shownCatalog.length
                ? t('skillsTab.matchingFirst', { count: totalMatching, shown: shownCatalog.length })
                : t('skillsTab.matching', { count: totalMatching })}
              {' · '}{t('skillsTab.curatedBy')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {shownCatalog.map((s) => (
                <div key={s.url + s.name} style={rowStyle}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, flex: 1, minWidth: 0 }}>
                      {s.name.toUpperCase()}
                    </span>
                    <Chip text={s.category} />
                    <Chip text={s.owner} />
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--cth-ink-700)', lineHeight: 1.45 }}>
                    {s.description}
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      onClick={() => void install(s)}
                      disabled={!!action[s.url]?.busy || !!action[s.url]?.done}
                      className="cth-hoverable"
                      style={actionBtn(action[s.url]?.done ? 'quiet' : 'primary')}
                    >
                      {action[s.url]?.busy ? t('skillsTab.installing') : action[s.url]?.done ?? t('skillsTab.install')}
                    </button>
                    <button
                      onClick={() => void window.cth.openExternal(s.url)}
                      className="cth-hoverable"
                      style={actionBtn('quiet')}
                    >{t('skillsTab.learnMore')}</button>
                    {action[s.url]?.error && (
                      <span style={{ fontSize: 11, color: 'var(--cth-coral)', flex: 1, minWidth: 0 }}>
                        {action[s.url]?.error}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const rowStyle: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 5, padding: 10,
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
  color: 'var(--cth-ink-900)'
};

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: 'var(--cth-ink-500)', padding: 6 }}>{children}</div>;
}
