import { PixelPanel } from '@/components/PixelPanel';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { useTranslation } from 'react-i18next';

/**
 * t-730 — the Pro view's own "waiting for a terminal" state.
 *
 * Pro is a terminal filling the frame, and it cannot be drawn until a live PTY
 * exists (FullscreenTerminal returns null without one). What used to fill that
 * gap was the CLASSIC FLOOR: a profile that works in Pro opened in Chill, sat
 * there for a median 7s — minutes while main was stalled — and then jumped into
 * Pro on its own. Nicolás asked for the two to be independent, and they are not
 * the same request as "make the wait shorter": the wait is legitimate, showing
 * the OTHER view during it is not.
 *
 * So this is deliberately not a spinner over the floor. It is the Pro shell with
 * nothing in it yet, which is what the app actually is at that moment.
 *
 * It reuses the existing `appShell.waking.*` copy rather than adding keys: the
 * sidebar already says exactly this while god boots, and one more locale key per
 * language buys nothing a shared one does not already say.
 */
export function ProStarting() {
  const godName = useResolvedGodName();
  const { t } = useTranslation();
  return (
    <PixelPanel variant="default" noPadding style={{
      height: '100%',
      display: 'flex', flexDirection: 'column',
      justifyContent: 'center', alignItems: 'center', gap: 12, padding: 16
    }}>
      <div style={{
        fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px',
        color: 'var(--cth-ink-500)'
      }}>{t('appShell.waking.title')}</div>
      <p style={{ margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--cth-ink-700)' }}>
        {t('appShell.waking.line1', { godName })}<br />
        {t('appShell.waking.line2')}
      </p>
    </PixelPanel>
  );
}
