import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';

/**
 * t-887 (P0, 0.4.658): the renderer had NO error boundary anywhere — measured, not assumed
 * (`git grep -E 'componentDidCatch|ErrorBoundary|getDerivedStateFromError' src/renderer` was
 * empty). One uncaught render-phase throw anywhere in the tree (the human's trigger: disabling
 * Teams/discovery) unmounted the WHOLE app with nothing left on screen — no fallback, no way
 * back short of a hard relaunch. This is the missing safety net: whatever throws next, the
 * window shows a message and a way out instead of going black.
 *
 * A class component on purpose — `getDerivedStateFromError`/`componentDidCatch` are lifecycle
 * methods React only recognizes on a class, hooks have no equivalent. It renders `fallback`
 * (a plain function component below, so it can use `useTranslation` like everything else) rather
 * than building its own JSX, so the boundary itself carries no user-visible strings to keep in
 * sync with the i18n guard.
 */
export class ErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Scope is deliberately just the console here (not a new main-process IPC channel): the ask
    // this card names is "never black again," not a crash-reporting pipeline. componentDidCatch
    // is a commit-phase lifecycle — it never runs during the SSR renders our own tests use, only
    // in a real mounted app, which is exactly where a real crash needs to land in devtools.
    console.error('[ErrorBoundary] a render crashed and was caught:', error, info.componentStack);
  }

  render(): ReactNode {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

/** The screen shown in place of the crashed tree. Reload is a full `location.reload()` — the
 *  renderer process restarts clean, exactly like the manual F5/Cmd-R an operator would otherwise
 *  reach for; nothing here tries to resume the crashed render, since the whole point of a caught
 *  error is that its component tree is not trusted to keep going. */
export function AppErrorFallback(): ReactNode {
  const { t } = useTranslation();
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--cth-cream-100)'
    }}>
      <div style={{ width: 420, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" title={t('appShell.errorBoundary.title')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <p style={{ margin: 0, fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' }}>
              {t('appShell.errorBoundary.body')}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <PixelButton variant="primary" size="md" onClick={() => window.location.reload()}>
                {t('appShell.errorBoundary.reload')}
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
