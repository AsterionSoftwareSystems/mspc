/**
 * t-591b — the automation-draft lifecycle, as pure state transitions.
 *
 * When the drain types a message into an agent's terminal and its Enter does not
 * verifiably submit, the message is left on the prompt as a "draft": the gate
 * holds every further automated write so nothing is glued on top of it, and the
 * queue item stays queued (not acknowledged, not retyped). The draft is settled —
 * and its queue item handed to the drain's late-acknowledge path — when there is
 * evidence the text was actually taken: a UserPromptSubmit hook, OR our tracked
 * tail leaving a READABLE input box.
 *
 * This logic lives here, dependency-free, so the DECISIONS are unit-testable
 * straight from node. terminalPool.ts holds the live `pool` Map and the xterm
 * buffer reads, and delegates the field transitions to these functions;
 * terminalPool cannot be required in a test (it imports xterm), which is exactly
 * why the decision — not just its wiring — must be reachable on its own.
 */

/** The subset of a terminal entry these transitions read and write. TerminalEntry
 *  satisfies it structurally, so the pool passes its live entry straight in. */
export interface AutomationDraftState {
  /** automation's tracked pending tail, if any; only ever CLEARED here. */
  automationPending?: unknown;
  /** a typed-but-unsubmitted message is on the prompt; holds further writes. */
  automationDraft: boolean;
  /** the queue item that draft belongs to. */
  automationDraftId?: string;
  /** set when the draft was settled after the fact: the drain acks this item once. */
  lateSubmittedId?: string;
  /** t-951 (Ryan R1): WHAT settled it — only a submit hook proves the agent took the text; the
   *  screen check and a t-896 hold (consumed or released) only prove the box changed. */
  lateSubmittedVia?: LateVia;
}

export type LateVia = 'hook' | 'screen' | 'consumed' | 'released';

/** The message was left on the prompt unsubmitted: mark it a draft so nothing is
 *  glued on top and the drain neither drops nor retypes it. */
export function markDraft(s: AutomationDraftState, messageId?: string): void {
  s.automationDraft = true;
  s.automationDraftId = messageId;
}

/** There is evidence the draft's text was taken (a submit hook, or the screen):
 *  drop the hold and hand the queue item to the late-ack path so the drain
 *  acknowledges it rather than typing it again. The pending tail is cleared too —
 *  the agent took a turn, so whatever we typed went in. Idempotent, and (beyond
 *  clearing the pending mark) a no-op when there is no draft. */
export function settleDraft(s: AutomationDraftState, via: LateVia = 'hook'): void {
  s.automationPending = undefined;
  if (!s.automationDraft) {
    // t-951 (Ryan R3): a generic settle (screen / consumed / released) can land FIRST and a real
    // submit hook just after, before the drain acknowledges the item — the hook is the stronger
    // evidence, so it upgrades the pending provenance. Never the other way round.
    if (via === 'hook' && s.lateSubmittedId) s.lateSubmittedVia = 'hook';
    return;
  }
  s.automationDraft = false;
  if (s.automationDraftId) { s.lateSubmittedId = s.automationDraftId; s.lateSubmittedVia = via; }
  s.automationDraftId = undefined;
}

/** The SCREEN's verdict on a stuck draft. Our tracked tail has LEFT the box
 *  (`pendingStillOnPrompt` is false) and the box is READABLE (`block !== null`) —
 *  positive evidence the text was taken — so settle the draft the way a submit
 *  hook would. An UNREADABLE box (`block === null`) is NOT evidence: keep holding,
 *  so a delivery whose hook we cannot see is never double-typed. Without this a
 *  missing UserPromptSubmit hook (a hook window, or the hook server down) leaves
 *  the draft set forever and strands every later message to the agent until a
 *  human types into its terminal. */
export function settleDraftIfScreenTookIt(
  s: AutomationDraftState,
  block: string | null,
  pendingStillOnPrompt: boolean
): void {
  if (pendingStillOnPrompt || block === null) return;
  settleDraft(s, 'screen');
}

/** The queue item whose stuck text was later submitted — returned ONCE, so the
 *  drain acknowledges it a single time and then delivers normally again. */
export function takeLate(s: AutomationDraftState): string | undefined {
  const id = s.lateSubmittedId;
  s.lateSubmittedId = undefined;
  return id;
}

/** t-951: how the pending late item was settled, read BEFORE takeLate (which clears the id; the
 *  provenance is overwritten by the next settle, never read without an id). */
export function lateVia(s: AutomationDraftState): LateVia | undefined {
  return s.lateSubmittedId ? s.lateSubmittedVia : undefined;
}
