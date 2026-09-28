/**
 * t-921 — the decisions the presence beat makes, out of `index.ts` so they can be driven directly.
 *
 * WHAT THE BEAT IS FOR: two Windows machines paired with the Linux box and never saw each other.
 * Their announces LEFT (Mint logged 60,274 of them) and never arrived — inbound UDP dropped while
 * TCP works. `scanPlan` decides WHERE to look, `probe` opens the sockets and `heartbeat` decides
 * WHEN to ask again; what was missing is the part that turns an answer into a peer.
 *
 * THE RULE RYAN MEASURED IN LOCALSEND (t-917), and it is the reason this module exists rather than
 * a `probeAll` call site: **an open TCP port is not a peer.** LocalSend requires a decoded protocol
 * response before believing a host, because "an unrelated open TCP port is insufficient". So the
 * cheap connect only NOMINATES a host, and nothing becomes a candidate — and no paired peer is
 * marked present — until a signed handshake comes back and says who answered. That is also why the
 * heartbeat asks for a handshake instead of a bare connect: after a DHCP shuffle the address a peer
 * used can be answered by a printer, and "something is listening" would read as "they are back".
 *
 * DISCOVERY IS STILL NOT AUTHORIZATION. A verified handshake makes a CANDIDATE, exactly as a
 * multicast announce does, and the operator still pairs it. Nothing here grants anything, and the
 * handshake itself discloses only what the announce already does (team_id, pubkey, fingerprint,
 * codename, os, port).
 */

import type { Announce } from './discovery';
import type { PairingHandshake } from './gateway';

/** How often the beat runs. Short enough that a peer that changed IP is back inside the announce
 *  window the UI ages against, long enough that a paired-but-off machine costs little. */
export const PRESENCE_BEAT_MS = 15_000;

/**
 * How long after the layer starts the FIRST beat runs.
 *
 * Not zero, and not the full beat either. Knocking on 254 doors in the same tick the layer came up
 * is worse than waiting a moment: the sockets are not all listening yet, and an announce that
 * arrives inside this window makes the peer it belongs to free to find. Short enough that someone
 * who opened the app to look for another machine is not watching an empty list for long.
 */
export const FIRST_BEAT_DELAY_MS = 2_000;

/** How often the /24 sweep runs. The sweep is 254 connects per interface; the heartbeat above is
 *  one per peer. They are deliberately different costs on deliberately different clocks. */
export const SWEEP_INTERVAL_MS = 5 * 60_000;

/** One handshake's own budget. `requestHandshake` defaults to 10s, which is fine for an operator
 *  who clicked Pair and far too long for a sweep: a host that accepts TCP and then says nothing
 *  would hold the beat open. */
export const HANDSHAKE_TIMEOUT_MS = 2_000;

/** Handshakes in flight at once. Far below the connect concurrency: a handshake costs the far side
 *  a signature, and the hosts that reach this point already answered a connect. */
export const HANDSHAKE_CONCURRENCY = 8;

/**
 * A candidate found by sweeping has NOT told us its protocol version: the handshake does not
 * carry one. Zero records that absence rather than guessing 1 — nothing reads a candidate's
 * `team_protocol` today, and if something starts to, it must not read an invented version.
 */
export const PROTOCOL_UNDISCLOSED = 0;

/** Is the /24 sweep due? `null` means "never swept in this layer", which is due immediately. */
export function sweepDue(lastSweepMs: number | null, now: number, intervalMs = SWEEP_INTERVAL_MS): boolean {
  if (lastSweepMs === null) return true;
  return now - lastSweepMs >= intervalMs;
}

export interface PeerAddress { host: string; port: number; ts?: number }

/**
 * The address to knock on for a paired peer: the one learned most recently.
 *
 * A peer that moved has both addresses on its record, and the old one may still answer as
 * something else entirely — so recency is the tie-break, not array order.
 */
export function peerProbeTarget(peer: { addresses?: readonly PeerAddress[] } | undefined): PeerAddress | null {
  const usable = (peer?.addresses ?? []).filter((a) => !!a && typeof a.host === 'string' && a.host.trim() !== ''
    && Number.isInteger(a.port) && a.port > 0);
  if (usable.length === 0) return null;
  return usable.reduce((best, a) => ((a.ts ?? 0) >= (best.ts ?? 0) ? a : best));
}

export type CandidateVerdict =
  | { ok: true; announce: Announce }
  | { ok: false; reason: 'self' | 'incomplete' | 'anonymous' };

/**
 * Turn a VERIFIED handshake reply into the announce-shaped candidate the discovery path already
 * knows how to handle. The signature was checked by `requestHandshake`; what is checked here is
 * whether the reply says enough to show a human.
 *
 * `anonymous` is a refusal and not a placeholder on purpose: a build old enough to answer without
 * a codename or an os (0.4.653) would otherwise be listed under a name this machine made up, and
 * the pairing dialog prints both verbatim. Those peers are still reachable by multicast and by
 * Pair-by-address, which is where a name the operator can check comes from.
 */
export function candidateFromHandshake(args: {
  reply: PairingHandshake; host: string; port: number; selfTeamId: string;
}): CandidateVerdict {
  const { reply, host, port, selfTeamId } = args;
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  if (!text(reply?.team_id) || !text(reply?.fingerprint) || !text(reply?.pubkey)) return { ok: false, reason: 'incomplete' };
  // Our own gateway answers on every interface we listen on, and a sweep of our own subnet can
  // reach us by an address `planScan` did not know was ours (an alias, a second NIC on the same
  // wire). Listing ourselves as a candidate to pair with is the one result that is never useful.
  if (text(reply.team_id) === text(selfTeamId)) return { ok: false, reason: 'self' };
  const codename = text(reply.codename);
  if (!codename || (reply.os !== 'win' && reply.os !== 'linux')) return { ok: false, reason: 'anonymous' };
  return {
    ok: true,
    announce: {
      v: 1, app: 'mspc-teams',
      team_id: text(reply.team_id),
      codename,
      os: reply.os,
      fingerprint: text(reply.fingerprint),
      // The port the peer says to call back on, else the one that just answered us.
      port: Number.isInteger(reply.port) && (reply.port as number) > 0 ? (reply.port as number) : port,
      team_protocol: PROTOCOL_UNDISCLOSED
    }
  };
}

export type PinnedVerdict = { ok: true } | { ok: false; reason: 'unpinned' | 'team' | 'fingerprint' | 'key' };

/**
 * t-921 R1 (Ryan's H1) — does a VERIFIED handshake reply belong to the peer we PINNED?
 *
 * MEASURED by Ryan, and the gap is subtle enough to be worth stating in full: `gateway.ts` verifies
 * that whoever signed the reply owns the key INSIDE that reply. That is deliberate and it is all a
 * stranger's handshake can prove — but it says nothing about the key being the one the operator
 * pinned at pairing time. Two real Ed25519 keypairs, sign with the second, keep the first's
 * `team_id`, and the heartbeat recorded the pinned peer as present, broadcast it, and reset its
 * failure count. The sweep already refused the same bytes, because it goes through
 * `pinnedIdentityConflict`; the heartbeat compared the NAME only.
 *
 * Presence is a claim about a peer we trust, so it takes the pinned KEY and not just the pinned
 * name. `unpinned` is its own refusal rather than an error: a peer we no longer trust cannot be
 * resurrected by anything that answers at its old address.
 */
export function replyIsPinnedPeer(
  reply: { team_id?: unknown; fingerprint?: unknown; pubkey?: unknown } | null | undefined,
  pinned: { team_id?: string; fingerprint?: string; pubkey?: string } | undefined,
  expectedTeamId: string
): PinnedVerdict {
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  if (!pinned || !text(pinned.fingerprint) || !text(pinned.pubkey)) return { ok: false, reason: 'unpinned' };
  if (!text(reply?.team_id) || text(reply?.team_id) !== text(expectedTeamId)) return { ok: false, reason: 'team' };
  if (text(reply?.fingerprint) !== text(pinned.fingerprint)) return { ok: false, reason: 'fingerprint' };
  if (text(reply?.pubkey) !== text(pinned.pubkey)) return { ok: false, reason: 'key' };
  return { ok: true };
}

/**
 * Is this refusal a SPOOF worth naming, or an ordinary "that address moved on"?
 *
 * Someone else's team answering at the address a peer used is the printer-on-the-old-IP case: a
 * failed probe, not news. The SAME team_id signed with another key is the one that deserves the
 * conflict row the multicast path already writes — logging both the same way would bury it.
 */
export function isIdentityConflict(reason: string): boolean {
  return reason === 'fingerprint' || reason === 'key';
}
