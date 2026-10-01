import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { AgentHoldButton } from './AgentHoldButton';
import { isComposingKey } from '@shared/imeGuard';
import { whenVisible } from '@/hooks/whenVisible';

/**
 * Operator control for one agent (#7C.1-7C.3) — pause (deny tools at the next
 * boundary), graceful halt (clean stop), and mid-run steering (inject context
 * without typing into the TUI). All ride Claude Code's hook-return protocol; no
 * PTY keystrokes. A thin strip under the agent header.
 *
 * The labels used to be "CONTROL", "pause", "halt", "steer", which told you the
 * mechanism and nothing about the consequence. "Control" what, and what is the
 * difference between pausing and halting? Both stop something; only one is
 * recoverable in the same breath. So each button says what HAPPENS, and the
 * explanations are on a styled hover tip rather than a native `title` that
 * waits a second and then renders an unstyled OS bubble.
 *
 * The heading is gone: once the buttons read as sentences it was labelling the
 * obvious, and a row of three clear verbs needs no title above it.
 *
 * The 1:1 hold sits here too. It is a different KIND of control — the other two
 * restrain the AGENT, 1:1 restrains MICHAEL, and the agent keeps running and
 * answering you — so that distinction now lives in its tooltip rather than in
 * the layout.
 */
interface Snapshot {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  autoDeliveryPause?: { reason: 'human' | 'wedge-answered' | 'wedge-dismissed'; since: number } | null;
  gatedTools: string[];
  pendingSteers: number;
}

export function AgentControlStrip({ agentId, containerStyle, buttonsOnly }: {
  agentId: string; containerStyle?: CSSProperties;
  /** t-541 (Pro, Nicolás's markup #2): only the controls row, for a header that
   *  carries it inline. No box and no note/steer row (Office never passes this). */
  buttonsOnly?: boolean;
}) {
  const { t } = useTranslation();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [steer, setSteer] = useState('');
  const [note, setNote] = useState('');
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // t-951 (Ryan R1): re-read while mounted, not only on mount — answering the agent's stuck-terminal
  // card in ASK ME pauses it from another view, and this strip must then say PAUSED and offer resume.
  useEffect(() => {
    let alive = true;
    const read = () => { window.cth.controlSnapshot(agentId).then((s) => { if (alive && s) setSnap(s); }).catch(() => { /* none */ }); };
    read();
    const iv = setInterval(whenVisible(read), 5000);
    return () => { alive = false; clearInterval(iv); };
  }, [agentId]);

  const flash = (m: string) => {
    setNote(m);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(''), 1800);
  };

  const togglePause = async () => {
    const s = snap?.paused ? await window.cth.controlResume(agentId) : await window.cth.controlPause(agentId, true);
    if (s) setSnap(s);
    flash(snap?.paused ? t('agentControl.flashResumed') : t('agentControl.flashPaused'));
  };
  // t-951 (3): pause THIS agent's automatic delivery until further notice, or resume it. Same IPC as
  // the floor-wide switch; main records the reason and start, and the roster then reads PAUSED.
  const toggleDelivery = async () => {
    const s = await window.cth.controlAutoDelivery(agentId, !snap?.autoDeliveryPaused);
    if (s) setSnap(s);
  };
  const pauseReason = (r: string | undefined): string =>
    r === 'wedge-answered' ? t('agentControl.pauseReasonWedgeAnswered')
      : r === 'wedge-dismissed' ? t('agentControl.pauseReasonWedgeDismissed')
        : t('agentControl.pauseReasonHuman');
  const halt = async () => {
    const s = await window.cth.controlHalt(agentId);
    if (s) setSnap(s);
    flash(t('agentControl.flashHalt'));
  };
  const sendSteer = async () => {
    const t_ = steer.trim();
    if (!t_) return;
    const s = await window.cth.controlSteer(agentId, t_);
    if (s) setSnap(s);
    setSteer('');
    flash(t('agentControl.flashSteer'));
  };

  const controls = (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Neither of these kills anything, and the old two-word labels never
              said so — the difference is WHEN the agent stops and whether it keeps
              its session. Say the consequence on the button, the detail on hover. */}
          <PixelButton variant={snap?.paused ? 'primary' : 'secondary'} size="sm" onClick={togglePause}>
            <span
              className="cth-tip cth-tip-left cth-tip-wrap"
              data-tip={snap?.paused
                ? t('agentControl.allowToolsTip')
                : t('agentControl.blockToolsTip')}
              aria-label={snap?.paused ? t('agentControl.allowToolsAria') : t('agentControl.blockToolsAria')}
            >
              {snap?.paused ? t('agentControl.allowTools') : t('agentControl.blockTools')}
            </span>
          </PixelButton>
          <PixelButton variant="destructive" size="sm" onClick={halt}>
            <span
              className="cth-tip cth-tip-left cth-tip-wrap"
              data-tip={t('agentControl.stopAfterStepTip')}
              aria-label={t('agentControl.stopAfterStepAria')}
            >
              {t('agentControl.stopAfterStep')}
            </span>
          </PixelButton>
          {/* Sits with them at the founder's call. It is a different KIND of
              control — the two above restrain the agent, this one restrains
              Michael — so the tooltip carries that distinction now that the
              grouping no longer does. */}
          <AgentHoldButton agentId={agentId} />
          {/* v0.3.4 moved the auto-delivery switch to the Command Center header (the whole floor).
              t-951 brings a per-agent one back: answering a stuck-terminal card pauses ONE agent, and
              this is where the human sees why and since when, and resumes it. */}
          <PixelButton variant={snap?.autoDeliveryPaused ? 'primary' : 'secondary'} size="sm" onClick={toggleDelivery}>
            <span
              className="cth-tip cth-tip-left cth-tip-wrap"
              data-tip={snap?.autoDeliveryPaused ? t('agentControl.resumeDeliveryTip') : t('agentControl.pauseDeliveryTip')}
              aria-label={snap?.autoDeliveryPaused ? t('agentControl.resumeDeliveryTip') : t('agentControl.pauseDeliveryTip')}
            >
              {snap?.autoDeliveryPaused ? t('agentControl.resumeDelivery') : t('agentControl.pauseDelivery')}
            </span>
          </PixelButton>
          {snap?.autoDeliveryPaused && (
            <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
              {snap.autoDeliveryPause
                ? t('agentControl.pausedSince', {
                  reason: pauseReason(snap.autoDeliveryPause.reason),
                  since: new Date(snap.autoDeliveryPause.since).toLocaleString()
                })
                : t('agentControl.deliveryPaused')}
            </span>
          )}
          {snap?.halted && <span style={{ fontSize: 11, color: 'var(--cth-coral)' }}>{t('agentControl.halting')}</span>}
          {!!snap?.pendingSteers && <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('agentControl.steersQueued', { count: snap.pendingSteers })}</span>}
        </div>
  );

  if (buttonsOnly) {
    return (
      <>
        {controls}
        {note && <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{note}</span>}
      </>
    );
  }

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', gap: 6,
      padding: '6px 8px', background: 'var(--cth-paper-100)',
      borderBottom: '1px solid var(--cth-ink-300)', flexShrink: 0,
      ...containerStyle
    }}>
      {controls}
      <div style={{ display: 'flex', gap: 6 }}>
        <input
          className="cth-input"
          value={steer}
          onChange={(e) => setSteer(e.target.value)}
          onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') sendSteer(); }}
          placeholder={t('agentControl.steerPlaceholder')}
          style={{
            flex: 1, padding: '4px 6px', background: 'var(--cth-paper-100)', border: 'none',
            fontFamily: 'var(--cth-font-ui)',
            fontSize: 12, color: 'var(--cth-ink-900)', outline: 'none'
          }}
        />
        <PixelButton variant="secondary" size="sm" onClick={sendSteer} disabled={!steer.trim()}>
          <span
            className="cth-tip cth-tip-wrap"
            data-tip={t('agentControl.steerTip')}
            aria-label={t('agentControl.steerAria')}
          >{t('agentControl.steer')}</span>
        </PixelButton>
      </div>
      {note && <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{note}</span>}
    </div>
  );
}
