import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { PtyTerminalView } from './PtyTerminalView';
import { disposeTerminal } from './terminalPool';
import { ClaudeAccountsSettings, loginBadgeStyle } from './ClaudeAccountsSettings';
import { CodexAccountsSettings } from './CodexAccountsSettings';
import { PlanSelect, savePlan } from './PlanSelect';
import { planAccountKey } from '@shared/providerPlans';
import { AGENT_PROVIDER_PRESETS, type HarnessConfig } from '@/store/config';
import { classifyEngineAvailability } from '@shared/engineAvailability';
import type { AgentProvider } from '@shared/agentProvider';
import type { AccountLoginState } from '@shared/providerAccounts';
import type { ProviderAccountStatus } from '../../../preload';
import { useAppSkin } from '@/design/skin';

/**
 * Settings → "Cuentas" (t-484). Nicolás's feedback after testing t-481 live
 * (hive/research/t484-accounts-settings-nicolas.png — Cuenta 2 registered and
 * showing logged in): the section should be a general accounts list, one row
 * group per provider the app supports, not Claude-only.
 *
 * Claude Code keeps its EXACT existing flow (list/add/login/default/remove) —
 * <ClaudeAccountsSettings> is mounted unchanged, "the Claude flow stays as it
 * is." Codex got the same multi-account treatment in t-676 and is mounted as
 * its own block (<CodexAccountsSettings>) right below, so the generic rows
 * below exclude it. Every other provider gets ONE row: not-installed shows the
 * install hint already computed for onboarding (classifyEngineAvailability,
 * the same function OnboardingWizard/FloorBackupSection use); installed shows
 * a login state detected by file EXISTENCE only (shared/providerAccounts.ts,
 * main/providerAccounts.ts) — 'unknown' whenever there is no verified signal
 * for that CLI anywhere in this codebase (most of them: see the report), never
 * a guess. A login action exists ONLY for a provider with a verified CLI
 * subcommand — everyone else shows the state with no action, which is honest
 * given what is actually known versus assumed.
 *
 * t-486/487 extended the signal table (grok/opencode/copilot/gemini) and the
 * login commands (grok/opencode/cursor, plus copilot's TUI-internal /login
 * launched via a hint over the bare CLI) — see t486-cli-credentials-jim.md.
 * Crush has no login concept at all (API keys only), so it gets a distinct
 * 'api-key' state and no action.
 */

const groupHeadStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
  color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 2
};

/** Crush's 'api-key' state is not one of loginBadgeStyle's four LoginState
 *  values (that type is Claude's own — see ClaudeAccountsSettings.tsx) — it
 *  borrows the neutral 'missing-dir' look rather than widening a type that
 *  Claude's own component also depends on. */
function stateBadgeStyle(login: AccountLoginState): CSSProperties {
  return loginBadgeStyle(login === 'api-key' ? 'missing-dir' : login);
}

export function AccountsSettings({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [statuses, setStatuses] = useState<ProviderAccountStatus[] | null>(null);
  const [tools, setTools] = useState<Awaited<ReturnType<typeof window.cth.toolsStatus>> | null>(null);
  const [error, setError] = useState('');
  const [plans, setPlans] = useState<Record<string, string>>(config.providerPlans ?? {});
  const choosePlan = async (key: string, id: string) => {
    try { setPlans(await savePlan(key, id)); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const [loginFor, setLoginFor] = useState<{ provider: AgentProvider; label: string; ptyId: string; hintKey?: string } | null>(null);
  const loginForRef = useRef(loginFor);
  loginForRef.current = loginFor;

  const refresh = async () => {
    try {
      const [s, tl] = await Promise.all([window.cth.accountsProviderStatus(), window.cth.toolsStatus()]);
      setStatuses(s);
      setTools(tl);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => { void refresh(); }, []);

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

  const startLogin = async (provider: AgentProvider, label: string, hintKey?: string) => {
    setError('');
    const res = await window.cth.accountsLogin(provider);
    if (!res.ok || !res.ptyId) { setError(res.error ?? t('settings.accounts.loginFailed')); return; }
    setLoginFor({ provider, label, ptyId: res.ptyId, hintKey });
  };

  const otherProviders = AGENT_PROVIDER_PRESETS.filter((p) => p.id !== 'claude' && p.id !== 'custom' && p.id !== 'codex');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <ClaudeAccountsSettings config={config} />

      <div style={{ height: 2, background: 'var(--cth-ink-300)' }} />

      {/* Codex accounts (t-676): promoted out of the generic rows below — it is
          a multi-account provider now, with its own block (same model as the
          Claude one). The generic codex row would only duplicate its default. */}
      <CodexAccountsSettings plans={plans} onPlanChange={(k, id) => void choosePlan(k, id)} />

      <div style={{ height: 2, background: 'var(--cth-ink-300)' }} />

      <div style={groupHeadStyle}>{t('settings.accounts.otherProviders')}</div>
      <div style={{ fontSize: 12, color: 'var(--cth-ink-500)', lineHeight: '16px', marginTop: -8 }}>
        {t('settings.accounts.otherProvidersExplainer')}
      </div>

      {!statuses || !tools ? (
        <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('common.loading')}</span>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {otherProviders.map((p) => {
            const availability = classifyEngineAvailability(tools, p.id);
            const row = statuses.find((s) => s.provider === p.id);
            const installed = availability.state === 'installed';
            return (
              <div
                key={p.id}
                style={{
                  display: 'flex', flexDirection: 'column', gap: 6,
                  padding: '10px 12px',
                  background: 'var(--cth-cream-100)',
                  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, fontSize: 13, color: 'var(--cth-ink-900)' }}>{p.label}</span>
                  {installed ? (
                    <span style={stateBadgeStyle(row?.login ?? 'unknown')}>
                      {t(`settings.accounts.login.${row?.login ?? 'unknown'}`)}
                    </span>
                  ) : (
                    <span style={loginBadgeStyle('missing-dir')}>{t('settings.accounts.notInstalled')}</span>
                  )}
                  <PlanSelect provider={p.id} planKey={planAccountKey(p.id)} plans={plans} onChange={(k, id) => void choosePlan(k, id)} />
                </div>
                {!installed && availability.installCommand && (
                  <code style={{
                    fontFamily: 'var(--cth-font-mono)', fontSize: 11,
                    padding: '4px 6px', background: 'var(--cth-paper-100)',
                    boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', color: 'var(--cth-ink-700)',
                    overflowX: 'auto', whiteSpace: 'pre'
                  }}>{availability.installCommand}</code>
                )}
                {installed && row?.canLogin && (
                  <div>
                    <PixelButton variant="secondary" size="sm" onClick={() => void startLogin(p.id, p.label, row.loginHintKey)}>
                      {t('settings.accounts.login.action')}
                    </PixelButton>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', lineHeight: '15px', fontStyle: 'italic' }}>
        {t('settings.accounts.machineWideNote')}
      </div>

      {error && <span style={{ fontSize: 12, color: 'var(--cth-coral)' }}>{error}</span>}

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
                {t('settings.accounts.loggingIn', { label: loginFor.label })}
              </span>
              <PixelButton variant="ghost" size="sm" onClick={() => void closeLogin()}>
                {t('common.close')}
              </PixelButton>
            </div>
            {loginFor.hintKey && (
              <div style={{ padding: '6px 10px', background: 'var(--cth-lemon-light, #fbeec2)', fontSize: 11, color: 'var(--cth-ink-900)', flexShrink: 0 }}>
                {t(loginFor.hintKey)}
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0 }}>
              <PtyTerminalView ptyId={loginFor.ptyId} embedded />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
