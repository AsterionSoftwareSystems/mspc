import type { CuratedSkillView } from '../../../preload';

/**
 * t-774 (5), from Kelly's t-769 gate — the READING side of the same family.
 *
 * t-769 hardened the WRITE (`toggleCurated`): a refusal that came back as a value and a
 * bridge that rejected outright both reach the same visible message. The READ next to it
 * was left as:
 *
 *     void window.cth.skillsCuratedSkills().then((r) => { if (r.ok) setCuratedSkills(r.skills); });
 *
 * `r.ok === false` — which is what a catalog that will not validate returns — does
 * nothing at all. The list stays `[]`, and the shelf is drawn behind
 * `curatedSkills.length > 0`, so the whole "Community skills (bundled)" section simply
 * is not there. Not an empty shelf with an explanation: no shelf. The user cannot tell a
 * build that ships no curated skills from one whose catalog was refused, and there is
 * nothing to act on either way. A rejected promise was worse still — unhandled, same
 * silence.
 *
 * The structural half of the bug is worth naming because a test would otherwise pass
 * over it: the error line already existed, and it lived INSIDE the `length > 0` guard.
 * A failed read has zero rows by definition, so the one message the screen could have
 * shown was unreachable in exactly the case that needed it. Fixing the handler alone
 * would have left it just as silent.
 */

export interface CuratedReply {
  ok: boolean;
  skills?: CuratedSkillView[];
  error?: string;
}

export interface ShelfState {
  skills: CuratedSkillView[];
  /** Something went wrong and the user has to be told. */
  failed: boolean;
  reason: string;
}

/**
 * @param reply what `skillsCuratedSkills` resolved, or `null` if the call was lost.
 * @param previous the rows already on screen — a refused refresh must not wipe a shelf
 *        that was drawn correctly a moment ago (the `listWebhooks` rule in triggers/api:
 *        `null` on failure, never `[]`).
 */
export function curatedShelfState(
  reply: CuratedReply | null,
  previous: CuratedSkillView[] = []
): ShelfState {
  if (reply && reply.ok) {
    return { skills: reply.skills ?? [], failed: false, reason: '' };
  }
  return { skills: previous, failed: true, reason: reply?.error ?? '' };
}

/** Whether the shelf gets drawn at all. The failure has to be able to reach the screen,
 *  so "no rows" is no longer the same question as "nothing to show". */
export function shelfVisible(state: ShelfState): boolean {
  return state.skills.length > 0 || state.failed;
}
