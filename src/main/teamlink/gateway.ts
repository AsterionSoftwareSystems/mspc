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
 * t-651 adds the second message this file's own comment deferred: PairingConfirm. The rule that
 * kept R1 closed carries over unchanged — a side only ever SENDS its own post-trust disclosure
 * after ITS OWN operator has clicked Confirm (pairing.ts's `confirmedByMe`), never in reaction to
 * what a peer claims. Receiving a peer's disclosure does not pin them as trusted by itself either
 * (pairing.ts holds it until the local operator also confirms) — this file only carries bytes; it
 * never decides trust.
 */

import { createServer, connect, type Server, type Socket } from 'node:net';
import { fingerprintOf, verifyCanonical } from './teamlink';
import { mintRoleConfirmation, roleProofRefusalNote, verifyRoleConfirmation } from './roleProof';
import { verifyEnvelope, type TeamEnvelope } from './envelope';
import type { OsFamily } from './discovery';

/** RECEIVE is size-capped (D6's pipeline precedent, applied here even though the full §0.7
 *  pipeline doesn't exist until Phase 2) — a handshake is a few hundred bytes; anything
 *  approaching this is malformed or hostile, either way refused. */
export const MAX_FRAME_BYTES = 64 * 1024;

export interface PairingHandshake {
  team_id: string;
  pubkey: string;
  fingerprint: string;
  /** All three are already public in the multicast announce. Signing them here fixes inbound-only
   * naming and non-default callback ports without widening pre-trust disclosure. Optional keeps
   * a rolling upgrade compatible with 0.4.653 peers. */
  codename?: string;
  os?: OsFamily;
  port?: number;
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
 *  sender's own key (angela's R2); only the fingerprint/pubkey cross-check catches that one.
 *
 *  angela's t-651 R1: a structurally-valid-but-incomplete frame (`{}`, `{"kind":"confirm"}`) is
 *  neither a parse failure nor a bad signature — it sails between both existing guards straight
 *  into `fingerprintOf(undefined)`, which throws (`pem.replace` on `undefined`) OUTSIDE any
 *  try/catch and crashes the whole process. The type guard below is the actual fail-closed gate:
 *  anything not shaped like a real handshake returns false here, before fingerprintOf ever runs. */
export function verifyHandshake(msg: PairingHandshake): boolean {
  if (!msg || typeof msg !== 'object') return false;
  if (typeof msg.team_id !== 'string' || typeof msg.pubkey !== 'string' || typeof msg.fingerprint !== 'string' || typeof msg.sig !== 'string') return false;
  if (msg.codename !== undefined && (typeof msg.codename !== 'string' || !msg.codename.trim())) return false;
  if (msg.os !== undefined && msg.os !== 'linux' && msg.os !== 'win') return false;
  if (msg.port !== undefined && (!Number.isSafeInteger(msg.port) || msg.port < 1 || msg.port > 65535)) return false;
  if (fingerprintOf(msg.pubkey) !== msg.fingerprint) return false;
  const { sig, ...rest } = msg;
  return verifyCanonical(msg.pubkey, canonicalizeForSig(rest), sig);
}

export interface PairingServerDeps {
  port: number;
  bindHost?: string;
  /** t-2015: `server.listen()` fails asynchronously (EADDRINUSE, an address family mismatch, …)
   *  and that was previously only `console.error`'d — invisible once the moment passes, since
   *  main-process stdout/stderr is not captured anywhere. The caller decides what "visible"
   *  means (hive.appendLog, a status flag the UI reads); this file only reports the fact, same
   *  as its other deps — it never decides policy about trust OR about logging. Called on EVERY
   *  failed attempt, including retries. */
  onListenError?: (err: Error) => void;
  /** t-2015 R1: fires once the listener actually comes up — on the first try, or after some
   *  number of EADDRINUSE retries. `afterRetries` is 0 for a clean first attempt, so the caller
   *  can tell "always worked" from "recovered" without tracking attempts itself. */
  onListening?: (afterRetries: number) => void;
  buildOwnHandshake: () => UnsignedHandshake;
  sign: (canonical: string) => string;
  /** A verified handshake, surfaced for the operator's both-screens confirmation — NEVER
   *  auto-trusted (D5: "no auto-accept, ever") and never answered with anything beyond another
 *  handshake. The later t-764 extension also signs codename/platform/listen-port, all of which
 *  were already present in the public multicast announce; it does not add private disclosure. */
  onCandidate: (handshake: PairingHandshake, remoteAddress: string) => void;
  /** A verified PairingConfirm from a peer whose OWN operator already clicked Confirm on their
   *  end (that is the only reason they ever sent it — see this file's header). Surfacing it does
   *  NOT pin anything; pairing.ts decides, and only once THIS side's operator has also confirmed. */
  onConfirm: (record: PairingConfirmRecord, remoteAddress: string) => void;
  /** Returns our own signed confirm record IF this operator has already clicked Pair for that
   * team_id, else null. The server snapshots it before `onConfirm` can finalize and erase the
   * pending row; the local-consent gate has already run, so this never discloses early. */
  ownConfirmIfReady: (team_id: string, fingerprint: string) => PairingConfirmRecord | null;
  /** C9 authenticated DATA path. Optional preserves the pairing-only layer byte-for-byte for
   * callers that have not enabled peer communication. Keys must come from the pinned trust store. */
  envelopeKeys?: () => ReadonlyMap<string, string>;
  envelopeFeatures?: ReadonlySet<string>;
  onEnvelope?: (envelope: TeamEnvelope, remoteAddress: string) => EnvelopeReply;
  onRoleRequest?: (request: RoleRequestRecord, remoteAddress: string) => RoleConfirmationRecord | null;
  signEnvelopeReply?: (canonical: string) => string;
}

export type EnvelopeReply = ({ kind: 'ack'; message_id: string; seq: number }
  | { kind: 'bounce'; message_id: string; reason: string }
  | { kind: 'artifact_request'; message_id: string; transfer_id: string }) & { sig?: string };

export interface RoleRequestRecord {
  kind: 'role_request'; requester_team_id: string; approver_team_id: string;
  role: 'orchestrator'; sig: string;
}
export interface RoleConfirmationRecord {
  kind: 'role_confirmation'; issuer_team_id: string; target_team_id: string;
  role: 'orchestrator'; sig: string;
  /** t-776 (role-proof-v2): the lifetime fields. OPTIONAL on the type because a record arriving
   *  from an older build genuinely will not carry them — and that absence must reach
   *  `verifyRoleConfirmation`, which reports it as `legacy-format` and REFUSES. Typing them as
   *  required would make a v1 record fail to parse as "malformed" instead of as "old build",
   *  which is the one diagnosis the operator actually needs. */
  nonce?: string; issued_at?: number; expires_at?: number;
}

export function roleRequestCanonical(requesterTeamId: string, approverTeamId: string, role: 'orchestrator'): string {
  return JSON.stringify({ approver_team_id: approverTeamId, kind: 'role_request', requester_team_id: requesterTeamId, role });
}

export function signRoleRequest(sign: (canonical: string) => string, requesterTeamId: string, approverTeamId: string): RoleRequestRecord {
  return { kind: 'role_request', requester_team_id: requesterTeamId, approver_team_id: approverTeamId,
    role: 'orchestrator', sig: sign(roleRequestCanonical(requesterTeamId, approverTeamId, 'orchestrator')) };
}

export function verifyRoleRequest(record: RoleRequestRecord, requesterPublicKey: string): boolean {
  return !!record && record.kind === 'role_request' && record.role === 'orchestrator'
    && typeof record.requester_team_id === 'string' && typeof record.approver_team_id === 'string' && typeof record.sig === 'string'
    && verifyCanonical(requesterPublicKey, roleRequestCanonical(record.requester_team_id, record.approver_team_id, record.role), record.sig);
}

/** Everything BEFORE pairing (D3/D5): the post-trust identity fields plus the caller's listen
 *  `port` (already public — the multicast announce broadcasts it, D4) so the receiving side can
 *  call back without depending on discovery having seen the same address. */
export interface PairingConfirmRecord {
  kind: 'confirm';
  team_id: string;
  team_name?: string;
  codename?: string;
  os?: OsFamily;
  host_name: string;
  mspc_version: string;
  team_protocol: number;
  capabilities: string[];
  role: 'normal' | 'orchestrator';
  pubkey: string;
  fingerprint: string;
  port: number;
  sig: string;
}

export type UnsignedPairingConfirm = Omit<PairingConfirmRecord, 'sig'>;

export function canonicalizeConfirm(unsigned: UnsignedPairingConfirm): string {
  return JSON.stringify(unsigned, Object.keys(unsigned).sort());
}

export function signPairingConfirm(sign: (canonical: string) => string, unsigned: UnsignedPairingConfirm): PairingConfirmRecord {
  return { ...unsigned, sig: sign(canonicalizeConfirm(unsigned)) };
}

/** Same fail-closed shape as verifyHandshake (R2 AND t-651 R1 — the type guard below is what
 *  actually makes that shape identical, not just the comment): the claimed fingerprint must
 *  match the claimed key, AND the signature must verify over exactly those bytes, AND every
 *  field the rest of this function touches is checked to be the right primitive type first, so
 *  a structurally-incomplete frame (`{"kind":"confirm"}`) returns false instead of throwing out
 *  of `fingerprintOf`. */
export function verifyPairingConfirm(msg: PairingConfirmRecord): boolean {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.kind !== 'confirm') return false;
  if (typeof msg.team_id !== 'string' || typeof msg.pubkey !== 'string' || typeof msg.fingerprint !== 'string' || typeof msg.sig !== 'string') return false;
  if (typeof msg.host_name !== 'string' || typeof msg.mspc_version !== 'string' || typeof msg.team_protocol !== 'number' || typeof msg.port !== 'number') return false;
  if (msg.codename !== undefined && (typeof msg.codename !== 'string' || !msg.codename.trim())) return false;
  if (msg.os !== undefined && msg.os !== 'linux' && msg.os !== 'win') return false;
  if ((msg.role !== 'normal' && msg.role !== 'orchestrator') || !Array.isArray(msg.capabilities)) return false;
  if (fingerprintOf(msg.pubkey) !== msg.fingerprint) return false;
  const { sig, ...rest } = msg;
  return verifyCanonical(msg.pubkey, canonicalizeConfirm(rest), sig);
}

export type PendingReply = PairingConfirmRecord | { kind: 'pending' };

/** Newline-delimited JSON, one message per connection. Two message shapes share the port,
 *  told apart by `kind` (a handshake frame has none — its shape is fixed and pre-dates this
 *  discriminant, so it is never touched): a bare handshake (unchanged from t-629c) and a
 *  PairingConfirm. Anything malformed, oversize, or badly signed gets the socket destroyed with
 *  no reply — refuse, don't explain. */
export function startPairingServer(deps: PairingServerDeps): { server: Server; close(): void } {
  let closed = false;
  const sockets = new Set<Socket>();
  const server = createServer((socket: Socket) => {
    if (closed) { socket.destroy(); return; }
    sockets.add(socket);
    let buf = '';
    let done = false;
    const finish = () => { if (!done) { done = true; socket.destroy(); } };
    socket.setTimeout(10_000, finish);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk) => {
      if (done || closed) { finish(); return; }
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { finish(); return; }
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const line = buf.slice(0, nl);
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { finish(); return; }
      if (!parsed || typeof parsed !== 'object') { finish(); return; }
      const remoteAddress = socket.remoteAddress ?? '';

      if ((parsed as { kind?: unknown }).kind === 'role_request') {
        if (!deps.onRoleRequest || !deps.envelopeKeys) { finish(); return; }
        const request = parsed as RoleRequestRecord;
        const requesterKey = typeof request.requester_team_id === 'string' ? deps.envelopeKeys().get(request.requester_team_id) : undefined;
        if (!requesterKey || !verifyRoleRequest(request, requesterKey)) { finish(); return; }
        if (closed) { finish(); return; }
        done = true;
        const confirmation = deps.onRoleRequest(request, remoteAddress);
        socket.end(JSON.stringify(confirmation ?? { kind: 'role_denied' }) + '\n');
        return;
      }

      if (typeof (parsed as { message_id?: unknown }).message_id === 'string') {
        if (!deps.onEnvelope || !deps.envelopeKeys || !deps.envelopeFeatures) { finish(); return; }
        const envelope = verifyEnvelope(parsed, deps.envelopeKeys(), deps.envelopeFeatures);
        if (!envelope) { finish(); return; }
        if (closed) { finish(); return; }
        done = true;
        const reply = deps.onEnvelope(envelope, remoteAddress);
        if (reply.message_id !== envelope.message_id) { socket.destroy(); return; }
        if (!deps.signEnvelopeReply) { socket.destroy(); return; }
        const unsigned = { ...reply }; delete unsigned.sig;
        socket.end(JSON.stringify({ ...unsigned, sig: deps.signEnvelopeReply(envelopeReplyCanonical(unsigned)) }) + '\n');
        return;
      }

      if ((parsed as { kind?: unknown }).kind === 'confirm') {
        const record = parsed as PairingConfirmRecord;
        if (!verifyPairingConfirm(record)) { finish(); return; }
        if (closed) { finish(); return; }
        done = true;
        // Snapshot our already-authorized disclosure BEFORE onConfirm can finalize trust and
        // delete the pending row. Otherwise the side whose operator clicked first pins the peer
        // but replies `pending`, permanently stranding the second confirmer.
        const ownReady = deps.ownConfirmIfReady(record.team_id, record.fingerprint);
        deps.onConfirm(record, remoteAddress);
        if (closed) { socket.destroy(); return; }
        const reply: PendingReply = ownReady ?? { kind: 'pending' };
        socket.end(JSON.stringify(reply) + '\n');
        return;
      }

      const handshake = parsed as PairingHandshake;
      if (!verifyHandshake(handshake)) { finish(); return; }
      if (closed) { finish(); return; }
      done = true;
      deps.onCandidate(handshake, remoteAddress);
      if (closed) { socket.destroy(); return; }
      const reply = signHandshake(deps.sign, deps.buildOwnHandshake());
      if (closed) { socket.destroy(); return; }
      socket.end(JSON.stringify(reply) + '\n');
    });
    socket.on('error', () => { /* a dropped/reset connection mid-handshake is not an app error */ });
  });
  // t-2015 R1 (god): EADDRINUSE on this port is almost always transient — another process (very
  // often our OWN previous instance) still releasing it on a fast restart — so it is worth
  // retrying. EACCES and anything else are not: no amount of waiting changes a permission denial
  // or an address-family mismatch, so those are reported once (onListenError, above) and left at
  // that, same as before this card. The schedule (1s, 2s, 4s, 8s, 16s, then every 60s) favors a
  // quick recovery from the common case while not hammering the port, and gives up after
  // RETRY_WINDOW_MS of total backoff rather than retrying forever against a port that is
  // genuinely held by someone else for good.
  const RETRY_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
  const RETRY_WINDOW_MS = 10 * 60 * 1000;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;
  let retryElapsedMs = 0;

  const scheduleRetry = (): void => {
    if (closed || retryElapsedMs >= RETRY_WINDOW_MS) return;
    const delay = retryCount < RETRY_BACKOFF_MS.length ? RETRY_BACKOFF_MS[retryCount] : 60_000;
    retryCount++;
    retryElapsedMs += delay;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (closed) return;
      server.listen(deps.port, deps.bindHost);
    }, delay);
  };

  server.on('error', (e) => {
    console.error('[teamlink] pairing server error:', e);
    // Kelly's t-2015 review note 1 (god's exact wording): `net.Server`'s 'error' event is not
    // exclusively a listen failure — a runtime accept-time error (EMFILE, …) fires here too,
    // while the server is very much still listening. `onListenError`/retry are both specifically
    // about "the listener failed to start", so both are gated on EITHER signal Node gives for
    // that — `syscall === 'listen'` (set on EADDRINUSE and most bind errors) OR the server
    // simply not being up yet (`!server.listening`, true for e.g. a getaddrinfo failure on a bad
    // bindHost, whose syscall is 'getaddrinfo', not 'listen', but which is still very much a
    // startup failure). Only skipped when NEITHER holds: a real runtime error on an already-
    // listening server. That case still gets the console.error two lines up — unchanged from
    // before this card — just not mislabeled as "Teams peer listener failed to start" on screen.
    if ((e as NodeJS.ErrnoException).syscall !== 'listen' && server.listening) return;
    deps.onListenError?.(e);
    if (closed || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') return;
    // Close cleanly before retrying: `listen()` again on a server that still believes it is mid-
    // bind is what the R2/H1 comment below is about avoiding for `close()` itself — the same
    // discipline applies here, just one attempt earlier.
    server.close(() => scheduleRetry());
  });
  server.on('listening', () => {
    const afterRetries = retryCount;
    retryCount = 0;
    retryElapsedMs = 0;
    deps.onListening?.(afterRetries);
  });
  server.listen(deps.port, deps.bindHost);
  // t-772 R2/H1 (Ryan): `closed` used to mean both "stop answering" and "cleanup is done", and the
  // flag was set BEFORE the cleanup that can throw. A close that failed therefore left the listener
  // up while every later call returned at the flag — so the retry the teardown runner holds could
  // never reach the resource, and the stop went back to reporting clean. The refusal to answer must
  // stay immediate (no handshake may ride out after the operator asked for shutdown); whether the
  // socket is actually released is a different fact, and it stays pending until it is true.
  let cleaned = false;
  return { server, close: () => {
    closed = true;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } // t-2015 R1: no retry outlives the layer
    if (cleaned) return;
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    server.close();
    cleaned = true;
  } };
}

/** C9 sender half. The durable delivery store owns retry/FIFO state; this function performs one
 * authenticated request/ack exchange and never retries on its own. */
export function envelopeReplyCanonical(reply: Omit<EnvelopeReply, 'sig'>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(reply).sort(([a], [b]) => a.localeCompare(b))));
}

export function verifyEnvelopeReply(reply: unknown, envelope: TeamEnvelope, peerPublicKey: string): reply is EnvelopeReply {
  if (!reply || typeof reply !== 'object') return false;
  const value = reply as Partial<EnvelopeReply>;
  if (value.message_id !== envelope.message_id || (value.kind !== 'ack' && value.kind !== 'bounce' && value.kind !== 'artifact_request')
    || (value.kind === 'ack' && value.seq !== envelope.seq)
    || (value.kind === 'bounce' && typeof value.reason !== 'string')
    || (value.kind === 'artifact_request' && (envelope.type !== 'artifact_offer' || typeof value.transfer_id !== 'string'
      || value.transfer_id !== envelope.payload.transfer_id))) return false;
  const { sig, ...unsigned } = value as EnvelopeReply;
  return typeof sig === 'string' && verifyCanonical(peerPublicKey, envelopeReplyCanonical(unsigned), sig);
}

export function requestEnvelope(host: string, port: number, envelope: TeamEnvelope, peerPublicKey: string, signal?: AbortSignal): Promise<EnvelopeReply> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('envelope request aborted')); return; }
    const socket = connect(port, host, () => {
      if (signal?.aborted) { socket.destroy(); return; }
      socket.end(JSON.stringify(envelope) + '\n');
    });
    const abort = () => { socket.destroy(); reject(new Error('envelope request aborted')); };
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('close', () => signal?.removeEventListener('abort', abort));
    let buf = '';
    socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error('envelope request timed out')); });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { socket.destroy(); reject(new Error('envelope reply oversize')); }
    });
    socket.on('end', () => {
      const line = buf.split('\n')[0] ?? '';
      let reply: unknown;
      try { reply = JSON.parse(line); } catch { reject(new Error('envelope reply malformed')); return; }
      if (!reply || typeof reply !== 'object') { reject(new Error('envelope reply malformed')); return; }
      if (!verifyEnvelopeReply(reply, envelope, peerPublicKey)) { reject(new Error('envelope reply failed validation or signature')); return; }
      resolve(reply);
    });
    socket.on('error', reject);
  });
}

export function requestRoleConfirmation(
  host: string, port: number, request: RoleRequestRecord, approverPublicKey: string, signal?: AbortSignal
): Promise<RoleConfirmationRecord> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('role request aborted')); return; }
    const socket = connect(port, host, () => socket.end(JSON.stringify(request) + '\n'));
    const abort = () => { socket.destroy(); reject(new Error('role request aborted')); };
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('close', () => signal?.removeEventListener('abort', abort));
    let buf = '';
    socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error('role request timed out')); });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { socket.destroy(); reject(new Error('role reply oversize')); }
    });
    socket.on('end', () => {
      let value: unknown; try { value = JSON.parse(buf.split('\n')[0] ?? ''); } catch { reject(new Error('role reply malformed')); return; }
      const record = value as RoleConfirmationRecord;
      // t-776: the reply is judged by the SAME verdict function the store uses, so the wire and
      // the persisted copy cannot disagree about what a valid proof is. The refusal reason travels
      // in the error, because a v1 peer must produce "update that machine", not a blank failure.
      const verdict = !record || record.kind !== 'role_confirmation'
        || record.issuer_team_id !== request.approver_team_id
        ? { ok: false as const, reason: 'bad-signature' as const }
        : verifyRoleConfirmation({ verify: verifyCanonical }, {
            peerTeamId: record.issuer_team_id, peerPublicKey: approverPublicKey,
            selfTeamId: request.requester_team_id, proof: record, now: Date.now() });
      if (!verdict.ok) {
        reject(new Error(`role confirmation refused: ${roleProofRefusalNote(verdict.reason)}`)); return;
      }
      resolve(record);
    });
    socket.on('error', reject);
  });
}

/** t-776: the wire carries the v2 lifetime fields. A receiver on an older build cannot verify
 *  this, and that is intended — it degrades to "no orchestration", never to "trust it anyway". */
export function signRoleConfirmation(sign: (canonical: string) => string, issuerTeamId: string, targetTeamId: string,
  now: number = Date.now()): RoleConfirmationRecord {
  const minted = mintRoleConfirmation(sign, issuerTeamId, targetTeamId, now);
  return { kind: 'role_confirmation', issuer_team_id: issuerTeamId, target_team_id: targetTeamId, role: 'orchestrator',
    nonce: minted.nonce, issued_at: minted.issued_at, expires_at: minted.expires_at, sig: minted.sig };
}

/** Client half of the handshake: connect, send our signed handshake, read the peer's signed
 *  reply, verify it, and hand it back. Discloses and learns nothing beyond team_id/pubkey/
 *  fingerprint on either side — the same information both parties already had from discovery. */
export function requestHandshake(host: string, port: number, own: PairingHandshake, signal?: AbortSignal): Promise<PairingHandshake> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('handshake request aborted')); return; }
    const socket = connect(port, host, () => {
      if (signal?.aborted) { socket.destroy(); return; }
      socket.end(JSON.stringify(own) + '\n');
    });
    const abort = () => { socket.destroy(); reject(new Error('handshake request aborted')); };
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('close', () => signal?.removeEventListener('abort', abort));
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

/** Client half of the confirm exchange. Sends OUR signed disclosure — which the caller must
 *  only construct after its own operator clicked Confirm (this function has no opinion on that;
 *  it only ever sends what it is given) — and reads back either the peer's own confirm record
 *  (if THEIR operator had already confirmed too) or `{kind:'pending'}` (they haven't yet; the
 *  caller keeps `own` around and this same request can be retried later, e.g. on the next
 *  announce-driven retry tick, without re-asking the operator to confirm again). */
export function requestPairingConfirm(host: string, port: number, own: PairingConfirmRecord, signal?: AbortSignal): Promise<PendingReply> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('confirm request aborted')); return; }
    const socket = connect(port, host, () => {
      if (signal?.aborted) { socket.destroy(); return; }
      socket.end(JSON.stringify(own) + '\n');
    });
    const abort = () => { socket.destroy(); reject(new Error('confirm request aborted')); };
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('close', () => signal?.removeEventListener('abort', abort));
    let buf = '';
    socket.setTimeout(10_000, () => { socket.destroy(); reject(new Error('confirm request timed out')); });
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > MAX_FRAME_BYTES) { socket.destroy(); reject(new Error('confirm reply oversize')); }
    });
    socket.on('end', () => {
      const line = buf.split('\n')[0] ?? '';
      let reply: unknown;
      try { reply = JSON.parse(line); } catch { reject(new Error('confirm reply malformed')); return; }
      if (!reply || typeof reply !== 'object') { reject(new Error('confirm reply malformed')); return; }
      const r = reply as { kind?: unknown };
      if (r.kind === 'pending') { resolve({ kind: 'pending' }); return; }
      if (r.kind === 'confirm' && verifyPairingConfirm(reply as PairingConfirmRecord)) {
        resolve(reply as PairingConfirmRecord);
        return;
      }
      reject(new Error('confirm reply failed verification'));
    });
    socket.on('error', reject);
  });
}
