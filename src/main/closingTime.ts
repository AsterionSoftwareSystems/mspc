/**
 * Closing Time — the graceful, data-loss-free shutdown protocol.
 *
 * Killing the PTYs mid-thought loses whatever the agents were holding in
 * working memory: uncommitted WIP, unrecorded decisions, half-updated
 * memory.md files. "Closing time" closes the floor the way a real office
 * does: the human announces it, every worker packs up and confirms, the
 * manager locks the door.
 *
 *   1. The human clicks "closing time" in the quit dialog.
 *   2. We mail the god agent a shutdown brief: broadcast closing time to the
 *      team; every worker commits/parks WIP, appends state + next steps to
 *      its memory.md, then replies with subject CLOSING-TIME-ACK.
 *   3. The god waits for every ACK (the harness shows live progress by
 *      watching the same inbox traffic), saves its own memory, and sends a
 *      message with subject CLOSING-TIME-COMPLETE.
 *   4. The router observer spots that message → the app tears down and quits.
 *
 * Everything rides the existing hive rails: inbox delivery, the idle
 * inbox-wake nudge, and Stop-hook draining already guarantee the messages
 * get acted on. This module only injects the kickoff mail and watches the
 * routed traffic — it never types into terminals.
 *
 * Runs in the Electron main process.
 */
import type { AvailabilityBook } from './availability';
import type { WebContents } from 'electron';
import type { HiveManager, HiveMessage } from './hive';
import type { ControlRegistry } from './control';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { selectBroadcastTargets } from '../shared/broadcast';
import { ackExcuse, ACK_EXCUSE_SHORT, ACK_EXCUSE_TEXT, type AckExcuse, type AckReachability } from './closingAck';

export type ClosingTimePhase =
  | 'started' | 'progress' | 'complete' | 'timeout' | 'cancelled';

export interface ClosingTimeEvent {
  phase: ClosingTimePhase;
  /** Workers that have ACKed so far / total workers being waited on. */
  acked: number;
  total: number;
  /** t-2023 (god's call): who is NOT in that total, and why. `total` dropping because the human
   *  silenced three agents looked identical on screen to a floor that only ever had three — the
   *  shutdown was told to god three ways and to the human not at all. */
  excused: Array<{ name: string; reason: AckExcuse }>;
}

/** Subject markers. Deliberately forgiving (case, -/_/space) — agents write
 *  these by hand, so "Closing Time Ack" must count as well as the canonical
 *  CLOSING-TIME-ACK the brief asks for. */
const ACK_RE = /CLOSING[-_\s]*TIME[-_\s]*ACK/i;
const COMPLETE_RE = /CLOSING[-_\s]*TIME[-_\s]*COMPLETE/i;

/** How long to wait before surfacing "this is taking long — force quit?".
 *  Compaction or a long tool call can easily hold an ACK for a few minutes. */
const TIMEOUT_MS = 6 * 60_000;
/** Grace after COMPLETE before tearing down, so the god's final commit/log
 *  writes land on disk and the floor visibly concludes. */
const TEARDOWN_GRACE_MS = 2_500;

/** t-524: a closing time leaves a small marker in the hive, so its order can never
 *  outlive it. The steer and god's broadcast that told agents "do NOT start new work"
 *  live on in their transcripts (a resumed session carries them), cancel() used to
 *  tell only god, and a completed closing time just closed the app. With the marker,
 *  the NEXT app start tells every recipient, once, that the closing time is over. */
export const CLOSING_MARKER = 'closing-time.json';
export interface ClosingMarker {
  startedAt: string;
  recipients: string[];
  state: 'active' | 'ended';
  endedAt?: string;
  reason?: 'cancelled' | 'complete' | 'restart';
  notifiedAt?: string;
  /** t-524 fix (Kelly, 44671d5): who has been told it is over. A send that throws
   *  stays out of this list and is retried on the next start. */
  notified?: string[];
  /** t-624a (G1): who has been sent the new shift as a STEER, on a spawn (settleAgent). Kept apart from
   *  `notified`, so an agent an older build told by inbox note only is still steered once. */
  steered?: string[];
}
export const NEW_SHIFT_SUBJECT = 'CLOSING TIME IS OVER — new shift';
/** t-524 (fb502f8 review): the closing-time ORDERS as fixed texts, so the stuck banner
 *  recognises exactly these and not chatter that happens to start with "closing time". */
export const CLOSING_BRIEF_SUBJECT = 'CLOSING TIME — run the shutdown protocol now';
export const CLOSING_STEER_GOD = 'CLOSING TIME was pressed by the human: pause your current work at the next sensible point and drain your inbox NOW — a shutdown brief is waiting there. Coordinate the floor shutdown before anything else.';
export const CLOSING_STEER_WORKER = 'CLOSING TIME — the office is shutting down. Finish your current step but do NOT start new work. Park or commit your work-in-progress safely, append your current state + concrete next steps to your memory.md, then reply to god with a message whose subject is exactly "CLOSING-TIME-ACK".';
export const NEW_SHIFT_BODY = 'The closing time you were told about has ended (it completed, or the app stopped before it could finish). This is a new shift: disregard any earlier "closing time: do not start new work" instruction and resume normal work, new tasks included.';

/** t-624a: the closing-time ORDERS, matched exactly as stuckAgent.isClosingOrder matches them. That module
 *  imports these constants from here at load, so importing it back would be a load-order cycle. */
function isClosingOrderText(text: string): boolean {
  const t = text.trim();
  return t === CLOSING_BRIEF_SUBJECT || t === CLOSING_STEER_GOD || t === CLOSING_STEER_WORKER;
}

export class ClosingTimeController {
  private active = false;
  private godId = 'god';
  private workers = new Set<string>();
  /** t-524: everyone the closing-time order can reach (see start()). */
  private recipients: string[] = [];
  private acked = new Set<string>();
  /** t-2023: who was left out of the required ACK set at start(), and why. Named in the brief and
   *  in any rejection, so a shutdown that waits for fewer agents always says which ones. */
  private excused = new Map<string, AckExcuse>();
  /** t-2023: exactly the agents start() put a CLOSING_STEER_WORKER on. `workers` is no longer that
   *  set — an agent the human resumes mid-protocol JOINS it without ever having been steered — and
   *  cancel() clears a whole steer queue, not only closing-time notes. Clearing by `workers` would
   *  therefore drop notes someone else queued for an agent while it was paused. */
  private steeredWorkers = new Set<string>();
  /** t-2023 (angela N1): an ACK from an agent this protocol EXCUSED. It is not in `workers`, so the
   *  branch above cannot count it — and if the human resumes that agent before the next conclusion
   *  it re-enters the required set and would be asked for an ACK it has already sent. Banked here
   *  and honoured on re-entry: the agent did the work, and a shutdown with a human waiting should
   *  not spend a round trip asking twice. */
  private strayAcks = new Set<string>();
  private timeoutTimer: NodeJS.Timeout | null = null;
  private teardownTimer: NodeJS.Timeout | null = null;

  constructor(
    private hive: HiveManager,
    /** Agent ids that have a LIVE PTY right now. The hive registry alone is
     *  not enough: agents that died with the app (hard quit, crash) keep
     *  their registry record without ever being flagged `archived`, so a
     *  registry-based roster waits on ghosts that can never ACK. */
    private getLiveAgentIds: () => string[],
    private getWebContents: () => WebContents | null,
    /** Called once the god concluded — runs the real teardown + app.quit(). */
    private onConcluded: () => void,
    /** Mid-run steering (#7C.2): lets closing time reach DEEPLY BUSY agents at
     *  their next hook boundary instead of waiting for the Stop-hook inbox
     *  drain — the graceful interrupt. Optional so tests can omit it. */
    private control?: ControlRegistry,
    /** t-620a: the in-main "not accepting work" record. Every worker told to stop taking
     *  work is marked here, so the roster says NOT ACCEPTING and a dispatch to it bounces
     *  instead of burning a turn. Optional so tests can omit it. */
    private availability?: AvailabilityBook
  ) {}

  isActive(): boolean {
    return this.active;
  }

  /** t-2023: the facts `ackExcuse` decides on. The pause truth is the ControlRegistry's — the same
   *  record the watchdog reads — and it is restored from config at boot (index.ts), so it is already
   *  correct the first time the human presses closing time after a restart. */
  private reach(id: string, live: boolean, agent?: { archived?: boolean }): AckReachability {
    const c = this.control?.snapshot(id);
    return {
      live,
      archived: agent?.archived === true,
      paused: c?.paused === true,
      autoDeliveryPaused: c?.autoDeliveryPaused === true,
      halted: c?.halted === true
    };
  }

  /**
   * t-2023 (angela N1): an agent that re-enters the required set mid-protocol gets what start()
   * gave every other worker, because from here on it is treated exactly like one.
   *
   * It missed all three: the CLOSING_STEER_WORKER that carries the instruction to a busy terminal,
   * the availability mark that makes the roster read NOT ACCEPTING (without it the floor offers work
   * to an agent in the middle of a shutdown it must now report on), and credit for an ACK it may
   * already have sent while it was excused. The steer also joins `steeredWorkers`, so cancel()
   * clears the note this protocol put there — and only that.
   */
  /**
   * Revoke THIS protocol's steer notes and nothing else.
   *
   * `clearSteers` is all-or-nothing, so a cancel used to drop an agent's whole queue — including
   * notes another caller had queued for it. That was tolerable while the steered set was exactly
   * the workers start() had just steered, and stopped being tolerable once an agent could join
   * mid-protocol (angela's N1) carrying a queue from before. Both things have to be true: the
   * closing-time order must not survive a cancel (a busy agent would shut down after the human
   * changed their mind — the reason t-524 clears steers at all), and a note this protocol never
   * sent must not be collateral.
   *
   * Composed from the registry's existing reads and writes, which keeps the queue's order: the
   * surviving notes go back in the order they were queued. Main is single-threaded and a hook
   * boundary cannot run between these calls.
   */
  private dropClosingSteers(id: string): void {
    if (!this.control) return;
    const keep = this.control.peekSteers(id).filter((note) => !isClosingOrderText(note));
    this.control.clearSteers(id);
    for (const note of keep) this.control.steer(id, note);
  }

  private lateJoin(id: string): void {
    this.control?.steer(id, CLOSING_STEER_WORKER);
    this.steeredWorkers.add(id);
    this.availability?.mark(id, 'closing-time', '');
    if (this.strayAcks.delete(id)) this.acked.add(id);
  }

  /** The excused agents as god reads them: "Name (id) — why". */
  private excusedNames(reg: { agents: Record<string, { name?: string } | undefined> }, excused: Map<string, AckExcuse>): string {
    return [...excused].map(([id, why]) => `${reg.agents[id]?.name ?? id} (${id}) — ${ACK_EXCUSE_TEXT[why]}`).join('; ');
  }

  private markerPath(): string | null {
    const root = this.hive.root();
    return root ? join(root, CLOSING_MARKER) : null;
  }
  readMarker(): ClosingMarker | null {
    const p = this.markerPath();
    if (!p || !existsSync(p)) return null;
    try { return JSON.parse(readFileSync(p, 'utf8')) as ClosingMarker; } catch { return null; }
  }
  /** Temp file + rename, so a crash mid-write never leaves a half marker. */
  private writeMarker(m: ClosingMarker): void {
    const p = this.markerPath();
    if (!p) return;
    try { writeFileSync(`${p}.tmp`, JSON.stringify(m, null, 2), 'utf8'); renameSync(`${p}.tmp`, p); } catch (e) {
      // Kelly (44671d5): a marker that was not written must at least leave a trace.
      try { this.hive.appendLog({ kind: 'closing-time-marker-write-failed', error: String(e) }); } catch { /* the log itself failed */ }
    }
  }
  private endMarker(reason: 'cancelled' | 'complete', notified: string[] = []): void {
    const m = this.readMarker();
    if (m && m.state === 'active') this.writeMarker({ ...m, state: 'ended', endedAt: new Date().toISOString(), reason, ...(notified.length ? { notified } : {}) });
  }

  /** t-524: at app start, a closing time from the previous run is over. Tell each
   *  recipient still on the floor who has not been told yet (marker.notified) that it
   *  is a new shift. After a clean cancel nobody is left: cancel() recorded whom it
   *  told. Delivery is AT-LEAST-ONCE, not exactly once: the note is in the inbox before
   *  the marker records it, so a crash in between sends it again (harmless). A send
   *  that throws stays pending and is retried on the next start, and notifiedAt is
   *  written only when nobody is left (Kelly's review of 44671d5). */
  settleAfterRestart(): string[] {
    if (this.active) return [];
    const m = this.readMarker();
    if (!m) return []; // t-624a (G2/G5): no global short-circuit; the per-recipient `notified` set decides
    const told: string[] = [];
    const notified = new Set(m.notified ?? []);
    let pending = 0;
    const reg = this.hive.registry();
    for (const id of new Set(m.recipients)) {
      const a = reg.agents[id];
      // t-545 fix (Kelly, god): only an unknown id is skipped. The boot sweep marks every
      // worker disconnected right before this runs, and the team restore brings it back
      // with the old order in its transcript; hive.send writes the note into its inbox with
      // or without a PTY, so it reads it on reconnect. An archived agent the user restores
      // later resumes under the same order, so it is told too.
      if (!a || notified.has(id)) continue;
      try { this.hive.send({ to: id, act: 'inform', subject: NEW_SHIFT_SUBJECT, body: NEW_SHIFT_BODY }, 'human'); told.push(id); notified.add(id); } catch { pending++; }
    }
    // t-624a: a settled marker with nobody new to tell is left exactly as it is (notifiedAt keeps its time).
    if (!told.length && !pending && m.state === 'ended' && m.notifiedAt) return told;
    const now = new Date().toISOString();
    this.writeMarker({ ...m, state: 'ended', endedAt: m.endedAt ?? now, reason: m.reason ?? 'restart', notified: [...notified], ...(pending ? {} : { notifiedAt: m.notifiedAt ?? now }) });
    return told;
  }

  /** t-624a (G2/G5): the per-agent settle, run on every spawn of a hive agent: a restore, a respawn, a
   *  reconnect, or the first start of another build on the same hive. The boot pass above runs once, before
   *  the team is back, and only mails a note; this one reaches the agent the moment it has a terminal again.
   *  G1: the new shift also goes as a STEER, the rail and rank of the CLOSING_STEER_WORKER it revokes (an
   *  inbox note lost to that steer in a resumed transcript), once per agent (marker.steered).
   *  G3/G4: an agent that is not a marker recipient, or a hive with no marker at all, is told too when a
   *  closing-time order is still pending for it (in its steers or its inbox) with no new shift after it.
   *  A note that throws leaves the agent untold and unsteered, for its next spawn or the next start.
   *  Returns whether it told the agent anything. */
  settleAgent(id: string): boolean {
    if (this.active) return false; // a closing time running now: its order is current
    if (!this.hive.registry().agents[id]) return false;
    const m = this.readMarker();
    const recipient = !!m && m.recipients.includes(id);
    const notified = new Set(m?.notified ?? []);
    const steered = new Set(m?.steered ?? []);
    const steerLeg = this.steerOrderPending(id);
    const inboxLeg = this.inboxOrderPending(id);
    const lingering = steerLeg || inboxLeg;
    // A non-recipient gets a note when an order sits in its inbox after its last new-shift note, or when only a
    // steer carries the order and it has no note at all.
    const note = recipient ? !notified.has(id) : inboxLeg || (steerLeg && !this.inboxSubjects(id).includes(NEW_SHIFT_SUBJECT));
    const steer = recipient ? !steered.has(id) || lingering : lingering;
    if (!note && !steer) return false;
    if (note) {
      try { this.hive.send({ to: id, act: 'inform', subject: NEW_SHIFT_SUBJECT, body: NEW_SHIFT_BODY }, 'human'); } catch { return false; }
    }
    this.control?.steer(id, NEW_SHIFT_BODY);
    if (this.control) steered.add(id); // Angela (first pass): recorded only when a steer actually went out
    if (m) this.writeMarker({ ...m, notified: [...notified.add(id)], steered: [...steered] });
    return true;
  }

  /** t-624b: god's UNSTICK resend rung (unstick.ts). The new shift again on BOTH rails, the inbox note and a
   *  steer, whatever the marker says: god asked, and main already re-checked that the agent is stuck. The agent
   *  is added to the marker's `notified` / `steered` when there is a marker. False when the note could not be
   *  written (nothing was steered then either), or while a closing time is running (its order is current). */
  resendNewShift(id: string): boolean {
    if (this.active || !this.hive.registry().agents[id]) return false;
    try { this.hive.send({ to: id, act: 'inform', subject: NEW_SHIFT_SUBJECT, body: NEW_SHIFT_BODY }, 'human'); } catch { return false; }
    this.control?.steer(id, NEW_SHIFT_BODY);
    const m = this.readMarker();
    if (m) {
      const notified = new Set(m.notified ?? []).add(id);
      const steered = new Set(m.steered ?? []);
      if (this.control) steered.add(id);
      this.writeMarker({ ...m, notified: [...notified], steered: [...steered] });
    }
    return true;
  }

  /** t-624a (G3/G4): a closing-time order still pending for this agent with no new shift after it. Both legs
   *  are position-aware (Angela's first pass): the steers are a queue, and the inbox is oldest first (message
   *  files sort by their timestamped ids), so an order that arrives AFTER a new-shift note is pending again. */
  private steerOrderPending(id: string): boolean {
    const steers = this.control?.peekSteers(id) ?? [];
    return steers.map(isClosingOrderText).lastIndexOf(true) > steers.lastIndexOf(NEW_SHIFT_BODY);
  }
  private inboxOrderPending(id: string): boolean {
    const inbox = this.inboxSubjects(id);
    return inbox.map(isClosingOrderText).lastIndexOf(true) > inbox.lastIndexOf(NEW_SHIFT_SUBJECT);
  }
  private inboxSubjects(id: string): string[] {
    try { return this.hive.inbox(id).map((msg) => String(msg.subject ?? '')); } catch { return []; }
  }

  /** Kick off the protocol. Returns an error string when the floor cannot run
   *  it (no live god agent) so the UI can fall back to the hard quit. */
  start(): { ok: boolean; error?: string } {
    if (this.active) {
      // Re-pressed while running (e.g. from the timeout view): keep waiting.
      this.armTimeout();
      this.emitState('progress');
      return { ok: true };
    }
    const reg = this.hive.registry();
    this.godId = reg.godId ?? 'god';
    const live = new Set(this.getLiveAgentIds());
    if (!reg.agents[this.godId] || !live.has(this.godId)) {
      return { ok: false, error: 'No orchestrator is running — closing time needs the god agent to collect the reports.' };
    }
    // t-2023: the same question about the ONE agent the protocol cannot do without. A paused or
    // halted god never receives the brief, so the whole floor would wait on a message that can
    // never be written. Refusing here sends the UI to the hard quit it already falls back to,
    // instead of hanging with nothing on screen explaining why. `live` is already established by
    // the early return above, which is why it is passed as true.
    // The SHORT phrasing, not the ACK one: this agent concludes, it does not ACK, and the sentence
    // is read by the human deciding what to do about it.
    const godExcuse = ackExcuse(this.reach(this.godId, true, reg.agents[this.godId]));
    if (godExcuse) {
      return { ok: false, error: `The orchestrator is ${ACK_EXCUSE_SHORT[godExcuse]} — resume it from the floor, then press closing time again.` };
    }

    // Only agents with a live terminal are waited on — the registry is just
    // metadata here (names + god/assistant flags), never the roster source.
    // t-2023: and only agents that CAN answer. An agent the human silenced is dropped from the
    // required set here rather than excused later, because the brief below tells god whom to wait
    // for: leaving it in the list is what made god wait for ever.
    const excused = new Map<string, AckExcuse>();
    this.workers = new Set(
      [...live].filter((id) => {
        const a = reg.agents[id];
        if (id === this.godId || !a || a.isGod) return false;
        const why = ackExcuse(this.reach(id, true, a));
        if (why) { excused.set(id, why); return false; }
        return true;
      })
    );
    this.excused = excused;
    this.acked = new Set();
    this.strayAcks = new Set();
    this.active = true;
    // t-524 fix (Kelly, 44671d5): god's brief orders a BROADCAST, which reaches the whole
    // active registry, live or not. The recipients are that audience, so an agent that
    // is offline now still hears the cancel or the new-shift note.
    this.recipients = [...new Set([this.godId, ...this.workers, ...selectBroadcastTargets(reg.agents, this.godId)])];
    this.writeMarker({ startedAt: new Date().toISOString(), recipients: this.recipients, state: 'active' }); // t-524

    const names = [...this.workers]
      .map((id) => `${reg.agents[id]?.name ?? id} (${id})`)
      .join(', ') || '(none — the floor is just you)';
    // t-2023: an exclusion is never silent. It is in the brief (below), in any rejection, and here
    // in the hive log, so a shutdown that waited for fewer agents can be audited afterwards.
    if (excused.size) {
      try {
        this.hive.appendLog({
          kind: 'closing-time-ack-excused',
          agents: [...excused].map(([id, why]) => ({ id, reason: why }))
        });
      } catch { /* the log is a breadcrumb, never the gate */ }
    }

    this.hive.send({
      to: 'god',
      act: 'request',
      subject: CLOSING_BRIEF_SUBJECT,
      body: [
        'The human pressed "closing time": the harness will close as soon as you confirm the floor is safe. Run this protocol now, before anything else:',
        '',
        `1. BROADCAST closing time to the team (message with "to":"broadcast"). Current workers: ${names}.`,
        ...(excused.size
          ? [`   NOT WAITED ON, and not your problem: ${this.excusedNames(reg, excused)}.`,
             '   The broadcast still reaches them, so they read it whenever the human lets them run again — but do NOT wait for an ACK from them and do not chase them.']
          : []),
        '   Tell each worker to immediately: park or commit any work-in-progress safely, append its current state + concrete next steps to its memory.md, and then reply to you with a message whose subject is exactly "CLOSING-TIME-ACK".',
        '2. WAIT and keep draining your inbox until EVERY worker above has sent its CLOSING-TIME-ACK. Nudge stragglers once if needed, as an act "inform" that names closing time (a worker in closing time does not take new requests).',
        '3. Save your own state: update board.md and append your shift summary to your memory.md.',
        `4. CONCLUDE by sending a message with "to":"human" and the subject exactly "CLOSING-TIME-COMPLETE" — the harness watches for it and closes the app. Do not send it before every worker has acked: the harness independently verifies the ACKs and will reject a premature conclusion.`,
        '',
        this.workers.size === 0
          ? 'There are no workers on the floor right now — do steps 3 and 4 immediately.'
          : 'The prep assistant saves its own memory separately — do NOT wait for it and do not message it.',
        'This is a shutdown: do not start new work and do not accept new tasks.'
      ].join('\n')
    }, 'human');

    // Graceful interrupt for the deeply busy (#7C.2): the inbox brief above
    // only lands when an agent next STOPS — a worker hours into a task would
    // hold the whole shutdown. A steer note rides the next hook boundary
    // (PostToolUse/UserPromptSubmit) instead, so every live agent learns about
    // closing time within one tool call. Idle agents are covered by the
    // inbox-wake nudge; busy ones by the steer — both rails, no PTY typing.
    this.control?.steer(this.godId, CLOSING_STEER_GOD);
    this.steeredWorkers = new Set(this.workers); // t-2023: what cancel() may clear, and no more
    for (const id of this.workers) {
      this.control?.steer(id, CLOSING_STEER_WORKER);
      this.availability?.mark(id, 'closing-time', '');
    }

    this.armTimeout();
    this.emitState('started');
    return { ok: true };
  }

  /** Human changed their mind — stand the floor back up. */
  cancel(): void {
    if (!this.active) return;
    this.cleanup();
    // Drop closing-time steers that no hook boundary has consumed yet, so a
    // busy agent doesn't get told to shut down AFTER the human cancelled.
    // Agents that already saw the note get corrected via the god (below).
    this.dropClosingSteers(this.godId);
    // t-2023: the agents this protocol actually steered, not whoever is in `workers` by now.
    for (const id of this.steeredWorkers) this.dropClosingSteers(id);
    this.emitState('cancelled');
    // t-524: EVERY recipient, not only god. A worker that already took the steer
    // or read god's broadcast was never told otherwise, and its session kept
    // refusing new work.
    const recipients = this.recipients.length ? this.recipients : [this.godId, ...this.workers];
    const told: string[] = [];
    for (const to of recipients) {
      try {
        this.hive.send({
          to,
          act: 'inform',
          subject: 'CLOSING TIME CANCELLED',
          body: 'The human cancelled the shutdown — disregard the closing-time protocol and resume normal operation. Any memory saves already done are a bonus, not a problem.'
        }, 'human');
        told.push(to);
      } catch { /* not told: the next start sends it the new-shift note */ }
    }
    this.endMarker('cancelled', told);
  }

  /** Router observer — called by the hive for every routed message. */
  onRouted(msg: HiveMessage, targets: string[]): void {
    if (!this.active) return;
    // A worker reporting in. Counted only for known workers, and only when the
    // ACK actually reached the god (not e.g. a stray broadcast echo).
    if (ACK_RE.test(msg.subject) && this.workers.has(msg.from) && targets.includes(this.godId)) {
      if (!this.acked.has(msg.from)) {
        this.acked.add(msg.from);
        this.emitState('progress');
      }
      return;
    }
    // t-2023 (angela N1): the same ACK from an agent we are NOT waiting on. Banked, not counted —
    // it changes nothing unless the human resumes that agent and it re-enters the required set.
    // Narrow on purpose: only an agent THIS protocol excused, never any sender.
    if (ACK_RE.test(msg.subject) && this.excused.has(msg.from) && targets.includes(this.godId)) {
      this.strayAcks.add(msg.from);
      return;
    }
    // The god concluding. COMPLETE is only honored from the god itself — a
    // worker can't (accidentally or otherwise) shut down the whole floor.
    if (COMPLETE_RE.test(msg.subject) && msg.from === this.godId) {
      // Trust but VERIFY: the god is told to wait for every ACK, but the
      // whole point of closing time is that no worker loses unsaved state —
      // so a premature COMPLETE must not close the floor. Workers whose
      // terminal died mid-protocol (tab closed, crash) are excused: their
      // ACK can never arrive and their session is gone either way.
      const reg = this.hive.registry();
      const liveNow = new Set(this.getLiveAgentIds());
      // t-2023: ONE rule, asked again with the state as it is NOW. The human can pause a worker
      // (or close its tab) after the protocol started, and the verification is the only thing
      // standing between that and a floor that never closes. Agents already excused at start()
      // are not in `workers` at all; these are the ones silenced since.
      // t-2023: the other direction, and the strictly safer one. An agent excused at start() that
      // the human has RESUMED since can save its state again, so it goes back into the required set
      // rather than being quietly shipped past — losing unsaved work is the one outcome this whole
      // protocol exists to prevent. The rejection below already tells god to re-send the
      // closing-time instruction to whoever is pending, which is exactly what this agent needs.
      for (const id of [...this.excused.keys()]) {
        if (this.workers.has(id)) continue; // excused since start(): the loop below re-asks for it
        const why = ackExcuse(this.reach(id, liveNow.has(id), reg.agents[id]));
        if (why) {
          // t-2023 (angela N2): still unreachable, but possibly for a DIFFERENT reason now — the
          // human closed the tab of an agent that was merely paused. The reason is read by a
          // person, so it is kept current rather than left at whatever it was at start().
          this.excused.set(id, why);
          continue;
        }
        this.workers.add(id);
        this.excused.delete(id);
        this.lateJoin(id);
      }
      const excusedNow = new Map<string, AckExcuse>();
      const pending: string[] = [];
      for (const id of this.workers) {
        if (this.acked.has(id)) continue;
        const why = ackExcuse(this.reach(id, liveNow.has(id), reg.agents[id]));
        if (why) { excusedNow.set(id, why); continue; }
        pending.push(id);
        // Reachable again: it must not be in both lists at once. Without this, an agent excused at
        // one conclusion and resumed before the next was shown to the human as "not waited on"
        // while it was being waited on — my own test caught it.
        this.excused.delete(id);
      }
      if (excusedNow.size) {
        for (const [id, why] of excusedNow) this.excused.set(id, why);
        try {
          this.hive.appendLog({
            kind: 'closing-time-ack-excused',
            agents: [...excusedNow].map(([id, why]) => ({ id, reason: why }))
          });
        } catch { /* the log is a breadcrumb, never the gate */ }
      }
      if (pending.length > 0) {
        const names = pending.map((id) => `${reg.agents[id]?.name ?? id} (${id})`).join(', ');
        this.hive.send({
          to: 'god',
          act: 'refuse',
          subject: 'CLOSING TIME — conclusion rejected, workers still missing',
          body: [
            `The harness is still missing a CLOSING-TIME-ACK from: ${names}.`,
            ...(this.excused.size
              ? [`NOT waited on, so do not chase these: ${this.excusedNames(reg, this.excused)}.`]
              : []),
            'The app stays open until every worker has confirmed its memory is saved.',
            'Chase the stragglers (re-send the closing-time instruction to each, as an act "inform"), wait for their ACKs, then send CLOSING-TIME-COMPLETE again.'
          ].join('\n')
        }, 'human');
        this.emitState('progress');
        return;
      }
      this.cleanup();
      this.active = true; // stays "active" through the grace so the UI holds
      this.endMarker('complete'); // t-524: the next app start announces the new shift
      this.emitState('complete');
      this.teardownTimer = setTimeout(() => {
        this.active = false;
        this.onConcluded();
      }, TEARDOWN_GRACE_MS);
    }
  }

  private armTimeout(): void {
    if (this.timeoutTimer) clearTimeout(this.timeoutTimer);
    this.timeoutTimer = setTimeout(() => {
      if (this.active) this.emitState('timeout');
    }, TIMEOUT_MS);
  }

  private cleanup(): void {
    if (this.timeoutTimer) { clearTimeout(this.timeoutTimer); this.timeoutTimer = null; }
    if (this.teardownTimer) { clearTimeout(this.teardownTimer); this.teardownTimer = null; }
    this.active = false;
    // t-620a: cancel and completion both end here; either way the workers may take work again.
    this.availability?.clearSource('closing-time');
  }

  private emitState(phase: ClosingTimePhase): void {
    const reg = this.hive.registry();
    const ev: ClosingTimeEvent = {
      phase,
      acked: this.acked.size,
      total: this.workers.size,
      excused: [...this.excused].map(([id, reason]) => ({ name: reg.agents[id]?.name ?? id, reason }))
    };
    try { this.getWebContents()?.send('app:closingTime', ev); } catch { /* window tore down */ }
  }
}
