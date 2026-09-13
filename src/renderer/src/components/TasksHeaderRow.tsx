import { useState, type ReactNode } from 'react';
import { submitNewTask, newTaskId } from './newTask';
import { ProPageHeader } from './ProPageHeader';
import { useTranslation } from 'react-i18next';

/**
 * t-566 S1 (Nicolás's markup, like 0.5.2 key-001): under Pro the Tasks page's header is ONE row:
 * "Tasks · N in progress · N blocked", the filter chips, and (until S5's "+ New task") the
 * new-work hint. It replaces the panel's agent strip and title row (CommandCenterPanel's
 * own-header set, t-551) and the board's old toolbar + chip row. Office never renders it.
 * The "N tasks" count moves into the title's tooltip.
 */
export function TasksHeaderRow({ doing, blocked, total, chips, hint, query, onQuery, view, onView, agents }: {
  doing: number;
  blocked: number;
  total: number;
  chips: ReactNode;
  hint: string;
  /** t-566 S3: 0.5.2's "Search tasks" (drawn only when a handler is given). */
  query?: string;
  onQuery?: (q: string) => void;
  /** t-566 S4: 0.5.2's Board / List / Cards (drawn only when a handler is given). */
  view?: 'board' | 'list' | 'cards';
  onView?: (v: 'board' | 'list' | 'cards') => void;
  /** t-566 S5: the agents "+ New task" can be addressed to (god excluded: he is the default). When
   *  given, the button replaces the new-work hint. */
  agents?: { id: string; name: string }[];
}) {
  const { t } = useTranslation();
  // t-582b (Nicolás "quiero que sean cohesivas"): the Tasks header is now the shared ProPageHeader like the
  // eight pages + Automatizaciones — the bold title with the subtitle beside it, and every t-566 control
  // (chips, search, view switcher, "+ New task") inline as children, in the same order. Only the wrapper and
  // the title style change; the "N tasks" count stays on the title as its `titleTooltip`. Office never renders
  // this (Pro only). The panel's frame line goes with the shared pageFlows set (CommandCenterPanel, t-582b).
  return (
    <ProPageHeader
      data-tasks-header
      pad
      title={t('commandCenter.tabs.tasks')}
      titleTooltip={t('kanban.count', { count: total })}
      subtitle={t('commandCenter.screenSubtitle.tasks', { doing, blocked })}
    >
      <div role="group" aria-label={t('kanban.filterGroupAria')} style={{
        display: 'flex', gap: 6, flex: '1 1 auto', minWidth: 0, overflowX: 'auto'
      }}>
        {chips}
      </div>
      {onQuery && (
        <input
          type="search"
          value={query ?? ''}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t('kanban.search')}
          aria-label={t('kanban.search')}
          className="cth-input"
          style={{ width: 180, flexShrink: 0, fontSize: 12, padding: '4px 8px' }}
        />
      )}
      {onView && (
        <div role="group" aria-label={t('kanban.viewGroupAria')} style={{
          display: 'inline-flex', flexShrink: 0, borderRadius: 'var(--cth-radius-sm)',
          boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline, var(--cth-ink-300))', overflow: 'hidden'
        }}>
          {(['board', 'list', 'cards'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => onView(v)} style={{
              padding: '4px 10px', border: 'none', cursor: 'pointer', fontFamily: 'var(--cth-font-ui)', fontSize: 12,
              fontWeight: view === v ? 700 : 400, color: 'var(--cth-ink-900)',
              background: view === v ? 'var(--cth-chip-active)' : 'transparent'
            }}>{t(v === 'board' ? 'kanban.viewBoard' : v === 'list' ? 'kanban.viewList' : 'kanban.viewCards')}</button>
          ))}
        </div>
      )}
      {agents ? (
        <NewTaskButton agents={agents} />
      ) : (
      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--cth-ink-300)', whiteSpace: 'nowrap', flexShrink: 0 }}>
        {hint}
      </span>
      )}
    </ProPageHeader>
  );
}

/** t-566 S5 (0.5.2 key-001's "+ New task"): the button and its small form. The "For" field decides the
 *  path (newTask.ts): Michael by default = a request to god and NO card; one agent = a card assigned to
 *  them, then a message. defaultOpen exists for the tests only. */
export function NewTaskButton({ agents, defaultOpen = false }: { agents: { id: string; name: string }[]; defaultOpen?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [forAgent, setForAgent] = useState(''); // '' = Michael
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const who = agents.find((a) => a.id === forAgent);
  const send = async () => {
    setBusy(true);
    // t-566 S5b (Kelly's S5 review): a rejected IPC must not leave Send disabled forever with no note.
    try {
      const r = await submitNewTask({ title, detail, forAgent: forAgent || null }, {
        send: (m) => window.cth.hiveSend(m, 'human'),
        addTask: (c) => window.cth.hiveAddTask(c),
        now: () => new Date(),
        newId: () => newTaskId(new Date()),
        subject: t('commandCenter.taskFromHuman'),
        agentBody: (id, tt) => t('kanban.newTaskAgentBody', { id, title: tt })
      });
      if (r.ok) {
        setNote(r.to === 'god' ? t('kanban.newTaskSentGod') : t('kanban.newTaskSentAgent', { id: r.taskId, name: who?.name ?? forAgent }));
        setTitle(''); setDetail('');
      } else setNote(t('kanban.newTaskFailed', { error: r.error }));
    } catch (e) {
      setNote(t('kanban.newTaskFailed', { error: String(e) }));
    } finally {
      setBusy(false);
    }
  };
  const field = { fontSize: 12, padding: '5px 8px', width: '100%', boxSizing: 'border-box' as const };
  return (
    <div style={{ position: 'relative', marginLeft: 'auto', flexShrink: 0 }}>
      <button type="button" data-new-task aria-expanded={open} onClick={() => { setOpen((o) => !o); setNote(null); }} style={{
        padding: '5px 12px', border: 'none', borderRadius: 'var(--cth-radius-sm)', cursor: 'pointer',
        background: 'var(--cth-lemon)', color: 'var(--cth-ink-900)', fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 700
      }}>+ {t('kanban.newTask')}</button>
      {open && (
        <div role="dialog" aria-label={t('kanban.newTask')} data-new-task-form style={{
          position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 30, width: 320, padding: 12,
          display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--cth-surface-card)',
          boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline), 0 6px 18px rgba(0, 0, 0, 0.18)', borderRadius: 'var(--cth-radius-sm)'
        }}>
          <input className="cth-input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label={t('kanban.newTaskTitle')}
            placeholder={t('kanban.newTaskTitlePlaceholder')} style={field} />
          <textarea className="cth-input" value={detail} onChange={(e) => setDetail(e.target.value)} aria-label={t('kanban.newTaskDetail')}
            placeholder={t('kanban.newTaskDetailPlaceholder')} rows={3} style={{ ...field, resize: 'vertical' }} />
          <select className="cth-input" value={forAgent} onChange={(e) => setForAgent(e.target.value)} aria-label={t('kanban.newTaskFor')} style={field}>
            <option value="">{t('kanban.newTaskForGod')}</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <div data-new-task-effect style={{ fontSize: 11, lineHeight: '15px', color: 'var(--cth-ink-500)' }}>
            {forAgent ? t('kanban.newTaskEffectAgent', { name: who?.name ?? forAgent }) : t('kanban.newTaskEffectGod')}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" onClick={() => setOpen(false)} style={{ fontSize: 12, padding: '4px 10px', border: 'none', background: 'transparent', cursor: 'pointer' }}>
              {t('kanban.newTaskCancel')}
            </button>
            <button type="button" data-new-task-send disabled={busy || !title.trim()} onClick={() => { void send(); }} style={{
              fontSize: 12, padding: '4px 12px', border: 'none', borderRadius: 'var(--cth-radius-sm)', cursor: 'pointer',
              background: 'var(--cth-lemon)', color: 'var(--cth-ink-900)', fontWeight: 700
            }}>{t('kanban.newTaskSend')}</button>
          </div>
          {note && <div role="status" style={{ fontSize: 11, color: 'var(--cth-ink-700)' }}>{note}</div>}
        </div>
      )}
    </div>
  );
}
