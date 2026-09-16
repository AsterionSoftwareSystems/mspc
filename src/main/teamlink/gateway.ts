/**
 * t-629c Phase 1 — pairing handshake over TCP 53318 (D5, D14: "server half only; no envelopes
 * yet"). This is NOT the §0.7 message gateway (that ships in Phase 2 alongside team/inbox); it
 * only proves key ownership, and it never pins a peer as trusted by itself.
 *
 * angela's t-629c review (R1): an earlier draft of this file replied to ANY self-consistent
 * incoming record with our full post-trust identity (team_name, host_name, mspc_version,
 * capabilities, role) — the exact disclosure F11/the naming Addendum §1 deliberately keeps out
 * of the pre-trust announce. Presenting a validly self-signed keypair proves nothing but "this
 * caller owns SOME key"; it is not an operator confirmation, so it must never unlock that
 * disclosure. This file therefore carries ONLY the handshake — team_id, pubkey, fingerprint,
 * nothing the multicast announce doesn't already broadcast — so a random prober learns nothing
 * new by connecting.
 *
 * Deliberately NOT built here: how the full post-trust record is exchanged once BOTH operators
 * confirm the same fingerprint pair (D5's both-screen ritual). That depends on real per-peer
 * confirmation state that only exists once the UI does — t-651 designs and wires it together
 * with that state, rather than this card inventing a second wire message now and hoping the
 * UI's actual consent model fits it later.
 */

import { createServer, connect, type Server, type Socket } from 'node:net';
import { fingerprintOf, verifyCanonical } from './teamlink';

/** RECEIVE is size-capped (D6's pipeline precedent, applied here even though the full §0.7
 *  pipeline doesn't exist until Phase 2) — a handshake is a few hundred bytes; anything
 *  approaching this is malformed or hostile, either way refused. */
export const MAX_FRAME_BYTES = 64 * 1024;

export interface PairingHandshake {
  team_id: string;
  pubkey: string;
  fingerprint: string;
  sig: string;
}

export type UnsignedHandshake = Omit<PairingHandshake, 'sig'>;

/** Deterministic (sorted keys, no whitespace) so both sides sign/verify the identical bytes. */
export function canonicalizeForSig(unsigned: UnsignedHandshake): string {
  return JSON.stringify(unsigned, Object.keys(unsigned).sort());
}

export function signHandshake(sign: (canonical: string) => string, unsigned: UnsignedHandshake): PairingHandshake {
  return { ...unsigned, sig: sign(canonicalizeForSig(unsigned)) };
}

/** Fail-closed (D5): the claimed fingerprint must actually match the claimed key, AND the
 *  signature must verify against that same key. Neither check alone is enough — a FRESH,
 *  validly self-signed message can still carry someone ELSE's fingerprint string next to the
 *  sender's own key (angela's R2); only the fingerprint/pubkey cross-check catches that one. */
export function verifyHandshake(msg: PairingHandshake): boolean {
  if (fingerprintOf(msg.pubkey) !== msg.fingerprint) return false;
  const { sig, ...rest } = msg;
  return verifyCanonical(msg.pubkey, canonicalizeForSig(rest), sig);
}

export interface PairingServerDeps {
  port: number;
  bindHost?: string;
  buildOwnHandshake: () => UnsignedHandshake;
  sign: (canonical: string) => string;
  /** A verified handshake, surfaced for the operator's both-screens confirmation — NEVER
   *  auto-trusted (D5: "no auto-accept, ever") and never answered with anything beyond another
   *  handshake. */
  onCandidate: (handshake: PairingHandshake, remoteAddress: string) => void;
}

/** Newline-delimited JSON, one handshake per connection: the client sends its signed handshake,
 *  the server replies with its own signed handshake, then both sides close. Anything malformed,
 *  oversize, or badly signed gets the socket destroyed with no reply — refuse, don't explain (a
 *  handshake that fails should not learn WHY it failed over the wire). */
export function startPairingServer(deps: PairingServerDeps): { server: Server; close(): void } {
  const server = createServer((socket: Socket) => {
    let buf = '';
    let done = false;
    const finish = () => { if (!done) { done = true; socket.destroy(); } };
    socket.setTimeout(10_000, finish);
    socket.on('data', (chunk) => {
      if (done) return;
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { finish(); return; }
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const line = buf.slice(0, nl);
      let handshake: PairingHandshake;
      try { handshake = JSON.parse(line); } catch { finish(); return; }
      if (!handshake || typeof handshake !== 'object' || !verifyHandshake(handshake)) { finish(); return; }
      done = true;
      deps.onCandidate(handshake, socket.remoteAddress ?? '');
      const reply = signHandshake(deps.sign, deps.buildOwnHandshake());
      socket.end(JSON.stringify(reply) + '\n');
    });
    socket.on('error', () => { /* a dropped/reset connection mid-handshake is not an app error */ });
  });
  server.on('error', (e) => console.error('[teamlink] pairing server error:', e));
  server.listen(deps.port, deps.bindHost);
  return { server, close: () => server.close() };
}

/** Client half of the handshake: connect, send our signed handshake, read the peer's signed
 *  reply, verify it, and hand it back. Discloses and learns nothing beyond team_id/pubkey/
 *  fingerprint on either side — the same information both parties already had from discovery. */
export function requestHandshake(host: string, port: number, own: PairingHandshake): Promise<PairingHandshake> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, host, () => {
      socket.end(JSON.stringify(own) + '\n');
    });
    let buf = '';
    socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error('handshake request timed out')); });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { socket.destroy(); reject(new Error('handshake reply oversize')); }
    });
    socket.on('end', () => {
      const line = buf.split('\n')[0] ?? '';
      let handshake: PairingHandshake;
      try { handshake = JSON.parse(line); } catch { reject(new Error('handshake reply malformed')); return; }
      if (!handshake || typeof handshake !== 'object' || !verifyHandshake(handshake)) {
        reject(new Error('handshake reply failed verification'));
        return;
      }
      resolve(handshake);
    });
    socket.on('error', reject);
  });
}
