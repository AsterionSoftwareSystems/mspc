import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { useStore } from '@/store/store';
import { useAppSkin } from '@/design/skin';
import { shortFingerprint } from '@/teams/teamsFormat';

/**
 * t-651 — D5's both-screens pairing ritual. R1-for-UI guarantee (god's explicit ask on this
 * card): this component reads ONLY `TeamPendingView` (src/shared/teamsIpc.ts) — a type that
 * physically has no team_name/host_name/mspc_version/capabilities/role field to render. The
 * proof isn't "it currently doesn't render those fields," it's that there is no prop path this
 * file could wire one into without first widening a shared type everyone would see change.
 *
 * `pending.os` still routes through t() (`pairingConfirm.osLinux`/`osWindows`) — t-590's
 * English-literal guard requires it for anything visible — but the VALUE is identical in every
 * locale (an OS family name is a proper noun, same convention as never translating "MSPC").
 */
export function PairingConfirmDialog({ teamId, onClose }: { teamId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const snapshot = useStore((s) => s.teamsSnapshot);
  const setTeamsSnapshot = useStore((s) => s.setTeamsSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pending = snapshot?.pending?.find((p) => p.team_id === teamId);
  const ownFingerprint = snapshot?.self?.fingerprint ?? '';

  const refresh = async () => {
    const fresh = await window.cth.teamsSnapshot();
    setTeamsSnapshot(fresh);
  };

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await window.cth.teamsPair({ team_id: teamId, fingerprint: pending?.fingerprint ?? '' });
      await refresh();
      if (!r.ok) { setError(t('pairingConfirm.error', { error: r.error })); return; }
      onClose();
    } catch (e) {
      setError(t('pairingConfirm.error', { error: e instanceof Error ? e.message : String(e) }));
    } finally { setBusy(false); }
  };

  const cancel = async () => {
    await window.cth.teamsCancelPairing(teamId);
    await refresh();
    onClose();
  };

  if (!pending) return null; // the pending entry vanished (finalized or cancelled elsewhere)

  const line = { fontSize: 13, lineHeight: '19px', color: 'var(--cth-ink-700)' } as const;
  const quiet = { fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' } as const;
  const mono = { fontFamily: 'var(--cth-font-mono)', fontSize: 16, letterSpacing: 1, color: 'var(--cth-ink-900)' } as const;

  return (
    <div
      onClick={busy ? undefined : () => { void cancel(); }}
      style={{
        position: 'fixed', inset: 0, background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 600
      }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ width: 440, maxWidth: '92vw' }}>
        <PixelPanel variant="dialog" title={t('pairingConfirm.title')} noPadding>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={line}>{t('pairingConfirm.instructions')}</div>
            <div style={line}>
              {t('pairingConfirm.peerCodenameLabel')}: <strong>{pending.codename ?? '—'}</strong>
              {pending.os && <span> · {pending.os === 'win' ? t('pairingConfirm.osWindows') : t('pairingConfirm.osLinux')}</span>}
            </div>
            <div>
              <div style={quiet}>{t('pairingConfirm.peerFingerprintLabel')}</div>
              <div style={mono}>{shortFingerprint(pending.fingerprint)}</div>
            </div>
            <div>
              <div style={quiet}>{t('pairingConfirm.ownFingerprintLabel')}</div>
              <div style={mono}>{shortFingerprint(ownFingerprint)}</div>
            </div>
            {pending.confirmedByMe && <div style={quiet}>{t('pairingConfirm.confirmedWaiting')}</div>}
            {/* angela's t-651 nit 2: the ritual feedback hasPeerRecord exists for. */}
            {!pending.confirmedByMe && pending.hasPeerRecord && <div style={quiet}>{t('teams.pending.peerAlreadyConfirmed')}</div>}
            {error && <div style={{ fontSize: 12, color: 'var(--cth-coral)', wordBreak: 'break-word' }}>{error}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
              <PixelButton variant="secondary" size="md" onClick={() => { void cancel(); }} disabled={busy}>{t('pairingConfirm.cancelButton')}</PixelButton>
              <PixelButton variant="primary" size="md" onClick={() => { void confirm(); }} disabled={busy}>
                {busy ? t('pairingConfirm.confirming') : t('pairingConfirm.confirmButton')}
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}
