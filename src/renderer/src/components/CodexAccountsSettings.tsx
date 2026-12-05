import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { PtyTerminalView } from './PtyTerminalView';
import { disposeTerminal } from './terminalPool';
import { PlanSelect, savePlan } from './PlanSelect';
import { planAccountKey } from '@shared/providerPlans';
import { AccountAliasField, loginBadgeStyle } from './ClaudeAccountsSettings';
import { labelWithIdentity } from '@shared/claudeProfiles';
import type { CodexAccountEntry } from '../../../preload';
import { useAppSkin } from '@/design/skin';

/**
 * Codex accounts (t-676; add/remove t-696) — the codex counterpart of
 * ClaudeAccountsSettings (t-480). An account is a DIRECTORY under
 * ~/.codex-accounts/<name>/ holding its own `codex login`; ~/.codex stays the
 * default account. The registry IS the filesystem, so the app-managed add
 * (t-696) creates the EMPTY 0700 account dir and the remove MOVES it into
 * ~/.codex-accounts/.trash (never a delete) — no folder hand-made on disk, no
 * rename (still v1). Each row
 * shows its login state, probed by file EXISTENCE only (shared/codexAccounts.ts),
 * and a login button that runs the CLI's own `codex login` in an ephemeral PTY
 * with CODEX_HOME pointed at the account dir — the app never sees a token. Add
 * chains straight into the login, exactly like ClaudeAccountsSettings.
 *
 * t-948: each row shows the account's name (an alias kept in the config — the
 * folder keeps its slug) and WHO is logged in (the email from the login, read in
 * main/accountIdentity.ts); the name can be set in place and in the login overlay.
 *
 * Deliberately NOT built here (same discipline as ClaudeAccountsSettings): any
 * path input. Nothing here forecloses a future card.
 */

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '6px 8px 4px',
  background: 'var(--cth-paper-100)',
  border: 'none',
  fontFamily: 'var(--cth-font-mono)',
  fontSize: 13,
  color: 'var(--cth-ink-900)',
  borderRadius: 'var(--cth-radius-control)'
};
const headStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 8, lineHeight: '12px',
  color: 'var(--cth-ink-500)', textTransform: 'uppercase', marginBottom: 2
};

export function CodexAccountsSettings({ plans, onPlanChange }: { plans: Record<string, string>; onPlanChange: (key: string, id: string) => void }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [accounts, setAccounts] = useState<CodexAccountEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // t-696 add: the inline row (no modal — same surface as the rows) where the
  // operator types a name; the shared sanitizer lowercases it into the slug the
  // list then shows.
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  // t-696 remove: two-click confirm, keyed by account name, same shape as
  // ClaudeAccountsSettings' pendingRemove.
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  // The account currently mid-login: its ephemeral `codex login` PTY is shown
  // inline until it exits, then this closes itself and the list re-probes.
  const [loginFor, setLoginFor] = useState<{ name: string; ptyId: string } | null>(null);
  // t-948: the account whose name is being edited in place.
  const [renaming, setRenaming] = useState<string | null>(null);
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

  // t-696: create the account dir in main (the registry IS the filesystem), then
  // chain straight into the CLI's own login — the same add→login shape as
  // ClaudeAccountsSettings.addAccount, and exactly what Nicolás expected.
  const addAccount = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await window.cth.codexAccountsAdd(newName);
      if (!res.ok) { if (res.error) setError(res.error); return; }
      setAdding(false);
      setNewName('');
      await refresh();
      if (res.name) await startLogin(res.name);
    } finally {
      setBusy(false);
    }
  };

  // t-696: move the account dir into ~/.codex-accounts/.trash in main (never a
  // delete; the default account is refused server-side and never offered a
  // button here). The confirm click SAYS trash, so nobody reads it as a wipe.
  const remove = async (name: string) => {
    const res = await window.cth.codexAccountsRemove(name);
    setPendingRemove(null);
    if (!res.ok) { if (res.error) setError(res.error); return; }
    await refresh();
  };

  /** t-948: name an account; an empty name clears it (the folder name shows again). */
  const rename = async (name: string, label: string) => {
    setError('');
    const res = await window.cth.codexAccountsRename(name, label);
    if (!res.ok) { setError(res.error ?? t('settings.accounts.aliasFailed')); return; }
    setRenaming(null);
    await refresh();
  };
  const baseLabel = (entry: CodexAccountEntry) => entry.label ?? (entry.name === 'default' ? t('settings.codexAccounts.default') : entry.name);

  if (!accounts) {
    return <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('common.loading')}</div>;
  }

  const row = (entry: CodexAccountEntry, label: string, extra?: ReactNode, actions?: ReactNode) => (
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
        <span style={{ flex: 1, fontSize: 13, color: 'var(--cth-ink-900)' }}>{labelWithIdentity(label, entry.identity)}</span>
        <span style={loginBadgeStyle(entry.login)}>{t(`settings.codexAccounts.login.${entry.login}`)}</span>
        {extra}
      </div>
      {renaming === entry.name && (
        <AccountAliasField allowEmpty initial={entry.label ?? ''} onSave={(l) => rename(entry.name, l)} />
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {entry.login !== 'logged-in' && (
          <PixelButton variant="secondary" size="sm" onClick={() => void startLogin(entry.name)}>
            {t('settings.accounts.login.action')}
          </PixelButton>
        )}
        <PixelButton variant="secondary" size="sm" onClick={() => setRenaming(renaming === entry.name ? null : entry.name)}>
          {t('settings.accounts.aliasEdit')}
        </PixelButton>
        <div style={{ flex: 1 }} />
        {actions}
      </div>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={headStyle}>{t('settings.codexAccounts.heading')}</div>
      <div style={{ fontSize: 12, color: 'var(--cth-ink-500)', lineHeight: '16px' }}>
        {t('settings.codexAccounts.explainer')}
      </div>
      <CodexCliUpdateRow />
      <CodexPoolSection />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {accounts.map((entry) => entry.name === 'default'
          ? row(entry, baseLabel(entry),
              <PlanSelect provider="codex" planKey={planAccountKey('codex')} plans={plans} onChange={onPlanChange} />)
          // t-696: named accounts carry the per-row remove — two-click confirm,
          // and withheld while that account's login PTY is live (loginFor).
          : row(entry, baseLabel(entry), undefined,
              loginFor?.name === entry.name ? undefined : (
                <PixelButton
                  variant={pendingRemove === entry.name ? 'destructive' : 'ghost'}
                  size="sm"
                  onClick={() => (pendingRemove === entry.name ? void remove(entry.name) : setPendingRemove(entry.name))}
                >
                  {pendingRemove === entry.name ? t('settings.codexAccounts.removeConfirm') : t('common.delete')}
                </PixelButton>
              )))}
      </div>

      {/* t-696 add: an inline row (not a modal). The sanitizer lowercases the
          typed name; the refusal errors (invalid / duplicate) render in the
          shared error span below. A successful add chains into the login. */}
      {adding ? (
        <div style={{
          display: 'flex', flexDirection: 'column', gap: 6,
          padding: '10px 12px',
          background: 'var(--cth-cream-100)',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
        }}>
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && newName.trim() && !busy) void addAccount(); }}
            placeholder={t('settings.codexAccounts.addPrompt')}
            style={inputStyle}
          />
          <div style={{ display: 'flex', gap: 6 }}>
            <PixelButton variant="primary" size="sm" disabled={busy || !newName.trim()} onClick={() => void addAccount()}>
              {t('settings.codexAccounts.addCreate')}
            </PixelButton>
            <PixelButton variant="ghost" size="sm" disabled={busy} onClick={() => { setAdding(false); setNewName(''); }}>
              {t('common.cancel')}
            </PixelButton>
          </div>
        </div>
      ) : (
        <div>
          <PixelButton variant="primary" size="sm" disabled={busy} onClick={() => { setError(''); setAdding(true); }}>
            {t('settings.codexAccounts.add')}
          </PixelButton>
        </div>
      )}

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
            {/* t-948: name the account in the same step as its login. */}
            <div style={{ display: 'flex', padding: '6px 10px', background: 'var(--cth-ink-700)', flexShrink: 0 }}>
              <AccountAliasField
                dark
                allowEmpty
                initial={accounts.find((a) => a.name === loginFor.name)?.label ?? ''}
                onSave={(l) => rename(loginFor.name, l)}
              />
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

/** t-2138 (A): the harness-managed Codex CLI update. A worker's own updater cannot run inside its
 *  sandbox, and its startup update prompt is a menu that blocks delivery, so the app does it:
 *  versions shown, one click, never while a Codex agent is mid-turn, agents resumed afterwards. */
function CodexCliUpdateRow() {
  const { t } = useTranslation();
  const [st, setSt] = useState<Awaited<ReturnType<typeof window.cth.codexUpdateStatus>> | null>(null);
  const [checking, setChecking] = useState(false);
  const [running, setRunning] = useState(false);
  const [msg, setMsg] = useState('');
  const check = async () => {
    setChecking(true);
    try { setSt(await window.cth.codexUpdateStatus()); } catch (e) { setMsg(String(e)); } finally { setChecking(false); }
  };
  useEffect(() => { void check(); }, []);
  const update = async () => {
    setRunning(true); setMsg('');
    try {
      const r = await window.cth.codexUpdate();
      setMsg(r.ok
        ? t('settings.codexAccounts.cliUpdated', { version: r.installed ?? '?', count: r.restarted?.length ?? 0 })
        : t('settings.codexAccounts.cliUpdateFailed', { error: r.error ?? '' }));
    } finally { setRunning(false); void check(); }
  };
  const installed = st?.installed ?? t('settings.accounts.notInstalled');
  const line = !st ? t('settings.codexAccounts.cliChecking')
    : st.plan.action === 'none' && st.latest && st.installed ? t('settings.codexAccounts.cliUpToDate', { version: st.installed })
    : st.latest ? t('settings.codexAccounts.cliUpdateAvailable', { installed, latest: st.latest })
    : st.plan.reason;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>{line}</span>
        {st?.plan.action === 'update' && (
          <PixelButton size="sm" variant="primary" disabled={running} onClick={() => void update()}>
            {running ? t('settings.codexAccounts.cliUpdating') : t('settings.codexAccounts.cliUpdate', { version: st.latest ?? '' })}
          </PixelButton>
        )}
        <PixelButton size="sm" variant="ghost" disabled={checking || running} onClick={() => void check()}>
          {t('settings.codexAccounts.cliCheck')}
        </PixelButton>
      </div>
      {st?.plan.action === 'wait' && <div style={{ color: 'var(--cth-ink-500)' }}>{t('settings.codexAccounts.cliUpdateWait', { reason: st.plan.reason })}</div>}
      {msg && <div style={{ color: 'var(--cth-ink-500)' }}>{msg}</div>}
    </div>
  );
}

/** t-2138 (E): the Codex account pool. Accounts in preference order (the next one an agent moves
 *  to when its account hits its usage limit), with the usage windows Codex itself reported. */
function CodexPoolSection() {
  const { t } = useTranslation();
  const [pool, setPool] = useState<Awaited<ReturnType<typeof window.cth.codexPool>> | null>(null);
  const load = async () => { try { setPool(await window.cth.codexPool()); } catch { /* panel stays empty */ } };
  useEffect(() => { void load(); const h = setInterval(() => { void load(); }, 60_000); return () => clearInterval(h); }, []);
  if (!pool || pool.accounts.length < 2) return null;
  const move = async (i: number, d: -1 | 1) => {
    const order = [...pool.order];
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    await window.cth.codexSetAccountOrder(order);
    void load();
  };
  const fmtWin = (w: { usedPercent: number; windowMinutes: number | null; resetsAt: number | null } | null) => !w ? null
    : t('settings.codexAccounts.poolWindow', {
      used: Math.round(w.usedPercent),
      window: w.windowMinutes === null ? '?' : w.windowMinutes >= 1440 ? `${Math.round(w.windowMinutes / 1440)}d` : `${Math.round(w.windowMinutes / 60)}h`,
      at: w.resetsAt ? new Date(w.resetsAt).toLocaleString() : '?'
    });
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
      <div style={{ fontWeight: 600 }}>{t('settings.codexAccounts.poolHeading')}</div>
      <div style={{ color: 'var(--cth-ink-500)' }}>{t('settings.codexAccounts.poolExplainer')}</div>
      {pool.accounts.map((a, i) => (
        <div key={a.name} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ minWidth: 18 }}>{i + 1}.</span>
          <span style={{ fontWeight: 600 }}>{a.label || a.name}</span>
          {a.planType && <span>({a.planType})</span>}
          <span style={{ color: 'var(--cth-ink-500)' }}>
            {!a.loggedIn ? t('settings.codexAccounts.poolNotLoggedIn')
              : a.exhaustedUntil ? t('settings.codexAccounts.poolExhausted', { at: new Date(a.exhaustedUntil).toLocaleString() })
              : [fmtWin(a.primary), fmtWin(a.secondary)].filter(Boolean).join(' · ') || t('settings.codexAccounts.poolNoData')}
          </span>
          <PixelButton size="sm" variant="ghost" disabled={i === 0} onClick={() => void move(i, -1)}>{t('settings.codexAccounts.poolUp')}</PixelButton>
          <PixelButton size="sm" variant="ghost" disabled={i === pool.accounts.length - 1} onClick={() => void move(i, 1)}>{t('settings.codexAccounts.poolDown')}</PixelButton>
        </div>
      ))}
    </div>
  );
}
