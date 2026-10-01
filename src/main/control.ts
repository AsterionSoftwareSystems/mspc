/**
 * ControlRegistry — operator control over running agents (#7C.1–7C.3).
 *
 * Holds per-agent control state that the HookServer reads when deciding what to
 * return from a hook. This is how the floor exerts control WITHOUT typing into
 * the PTY: the decision rides Claude Code's own hook-return protocol.
 *
 *   - pause / gateTool (#7C.1) → PreToolUse returns permissionDecision:'deny'
 *     (race-free, immediate — no renderer round-trip, so it can't hit the shim
 *     timeout). Slow human APPROVAL deliberately rides Claude's native prompt
 *     instead, per the spec's latency mitigation.
 *   - steer (#7C.2) → the next UserPromptSubmit/PostToolUse returns
 *     additionalContext, injecting guidance into the agent's context once.
 *   - halt (#7C.3) → the next hook boundary returns { continue:false } so the
 *     agent stops CLEANLY (vs killing the PTY). Overrides the inbox-drain.
 *
 * Runs in the Electron main process; no electron import (unit-testable).
 */

/** Max steer notes queued per agent before the OLDEST is dropped. Each note
 *  rides the next hook's additionalContext; a stalled/halted agent never drains
 *  the queue, so without a cap a burst of steers (closing-time loop, a stuck
 *  caller) would grow memory forever. The latest instruction wins: when full we
 *  drop from the front (FIFO) so a busy agent still hears the most recent note. */
const MAX_PENDING_STEERS = 20;

export interface AgentControlSnapshot {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  /** t-951: why and since when, for a pause someone asked for (null when not paused). */
  autoDeliveryPause: DeliveryPauseInfo | null;
  gatedTools: string[];
  pendingSteers: number;
}

/** t-951: a per-agent delivery pause carries its reason and start, so the roster and the agent's
 *  strip can say PAUSED (why, since when) instead of "stuck". */
export interface DeliveryPauseInfo { reason: DeliveryPauseReason; since: number }

/** Why a delivery pause was asked for: a code, so the renderer says it in the human's language. */
export type DeliveryPauseReason = 'human' | 'wedge-answered' | 'wedge-dismissed';
/** The same reasons in the roster's (English) words. */
export const DELIVERY_PAUSE_TEXT: Record<DeliveryPauseReason, string> = {
  human: 'paused by the human',
  'wedge-answered': 'the human answered its stuck-terminal card',
  'wedge-dismissed': 'the human dismissed its stuck-terminal card'
};
export function isDeliveryPauseReason(v: unknown): v is DeliveryPauseReason {
  return typeof v === 'string' && Object.hasOwn(DELIVERY_PAUSE_TEXT, v);
}

interface AgentControl {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  autoDeliveryPause?: DeliveryPauseInfo;
  gatedTools: Set<string>;
  steerQueue: string[];
  /** t-524 banner fix (Kelly, fb502f8): when the operator halted it, and when a hook
   *  boundary enforced that halt (the agent stopped as asked). */
  haltedAt?: number;
  haltEnforcedAt?: number;
}

export class ControlRegistry {
  private readonly map = new Map<string, AgentControl>();

  private ensure(id: string): AgentControl {
    let c = this.map.get(id);
    if (!c) {
      c = {
        paused: false,
        halted: false,
        autoDeliveryPaused: false,
        gatedTools: new Set(),
        steerQueue: []
      };
      this.map.set(id, c);
    }
    return c;
  }

  // ─── Operator actions (wired to IPC) ───────────────────────────────────────

  pause(id: string, on: boolean): void { this.ensure(id).paused = on; }
  pauseAutoDelivery(id: string, on: boolean, info?: DeliveryPauseInfo): void {
    const c = this.ensure(id);
    c.autoDeliveryPaused = on;
    c.autoDeliveryPause = on ? (info ?? c.autoDeliveryPause) : undefined;
  }
  replaceAutoDeliveryPauses(ids: Iterable<string>, info: Record<string, DeliveryPauseInfo> = {}): void {
    const paused = new Set(ids);
    for (const [id, control] of this.map) {
      control.autoDeliveryPaused = paused.has(id);
      if (!control.autoDeliveryPaused) control.autoDeliveryPause = undefined;
    }
    for (const id of paused) this.pauseAutoDelivery(id, true, Object.hasOwn(info, id) ? info[id] : undefined);
  }
  gateTool(id: string, tool: string, on: boolean): void {
    const c = this.ensure(id);
    if (on) c.gatedTools.add(tool); else c.gatedTools.delete(tool);
  }
  steer(id: string, text: string): void {
    const t = text.trim();
    if (!t) return;
    const q = this.ensure(id).steerQueue;
    if (q.length >= MAX_PENDING_STEERS) {
      // Drop the oldest so the newest instruction still reaches the next hook
      // boundary. Log a breadcrumb so a note silently falling off the front is
      // diagnosable — a full queue means the agent has been unreachable for a long time.
      console.warn(`[control] ${id}: steer queue full (${MAX_PENDING_STEERS}) — dropping oldest note`);
      q.shift(); // keep the newest note, drop the oldest
    }
    q.push(t.slice(0, 10000)); // hook additionalContext cap
  }
  /** Request a graceful stop at the next hook boundary. */
  /** A repeated halt while already halted changes nothing: an agent a hook already stopped
   *  must stay enforced, since no hook will run again to re-mark it. */
  halt(id: string): void { const c = this.ensure(id); if (!c.halted) { c.halted = true; c.haltedAt = Date.now(); c.haltEnforcedAt = undefined; } }
  /** Drop all queued-but-undelivered steer notes (e.g. closing time cancelled
   *  before a busy agent's next hook boundary consumed the instruction). */
  clearSteers(id: string): void { const c = this.map.get(id); if (c) c.steerQueue.length = 0; }
  /** Clear pause + halt (lets a paused/halted agent run again). Keeps gates. */
  resume(id: string): void { const c = this.ensure(id); c.paused = false; c.halted = false; c.haltedAt = undefined; c.haltEnforcedAt = undefined; }

  // ─── Reads (used by HookServer) ────────────────────────────────────────────

  shouldHalt(id: string): boolean { return this.map.get(id)?.halted ?? false; }

  /** t-524 banner fix: a hook boundary stopped the agent for its halt (it took effect). */
  markHaltEnforced(id: string): void { const c = this.map.get(id); if (c?.halted) c.haltEnforcedAt = Date.now(); }

  /** When it was halted (null = not halted), and whether a hook enforced it. Read-only. */
  haltInfo(id: string): { haltedAt: number | null; enforced: boolean } {
    const c = this.map.get(id);
    return { haltedAt: c?.halted && c.haltedAt ? c.haltedAt : null, enforced: !!(c?.halted && c.haltEnforcedAt) };
  }
  isAutoDeliveryPaused(id: string): boolean {
    return this.map.get(id)?.autoDeliveryPaused ?? false;
  }

  /** Whether a tool call should be denied (paused agent, or this tool gated). */
  toolDecision(id: string, tool: string): { deny: boolean; reason?: string } {
    const c = this.map.get(id);
    if (!c) return { deny: false };
    if (c.paused) return { deny: true, reason: 'Paused by operator — resume from the floor to continue.' };
    if (tool && c.gatedTools.has(tool)) return { deny: true, reason: `Tool ${tool} is gated by the operator.` };
    return { deny: false };
  }

  /** Dequeue one pending steer note for delivery, or undefined. */
  takeSteer(id: string): string | undefined { return this.map.get(id)?.steerQueue.shift(); }

  /** t-524 banner: the queued steers, read WITHOUT delivering them (a copy). */
  peekSteers(id: string): string[] { return [...(this.map.get(id)?.steerQueue ?? [])]; }

  snapshot(id: string): AgentControlSnapshot {
    const c = this.map.get(id);
    return {
      paused: c?.paused ?? false,
      halted: c?.halted ?? false,
      autoDeliveryPaused: c?.autoDeliveryPaused ?? false,
      autoDeliveryPause: c?.autoDeliveryPaused ? (c.autoDeliveryPause ?? null) : null,
      gatedTools: c ? Array.from(c.gatedTools) : [],
      pendingSteers: c?.steerQueue.length ?? 0
    };
  }
}
