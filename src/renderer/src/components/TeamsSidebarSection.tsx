import { useState } from 'react';
import { firewallNotice } from '../teams/firewallNotice';
import { sweepNotice } from '../teams/sweepNotice';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useStore } from '@/store/store';
import { withDuplicateSuffix, shortFingerprint } from '@/teams/teamsFormat';
import { applyTeamsAction } from '@/teams/applyChange';
import type { TeamPeerView, TeamReviewView } from '@shared/teamsIpc';
import { splitCommandLine } from '@/teams/commandLine';
import { runPairAction } from '@/teams/pairAction';
import { parsePairAddress, pairFailureKind, pairAddressErrorKey, pairAddressParseErrorKey } from '@/teams/pairAddress';
import { peerLinkState, linkStateKey, linkStateColor } from '@/teams/linkState';
import { offerablePeers } from '@/teams/offloadForm';
import { derivableCards, type DerivableCard } from '@/teams/derivableCards';

/** Same relative-time convention as HivePicker.tsx's own `relativeTime` (reuses its already-
 *  translated `hivePicker.*Ago` keys rather than re-translating "3m ago" a second time), just
 *  keyed off an epoch-ms `last_seen` instead of an ISO string. */
function relativeTimeMs(lastSeenMs: number, t: TFunction, now = Date.now()): string {
  const ms = now - lastSeenMs;
  if (!Number.isFinite(ms) || ms < 0) return t('hivePicker.momentAgo');
  const s = Math.floor(ms / 1000);
  if (s < 60) return t('hivePicker.justNow');
  const m = Math.floor(s / 60);
  if (m < 60) return t('hivePicker.minutesAgo', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('hivePicker.hoursAgo', { n: h });
  return t('hivePicker.daysAgo', { n: Math.floor(h / 24) });
}

/**
 * t-651 — the floor sidebar's TEAMS section (D12). Renders nothing at all while
 * `teams.enabled` is off (`snapshot.enabled === false` or no snapshot yet) — the same "layer
 * off ⇒ zero UI" contract the backend already gives for sockets/files.
 *
 * R1-for-UI guarantee: `TeamCandidateView`/`TeamPendingView` (src/shared/teamsIpc.ts) are the
 * ONLY types this component reads for anything not yet trusted, and neither has a
 * team_name/host_name/mspc_version/capabilities/role field to render — the type itself is the
 * guardrail. Only `TeamPeerView` (the `peers` array, i.e. already-finalized trust) carries those
 * fields, and this file only reads them for rows in THAT array.
 */
export function TeamsSidebarSection() {
  const { t } = useTranslation();
  const snapshot = useStore((s) => s.teamsSnapshot);
  const [expandedPeerId, setExpandedPeerId] = useState<string | null>(null);
  // t-772: the failure line for a refused unpair / autoRoute write (a revoke that did not happen
  // must never read as one that did). t-764: the symmetric pairing action's own busy + error.
  // Both are kept: they report DIFFERENT actions, and collapsing them would make one silent.
  const [unpairError, setUnpairError] = useState('');
  // t-800a: the C7 ritual, one result at a time. `review` holds the untrusted diff the operator
  // asked for; nothing is approved until they have it on screen and type a command line.
  const [review, setReview] = useState<TeamReviewView | null>(null);
  const [reviewError, setReviewError] = useState('');
  // t-800b R1 (Jim): this used to start at `/bin/sh -c "true"`. That command always passes, so the
  // default turned the whole C7 ritual into a formality — the operator could approve and "verify"
  // a stranger's commit without ever writing a check that could fail. Empty, and Approve stays
  // disabled until they have written one.
  const [commandLine, setCommandLine] = useState('');
  const [timeoutMs, setTimeoutMs] = useState('60000');
  const [runOutput, setRunOutput] = useState<string | null>(null);
  // t-764: the symmetric Pair action's own busy + error. Separate from the review state above
  // because they report DIFFERENT actions: collapsing them would make one of the two silent.
  const [pairingBusy, setPairingBusy] = useState<string | null>(null);
  const [pairingError, setPairingError] = useState('');
  // t-940: "Search for teams" — its own busy and its own note, for the reason every other control
  // in this file has its own: a scan that found nothing must not be reported by the pair button's
  // error line, and vice versa.
  const [scanBusy, setScanBusy] = useState(false);
  const [scanNote, setScanNote] = useState('');
  // t-889 (god's A2): pairing by address. Its own busy/error, for the same reason the pair and
  // unpair errors are separate above — one control's failure must never be reported by another's.
  const [addressHost, setAddressHost] = useState('');
  const [addressPort, setAddressPort] = useState('');
  const [addressBusy, setAddressBusy] = useState(false);
  const [addressError, setAddressError] = useState('');
  // t-916 (folds in t-891/t-895): the address to write to and a way to actually write. Measured:
  // `michael@<team_id>` appeared as a recipient ZERO times in ten days of one machine's log, and a
  // Michael had to grep the packaged app to learn the form. An address nobody can discover is an
  // address nobody uses.
  const [composeFor, setComposeFor] = useState<string | null>(null);
  const [composeBody, setComposeBody] = useState('');
  const [composeBusy, setComposeBusy] = useState(false);
  const [composeNote, setComposeNote] = useState('');
  // t-798 R2 (Jim, required): an approval that the route seam REFUSED used to answer `{ok:true}`
  // while the message died on the unknown-recipient path — the operator saw "approved", the
  // proposal sat approved forever, and nothing said why. The reason is kept per proposal and
  // rendered on its own row; it is cleared when a new decision is taken on that proposal.
  //
  // t-913: this lived BELOW the early return, which is why turning Teams off and on again blanked
  // the app. React counts hooks per render: with `enabled` false the component returned before
  // reaching it ("fewer hooks than expected"), and turning Teams back on reached it again ("more
  // hooks"). Every hook must sit above EVERY early return, so it stays here with its neighbours.
  const [undispatched, setUndispatched] = useState<Record<string, string>>({});
  // t-895: offloading a card to this machine, started FROM the machine. The path already existed
  // and nobody could find it: it lives behind a card's detail overlay, while the operator was
  // told by their own agent to "pick the destination in the Teams panel" — where there was
  // nothing. Same backend, second door. These four sit up here with the other hooks for the
  // t-913 reason above: a hook below an early return blanks the app when Teams is toggled.
  const [deriveFor, setDeriveFor] = useState<string | null>(null);
  const [deriveCards, setDeriveCards] = useState<DerivableCard[]>([]);
  const [deriveNote, setDeriveNote] = useState('');
  // The dialog itself is NOT mounted here. `TaskDetailOverlay` already hosts it app-wide, and
  // importing a .tsx into this file would break every harness that derives its stub table from
  // this component's imports (t-900): `load-ts.cjs` cannot transpile JSX, so the whole table
  // throws. Handing the store the card and the machine opens the same dialog, over the card's own
  // detail, which is also more context than a sidebar popover could give.
  const startOffload = useStore((s) => s.startOffload);

  if (!snapshot?.enabled) return null;

  const candidates = withDuplicateSuffix(snapshot.candidates ?? []);
  const peers = withDuplicateSuffix(
    (snapshot.peers ?? []).map((p) => ({ ...p, codename: p.codename ?? p.team_name ?? p.team_id }))
  );
  const pending = snapshot.pending ?? [];
  // t-940: the two halves of a pairing are two different questions to the person reading them, and
  // they were rendered as one undifferentiated list with one button that said "Pair" on both.
  //   incoming — the other machine asked; the only thing missing is THIS operator's yes.
  //   ours     — we asked and already said yes; nothing to do here but wait or give up.
  // The operator reported pressing "Pair" repeatedly on two machines and never once seeing
  // "someone wants to pair, accept?" — this is the list that had the answer in it.
  const incomingPairings = pending.filter((p) => !p.confirmedByMe);
  const ourPairings = pending.filter((p) => p.confirmedByMe);
  // t-889: ONE decision, named once. The hint belongs on screen exactly when this machine is
  // actually listening and has nothing to show — `discovery.on` is the live socket, so a layer
  // that failed to start does not get to tell anyone to go check their firewall. An older main
  // sends no `discovery` at all: no hint, and the rest of the section renders as before.
  const showDiscoveryHint = candidates.length === 0 && snapshot.discovery?.on === true;
  // t-889 A2: the manual path is offered whenever nothing was found, INCLUDING with discovery off.
  // Gating it on `discovery.on` (my first cut) hid the one way in that needs no discovery at all
  // from precisely the person who has it switched off — or whose layer failed to open the socket.
  const showPairByAddress = candidates.length === 0;
  // t-915: the Windows firewall rule, measured by main on every Teams start.
  const firewall = firewallNotice(snapshot.firewall);
  // t-923: how far the last /24 sweep actually reached. `null` on an older main, on a layer that
  // has not swept yet, and on a sweep with nothing to confess — the line is not a status field.
  const sweep = sweepNotice(snapshot.sweep);

  const pair = (team_id: string, fingerprint: string) => runPairAction({ team_id, fingerprint },
    window.cth.teamsPair, setPairingBusy, setPairingError,
    (error) => t('pairingConfirm.error', { error }));
  const ignore = (team_id: string) => { void window.cth.teamsIgnoreCandidate(team_id); };

  /**
   * t-940: look for teams NOW.
   *
   * Reports what the run found rather than only ending: "Searching…" that turns back into a button
   * says a scan happened and nothing else, which is the state the operator was already in for five
   * minutes at a time. `found` is the number that was not on the list before this press — the
   * question a person asks when they press it.
   */
  const scanNow = async () => {
    setScanBusy(true);
    setScanNote('');
    try {
      const result = await window.cth.teamsScanNow();
      if (!result.ok) { setScanNote(`!${t('teams.scanFailed', { error: result.error ?? '' })}`); return; }
      setScanNote(t('teams.scanDone', { found: result.found ?? 0, candidates: result.candidates ?? 0 }));
    } catch (error) {
      // A scan whose IPC never answered is a failed scan, not a finished one.
      setScanNote(`!${t('teams.scanFailed', { error: error instanceof Error ? error.message : String(error) })}`);
    } finally {
      setScanBusy(false);
    }
  };

  /** t-889 (A2): the path that needs no discovery on either machine. main has accepted
   *  `{host, port}` since t-764 and nothing in the renderer ever sent it, so a network that
   *  filters multicast left the operator with no way in at all. A failure here is reported in
   *  words that say what to try next: a silent failed connection would rebuild, one screen over,
   *  exactly the blank-space bug this card was opened for. */
  /**
   * t-916: send, and say what happened. The IPC answers with the REAL reason rather than a bare
   * ok, because a surface that reports "sent" for a refused message is the failure this card is
   * about — an operator saw six of those and concluded the feature did not exist.
   */
  const sendToPeer = async (teamId: string) => {
    setComposeBusy(true); setComposeNote('');
    try {
      const result = await window.cth.teamsSendMessage(`michael@${teamId}`, '', composeBody, 'teams');
      if (result.ok) { setComposeBody(''); setComposeNote(t('teams.sendMessageSent')); return; }
      setComposeNote(`!${result.error ?? t('teams.sendMessageFailed')}`);
    } catch (error) {
      setComposeNote(`!${error instanceof Error ? error.message : String(error)}`);
    } finally { setComposeBusy(false); }
  };

  /**
   * t-895: open the card picker for one machine, or say why there is nothing to pick.
   *
   * The consent check is made HERE rather than left to the dialog on purpose: a machine that has
   * not consented to orchestration is filtered out of the dialog's own list, so seeding it would
   * open a form whose destination field is empty and whose emptiness explains nothing. The
   * sentence shown is the one the indicator on this very row already uses for that state.
   */
  const openDerive = async (peer: TeamPeerView) => {
    if (deriveFor === peer.team_id) { setDeriveFor(null); return; }
    setDeriveNote(''); setDeriveCards([]); setDeriveFor(peer.team_id);
    if (offerablePeers([peer]).length === 0) {
      setDeriveNote(t('teams.linkNoConsent'));
      return;
    }
    const cards = derivableCards(await window.cth.hiveTasks().catch(() => null));
    setDeriveCards(cards);
    if (cards.length === 0) setDeriveNote(t('teams.offload.noCards'));
  };

  const pairByAddress = async () => {
    const parsed = parsePairAddress(addressHost, addressPort, snapshot.discovery?.port ?? 53318);
    if (!parsed.ok) {
      // t-907 (Kelly's R3): the choice is a tested mapping now, not a ternary here. As a ternary it
      // could only ever name two of the three refusals, and swapping them reddened nothing.
      setAddressError(t(pairAddressParseErrorKey(parsed.reason)));
      return;
    }
    const target = `${parsed.host}:${parsed.port}`;
    setAddressBusy(true); setAddressError('');
    try {
      const result = await window.cth.teamsPair({ host: parsed.host, port: parsed.port });
      if (result.ok) { setAddressHost(''); setAddressPort(''); return; }
      const kind = pairFailureKind(result.error);
      setAddressError(t(pairAddressErrorKey(kind), { target, error: result.error }));
    } catch (error) {
      // A rejected bridge is a failed pairing like any other: never a success, never silence.
      setAddressError(t('teams.pairAddressFailed', { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setAddressBusy(false);
    }
  };
  // t-766/t-772: this was `void window.cth.teamsUnpair(team_id)`. The row vanished from the
  // sidebar on the next snapshot whether or not the peer had actually been unpinned, so a refused
  // revoke read as a completed one — the worst direction for this particular button to lie in.
  // t-772: same toggle shape as Settings → Teams — a refused config write used to leave the
  // switch saying one thing and the running layer doing another, with nothing on screen.
  const toggleAutoRoute = async (autoRoute: boolean) => {
    const outcome = await applyTeamsAction(
      () => window.cth.updateConfig({ teams: { autoRoute } } as Parameters<typeof window.cth.updateConfig>[0]),
      t('teams.changeFailed'));
    setUnpairError(outcome.ok ? '' : outcome.error);
  };
  /** Step 1: read it. The diff never arrives unasked — opening is the operator's own action, and
   *  C7 records it as a read. */
  const openReview = async (correlation_id: string, transfer_id: string) => {
    setRunOutput(null); setReviewError('');
    const reply = await window.cth.teamsReviewOpen(correlation_id, transfer_id).catch((e: unknown) =>
      ({ ok: false as const, error: e instanceof Error ? e.message : t('teams.changeFailed') }));
    if (reply.ok) setReview(reply.review); else { setReview(null); setReviewError(reply.error); }
  };

  /** Steps 2 and 3: approve exactly what is on screen, then run it isolated. They are one button
   *  because they are one sentence for the operator ("run this, in the sandbox"), but two IPC
   *  decisions: an approval that is refused never reaches the run. */
  const approveAndRun = async (opened: TeamReviewView) => {
    setReviewError(''); setRunOutput(null);
    const argv = splitCommandLine(commandLine);
    // t-800b R1 (Jim): the disabled button is what the operator sees; this is what actually holds.
    // An approval with no command would ask C7 to "verify" a stranger's commit by running nothing.
    if (argv.length === 0) { setReviewError(t('teams.reviewArgvRequired')); return; }
    const approved = await applyTeamsAction(() => window.cth.teamsReviewApprove({
      correlation_id: opened.correlation_id, transfer_id: opened.transfer_id, argv,
      timeout_ms: Number(timeoutMs), confirm_candidate_oid: opened.candidate_oid
    }), t('teams.changeFailed'));
    if (!approved.ok) { setReviewError(approved.error); return; }
    const ran = await window.cth.teamsReviewRun(opened.correlation_id).catch((e: unknown) =>
      ({ ok: false as const, error: e instanceof Error ? e.message : t('teams.changeFailed') }));
    if (ran.ok) setRunOutput(`${t('teams.reviewRunPassed')}\n${ran.stdout}${ran.stderr}`);
    else setReviewError(ran.error);
  };

  /** t-800b: the last step. Deliberately its own button: running a stranger's code in a sandbox is
   *  not the same decision as keeping it, and the operator makes the second one after reading the
   *  output of the first. A failure that says "verified, not landed" is shown as it comes — the two
   *  facts are different and the operator needs both. */
  const incorporate = async (opened: TeamReviewView) => {
    setReviewError(''); setRunOutput(null);
    const reply = await window.cth.teamsConvergenceIncorporate(opened.correlation_id).catch((e: unknown) =>
      ({ ok: false as const, error: e instanceof Error ? e.message : t('teams.changeFailed') }));
    if (reply.ok) { setRunOutput(t('teams.incorporateLanded', { branch: reply.branch, repo: reply.repo })); setReview(null); }
    else setReviewError(reply.error);
  };

  const unpair = async (team_id: string) => {
    const outcome = await applyTeamsAction(() => window.cth.teamsUnpair(team_id), t('teams.changeFailed'));
    setUnpairError(outcome.ok ? '' : outcome.error);
  };
  const cancelPending = (team_id: string) => { void window.cth.teamsCancelPairing(team_id); };
  const decideOffload = (action: 'approve' | 'reject' | 'cancel', p: NonNullable<typeof snapshot.offload>[number]) => {
    setUndispatched((prev) => { const next = { ...prev }; delete next[p.proposal_id]; return next; });
    void window.cth.teamsOffloadDecision(action, { proposal_id: p.proposal_id, revision: p.revision, digest: p.digest })
      .then((result) => {
        const reason = (result as { reason?: string }).reason;
        if (action === 'approve' && result.ok === false && reason) {
          setUndispatched((prev) => ({ ...prev, [p.proposal_id]: reason }));
        }
      })
      .catch(() => { /* the row keeps its current state; the snapshot push is the source of truth */ });
  };

  const label = { fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--cth-ink-500)', marginBottom: 4 } as const;
  const row = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '3px 0', color: 'var(--cth-ink-700)' } as const;
  const dot = (color: string) => ({ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 }) as const;
  const btn = { fontSize: 11, padding: '2px 6px', border: '1px solid var(--cth-ink-300)', borderRadius: 3, background: 'var(--cth-paper-100)', cursor: 'pointer' } as const;
  // t-889: the empty-state copy. Smaller and quieter than a row — it is an explanation, not a peer.
  const hint = { fontSize: 11, lineHeight: 1.45, color: 'var(--cth-ink-500)', padding: '2px 0' } as const;

  return (
    <div style={{ marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--cth-ink-200)' }}>
      <div style={label}>{t('teams.sidebarSectionTitle')}</div>
      {(unpairError || snapshot.stopFailure) && (
        <div style={{ fontSize: 11, color: 'var(--cth-coral)', padding: '2px 0' }} role="alert">{unpairError || snapshot.stopFailure}</div>
      )}
      {/* t-915: above everything else on purpose — while this is showing, no other Windows machine
          can see or pair with this one, so every list below it is explained by it. */}
      {firewall && (
        <div style={{ ...hint, display: 'grid', gap: 4 }} role="alert" data-teams-firewall={firewall.rule ?? 'public'}>
          {firewall.rule && (
            <>
              <div><strong>{t(`teams.firewall.${firewall.rule}Title`)}</strong></div>
              <div>{t(`teams.firewall.${firewall.rule}Body`, { port: firewall.port })}</div>
              {firewall.rule === 'blocked'
                ? <div>{t('teams.firewall.blockedHowTo')}</div>
                : <div>{t('teams.firewall.nativePrompt')}</div>}
            </>
          )}
          {firewall.attempt === 'declined' && <div style={{ color: 'var(--cth-coral)' }}>{t('teams.firewall.declined')}</div>}
          {firewall.attempt === 'failed' && <div style={{ color: 'var(--cth-coral)' }}>{t('teams.firewall.failed', { port: firewall.port })}</div>}
          {firewall.attempt === 'unverified' && <div style={{ color: 'var(--cth-coral)' }}>{t('teams.firewall.unverified')}</div>}
          {(firewall.rule === 'missing' || firewall.rule === 'partial') && (
            <div>
              <button type="button" style={btn} disabled={firewall.attempt === 'running'} data-teams-firewall-fix=""
                onClick={() => { void window.cth.teamsFixFirewall(); }}>
                {firewall.attempt === 'running' ? t('teams.firewall.running') : t('teams.firewall.fixButton')}
              </button>
            </div>
          )}
          {firewall.publicNetworks.map((network) => (
            <div key={network} style={{ display: 'grid', gap: 4 }} data-teams-firewall-public={network}>
              <div><strong>{t('teams.firewall.publicTitle', { network })}</strong></div>
              <div>{t('teams.firewall.publicBody', { network })}</div>
              <div>
                <button type="button" style={btn} disabled={firewall.attempt === 'running'}
                  onClick={() => { void window.cth.teamsSetNetworkPrivate(network); }}>
                  {firewall.attempt === 'running' ? t('teams.firewall.running') : t('teams.firewall.publicButton', { network })}
                </button>
              </div>
              <div>{t('teams.firewall.publicHowTo')}</div>
            </div>
          ))}
        </div>
      )}
      <label style={{ ...row, cursor: 'pointer' }}>
        <input type="checkbox" checked={snapshot.autoRoute === true}
          onChange={(e) => { void toggleAutoRoute(e.target.checked); }} />
        <span>{t('teams.toggle.autoRoute')}</span>
        {snapshot.autoRoute && <strong style={{ color: 'var(--cth-status-warning, #b26a00)' }}>{t('teams.autoRouteBadge')}</strong>}
      </label>

      {(snapshot.offload ?? []).map((p) => (
        <div key={`${p.proposal_id}:${p.revision}`} data-team-offload={p.proposal_id} style={{ ...row, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 100%' }}><strong>{p.objective}</strong> · {p.state}</div>
          <span style={{ color: 'var(--cth-ink-500)' }}>{p.destination_team_id} · {p.ceiling.tokens} {t('common.tokens')}</span>
          {p.state === 'proposed' && <>
            <button type="button" style={btn} onClick={() => decideOffload('approve', p)}>{t('blockedBanner.approve')}</button>
            <button type="button" style={btn} onClick={() => decideOffload('reject', p)}>{t('blockedBanner.deny')}</button>
          </>}
          {['approved','queued','accepted','running','overdue','deadline-uncertain'].includes(p.state)
            && <button type="button" style={btn} onClick={() => decideOffload('cancel', p)}>{t('common.cancel')}</button>}
          {undispatched[p.proposal_id] && (
            <div role="alert" data-team-offload-undispatched={p.proposal_id}
              style={{ flex: '1 1 100%', color: 'var(--cth-status-danger, #a11)' }}>
              {t('teams.offload.notDispatched', {
                reason: t([`teams.offload.undispatched.${undispatched[p.proposal_id]}`, 'teams.offload.undispatched.unknown'])
              })}
            </div>
          )}
        </div>
      ))}

      {(snapshot.convergence ?? []).map((result) => (
        <div key={result.identity.correlation_id} data-team-convergence={result.identity.correlation_id} style={{ ...row, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 100%' }}><strong>{result.verification.outcome}</strong>{result.late ? ` · ${t('teams.convergenceLateResult')}` : ''}</div>
          <span style={{ color: 'var(--cth-ink-500)' }}>{result.identity.project_id} · {t('teams.convergenceArtifactCount', { count: result.artifacts.length })}</span>
          {result.choice === null && <>
            <button type="button" style={btn} onClick={() => { void window.cth.teamsConvergenceDecision(result.identity.correlation_id, 'review'); }}>{t('teams.convergenceReview')}</button>
            <button type="button" style={btn} onClick={() => { void window.cth.teamsConvergenceDecision(result.identity.correlation_id, 'ignore'); }}>{t('teams.convergenceIgnore')}</button>
          </>}
          {result.choice === 'review' && <>
            <span style={{ color: 'var(--cth-ink-500)' }}>{t('teams.convergenceReviewRequired')}</span>
            {result.artifacts.map((a) => (
              <button key={a.transfer_id} type="button" style={btn}
                onClick={() => { void openReview(result.identity.correlation_id, a.transfer_id); }}>
                {t('teams.reviewOpenButton')}
              </button>
            ))}
          </>}
          {review?.correlation_id === result.identity.correlation_id && (
            <div style={{ flex: '1 1 100%', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
              <strong style={{ color: 'var(--cth-coral)' }}>{t('teams.reviewUntrusted')}</strong>
              {/* Remote text, rendered as TEXT. The banner C7 puts on top of it is part of the
                *  string, so what the operator reads is exactly what was measured. */}
              <pre style={{ margin: 0, maxHeight: 220, overflow: 'auto', fontSize: 11,
                fontFamily: 'var(--cth-font-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                border: '1px solid var(--cth-ink-200)', padding: 6 }}>{review.diff}</pre>
              <label style={{ fontSize: 11 }}>{t('teams.reviewArgvLabel')}
                <input value={commandLine} data-teams-argv placeholder={t('teams.reviewArgvPlaceholder')}
                  onChange={(e) => setCommandLine(e.target.value)}
                  style={{ width: '100%', fontFamily: 'var(--cth-font-mono)', fontSize: 11 }} />
              </label>
              {splitCommandLine(commandLine).length === 0 && (
                <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('teams.reviewArgvRequired')}</span>
              )}
              {/* What will actually be executed, token by token: the input is split on spaces and
                *  quotes, and showing the result keeps that from being a guess. */}
              <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', fontFamily: 'var(--cth-font-mono)' }}>
                {splitCommandLine(commandLine).map((token, i) => <span key={i}>[{token}] </span>)}
              </div>
              <label style={{ fontSize: 11 }}>{t('teams.reviewTimeoutLabel')}
                <input value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)} inputMode="numeric" style={{ width: 90, fontSize: 11 }} />
              </label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" style={btn} data-teams-approve disabled={splitCommandLine(commandLine).length === 0}
                  onClick={() => { void approveAndRun(review); }}>{t('teams.reviewApproveButton')}</button>
                <button type="button" style={btn} data-teams-incorporate={review.correlation_id}
                  disabled={splitCommandLine(commandLine).length === 0}
                  onClick={() => { void incorporate(review); }}>{t('teams.incorporateButton')}</button>
                <button type="button" style={btn} onClick={() => { setReview(null); setRunOutput(null); setReviewError(''); }}>{t('common.cancel')}</button>
              </div>
              {reviewError && <span style={{ fontSize: 11, color: 'var(--cth-coral)' }} role="alert">{reviewError}</span>}
              {runOutput !== null && <pre style={{ margin: 0, maxHeight: 160, overflow: 'auto', fontSize: 11,
                fontFamily: 'var(--cth-font-mono)', whiteSpace: 'pre-wrap' }}>{runOutput}</pre>}
            </div>
          )}
        </div>
      ))}

      {snapshot.self && (
        <div style={row}>
          <span style={dot('var(--cth-status-success, #4caf50)')} />
          {/* The codename is display-only and never translated (Addendum §6) — rendered
           *  verbatim, not through t(). */}
          <strong>{snapshot.self.codename}</strong>
          <span style={{ color: 'var(--cth-ink-500)' }}>— {t('teams.thisTeam')}</span>
        </div>
      )}

      {peers.map((p) => {
        // t-890: the dot used to be `online` alone — announce freshness — and read as "we are
        // talking". Measured on real machines: fresh announces every 30s and a GREEN dot while
        // `peerComm=false` blocked every exchange. `link.online` keeps that half honestly; the
        // state says whether anything can actually move, and names the switch in the way.
        const link = peerLinkState(p, { peerComm: snapshot.gates?.peerComm !== false,
          emergencyStop: snapshot.gates?.emergencyStop === true }, Date.now());
        const online = link.online;
        const expanded = expandedPeerId === p.team_id;
        return (
          <div key={p.team_id}>
            <div
              style={{ ...row, cursor: 'pointer' }}
              onClick={() => setExpandedPeerId(expanded ? null : p.team_id)}
            >
              <span style={dot(linkStateColor(link.state))} data-teams-link-state={link.state} />
              <span>{p.team_name ? `${p.team_name} — ` : ''}{p.display}{p.os ? ` · ${p.os === 'win' ? t('pairingConfirm.osWindows') : t('pairingConfirm.osLinux')}` : ''}</span>
              {p.role === 'orchestrator' && <span style={{ color: 'var(--cth-ink-500)' }}>· {t('teams.roleOrchestrator')}</span>}
              <span style={{ color: 'var(--cth-ink-500)' }}>
                · {online ? t('teams.statusOnline') : t('teams.statusOffline')}
                {!online && p.last_seen && ` · ${t('teams.lastSeen', { time: relativeTimeMs(p.last_seen, t) })}`}
                {/* t-890: said NEXT TO the freshness rather than instead of it. A peer can be
                    heard and still be unable to exchange anything, and the operator needs both
                    halves — which one is broken decides whether they touch a switch or a cable. */}
                {link.state !== 'talking' && link.state !== 'silent' && (
                  <span data-teams-link-reason=""> · {t(linkStateKey(link.state))}</span>
                )}
              </span>
              <button
                type="button" style={{ ...btn, marginLeft: 'auto' }}
                onClick={(e) => { e.stopPropagation(); void unpair(p.team_id); }}
              >{t('teams.unpairButton')}</button>
            </div>
            {expanded && (
              <div style={{ ...row, flexDirection: 'column', alignItems: 'flex-start', gap: 2, paddingLeft: 13, color: 'var(--cth-ink-500)' }}>
                <div style={label}>{t('teams.detailTitle')}</div>
                <div>{t('teams.detailTeamId')}: <span style={{ fontFamily: 'var(--cth-font-mono)' }}>{p.team_id}</span></div>
                <div>{t('teams.detailHost')}: {p.host_name}</div>
                {p.pairedAt && <div>{t('teams.detailPairedAt')}: {relativeTimeMs(p.pairedAt, t)}</div>}
                {/* t-916: the address, copyable, next to the button that uses it. */}
                <div data-team-address={p.team_id}>
                  {t('teams.detailAddress')}:{' '}
                  <span style={{ fontFamily: 'var(--cth-font-mono)' }}>{`michael@${p.team_id}`}</span>{' '}
                  <button type="button" style={btn} data-team-address-copy={p.team_id}
                    onClick={() => { void navigator.clipboard?.writeText(`michael@${p.team_id}`); }}>
                    {t('teams.detailAddressCopy')}
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 4, marginTop: 2 }}>
                  <button type="button" style={btn} data-team-send-open={p.team_id}
                    onClick={() => { setComposeFor(composeFor === p.team_id ? null : p.team_id);
                      setComposeBody(''); setComposeNote(''); }}>
                    {t('teams.sendMessageButton')}
                  </button>
                  {/* t-895: the second door. Next to Send because they are the same question asked
                      of the same machine — "talk to it" and "hand it work". */}
                  <button type="button" style={btn} data-team-derive-open={p.team_id}
                    onClick={() => { void openDerive(p); }}>
                    {t('teams.offload.fromPeerButton')}
                  </button>
                </div>
                {deriveFor === p.team_id && (
                  <div style={{ display: 'grid', gap: 2, marginTop: 2, width: '100%' }} data-team-derive={p.team_id}>
                    {deriveNote
                      ? (
                        <div style={hint} role="alert" data-team-derive-note={p.team_id}>{deriveNote}</div>
                      ) : (
                        <select
                          style={{ width: '100%', fontSize: 11 }}
                          aria-label={t('teams.offload.pickCard')}
                          data-team-derive-card={p.team_id}
                          defaultValue=""
                          onChange={(e) => {
                            const card = deriveCards.find((c) => c.id === e.target.value);
                            if (card) { startOffload(card.id, p.team_id); setDeriveFor(null); }
                          }}
                        >
                          <option value="">{t('teams.offload.pickCard')}</option>
                          {/* The id is shown as well as the title: the operator's agent names cards
                              by id ("derive TP-126"), and a title alone is not the same handle. */}
                          {deriveCards.map((c) => (
                            <option key={c.id} value={c.id}>{c.id} — {c.title}</option>
                          ))}
                        </select>
                      )}
                  </div>
                )}
                {composeFor === p.team_id && (
                  <div style={{ display: 'grid', gap: 2, marginTop: 2, width: '100%' }} data-team-compose={p.team_id}>
                    <textarea
                      value={composeBody}
                      onChange={(e) => setComposeBody(e.target.value)}
                      placeholder={t('teams.sendMessagePlaceholder')}
                      aria-label={t('teams.sendMessageButton')}
                      rows={3}
                      style={{ width: '100%', fontSize: 11, padding: '2px 4px' }}
                    />
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="button" style={btn} disabled={composeBusy || !composeBody.trim()}
                        data-team-send-submit={p.team_id}
                        onClick={() => { void sendToPeer(p.team_id); }}>
                        {composeBusy ? t('teams.sendMessageSending') : t('teams.sendMessageSend')}
                      </button>
                    </div>
                    {composeNote && (
                      <div data-team-send-note={p.team_id}
                        style={{ ...hint, color: composeNote.startsWith('!') ? 'var(--cth-danger-600, #b00)' : 'var(--cth-ink-500)' }}>
                        {composeNote.replace(/^!/, '')}
                      </div>
                    )}
                  </div>
                )}
                <div style={{ fontStyle: 'italic' }}>{t('teams.detailMoreLater')}</div>
              </div>
            )}
          </div>
        );
      })}
      {peers.length === 0 && <div style={{ ...row, color: 'var(--cth-ink-500)' }}>{t('teams.trustedEmpty')}</div>}

      {pairingError && <div data-team-pairing-error style={{ ...row, color: 'var(--cth-coral)' }}>{pairingError}</div>}

      {/* t-940: AN INCOMING REQUEST, said as one. This block used to be the same unlabelled list
          as the one below it, with the same word on its button as a row in "Discovered" — so the
          moment the product was waiting for one click, the screen looked exactly like the moment
          before anything had happened. The operator pressed Pair on both machines, in capitals,
          and never saw a request. The heading, the sentence and the verb "Accept" exist so that
          the one row that needs a decision cannot be read as one that does not. */}
      {incomingPairings.length > 0 && (
        <div style={{ marginTop: 6 }} data-teams-pair-requests="">
          <div style={label}>{t('teams.pending.requestsTitle')}</div>
          {incomingPairings.map((p) => (
            <div key={p.team_id} style={row}>
              <span style={dot('var(--cth-status-waiting, #f0ad4e)')} />
              <span style={{ flex: 1 }}>
                {/* t-651's rule, kept: the codename is DATA and never passes through t(). So the
                    machine's name is rendered as itself and the sentence is translated beside it,
                    rather than interpolated into a string i18next would hand back. All four
                    locales put the name first, which is what makes the split read naturally. */}
                <strong>{`«${p.codename ?? t('teams.unknownMachine')}» `}{t('teams.pending.wantsToPair')}</strong>
                <span style={{ color: 'var(--cth-ink-500)' }}>
                  {p.os ? ` · ${p.os === 'win' ? t('pairingConfirm.osWindows') : t('pairingConfirm.osLinux')}` : ''}
                  {` · ${shortFingerprint(p.fingerprint)}`}
                  {/* angela's t-651 nit 2: hasPeerRecord was delivered but rendered nowhere — the
                      "they've already confirmed" ritual feedback this field exists for. It stays,
                      as the reassurance that accepting here ENDS the ceremony rather than starting
                      another round of it. */}
                  {p.hasPeerRecord && ` · ${t('teams.pending.peerAlreadyConfirmed')}`}
                </span>
              </span>
              <button type="button" data-team-pair={p.team_id} data-team-pair-accept={p.team_id}
                disabled={pairingBusy === p.team_id} style={btn}
                onClick={() => { void pair(p.team_id, p.fingerprint); }}>
                {pairingBusy === p.team_id ? t('pairingConfirm.confirming') : t('teams.pending.acceptButton')}
              </button>
              {/* Dismisses the request without blocking the team: `cancelPairing` drops the
                  in-flight ceremony only, so the same machine can ask again (PairingState.ignore
                  is the other, harsher gesture, and it belongs to the Discovered row). */}
              <button type="button" data-team-pair-ignore={p.team_id} style={btn}
                onClick={() => cancelPending(p.team_id)}>{t('teams.pending.ignoreButton')}</button>
            </div>
          ))}
        </div>
      )}

      {/* Our own half: we asked and already confirmed. Nothing to decide, so no "Accept" —
          the button here is a retry for a reply that never came, which is what it always was. */}
      {ourPairings.length > 0 && (
        <div style={{ marginTop: 6 }} data-teams-pair-waiting="">
          <div style={label}>{t('teams.pending.waitingTitle')}</div>
          {ourPairings.map((p) => (
            <div key={p.team_id} style={row}>
              <span style={dot('var(--cth-status-waiting, #f0ad4e)')} />
              <strong>{p.codename ?? t('teams.unknownMachine')}</strong>
              <span style={{ color: 'var(--cth-ink-500)' }}>
                {p.os ? `· ${p.os === 'win' ? t('pairingConfirm.osWindows') : t('pairingConfirm.osLinux')} · ` : '· '}
                {shortFingerprint(p.fingerprint)} · {t('teams.pending.waitingForPeer')}
              </span>
              <button type="button" data-team-pair={p.team_id} disabled={pairingBusy === p.team_id}
                style={{ ...btn, marginLeft: 'auto' }} onClick={() => { void pair(p.team_id, p.fingerprint); }}>
                {pairingBusy === p.team_id ? t('pairingConfirm.confirming') : t('teams.pending.retryButton')}
              </button>
              <button type="button" style={btn} onClick={() => cancelPending(p.team_id)}>{t('teams.pending.cancelButton')}</button>
            </div>
          ))}
        </div>
      )}

      {/* t-889: this block used to be `candidates.length > 0 && (…)`, so a machine that found
          nobody rendered NOTHING — discovery ON with zero peers and discovery OFF looked exactly
          the same, and so did the two announces this app drops in silence (a cloned identity, a
          pinned team_id whose fingerprint changed). The human who reported t-888 was looking at
          this blank space. Now the section exists whenever the discovery socket is actually up,
          and when it has nothing to list it says what to check — including the NIC it is
          announcing on, which is what distinguishes "wrong network" from "nobody is there". */}
      {(candidates.length > 0 || showDiscoveryHint || showPairByAddress) && (
        <div style={{ marginTop: 6 }}>
          {/* t-940: the button the operator asked for, next to the list it fills. Both halves of
              looking (the /24 sweep and the multicast hello) ran on timers only — five minutes and
              thirty seconds — so someone who had just plugged in a cable or started the app on the
              second machine had nothing to press. "es random todo" was their word for it. The
              automatic sweep is unchanged; this only asks for one now, and says what it found. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ ...label, flex: 1 }}>{t('teams.candidatesTitle')}</div>
            <button type="button" data-teams-scan-now="" style={btn} disabled={scanBusy}
              onClick={() => { void scanNow(); }}>
              {scanBusy ? t('teams.scanRunning') : t('teams.scanButton')}
            </button>
          </div>
          {scanNote && (
            <div data-teams-scan-note="" role="status"
              style={{ ...hint, color: scanNote.startsWith('!') ? 'var(--cth-coral)' : 'var(--cth-ink-500)' }}>
              {scanNote.replace(/^!/, '')}
            </div>
          )}
          {showDiscoveryHint && snapshot.discovery && (
            <div style={{ ...hint, display: 'grid', gap: 2 }} data-teams-no-candidates="">
              <div><strong>{t('teams.noCandidates')}</strong></div>
              <div>{t('teams.noCandidatesBoth')}</div>
              <div>{t('teams.noCandidatesNetwork')}</div>
              <div>{t('teams.noCandidatesFirewall', { port: snapshot.discovery.port })}</div>
              <div>{t('teams.noCandidatesMulticast')}</div>
              <div>{t('teams.noCandidatesStatic')}</div>
              <div data-teams-announcing="">
                {snapshot.discovery.interfaces.length === 0
                  ? t('teams.announcingNowhere')
                  : t('teams.announcingOn', {
                    interfaces: snapshot.discovery.interfaces.map((i) => `${i.name} ${i.address}`).join(', ')
                  })}
              </div>
            </div>
          )}
          {/* t-923: the reach of the TCP sweep, next to the list it limits. One line, and only when
              there is a limit: the sweep is what finds the peers multicast never delivers, so a
              person reading this list is entitled to know it looked at 254 addresses on the
              interfaces it chose and not at "the network". It is NOT inside the no-candidates block
              on purpose — finding one machine and missing the second one is the exact shape of the
              incident t-921 was opened for, and that case has a non-empty list. */}
          {sweep && (
            <div style={hint} data-teams-sweep-reach="">{t(sweep.key, sweep.vars)}</div>
          )}
          {/* t-889 (A2): the way in that does not depend on the network passing multicast. Rendered
              with the discovery block because this is where a person looks when nobody appeared —
              and it is the answer for the most likely reason nobody did. */}
          {showPairByAddress && (
            <div style={{ marginTop: 8 }} data-teams-pair-address="">
              <div style={label}>{t('teams.pairByAddressTitle')}</div>
              <div style={hint}>{t('teams.pairByAddressHint')}</div>
              <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                <input
                  value={addressHost}
                  onChange={(e) => setAddressHost(e.target.value)}
                  placeholder={t('teams.pairByAddressHostPlaceholder')}
                  aria-label={t('teams.pairByAddressTitle')}
                  style={{ flex: 1, minWidth: 0, fontSize: 11, padding: '2px 4px' }}
                />
                <input
                  value={addressPort}
                  onChange={(e) => setAddressPort(e.target.value)}
                  placeholder={t('teams.pairByAddressPortPlaceholder')}
                  aria-label={t('teams.pairByAddressPortPlaceholder')}
                  style={{ width: 56, fontSize: 11, padding: '2px 4px' }}
                />
                <button type="button" style={btn} disabled={addressBusy}
                  data-teams-pair-address-submit="" onClick={() => { void pairByAddress(); }}>
                  {addressBusy ? t('teams.pairByAddressPairing') : t('teams.pairByAddressButton')}
                </button>
              </div>
              {addressError && (
                <div style={{ ...hint, color: 'var(--cth-danger-600, #b00)' }} data-teams-pair-address-error="">
                  {addressError}
                </div>
              )}
            </div>
          )}
          {candidates.map((c) => (
            <div key={c.team_id} style={row}>
              <span style={dot('var(--cth-ink-400)')} />
              <strong>{c.display}</strong>
              <span style={{ color: 'var(--cth-ink-500)' }}>· {c.os === 'win' ? t('pairingConfirm.osWindows') : t('pairingConfirm.osLinux')} · {shortFingerprint(c.fingerprint)}</span>
              <button type="button" data-team-pair={c.team_id} disabled={pairingBusy === c.team_id}
                style={{ ...btn, marginLeft: 'auto' }} onClick={() => { void pair(c.team_id, c.fingerprint); }}>
                {pairingBusy === c.team_id ? t('pairingConfirm.confirming') : t('teams.pairButton')}
              </button>
              <button type="button" style={btn} onClick={() => ignore(c.team_id)}>{t('teams.ignoreButton')}</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
