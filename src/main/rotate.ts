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
