/**
 * t-624b: god's UNSTICK action, the t-524 recovery as a lever Michael can pull himself
 * (Nicolás, t-624: "si, ambos suave y completo, pero que haya un toggle … (opt out)").
 *
 * God writes an ordinary outbox message:
 *   { act: 'request', to: 'human', subject: 'UNSTICK <agentId>', body: '{"rung":"resend|restart","reason":"…"}' }
 * The router hands every routed message to main's observer; this recognises the subject and
 * runs ONE rung of an escalating ladder. Nothing types into a terminal.
 *
 *   resend   the new shift again, on BOTH rails (inbox note + steer, closingTime.resendNewShift).
 *            The gentle, lossless default.
 *   restart  a forced stop of the agent's process tree, then a respawn that RESUMES the same
 *            session (the Recover modal's "forced restart"). Only after a resend, only while the
 *            human's Settings toggle allows it (default ON), and never over the human's own pause
 *            or halt (the stop resumes the agent, so it would lift them).
 * The clean start (no resume) was not approved: it stays the human's, on the Recover button.
 *
 * Gates (Jim's design, t620-roster-availability.md "## t-624"): god only; every outcome logged
 * (`kind: 'unstick'`); one rung per agent per cooldown; main re-checks the agent's stuck signals
 * first, so a stale UNSTICK never restarts a healthy agent (a no-op plus a note to god). No rung
 * deletes memory, inbox, worktree or registry record. After a rung runs, the agent's closing-time /
 * directive "not accepting" marks (t-620a) are cleared. Pure: every effect is a dependency.
 */

export const UNSTICK_COOLDOWN_MS = 5 * 60_000;
/** `UNSTICK <agentId>` exactly. The harness's own result notes use `UNSTICK-RESULT`, which this
 *  never matches, so a result can never be read back as a new order. */
const UNSTICK_RE = /^UNSTICK\s+(\S+)\s*$/;
export const UNSTICK_RESULT_PREFIX = 'UNSTICK-RESULT';

export type UnstickRung = 'resend' | 'restart';
export type UnstickOutcome = 'done' | 'noop' | 'refused' | 'failed';

export interface UnstickMessage { from: string; subject: string; body?: string }

export interface UnstickDeps {
  godId: () => string | null;
  isAgent: (id: string) => boolean;
  /** main's stuckSignals for this agent ([] = not stuck). */
  signals: (id: string) => string[];
  closingActive: () => boolean;
  /** The resend rung: note + steer. False when the note could not be written. */
  resend: (id: string) => boolean;
  /** The restart rung: stop the tree (verified) and ask for a resumed respawn. `stopped` = a stop was
   *  attempted (so the cooldown applies even when it failed). See makeRestart. */
  restart: (id: string) => Promise<{ ok: boolean; error?: string; stopped?: boolean }>;
  /** The human's Settings toggle (config `unstickRestart`, default ON). */
  restartAllowed: () => boolean;
  /** Kelly (§0, operator authority is final): what the HUMAN holds this agent in ('paused' / 'halted'),
   *  or null. The forced stop resumes the agent, so a restart would lift it: the restart rung refuses.
   *  The resend rung lifts nothing and stays allowed. */
  operatorHold: (id: string) => string | null;
  /** t-637: why no claude can start for this agent right now (its config file is invalid), or null. The restart is
   *  refused then, before any stop: the respawn could not pass the config gate. The resend rung is unaffected. */
  spawnBlocked: (id: string) => string | null;
  clearAvailability: (id: string) => void;
  notifyGod: (subject: string, body: string) => void;
  log: (event: Record<string, unknown>) => void;
  now: () => number;
}

export interface UnstickResult { agentId: string; rung: string | null; outcome: UnstickOutcome; why: string }

/** The order's body: `{"rung": …, "reason": …}`; anything else leaves the rung null. */
function parseOrder(body: string | undefined): { rung: string | null; reason: string } {
  try {
    const b = JSON.parse(body ?? '') as { rung?: unknown; reason?: unknown };
    return { rung: typeof b?.rung === 'string' ? b.rung : null, reason: typeof b?.reason === 'string' ? b.reason.slice(0, 500) : '' };
  } catch {
    return { rung: null, reason: '' };
  }
}

/** The window a respawn request goes to. */
export interface RestartWindow { isDestroyed(): boolean; send(channel: string, payload: unknown): void }
export interface RestartPorts {
  ptyFor: (agentId: string) => string | undefined;
  isWorker: (ptyId: string) => boolean;
  hasWorktree: (ptyId: string) => boolean;
  /** Kelly (R3, multi-window floors): the window that OWNS the pty, read BEFORE the stop drops the
   *  session. Each floor has its own store, so another window would not know the pty. Null = gone. */
  ownerOf: (ptyId: string) => RestartWindow | null;
  forceStop: (ptyId: string) => Promise<{ ok: boolean; error?: string }>;
}

/** The restart rung's effect: refuse BEFORE any stop whatever would make the respawn impossible or the
 *  stop harmful (no terminal, an ephemeral worker, an isolated worktree teardownPty would remove, no owning
 *  window); then stop the tree (verified) and ask the owning window to respawn it resuming the session. */
export function makeRestart(p: RestartPorts): UnstickDeps['restart'] {
  return async (agentId) => {
    const ptyId = p.ptyFor(agentId);
    if (!ptyId) return { ok: false, error: 'it has no live terminal to restart; the human can use its recover button' };
    if (p.isWorker(ptyId)) return { ok: false, error: 'it is an ephemeral worker, which is never restarted in place' };
    if (p.hasWorktree(ptyId)) return { ok: false, error: 'its terminal runs in an isolated worktree that a stop would remove; the human can use its recover button' };
    const owner = p.ownerOf(ptyId);
    if (!owner || owner.isDestroyed()) return { ok: false, error: 'no app window is open to respawn it' };
    const stopped = await p.forceStop(ptyId);
    if (!stopped.ok) return { ok: false, stopped: true, error: stopped.error ?? 'the stop failed' };
    try {
      if (owner.isDestroyed()) throw new Error('window closed');
      owner.send('agent:unstickRestart', { ptyId, agentId });
    } catch {
      return { ok: false, stopped: true, error: 'it was stopped, but the app window went away before the respawn; the human can use its recover button' };
    }
    return { ok: true };
  };
}

export class UnstickController {
  /** The last rung that RAN per agent (a refusal or a no-op is not a rung). In memory: after an
   *  app restart every agent was respawned anyway, so the ladder starts again at resend. */
  private last = new Map<string, { rung: UnstickRung; at: number }>();
  private running = new Set<string>();

  constructor(private d: UnstickDeps) {}

  /** Router observer. Fire and forget: the restart rung is async, routing is not. */
  onRouted(msg: UnstickMessage): void {
    if (!UNSTICK_RE.test(msg.subject.trim())) return;
    void this.handle(msg).catch((e) => console.error('[unstick]', e));
  }

  /** Runs one UNSTICK order. Returns null when the message is not one. */
  async handle(msg: UnstickMessage): Promise<UnstickResult | null> {
    const m = UNSTICK_RE.exec(msg.subject.trim());
    if (!m) return null;
    const agentId = m[1];
    const godId = this.d.godId();
    // God only. A worker's UNSTICK reaches god as ordinary mail (to: human), and god decides.
    if (!godId || msg.from !== godId) return this.finish({ agentId, rung: null, outcome: 'refused', why: 'only god can unstick an agent' }, msg.from, '', false);
    const { rung, reason } = parseOrder(msg.body);
    try {
      return await this.ladder(agentId, godId, rung, reason, msg.from);
    } catch (e) {
      // angela (first pass): a throw (a steer, a read of the agent's files, the stop) still reaches god
      // as a result, not only the console.
      return this.finish({ agentId, rung, outcome: 'failed', why: `the harness hit an error: ${e instanceof Error ? e.message : String(e)}` }, msg.from, reason);
    }
  }

  private async ladder(agentId: string, godId: string, rung: string | null, reason: string, by: string): Promise<UnstickResult> {
    const refuse = (why: string): UnstickResult => this.finish({ agentId, rung, outcome: 'refused', why }, by, reason);
    if (rung !== 'resend' && rung !== 'restart') {
      return refuse('the body must be JSON {"rung":"resend"|"restart","reason":"..."}; the clean start stays with the human (the Recover button)');
    }
    if (!this.d.isAgent(agentId)) return refuse(`no agent "${agentId}" on this floor`);
    if (agentId === godId) return refuse('god cannot unstick itself');
    if (this.d.closingActive()) return refuse('a closing time is running now, so its order is current');
    if (this.running.has(agentId)) return refuse('a rung is already running for this agent');
    const prev = this.last.get(agentId);
    const now = this.d.now();
    if (prev && now - prev.at < UNSTICK_COOLDOWN_MS) {
      return refuse(`cooldown: the last rung (${prev.rung}) ran at ${new Date(prev.at).toISOString()}; the next is allowed from ${new Date(prev.at + UNSTICK_COOLDOWN_MS).toISOString()}`);
    }
    if (rung === 'restart') {
      if (!this.d.restartAllowed()) return refuse('the human turned OFF "Michael can restart a stuck agent" in Settings; the resend rung still works');
      if (prev?.rung !== 'resend') return refuse('restart comes only after a resend: send {"rung":"resend"} first, and restart if the agent is still stuck after the cooldown');
      const hold = this.d.operatorHold(agentId);
      if (hold) return refuse(`the human ${hold} it; restarting would lift that, so it stays with the human (the Recover button); the resend rung still works`);
      const blocked = this.d.spawnBlocked(agentId); // t-637: a refusal, so no stop and no cooldown
      if (blocked) return refuse(`${blocked}; a respawn could not start, so the restart is refused (the resend rung still works)`);
    }
    // Main's own check, whatever god believed: a healthy agent is never touched.
    const signals = this.d.signals(agentId);
    if (!signals.length) return this.finish({ agentId, rung, outcome: 'noop', why: 'it shows no stuck signal now, so nothing was done' }, by, reason);
    const stuck = `stuck signals: ${signals.join(', ')}`;
    if (rung === 'resend') {
      if (!this.d.resend(agentId)) return this.finish({ agentId, rung, outcome: 'failed', why: `${stuck}; the new-shift note could not be written` }, by, reason);
      this.ran(agentId, 'resend', now);
      return this.finish({ agentId, rung, outcome: 'done', why: `${stuck}; the new shift was sent as an inbox note AND a steer` }, by, reason);
    }
    this.running.add(agentId);
    try {
      let r: { ok: boolean; error?: string; stopped?: boolean };
      try {
        r = await this.d.restart(agentId);
      } catch (e) {
        // t-638 (Kelly's residual on t-624b): a stop that THROWS may already have signalled the tree, so it
        // counts against the cooldown like a failed stop, with no immediate retry; handle() reports it as 'failed'.
        this.ran(agentId, 'restart', now);
        throw e;
      }
      // A restart that got as far as a stop counts against the cooldown even when it failed;
      // one refused before any stop (no terminal, no window, an isolated worktree) does not.
      if (r.ok || r.stopped) this.ran(agentId, 'restart', now);
      if (!r.ok) return this.finish({ agentId, rung, outcome: 'failed', why: `${stuck}; ${r.error ?? 'the restart failed'}` }, by, reason);
      // Kelly (n1): main hears no acknowledgement from the renderer, so it says what it did: asked.
      return this.finish({ agentId, rung, outcome: 'done', why: `${stuck}; its process tree was stopped and a respawn resuming the same session was requested from the window that owns it` }, by, reason);
    } finally {
      this.running.delete(agentId);
    }
  }

  private ran(agentId: string, rung: UnstickRung, at: number): void {
    this.last.set(agentId, { rung, at });
    try { this.d.clearAvailability(agentId); } catch { /* best-effort */ }
  }

  private finish(r: UnstickResult, by: string, reason: string, tell = true): UnstickResult {
    try { this.d.log({ kind: 'unstick', agentId: r.agentId, rung: r.rung, by, outcome: r.outcome, why: r.why, ...(reason ? { reason } : {}) }); } catch { /* best-effort */ }
    if (tell) {
      try { this.d.notifyGod(`${UNSTICK_RESULT_PREFIX} ${r.agentId} ${r.rung ?? '?'}: ${r.outcome}`, `UNSTICK ${r.agentId} (${r.rung ?? 'no rung'}): ${r.outcome}. ${r.why}.`); } catch { /* best-effort */ }
    }
    return r;
  }
}
