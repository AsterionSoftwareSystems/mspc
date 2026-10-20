import { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { useStore } from '@/store/store';
import { whenVisible } from '@/hooks/whenVisible';

/**
 * WORKERS — live god-triggered ephemeral Slack workers (the Phase-1 spawn loop):
 * fresh isolated worktree → does a job → replies in-thread → safe teardown. This
 * tab reads main's `liveWorkers` map (via workers:list) so a human can SEE what's
 * running and stop one by hand; it also surfaces worktrees PRESERVED at teardown
 * (held until their work integrates, then auto-GC'd) so nothing silently piles up.
 */

// Types flow from main's `workers:list` handler via the typed `window.cth` global
// (declared in preload/index.d.ts) — derived here so there's no cross-package import.
type WorkersData = Awaited<ReturnType<typeof window.cth.listWorkers>>;
type WorkerSnapshot = WorkersData['live'][number];
type PreservedWorktreeSnapshot = WorkersData['preserved'][number];
type QuarantineEntry = Awaited<ReturnType<typeof window.cth.listQuarantine>>[number];

const POLL_MS = 2000;
// t-2045: quarantine entries change far less often than live-worker stats (token
// counts, idle time) — only at teardown or an ASTRAL GC sweep — and each poll is a
// real backend call (opens the ASTRAL store). A slower, separate interval.
const QUARANTINE_POLL_MS = 15_000;

function relAge(ms: number): string {
  if (ms < 1000) return '0s';
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

const card: React.CSSProperties = {
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
  padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6
};
const metaRow: React.CSSProperties = {
  display: 'flex', flexWrap: 'wrap', gap: '4px 14px', fontFamily: 'var(--cth-font-mono)',
  fontSize: 11, color: 'var(--cth-ink-700)'
};
const sectionHead: React.CSSProperties = {
  fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 700, textTransform: 'uppercase',
  letterSpacing: 0.5, color: 'var(--cth-ink-900)', margin: '2px 0'
};

function StatusBadge({ w }: { w: WorkerSnapshot }) {
  const { t } = useTranslation();
  const releasing = w.status === 'releasing';
  return (
    <span style={{
      fontFamily: 'var(--cth-font-mono)', fontSize: 10, padding: '1px 6px',
      textTransform: 'uppercase', letterSpacing: 0.5,
      color: releasing ? 'var(--cth-paper-100)' : 'var(--cth-ink-900)',
      background: releasing ? 'var(--cth-ink-700)' : 'var(--cth-green, #2f8f4e)',
      boxShadow: releasing ? 'none' : 'inset 0 0 0 1px var(--cth-ink-100)'
    }}>
      {releasing ? t('workersTab.stopping') : t('workersTab.working')}
    </span>
  );
}

export function WorkersTab() {
  const { t } = useTranslation();
  const godName = useStore((s) => s.agents.find((a) => a.isGod)?.name) ?? t('common.orchestrator');
  const [data, setData] = useState<WorkersData | null>(null);
  const [stopping, setStopping] = useState<Record<string, boolean>>({});
  /** t-785: why a stop did NOT happen, per worker. Empty is the only "it worked" — the flag above
   *  is optimistic and short-lived, and the authoritative state is `releasing` from the listing. */
  const [stopError, setStopError] = useState<Record<string, string>>({});

  const refresh = useCallback(() => {
    window.cth.listWorkers().then((next) => {
      setData(next);
      // t-785: a stop error belongs to the worker that is STILL THERE. `workerId` is
      // `worker-<request id>`, and the spawn guard only refuses a duplicate that is live RIGHT
      // NOW — so the same id comes back on a later request, and a leftover error would greet a
      // brand-new worker with the previous one's failure. Dropping ids the listing no longer
      // carries also keeps the map from growing for the length of the session.
      const listed = new Set(next.live.map((w) => w.workerId));
      const prune = (m: Record<string, string>) => {
        const keep = Object.keys(m).filter((id) => listed.has(id));
        return keep.length === Object.keys(m).length ? m : Object.fromEntries(keep.map((id) => [id, m[id]]));
      };
      setStopError(prune);
    }).catch(() => { /* main not ready */ });
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(whenVisible(refresh), POLL_MS); // t-516 C2
    return () => clearInterval(timer);
  }, [refresh]);

  /**
   * t-785 — STOPPING IS VERIFIED, NOT ASSERTED.
   *
   * The old version set `stopping[workerId]` and never cleared it. On the happy path that is
   * invisible (the worker dies and the row leaves the next listing); on any failure the button
   * stayed disabled and mislabelled "stopping…" until the tab was remounted, with the error
   * swallowed by a catch that claimed the row vanishing would surface it.
   *
   * AND THE FAILURE THAT MATTERS DOES NOT REJECT: `workers:stop` RESOLVES `{ ok: false, error }`
   * for every declared refusal — unknown id, no such live worker, a kill that threw — so the
   * result has to be READ. Only a handler that throws reaches `catch`. Both shapes end the same
   * way: the flag is cleared, the reason is shown, and the button is clickable again.
   */
  const stop = useCallback((workerId: string) => {
    setStopping((s) => ({ ...s, [workerId]: true }));
    setStopError((e) => { if (!(workerId in e)) return e; const rest = { ...e }; delete rest[workerId]; return rest; });
    const failed = (detail: string) => setStopError((e) => ({ ...e, [workerId]: detail }));
    window.cth.stopWorker(workerId)
      .then((r) => {
        if (r?.ok) return;
        failed(r?.error ? t('workersTab.stopFailed', { error: r.error }) : t('workersTab.stopFailedUnknown'));
      })
      .catch((err: unknown) => failed(t('workersTab.stopFailed', {
        error: err instanceof Error ? err.message : String(err)
      })))
      .finally(() => {
        setStopping((s) => { const rest = { ...s }; delete rest[workerId]; return rest; });
        refresh();
      });
  }, [refresh, t]);

  // t-2045 (angela's K2 follow-up to t-2041): what's piling up in ASTRAL's
  // quarantine — empty on the default `git` mode, so this never shows for
  // anyone who hasn't opted into astral/auto.
  const [quarantine, setQuarantine] = useState<QuarantineEntry[]>([]);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /** Per-entry outcome of the LAST delete attempt — `deleted:false` is a normal,
   *  expected answer (ASTRAL re-checked and said no), not an error to retry blindly. */
  const [deleteNote, setDeleteNote] = useState<Record<string, string>>({});

  const refreshQuarantine = useCallback(() => {
    window.cth.listQuarantine().then(setQuarantine).catch(() => { /* main not ready, or astral not configured */ });
  }, []);

  useEffect(() => {
    refreshQuarantine();
    const timer = setInterval(whenVisible(refreshQuarantine), QUARANTINE_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshQuarantine]);

  /** Same verified-not-asserted shape as `stop` above: `confirmDeleteQuarantine`
   *  RESOLVES `{deleted:false, reason}` for every declared refusal (a live process,
   *  undecidable, not supported yet) — that has to be read and shown, not treated
   *  as the happy path just because the promise didn't reject. */
  const deleteEntry = useCallback((entry: QuarantineEntry) => {
    setDeletingId(entry.id);
    setConfirmingDeleteId(null);
    window.cth.confirmDeleteQuarantine(entry.repoPath, entry.id)
      .then((r) => {
        const note = r.deleted
          ? (r.capturedAs ? t('workersTab.quarantineDeletedCaptured', { id: r.capturedAs }) : t('workersTab.quarantineDeleted'))
          : (r.reason ? t('workersTab.quarantineDeleteFailed', { reason: r.reason }) : t('workersTab.quarantineDeleteFailedUnknown'));
        setDeleteNote((n) => ({ ...n, [entry.id]: note }));
      })
      .catch((err: unknown) => setDeleteNote((n) => ({
        ...n, [entry.id]: t('workersTab.quarantineDeleteFailed', { reason: err instanceof Error ? err.message : String(err) })
      })))
      .finally(() => {
        setDeletingId(null);
        refreshQuarantine();
      });
  }, [refreshQuarantine, t]);

  const live = data?.live ?? [];
  const preserved = data?.preserved ?? [];
  const max = data?.maxWorkers ?? 4;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '12px 14px 16px', overflow: 'auto' }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={sectionHead}>{t('workersTab.liveWorkers')}</span>
          <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-700)' }}>
            {live.length} / {max}
          </span>
        </div>
        <p style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-700)', margin: '2px 0 8px' }}>
          {t('workersTab.liveIntro', { godName })}
        </p>

        {live.length === 0 ? (
          <div style={{ ...card, color: 'var(--cth-ink-700)', fontFamily: 'var(--cth-font-ui)', fontSize: 12 }}>
            {t('workersTab.noneRunning')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {live.map((w) => (
              <div key={w.workerId} style={card}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <StatusBadge w={w} />
                    <span style={{
                      fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)',
                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
                    }}>{w.name}</span>
                    {w.hasSlack && (
                      <span title={t('workersTab.repliesToSlack')} style={{
                        fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-700)',
                        boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', padding: '0 5px'
                      }}>slack</span>
                    )}
                  </div>
                  <PixelButton
                    onClick={() => stop(w.workerId)}
                    disabled={w.releasing || !!stopping[w.workerId]}
                  >
                    {w.releasing || stopping[w.workerId] ? t('workersTab.stoppingEllipsis') : t('workersTab.stop')}
                  </PixelButton>
                </div>
                {stopError[w.workerId] && (
                  <div role="alert" style={{
                    fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-danger, #6E1423)'
                  }}>{stopError[w.workerId]}</div>
                )}
                <div style={metaRow}>
                  <span title={t('workersTab.workerIdTitle')}>{w.workerId}</span>
                  <span title={t('workersTab.baseBranchTitle')}>{t('workersTab.base', { branch: w.baseBranch })}</span>
                  <span title={t('workersTab.upSinceTitle')}>{t('workersTab.up', { age: relAge(w.ageMs) })}</span>
                  <span title={t('workersTab.idleTitle')}>
                    {w.idleMs === null ? t('workersTab.ptyGone') : t('workersTab.idle', { age: relAge(w.idleMs) })}
                  </span>
                  <span title={t('workersTab.tokensTitle')}>
                    {t('workersTab.tokens', { value: fmtTokens(w.tokensUsed) })}{w.tokenCap !== null ? ` / ${fmtTokens(w.tokenCap)}` : ` · ${t('workersTab.uncapped')}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {preserved.length > 0 && (
        <div>
          <span style={sectionHead}>{t('workersTab.preserved', { count: preserved.length })}</span>
          <p style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-700)', margin: '2px 0 8px' }}>
            {t('workersTab.preservedIntro')}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {preserved.map((p) => (
              <div key={p.wtPath} style={card}>
                <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)' }}>
                  {p.workerId}
                </div>
                <div style={metaRow}>
                  <span style={{ wordBreak: 'break-all' }}>{p.wtPath}</span>
                  <span>{t('workersTab.base', { branch: p.baseBranch })}</span>
                  <span>{t('workersTab.keptAgo', { age: relAge(Math.max(0, Date.now() - p.preservedAt)) })}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {quarantine.length > 0 && (
        <div>
          <span style={sectionHead}>{t('workersTab.quarantine', { count: quarantine.length })}</span>
          <p style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-700)', margin: '2px 0 8px' }}>
            {t('workersTab.quarantineIntro')}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {quarantine.map((q) => {
              const deleteOffered = q.state === 'quarantined' || q.state === 'preserved';
              const deletableColor = q.deletable === 'safe' ? 'var(--cth-green, #2f8f4e)'
                : q.deletable === 'needs-capture' ? 'var(--cth-ink-700)' : 'var(--cth-danger, #6E1423)';
              return (
                <div key={q.id} style={card}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span style={{
                        fontFamily: 'var(--cth-font-mono)', fontSize: 10, padding: '1px 6px',
                        textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--cth-ink-900)',
                        boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
                      }}>{t(`workersTab.quarantineState.${q.state}`)}</span>
                      <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: deletableColor }}>
                        {t(`workersTab.quarantineDeletable.${q.deletable === 'needs-capture' ? 'needsCapture' : q.deletable}`)}
                      </span>
                    </div>
                    {deleteOffered && confirmingDeleteId !== q.id && (
                      <PixelButton onClick={() => setConfirmingDeleteId(q.id)} disabled={deletingId === q.id}>
                        {deletingId === q.id ? t('workersTab.quarantineDeleting') : t('workersTab.quarantineDelete')}
                      </PixelButton>
                    )}
                  </div>

                  {confirmingDeleteId === q.id && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <p style={{ margin: 0, fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-700)' }}>
                        {t('workersTab.quarantineConfirmPrompt')}
                      </p>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <PixelButton variant="secondary" onClick={() => setConfirmingDeleteId(null)}>
                          {t('common.cancel')}
                        </PixelButton>
                        <PixelButton variant="destructive" onClick={() => deleteEntry(q)}>
                          {t('workersTab.quarantineConfirmYes')}
                        </PixelButton>
                      </div>
                    </div>
                  )}

                  {deleteNote[q.id] && (
                    <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-700)' }}>
                      {deleteNote[q.id]}
                    </div>
                  )}

                  <div style={metaRow}>
                    <span title={t('workersTab.quarantineRepoTitle')} style={{ wordBreak: 'break-all' }}>{q.repoPath}</span>
                    <span style={{ wordBreak: 'break-all' }}>{q.path}</span>
                    <span title={t('workersTab.quarantineCreatedTitle')}>{t('workersTab.keptAgo', { age: relAge(Math.max(0, Date.now() - Date.parse(q.createdAt))) })}</span>
                    {q.uncaptured && q.uncaptured.length > 0 && (
                      <span title={q.uncaptured.join(', ')}>{t('workersTab.quarantineUncaptured', { count: q.uncaptured.length })}</span>
                    )}
                  </div>
                  {q.why && q.deletable !== 'safe' && (
                    <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-700)' }}>{q.why}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
