import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { PtyTerminalView } from './PtyTerminalView';
import { disposeTerminal } from './terminalPool';
import { PlanSelect, savePlan } from './PlanSelect';
import { planAccountKey } from '@shared/providerPlans';
import { loginBadgeStyle } from './ClaudeAccountsSettings';
import type { CodexAccountEntry } from '../../../preload';
import { useAppSkin } from '@/design/skin';

/**
 * Codex accounts (t-676) — the codex counterpart of ClaudeAccountsSettings
 * (t-480). An account is a DIRECTORY under ~/.codex-accounts/<name>/ holding its
 * own `codex login`; ~/.codex stays the default account. The registry IS the
 * filesystem: there is no "add" here — an account appears when its folder
 * appears (operators manage the dirs; v1 has no remove/rename either). Each row
 * shows its login state, probed by file EXISTENCE only (shared/codexAccounts.ts),
 * and a login button that runs the CLI's own `codex login` in an ephemeral PTY
 * with CODEX_HOME pointed at the account dir — the app never sees a token.
 *
 * Deliberately NOT built here (same discipline as ClaudeAccountsSettings):
 * rename/remove, and any path input. Nothing here forecloses a future card.
 */

const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
  color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 2
};

export function CodexAccountsSettings({ plans, onPlanChange }: { plans: Record<string, string>; onPlanChange: (key: string, id: string) => void }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [accounts, setAccounts] = useState<CodexAccountEntry[] | null>(null);
  const [error, setError] = useState('');
  // The account currently mid-login: its ephemeral `codex login` PTY is shown
  // inline until it exits, then this closes itself and the list re-probes.
  const [loginFor, setLoginFor] = useState<{ name: string; ptyId: string } | null>(null);
  const loginForRef = useRef(loginFor);
  loginForRef.current = loginFor;

  const refresh = async () => {
    try {
      setAccounts(await window.cth.codexAccountsList());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => { void refresh(); }, []);

  // Whichever account is mid-login, watch its PTY for exit and close+reprobe —
  // covers both a completed `codex login` and the user killing it via Ctrl-C.
  useEffect(() => {
    if (!loginFor) return;
    const off = window.cth.onPtyExit(loginFor.ptyId, () => {
      if (loginForRef.current?.ptyId !== loginFor.ptyId) return; // a newer login started
      disposeTerminal(loginFor.ptyId);
      setLoginFor(null);
      void refresh();
    });
    return off;
  }, [loginFor?.ptyId]);

  const closeLogin = async () => {
    if (!loginFor) return;
    await window.cth.killPty(loginFor.ptyId);
    disposeTerminal(loginFor.ptyId);
    setLoginFor(null);
    void refresh();
  };

  const startLogin = async (name: string) => {
    setError('');
    const res = await window.cth.codexAccountsLogin(name);
    if (!res.ok || !res.ptyId) { setError(res.error ?? t('settings.accounts.loginFailed')); return; }
    setLoginFor({ name, ptyId: res.ptyId });
  };

  if (!accounts) {
    return <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('common.loading')}</div>;
  }

  const row = (entry: CodexAccountEntry, label: string, extra?: ReactNode) => (
    <div
      key={entry.name}
      style={{
        display: 'flex', flexDirection: 'column', gap: 6,
        padding: '10px 12px',
        background: 'var(--cth-cream-100)',
        boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ flex: 1, fontSize: 13, color: 'var(--cth-ink-900)' }}>{label}</span>
        <span style={loginBadgeStyle(entry.login)}>{t(`settings.codexAccounts.login.${entry.login}`)}</span>
        {extra}
      </div>
      {entry.login !== 'logged-in' && (
        <div>
          <PixelButton variant="secondary" size="sm" onClick={() => void startLogin(entry.name)}>
            {t('settings.accounts.login.action')}
          </PixelButton>
        </div>
      )}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={headStyle}>{t('settings.codexAccounts.heading')}</div>
      <div style={{ fontSize: 12, color: 'var(--cth-ink-500)', lineHeight: '16px' }}>
        {t('settings.codexAccounts.explainer')}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {accounts.map((entry) => entry.name === 'default'
          ? row(entry, t('settings.codexAccounts.default'),
              <PlanSelect provider="codex" planKey={planAccountKey('codex')} plans={plans} onChange={onPlanChange} />)
          : row(entry, entry.name))}
      </div>

      {error && <span style={{ fontSize: 12, color: 'var(--cth-coral)' }}>{error}</span>}

      {/* Login overlay: a REAL terminal running `codex login` (it prints a
          URL/code the user has to act on). Ephemeral — torn down on exit or
          on close, never left running behind the settings screen. */}
      {loginFor && (
        <div
          onClick={() => void closeLogin()}
          style={{
            position: 'fixed', inset: 0, zIndex: 600,
            background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}
        >
          <div onClick={(e) => e.stopPropagation()} style={{
            width: 640, maxWidth: '92vw', height: 420, maxHeight: '80vh',
            display: 'flex', flexDirection: 'column',
            background: 'var(--cth-ink-900)',
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-500)'
          }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
              background: 'var(--cth-ink-700)', flexShrink: 0
            }}>
              <span style={{ flex: 1, fontSize: 12, color: 'var(--cth-cream-100)' }}>
                {t('settings.accounts.loggingIn', { label: loginFor.name })}
              </span>
              <PixelButton variant="ghost" size="sm" onClick={() => void closeLogin()}>
                {t('common.close')}
              </PixelButton>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <PtyTerminalView ptyId={loginFor.ptyId} embedded />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
