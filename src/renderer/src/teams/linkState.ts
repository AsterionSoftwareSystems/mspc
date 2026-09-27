/**
 * t-890 — what a peer row's indicator is actually allowed to claim.
 *
 * THE DEFECT THIS EXISTS FOR, confirmed live by god against a real pair of machines: discovery was
 * perfect (an announce every 30s, no gaps), pairing was good, both on the same subnet — and every
 * message still failed with an unknown-recipient error. The local `teams.peerComm` toggle was
 * false. With it off, `index.ts` never registers the routing extension at all
 * (`registerTeamRoutingExtension(hive, peerComm && remoteTaskOut && !emergencyStop, …)`), so core
 * falls through its ordinary unknown-recipient path and the real reason is never spoken.
 *
 * Meanwhile the sidebar's dot was GREEN, because it was computed from one thing only:
 *
 *     const online = !!p.last_seen && Date.now() - p.last_seen < PEER_OFFLINE_AFTER_MS;
 *
 * That is announce freshness — "I can hear them" — and the human reads it as "we are talking".
 * Those are different questions, and on the measured machines they had different answers. Nothing
 * here makes the link work; it makes the indicator stop overclaiming, and names the one switch
 * that is actually in the way.
 *
 * PRECEDENCE is not a preference, it is the order the code refuses in. Each step cites the site
 * that enforces it, because a plausible-looking reordering would print a reason that is not the
 * one blocking:
 *   1. `emergencyStop`   the outbound status publisher returns early on it, and the
 *                        `registerTeamRoutingExtension` call refuses to register with it set.
 *   2. `peerComm`        the inbound-message guard, the status publisher and the envelope
 *                        acceptor in `index.ts` each require it, so with it off nothing moves in
 *                        either direction.
 *   3. orchestrationConsent  `resolvePeer` (the `registerTeamRoutingExtension` argument in
 *                        `index.ts`) only matches a peer that has it, so without it the lookup
 *                        returns null and the caller sees the SAME unknown-recipient message as
 *                        case 2. Two causes, one symptom: that is precisely why the indicator has
 *                        to tell them apart.
 *   4. announce freshness — the only thing the old dot measured, now last rather than only.
 *
 * `online` is returned ALONGSIDE the state rather than folded into it: a peer can be both
 * comm-blocked and out of earshot, and collapsing those loses the half the operator cannot fix.
 */

/** Renderer-side copy of main's `OFFLINE_AFTER_MS` (3 missed 30s announce beats). Duplicated, not
 *  imported, for the process-boundary reason `teamsFormat.ts` and `isOpenAsk` are duplicated —
 *  main cannot import a renderer module. `test/t890-link-state.test.cjs` pins the two together so
 *  a change to either side is loud rather than silent. */
export const PEER_OFFLINE_AFTER_MS = 90_000;

/** The local, machine-wide switches. Every one is already in the renderer's config store — this
 *  module invents no new IPC, it reads what the Settings panel has always had. */
export interface LinkGates {
  peerComm: boolean;
  emergencyStop: boolean;
}

export interface LinkPeer {
  last_seen?: number;
  orchestrationConsent: boolean;
}

export type LinkState =
  | 'talking'          // nothing in the way and heard recently
  | 'emergency-stop'   // local kill switch
  | 'comm-off'         // local peerComm — the measured root cause
  | 'no-consent'       // this peer may not be orchestrated: resolvePeer cannot see it
  | 'silent';          // allowed, but not heard within the offline window

export interface LinkVerdict {
  state: LinkState;
  /** Who has to act. `local` = a switch on THIS machine, and that is the actionable case. */
  blocking: 'local' | 'peer' | 'network' | null;
  /** Announce freshness on its own — what the old dot measured, kept and no longer conflated. */
  online: boolean;
}

export function peerLinkState(
  peer: LinkPeer,
  gates: LinkGates,
  now: number,
  offlineAfterMs: number = PEER_OFFLINE_AFTER_MS
): LinkVerdict {
  const online = typeof peer.last_seen === 'number' && now - peer.last_seen < offlineAfterMs;
  if (gates.emergencyStop) return { state: 'emergency-stop', blocking: 'local', online };
  if (!gates.peerComm) return { state: 'comm-off', blocking: 'local', online };
  if (!peer.orchestrationConsent) return { state: 'no-consent', blocking: 'peer', online };
  if (!online) return { state: 'silent', blocking: 'network', online };
  return { state: 'talking', blocking: null, online };
}

/** The copy key for a state. Split out so the mapping is pinnable without rendering anything. */
export function linkStateKey(state: LinkState): string {
  switch (state) {
    case 'talking': return 'teams.linkTalking';
    case 'emergency-stop': return 'teams.linkEmergencyStop';
    case 'comm-off': return 'teams.linkCommOff';
    case 'no-consent': return 'teams.linkNoConsent';
    case 'silent': return 'teams.linkSilent';
  }
}

/** Indicator colour. Only a link with nothing in the way earns green — the whole point is that a
 *  peer we can HEAR but cannot TALK to must not look the same as a working one. */
export function linkStateColor(state: LinkState): string {
  if (state === 'talking') return 'var(--cth-status-success, #4caf50)';
  if (state === 'silent') return 'var(--cth-ink-400)';
  return 'var(--cth-status-warning, #e0a030)';
}
