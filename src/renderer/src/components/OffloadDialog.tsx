import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TeamsSnapshot } from '../../../shared/teamsIpc';
import { buildProposeRequest, offerablePeers, peerLabel, refusalKeys } from '@/teams/offloadForm';

/**
 * t-798 — "Offload to…", the operator's side of the outbound entry point.
 *
 * Until this existed the ONLY way to describe a task for another machine was to hand-write a
 * `team_task` JSON into a hive message body. This is the form that replaces that, and everything
 * it asks for is asked for a reason.
 *
 * WHY THIS IS A FORM AND NOT A ONE-CLICK BUTTON. A kanban card carries a title and a description.
 * It does not carry tools, boundaries, acceptance criteria or expected evidence — and deriving
 * them from the title is the one shortcut that would make this dangerous: a proposal assembled
 * that way still classifies as self-contained, and it would send another machine off to do
 * something nobody actually specified, against a budget the operator never really set. So the
 * objective is seeded from the card (that IS the card's own words) and everything else is typed
 * by the person who will be accountable for the result.
 *
 * WHY THE REFUSAL IS RENDERED IN FULL. `describeOffload` refuses under ten distinct names, and
 * they mean genuinely different things to the person standing here: `base-undeterminable` means
 * *your git is broken*, `repo-not-registered` means *register this repo first*, `human-qa` means
 * *this card is waiting on you*. A dialog that collapsed those into "could not offload" is how an
 * operator concludes the feature is simply broken — the same argument baseVerify makes one layer
 * down, and the reason this maps every reason to its own sentence.
 *
 * The one fact the operator cannot win on is `has_human_qa`: main reads it from the ledger and
 * ORs it in, so the checkbox below can only ever make the answer stricter.
 */

export interface OffloadDialogProps {
  cardId: string;
  cardTitle: string;
  /** t-895: the machine the operator started from, when they came from a peer card rather than
   *  from the card itself. Only a seed — an id the peer list does not offer is dropped below. */
  initialPeerId?: string;
  onClose: () => void;
}

export function OffloadDialog({ cardId, cardTitle, initialPeerId, onClose }: OffloadDialogProps) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<TeamsSnapshot | null>(null);
  const [repos, setRepos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const [peerId, setPeerId] = useState(initialPeerId ?? '');
  const [repo, setRepo] = useState('');
  const [objective, setObjective] = useState(cardTitle);
  const [output, setOutput] = useState('');
  const [tools, setTools] = useState('');
  const [boundaries, setBoundaries] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [evidence, setEvidence] = useState('');
  const [tokens, setTokens] = useState('50000');
  const [usd, setUsd] = useState('2');
  const [wallMinutes, setWallMinutes] = useState('30');
  const [deadlineHours, setDeadlineHours] = useState('4');
  const [facts, setFacts] = useState({ has_credentials: false, has_human_qa: false,
    requires_local_paths: false, is_release_cut: false, result_verifiable: true });

  useEffect(() => {
    void window.cth.teamsSnapshot().then(setSnapshot).catch(() => setSnapshot(null));
    void window.cth.getConfig?.().then((cfg) => setRepos((cfg?.registeredRepos ?? []) as string[])).catch(() => setRepos([]));
  }, []);

  const peers = useMemo(() => offerablePeers(snapshot?.peers), [snapshot]);
  // t-895: a seeded machine that is not offerable is NOT silently kept. The select would render
  // the em dash option (no option matches) while the state still held the id, so the operator
  // would be proposing to a machine the list in front of them says it cannot send work to.
  const selectedPeer = peers.some((p) => p.team_id === peerId) ? peerId : '';

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const result = await window.cth.teamsProposeOffload(buildProposeRequest(cardId, {
        peerId: selectedPeer, repo, objective, output, tools, boundaries, acceptance, evidence,
        tokens, usd, wallMinutes, deadlineHours, facts
      }));
      if (result.ok) setDone(true);
      // The main side answers with the refusal's own name; render its sentence, never a generic one.
      else setError(t(refusalKeys(result.error)));
    } catch { setError(t('teams.offload.refused.unknown')); }
    finally { setBusy(false); }
  };

  const field = { display: 'block', width: '100%', fontSize: 12, padding: '4px 6px', marginBottom: 8,
    border: '1px solid var(--cth-ink-300)', borderRadius: 3, background: 'var(--cth-paper-100)',
    color: 'var(--cth-ink-700)', boxSizing: 'border-box' } as const;
  const label = { fontSize: 10, fontWeight: 700, letterSpacing: '0.06em',
    color: 'var(--cth-ink-500)', marginBottom: 2 } as const;
  const btn = { fontSize: 12, padding: '4px 10px', border: '1px solid var(--cth-ink-300)',
    borderRadius: 3, background: 'var(--cth-paper-100)', cursor: 'pointer' } as const;

  const listField = (title: string, value: string, set: (v: string) => void) => (
    <div>
      <div style={label}>{title}</div>
      <textarea style={{ ...field, minHeight: 48, fontFamily: 'inherit' }} value={value}
        placeholder={t('teams.offload.listHint')} onChange={(e) => set(e.target.value)} />
    </div>
  );

  return (
    // t-895 (Ryan's blocker, measured): this was 60 and the task detail that hosts it is 280, so
    // the dialog rendered UNDER the detail and under its click-to-close backdrop. It is mounted as
    // that detail's sibling, which means the number has to beat it or the form cannot be reached —
    // true for the card-detail door since t-798, not just for the new peer-card one. 281 clears the
    // detail and stays below the 290 layer (IdePanel and its fallback), which is meant to be on top.
    <div data-offload-dialog={cardId} style={{ position: 'fixed', inset: 0, zIndex: 281,
      background: 'rgba(0,0,0,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ width: 460, maxHeight: '86vh', overflowY: 'auto', padding: 16, borderRadius: 6,
        background: 'var(--cth-paper-50, #fff)', border: '1px solid var(--cth-ink-300)' }}>
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10, color: 'var(--cth-ink-700)' }}>
          {t('teams.offload.title')}
        </div>

        {done ? (
          <>
            {/* Proposing is not sending. The operator still has to approve it in the Teams inbox,
                and saying so here is the difference between a queue and a surprise. */}
            <div style={{ fontSize: 12, marginBottom: 12, color: 'var(--cth-ink-700)' }}>{t('teams.offload.proposed')}</div>
            <button type="button" style={btn} onClick={onClose}>{t('common.close')}</button>
          </>
        ) : (
          <>
            <div style={label}>{t('teams.offload.peer')}</div>
            {peers.length === 0
              ? <div style={{ fontSize: 12, marginBottom: 8, color: 'var(--cth-ink-500)' }}>{t('teams.offload.noPeers')}</div>
              : (
                <select style={field} value={selectedPeer} onChange={(e) => setPeerId(e.target.value)}>
                  <option value="">—</option>
                  {peers.map((p) => <option key={p.team_id} value={p.team_id}>{peerLabel(p)}</option>)}
                </select>
              )}

            <div style={label}>{t('teams.offload.repo')}</div>
            {repos.length === 0
              ? <div style={{ fontSize: 12, marginBottom: 8, color: 'var(--cth-ink-500)' }}>{t('teams.offload.noRepos')}</div>
              : (
                <select style={field} value={repo} onChange={(e) => setRepo(e.target.value)}>
                  <option value="">—</option>
                  {repos.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              )}

            <div style={label}>{t('teams.offload.objective')}</div>
            <input style={field} value={objective} onChange={(e) => setObjective(e.target.value)} />
            <div style={label}>{t('teams.offload.output')}</div>
            <input style={field} value={output} onChange={(e) => setOutput(e.target.value)} />

            {listField(t('teams.offload.tools'), tools, setTools)}
            {listField(t('teams.offload.boundaries'), boundaries, setBoundaries)}
            {listField(t('teams.offload.acceptance'), acceptance, setAcceptance)}
            {listField(t('teams.offload.evidence'), evidence, setEvidence)}

            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <div style={label}>{t('teams.offload.tokens')}</div>
                <input style={field} value={tokens} onChange={(e) => setTokens(e.target.value)} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={label}>{t('teams.offload.usd')}</div>
                <input style={field} value={usd} onChange={(e) => setUsd(e.target.value)} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={label}>{t('teams.offload.wallMinutes')}</div>
                <input style={field} value={wallMinutes} onChange={(e) => setWallMinutes(e.target.value)} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={label}>{t('teams.offload.deadlineHours')}</div>
                <input style={field} value={deadlineHours} onChange={(e) => setDeadlineHours(e.target.value)} />
              </div>
            </div>

            {(['has_credentials', 'requires_local_paths', 'is_release_cut', 'result_verifiable'] as const).map((key) => (
              <label key={key} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12,
                color: 'var(--cth-ink-700)', marginBottom: 2 }}>
                <input type="checkbox" checked={facts[key]}
                  onChange={(e) => setFacts((f) => ({ ...f, [key]: e.target.checked }))} />
                <span>{t(`teams.offload.facts.${key}`)}</span>
              </label>
            ))}

            {error && <div role="alert" style={{ fontSize: 12, margin: '10px 0',
              color: 'var(--cth-status-danger, #a11)' }}>{error}</div>}

            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <button type="button" style={btn} disabled={busy || !selectedPeer || !repo} onClick={() => void submit()}>
                {busy ? t('teams.offload.submitting') : t('teams.offload.submit')}
              </button>
              <button type="button" style={btn} onClick={onClose}>{t('common.cancel')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
