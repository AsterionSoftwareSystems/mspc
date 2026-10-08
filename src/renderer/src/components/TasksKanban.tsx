import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { PixelBadge } from './PixelBadge';
import { Icon } from './Icon';
import { useStore } from '@/store/store';
import { MarkdownPreview } from '@/markdown/MarkdownPreview';
import { useRtl } from '@/i18n/useDirection';
import { useAppSkin } from '@/design/skin';
import { whenVisible } from '@/hooks/whenVisible';
import { TasksHeaderRow } from './TasksHeaderRow';
import { openAskOf } from '@shared/humanQA';
import { TasksBoardPro, TasksListPro, TasksCardsPro } from './TasksBoardPro';
import { readTasksView, writeTasksView, browserStorage, type TasksView } from './tasksView';

/** A card on the task kanban. Mirrors HiveTask in the main/preload process —
 *  re-declared locally so the renderer doesn't reach into the preload package
 *  (same convention as store/config.ts). */
export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  /** Set when the human dismisses the ask from the ASK ME board WITHOUT
   *  answering — the question stays on the card (history is preserved) but
   *  openQuestion() stops returning it, so the card leaves ASK ME. */
  dismissedAt?: string;
}

export interface HiveTask {
  id: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** First-class human feedback: the god appends {q} when a card needs the
   *  human; the ASK ME view fills in {a}. Full history stays on the card. */
  humanQA?: HumanQA[];
}

/** The card's currently open question for the human, if any.
 *
 *  t-2006: one line over `shared/humanQA.openAskOf`, the floor's single rule —
 *  the same function the ASK ME pile, the offload gate and the archiver use, so
 *  this view can no longer disagree with them about what "open" means (it had,
 *  twice). An entry the human dismissed counts as resolved, same as an answered
 *  one, and a card in `done` has no open question at all (god's decision). Still
 *  newest-first: the board shows the latest thing the human was asked. */
export function openQuestion(t: HiveTask): HumanQA | undefined {
  return openAskOf<HumanQA>(t);
}

/** Waiting on the human = blocked with an unanswered question on the card. */
export function waitsOnHuman(t: HiveTask): boolean {
  return t.status === 'blocked' && !!openQuestion(t);
}

type Status = HiveTask['status'];

/** t-511 stage 3 (O3): how many tasks sit in each column — the SAME derive the
 *  kanban's own column headers use (below), exported so Command Center's
 *  header can show "N doing · M blocked" from this exact function rather than
 *  a second, independently-written filter that could silently drift from it
 *  (see test/t511-stage3-live-subtitles.test.cjs's coherence check). */
export function taskCounts(tasks: HiveTask[]): Record<Status, number> {
  const counts: Record<Status, number> = { todo: 0, doing: 0, blocked: 0, done: 0 };
  for (const t of tasks) counts[t.status]++;
  return counts;
}

/** t-517b's chip filter, pulled out to an exported pure function (t-517c,
 *  Stanley's review) — the ORIGINAL inline ternary let a mutant that dropped
 *  unassigned cards from 'all' (e.g. `tasks.filter((t) => !!t.assignee)`)
 *  stay green, because nothing exercised it against real task data, only a
 *  source regex. This is now unit-testable the same way taskCounts/
 *  waitsOnHuman already are. */
export function filterTasksByAgent(tasks: HiveTask[], agents: { id: string }[], filterAgent: string): HiveTask[] {
  if (filterAgent === 'all') return tasks;
  if (filterAgent === 'archived') return tasks.filter((t) => t.assignee && !agents.some((a) => a.id === t.assignee));
  // t-566 S1 (0.5.2's filters, Q1): the cards asking the human something, and the ones nobody has.
  if (filterAgent === 'asks') return tasks.filter((t) => !!openQuestion(t));
  if (filterAgent === 'unassigned') return tasks.filter((t) => !t.assignee);
  return tasks.filter((t) => t.assignee === filterAgent);
}

/** t-566 S3 (0.5.2's "Search tasks"): the cards whose id, title or description contains the
 *  query, case-insensitive, applied AFTER the chip filter. An empty or blank query hides nothing
 *  (the same array back). */
export function filterTasksBySearch(tasks: HiveTask[], query: string): HiveTask[] {
  const q = query.trim().toLowerCase();
  if (!q) return tasks;
  return tasks.filter((t) => [t.id, t.title, t.description ?? ''].some((s) => s.toLowerCase().includes(q)));
}

// t-505 stage 2: routed through the new --cth-kanban-* tokens (t-504 jim §A.1)
// instead of the raw agent-hue tokens. Office aliases each one 1:1 to the SAME
// hue it always used (sky/lemon/coral/mint — see tokens.css, t-505 stage 1), so
// this is byte-identical there; Professional gets the measured hues plus a
// muted-grey DONE (done is de-emphasized, never mint, once it's finished).
const COLUMNS: { key: Status; labelKey: string; accent: string }[] = [
  { key: 'todo',    labelKey: 'kanban.colTodo',    accent: 'var(--cth-kanban-todo)' },
  { key: 'doing',   labelKey: 'kanban.colDoing',   accent: 'var(--cth-kanban-doing)' },
  { key: 'blocked', labelKey: 'kanban.colBlocked', accent: 'var(--cth-kanban-blocked)' },
  { key: 'done',    labelKey: 'kanban.colDone',    accent: 'var(--cth-kanban-done)' }
];

// t-511 stage 3: exported so Command Center's header polls the SAME ledger on
// the same cadence, rather than an independently-picked interval.
export const POLL_MS = 5000;

/** Deterministic fallback id derived from a task's content (djb2 → base36).
 *  Used for tasks lacking a valid string id so re-parsing tasks.json on every
 *  5s poll yields the SAME id — no React key churn / card remount. Unlike
 *  shortId() (random, for brand-new tasks), this never changes across polls. */
function stableId(seed: string): string {
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = (((h << 5) + h) ^ seed.charCodeAt(i)) | 0;
  return `t-${(h >>> 0).toString(36)}`;
}

/** Normalize whatever hive:tasks returns into a typed task array. The god
 *  writes this file by hand — every field except the shape itself is optional
 *  in practice, so EVERY consumer must go through this (exported for the
 *  detail overlay; a raw card without dependsOn once crashed it). */
export function parseTasks(raw: unknown): HiveTask[] {
  const list = (raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks))
    ? (raw as { tasks: unknown[] }).tasks
    : [];
  return list
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t, i) => ({
      id: typeof t.id === 'string' && t.id
        ? t.id
        : stableId(`${typeof t.title === 'string' ? t.title : ''}|${typeof t.createdAt === 'string' ? t.createdAt : ''}|${i}`),
      title: typeof t.title === 'string' ? t.title : '(untitled)',
      description: typeof t.description === 'string' ? t.description : undefined,
      assignee: typeof t.assignee === 'string' ? t.assignee : undefined,
      status: (['todo', 'doing', 'blocked', 'done'] as const).includes(t.status as Status)
        ? (t.status as Status) : 'todo',
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.filter((d): d is string => typeof d === 'string') : [],
      priority: typeof t.priority === 'number' ? t.priority : 3,
      createdAt: typeof t.createdAt === 'string' ? t.createdAt : new Date().toISOString(),
      humanQA: Array.isArray(t.humanQA)
        ? (t.humanQA as unknown[])
          .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && typeof (e as { q?: unknown }).q === 'string')
          .map((e) => ({
            q: e.q as string,
            a: typeof e.a === 'string' ? e.a : undefined,
            askedAt: typeof e.askedAt === 'string' ? e.askedAt : undefined,
            answeredAt: typeof e.answeredAt === 'string' ? e.answeredAt : undefined,
            // Preserve a dismissal across the 5s re-parse, else the card would
            // resurface on the next poll (openQuestion would see it as open).
            dismissedAt: typeof e.dismissedAt === 'string' ? e.dismissedAt : undefined
          }))
        : undefined
    }));
}

/**
 * Task kanban over hive/tasks.json — a READ surface. Polls every 5s; cards
 * carry just the title and open the app-wide detail overlay on click. The god
 * is the ledger's writer: new work enters via the dispatch box (mailed to the
 * god), never by the human inserting cards the orchestrator never heard about.
 */
// ─── the shared ledger (t-516 C1, Jim t-512 item 1) ──────────────────────────
//
// FOUR components used to poll hiveTasks on their own 5 s timers: this board,
// AskMeTab, TaskDetailOverlay and the Command Center header (t-511 stage 3). Now
// there is ONE module-level subscription. The first subscriber starts a single
// POLL_MS interval, the last one stops it, and every new subscriber gets an
// immediate refresh. Everyone reads the same parsed HiveTask[], so the header and
// the tabs cannot even tick apart. A tick while the window is hidden is skipped
// (whenVisible, C2).
let sharedTasks: HiveTask[] = [];
const sharedListeners = new Set<() => void>();
let sharedTimer: ReturnType<typeof setInterval> | null = null;
let sharedSeq = 0;

/** Re-read the ledger for every subscriber. The latest request wins, so a slow
 *  older answer never overwrites a newer one. */
export async function refreshHiveTasks(): Promise<void> {
  const seq = ++sharedSeq;
  try {
    const next = parseTasks(await window.cth.hiveTasks());
    if (seq !== sharedSeq) return;
    sharedTasks = next;
    sharedListeners.forEach((l) => l());
  } catch { /* keep last good */ }
}

export function subscribeHiveTasks(listener: () => void): () => void {
  sharedListeners.add(listener);
  if (!sharedTimer) sharedTimer = setInterval(whenVisible(refreshHiveTasks), POLL_MS);
  void refreshHiveTasks();
  return () => {
    sharedListeners.delete(listener);
    if (!sharedListeners.size && sharedTimer) { clearInterval(sharedTimer); sharedTimer = null; }
  };
}

export function getHiveTasksSnapshot(): HiveTask[] { return sharedTasks; }
const noSubscribe = (): (() => void) => () => {};

/** The shared ledger. enabled=false reads it WITHOUT subscribing, so a closed
 *  overlay does not poll. */
export function useHiveTasks(enabled = true): HiveTask[] {
  return useSyncExternalStore(enabled ? subscribeHiveTasks : noSubscribe, getHiveTasksSnapshot);
}

/** The shared ledger plus a LOCAL optimistic edit, exactly like the old
 *  per-component state: an edit shows at once in this component and is replaced
 *  by the next refresh of the ledger. */
export function useLedgerTasks(enabled = true): [HiveTask[], (u: HiveTask[] | ((prev: HiveTask[]) => HiveTask[])) => void] {
  const shared = useHiveTasks(enabled);
  const [local, setLocal] = useState<{ base: HiveTask[]; tasks: HiveTask[] } | null>(null);
  const tasks = local && local.base === shared ? local.tasks : shared;
  const setTasks = useCallback((u: HiveTask[] | ((prev: HiveTask[]) => HiveTask[])) => {
    setLocal((prev) => {
      const base = sharedTasks;
      const cur = prev && prev.base === base ? prev.tasks : base;
      return { base, tasks: typeof u === 'function' ? u(cur) : u };
    });
  }, []);
  return [tasks, setTasks];
}

export function TasksKanban() {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const skin = useAppSkin(); // t-566 S1: Pro swaps the toolbar + chip row for one header row
  const [tasks, setTasks] = useLedgerTasks(); // t-516 C1: the shared ledger
  // Detail view: cards show just the title — clicking one opens the full
  // breakdown as an APP-WIDE overlay over the office floor (see
  // TaskDetailOverlay) — the content grows (contracts, deps, human Q&A), so it
  // gets the big stage instead of the narrow side panel.
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const refresh = refreshHiveTasks; // t-516 C1: one shared re-read for every subscriber
  // t-517b (S3, t512-backlog-jim.md item 7): the agent-filter chips —
  // 'all' (today's unfiltered board), a live agent's id, or 'archived' (any
  // assignee no longer in the live roster). Both skins: this board itself
  // has never branched on skin (only TaskCard/TaskDetail do), and the chip
  // tokens already carry full Pro-dark coverage (aliased through
  // --cth-lemon-light/--cth-cream-200, same pattern as --cth-surface-card).
  const [filterAgent, setFilterAgent] = useState<'all' | 'archived' | string>('all');
  const [query, setQuery] = useState(''); // t-566 S3: the Pro search box (Office has none: stays '')
  // t-566 S4: Board / List / Cards, remembered per viewer (localStorage; Board if unavailable).
  const [view, setViewState] = useState<TasksView>(() => readTasksView(browserStorage()));
  const setView = (v: TasksView) => { setViewState(v); writeTasksView(browserStorage(), v); };
  // t-517c (Stanley's review): if the filtered agent leaves the roster
  // (archived/deleted) while its chip is selected, fall back to 'all' rather
  // than silently filtering to a chip that no longer exists on screen.
  useEffect(() => {
    if (filterAgent !== 'all' && filterAgent !== 'archived' && filterAgent !== 'asks' && filterAgent !== 'unassigned' && !agents.some((a) => a.id === filterAgent)) {
      setFilterAgent('all');
    }
  }, [agents, filterAgent]);

  // Dismiss a card off the board (human-initiated). The kanban is otherwise the
  // god's to write, but a person can clear a card they no longer want tracked.
  // Main removes the named id from its latest on-disk ledger, so a webhook or
  // god card added since this renderer's last poll cannot be lost.
  const dismissTask = useCallback(async (id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id)); // optimistic
    try {
      const result = await window.cth.hiveDeleteTask(id);
      if (!result.ok) void refresh();
    } catch { /* keep last good; the next poll re-syncs from disk */ }
  }, [refresh]);

  // t-516 C1: the polling lives in the shared ledger (useLedgerTasks subscribes).

  const restorableAgents = useStore((s) => s.restorableAgents);
  /** Resolve an assignee id to a display name — falls back to the restorable
   *  roster so a done card keeps its author's name even after that worker's
   *  terminal is gone, then to the raw id. */
  const nameFor = (id?: string): string | undefined =>
    id
      ? (agents.find((a) => a.id === id)?.name
        ?? restorableAgents.find((a) => a.id === id)?.name
        ?? id)
      : undefined;

  // t-517b: the filtered view the chips control. 'all' is EXACTLY `tasks` —
  // no chip active means the board is byte-identical to before this stage.
  const visibleTasks = filterTasksByAgent(tasks, agents, filterAgent);
  // t-566 S3: the Pro search narrows the chip set further (Office has no search box).
  const shownTasks = filterTasksBySearch(visibleTasks, query);

  // t-511 stage 3: the SAME function Command Center's header uses for its
  // live "N doing · M blocked" subtitle — one source, not two hand-written
  // filters that happen to agree today. Fed the FILTERED set, so a chip's
  // per-column counters and empty-states move together with its cards.
  const counts = taskCounts(visibleTasks);

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--cth-paper-200)', position: 'relative' }}>
      {skin !== 'professional' && (<>
      {/* Toolbar — read-only: the god is the ledger's writer. New work enters
          through the dispatch box (which mails the god), not by the human
          inserting cards the orchestrator never heard about. */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', flexShrink: 0,
        borderBottom: '1px solid var(--cth-ink-300)'
      }}>
        <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 9, color: 'var(--cth-ink-500)' }}>
          {t('kanban.count', { count: tasks.length })}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--cth-ink-300)' }}>
          {t('kanban.newWorkHint')}
        </span>
      </div>

      {/* t-517b: agent-filter chips — todos + per-agent + Archived (sec-01).
          Filters by `assignee`, already present on every normalized task;
          search and a Board/List/Cards switcher are NOT built (honest gaps,
          same call as t-510's own). */}
      <div
        role="group"
        aria-label={t('kanban.filterGroupAria')}
        style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '6px 10px', flexShrink: 0, borderBottom: '1px solid var(--cth-ink-300)' }}
      >
        <FilterChip active={filterAgent === 'all'} onClick={() => setFilterAgent('all')}>
          {t('kanban.filterAll')}
        </FilterChip>
        {agents.map((a) => (
          <FilterChip key={a.id} active={filterAgent === a.id} onClick={() => setFilterAgent(a.id)}>
            {a.name}
          </FilterChip>
        ))}
        <FilterChip active={filterAgent === 'archived'} onClick={() => setFilterAgent('archived')}>
          {t('kanban.filterArchived')}
        </FilterChip>
      </div>

      </>)}
      {/* t-566 S1: under Pro the whole header is ONE row like 0.5.2 (key-001): the title, the
          counts of the WHOLE board (Q5), every filter chip (t-517b's plus "Asks me" and
          "Unassigned", Q1) and, until S5's "+ New task", the new-work hint. */}
      {skin === 'professional' && (
        <TasksHeaderRow
          doing={taskCounts(tasks).doing}
          blocked={taskCounts(tasks).blocked}
          total={tasks.length}
          hint={t('kanban.newWorkHint')}
          query={query}
          onQuery={setQuery}
          view={view}
          onView={setView}
          agents={agents.filter((a) => !a.isGod).map((a) => ({ id: a.id, name: a.name }))}
          chips={<>
            <FilterChip active={filterAgent === 'all'} onClick={() => setFilterAgent('all')}>{t('kanban.filterAll')}</FilterChip>
            {agents.map((a) => (
              <FilterChip key={a.id} active={filterAgent === a.id} onClick={() => setFilterAgent(a.id)}>{a.name}</FilterChip>
            ))}
            <FilterChip active={filterAgent === 'asks'} onClick={() => setFilterAgent('asks')}>{t('kanban.filterAsks')}</FilterChip>
            <FilterChip active={filterAgent === 'unassigned'} onClick={() => setFilterAgent('unassigned')}>{t('kanban.filterUnassigned')}</FilterChip>
            <FilterChip active={filterAgent === 'archived'} onClick={() => setFilterAgent('archived')}>{t('kanban.filterArchived')}</FilterChip>
          </>}
        />
      )}
      {/* t-566 S2: under Pro the board itself is 0.5.2's (key-001): light column headers, "Nothing
          here", compact cards with the assignee's portrait (TasksBoardPro). Office keeps its columns. */}
      {skin === 'professional' ? (
        view === 'list' ? (
          <TasksListPro
            tasks={shownTasks}
            columns={COLUMNS}
            needsYou={waitsOnHuman}
            nothingMatches={query.trim() !== '' && shownTasks.length === 0}
            onOpen={(id) => openTaskDetail(id)}
            onDismiss={(id) => { void dismissTask(id); }}
          />
        ) : view === 'cards' ? (
          <TasksCardsPro
            tasks={shownTasks}
            columns={COLUMNS}
            needsYou={waitsOnHuman}
            nothingMatches={query.trim() !== '' && shownTasks.length === 0}
            onOpen={(id) => openTaskDetail(id)}
            onDismiss={(id) => { void dismissTask(id); }}
          />
        ) : (
        <TasksBoardPro
          tasks={shownTasks}
          counts={taskCounts(shownTasks)}
          columns={COLUMNS}
          needsYou={waitsOnHuman}
          nothingMatches={query.trim() !== '' && shownTasks.length === 0}
          onOpen={(id) => openTaskDetail(id)}
          onDismiss={(id) => { void dismissTask(id); }}
        />
        )
      ) : (<>
      {/* Columns */}
      <div style={{
        flex: 1, minHeight: 0, display: 'flex', gap: 8, padding: 10, overflowX: 'auto'
      }}>
        {COLUMNS.map((col) => {
          const cards = visibleTasks.filter((t) => t.status === col.key);
          return (
            <div key={col.key} style={{
              flex: '1 1 0', minWidth: 170, display: 'flex', flexDirection: 'column',
              background: 'var(--cth-cream-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
            }}>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px 4px',
                background: col.accent, boxShadow: 'inset 0 -1px 0 var(--cth-ink-900)',
                fontFamily: 'var(--cth-font-display)', fontSize: 9, color: 'var(--cth-ink-900)'
              }}>
                {t(col.labelKey)}
                <span style={{ marginLeft: 'auto', fontSize: 11, fontFamily: 'var(--cth-font-ui)' }}>{counts[col.key]}</span>
              </div>
              <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {cards.length === 0 && (
                  <div style={{ fontSize: 12, color: 'var(--cth-ink-300)', textAlign: 'center', padding: '8px 0' }}>—</div>
                )}
                {cards.map((t) => (
                  <TaskCard
                    key={t.id}
                    task={t}
                    accent={col.accent}
                    assigneeName={nameFor(t.assignee)}
                    onOpen={() => openTaskDetail(t.id)}
                    onDismiss={() => dismissTask(t.id)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      </>)}
    </div>
  );
}

/** t-517b: one agent-filter chip. `--cth-chip-active`/`--cth-chip-inactive`
 *  (t-505 stage 1) were defined ahead of exactly this use and already carry
 *  full Pro-dark coverage via alias (`--cth-lemon-light`/`--cth-cream-200`,
 *  both redefined in the dark block) — no new token, so the dark-cascade
 *  class of bug does not apply here. */
function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  // t-517c (Stanley's review, a11y): active vs inactive differed ONLY by
  // fill (--cth-chip-active vs --cth-chip-inactive measure 1.02-1.13:1
  // against each other — below the 3:1 non-text contrast floor), and the
  // shared .cth-hoverable:hover rule (!important background) would paint the
  // ACTIVE chip's hover state with the SAME background as an inactive chip,
  // making it read as deselected while hovered. Fix: a non-fill cue (an
  // inset border + heavier weight, both token-driven) carries the state, and
  // the hover class is only applied when NOT active — the active chip never
  // gets a hover treatment that could mask its own state.
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={active ? undefined : 'cth-hoverable'}
      style={{
        padding: '3px 10px', borderRadius: 'var(--cth-radius-pill, 999px)', cursor: 'pointer',
        background: active ? 'var(--cth-chip-active)' : 'var(--cth-chip-inactive)',
        border: 'none',
        boxShadow: active ? 'inset 0 0 0 1px var(--cth-ink-700)' : 'none',
        color: 'var(--cth-ink-900)',
        fontFamily: 'var(--cth-font-ui)', fontSize: 11, fontWeight: active ? 700 : 400, whiteSpace: 'nowrap'
      }}
    >
      {children}
    </button>
  );
}

// ─── Card ────────────────────────────────────────────────────────────────────
// Deliberately minimal — a colored status edge, the task id, the title, a
// whisper of an assignee. Everything else (the full contract, deps, controls)
// lives in the detail view a click away: a kanban card can carry little more
// than a title.

function TaskCard({ task, accent, assigneeName, onOpen, onDismiss }: {
  task: HiveTask;
  accent: string;
  assigneeName?: string;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  // t-505 stage 2: Professional's soft-card surface (t-504 jim §A.2/§A.3 — a
  // hairline border, no drop shadow, radius scaled to the CARD elevation
  // level). Office's own background/border are untouched, unconditional.
  const cardSurface = skin === 'professional'
    ? { background: 'var(--cth-surface-card)', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)', borderRadius: 'var(--cth-radius-sm)', overflow: 'hidden' as const }
    : { background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)' };
  return (
    <div style={{ position: 'relative', display: 'flex' }}>
      <button
        onClick={onOpen}
        title={t('kanban.openTaskDetails')}
        style={{
          flex: 1, minWidth: 0,
          display: 'flex', alignItems: 'stretch', gap: 0, padding: 0,
          border: 'none', cursor: 'pointer', textAlign: 'left',
          ...cardSurface
        }}
      >
        <span style={{ width: 4, flexShrink: 0, background: accent, boxShadow: 'inset -1px 0 0 var(--cth-ink-700)' }} />
        <span style={{ flex: 1, minWidth: 0, padding: '6px 18px 6px 7px', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {/* The id the god writes into tasks.json (bmt-12, or a synthetic
              t-xxxx). Cards get referred to by id in dispatches and in Slack,
              so it has to be readable without opening the detail view. Mono
              because it's an identifier you retype. Sits inside the text
              column, so the 18px right padding keeps it clear of the ✕ and
              the '?' badge. */}
          <span style={{
            fontFamily: 'var(--cth-font-mono)', fontSize: 10,
            color: 'var(--cth-ink-500)'
          }}>{task.id}</span>
          <span style={{
            fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px',
            color: 'var(--cth-ink-900)',
            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden'
          }}>{task.title}</span>
          {assigneeName && (
            <span style={{ fontSize: 10, color: 'var(--cth-ink-500)', fontFamily: 'var(--cth-font-display)' }}>
              {assigneeName.toUpperCase()}
            </span>
          )}
        </span>
        {waitsOnHuman(task) && (
          <span title={t('kanban.needsYouTitle')} style={{
            alignSelf: 'center', marginRight: 18, flexShrink: 0,
            fontFamily: 'var(--cth-font-display)', fontSize: 10, padding: '2px 5px 1px',
            background: 'var(--cth-lilac)', color: 'var(--cth-ink-900)',
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
          }}>?</span>
        )}
      </button>
      {/* Dismiss — sibling button (not nested) so it never triggers onOpen. */}
      <button
        onClick={(e) => { e.stopPropagation(); onDismiss(); }}
        title={t('kanban.dismissTitle')}
        aria-label={t('kanban.dismissAria')}
        style={{
          position: 'absolute', top: 0, right: 0, width: 16, height: 16, padding: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
          border: 'none', cursor: 'pointer', background: 'transparent',
          color: 'var(--cth-ink-500)', fontFamily: 'var(--cth-font-ui)', fontSize: 12
        }}
        onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--cth-coral)'; }}
        onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--cth-ink-500)'; }}
      >✕</button>
    </div>
  );
}

// ─── Detail view ─────────────────────────────────────────────────────────────
// The full breakdown of one task: status, assignee, priority, the complete
// description (the god writes 4-part dispatch contracts in there — preserved
// line by line), dependencies resolved to their titles, the human Q&A trail,
// and the move/assign controls that used to crowd every card. Rendered as an
// APP-WIDE overlay (over the office floor) — this content grows, so it gets
// the big stage instead of the narrow side panel. Exported for App's
// TaskDetailOverlay; opened via the store's openTaskDetail from anywhere.

export function TaskDetail({ task, all, assigneeName, onMove, onAssign, onOffload, onClose }: {
  task: HiveTask;
  all: HiveTask[];
  assigneeName?: string;
  onMove: (s: Status) => void;
  onAssign: () => void;
  /** t-798: absent while the Teams layer is off, which is the "layer off ⇒ zero UI" contract. */
  onOffload?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const skin = useAppSkin();
  const col = COLUMNS.find((c) => c.key === task.status) ?? COLUMNS[0];
  // Belt + suspenders: parseTasks normalizes these, but the ledger is a
  // hand-written file — never trust a card's shape at the point of use.
  const deps = (task.dependsOn ?? [])
    .map((id) => all.find((t) => t.id === id))
    .filter((t): t is HiveTask => !!t);
  const created = new Date(task.createdAt);
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 280,
        background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.6)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24
      }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ width: 720, maxWidth: '94vw', maxHeight: '90vh', display: 'flex' }}>
        <PixelPanel variant="dialog" title={t('kanban.taskTitle')} noPadding style={{ display: 'flex', flexDirection: 'column', width: '100%', minHeight: 0 }}>
          <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, overflowY: 'auto' }}>
            {/* Title under a status-colored bar */}
            <div style={{ borderLeft: `4px solid ${col.accent}`, paddingLeft: 8 }}>
              <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 15, lineHeight: '20px', color: 'var(--cth-ink-900)' }}>
                {task.title}
              </div>
            </div>

            {/* Fact row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {/* The id leads the row for the same reason it leads on the card:
                  it is the handle every dispatch and every message uses to name
                  this task, so it should be the first thing here too. */}
              <span style={{
                fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-500)'
              }}>{task.id}</span>
              <span style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 8, padding: '2px 6px 1px',
                background: col.accent, color: 'var(--cth-ink-900)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
              }}>{t(col.labelKey)}</span>
              {assigneeName
                ? <PixelBadge status="working" label={assigneeName} />
                : <span style={{ fontSize: 11, color: 'var(--cth-ink-300)' }}>{t('kanban.unassigned')}</span>}
              <PriorityDots level={Math.max(1, Math.min(5, task.priority))} />
              <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--cth-ink-500)', fontFamily: 'var(--cth-font-display)' }}>
                {isNaN(created.getTime()) ? '' : created.toLocaleString()}
              </span>
            </div>

            {/* The contract — preserved line by line */}
            <div style={{
              padding: 10, background: 'var(--cth-paper-100)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              fontFamily: 'var(--cth-font-mono)', fontSize: 12, lineHeight: '18px',
              color: 'var(--cth-ink-900)', whiteSpace: 'pre-wrap', wordBreak: 'break-word'
            }} dir={rtl ? 'auto' : undefined}>
              {task.description?.trim() || <span style={{ color: 'var(--cth-ink-300)' }}>{t('kanban.noDescription')}</span>}
            </div>

            {/* The human Q&A trail — every decision documented on the card.
                Rendered as markdown (card variant), matching the ASK ME tab the
                "view earlier answers" link arrives from. */}
            {(task.humanQA?.length ?? 0) > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, color: 'var(--cth-ink-500)' }}>
                  {t('kanban.humanQA')}
                </div>
                {task.humanQA!.map((e, i) => (
                  <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <div style={{
                      display: 'flex', gap: 6, padding: '5px 7px',
                      background: 'var(--cth-lilac-light, #ece2f5)',
                      boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                      fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-900)'
                    }}>
                      <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, flexShrink: 0, marginTop: 2 }}>Q</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <MarkdownPreview source={e.q} variant="card" />
                      </div>
                    </div>
                    {e.a ? (
                      <div style={{
                        display: 'flex', gap: 6, padding: '5px 7px',
                        background: 'var(--cth-mint-light, #d9eed9)',
                        boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                        fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-900)'
                      }}>
                        <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, flexShrink: 0, marginTop: 2 }}>A</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <MarkdownPreview source={e.a} variant="card" />
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 11, color: 'var(--cth-coral)', fontFamily: 'var(--cth-font-display)' }}>
                        {t('kanban.awaitingAnswer')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Dependencies, resolved to titles */}
            {deps.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, color: 'var(--cth-ink-500)' }}>
                  {t('kanban.dependsOn')}
                </div>
                {deps.map((d) => {
                  const dc = COLUMNS.find((c) => c.key === d.status) ?? COLUMNS[0];
                  return (
                    <div key={d.id} style={{
                      display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px',
                      background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                      fontSize: 12, color: 'var(--cth-ink-700)'
                    }}>
                      <span style={{ width: 8, height: 8, background: dc.accent, boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.title}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <select
                value={task.status}
                onChange={(e) => onMove(e.target.value as Status)}
                style={{
                  flex: 1, padding: '4px 6px', background: 'var(--cth-paper-100)', border: 'none',
                  boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', fontFamily: 'var(--cth-font-ui)',
                  fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer'
                }}
              >
                {COLUMNS.map((c) => (<option key={c.key} value={c.key}>{t(c.labelKey).toLowerCase()}</option>))}
              </select>
              <PixelButton variant="secondary" size="sm" onClick={onAssign}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Icon name="arrow-right" /> {t('kanban.assign')}
                </span>
              </PixelButton>
              {onOffload && (
                <PixelButton variant="secondary" size="sm" onClick={onOffload}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Icon name="arrow-right" /> {t('teams.offload.action')}
                  </span>
                </PixelButton>
              )}
              <PixelButton variant="ghost" size="sm" onClick={onClose}>{t('common.close')}</PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}

function PriorityDots({ level }: { level: number }) {
  const { t } = useTranslation();
  // 1 = lowest, 5 = highest. Warmer fill as priority climbs.
  const color = level >= 4 ? 'var(--cth-coral)' : level === 3 ? 'var(--cth-lemon)' : 'var(--cth-mint)';
  return (
    <span title={t('kanban.priority', { level })} style={{ display: 'inline-flex', gap: 1, flexShrink: 0, marginTop: 2 }}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} style={{
          width: 4, height: 8,
          background: i <= level ? color : 'var(--cth-cream-200)',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
        }} />
      ))}
    </span>
  );
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '6px 8px', background: 'var(--cth-paper-100)', border: 'none',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', fontFamily: 'var(--cth-font-ui)',
  fontSize: 12, lineHeight: '17px', color: 'var(--cth-ink-900)', outline: 'none', boxSizing: 'border-box'
};

const selectStyle: React.CSSProperties = {
  padding: '3px 6px', background: 'var(--cth-paper-100)', border: 'none',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', fontFamily: 'var(--cth-font-ui)',
  fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer'
};

const labelStyle: React.CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 8, color: 'var(--cth-ink-500)'
};
