import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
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
 * methods React only recognizes on a class, hooks have no equivalent. `fallback` is a render
 * prop (not a plain `ReactNode`) so it can be handed the caught error's message and component
 * stack: god's follow-up ask, once the boundary landed — the human can reproduce the crash at
 * will on their machine, so the fallback screen IS the diagnostic surface for whatever the next
 * toggle actually throws, in place of the black screen hiding the same information today.
 */
export interface CaughtError {
  message: string;
  componentStack: string;
}

interface State extends CaughtError {
  hasError: boolean;
}

export class ErrorBoundary extends Component<{ fallback: (caught: CaughtError) => ReactNode; children: ReactNode }, State> {
  state: State = { hasError: false, message: '', componentStack: '' };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { hasError: true, message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // componentDidCatch gets the component stack getDerivedStateFromError never sees, so the
    // fallback's full detail is only complete once this runs — a beat after the fallback's first
    // paint, invisible to the eye. Scope is deliberately just the console + the fallback itself
    // (not a new main-process IPC channel): the ask this card names is "never black again, and
    // show what broke," not a crash-reporting pipeline. componentDidCatch never runs during the
    // SSR renders our own tests use (only a real mounted app reaches it), which is exactly where
    // a real crash needs to land in devtools too.
    this.setState({ componentStack: info.componentStack ?? '' });
    console.error('[ErrorBoundary] a render crashed and was caught:', error, info.componentStack);
  }

  render(): ReactNode {
    return this.state.hasError
      ? this.props.fallback({ message: this.state.message, componentStack: this.state.componentStack })
      : this.props.children;
  }
}

/** The screen shown in place of the crashed tree. Reload is a full `location.reload()` — the
 *  renderer process restarts clean, exactly like the manual F5/Cmd-R an operator would otherwise
 *  reach for; nothing here tries to resume the crashed render, since the whole point of a caught
 *  error is that its component tree is not trusted to keep going.
 *
 *  The details block is the diagnostic surface: an error's own `.message` and a component stack
 *  are call-site names and file locations, never prop VALUES — the same shape `componentDidCatch`
 *  already sends to devtools, just where an operator without devtools open can read and copy it. */
export function AppErrorFallback({ message, componentStack }: CaughtError): ReactNode {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const details = `${message}\n${componentStack}`.trim();
  const copy = () => {
    void navigator.clipboard.writeText(details).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 1200); },
      () => { /* clipboard denied — the text is on screen to select by hand */ }
    );
  };
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--cth-cream-100)'
    }}>
      <div style={{ width: 480, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" title={t('appShell.errorBoundary.title')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <p style={{ margin: 0, fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' }}>
              {t('appShell.errorBoundary.body')}
            </p>
            {details && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--cth-ink-500)' }}>
                  {t('appShell.errorBoundary.detailsLabel')}
                </div>
                <pre data-error-boundary-details style={{
                  margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 11,
                  fontFamily: 'var(--cth-font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                  border: '1px solid var(--cth-ink-200)', padding: 8, color: 'var(--cth-ink-900)'
                }}>{details}</pre>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              {details && (
                <PixelButton variant="secondary" size="md" onClick={copy}>
                  {copied ? `${t('common.copy')} ✓` : t('common.copy')}
                </PixelButton>
              )}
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
