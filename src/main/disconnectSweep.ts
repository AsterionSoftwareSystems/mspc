// t-545 (Jim's t-542 investigation): the boot sweep's rule, pure so a test can drive it.
// At startup no agent owns a PTY yet, so every non-god, non-archived entry is PTY-less.
// It used to be ARCHIVED, which made every restart look like the agents were gone. It is
// now marked DISCONNECTED: the guards the sweep exists for still hold (the breaker never
// steers it, broadcasts skip it; a closing-time note still reaches its inbox), but the agent stays on the floor
// until the team restore reconnects it (ensureAgent clears the mark).

export interface SweepAgent {
  archived?: boolean;
  disconnected?: boolean;
}

export interface SweepDeps {
  registry: () => { godId: string | null; agents: Record<string, SweepAgent | undefined> };
  hasLivePty: (id: string) => boolean;
  /** hive.markDisconnected: one registry write for the whole set. */
  markDisconnected: (ids: string[]) => void;
  log: (line: string) => void;
}

export function disconnectSummary(n: number): string {
  return `${n} agent${n === 1 ? '' : 's'} disconnected after restart; the team restore will reconnect those with an open terminal`;
}

/** Marks the PTY-less agents disconnected: never god, never one the user archived, never
 *  one with a live PTY. One mark call and ONE summary line for the whole set, not a line
 *  per agent. Returns the ids it marked. Archives nothing and deletes nothing. */
export function sweepDisconnectedAtBoot(d: SweepDeps): string[] {
  const reg = d.registry();
  const ids: string[] = [];
  for (const [id, a] of Object.entries(reg.agents)) {
    if (!a || a.archived) continue; // the user's archive stays exactly as it is
    if (id === reg.godId) continue; // god is never touched
    if (d.hasLivePty(id)) continue; // genuinely active
    ids.push(id);
  }
  if (ids.length === 0) return ids;
  d.markDisconnected(ids);
  d.log(disconnectSummary(ids.length));
  return ids;
}
