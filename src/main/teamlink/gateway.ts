/**
 * t-629c Phase 1 — pairing exchange over TCP 53318 (D5, D14: "server half only; no envelopes
 * yet"). This is NOT the §0.7 message gateway (that ships in Phase 2 alongside team/inbox); it
 * only carries the signed pairing record exchange, and it never pins a peer as trusted by
 * itself. Trust pinning happens in teams.json ONLY after the operator explicitly confirms both
 * fingerprints on both screens (D5's both-screen ritual) — that confirmation is a UI/IPC action
 * outside this module, deliberately: a network module must never be the thing that decides who
 * to trust.
 */

import { createServer, connect, type Server, type Socket } from 'node:net';
import { fingerprintOf, verifyCanonical } from './teamlink';

/** RECEIVE is size-capped (D6's pipeline precedent, applied here even though the full §0.7
 *  pipeline doesn't exist until Phase 2) — a pairing record is a few hundred bytes; anything
 *  approaching this is malformed or hostile, either way refused. */
export const MAX_FRAME_BYTES = 64 * 1024;

export interface PairingRecord {
  team_id: string;
  team_name?: string;
  host_name: string;
  mspc_version: string;
  team_protocol: number;
  capabilities: string[];
  role: 'normal' | 'orchestrator';
  pubkey: string;
  fingerprint: string;
  sig: string;
}

export type UnsignedPairingRecord = Omit<PairingRecord, 'sig'>;

/** Deterministic (sorted keys, no whitespace) so both sides sign/verify the identical bytes. */
export function canonicalizeForSig(record: UnsignedPairingRecord): string {
  return JSON.stringify(record, Object.keys(record).sort());
}

export function signPairingRecord(sign: (canonical: string) => string, record: UnsignedPairingRecord): PairingRecord {
  return { ...record, sig: sign(canonicalizeForSig(record)) };
}

/** Fail-closed (D5): the claimed fingerprint must actually match the claimed key, AND the
 *  signature must verify against that same key — either check alone is not enough (a record
 *  could carry someone else's fingerprint string next to its own key). */
export function verifyPairingRecord(record: PairingRecord): boolean {
  if (fingerprintOf(record.pubkey) !== record.fingerprint) return false;
  const { sig, ...rest } = record;
  return verifyCanonical(record.pubkey, canonicalizeForSig(rest), sig);
}

export interface PairingServerDeps {
  port: number;
  bindHost?: string;
  buildOwnRecord: () => UnsignedPairingRecord;
  sign: (canonical: string) => string;
  /** A verified candidate record, surfaced for the operator's both-screens confirmation —
   *  NEVER auto-trusted (D5: "no auto-accept, ever"). */
  onCandidate: (record: PairingRecord, remoteAddress: string) => void;
}

/** Newline-delimited JSON, one record per connection: the client sends its signed record, the
 *  server replies with its own signed record, then both sides close. Anything malformed,
 *  oversize, or badly signed gets the socket destroyed with no reply — refuse, don't explain
 *  (a pairing attempt that fails should not learn WHY it failed over the wire). */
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
      let record: PairingRecord;
      try { record = JSON.parse(line); } catch { finish(); return; }
      if (!record || typeof record !== 'object' || !verifyPairingRecord(record)) { finish(); return; }
      done = true;
      deps.onCandidate(record, socket.remoteAddress ?? '');
      const reply = signPairingRecord(deps.sign, deps.buildOwnRecord());
      socket.end(JSON.stringify(reply) + '\n');
    });
    socket.on('error', () => { /* a dropped/reset connection mid-pairing is not an app error */ });
  });
  server.on('error', (e) => console.error('[teamlink] pairing server error:', e));
  server.listen(deps.port, deps.bindHost);
  return { server, close: () => server.close() };
}

/** Client half of one pairing attempt: connect, send our signed record, read the peer's signed
 *  reply, verify it, and hand it back — again, never pinning trust by itself. */
export function requestPairing(
  host: string,
  port: number,
  own: PairingRecord
): Promise<PairingRecord> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, host, () => {
      socket.end(JSON.stringify(own) + '\n');
    });
    let buf = '';
    socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error('pairing request timed out')); });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { socket.destroy(); reject(new Error('pairing reply oversize')); }
    });
    socket.on('end', () => {
      const line = buf.split('\n')[0] ?? '';
      let record: PairingRecord;
      try { record = JSON.parse(line); } catch { reject(new Error('pairing reply malformed')); return; }
      if (!record || typeof record !== 'object' || !verifyPairingRecord(record)) {
        reject(new Error('pairing reply failed verification'));
        return;
      }
      resolve(record);
    });
    socket.on('error', reject);
  });
}
