/**
 * WorkerWakeWatchdog — main-process inbox-wake watchdog for worker agents (#151).
 *
 * The renderer's idle inbox-wake nudge (useHive.ts effect #3) is the ONLY wake
 * path for a worker that has gone quiet at its prompt: it polls on a setInterval
 * in the renderer, so a throttled/occluded window (Chromium suspends background
 * setInterval timers) can miss the moment mail lands and the worker then sits on
 * an undrained inbox forever — the orchestrator ("god") never has this problem
 * because the main process re-engages it on its own heartbeat cadence.
 *
 * This watchdog is the worker-side counterpart: on a cadence it finds live
 * workers that are genuinely idle, have undrained inbox mail, are not paused /
 * not awaiting a human decision, and have not been nudged recently — then types
 * the same guarded nudge the renderer would have, directly into the PTY.
 *
 * Safety mirrors the renderer's guarded queue-drain (useHive.ts dispatch):
 *  - only a GENUINELY idle worker is nudged (no PTY output for IDLE_MS — the
 *    same quiescence the renderer's idle fallback uses), never a mid-turn one,
 *  - never inside the boot sequence (BOOT_GRACE_MS from spawn, mirroring the
 *    renderer's bootGraceUntil),
 *  - delivery paused / agent paused / halted → no nudge (ControlRegistry),
 *  - a recent permission/HITL notification re-arms a block (HITL_REARM_MS) so a
 *    prompt the human is deciding on is never typed into,
 *  - a per-worker cooldown (NUDGE_COOLDOWN_MS) so the watchdog and the renderer
 *    nudge don't stack on top of each other.
 *
 * Deliberately the renderer's own nudge text, and the same type pattern the
 * renderer's submitToPty uses (text first, Enter as a separate keystroke).
 *
 * No electron import — unit-testable (mirrors ControlRegistry).
 */
import { SUBMIT_EVIDENCE_EVENTS } from '../shared/submitVerify';
import { BlockedBackoff, type BlockedState } from '../shared/deliveryBackoff';

/** The exact nudge the renderer's inbox-wake loop would have typed. */
export const WORKER_WAKE_NUDGE =
  'You have new hive inbox message(s) — read your inbox, act on them now, and move handled ones to inbox/.done/. Act autonomously; only message god if you genuinely need a decision.';

/**
 * t-792 (B): the nudge for a worker that holds an open card and has gone quiet.
 *
 * Not the mail nudge. A worker woken for this reason has an EMPTY inbox — telling it to read
 * its inbox would send it to look at nothing and stop again, which is the starvation with an
 * extra step. It names the condition instead, and it says what to do when the condition is a
 * legitimate one: a worker genuinely blocked on a human must be able to answer without being
 * asked again every quarter of an hour.
 */
export const WORKER_WAKE_ASSIGNED_NUDGE =
  'You still hold a card in `doing` and your last turn ended without finishing it. A checkpoint is not a stopping point: continue that card now. If you are blocked on a human decision, say so in your outbox (to god) and move the card to `blocked` — do not sit idle on an open card.';

/** No PTY output for this long = genuinely idle (renderer QUIESCE_IDLE_MS). */
export const WORKER_WAKE_IDLE_MS = 12_000;
/** Never nudge inside the boot sequence (renderer BOOT_GRACE_MS). */
export const WORKER_WAKE_BOOT_GRACE_MS = 35_000;
/** Minimum gap between two watchdog nudges of the same worker. */
export const WORKER_WAKE_COOLDOWN_MS = 60_000;
/** t-2138: ceiling of the repeat back-off. A nudge naming the SAME pending ids as the last one
 *  (the agent took the turn and left that mail where it was) waits COOLDOWN × 2^repeats, capped
 *  here. Without it, an agent that deliberately holds a message (Kimi andy: "Holding.", ~5,000
 *  turns over five days at ~211k tokens each) or whose engine fails every turn invisibly (Codex
 *  ryan: "usage limit", ~1 s turns) was re-nudged every 60 s forever. New mail resets it. */
export const WORKER_WAKE_REPEAT_CAP_MS = 30 * 60_000;
/** t-2138: re-nudges of an unchanged pending set before the watchdog logs `inbox-holding`. */
export const WORKER_WAKE_HOLDING_REPEATS = 6;
/**
 * t-792 (B): minimum gap between two "continue your card" nudges of the same worker.
 *
 * Deliberately much longer than the mail cooldown and tracked SEPARATELY, because the two
 * reasons answer different questions. Mail is an event — something arrived, drain it, and a
 * minute is the right pace. "You still hold a card" is a standing condition that stays true
 * for as long as the card is open, so pacing it at the mail cadence would re-type into a
 * worker every minute for hours. Sharing one cooldown map would be worse still: a mail nudge
 * would silence the card nudge and vice versa, which is precisely the starvation this exists
 * to end.
 */
export const WORKER_WAKE_ASSIGNED_COOLDOWN_MS = 15 * 60_000;
/** A permission/HITL notification blocks nudges for this long after it fires. */
export const WORKER_WAKE_HITL_REARM_MS = 5 * 60_000;

/** A hook event message that means "the agent needs the human" — permission /
 *  approve / confirm prompts (mirrors the renderer's needsHuman detection in
 *  useHive.ts). Anything matching the idle-waiting shape is NOT a HITL hold. */
export type HookClass = 'needsHuman' | 'idle' | null;

export function classifyHook(event: string | undefined, message: string | undefined): HookClass {
  if (event === 'Notification') {
    const msg = (message ?? '').toLowerCase();
    const idleWaiting = !msg
      || msg.includes('waiting for your input')
      || msg.includes('is idle')
      || msg.includes('waiting for input');
    const needsHuman = msg.includes('permission')
      || msg.includes('approve')
      || msg.includes('confirm')
      || msg.includes('needs your');
    if (needsHuman && !idleWaiting) return 'needsHuman';
    return 'idle';
  }
  return null;
}

/** One worker's live facts, gathered by the caller each beat. */
export interface WorkerWakeFacts {
  /** Worker agent id (god is never a candidate). */
  agentId: string;
  /** True when this agent is the orchestrator — god is never nudged. */
  isGod?: boolean;
  /** Live PTY id, or undefined when the agent has no terminal. */
  ptyId?: string;
  /** Timestamp of the PTY's last output (0 = never output). */
  lastOutputAt: number;
  /** Count of undrained inbox messages (0 → nothing to wake for ON THE MAIL PATH). */
  inboxCount: number;
  /** t-2138: identity of the pending set (sorted ids, joined). Same key as the last nudge ⇒
   *  this is a REPEAT, which always feeds the repeat COUNT (observability: see
   *  WORKER_WAKE_HOLDING_REPEATS below) and, when `backoffOnRepeat` is also true, the
   *  exponential back-off too. Absent ⇒ every nudge counts as new mail (old behaviour). */
  inboxKey?: string;
  /** t-2159 F1c: apply the repeat back-off's LONGER cooldown for this agent, not just the
   *  observability count. False for Claude — the human's rule that the Claude connector's
   *  nudge pacing does not change (a pacing change needs its own separate OK: F1b). The
   *  repeat COUNT itself is tracked regardless, so the same 'inbox-holding' signal that
   *  already existed for Codex/Kimi now also surfaces a Claude session stuck re-reading the
   *  same mail (Kelly: 645 nudges, same 7 ids, with nothing surfaced because nothing ever
   *  counted past 0 for her provider before this). */
  backoffOnRepeat?: boolean;
  /** t-792 (B): this worker is the assignee of a card sitting in `doing`. The second
   *  wake reason, and the ONLY one that can fire on an empty inbox. */
  assignedDoing?: boolean;
  /** ControlRegistry snapshot flags. */
  autoDeliveryPaused: boolean;
  paused: boolean;
  halted: boolean;
  /** t-2159 F1a: true when the availability book's resolved reason for this agent is
   *  'breaker' or 'budget' (a circuit-breaker trip or a cost/token cap) — the two marks
   *  that tell an agent to stop ACTIVE work. Distinct from paused/halted: those are a
   *  human or control decision already gated above; this is the wake watchdog catching
   *  up to what the breaker beat already knows (Kelly: 645 nudges/17h into a dead
   *  session, each one a fresh API error, because nothing here read her breaker state). */
  notAcceptingWork?: boolean;
}

/** t-2113: fleet.json's per-agent `deliveryPending` field, from `unsubmittedSince`'s raw
 *  0-or-timestamp — pulled out as its own pure function (rather than inlined at the
 *  fleet-snapshot call site in main/index.ts) so the "0 ⇒ omit the field entirely" shape is
 *  independently testable. Before this card fleet.json had no way to say anything about an
 *  agent stuck on a long unverified/unsubmitted hold beyond the generic "active" every live
 *  agent gets — indistinguishable, from the outside, from one genuinely working (the owner's
 *  report: "fleet.json shows active + inbox backlog 2-3" while a delivery sat unconfirmed for
 *  40-50 minutes). Spread the result into the snapshot object: `{}` adds nothing. */
export function deliveryPendingField(unsubmittedSinceMs: number): { deliveryPending: number } | Record<string, never> {
  return unsubmittedSinceMs > 0 ? { deliveryPending: unsubmittedSinceMs } : {};
}

/** t-2138: cooldown before re-nudging an unchanged pending set for the (repeats+1)-th time:
 *  60 s, 2 min, 4 min … capped at WORKER_WAKE_REPEAT_CAP_MS. */
export function repeatCooldownMs(repeats: number): number {
  return Math.min(WORKER_WAKE_COOLDOWN_MS * 2 ** Math.max(0, Math.min(repeats, 30)), WORKER_WAKE_REPEAT_CAP_MS);
}

export class WorkerWakeWatchdog {
  /** ptyId → spawn timestamp (boot grace). */
  private spawnedAt = new Map<string, number>();
  /** agentId → last nudge timestamp (cooldown). */
  private lastNudgeAt = new Map<string, number>();
  /** t-2138: agentId → inboxKey of the last mail nudge, and how many times in a row that same
   *  key has been nudged since (0 = the last nudge was the first for its key). */
  private lastNudgeKey = new Map<string, string>();
  private repeatNudgeCount = new Map<string, number>();
  /** t-792 (B): agentId → last "continue your card" nudge. Its OWN map: sharing the mail
   *  cooldown would let either reason silence the other. */
  private lastAssignedNudgeAt = new Map<string, number>();
  /** agentId → timestamp of the last needsHuman hook notification. */
  private lastHumanNeedsAt = new Map<string, number>();
  /** t-591b: agentId → last UserPromptSubmit hook (the evidence a nudge's Enter submitted). */
  private lastPromptSubmitAt = new Map<string, number>();
  /** t-591b: agentId → when a nudge was left on its prompt unsubmitted. Holds further
   *  nudges (no stacking) until a hook shows the agent took a turn. */
  private unsubmittedAt = new Map<string, number>();
  /** t-653: agentId → how long its screen has been REFUSING delivery (a dialog, not a prompt).
   *  Each refusal doubles the wait before the next attempt, and after the give-up count this
   *  watchdog stops nudging it at all: 1,277 re-nudges of one message id taught us that a screen
   *  that cannot take input does not start taking it because we typed again. */
  private blocked = new BlockedBackoff();
  /** t-896: agentId → consecutive bounded holds that RELEASED with no positive evidence
   *  (`awaitDraftConsumed` timed out). Reset to 0 by any confirmed settle, so one unlucky
   *  message never counts toward the wedge alert alongside an unrelated later one. */
  private unverifiedReleaseCount = new Map<string, number>();
  /** t-896: agentId → when its CURRENT streak of unconfirmed releases started. Kept stable
   *  across the streak so a repeated wedge-alert call is idempotent (same episode, same
   *  card id) rather than opening a new "stuck" card on every third-plus release. */
  private unverifiedReleaseFirstAt = new Map<string, number>();
  /** t-2021: agentId → the generation of the Enter-only retry (retryUnsubmittedEnter) currently
   *  IN PROGRESS, or absent when none is. Its own hold, separate from `unsubmittedAt`: a hook
   *  event unrelated to OUR nudge (the agent's own turn doing something else entirely) clears
   *  `unsubmittedAt` unconditionally on ANY SUBMIT_EVIDENCE_EVENTS match — which, mid-retry,
   *  would let `screenReady` say yes again and a second nudge get typed on top of text that
   *  never actually left the prompt. This map survives that: it is cleared ONLY by the retry's
   *  own completion, never by a hook. The generation (angela R1/N1 on t-2021) stops a STALE
   *  retry's completion — one that outlived a respawn and a NEW retry starting for the same
   *  agent — from clobbering the new retry's hold: `endUnsubmittedRetry` only clears the entry
   *  when the generation it was given still matches the current one. */
  private retrying = new Map<string, number>();
  private retryGeneration = 0;
  /** t-2077 (Kelly's review, K1 -- a real bug in the first cut): agentId → when the CURRENT
   *  deliveryHeld episode started. `unsubmittedAt` cannot serve this directly: `noteHook` clears
   *  it unconditionally on ANY submit-evidence hook (Stop/PreToolUse/PostToolUse/...), including
   *  one from the agent's own unrelated turn mid-retry -- the exact scenario `retrying` already
   *  exists to survive for the NUDGE gate, and deliveryHeld needs the same survival for its OWN
   *  clock: without it, every such hook would wipe the start time back to "just started," so the
   *  hold could accumulate past DELIVERY_HELD_STUCK_MS almost never in the real multi-hour
   *  incident this signal exists to catch (measured: 3,369 Enter-retries on god, almost
   *  certainly interleaved with the agent's OWN unrelated hook events the whole time). Set ONCE
   *  per episode (if absent) by noteUnsubmitted; cleared by settleUnverifiedHold,
   *  endUnsubmittedRetry, forget, OR noteHook on a genuine submit-evidence event WHILE NO RETRY
   *  IS IN PROGRESS for this agent (Kelly's K2 — a real bug in the first cut of this fix): a
   *  'blocked'&&typed delivery (index.ts's nudgeWorker) calls noteUnsubmitted with no retry at
   *  all, released ONLY by that same hook — if noteHook never cleared this for THAT case
   *  either, a perfectly healthy agent would show deliveryHeld forever after its one blocked
   *  delivery, never cleared by anything. `retrying` is the one authoritative signal for
   *  "is a hook event here evidence the hold truly ended, or just the agent doing something
   *  else mid-retry" — present only for a hold that genuinely has a retry running. */
  private deliveryHeldSince = new Map<string, number>();

  /** Record a PTY spawn so its boot sequence is left alone. */
  noteSpawn(ptyId: string, at = Date.now()): void {
    this.spawnedAt.set(ptyId, at);
  }

  /** Feed hook events (from HookServer) so a HITL prompt blocks nudges, and so a
   *  submitted prompt is seen (t-591b). */
  noteHook(agentId: string | undefined, event: string | undefined, message: string | undefined, at = Date.now()): void {
    if (!agentId) return;
    if (classifyHook(event, message) === 'needsHuman') this.lastHumanNeedsAt.set(agentId, at);
    if (event === 'UserPromptSubmit') this.lastPromptSubmitAt.set(agentId, at);
    if (event && SUBMIT_EVIDENCE_EVENTS.has(event)) {
      this.unsubmittedAt.delete(agentId);
      // t-2077 (Kelly's K2): this event is ONLY trustworthy as "the hold truly ended" when no
      // retry is running for this agent. While one IS running, the same hook can fire from the
      // agent's own unrelated turn (workerWake.ts's own doc comment on `retrying` already
      // explains why that happens mid-retry) -- clearing deliveryHeldSince on THAT would
      // reopen K1 (god's renderer-side Enter-retry is invisible to this `retrying` map; the
      // 'deliver-enter-retry' handler in index.ts's hive:deliveryLog re-arms it for that case).
      if (!this.retrying.has(agentId)) this.deliveryHeldSince.delete(agentId);
    }
  }

  /** t-591b: last UserPromptSubmit seen for this agent (0 = never). */
  lastPromptSubmit(agentId: string): number {
    return this.lastPromptSubmitAt.get(agentId) ?? 0;
  }

  /** t-2077: when this agent's CURRENT deliveryHeld episode started (0 = not held). Read-only
   *  -- stuckAgent.ts uses it to flag a hold old enough that god's UNSTICK should be able to
   *  act on it (god went deaf ~4h on 0.4.676 behind one of these with no stuck signal at all:
   *  resend answered noop, so restart was unreachable too). Backed by its OWN clock
   *  (deliveryHeldSince), not unsubmittedAt directly (Kelly's K1: unsubmittedAt is cleared by
   *  any unrelated hook mid-retry, which would wipe this signal's start time too). */
  unsubmittedSince(agentId: string): number {
    return this.deliveryHeldSince.get(agentId) ?? 0;
  }

  /** t-591b: a nudge's Enter did not submit; its text is still on the prompt.
   *  t-896: also the start of a bounded hold on a plain 'unverified' outcome (no hook, no
   *  screen shape to trust) — same field, same screenReady gate, so a provider with no
   *  verification at all (Codex, Kimi) is held exactly like a Claude retry-failure is.
   *  t-2077: also arms deliveryHeldSince, once per episode (if it isn't already running) --
   *  a repeat call for the SAME ongoing hold (another message also comes back unsubmitted
   *  while this one is still held) must not restart its clock. */
  noteUnsubmitted(agentId: string, at = Date.now()): void {
    this.unsubmittedAt.set(agentId, at);
    if (!this.deliveryHeldSince.has(agentId)) this.deliveryHeldSince.set(agentId, at);
  }

  /** t-896: release a bounded 'unverified' hold — on EITHER outcome (positive evidence
   *  arrived, or the timeout won) the screenReady gate must lift so this agent can be
   *  nudged again; which counter moves is the caller's job (noteUnverifiedSettled /
   *  noteUnverifiedReleased), because only the caller knows which one happened.
   *  t-2077: also disarms deliveryHeldSince -- this IS the hold actually ending. */
  settleUnverifiedHold(agentId: string): void {
    this.unsubmittedAt.delete(agentId);
    this.deliveryHeldSince.delete(agentId);
  }

  /** t-896: a bounded hold found positive evidence (the generic screen check, or a hook)
   *  before its timeout. Resets the consecutive-release counter: a real success, however
   *  it arrived, means the streak of unconfirmed releases is over. */
  noteUnverifiedSettled(agentId: string): void {
    this.unverifiedReleaseCount.delete(agentId);
    this.unverifiedReleaseFirstAt.delete(agentId);
  }

  /** t-2021: an Enter-only retry has started for this agent. Until `endUnsubmittedRetry`
   *  clears it, `screenReady` refuses to nudge regardless of what `unsubmittedAt` says. Returns
   *  this retry's generation — pass it back to `endUnsubmittedRetry` (angela N1: a STALE retry
   *  that outlived a respawn must not clear a NEWER one's hold). */
  beginUnsubmittedRetry(agentId: string): number {
    const gen = ++this.retryGeneration;
    this.retrying.set(agentId, gen);
    return gen;
  }

  /** t-2021: the retry concluded ('submitted', 'empty', or 'write-failed' — see
   *  retryUnsubmittedEnter) — lift this agent's own hold, but only if `generation` is still the
   *  current one (angela N1): a stale completion for an agent whose retry already restarted
   *  (a respawn) must not clobber the new one's hold. The caller decides separately what to do
   *  with `unsubmittedAt` (settleUnverifiedHold). t-2077: also disarms deliveryHeldSince for a
   *  still-current generation -- the retry concluding (whatever its outcome) ends THIS episode
   *  of the hold from this watchdog's own point of view; a later noteUnsubmitted (a new episode)
   *  arms a fresh clock. */
  endUnsubmittedRetry(agentId: string, generation: number): void {
    if (this.retrying.get(agentId) === generation) {
      this.retrying.delete(agentId);
      this.deliveryHeldSince.delete(agentId);
    }
  }

  /** t-2025: read-only check for a caller that is NOT the retry loop itself — rotation
   *  (src/main/rotate.ts) must never tear down a PTY out from under an in-flight
   *  `retryUnsubmittedEnter` (t-2021): it is mechanically safe (a dead-pty write already
   *  resolves 'write-failed' rather than hang) but wastes the retry's own backoff typing
   *  into a process that's already gone. Rotation waits for this to go false first. */
  isRetryingUnsubmitted(agentId: string): boolean {
    return this.retrying.has(agentId);
  }

  /** t-896: a bounded hold's timeout won with no positive evidence either way. The queue
   *  still moves on (an indefinite hold would make a no-verification provider undeliverable
   *  — god's decision on t-896), but this is never a confirmed success: returns the new
   *  consecutive count (and the streak's stable start time) so the caller can raise the
   *  existing wedge alert once the count reaches the threshold (3), never for a single
   *  unlucky message — and so a REPEATED alert for the same ongoing streak reuses the same
   *  episode/card id instead of opening a new one each time. */
  noteUnverifiedReleased(agentId: string, at = Date.now()): { count: number; firstAt: number } {
    const count = (this.unverifiedReleaseCount.get(agentId) ?? 0) + 1;
    this.unverifiedReleaseCount.set(agentId, count);
    if (count === 1) this.unverifiedReleaseFirstAt.set(agentId, at);
    const firstAt = this.unverifiedReleaseFirstAt.get(agentId) ?? at;
    return { count, firstAt };
  }

  /** t-653: this agent's screen refused the delivery (a dialog). Returns the new back-off state. */
  noteBlocked(agentId: string, at = Date.now()): BlockedState {
    return this.blocked.blocked(agentId, at);
  }

  /** t-653: something reached the agent, so the screen takes input again: drop the back-off. */
  noteDelivered(agentId: string): void {
    this.blocked.clear(agentId);
  }

  /** t-653: how long this agent has been refusing delivery (null = it is not). */
  blockedState(agentId: string): BlockedState | null {
    return this.blocked.state(agentId);
  }

  /** Forget per-agent state (e.g. the agent's PTY was closed). */
  forget(agentId: string, ptyId?: string): void {
    this.lastNudgeAt.delete(agentId);
    this.lastNudgeKey.delete(agentId); // t-2138: a new PTY is a new conversation
    this.repeatNudgeCount.delete(agentId);
    this.lastAssignedNudgeAt.delete(agentId); // t-792: a new PTY is a new screen here too
    this.lastHumanNeedsAt.delete(agentId);
    this.unsubmittedAt.delete(agentId);
    this.unverifiedReleaseCount.delete(agentId); // t-896: a new PTY is a new screen here too
    this.unverifiedReleaseFirstAt.delete(agentId);
    this.retrying.delete(agentId); // t-2021: a new PTY is a new screen here too
    this.deliveryHeldSince.delete(agentId); // t-2077: a new PTY is a new screen here too
    this.blocked.clear(agentId); // a new PTY is a new screen
    if (ptyId) this.spawnedAt.delete(ptyId);
  }

  /**
   * Every guard that is about the SCREEN rather than about the reason for waking: is this a
   * worker, is it alive, is it quiet, is it past its boot, is a human mid-decision on it, is
   * our last nudge still sitting unsent, is it refusing delivery.
   *
   * t-792 (B) extracted this so the second wake reason reuses the safety rules rather than
   * restating them. A copy would be the real hazard here: these guards are the reason the
   * watchdog cannot type into a mid-turn terminal or over a permission prompt, and a second
   * copy is one edit away from being a version that can.
   */
  private screenReady(f: WorkerWakeFacts, now: number): boolean {
    if (f.isGod || !f.ptyId) return false;
    if (f.autoDeliveryPaused || f.paused || f.halted) return false;
    if (f.notAcceptingWork) return false; // t-2159 F1a: breaker/budget told it to stop
    if (f.lastOutputAt <= 0) return false; // never produced output → still booting
    if (now - f.lastOutputAt < WORKER_WAKE_IDLE_MS) return false; // mid-turn
    const spawned = this.spawnedAt.get(f.ptyId) ?? 0;
    if (spawned > 0 && now - spawned < WORKER_WAKE_BOOT_GRACE_MS) return false;
    const lastHuman = this.lastHumanNeedsAt.get(f.agentId) ?? 0;
    if (lastHuman > 0 && now - lastHuman < WORKER_WAKE_HITL_REARM_MS) return false;
    // t-591b: our last nudge is still on its prompt, unsent: never type on top of it.
    if (this.unsubmittedAt.has(f.agentId)) return false;
    // t-2021: an Enter-only retry owns this agent right now — independent of
    // unsubmittedAt above, which an UNRELATED hook could clear mid-retry (see `retrying`'s doc).
    if (this.retrying.has(f.agentId)) return false;
    // t-653: its screen is refusing delivery — wait out the back-off, and once given up, stop.
    if (!this.blocked.ready(f.agentId, now)) return false;
    return true;
  }

  /** The worker ids that should be nudged right now, in stable registry order.
   *  Pure decision — the caller types the nudge. */
  decide(facts: readonly WorkerWakeFacts[], now = Date.now()): string[] {
    const out: string[] = [];
    for (const f of facts) {
      if (f.inboxCount <= 0) continue;
      if (!this.screenReady(f, now)) continue;
      const lastNudge = this.lastNudgeAt.get(f.agentId) ?? 0;
      const same = f.inboxKey !== undefined && this.lastNudgeKey.get(f.agentId) === f.inboxKey;
      const repeats = same ? (this.repeatNudgeCount.get(f.agentId) ?? 0) : 0;
      // t-2159 F1c: the count always advances on a repeat (observability); only a provider
      // whose pacing this fix is allowed to touch (backoffOnRepeat) gets the longer cooldown.
      const cooldown = same && f.backoffOnRepeat ? repeatCooldownMs(repeats) : WORKER_WAKE_COOLDOWN_MS;
      if (lastNudge > 0 && now - lastNudge < cooldown) continue;
      this.lastNudgeAt.set(f.agentId, now);
      if (f.inboxKey !== undefined) this.lastNudgeKey.set(f.agentId, f.inboxKey);
      this.repeatNudgeCount.set(f.agentId, same ? repeats + 1 : 0);
      out.push(f.agentId);
    }
    return out;
  }

  /**
   * t-792 (B) — the second wake reason: ASSIGNED AND IDLE.
   *
   * The hive woke a worker for exactly one reason, unread mail, so a turn that ended at a
   * checkpoint with the inbox empty sat until someone wrote to it. Claude workers hid this
   * because Claude Code's own prompt forbids ending a turn with work still owed; Codex's
   * built-in prompt says the opposite — stop and ask for direction. The plumbing was never
   * the difference, so the fix is not Codex-specific: any provider can end a turn early.
   *
   * Deliberately DISJOINT from `decide`: this requires an EMPTY inbox, so the two reasons can
   * never both fire for the same worker in the same beat, and mail — the more specific signal,
   * with a real payload to act on — always wins. Precedence lives here, in the decision, not
   * in the caller, because that is where a test can hold it.
   *
   * Separate method rather than a reason on `decide`'s return: `decide`'s contract is relied
   * on by three test files whose assertions are the existing safety coverage. Widening it
   * would have rewritten ~30 of those assertions to say the same thing in a new shape — churn
   * that buries this change and puts working guard coverage through an edit it did not need.
   */
  decideAssigned(facts: readonly WorkerWakeFacts[], now = Date.now()): string[] {
    const out: string[] = [];
    for (const f of facts) {
      if (!f.assignedDoing) continue;
      if (f.inboxCount > 0) continue; // mail owns this worker this beat
      if (!this.screenReady(f, now)) continue;
      const last = this.lastAssignedNudgeAt.get(f.agentId) ?? 0;
      if (last > 0 && now - last < WORKER_WAKE_ASSIGNED_COOLDOWN_MS) continue;
      this.lastAssignedNudgeAt.set(f.agentId, now);
      out.push(f.agentId);
    }
    return out;
  }

  /** t-792: last time this worker was nudged to continue its card (0 = never). */
  lastAssignedNudge(agentId: string): number {
    return this.lastAssignedNudgeAt.get(agentId) ?? 0;
  }

  /** t-2138: how many times in a row the CURRENT pending set has been re-nudged unchanged
   *  (0 = the last nudge carried new mail). The caller surfaces a holding card from this. */
  repeatNudges(agentId: string): number {
    return this.repeatNudgeCount.get(agentId) ?? 0;
  }

  /** Last time this worker was nudged (0 = never) — useful for diagnostics. */
  lastNudge(agentId: string): number {
    return this.lastNudgeAt.get(agentId) ?? 0;
  }
}