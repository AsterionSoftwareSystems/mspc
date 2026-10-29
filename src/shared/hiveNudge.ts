/**
 * The inbox-wake nudge — the text queued for an agent that has unread hive mail,
 * and the predicate the message queue uses to keep only one of them pending.
 *
 * The nudge is QUEUED the moment fresh mail is seen but TYPED only once the agent
 * is idle and off cooldown, and it survives a renderer reload in the persisted
 * queue. By the time it lands, the agent has often already drained that mail and
 * filed it under `inbox/.done/` — so the nudge arrives against an inbox the agent
 * itself just emptied.
 */

/** The fixed head of every nudge; the ids that follow differ per nudge. */
const NUDGE_HEAD = 'You have new hive inbox message(s)';

/**
 * Build the nudge, naming the messages that prompted it.
 *
 * The ids are diagnostic, NOT a work list: they let an agent tell "I already
 * handled this last turn" (the id sits in `inbox/.done/`) from "the harness woke
 * me for nothing", which is the distinction it otherwise cannot make and burns a
 * round-trip guessing at. The pending inbox stays authoritative — an agent that
 * has a nudge suppressed by the one-pending rule below still finds its mail by
 * reading the directory, so the text must never invite it to stop at the ids.
 */
export function inboxNudgeText(ids: string[]): string {
  const named = ids.length ? ` — at least: ${ids.join(', ')}` : '';
  return `${NUDGE_HEAD}${named}. Read your inbox, act on what is pending there, and move handled ones to inbox/.done/. Your inbox directory is authoritative: work everything still pending in it, and if a named id is already in inbox/.done/ you handled it on an earlier turn and can ignore that one. Act autonomously; only message god if you genuinely need a decision.`;
}

/**
 * t-2081: the part of a nudge that is unique to THIS one — the ids it names.
 *
 * `retryUnsubmittedEnter` decides "is our draft still on the prompt?" by looking for the last
 * 16 non-whitespace characters of what it typed. For a nudge those 16 characters are a
 * CONSTANT: every nudge ends '…only message god if you genuinely need a decision.', so the
 * tail is `lyneedadecision.` for all of them, forever, for every agent. The retry therefore
 * cannot tell its live draft from the transcript ECHO of an earlier nudge that already
 * submitted — and on this floor that produced 53 held episodes, 3,569 Enters, the longest
 * 24.7 h, each ending only when unrelated output scrolled the echo off the screen.
 *
 * The ids were already the varying part (that is why `isInboxNudge` matches the HEAD and not
 * the whole text — the two functions make opposite assumptions about where the variation is,
 * and the retry picked the end, where there is none). This hands the retry the part that
 * actually varies, so no text has to change and no agent reads anything new.
 *
 * Returns undefined for an id-less nudge, which has nothing unique in it at all — the caller
 * then keeps the old tail, and on the renderer path the input-box check covers it anyway.
 *
 * ANCHORED (Jim's P2, executed on main's path): the marker carries its own delimiters,
 * `at least: <ids>.`, not the bare id list. A bare list is a substring of any LONGER list that
 * starts the same way, so a nudge for `[x2]` typed while the echo of an earlier `[x1, x2]` was
 * still on screen matched that echo and kept pressing Enter — the t-2077 shape again, one level
 * down. The trailing `.` is what fixes it: the echo reads `at least: x1, x2.`, which does not
 * contain `at least: x2.`. Both delimiters come from `inboxNudgeText` above, so the anchored
 * form is always literally present in the text that was typed; keep the two in step if that
 * sentence ever changes.
 *
 * The 400-character bound is on the ids ALONE, and an id list longer than that returns
 * undefined — the caller then falls back to `draftTail`, i.e. to the old, weak behaviour rather
 * than to a wrong match. `inboxNudgeText` does not cap the ids, so that bound is the only thing
 * standing between a very long queue and the pre-t-2081 failure; it is safe, not silent-wrong.
 */
export function nudgeMarker(text: string): string | undefined {
  const m = /— at least: ([^.]{1,400})\./.exec(text);
  const ids = m?.[1]?.trim();
  return ids ? `at least: ${ids}.` : undefined;
}

/**
 * Is this queued text an inbox-wake nudge?
 *
 * Matches the fixed head only, since every nudge carries different ids — the
 * point is to recognise the COMMAND, not one instance of it. Mirrors
 * `isCompactionCommand`, and the queue's one-pending rule leans on it the same way.
 */
export function isInboxNudge(text: string): boolean {
  return text.trim().startsWith(NUDGE_HEAD);
}
