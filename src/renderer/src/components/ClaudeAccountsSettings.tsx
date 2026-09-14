import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import i18n, { LANGUAGES } from '@/i18n';
import { accountLabel } from '@/i18n/accountLabel';
import { PixelButton } from './PixelButton';
import { PtyTerminalView } from './PtyTerminalView';
import { disposeTerminal } from './terminalPool';
import type { HarnessConfig } from '@/store/config';
import { planAccountKey } from '@shared/providerPlans';
import { PlanSelect, savePlan } from './PlanSelect';
import type { ClaudeProfilesListing, LoginState } from '../../../preload';
import { useAppSkin } from '@/design/skin';

/** t-590 S14: a default account label in the UI language (see i18n/accountLabel.ts). */
function shownLabel(p: { id: string; label: string }, t: TFunction): string {
  return accountLabel(p, t, (n) => LANGUAGES.map((l) => i18n.getFixedT(l.code)('mainUi.accountN', { n })));
}

/**
 * Claude accounts (t-480, design t-478 by Jim, decisions approved by Nicolás).
 * A profile is a NAMED CLAUDE_CONFIG_DIR with its own CLI login; this surface
 * lists them with their login state and can create+log in a new one — the app
 * never sees, stores or copies a token (main/claudeProfiles.ts probes login by
 * file EXISTENCE only). Scope note from god (2026-09-11): list + add + login +
 * login state ARE in t-481, not deferred to a later stage.
 *
 * Deliberately NOT built here: rename, and a "register an existing folder"
 * path input beyond the one-click claude-alt adoption. Neither was asked for;
 * both map onto already-exposed IPC (claudeProfilesRename, claudeProfilesAdd
 * with a configDir) if a future card wants them — nothing here forecloses it.
 */

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '6px 8px 4px',
  background: 'var(--cth-paper-100)',
  border: 'none',
  fontFamily: 'var(--cth-font-ui)',
  fontSize: 13,
  color: 'var(--cth-ink-900)',
  outline: 'none',
  borderRadius: 'var(--cth-radius-control)'
};
const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
  color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 2
};

/** Exported for AccountsSettings.tsx (t-484): the generic provider rows use
 *  the SAME badge look, keyed by the same LoginState shape (their 3-value
 *  AccountLoginState is a subset — 'logged-in'|'logged-out'|'unknown'). */
export function loginBadgeStyle(state: LoginState): CSSProperties {
  const byState: Record<LoginState, { bg: string; ring: string }> = {
    'logged-in': { bg: 'var(--cth-mint-light)', ring: 'var(--cth-mint)' },
    'logged-out': { bg: 'var(--cth-coral-light)', ring: 'var(--cth-coral)' },
    // macOS keeps the token in the Keychain — a missing marker file proves
    // nothing there, so this state is neither "logged in" nor "logged out".
    'unknown': { bg: 'var(--cth-lemon-light, #fbeec2)', ring: 'var(--cth-lemon)' },
    'missing-dir': { bg: 'var(--cth-cream-200)', ring: 'var(--cth-ink-300)' }
  };
  const c = byState[state];
  return {
    padding: '2px 8px 1px',
    background: c.bg,
    boxShadow: `inset 0 0 0 1px ${c.ring}`,
    fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '14px',
    color: 'var(--cth-ink-900)', textTransform: 'uppercase', flexShrink: 0
  };
}

export function ClaudeAccountsSettings({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [listing, setListing] = useState<ClaudeProfilesListing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [plans, setPlans] = useState<Record<string, string>>(config.providerPlans ?? {});
  const choosePlan = async (key: string, id: string) => {
    try { setPlans(await savePlan(key, id)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  // The account currently mid-login: its ephemeral `claude /login` PTY is
  // shown inline (a real terminal — /login prints a URL/code to interact
  // with) until it exits, then this closes itself and the list re-probes.
  const [loginFor, setLoginFor] = useState<{ id: string; label: string; ptyId: string } | null>(null);
  const loginForRef = useRef(loginFor);
  loginForRef.current = loginFor;

  const refresh = async () => {
    try {
      const l = await window.cth.claudeProfilesList();
      setListing(l);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => { void refresh(); }, []);

  // Whichever account is mid-login, watch its PTY for exit and close+reprobe —
  // covers both a normal `/login` completion and the user killing it via Ctrl-C.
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

  const startLogin = async (id: string, label: string) => {
    setError('');
    const res = await window.cth.claudeProfilesLogin(id);
    if (!res.ok || !res.ptyId) { setError(res.error ?? t('settings.claudeAccounts.loginFailed')); return; }
    setLoginFor({ id, label, ptyId: res.ptyId });
  };

  const addAccount = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await window.cth.claudeProfilesAdd({});
      if (!res.ok) { setError(res.error); return; }
      await refresh();
      await startLogin(res.profile.id, shownLabel(res.profile, t));
    } finally {
      setBusy(false);
    }
  };

  const registerLegacy = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await window.cth.claudeProfilesRegisterLegacy();
      if (!res.ok) { setError(res.error); return; }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const setDefault = async (id: string | null) => {
    setError('');
    const res = await window.cth.claudeProfilesSetDefault(id);
    if (!res.ok) { setError(res.error ?? t('settings.claudeAccounts.setDefaultFailed')); return; }
    await refresh();
  };

  const remove = async (id: string) => {
    await window.cth.claudeProfilesRemove(id);
    setPendingRemove(null);
    await refresh();
  };

  if (!listing) {
    return <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('common.loading')}</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={headStyle}>{t('settings.claudeAccounts.heading')}</div>
      <div style={{ fontSize: 12, color: 'var(--cth-ink-500)', lineHeight: '16px' }}>
        {t('settings.claudeAccounts.explainer')}
      </div>

      {/* The CLI's own login — always account 1, never a config entry. Shown
          for context (it's what "Default" means when no profile is default). */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '8px 10px', background: 'var(--cth-cream-100)',
        boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
      }}>
        <span style={{ flex: 1, fontSize: 13, color: 'var(--cth-ink-900)' }}>
          {t('settings.claudeAccounts.builtin')}
        </span>
        <span style={loginBadgeStyle(listing.builtin.login)}>
          {t(`settings.claudeAccounts.login.${listing.builtin.login}`)}
        </span>
        <PlanSelect provider="claude" planKey={planAccountKey('claude')} plans={plans} onChange={(k, id) => void choosePlan(k, id)} />
      </div>

      {listing.profiles.length === 0 ? (
        <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('settings.claudeAccounts.empty')}</span>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {listing.profiles.map((p) => (
            <div
              key={p.id}
              style={{
                display: 'flex', flexDirection: 'column', gap: 6,
                padding: '10px 12px',
                background: 'var(--cth-cream-100)',
                boxShadow: `inset 0 0 0 ${p.isDefault ? 1.5 : 1}px ${p.isDefault ? 'var(--cth-ink-500)' : 'var(--cth-ink-100)'}`
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ flex: 1, fontSize: 13, color: 'var(--cth-ink-900)' }}>
                  {shownLabel(p, t)}{p.isDefault ? ` (${t('settings.claudeAccounts.isDefault')})` : ''}
                </span>
                <span style={loginBadgeStyle(p.login)}>{t(`settings.claudeAccounts.login.${p.login}`)}</span>
                <PlanSelect provider="claude" planKey={planAccountKey('claude', p.id)} plans={plans} onChange={(k, id) => void choosePlan(k, id)} />
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <PixelButton variant="secondary" size="sm" onClick={() => void startLogin(p.id, shownLabel(p, t))}>
                  {t('settings.claudeAccounts.login.action')}
                </PixelButton>
                {!p.isDefault && (
                  <PixelButton variant="secondary" size="sm" onClick={() => void setDefault(p.id)}>
                    {t('settings.claudeAccounts.makeDefault')}
                  </PixelButton>
                )}
                {p.isDefault && (
                  <PixelButton variant="secondary" size="sm" onClick={() => void setDefault(null)}>
                    {t('settings.claudeAccounts.clearDefault')}
                  </PixelButton>
                )}
                <div style={{ flex: 1 }} />
                <PixelButton
                  variant={pendingRemove === p.id ? 'destructive' : 'ghost'}
                  size="sm"
                  onClick={() => (pendingRemove === p.id ? void remove(p.id) : setPendingRemove(p.id))}
                >
                  {pendingRemove === p.id ? t('settings.connections.sure') : t('common.delete')}
                </PixelButton>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* claude-alt adoption (Stanley's note): only offered when the folder
          exists and is not already a registered profile. */}
      {listing.legacy && !listing.legacy.registered && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 10px', background: 'var(--cth-lemon-light, #fbeec2)',
          boxShadow: 'inset 0 0 0 1px var(--cth-lemon)'
        }}>
          <span style={{ flex: 1, fontSize: 12, color: 'var(--cth-ink-900)' }}>
            {t('settings.claudeAccounts.legacyFound')}
          </span>
          <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => void registerLegacy()}>
            {t('settings.claudeAccounts.legacyRegister')}
          </PixelButton>
        </div>
      )}

      <div>
        <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => void addAccount()}>
          {t('settings.claudeAccounts.add')}
        </PixelButton>
      </div>

      {error && <span style={{ fontSize: 12, color: 'var(--cth-coral)' }}>{error}</span>}

      {/* Login overlay: a REAL terminal running `claude /login` (it prints a
          URL/code the user has to act on). Ephemeral — torn down on exit or
          on close, never left running behind the modal. */}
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
                {t('settings.claudeAccounts.loggingIn', { label: loginFor.label })}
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
