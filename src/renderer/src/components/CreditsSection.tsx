import { CSSProperties } from 'react';
import { FORK_NAME, UPSTREAM, ART_CREDIT } from '@shared/fork';
import { useTranslation } from 'react-i18next';

/**
 * Credits — the in-app half of INVARIANT I1.
 *
 * The LimeZu licence requires a LIVE credit, so it needs a surface a user can
 * actually reach, not only a line in the README and a file under assets/. This is
 * that surface, and it reads its strings from `src/shared/fork.ts` so a rename
 * cannot quietly orphan them — renaming is exactly when a credit like this gets
 * lost.
 *
 * The connecting words are translated (t-590 S9), but every attribution call passes
 * its English as t()'s default value: attribution is a licence obligation, and a
 * missing key would otherwise render as the key itself — "credits.pixelArt" on the
 * credits screen is a breach, not a cosmetic bug. With the default, a missing key
 * reads the English line instead. The names (FORK_NAME, UPSTREAM, ART_CREDIT) and the
 * licence's own name, "Complete Version", are never translated.
 */
export function CreditsSection() {
  const { t } = useTranslation();
  // A REAL <a href>, with the navigation cancelled. The href is what makes the
  // URL observable: copyable, openable in a new tab, and visible to anything that
  // reads the DOM for links — a <span onClick> emits no URL at all. The click
  // itself must still go to the OS browser, so preventDefault stops the in-app
  // navigation first. That preventDefault is load-bearing: main's
  // `setWindowOpenHandler` sends ctrl/middle-click to the browser, and since
  // t-526 its `will-navigate` guard CANCELS a plain click left to its default —
  // so without this handler the link would do nothing at all.
  const open = (url: string) => { void window.cth.openExternal(url); };
  const openFromAnchor = (e: { preventDefault: () => void }, url: string) => {
    e.preventDefault();
    open(url);
  };
  const link: CSSProperties = {
    color: 'var(--cth-ink-900)', textDecoration: 'underline', cursor: 'pointer'
  };
  return (
    <div>
      <div style={{
        fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
        color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 10
      }}>
        {t('credits.title')}
      </div>
      <div style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-700)' }}>
        <div style={{ marginBottom: 8 }}>
          <strong>{FORK_NAME}</strong> {t('credits.forkOf', 'is a private fork of')}{' '}
          <a
            href={UPSTREAM.repo}
            rel="noreferrer"
            className="cth-hoverable"
            style={link}
            onClick={(e) => openFromAnchor(e, UPSTREAM.repo)}
          >{UPSTREAM.name}</a>{' '}
          {UPSTREAM.tag} ({UPSTREAM.commit}), {UPSTREAM.licence} © 2026 {UPSTREAM.author}.
        </div>
        <div>
          {t('credits.pixelArt', 'Pixel art:')} <strong>{ART_CREDIT.work}</strong> {t('credits.by', 'by')}{' '}
          <a
            href={ART_CREDIT.url}
            rel="noreferrer"
            className="cth-hoverable"
            style={link}
            onClick={(e) => openFromAnchor(e, ART_CREDIT.url)}
          >{ART_CREDIT.author}</a>{t('credits.usedUnder', ', used under the Complete Version licence.')}
        </div>
      </div>
    </div>
  );
}
