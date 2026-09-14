/**
 * t-392c: 'hive:degraded' had no listener, so an agent running degraded (its hook bridge not
 * installed, its proxy not bound, or every hook event arriving 'Unknown') was invisible on the
 * floor with notifications off. The floor now keeps that state on the agent, as a badge on its
 * card, until a readable hook event from the same agent proves its bridge works again.
 */
export interface Degraded {
  reason: string;
  message: string;
}

/** The degraded state a hive:degraded payload puts on an agent, or undefined for a malformed one. */
export function degradedFromPayload(p: unknown): { agentId: string; degraded: Degraded } | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const { agentId, reason, message } = p as Record<string, unknown>;
  if (typeof agentId !== 'string' || !agentId || typeof message !== 'string' || !message) return undefined;
  return { agentId, degraded: { reason: typeof reason === 'string' ? reason : '', message } };
}

/** True when a hook event proves the agent's bridge reads its CLI again. A missing event name is what a
 *  deaf bridge sends, and the main process names it 'Unknown'. */
export function clearsDegraded(event: string | undefined): boolean {
  return typeof event === 'string' && event !== '' && event !== 'Unknown';
}
