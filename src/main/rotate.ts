/**
 * t-2025: the `rotate` rung of the context-trigger escalation ladder (compact -> clear ->
 * rotate, src/shared/triggers.ts). Where `compact`/`clear` type a provider command into a
 * live terminal, `rotate` ends the agent's Claude Code process and starts a FRESH one — no
 * `--resume` — seeded with its own already-condensed `memory.md` so the work is not lost,
 * only the cache-read cost of re-priming a huge context on every turn.
 *
 * Deliberately mirrors `unstick.ts`'s `makeRestart` (god's UNSTICK restart rung): same stop
 * primitive (`forceStopPty`), same refusal set (no live terminal, an ephemeral worker, an
 * isolated worktree a stop would remove, no owning window), same "stop first, hand the
 * respawn to the owning renderer window" shape — restart RESUMES the session (recovery, not
 * cost reduction); rotate deliberately does NOT (cost reduction, not recovery). Policy — is
 * this agent due, is it on the pilot allowlist, is it mid an unbounded retry (t-2021), does
 * it have an unresolved condense failure (t-2025 decision #3) — lives in the caller
 * (src/main/index.ts's `attemptRotate`), not here: this module only knows how to stop a tree
 * and ask for a resume-less respawn, exactly like unstick.ts only knows how to ask for a
 * resuming one.
 */

/** Same shape as unstick.ts's `RestartWindow`/`RestartPorts` — duplicated rather than
 *  imported so this module has no dependency on the human-triggered UNSTICK feature; the two
 *  are siblings, not one built on the other. */
export interface RotateWindow { isDestroyed(): boolean; send(channel: string, payload: unknown): void }
export interface RotatePorts {
  ptyFor: (agentId: string) => string | undefined;
  isWorker: (ptyId: string) => boolean;
  hasWorktree: (ptyId: string) => boolean;
  ownerOf: (ptyId: string) => RotateWindow | null;
  forceStop: (ptyId: string) => Promise<{ ok: boolean; error?: string }>;
}

export type RotateFn = (agentId: string, seedText: string) => Promise<{ ok: boolean; error?: string }>;

export interface RotateGateInput {
  /** Is this agent id on HarnessConfig.rotatePilotAgentIds? */
  onPilot: boolean;
  /** Is a t-2021 unbounded Enter-retry currently in flight for this agent
   *  (WorkerWakeWatchdog.isRetryingUnsubmitted)? */
  retrying: boolean;
  /** Does this agent have an unresolved memory-condense failure
   *  (MemoryReflector.hasUnresolvedCondenseFailure)? */
  condenseFailed: boolean;
}
export type RotateGateResult =
  | { ok: true }
  | { ok: false; error: string; blockedReason?: 'condense-failure' };

/**
 * t-2025 (angela R1): the three safety checks BEFORE a rotation stops anything,
 * hoisted into a PURE predicate so the ORDER and each individual refusal are
 * behaviorally testable — a source-text pin on `attemptRotate` (src/main/index.ts)
 * can only prove a string like "rotatePilotAgentIds" appears somewhere; it cannot
 * prove the fail-closed check that string names still actually runs. Deleting any
 * one `if` below now fails a real test that calls `rotateGate` directly, not one
 * that greps attemptRotate's source.
 *
 * ORDER matters and is part of the contract: the pilot allowlist (fail-closed,
 * deny-by-default — god's decision §7.1) is checked FIRST, so an agent off the
 * pilot never reaches the other two checks at all; the in-flight t-2021 retry is
 * checked before the condense-failure check so rotation never spends time reading
 * MemoryReflector state for an agent it is about to defer on anyway.
 */
export function rotateGate(input: RotateGateInput): RotateGateResult {
  if (!input.onPilot) return { ok: false, error: 'not on the rotate pilot allowlist' };
  if (input.retrying) {
    return { ok: false, error: 'an unbounded Enter-retry (t-2021) is in flight for this agent; deferring' };
  }
  if (input.condenseFailed) {
    return {
      ok: false,
      error: 'memory.md has an unresolved condense failure; staying on compact',
      blockedReason: 'condense-failure'
    };
  }
  return { ok: true };
}

/** The mechanism, stop-then-signal. Refuses BEFORE any stop whatever would make the respawn
 *  impossible or the stop harmful — identical checks to `makeRestart`, because a stop is a
 *  stop regardless of what respawns after it. */
export function makeRotate(p: RotatePorts): RotateFn {
  return async (agentId, seedText) => {
    const ptyId = p.ptyFor(agentId);
    if (!ptyId) return { ok: false, error: 'it has no live terminal to rotate' };
    if (p.isWorker(ptyId)) return { ok: false, error: 'it is an ephemeral worker, which is never rotated' };
    if (p.hasWorktree(ptyId)) return { ok: false, error: 'its terminal runs in an isolated worktree that a stop would remove' };
    const owner = p.ownerOf(ptyId);
    if (!owner || owner.isDestroyed()) return { ok: false, error: 'no app window is open to respawn it' };
    const stopped = await p.forceStop(ptyId);
    if (!stopped.ok) return { ok: false, error: stopped.error ?? 'the stop failed' };
    try {
      if (owner.isDestroyed()) throw new Error('window closed');
      owner.send('agent:rotateSession', { ptyId, agentId, seedText });
    } catch {
      return { ok: false, error: 'it was stopped, but the app window went away before the respawn' };
    }
    return { ok: true };
  };
}
