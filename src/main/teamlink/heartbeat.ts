/**
 * t-916 TIP 3b — a second source of presence, for peers whose announces never arrive.
 *
 * WHAT IT IS FOR: two Windows machines paired with the Linux box and never saw each other. Their
 * announces LEFT — Mint logged 60,274 of them — and never arrived, which is inbound UDP being
 * dropped while TCP works. TIP 1 fixed presence for peers we can hear; this covers the peer we
 * cannot hear but CAN reach.
 *
 * THE RULE THAT MATTERS, and it is the one thing this module exists to get right: a heartbeat is
 * evidence of REACHABILITY, never of trust or of anything being authorised. It answers "is that
 * address still answering", and nothing else. It cannot pair, cannot grant, and cannot resurrect a
 * peer we unpaired — `shouldProbe` only ever returns peers the caller already trusts.
 *
 * WHY NOT SIMPLY PROBE EVERYONE EVERY TICK: a probe costs a TCP connect on both sides, and the
 * peers we can already hear need nothing. So the schedule is deliberately lazy — a peer heard
 * within the announce window is skipped entirely, and the rest are probed on a backoff that widens
 * while they stay silent. A machine that is off should cost us one connect a minute, not one every
 * five seconds.
 */

export interface HeartbeatPeer {
  team_id: string;
  /** Last time we heard ANYTHING from them: an announce, or a previous successful probe. */
  lastSeenMs?: number;
  /** Last time we tried a probe, successful or not. */
  lastProbeMs?: number;
  /** Consecutive failed probes; resets on any success. */
  failures?: number;
  /** A reachable address, or none learned yet. */
  hasAddress: boolean;
}

/** The announce beat; a peer heard inside it needs no probe at all. */
export const HEARTBEAT_FRESH_MS = 30_000;
/** First probe delay once a peer goes quiet. */
export const HEARTBEAT_BASE_MS = 30_000;
/** The widest the backoff ever gets — a peer that is simply off. */
export const HEARTBEAT_MAX_MS = 5 * 60_000;
/** One probe's own timeout. Matches the scan probe: same network, same expectations. */
export const HEARTBEAT_TIMEOUT_MS = 500;

/**
 * How long to wait before probing a peer again, given how many probes in a row have failed.
 *
 * Doubling, capped. The cap is what keeps a permanently-off machine from costing a connect every
 * half minute forever, and the doubling is what keeps a briefly-asleep laptop from waiting five
 * minutes before we notice it came back.
 */
export function heartbeatBackoffMs(failures: number): number {
  const n = Number.isFinite(failures) && failures > 0 ? Math.floor(failures) : 0;
  return Math.min(HEARTBEAT_BASE_MS * 2 ** n, HEARTBEAT_MAX_MS);
}

/**
 * Which paired peers to probe right now.
 *
 * Deliberately NOT "everyone on a timer": a peer we heard from inside the announce window is
 * skipped, because we already have the answer a probe would buy and asking again is pure cost on
 * both machines.
 */
export function shouldProbe(peers: readonly HeartbeatPeer[], now: number): string[] {
  const due: string[] = [];
  for (const peer of peers) {
    if (!peer.hasAddress) continue;                       // nothing to probe yet
    const heard = peer.lastSeenMs ?? 0;
    if (now - heard < HEARTBEAT_FRESH_MS) continue;       // multicast already answered this
    const since = now - (peer.lastProbeMs ?? 0);
    if (since < heartbeatBackoffMs(peer.failures ?? 0)) continue;
    due.push(peer.team_id);
  }
  return due;
}

export interface HeartbeatOutcome {
  /** The presence timestamp to record, or null when the probe failed. */
  seenAt: number | null;
  failures: number;
  lastProbeMs: number;
}

/**
 * Fold one probe result into a peer's state.
 *
 * A SUCCESS IS PRESENCE. That is the whole point: it feeds the same freshness the UI already reads
 * from announces, so a peer reachable only over TCP stops reading as "disconnected" — the symptom
 * the operator reported and that no firewall rule was going to fix.
 */
export function applyProbe(previous: HeartbeatPeer, ok: boolean, now: number): HeartbeatOutcome {
  return ok
    ? { seenAt: now, failures: 0, lastProbeMs: now }
    : { seenAt: null, failures: (previous.failures ?? 0) + 1, lastProbeMs: now };
}
