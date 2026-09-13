import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * t-566 S1 (Nicolás's markup, like 0.5.2 key-001): under Pro the Tasks page's header is ONE row:
 * "Tasks · N in progress · N blocked", the filter chips, and (until S5's "+ New task") the
 * new-work hint. It replaces the panel's agent strip and title row (CommandCenterPanel's
 * own-header set, t-551) and the board's old toolbar + chip row. Office never renders it.
 * The "N tasks" count moves into the title's tooltip.
 */
export function TasksHeaderRow({ doing, blocked, total, chips, hint, query, onQuery, view, onView }: {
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
}) {
  const { t } = useTranslation();
  return (
    <div data-tasks-header style={{
      display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', flexShrink: 0, minWidth: 0,
      borderBottom: '1px solid var(--cth-border-hairline, var(--cth-ink-300))'
    }}>
      <span title={t('kanban.count', { count: total })} style={{
        fontFamily: 'var(--cth-font-display)', fontSize: 14, lineHeight: '20px', color: 'var(--cth-ink-900)', flexShrink: 0
      }}>
        {t('commandCenter.tabs.tasks')}
      </span>
      <span style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-500)', whiteSpace: 'nowrap', flexShrink: 0 }}>
        {t('commandCenter.screenSubtitle.tasks', { doing, blocked })}
      </span>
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
      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--cth-ink-300)', whiteSpace: 'nowrap', flexShrink: 0 }}>
        {hint}
      </span>
    </div>
  );
}
