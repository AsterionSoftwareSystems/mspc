import { CSSProperties } from 'react';
import { FORK_NAME, FORK_LONG_NAME, UPSTREAM, ART_CREDIT } from '@shared/fork';

/**
 * Credits — the in-app half of INVARIANT I1.
 *
 * The LimeZu licence requires a LIVE credit, so it needs a surface a user can
 * actually reach, not only a line in the README and a file under assets/. This is
 * that surface, and it reads its strings from `src/shared/fork.ts` so a rename
 * cannot quietly orphan them — renaming is exactly when a credit like this gets
 * lost.
 *
 * Deliberately NOT run through i18n. Every other string in Settings goes through
 * `t()`, but attribution is a licence obligation: a missing key renders as the key
 * itself in this app, and "settings.credits.limezu" on the credits screen is a
 * breach, not a cosmetic bug. English text that cannot go missing beats a
 * translatable string that can.
 */
export function CreditsSection() {
  const open = (url: string) => { void window.cth.openExternal(url); };
  const link: CSSProperties = {
    color: 'var(--cth-ink-900)', textDecoration: 'underline', cursor: 'pointer'
  };
  return (
    <div>
      <div style={{
        fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
        color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 10
      }}>
        Credits
      </div>
      <div style={{ fontSize: 13, lineHeight: '20px', color: 'var(--cth-ink-700)' }}>
        <div style={{ marginBottom: 8 }}>
          <strong>{FORK_NAME}</strong> by {FORK_LONG_NAME} is a private fork of{' '}
          <span style={link} onClick={() => open(UPSTREAM.repo)}>{UPSTREAM.name}</span>{' '}
          {UPSTREAM.tag} ({UPSTREAM.commit}), {UPSTREAM.licence} © 2026 {UPSTREAM.author}.
        </div>
        <div>
          Pixel art: <strong>{ART_CREDIT.work}</strong> by{' '}
          <span style={link} onClick={() => open(ART_CREDIT.url)}>{ART_CREDIT.author}</span>,
          used under the Complete Version licence.
        </div>
      </div>
    </div>
  );
}
