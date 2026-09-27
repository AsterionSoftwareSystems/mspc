import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { PixelBadge } from './PixelBadge';
import { useStore } from '@/store/store';
import { MarkdownPreview } from '@/markdown/MarkdownPreview';
import { type HiveTask, type HumanQA, openQuestion, waitsOnHuman, useLedgerTasks } from './TasksKanban';
import { compareByNewestAsk } from './askMeOrder';
import { isComposingKey } from '@shared/imeGuard';
import { answerOutcome, type PatchReply, type PendingAnswerNotice } from './askMeFlow';
import { type HiveSendReply } from './threadsReply';
import { useRtl } from '@/i18n/useDirection';

/**
 * ASK ME — first-class human feedback through the task system.
 *
 * Tasks the god can only move with the human's input sit here. An entry isn't
 * necessarily a question — it can be a TO-DO only the human can perform
 * (create an account, approve a purchase, provide credentials, test on a real
 * device). Each card shows the open ask, a place to respond (an answer, or a
 * "done, here's the result" confirmation), and the CASCADE of downstream
 * tasks stuck waiting on this one — so "why isn't X done?" reads as "ah,
 * because I still owe something here."
 *
 * Sending an answer does two things:
 *   1. writes it into the card's humanQA entry in hive/tasks.json (the
 *      decision is documented ON the task, forever), and
 *   2. mails the god so it picks the answer up, unblocks the card, and the
 *      work continues — no separate HumanQuestion.md side-channel anymore.
 */

const POLL_MS = 5000;

/** All tasks transitively waiting on `id` (dependents chain), cycle-safe. */
function dependentsTree(id: string, all: HiveTask[], seen = new Set<string>()): HiveTask[] {
  if (seen.has(id)) return [];
  seen.add(id);
  const direct = all.filter((t) => Array.isArray(t.dependsOn) && t.dependsOn.includes(id) && t.status !== 'done');
  return direct.flatMap((d) => [d, ...dependentsTree(d.id, all, seen)]);
}

export function AskMeTab() {
  const { t: translate } = useTranslation();
  const rtl = useRtl();
  const agents = useStore((s) => s.agents);
  const restorable = useStore((s) => s.restorableAgents);
  const [tasks, setTasks] = useLedgerTasks(); // t-516 C1: the shared ledger
  // Drafts live in the STORE (keyed by task id) — switching tabs unmounts this
  // view, and a half-typed answer must survive the round trip.
  const drafts = useStore((s) => s.answerDrafts);
  const setAnswerDraft = useStore((s) => s.setAnswerDraft);
  const openTaskDetail = useStore((s) => s.openTaskDetail);
  const [sending, setSending] = useState<string | null>(null);
  // t-774 (2): a save that did not land, said on the card that is still waiting.
  const [answerNotes, setAnswerNotes] = useState<Record<string, string>>({});
  // …and an answer that IS on the card but that the god was never told about.
  //
  // Ryan H3: this used to be `useState([])` here. CommandCenterPanel mounts this tab
  // conditionally, so switching tabs unmounts it and the next mount started the list
  // empty — and by then the card is answered, so it no longer shows as waiting and the
  // retry was gone with it. Ordinary navigation quietly destroyed the only record of a
  // permanently blocked task. It lives in the store now, beside answerDrafts, which is
  // there for the same reason.
  const stranded = Object.values(useStore((s) => s.pendingAnswerNotices));
  const rememberAnswerNotice = useStore((s) => s.rememberAnswerNotice);
  const forgetAnswerNotice = useStore((s) => s.forgetAnswerNotice);
  const [retrying, setRetrying] = useState<string | null>(null);
  // t-511 stage 3: was a hand-rolled local parse (shape check only, no field
  // normalization) — now the SAME exported `parseTasks` TasksKanban itself
  // uses, so "waiting" here and the counts on the kanban/header can never
  // silently diverge over a malformed record (see t511-stage3's own note on
  // the one real behavior change this causes, in the commit message).
  // t-516 C1: and now the same READ too. The shared ledger (useLedgerTasks)
  // polls once for every subscriber and parses with that same parseTasks.

  /**
   * t-777 — REBUILD THE UNSENT NOTICES AFTER A RESTART.
   *
   * The store survives navigation and dies with the process, so an answer recorded while the god
   * could not be reached came back invisible: the card is answered, it has left this board, and
   * nothing says it is still stuck. Main rebuilds the list from the ledger and a local sidecar —
   * "we told the god" is this machine's business, so it is NOT written on the card.
   *
   * Merged into the store, never assigned over it: a notice created in this session is newer than
   * anything main can know about, and this runs once per mount.
   */
  useEffect(() => {
    let alive = true;
    // The bridge may not carry this yet — a renderer can load against an older preload while a
    // packaged app is mid-upgrade, and a missing method would throw HERE, inside the effect, and
    // take the whole tab down over a warning list. Found by the full suite: t-774's own harness
    // mounts this component with its own `cth`, and my first version broke six of its cases.
    const owedFrom = window.cth.askMePendingNotices;
    if (typeof owedFrom !== 'function') return;
    owedFrom()
      .then((owed) => {
        if (!alive) return;
        for (const n of owed) {
          rememberAnswerNotice({ id: n.id, title: n.title, question: n.question, answer: n.answer,
            reason: '', askedAt: n.askedAt, index: n.index });
        }
      })
      .catch(() => { /* main not ready: the board still works, this list is a warning */ });
    return () => { alive = false; };
  }, [rememberAnswerNotice]);

  const nameFor = (id?: string): string | undefined =>
    id ? (agents.find((a) => a.id === id)?.name ?? restorable.find((a) => a.id === id)?.name ?? id) : undefined;

  // Newest ask at the top, oldest at the bottom. Before this the board had no
  // comparator at all, so a question's position was an accident of where its
  // card sat in tasks.json. `filter` already returns a fresh array, so sorting
  // in place never touches the store's own ordering. The ask each card is
  // ranked by comes from openQuestion() — the same predicate waitsOnHuman uses
  // — and only this OUTER list is sorted; a card's humanQA history stays
  // chronological (see askMeOrder.ts).
  const waiting = tasks
    .filter(waitsOnHuman)
    .sort((a, b) => compareByNewestAsk(openQuestion(a), openQuestion(b)));

  /** Record a delivery, when the bridge can. Same reason as the hydration above: an older preload
   *  must cost the marker, never the answer — the notice simply stays owed. */
  const markDelivered = (id: string, askedAt: string, index: number): void => {
    const mark = window.cth.askMeMarkNotified;
    if (typeof mark === 'function') void mark(id, askedAt, index);
  };

  /** Record that this machine TRIED, before the try can fail. Without it, an answer that reaches
   *  the ledger some other way (an imported floor package, another machine) would be read as one
   *  this machine never announced, and the tab would invent a notice nobody is owed. */
  const markAttemptedHere = (id: string, askedAt: string, index: number): void => {
    const mark = window.cth.askMeMarkAttempted;
    if (typeof mark === 'function') void mark(id, askedAt, index);
  };

  /** Which humanQA entry this is, for the notice marker. `indexOf` on the card's own array is the
   *  identity main keys by, so both sides agree without inventing an id the god never wrote. */
  const entryIndex = (task: HiveTask, entry: HumanQA): number => (task.humanQA ?? []).indexOf(entry);

  /**
   * Step 2 on its own, because it is the step that can be RETRIED alone: once the answer
   * is on the card, re-sending it would risk a second answer, but the god still has to be
   * told before the card can be unblocked.
   */
  const notifyGod = async (task: HiveTask, question: string, answer: string): Promise<HiveSendReply | null> => {
    try {
      return await window.cth.hiveSend({
        to: 'god',
        act: 'inform',
        subject: `HUMAN ANSWER on task "${task.title}"`,
        body: [
          `The human answered the open question on task ${task.id} ("${task.title}"):`,
          `Q: ${question}`,
          `A: ${answer}`,
          'The answer is also recorded in the card\'s humanQA. Act on it, unblock the card, and continue the work.'
        ].join('\n')
      }, 'human');
    } catch {
      return null; // a lost call is a failed notification, not a delivered one
    }
  };

  /**
   * Apply `patch` to the OPEN humanQA entry of one card, on the RAW ledger.
   * Returns whether it landed.
   *
   * Re-reads tasks.json first rather than writing this view's 5s-old snapshot,
   * because `hive:writeTasks` treats the incoming array as the card MEMBERSHIP:
   * writing our snapshot back would delete any card the god added since the last
   * poll. Re-locating the open question by its text also means an answer can
   * never land on a different question the god swapped in underneath us — in
   * that case nothing is written and the draft is kept.
   */
  /**
   * t-774 (2): two steps that fail differently, and only the first was ever checked.
   *
   * `hiveSend` resolves `{ ok: false }` instead of throwing, so a refused notification
   * slid past the old `catch`, the draft was cleared, and the screen showed the answer
   * accepted — while the god had not been told and the card stayed blocked for good. The
   * answer WAS on disk and invisible to everyone, which is the loss this card is about.
   *
   * Which outcome follows from which failure is in askMeFlow.ts; here we only act on it.
   */
  const sendAnswer = async (task: HiveTask) => {
    const text = (drafts[task.id] ?? '').trim();
    const open = openQuestion(task);
    if (!text || !open || sending) return;
    setSending(task.id);
    setAnswerNotes((n) => {
      if (!(task.id in n)) return n;
      const next = { ...n }; delete next[task.id]; return next;
    });

    // 1) Document the answer ON the card.
    const next = tasks.map((t) => {
      if (t.id !== task.id) return t;
      const qa = (t.humanQA ?? []).map((e) =>
        e === open || (e.q === open.q && !e.a)
          ? { ...e, a: text, answeredAt: new Date().toISOString() }
          : e
      );
      return { ...t, humanQA: qa };
    });
    const updated = next.find((candidate) => candidate.id === task.id);
    let patch: PatchReply | null = null;
    try {
      patch = updated
        ? await window.cth.hivePatchTask(task.id, { humanQA: updated.humanQA })
        // No reason to add: the card was not in this view, which the person can neither
        // see nor act on differently. The copy below already says the answer was not
        // saved and is still in the box, which is the whole of what they need.
        : { ok: false };
    } catch { /* a rejected bridge is a failed save, handled below */ }

    // 2) Tell the god, so the card gets unblocked and work continues — only attempted
    //    once the answer is actually recorded.
    let notify: HiveSendReply | null | undefined;
    if (patch?.ok) {
      setTasks(next);
      // BEFORE the await on purpose: a process killed mid-notify has to leave the attempt behind,
      // because that restart is exactly what this marker exists to survive.
      markAttemptedHere(task.id, open.askedAt ?? '', entryIndex(task, open));
      notify = await notifyGod(task, open.q, text);
    }

    const outcome = answerOutcome(patch, notify);
    if (outcome.clearDraft) setAnswerDraft(task.id, '');
    if (outcome.kind === 'notSaved') {
      // The REASON only, which may be empty. Presence of the key is what says "this one
      // failed" — storing the copy here as a fallback printed the same sentence twice,
      // because the render already prefixes it.
      setAnswerNotes((n) => ({ ...n, [task.id]: outcome.reason }));
    } else if (outcome.kind === 'none') {
      // t-777: the god knows. Record it so a restart does not rebuild this as an unsent notice —
      // the marker goes to a local sidecar, never onto the card's humanQA entry.
      void markDelivered(task.id, open.askedAt ?? '', entryIndex(task, open));
    } else if (outcome.kind === 'savedNotNotified') {
      // The card itself is about to leave this board (it is answered now), so the warning
      // cannot live inside it — it goes above the board, where it stays until the
      // notification actually gets through.
      rememberAnswerNotice({
        id: task.id, title: task.title, question: open.q, answer: text, reason: outcome.reason,
        askedAt: open.askedAt ?? '', index: entryIndex(task, open)
      });
    }
    setSending(null);
  };

  /** Re-send the notification for an answer that is already on the card. */
  const retryNotify = async (entry: PendingAnswerNotice) => {
    const task = tasks.find((t) => t.id === entry.id) ?? ({ id: entry.id, title: entry.title } as HiveTask);
    setRetrying(entry.id);
    const reply = await notifyGod(task, entry.question, entry.answer);
    // Removed ONLY on confirmed delivery. The answer is never re-saved — this resends the
    // notice alone, so a retry can be pressed as many times as it takes without risking a
    // second answer on the card.
    if (reply?.ok) {
      // t-777: same marker as the first-try success path, so the retry that finally lands is also
      // the thing that stops this notice coming back after a restart.
      void markDelivered(entry.id, entry.askedAt ?? '', entry.index ?? 0);
      forgetAnswerNotice(entry.id);
    }
    else rememberAnswerNotice({ ...entry, reason: reply?.error ?? entry.reason });
    setRetrying(null);
  };

  // Dismiss the open ask off the ASK ME board WITHOUT answering it. We mark the
  // open humanQA entry `dismissedAt` (no fabricated answer) so openQuestion()
  // stops returning it and the card leaves this view — the question itself stays
  // on the card, so the Q&A history is never dropped (protocol). The task stays
  // blocked on the kanban; the god can re-ask by appending a fresh humanQA entry.
  const dismiss = async (task: HiveTask) => {
    const open = openQuestion(task);
    if (!open || sending === task.id) return;
    const next = tasks.map((t) => {
      if (t.id !== task.id) return t;
      const qa = (t.humanQA ?? []).map((e) =>
        e === open || (e.q === open.q && !e.a && !e.dismissedAt)
          ? { ...e, dismissedAt: new Date().toISOString() }
          : e
      );
      return { ...t, humanQA: qa };
    });
    setTasks(next); // optimistic — the card disappears immediately
    try {
      const updated = next.find((candidate) => candidate.id === task.id);
      const result = updated
        ? await window.cth.hivePatchTask(task.id, { humanQA: updated.humanQA })
        : { ok: false };
      if (!result.ok) throw new Error('task changed before ask could be dismissed');
    } catch {
      setTasks(tasks); // restore on failure so the user can retry
    }
  };

  return (
    // Body text is set in the mono face (VT323) — the same readable font the
    // memory viewer uses. Pixelify Sans (font-ui) is too chunky for prose like
    // questions and answers. Display/badge bits keep their explicit faces.
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--cth-paper-200)', padding: 10, display: 'flex', flexDirection: 'column', gap: 10, fontFamily: 'var(--cth-font-mono)' }}>
      {/* t-774: "nothing needs you" next to a banner saying something is stuck would be
          the same lie in a quieter voice. */}
      {waiting.length === 0 && stranded.length === 0 && (
        <div style={{ textAlign: 'center', padding: '24px 12px', color: 'var(--cth-ink-500)', fontSize: 12 }}>
          {translate('askMe.emptyTitle')}<br />
          <span style={{ fontSize: 11, color: 'var(--cth-ink-300)' }}>
            {translate('askMe.emptySub')}
          </span>
        </div>
      )}
      {/* t-774 (2): answers that ARE on their card while the god was never told. The card
          itself has already left this board — it is answered — so without this banner the
          only visible trace of a permanently blocked task would be its absence. It stays
          until a retry actually gets the message through. */}
      {stranded.map((e) => (
        <div key={'stranded:' + e.id} data-askme-stranded style={{
          background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 2px var(--cth-coral)',
          padding: 10, display: 'flex', flexDirection: 'column', gap: 6
        }}>
          <div style={{ fontSize: 13, lineHeight: '18px', color: 'var(--cth-ink-900)' }}>
            {translate('askMe.answerStranded', { title: e.title })}
          </div>
          {e.reason && (
            <div style={{ fontSize: 11, color: 'var(--cth-ink-700)' }}>{e.reason}</div>
          )}
          <div dir={rtl ? 'auto' : undefined} style={{ fontSize: 12, color: 'var(--cth-ink-700)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {e.answer}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <PixelButton size="sm" disabled={retrying === e.id} onClick={() => void retryNotify(e)}>
              {retrying === e.id ? translate('askMe.sending') : translate('askMe.retryNotify')}
            </PixelButton>
            <button
              onClick={() => openTaskDetail(e.id)}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, fontSize: 10, color: 'var(--cth-ink-700)', fontFamily: 'var(--cth-font-display)' }}
            >
              {translate('askMe.viewAnswersHistory')}
            </button>
          </div>
        </div>
      ))}
      {waiting.map((t) => {
        const open = openQuestion(t)!;
        const stuck = dependentsTree(t.id, tasks);
        return (
          <div key={t.id} style={{
            background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
            display: 'flex', flexDirection: 'column'
          }}>
            {/* header: title + assignee */}
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '6px 9px',
              background: 'var(--cth-lilac-light, #ece2f5)', boxShadow: 'inset 0 -1px 0 var(--cth-ink-700)'
            }}>
              <button
                onClick={() => openTaskDetail(t.id)}
                title={translate('askMe.openDetail')}
                style={{
                  border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, textAlign: 'left',
                  fontFamily: 'var(--cth-font-mono)', fontSize: 15, color: 'var(--cth-ink-900)',
                  flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                }}
              >
                {t.title}
              </button>
              {nameFor(t.assignee) && <PixelBadge status="blocked" label={nameFor(t.assignee)!} />}
              {/* Dismiss — clears this ask off the board without answering it.
                  The card's Q&A history is preserved (the question stays on the
                  card, just marked dismissed). */}
              <button
                onClick={() => void dismiss(t)}
                disabled={sending === t.id}
                title={translate('askMe.dismissTitle')}
                aria-label={translate('askMe.dismissAria')}
                style={{
                  flexShrink: 0, width: 18, height: 18, padding: 0, marginLeft: 2,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1,
                  border: 'none', cursor: sending === t.id ? 'default' : 'pointer',
                  background: 'transparent', color: 'var(--cth-ink-500)',
                  fontFamily: 'var(--cth-font-ui)', fontSize: 13
                }}
                onMouseEnter={(e) => { if (sending !== t.id) e.currentTarget.style.color = 'var(--cth-coral)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--cth-ink-500)'; }}
              >✕</button>
            </div>

            <div style={{ padding: 9, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {/* The question, rendered as markdown. The god writes these with
                  emphasis, lists, `code` and links; as plain text the asterisks
                  and backticks were on screen literally. The card variant keeps
                  this card's mono face and turns a single newline into a break, so
                  a question with no markdown in it looks exactly as it did. */}
              <div dir={rtl ? 'auto' : undefined} style={{ fontSize: 15, lineHeight: '19px', color: 'var(--cth-ink-900)' }}>
                <MarkdownPreview source={open.q} variant="card" />
              </div>

              {/* answer box */}
              <textarea
                dir={rtl ? 'auto' : undefined}
                value={drafts[t.id] ?? ''}
                onChange={(e) => setAnswerDraft(t.id, e.target.value)}
                onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void sendAnswer(t); }}
                rows={3}
                placeholder={translate('askMe.answerPlaceholder')}
                style={{
                  width: '100%', boxSizing: 'border-box', padding: '6px 8px', resize: 'vertical',
                  background: 'var(--cth-paper-100)', border: 'none',
                  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                  fontFamily: 'var(--cth-font-mono)', fontSize: 15, lineHeight: '18px',
                  color: 'var(--cth-ink-900)'
                }}
              />
              {/* t-774 (2): the save did not land, so the draft above is still the only
                  copy of what was typed. Saying so is the difference between "retry" and
                  "type it again from memory". */}
              {t.id in answerNotes && (
                <div data-askme-save-note style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-coral)' }}>
                  {translate('askMe.answerNotSaved')}{answerNotes[t.id] ? ' ' + answerNotes[t.id] : ''}
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <PixelButton
                  variant="primary" size="sm"
                  disabled={!(drafts[t.id] ?? '').trim() || sending === t.id}
                  onClick={() => void sendAnswer(t)}
                >
                  {sending === t.id ? translate('askMe.sending') : translate('askMe.respond')}
                </PixelButton>
                {(t.humanQA?.filter((e) => e.a).length ?? 0) > 0 && (
                  <button
                    onClick={() => openTaskDetail(t.id)}
                    title={translate('askMe.viewAnswersHistory')}
                    style={{
                      border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
                      fontSize: 10, color: 'var(--cth-ink-700)', fontFamily: 'var(--cth-font-display)',
                      textDecoration: 'underline'
                    }}
                  >
                    {(() => {
                      const n = t.humanQA!.filter((e) => e.a).length;
                      return n === 1
                        ? translate('askMe.viewAnswers', { count: n })
                        : translate('askMe.viewAnswersPlural', { count: n });
                    })()}
                  </button>
                )}
              </div>

              {/* the cascade: what's stuck behind this answer */}
              {stuck.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, color: 'var(--cth-coral)' }}>
                    {stuck.length === 1
                      ? translate('askMe.blockingDownstream', { count: stuck.length })
                      : translate('askMe.blockingDownstreamPlural', { count: stuck.length })}
                  </div>
                  {stuck.slice(0, 6).map((d, i) => (
                    <div key={d.id} style={{
                      display: 'flex', alignItems: 'center', gap: 6,
                      paddingLeft: 8 + Math.min(i, 3) * 8,
                      fontSize: 12, color: 'var(--cth-ink-700)'
                    }}>
                      <span style={{ color: 'var(--cth-ink-300)' }}>└</span>
                      <span style={{ width: 7, height: 7, flexShrink: 0, background: d.status === 'blocked' ? 'var(--cth-coral)' : 'var(--cth-sky)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)' }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.title}</span>
                      {nameFor(d.assignee) && <span style={{ fontSize: 10, color: 'var(--cth-ink-500)' }}>({nameFor(d.assignee)})</span>}
                    </div>
                  ))}
                  {stuck.length > 6 && (
                    <div style={{ paddingLeft: 14, fontSize: 11, color: 'var(--cth-ink-300)' }}>{translate('askMe.more', { count: stuck.length - 6 })}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
