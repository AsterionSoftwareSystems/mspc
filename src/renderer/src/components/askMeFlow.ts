import type { HiveSendReply } from './threadsReply';

/**
 * t-774 (2) — the human's answer to a blocked card. Two steps, and only one of them
 * was ever checked.
 *
 * `AskMeTab.sendAnswer` writes the answer ONTO the card (`hivePatchTask`, whose `ok` it
 * does test) and then TELLS THE GOD (`hiveSend`), which is the step that gets the card
 * unblocked and the work moving again. The notify step's reply was discarded, and
 * `hiveSend` resolves `{ ok: false }` rather than throwing — so a refused notification
 * fell straight past the `catch`, the draft was cleared, and the screen showed the
 * answer accepted.
 *
 * What actually happened in that case: the answer IS on the card, nobody was told, and
 * the card stays blocked forever. The existing comment — "leave the draft so the user
 * can retry" — describes the THROW path only, and even there it is thin: by then
 * `setTasks(next)` has already removed the card from this board, so there is nothing
 * left to retry against.
 *
 * So the two steps get two different answers, because they fail differently:
 *
 *   - the SAVE failed: nothing was recorded. Keep the draft; the user retries the whole
 *     thing.
 *   - the SAVE landed and the NOTIFY failed: the answer is recorded and re-typing it
 *     would only risk a second one. Clear the draft, keep the card VISIBLE, and say
 *     plainly that the orchestrator was not told — with a retry that re-sends the
 *     message alone.
 *
 * Which is the point of the card: an answer that landed must not be invisible, and a
 * card that is still blocked must not look unblocked.
 */

/**
 * An answer that is recorded on its card while the god has not been told, so the card is
 * still blocked. Carries what a retry needs — the answer is NOT re-saved.
 *
 * Ryan H3: this lives in the STORE, not in AskMeTab, because the tab unmounts on ordinary
 * navigation and the answered card stops showing as waiting. Held locally, the retry was
 * the only record of a permanently blocked task and an idle click on another tab erased it.
 */
export interface PendingAnswerNotice {
  id: string;
  title: string;
  question: string;
  answer: string;
  reason: string;
  /** t-777: which humanQA entry this notice belongs to, so the "the god knows now" marker can be
   *  recorded against that entry and the notice can be rebuilt after a RESTART. The marker itself
   *  lives in a local sidecar, never on the card — telling the god is this machine's business. */
  askedAt?: string;
  index?: number;
}

export interface PatchReply {
  ok: boolean;
  error?: string;
}

/**
 * WHICH outcome this was — a discriminant, never words on a screen. It was called `note`
 * and the t-590 English-literal guard flagged its values, correctly: a field named `note`
 * holding an English-looking string is exactly the shape of untranslated copy, and the
 * guard cannot tell the two apart from the name. The name was the bug, so the name is
 * what changed; the copy for each case lives in the locale files, where it belongs.
 */
export type AnswerKind = 'none' | 'notSaved' | 'savedNotNotified';

export interface AnswerOutcome {
  /** The answer is on the card. */
  saved: boolean;
  /** The god was told, so the card can be unblocked. */
  notified: boolean;
  clearDraft: boolean;
  /** Which of the three outcomes this is. The caller maps it to copy. */
  kind: AnswerKind;
  reason: string;
  /** The card must stay on the ASK ME board while something is still owed. */
  keepOnBoard: boolean;
  /** Re-sending the notification alone is enough — the answer is already stored. */
  retryNotifyOnly: boolean;
}

/**
 * @param patch  what `hivePatchTask` resolved, or `null` if that call was lost
 * @param notify what `hiveSend` resolved, or `null` if that call was lost. Pass
 *               `undefined` when the save failed and the notify was never attempted.
 */
export function answerOutcome(
  patch: PatchReply | null,
  notify: HiveSendReply | null | undefined
): AnswerOutcome {
  if (!patch || !patch.ok) {
    return {
      saved: false, notified: false, clearDraft: false,
      kind: 'notSaved', reason: patch?.error ?? '',
      keepOnBoard: true, retryNotifyOnly: false
    };
  }
  if (!notify || !notify.ok) {
    return {
      saved: true, notified: false, clearDraft: true,
      kind: 'savedNotNotified', reason: notify?.error ?? '',
      keepOnBoard: true, retryNotifyOnly: true
    };
  }
  return {
    saved: true, notified: true, clearDraft: true,
    kind: 'none', reason: '',
    keepOnBoard: false, retryNotifyOnly: false
  };
}
