/**
 * t-692: what to tell a sender whose recipient id is not on the floor.
 *
 * The bounce path had one gap and one lie. The gap: an id with no `agents/<id>/inbox` was logged as
 * a drop and bounced TO GOD, so the SENDER never learned its message went nowhere — every rebound
 * cost god a manual re-send (three in one day: kelly, breaker, angela). The lie: that branch set a
 * variable named `senderNotified` while notifying only god, so the code asserted the opposite of
 * what it did, which is why the gap survived being read.
 *
 * Dwight's reframing (t-692, 2026-09-18) is what shapes the rule below: a bare name is not
 * INCOMPLETE, it is AMBIGUOUS. `hive/agents/` holds several directories per person, so guessing a
 * suffix can hit an ARCHIVED agent and the message is lost SILENTLY — worse than the rebound it
 * would be fixing. Measured on this floor (2026-09-26): 22 directories, 20 registry entries, and
 * five bare names map to more than one directory — `andy` to FIVE, plus `angela`, `jim`, `kevin`
 * and `oscar` to two each. In every one of those five, exactly ONE is active.
 *
 * Hence: suggest ONLY when exactly one ACTIVE agent answers to the name. A suggestion drawn from
 * the directory listing (or from the registry including archived entries) would be free to name a
 * dead inbox, which is the trap. Zero candidates or two say "I will not guess" — the sender is
 * still told the delivery failed, just without a name attached.
 */

/** Everything before the first `-`: the part a person types when they mean "Oscar". An id with no
 *  dash is its own bare name, so a plain `god` still compares correctly. */
export function bareName(id: string): string {
  const cut = id.indexOf('-');
  return cut === -1 ? id : id.slice(0, cut);
}

/** The registry shape this needs: ids mapped to whether they are off the floor. */
export interface RecipientAgents {
  [id: string]: { archived?: boolean } | undefined;
}

/**
 * The one ACTIVE id an undeliverable recipient token probably meant, or `undefined` when there is
 * no single unambiguous candidate.
 *
 * The token itself is never suggested: this runs only after delivery to it already failed, so
 * echoing it back would be advice to retry exactly what did not work.
 */
export function suggestActiveId(token: string, agents: RecipientAgents): string | undefined {
  const want = bareName(token.trim());
  if (!want) return undefined;
  const active: string[] = [];
  for (const [id, a] of Object.entries(agents)) {
    if (!a || a.archived) continue;        // archived is exactly what must never be suggested
    if (id === token) continue;            // it already failed; do not send them back to it
    if (bareName(id) === want) active.push(id);
  }
  return active.length === 1 ? active[0] : undefined;
}

/** The body of the sender's bounce for an id that is not on the floor. The suggestion is a
 *  question, never an instruction: the router is guessing from a name, and saying "did you mean"
 *  keeps the decision with the sender. */
export function noSuchAgentBody(token: string, suggestion: string | undefined, originalBody: string): string {
  const head = `Your message was NOT delivered: there is no agent "${token}" on this floor, so nothing received it.`;
  const hint = suggestion
    ? `\n\nDid you mean "${suggestion}"? That is the only ACTIVE agent answering to that name right now. Several directories can share a bare name (archived agents keep theirs), so a bare name or a guessed suffix can land on an agent that is off the floor — which loses the message silently. Send to the full id.`
    : `\n\nNo single active agent answers to that name, so I am not guessing one. Check the id against the live roster (registry.json / the agents list) and re-send to the full id.`;
  return `${head}${hint}\n\n--- original body ---\n${originalBody}`;
}
