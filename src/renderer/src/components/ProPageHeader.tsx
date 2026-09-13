import type { ReactNode } from 'react';

/**
 * t-582 (Nicolás, 2026-09-13-nicolas-headers-like-automatizaciones.png): the Pro page header. It is the header
 * Automatizaciones has had since t-551, made one component so every page that is not an agent looks the same:
 *  - a bold title (the UI font, 15px, weight 600), the page's subtitle beside it, and the page's own controls inline
 *    on the same row, wrapping onto a second line in a narrow panel;
 *  - no frame and no rule under it: the page flows (CommandCenterPanel drops the panel's frame line on these pages).
 * `pad` gives it Command Center's page padding; without it (Automatizaciones, inside its own padded Scroll) it keeps
 * t-551's bottom margin. `capitalize` shows a lowercase tab label ("memoria") as before ("Memoria").
 * `titleTooltip` (t-582b) is an optional hover title on the bold title span — Tareas keeps its "N tasks" count
 * there, where its old t-566 title carried it. Omitted everywhere else, so every other page is byte-identical.
 */
export function ProPageHeader({ title, subtitle, children, pad = false, capitalize = false, titleTooltip, ...data }: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
  pad?: boolean;
  capitalize?: boolean;
  titleTooltip?: string;
} & { [attr: `data-${string}`]: string | boolean | undefined }) {
  return (
    <div data-pro-page-header {...data} style={{
      display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, minWidth: 0,
      ...(pad ? { padding: '10px 10px 8px', flexShrink: 0 } : { marginBottom: 10 })
    }}>
      <span data-pro-page-title title={titleTooltip} style={{
        fontFamily: 'var(--cth-font-ui)', fontSize: 15, fontWeight: 600, lineHeight: '20px', color: 'var(--cth-ink-900)',
        flexShrink: 0, ...(capitalize ? { textTransform: 'capitalize' as const } : {})
      }}>{title}</span>
      {subtitle !== undefined && (
        <span data-pro-page-subtitle style={{
          fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)',
          minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
        }}>{subtitle}</span>
      )}
      {children}
    </div>
  );
}
