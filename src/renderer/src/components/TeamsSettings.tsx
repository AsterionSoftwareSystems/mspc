import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { useStore } from '@/store/store';
import { type HarnessConfig, type TeamsConfig } from '@/store/config';
import { shortFingerprint } from '@/teams/teamsFormat';
import { applyTeamsAction } from '@/teams/applyChange';

/**
 * Settings → Teams (t-651, D12): every §0.1 toggle (each labeled with what it stops), this
 * installation's identity (codename Rename/Reset, team name), network (port, static peers), and
 * the Stop Distributed Work switch. All toggles/port/staticPeers are plain `teams.*`
 * HarnessConfig fields written through the existing single-writer `updateConfig` — no new IPC
 * for any of that, mirroring every other Settings section.
 *
 * Controls become enabled only when their production path exists; artifact/code transfer is an
 * explicit per-peer file-picker action and the receiver always stores the bytes inertly.
 */
export function TeamsSettings({ config }: { config: HarnessConfig }) {
  const { t } = useTranslation();
  const snapshot = useStore((s) => s.teamsSnapshot);
  const setTeamsSnapshot = useStore((s) => s.setTeamsSnapshot);
  const [codenameDraft, setCodenameDraft] = useState('');
  const [teamNameDraft, setTeamNameDraft] = useState('');
  const [staticName, setStaticName] = useState('');
  const [staticHost, setStaticHost] = useState('');
  const [staticPort, setStaticPort] = useState('53318');
  const [busy, setBusy] = useState(false);
  /** The one line every refused change lands on — a permission that did not stick, an unpair
   *  that did not happen, a layer that would not stop (t-772). */
  const [failure, setFailure] = useState('');
  /** t-799's own line: the OUTCOME of an explicit artifact send, which is a different event from a
   *  refused setting and reports success too, so it keeps its own state rather than sharing one. */
  const [transferNotice, setTransferNotice] = useState('');

  const teams = config.teams;
  /** t-772: this was `void window.cth.updateConfig(...)` — the switch that turns Teams OFF, with
   *  its answer thrown away and a rejection nobody caught. A refused config write left this
   *  machine announcing on the LAN behind an unchecked box. Now the failure is on screen, and the
   *  snapshot (which carries `stopFailure`) is re-read so a layer that refused to stop is too. */
  const patchTeams = async (patch: Partial<TeamsConfig>) => {
    const outcome = await applyTeamsAction(
      () => window.cth.updateConfig({ teams: { ...teams, ...patch } as TeamsConfig }),
      t('teams.changeFailed'));
    setFailure(outcome.ok ? '' : outcome.error);
    // t-772 R1/M5: a refresh that rejects must not bury the verdict we already have.
    try { await refresh(); } catch { /* the snapshot is a view; the write's answer is the news */ }
  };
  const refresh = async () => setTeamsSnapshot(await window.cth.teamsSnapshot());

  /**
   * t-940 (god's decision 4) — ONLY CONTROLS THAT DO SOMETHING.
   *
   * The operator, in capitals: "ME PONES 500000000 CONTROLES DE POLITICAS Y NINGUNO HACE NADA".
   * Ryan then traced every one of the twelve to its consumer in src/ (his inventory is
   * research/munder-difflin/t940-controls-ryan.md). Seven had none:
   *
   *   autoRoute            — reached the config, the snapshot and a coloured badge. No dispatch
   *                          path anywhere reads it, so enabling it sent nothing, ever.
   *   autoReturn, crossTeamAudit, sharedCodeValidation, orchestrator, selfDevelopment,
   *   autoUpdateCycles     — declared in config.ts with a default and read by no production code.
   *                          They were rendered as permanently DISABLED checkboxes, which is a
   *                          promise about a feature that does not exist, drawn as a control.
   *
   * The five below all have real consumers and stay. The config KEYS of the removed seven are left
   * in place: this build must not rewrite a value an older one persisted, and deleting a key is a
   * migration, not a pruning.
   *
   * NOT DONE HERE, deliberately, and Ryan's warning is the reason: the per-peer consent checkboxes
   * further up this file gate real routing, disclosure and transfer. Hiding them would recreate
   * exactly the trap this card is about — a gate with no screen. The message path stopped consulting
   * `orchestrationConsent` in t-940's first commit; the remaining per-peer gates need the same
   * treatment at their consumers BEFORE their controls can go.
   */
  const advancedToggles: (keyof TeamsConfig)[] = [
    'peerComm', 'remoteTaskOut', 'remoteTaskIn', 'artifactTransfer', 'codeTransfer'
  ];

  const label = { fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' } as const;
  const hint = { fontSize: 12, color: 'var(--cth-ink-500)', marginTop: 2 } as const;
  const row = { display: 'flex', flexDirection: 'column' as const, gap: 4, padding: '10px 0', borderBottom: '1px solid var(--cth-ink-200)' };
  const toggleRow = { display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0' };
  const mono = { fontFamily: 'var(--cth-font-mono)', fontSize: 13 } as const;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <p style={hint}>{t('teams.intro')}</p>
      {(failure || snapshot?.stopFailure) && (
        <p style={{ fontSize: 12, color: 'var(--cth-coral)' }} role="alert">{failure || snapshot?.stopFailure}</p>
      )}

      <label style={toggleRow}>
        <input type="checkbox" checked={!!teams?.enabled} onChange={(e) => { void patchTeams({ enabled: e.target.checked }); }} />
        <div><div style={label}>{t('teams.enableLabel')}</div><div style={hint}>{t('teams.enableHint')}</div></div>
      </label>
      <label style={toggleRow}>
        <input type="checkbox" checked={!!teams?.discovery} disabled={!teams?.enabled} onChange={(e) => { void patchTeams({ discovery: e.target.checked }); }} />
        <div><div style={label}>{t('teams.discoveryLabel')}</div><div style={hint}>{t('teams.discoveryHint')}</div></div>
      </label>

      {teams?.enabled && snapshot?.enabled && snapshot.self && (
        <>
          <div style={row}>
            <div style={label}>{t('teams.identityTitle')}</div>
            <div style={mono}>{snapshot.self.codename}</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <input
                type="text" placeholder={t('teams.renamePlaceholder')} value={codenameDraft}
                onChange={(e) => setCodenameDraft(e.target.value)}
                style={{ flex: 1, fontSize: 12, padding: '4px 6px' }}
              />
              <PixelButton
                variant="secondary" size="sm" disabled={busy || !codenameDraft.trim()}
                onClick={async () => { setBusy(true);
                  const outcome = await applyTeamsAction(() => window.cth.teamsRenameCodename(codenameDraft.trim()), t('teams.changeFailed'));
                  setFailure(outcome.ok ? '' : outcome.error);
                  if (outcome.ok) setCodenameDraft('');
                  try { await refresh(); } finally { setBusy(false); } }}
              >{t('teams.renameButton')}</PixelButton>
              <PixelButton
                variant="secondary" size="sm" disabled={busy}
                onClick={async () => { setBusy(true);
                  const outcome = await applyTeamsAction(() => window.cth.teamsResetCodename(), t('teams.changeFailed'));
                  setFailure(outcome.ok ? '' : outcome.error);
                  try { await refresh(); } finally { setBusy(false); } }}
              >{t('teams.resetButton')}</PixelButton>
            </div>
            <div style={hint}>{t('teams.codenameHint')}</div>

            <div style={{ ...label, marginTop: 10 }}>{t('teams.teamNameLabel')}</div>
            <div style={mono}>{snapshot.self.team_name ?? '—'}</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <input
                type="text" placeholder={t('teams.teamNamePlaceholder')} value={teamNameDraft}
                onChange={(e) => setTeamNameDraft(e.target.value)}
                style={{ flex: 1, fontSize: 12, padding: '4px 6px' }}
              />
              <PixelButton
                variant="secondary" size="sm" disabled={busy || !teamNameDraft.trim()}
                onClick={async () => { setBusy(true);
                  const outcome = await applyTeamsAction(() => window.cth.teamsRenameTeam(teamNameDraft.trim()), t('teams.changeFailed'));
                  setFailure(outcome.ok ? '' : outcome.error);
                  if (outcome.ok) setTeamNameDraft('');
                  try { await refresh(); } finally { setBusy(false); } }}
              >{t('teams.renameButton')}</PixelButton>
            </div>
            <div style={hint}>{t('teams.teamNameHint')}</div>

            <div style={{ ...label, marginTop: 10 }}>{t('teams.fingerprintLabel')}</div>
            <div style={mono}>{shortFingerprint(snapshot.self.fingerprint)}</div>
          </div>

          <div style={row}>
            <div style={label}>{t('teams.networkTitle')}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
              <span style={{ fontSize: 12 }}>{t('teams.portLabel')}</span>
              <input
                type="number" value={teams?.port ?? 53318} style={{ width: 90, fontSize: 12, padding: '4px 6px' }}
                onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n > 0) patchTeams({ port: n }); }}
              />
            </div>
            <div style={hint}>{t('teams.portHint')}</div>

            <div style={{ ...label, marginTop: 10 }}>{t('teams.staticPeersTitle')}</div>
            <div style={hint}>{t('teams.staticPeersHint')}</div>
            {(teams?.staticPeers ?? []).length === 0 && <div style={hint}>{t('teams.staticPeersEmpty')}</div>}
            {(teams?.staticPeers ?? []).map((p, i) => (
              <div key={`${p.name}-${p.host}-${p.port}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '4px 0' }}>
                <span style={{ flex: 1 }}>{p.name} — {p.host}:{p.port}</span>
                <PixelButton
                  variant="secondary" size="sm"
                  onClick={() => patchTeams({ staticPeers: (teams?.staticPeers ?? []).filter((_, idx) => idx !== i) })}
                >{t('teams.staticPeersRemove')}</PixelButton>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <input type="text" placeholder={t('teams.staticPeersNamePlaceholder')} value={staticName} onChange={(e) => setStaticName(e.target.value)} style={{ width: 100, fontSize: 12, padding: '4px 6px' }} />
              <input type="text" placeholder={t('teams.staticPeersHostPlaceholder')} value={staticHost} onChange={(e) => setStaticHost(e.target.value)} style={{ flex: 1, fontSize: 12, padding: '4px 6px' }} />
              <input type="number" value={staticPort} onChange={(e) => setStaticPort(e.target.value)} style={{ width: 70, fontSize: 12, padding: '4px 6px' }} />
              <PixelButton
                variant="secondary" size="sm" disabled={!staticName.trim() || !staticHost.trim()}
                onClick={() => {
                  const port = Number(staticPort) || 53318;
                  patchTeams({ staticPeers: [...(teams?.staticPeers ?? []), { name: staticName.trim(), host: staticHost.trim(), port }] });
                  setStaticName(''); setStaticHost(''); setStaticPort('53318');
                }}
              >{t('teams.staticPeersAdd')}</PixelButton>
            </div>
          </div>

          <div style={row}>
            <div style={label}>{t('teams.peerControlsTitle')}</div>
            {(snapshot.peers ?? []).map((peer) => {
              // t-772: the reply was discarded, so a refused write (or a thrown handler, which
              // left `busy` stuck forever with no try) looked exactly like a granted permission.
              const save = async (patch: Partial<{ orchestrationConsent: boolean; codeTransferConsent: boolean; shareCapabilities: boolean; shareResources: boolean }>) => {
                setBusy(true);
                const outcome = await applyTeamsAction(() => window.cth.teamsSetPeerControls({ team_id: peer.team_id,
                  orchestrationConsent: patch.orchestrationConsent ?? peer.orchestrationConsent,
                  codeTransferConsent: patch.codeTransferConsent ?? peer.codeTransferConsent,
                  shareCapabilities: patch.shareCapabilities ?? peer.shareCapabilities,
                  shareResources: patch.shareResources ?? peer.shareResources }), t('teams.changeFailed'));
                // t-772 R1/M5 (Ryan): the refresh below is a SECOND call that can fail on its own.
                // It used to take `setBusy(false)` down with it, leaving every switch and both role
                // buttons disabled until the panel was remounted. The write's verdict is the one
                // worth showing, so a failed refresh never overwrites it — and never turns a
                // change that did persist into a reported failure.
                try {
                  await refresh();
                  setFailure(outcome.ok ? '' : outcome.error);
                } catch (e) {
                  setFailure(outcome.ok ? (e instanceof Error ? e.message : t('teams.changeFailed')) : outcome.error);
                } finally {
                  setBusy(false);
                }
              };
              return <div key={peer.team_id} style={{ padding: '6px 0' }}>
                <div style={label}>{peer.team_name ?? peer.codename ?? peer.team_id}</div>
                <label style={toggleRow}><input type="checkbox" data-peer-control="orchestrationConsent" disabled={busy} checked={peer.orchestrationConsent} onChange={(e) => void save({ orchestrationConsent: e.target.checked })} /><span>{t('teams.orchestrationConsentLabel')}</span></label>
                {/* t-799's switch, carrying t-772's `data-peer-control` hook like its siblings: the
                    tests that prove a refused write is REPORTED find each switch by that attribute. */}
                <label style={toggleRow}><input type="checkbox" data-peer-control="codeTransferConsent" disabled={busy} checked={peer.codeTransferConsent} onChange={(e) => void save({ codeTransferConsent: e.target.checked })} /><span>{t('teams.codeTransferConsentLabel')}</span></label>
                <label style={toggleRow}><input type="checkbox" data-peer-control="shareCapabilities" disabled={busy} checked={peer.shareCapabilities} onChange={(e) => void save({ shareCapabilities: e.target.checked })} /><span>{t('teams.shareCapabilitiesLabel')}</span></label>
                <label style={toggleRow}><input type="checkbox" data-peer-control="shareResources" disabled={busy} checked={peer.shareResources} onChange={(e) => void save({ shareResources: e.target.checked })} /><span>{t('teams.shareResourcesLabel')}</span></label>
                <PixelButton variant="secondary" size="sm" disabled={busy || !teams?.peerComm || !teams?.artifactTransfer || teams?.emergencyStop}
                  onClick={async () => {
                    setBusy(true); setTransferNotice('');
                    try {
                      const result = await window.cth.teamsSendArtifact(peer.team_id);
                      setTransferNotice(result.ok ? t('teams.sendArtifactSuccess', { id: result.transfer_id })
                        : t('teams.sendArtifactError', { error: result.error }));
                    } catch (error) {
                      setTransferNotice(t('teams.sendArtifactError', { error: error instanceof Error ? error.message : String(error) }));
                    } finally { setBusy(false); }
                  }}>{t('teams.sendArtifactButton')}</PixelButton>
              </div>;
            })}
            {transferNotice && <div style={hint}>{transferNotice}</div>}
            <div style={{ display: 'flex', gap: 6 }}>
              <PixelButton variant="secondary" size="sm" disabled={busy || !(snapshot.peers ?? []).some((p) => p.orchestrationConsent && p.orchestratorConfirmed)}
                onClick={async () => { const peer = (snapshot.peers ?? []).find((p) => p.orchestrationConsent && p.orchestratorConfirmed); if (!peer || !window.confirm(t('teams.roleConfirm'))) return; setBusy(true); await window.cth.teamsSetRole('orchestrator', peer.team_id); await refresh(); setBusy(false); }}>{t('teams.becomeOrchestrator')}</PixelButton>
              <PixelButton variant="secondary" size="sm" disabled={busy}
                onClick={async () => { setBusy(true); await window.cth.teamsSetRole('normal'); await refresh(); setBusy(false); }}>{t('teams.becomeNormal')}</PixelButton>
            </div>
          </div>
        </>
      )}

      <div style={row}>
        <div style={label}>{t('teams.advancedTitle')}</div>
        {/* t-940: no `disabled` and no "reserved for later phases" sentence. Every checkbox left
            here changes something a person can observe; a disabled one was the product telling
            someone about a feature it does not have, in the shape of a switch. */}
        {advancedToggles.map((key) => (
          <label key={key} style={toggleRow}>
            <input type="checkbox" checked={!!teams?.[key]}
              onChange={(e) => patchTeams({ [key]: e.target.checked })} />
            <div style={label}>{t(`teams.toggle.${key}`)}</div>
          </label>
        ))}
      </div>

      <div style={row}>
        <div style={label}>{t('teams.stopTitle')}</div>
        <div style={hint}>{t('teams.stopHint')}</div>
        <div style={{ marginTop: 6 }}>
          <PixelButton
            variant={teams?.emergencyStop ? 'primary' : 'destructive'} size="sm"
            onClick={() => patchTeams({ emergencyStop: !teams?.emergencyStop })}
          >{t('teams.stopButton')}</PixelButton>
        </div>
      </div>
    </div>
  );
}
