import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from '@/store/store';
import { SpritePortrait } from './SpritePortrait';
import { drawnCharacterFor } from '@/scene/office/pickableCast';
import type { HiveTask } from './TasksKanban';

/**
 * t-566 S2 (Nicolás's markup, like 0.5.2 key-001): the Pro Tasks board.
 *  - Light column headers: a status dot, the name, the count. No coloured bar.
 *  - "Nothing here" in an empty column.
 *  - A compact card: the mono id on top, the title (up to 3 lines), the priority glyph
 *    bottom-left and the assignee's portrait bottom-right.
 *  - MSPC's "?" (waits on you), and a ✕ that shows only on hover or keyboard focus (Q4).
 * Office keeps TasksKanban's own columns and TaskCard. The data comes in as props (only the
 * HiveTask TYPE is imported from TasksKanban), so there is no import cycle.
 */
export interface ProColumn {
  key: HiveTask['status'];
  labelKey: string;
  accent: string;
}

export function TasksBoardPro({ tasks, counts, columns, needsYou, onOpen, onDismiss, nothingMatches }: {
  tasks: HiveTask[];
  counts: Record<HiveTask['status'], number>;
  columns: ProColumn[];
  needsYou: (task: HiveTask) => boolean;
  onOpen: (id: string) => void;
  onDismiss: (id: string) => void;
  /** t-566 S3: a non-empty search found nothing. */
  nothingMatches?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div data-tasks-board-pro style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {nothingMatches && (
        <div data-nothing-matches style={{ padding: '10px 14px 0', fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('kanban.nothingMatches')}</div>
      )}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 14, padding: '12px 14px', overflowX: 'auto' }}>
      {columns.map((col) => {
        const cards = tasks.filter((x) => x.status === col.key);
        return (
          <section key={col.key} aria-label={t(col.labelKey)} style={{ flex: '1 1 0', minWidth: 180, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <header style={{
              display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'var(--cth-font-ui)', fontSize: 11,
              fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--cth-ink-900)'
            }}>
              <span data-col-dot style={{ width: 8, height: 8, borderRadius: 2, background: col.accent, flexShrink: 0 }} />
              {t(col.labelKey)}
              <span style={{ marginLeft: 'auto', fontFamily: 'var(--cth-font-mono)', fontWeight: 400, color: 'var(--cth-ink-500)' }}>
                {counts[col.key]}
              </span>
            </header>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {cards.length === 0 && (
                <div data-nothing-here style={{ fontSize: 12, color: 'var(--cth-ink-300)', textAlign: 'center', padding: '10px 0' }}>
                  {t('kanban.nothingHere')}
                </div>
              )}
              {cards.map((task) => (
                <ProTaskCard
                  key={task.id}
                  task={task}
                  needsYou={needsYou(task)}
                  onOpen={() => onOpen(task.id)}
                  onDismiss={() => onDismiss(task.id)}
                />
              ))}
            </div>
          </section>
        );
      })}
      </div>
    </div>
  );
}

function ProTaskCard({ task, needsYou, onOpen, onDismiss, columns }: {
  task: HiveTask;
  needsYou: boolean;
  onOpen: () => void;
  onDismiss: () => void;
  /** t-566 S4c: given by Cards (no columns there), so the card shows its status like a List row. */
  columns?: ProColumn[];
}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  const theme = useStore((s) => s.officeTheme);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  // A done card keeps its author's face after that worker's terminal is gone (the restorable roster).
  const assignee = task.assignee
    ? (agents.find((a) => a.id === task.assignee) ?? restorable.find((a) => a.id === task.assignee))
    : undefined;
  return (
    <div data-pro-card onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} style={{ position: 'relative' }}>
      <button onClick={onOpen} title={t('kanban.openTaskDetails')} style={{
        width: '100%', display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px',
        border: 'none', cursor: 'pointer', textAlign: 'left',
        background: 'var(--cth-surface-card)', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)', borderRadius: 'var(--cth-radius-sm)'
      }}>
        <span style={{
          fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-500)', paddingRight: 16,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
        }}>{task.id}</span>
        <span style={{
          fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-900)',
          display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden'
        }}>{task.title}</span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <PriorityBars level={Math.max(1, Math.min(5, task.priority))} />
          {columns && <StatusDot col={columns.find((c) => c.key === task.status)} fallback={task.status} small />}
          {needsYou && (
            <span data-needs-you title={t('kanban.needsYouTitle')} style={{
              fontFamily: 'var(--cth-font-display)', fontSize: 10, padding: '1px 5px',
              background: 'var(--cth-lilac)', color: 'var(--cth-ink-900)', borderRadius: 'var(--cth-radius-sm)'
            }}>?</span>
          )}
          {assignee && (
            <span data-assignee={assignee.id} title={assignee.name} style={{ marginLeft: 'auto', display: 'inline-flex', flexShrink: 0 }}>
              {/* The pixel sprite, not `art`: the Knight Rider card art stays in the Pro header card and
                  roster rows only (t-499's census, test/t499-knight-rider-theme). */}
              <SpritePortrait character={drawnCharacterFor(theme, assignee)} scale={1} />
            </span>
          )}
        </span>
      </button>
      {/* Q4: 0.5.2's cards show no ✕; ours stays for dismissing a card, visible only on hover or
          keyboard focus (a sibling button, so it never opens the card). */}
      <button
        onClick={(e) => { e.stopPropagation(); onDismiss(); }}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        title={t('kanban.dismissTitle')}
        aria-label={t('kanban.dismissAria')}
        style={{
          position: 'absolute', top: 4, right: 4, width: 18, height: 18, padding: 0, border: 'none', cursor: 'pointer',
          background: 'transparent', color: 'var(--cth-ink-500)', fontSize: 12, lineHeight: 1,
          opacity: hover || focus ? 1 : 0
        }}
      >✕</button>
    </div>
  );
}

/** t-566 S4c: a task's status, its column's dot + label. List rows and (god 050449) Cards show the same
 *  mark; the Board does not, its column says it. */
function StatusDot({ col, fallback, small = false }: { col?: ProColumn; fallback: string; small?: boolean }) {
  const { t } = useTranslation();
  return (
    <span data-status-dot style={{ display: 'inline-flex', alignItems: 'center', gap: 6, ...(small ? { fontSize: 11, color: 'var(--cth-ink-500)' } : {}) }}>
      <span style={{ width: 8, height: 8, borderRadius: 2, background: col?.accent ?? 'transparent' }} />
      {col ? t(col.labelKey) : fallback}
    </span>
  );
}

function NothingMatches() {
  const { t } = useTranslation();
  return <div data-nothing-matches style={{ padding: '10px 14px 0', fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('kanban.nothingMatches')}</div>;
}

/** t-566 S4 (Q2): one row per task, id · title · status · assignee · priority, in board order
 *  (to do → doing → blocked → done). A row opens the task, like a card. */
export function TasksListPro({ tasks, columns, needsYou, onOpen, onDismiss, nothingMatches }: {
  tasks: HiveTask[];
  columns: ProColumn[];
  needsYou: (task: HiveTask) => boolean;
  onOpen: (id: string) => void;
  /** t-566 S4c: the same dismiss as a card's ✕. */
  onDismiss: (id: string) => void;
  nothingMatches?: boolean;
}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  const [hot, setHot] = useState<string | null>(null); // t-566 S4c: the hovered row shows its ✕
  const [focused, setFocused] = useState<string | null>(null); // … and so does a keyboard-focused ✕
  // t-782: everything below depends on `tasks`, `columns` and the roster — NOT on `hot`/`focused`.
  // Hovering a row writes `hot`, which is read in exactly one place: the opacity of that row's ✕.
  // Before this, each of those writes re-ran all three scans, measured on the live board (911 tasks,
  // 20 agents, 4 columns) at 38,329 array elements visited per render: 28,411 from `rank` inside the
  // sort (two linear findIndex per comparison), 3,443 from the per-row column lookup and 6,475 from
  // the per-row agent lookup. A row-to-row move fires mouseleave then mouseenter, so up to twice that,
  // to change one button's opacity. Memoised on the data they actually read, a hover now re-runs none
  // of them. The two per-row `find`s become Map lookups in the same pass, because leaving them linear
  // would keep 9,918 of those visits on the FIRST render for no reason.
  const rows = useMemo(() => {
    const rank = (s: HiveTask['status']) => columns.findIndex((c) => c.key === s);
    return [...tasks].sort((a, b) => rank(a.status) - rank(b.status));
  }, [tasks, columns]);
  const colByStatus = useMemo(() => new Map(columns.map((c) => [c.key, c])), [columns]);
  // Order matters and is the original's: `agents` is searched first and wins, so it is written last.
  // A hit with no name still resolves to the id, exactly as `?.name ?? id` did on the found object.
  const nameById = useMemo(() => {
    const m = new Map<string, string | undefined>();
    for (const a of restorable) m.set(a.id, a.name);
    for (const a of agents) m.set(a.id, a.name);
    return m;
  }, [agents, restorable]);
  const nameOf = (id?: string) => (id ? nameById.get(id) ?? id : '');
  const head = { textAlign: 'left' as const, padding: '6px 10px', fontSize: 11, fontWeight: 700, color: 'var(--cth-ink-500)', textTransform: 'uppercase' as const };
  const cell = { padding: '8px 10px', fontSize: 12, color: 'var(--cth-ink-900)', borderTop: '1px solid var(--cth-border-hairline, var(--cth-ink-300))' };
  return (
    <div data-tasks-list-pro style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '0 14px 12px' }}>
      {nothingMatches && <NothingMatches />}
      {rows.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--cth-ink-300)', textAlign: 'center', padding: '14px 0' }}>{t('kanban.nothingHere')}</div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 8 }}>
          <thead><tr>
            <th style={head}>{t('kanban.listId')}</th><th style={head}>{t('kanban.listTitle')}</th>
            <th style={head}>{t('kanban.listStatus')}</th><th style={head}>{t('kanban.listAssignee')}</th>
            <th style={head}>{t('kanban.listPriority')}</th><th style={head} />
          </tr></thead>
          <tbody>
            {rows.map((task) => {
              const col = colByStatus.get(task.status);
              return (
                <tr key={task.id} data-list-row={task.id} onClick={() => onOpen(task.id)} onMouseEnter={() => setHot(task.id)} onMouseLeave={() => setHot(null)} style={{ cursor: 'pointer' }}>
                  <td style={{ ...cell, fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)' }}>{task.id}</td>
                  <td style={cell}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(task.id); }} title={t('kanban.openTaskDetails')} style={{
                      border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textAlign: 'left', color: 'inherit', font: 'inherit'
                    }}>{task.title}</button>
                    {needsYou(task) && <span data-needs-you title={t('kanban.needsYouTitle')} style={{ marginLeft: 6, fontSize: 10, padding: '0 4px', background: 'var(--cth-lilac)' }}>?</span>}
                  </td>
                  <td style={cell}>
                    <StatusDot col={col} fallback={task.status} />
                  </td>
                  <td style={cell}>{nameOf(task.assignee)}</td>
                  <td style={cell}><PriorityBars level={Math.max(1, Math.min(5, task.priority))} /></td>
                  <td style={{ ...cell, width: 24, padding: '8px 6px' }}>
                    {/* t-566 S4c (god 050449): the card's ✕, shown on hover or keyboard focus; it never opens the task. */}
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onDismiss(task.id); }}
                      onFocus={() => setFocused(task.id)}
                      onBlur={() => setFocused(null)}
                      title={t('kanban.dismissTitle')}
                      aria-label={t('kanban.dismissAria')}
                      style={{
                        width: 18, height: 18, padding: 0, border: 'none', cursor: 'pointer',
                        background: 'transparent', color: 'var(--cth-ink-500)', fontSize: 12, lineHeight: 1,
                        opacity: hot === task.id || focused === task.id ? 1 : 0
                      }}
                    >✕</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** t-566 S4 (Q2): the same compact cards as the board, in a grid without columns. */
export function TasksCardsPro({ tasks, columns, needsYou, onOpen, onDismiss, nothingMatches }: {
  tasks: HiveTask[];
  /** t-566 S4c: each card shows its status (no columns here to say it). */
  columns: ProColumn[];
  needsYou: (task: HiveTask) => boolean;
  onOpen: (id: string) => void;
  onDismiss: (id: string) => void;
  nothingMatches?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
      {nothingMatches && <NothingMatches />}
      {tasks.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--cth-ink-300)', textAlign: 'center', padding: '14px 0' }}>{t('kanban.nothingHere')}</div>
      ) : (
        <div data-tasks-cards-pro style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10, padding: '12px 14px' }}>
          {tasks.map((task) => (
            <ProTaskCard key={task.id} task={task} needsYou={needsYou(task)} onOpen={() => onOpen(task.id)} onDismiss={() => onDismiss(task.id)} columns={columns} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 0.5.2's priority glyph: five rising bars, filled up to the level (1-5). */
function PriorityBars({ level }: { level: number }) {
  const { t } = useTranslation();
  return (
    <span data-priority={level} title={t('kanban.priority', { level })} style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 2 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} style={{
          width: 3, height: 3 + i * 2, borderRadius: 1,
          background: i <= level ? 'var(--cth-coral)' : 'var(--cth-border-hairline, var(--cth-ink-300))'
        }} />
      ))}
    </span>
  );
}
