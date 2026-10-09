import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { ProEffectNote } from './ProEffectNote';
import { Icon } from './Icon';
import { useAppSkin } from '@/design/skin';

/** Renderer-side closing-time view state. Mirrors the main process's
 *  ClosingTimeEvent phases, plus a local 'error' for a failed start. */
export interface ClosingTimeState {
  phase: 'started' | 'progress' | 'complete' | 'timeout' | 'error';
  acked: number;
  total: number;
  /** t-2023: the workers that are NOT in `total`, with the reason they cannot ACK. Without this
   *  line a total that shrank because the human paused three agents reads exactly like a floor
   *  that only ever had three. */
  excused?: Array<{ name: string; reason: 'no-terminal' | 'archived' | 'paused' | 'halted' }>;
  error?: string;
}

/** The excuse code -> its key, written out in full and statically: `quit-warning-i18n` reads the
 *  keys this file asks for straight out of the source, and a key built by interpolation would read
 *  to it as copy nothing renders. */
const EXCUSE_KEY: Record<'no-terminal' | 'archived' | 'paused' | 'halted', string> = {
  'no-terminal': 'quitWarning.closing.excuse.noTerminal',
  archived: 'quitWarning.closing.excuse.archived',
  paused: 'quitWarning.closing.excuse.paused',
  halted: 'quitWarning.closing.excuse.halted'
};

export interface QuitWarningModalProps {
  ptyCount: number;
  /** Non-null while the closing-time protocol runs — switches the dialog into
   *  the "wrapping up the floor" progress view. */
  closing?: ClosingTimeState | null;
  onCancel: () => void;
  onConfirm: () => void;
  /** Start the graceful shutdown (the third button). */
  onClosingTime?: () => void;
}

export function QuitWarningModal({ ptyCount, closing, onCancel, onConfirm, onClosingTime }: QuitWarningModalProps) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    await onConfirm();
    // No need to clear busy — the app is quitting.
  };

  const inClosingTime = !!closing && closing.phase !== 'error';
  // One agent and many are whole sentences per locale (t-472), never an English
  // plural glued onto a shared stem: word order and agreement differ by language.
  const one = ptyCount === 1;

  return (
    <div
      onClick={inClosingTime ? undefined : onCancel}
      style={{
        position: 'fixed', inset: 0,
        background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        // Above EVERY modal, not just most of them. Modals in this app sit at
        // 500 (add agent, edit agent, the release drop) and overlays below that.
        // At 300 this dialog opened BEHIND the release drop, so clicking quit
        // with a drop on screen looked like quit did nothing — while a hidden
        // dialog held the app open. This is the last thing the user is asked
        // before the process dies; it outranks whatever it interrupts.
        zIndex: 1000
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: 480, maxWidth: '92vw' }}
      >
        <PixelPanel variant="dialog" title={inClosingTime ? t('quitWarning.titleClosing') : t('quitWarning.titleQuit')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {inClosingTime ? (
              <>
                {/* ── Graceful shutdown in progress ──────────────────────── */}
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                  <div style={{
                    width: 32, height: 32,
                    background: closing!.phase === 'complete' ? 'var(--cth-mint-light, #cdeccd)' : 'var(--cth-lemon-light, #f6ecc4)',
                    boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <Icon name="bell" />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{
                      fontFamily: 'var(--cth-font-display)',
                      fontSize: 12, lineHeight: '20px',
                      color: 'var(--cth-ink-900)',
                      marginBottom: 4
                    }}>
                      {closing!.phase === 'complete'
                        ? t('quitWarning.closing.headlineComplete')
                        : closing!.phase === 'timeout'
                          ? t('quitWarning.closing.headlineTimeout')
                          : t('quitWarning.closing.headlineRunning')}
                    </div>
                    <div style={{ fontSize: 15, lineHeight: '22px', color: 'var(--cth-ink-700)' }}>
                      {closing!.phase === 'complete'
                        ? t('quitWarning.closing.bodyComplete')
                        : t('quitWarning.closing.bodyRunning')}
                    </div>
                  </div>
                </div>

                {/* ACK progress */}
                <div style={{
                  padding: 8,
                  background: 'var(--cth-cream-200)',
                  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                  fontSize: 12, lineHeight: '18px',
                  color: 'var(--cth-ink-700)',
                  fontFamily: 'var(--cth-font-display)'
                }}>
                  {closing!.total > 0
                    ? t(closing!.acked >= closing!.total ? 'quitWarning.closing.progressWaiting' : 'quitWarning.closing.progress',
                        { acked: closing!.acked, total: closing!.total })
                    : t('quitWarning.closing.noWorkers')}
                  {!!closing!.excused?.length && (
                    <div style={{ marginTop: 4 }}>
                      {t('quitWarning.closing.excluded', {
                        count: closing!.excused!.length,
                        names: closing!.excused!
                          .map((e) => `${e.name} (${t(EXCUSE_KEY[e.reason])})`)
                          .join(', ')
                      })}
                    </div>
                  )}
                  {closing!.phase === 'timeout' && (
                    <div style={{ marginTop: 6, fontFamily: 'var(--cth-font-body, inherit)' }}>
                      {t('quitWarning.closing.timeoutHint')}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  {closing!.phase !== 'complete' && (
                    <>
                      <PixelButton variant="secondary" size="md" onClick={onCancel} disabled={busy}>
                        {t('quitWarning.closing.cancel')}
                      </PixelButton>
                      <PixelButton variant="destructive" size="md" onClick={confirm} disabled={busy}>
                        {busy ? t('quitWarning.killing') : t('quitWarning.closing.forceQuit')}
                      </PixelButton>
                    </>
                  )}
                </div>
              </>
            ) : (
              <>
                {/* ── The classic quit warning ────────────────────────────── */}
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                  <div style={{
                    width: 32, height: 32,
                    background: 'var(--cth-coral-light)',
                    boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <Icon name="bell" />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{
                      fontFamily: 'var(--cth-font-display)',
                      fontSize: 12, lineHeight: '20px',
                      color: 'var(--cth-ink-900)',
                      marginBottom: 4
                    }}>
                      {t(one ? 'quitWarning.warn.headlineOne' : 'quitWarning.warn.headlineMany', { n: ptyCount })}
                    </div>
                    <div style={{ fontSize: 15, lineHeight: '22px', color: 'var(--cth-ink-700)' }}>
                      {t(one ? 'quitWarning.warn.bodyOne' : 'quitWarning.warn.bodyMany', { n: ptyCount })}
                    </div>
                  </div>
                </div>

                <div style={{
                  padding: 8,
                  background: 'var(--cth-cream-200)',
                  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                  fontSize: 12, lineHeight: '18px',
                  color: 'var(--cth-ink-700)'
                }}>
                  <Trans i18nKey="quitWarning.warn.tip" components={{ strong: <strong /> }} />
                </div>

                {closing?.phase === 'error' && (
                  <div style={{
                    padding: 8,
                    background: 'var(--cth-coral-light)',
                    boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                    fontSize: 12, lineHeight: '18px',
                    color: 'var(--cth-ink-900)'
                  }}>
                    {closing.error ?? t('quitWarning.warn.startError')}
                  </div>
                )}

                {/* t-521: confirmClose -> teardownAndQuit(): ptyManager.killAll() then app.quit(), no wait. */}
                <ProEffectNote>{t('quitWarning.warn.effect')}</ProEffectNote>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                  <PixelButton variant="secondary" size="md" onClick={onCancel} disabled={busy}>
                    {t('quitWarning.warn.keepRunning')}
                  </PixelButton>
                  {onClosingTime && (
                    <PixelButton variant="primary" size="md" onClick={onClosingTime} disabled={busy}>
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <Icon name="clock" /> {t('quitWarning.warn.closingTime')}
                      </span>
                    </PixelButton>
                  )}
                  <PixelButton variant="destructive" size="md" onClick={confirm} disabled={busy}>
                    {busy ? t('quitWarning.killing') : t(one ? 'quitWarning.warn.killOne' : 'quitWarning.warn.killAll')}
                  </PixelButton>
                </div>
              </>
            )}
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
