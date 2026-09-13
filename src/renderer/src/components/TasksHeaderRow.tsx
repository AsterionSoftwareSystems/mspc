import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * t-566 S1 (Nicolás's markup, like 0.5.2 key-001): under Pro the Tasks page's header is ONE row:
 * "Tasks · N in progress · N blocked", the filter chips, and (until S5's "+ New task") the
 * new-work hint. It replaces the panel's agent strip and title row (CommandCenterPanel's
 * own-header set, t-551) and the board's old toolbar + chip row. Office never renders it.
 * The "N tasks" count moves into the title's tooltip.
 */
export function TasksHeaderRow({ doing, blocked, total, chips, hint }: {
  doing: number;
  blocked: number;
  total: number;
  chips: ReactNode;
  hint: string;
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
      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--cth-ink-300)', whiteSpace: 'nowrap', flexShrink: 0 }}>
        {hint}
      </span>
    </div>
  );
}
