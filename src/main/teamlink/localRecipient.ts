/**
 * t-916 2g (Ryan's H2) — turning the `<agent>` half of a team address into a real local id.
 *
 * MEASURED by Ryan with a real floor: `michael@<team>` was delivered to the literal id `michael`,
 * which is not an agent on any floor — the orchestrator seat's id is the god id, and "Michael" is
 * only its display NAME. The send ACKed, `delivered` came back empty, and the floor produced two
 * undeliverable notices. So the sender was told it worked and the recipient never heard anything:
 * the worst of the two failure modes, because nothing looks wrong.
 *
 * `michael` is reserved by the address form itself (`michael@<team_id>` is what the peer card
 * prints and what the core's own regex recognises), so it is accepted whatever the operator has
 * renamed their orchestrator to. The CONFIGURED name is accepted as well, because someone who
 * renamed the seat to "Dwight" will reasonably write `dwight@<team>`.
 *
 * A bare name that matches several agents is refused rather than guessed: archived agents keep
 * their directories, so a guess can land on a seat nobody reads — and this path has no human in
 * front of it to notice.
 */

export interface LocalAgents {
  [id: string]: { archived?: boolean } | undefined;
}

export type RecipientResolution =
  | { ok: true; id: string }
  | { ok: false; reason: string };

/** Strip a trailing `-suffix` the way hive ids carry one (`oscar-mtwysxdo` -> `oscar`). */
function bare(id: string): string {
  const cut = id.lastIndexOf('-');
  return cut > 0 ? id.slice(0, cut) : id;
}

const RESERVED_ORCHESTRATOR = 'michael';

export function resolveLocalRecipient(
  token: string,
  floor: { agents: LocalAgents; godId: string; godName?: string }
): RecipientResolution {
  const want = String(token ?? '').trim();
  if (!want) return { ok: false, reason: 'the address has no agent before the @' };

  const active = (id: string) => !!floor.agents[id] && floor.agents[id]?.archived !== true;

  // 1. An exact, live id always wins — nothing should be able to redirect it.
  if (active(want)) return { ok: true, id: want };

  // 2. The orchestrator seat, by its reserved protocol name or by whatever it was renamed to.
  const lower = want.toLowerCase();
  const godName = (floor.godName ?? '').trim().toLowerCase();
  if (lower === RESERVED_ORCHESTRATOR || (godName && lower === godName)) {
    return floor.godId
      ? { ok: true, id: floor.godId }
      : { ok: false, reason: 'this floor has no orchestrator to deliver to' };
  }

  // 3. A bare name, only when exactly one LIVE agent answers to it.
  const matches = Object.keys(floor.agents).filter((id) => active(id) && bare(id).toLowerCase() === lower);
  if (matches.length === 1) return { ok: true, id: matches[0] };
  if (matches.length > 1) {
    return { ok: false, reason: `"${want}" matches more than one agent here, so it was not guessed` };
  }
  return { ok: false, reason: `no agent "${want}" on that floor` };
}
