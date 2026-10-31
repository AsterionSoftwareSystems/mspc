import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { Icon } from './Icon';
import type { HarnessConfig } from '@/store/config';
import type { HiveOpenGate } from '@shared/hiveLock';
import { configFolderName, shouldWarnNotAConfig, type HiveProbe } from '@shared/hiveAtStartup';
import { FORK_NAME } from '@shared/fork';

export interface HivePickerProps {
  config: HarnessConfig;
  /** Open the CURRENT harness home in-place (no relaunch). */
  onOpenCurrent: () => void;
  /** t-564: set when the CURRENT home is refused because another app instance already
   *  has it open — renders a dedicated banner naming the holder instead of silently
   *  showing the normal picker over a hive that will no-op every write. */
  lockGate?: HiveOpenGate | null;
  /** Re-run the lock check against the same (still-current) home. */
  onRetryLock?: () => void;
}

/** ms → "just now" / "3m ago" / … in the UI language. */
function relativeTime(iso: string, t: TFunction, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return t('hivePicker.momentAgo');
  const s = Math.floor(ms / 1000);
  if (s < 60) return t('hivePicker.justNow');
  const m = Math.floor(s / 60);
  if (m < 60) return t('hivePicker.minutesAgo', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('hivePicker.hoursAgo', { n: h });
  return t('hivePicker.daysAgo', { n: Math.floor(h / 24) });
}

/** t-564: who currently holds the lock, in one line — the exact "app/pid/host/since"
 *  god asked for, worded per the design note §4. */
function holderLine(gate: HiveOpenGate & { ok: false }, t: TFunction): string {
  if (gate.reason === 'legacy-owner') {
    return t('hivePicker.heldLegacy', { app: FORK_NAME, pid: gate.pid });
  }
  // t-562m: nobody holds it — the hive's services failed to start (the lock was released).
  if (gate.reason === 'error') return t('hivePicker.bootstrapFailed', { message: gate.message });
  const who = gate.info.isolated ? t('hivePicker.devInstance') : gate.info.appIdentity;
  return t('hivePicker.heldBy', {
    who, version: gate.info.version, pid: gate.info.pid, host: gate.info.hostname,
    since: relativeTime(gate.info.startedAt, t)
  });
}

// Set right before a hive SWITCH so App skips this picker once after the relaunch
// changeHome triggers — otherwise the user would land back on the picker for the
// hive they just chose. App.tsx reads + clears it on mount.
const SKIP_KEY = 'cth.skipHivePickerOnce';

// t-2085 (#4): the name lives in shared/hiveAtStartup now — it is a decision about paths, it had a
// Windows bug in it, and a test can only run it from there.
const folderName = configFolderName;

/**
 * HivePicker — the launch-time workspace selector. A "hive" is a harness home
 * folder: its own agents, memory, tasks, and history. On reopen the user can open
 * the hive they were in (fast, in-place), jump to a recent one, browse to an
 * existing folder, or start a new one. Switching to a DIFFERENT home goes through
 * changeHome('fresh'), which tears down services and relaunches against it — so
 * every switch is a clean process restart (cheap here, before any work is live).
 */
export function HivePicker({ config, onOpenCurrent, lockGate, onRetryLock }: HivePickerProps) {
  const { t } = useTranslation();
  const current = config.harnessHome;
  const recents = (config.recentHives ?? []).filter((h) => h && h !== current);
  const [busy, setBusy] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  // t-564: "Open another hive" on the locked banner just reveals the normal picker
  // below it — recents/browse/create are already exactly "a different hive."
  const [dismissedLock, setDismissedLock] = useState(false);
  // t-2085 (#4): a folder the user browsed to that has never been a config. Held here instead of
  // opened straight away — this is the one click that took the t-2084 floor to an empty hive.
  const [notAConfig, setNotAConfig] = useState<string | undefined>();
  const locked = lockGate && !lockGate.ok ? lockGate : null;
  // The config to offer INSTEAD: the one we were in, else the most recent. Both are already on
  // screen; the warning's job is to say the team is not lost, and to put it one click away.
  const knownConfig = current || recents[0];

  // Open a hive. Same folder as the current one → just enter it (no relaunch).
  // A different folder → changeHome('fresh') re-points + relaunches the process.
  const openHive = async (path: string) => {
    if (!path) return;
    if (current && path === current) { onOpenCurrent(); return; }
    setError(undefined);
    setBusy(path);
    try {
      window.localStorage.setItem(SKIP_KEY, '1');
      const res = await window.cth.changeHome(path, 'fresh');
      // Success never returns (the process relaunches). A return means an error.
      if (!res.ok) {
        window.localStorage.removeItem(SKIP_KEY);
        setError(res.error ?? t('hivePicker.openFailed'));
        setBusy(undefined);
      }
    } catch (e) {
      window.localStorage.removeItem(SKIP_KEY);
      setError(e instanceof Error ? e.message : String(e));
      setBusy(undefined);
    }
  };

  const browse = async (intent: 'open' | 'create') => {
    setError(undefined);
    setNotAConfig(undefined);
    const res = await window.cth.chooseFolder();
    if (!res.ok) { if (res.error !== 'cancelled') setError(res.error); return; }
    // t-2085 (#4): "open an existing config" that lands on a folder which has never been one is
    // almost always the wrong folder, and re-pointing the app at it is what made the t-2084 floor
    // look empty. Only "open" asks: on "create new" an empty folder is the whole point.
    const probe: HiveProbe | null | undefined = res.probe;
    if (shouldWarnNotAConfig(intent, probe, knownConfig)) {
      setNotAConfig(res.path);
      return;
    }
    void openHive(res.path);
  };

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'var(--cth-cream-200)',
      backgroundImage:
        `repeating-linear-gradient(45deg, rgba(232, 217, 160, 0.4) 0 1px, transparent 1px 8px)`,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      zIndex: 200,
      padding: 32
    }}>
      <div style={{ width: 560, maxWidth: '94vw' }}>
        <PixelPanel variant="dialog" title={t('hivePicker.title')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <p style={{ margin: 0, fontSize: 12, lineHeight: '19px', color: 'var(--cth-ink-700)' }}>
              {t('hivePicker.introLead')}<strong>{t('hivePicker.introTerm')}</strong>{t('hivePicker.introRest')}
            </p>

            {/* t-564: another app instance already has the current home's hive open —
                say who, and offer exactly the way-out god specified: pick a different
                hive, quit, or try again (covers a stale lock clearing on its own, no
                bypass involved). */}
            {locked && !dismissedLock && (
              <div style={{
                display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px',
                background: 'var(--cth-coral-light)', boxShadow: 'inset 0 0 0 2px var(--cth-coral)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Icon name="info" />
                  <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 10, color: 'var(--cth-ink-900)' }}>
                    {t(locked.reason === 'error' ? 'hivePicker.bootstrapFailedTitle' : 'hivePicker.lockedTitle')}
                  </div>
                </div>
                <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--cth-ink-900)' }}>
                  {holderLine(locked, t)}
                  {/* t-2085 (#3): how long since that holder last wrote a heartbeat. A pid alone
                      cannot answer "is it still running" — the incident's orphan lock named a pid
                      the human believed dead, and the app refused the hive for ever on it. The
                      heartbeat is the fact that tells the two apart, so the human can see it. */}
                  {locked.reason === 'mspc-owner' && (
                    <> {t('hivePicker.heldHeartbeat', { heartbeat: relativeTime(locked.info.heartbeatAt, t) })}</>
                  )}
                </p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <PixelButton variant="secondary" size="md" onClick={() => window.cth.confirmClose()}>
                    {t('hivePicker.quit')}
                  </PixelButton>
                  <PixelButton variant="secondary" size="md" onClick={() => setDismissedLock(true)}>
                    {t('hivePicker.openAnother')}
                  </PixelButton>
                  <PixelButton variant="primary" size="md" onClick={onRetryLock}>
                    {t('hivePicker.tryAgain')}
                  </PixelButton>
                </div>
              </div>
            )}

            {/* t-2085 (#4): the folder has never been a config. Not a refusal — a question, with
                the config we came from named and one click away, and "yes, start a new one here"
                kept as the other answer. */}
            {notAConfig && knownConfig && (
              <div style={{
                display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px',
                background: 'var(--cth-coral-light)', boxShadow: 'inset 0 0 0 2px var(--cth-coral)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Icon name="info" />
                  <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 10, color: 'var(--cth-ink-900)' }}>
                    {t('hivePicker.notAHiveTitle')}
                  </div>
                </div>
                <p style={{ margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--cth-ink-900)' }}>
                  {t('hivePicker.notAHiveBody', { folder: folderName(notAConfig), hive: folderName(knownConfig) })}
                </p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <PixelButton variant="secondary" size="md" onClick={() => setNotAConfig(undefined)} disabled={!!busy}>
                    {t('common.cancel')}
                  </PixelButton>
                  <PixelButton variant="secondary" size="md" onClick={() => { const f = notAConfig; setNotAConfig(undefined); void openHive(f); }} disabled={!!busy}>
                    {t('hivePicker.notAHiveCreate', { folder: folderName(notAConfig) })}
                  </PixelButton>
                  <PixelButton variant="primary" size="md" onClick={() => { setNotAConfig(undefined); void openHive(knownConfig); }} disabled={!!busy}>
                    {t('hivePicker.notAHiveOpenKnown', { hive: folderName(knownConfig) })}
                  </PixelButton>
                </div>
              </div>
            )}

            {/* CURRENT — the last-used home, the one-click default. Hidden while
                locked: reopening the SAME folder would just hit the same refusal. */}
            {current && !locked && (
              <div>
                <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 9, color: 'var(--cth-ink-500)', marginBottom: 4 }}>
                  {t('hivePicker.current')}
                </div>
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
                  background: 'var(--cth-mint-light)', boxShadow: 'inset 0 0 0 2px var(--cth-mint)'
                }}>
                  <Icon name="folder" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 11, lineHeight: '15px' }}>
                      {folderName(current)}
                    </div>
                    <div style={{
                      fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)',
                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left'
                    }}>{current}</div>
                  </div>
                  <PixelButton variant="primary" size="md" onClick={onOpenCurrent} disabled={!!busy}>
                    {t('hivePicker.open')}
                  </PixelButton>
                </div>
              </div>
            )}

            {/* RECENTS — other homes this install has opened before. */}
            {recents.length > 0 && (
              <div>
                <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 9, color: 'var(--cth-ink-500)', marginBottom: 4 }}>
                  {t('hivePicker.recent')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                  {recents.map((h) => (
                    <button
                      key={h}
                      onClick={() => openHive(h)}
                      disabled={!!busy}
                      title={t('hivePicker.switchTitle', { name: h })}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px',
                        background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                        border: 'none', cursor: busy ? 'default' : 'pointer', textAlign: 'left',
                        opacity: busy && busy !== h ? 0.5 : 1
                      }}
                    >
                      <Icon name="folder" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)' }}>
                          {folderName(h)}
                        </div>
                        <div style={{
                          fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)',
                          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left'
                        }}>{h}</div>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)', flexShrink: 0 }}>
                        {busy === h ? t('hivePicker.openingRow') : t('hivePicker.switchRow')}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {error && (
              <div style={{
                padding: '6px 10px', background: 'var(--cth-coral-light)',
                boxShadow: 'inset 0 0 0 1px var(--cth-coral)', fontSize: 12, color: 'var(--cth-ink-900)'
              }}>{error}</div>
            )}

            {busy && (
              <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>
                {t('hivePicker.opening', { name: folderName(busy) })}
              </div>
            )}

            {/* OPEN / CREATE — both browse to a folder; "fresh" mode re-points at it
                (bootstrapping an empty one, or reusing existing hive data in place). */}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <PixelButton variant="secondary" size="md" onClick={() => browse('open')} disabled={!!busy}>
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <Icon name="folder" /> {t('hivePicker.openExisting')}
                </span>
              </PixelButton>
              <PixelButton variant="secondary" size="md" onClick={() => browse('create')} disabled={!!busy}>
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <Icon name="plus" /> {t('hivePicker.createNew')}
                </span>
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
