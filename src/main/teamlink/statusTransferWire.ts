/** Authenticated C5/C6 data-plane helpers. The gateway verifies the outer TeamEnvelope against
 * the pinned peer key before any value reaches these adapters. Completed C6 bytes stay inert in
 * ArtifactTransferStore; this module deliberately has no import, checkout, or execution API. */
import { createHash, randomUUID } from 'node:crypto';
import { signEnvelope, type TeamEnvelope, type UnsignedEnvelope } from './envelope';
import { requestEnvelope, type EnvelopeReply } from './gateway';
import { STATUS_FEATURE, type TeamStatusPayload, type TeamStatusStore } from './status';
import { makeTransferOffer, transferGateReason, validateTransferOffer, type TransferChunk, type TransferContentType,
  type TransferGates, type TransferOffer } from './transfer';

export const ARTIFACT_WIRE_CHUNK_BYTES = 8 * 1024;
const ENVELOPE_FEATURES = new Set(['envelope-v1']);
const STATUS_FEATURES = new Set(['envelope-v1', STATUS_FEATURE]);

interface CommonWireInput {
  originTeam: string; destinationTeam: string; seq: number; privateKeyPem: string; now?: number;
}

function unsigned(input: CommonWireInput, type: UnsignedEnvelope['type'], project: string,
  correlationId: string, payload: Record<string, unknown>, features: string[]): UnsignedEnvelope {
  const now = input.now ?? Date.now();
  return {
    team_protocol: 1, message_id: randomUUID(), seq: input.seq, type,
    origin_team: input.originTeam, destination_team: input.destinationTeam, project,
    timestamp: now, correlation_id: correlationId, parent_task_id: null, features,
    provenance: { workflow_id: randomUUID(), hop_count: 0, generation: 0, created_at: now,
      budget: { tokens: 0, usd: 0, wall_ms: 0, bytes: Buffer.byteLength(JSON.stringify(payload), 'utf8') },
      operator_policy: {} },
    payload
  };
}

export function makeStatusEnvelope(input: CommonWireInput & { payload: TeamStatusPayload }): TeamEnvelope {
  const value = unsigned(input, 'status', 'team-status', randomUUID(), input.payload as unknown as Record<string, unknown>,
    [...STATUS_FEATURES]);
  return signEnvelope(value, input.privateKeyPem, STATUS_FEATURES);
}

/** STOP is checked before TeamStatusStore.accept because accept persists the snapshot. The
 * production callback may broadcast only after this returns accepted. */
export function acceptInboundStatus(
  store: Pick<TeamStatusStore, 'accept'> | null,
  originTeam: string,
  payload: unknown,
  emergencyStop: boolean
): { accepted: boolean; reason?: string } {
  if (emergencyStop) return { accepted: false, reason: 'emergency-stop' };
  if (!store || !store.accept(originTeam, payload)) {
    return { accepted: false, reason: 'invalid or stale status snapshot' };
  }
  return { accepted: true };
}

export function makeArtifactOfferEnvelope(input: CommonWireInput & { offer: TransferOffer }): TeamEnvelope {
  const o = input.offer;
  const payload = { transfer_id: o.transfer_id, content_type: o.content_type, project_id: o.project,
    digest: o.sha256, size: o.size, ttl_ms: o.ttl_ms, files: o.files };
  return signEnvelope(unsigned(input, 'artifact_offer', o.project, o.correlation_id, payload, [...ENVELOPE_FEATURES]),
    input.privateKeyPem, ENVELOPE_FEATURES);
}

export function transferOfferFromEnvelope(envelope: TeamEnvelope): TransferOffer | null {
  if (envelope.type !== 'artifact_offer') return null;
  const p = envelope.payload;
  const offer: TransferOffer = { transfer_id: String(p.transfer_id), origin: envelope.origin_team,
    destination: envelope.destination_team, content_type: p.content_type as TransferOffer['content_type'],
    project: String(p.project_id), sha256: String(p.digest), size: Number(p.size),
    correlation_id: envelope.correlation_id, ttl_ms: Number(p.ttl_ms), files: p.files as string[] };
  return validateTransferOffer(offer) && offer.project === envelope.project ? offer : null;
}

export function makeArtifactChunkEnvelope(input: CommonWireInput & { offer: TransferOffer; chunk: TransferChunk }): TeamEnvelope {
  return signEnvelope(unsigned(input, 'artifact_chunk', input.offer.project, input.offer.correlation_id,
    input.chunk as unknown as Record<string, unknown>, [...ENVELOPE_FEATURES]), input.privateKeyPem, ENVELOPE_FEATURES);
}

export function transferChunkFromEnvelope(envelope: TeamEnvelope): TransferChunk | null {
  if (envelope.type !== 'artifact_chunk') return null;
  const p = envelope.payload;
  if (typeof p.transfer_id !== 'string' || !Number.isSafeInteger(p.index) || !Number.isSafeInteger(p.offset)
    || typeof p.data !== 'string' || typeof p.sha256 !== 'string') return null;
  return { transfer_id: p.transfer_id, index: p.index as number, offset: p.offset as number,
    data: p.data, sha256: p.sha256 };
}

export interface SendArtifactTransferInput {
  host: string; port: number; peerPublicKey: string; privateKeyPem: string;
  offer: TransferOffer; bytes: Buffer; liveGates(): TransferGates; nextSequence(): number; signal?: AbortSignal;
}

export interface SendOutboundArtifactInput extends Omit<SendArtifactTransferInput, 'offer'> {
  originTeam: string; destinationTeam: string; contentType: TransferContentType; project: string;
  correlationId: string; files: string[]; fileAllowed(relativeFile: string): boolean;
  transferId?: string; ttlMs?: number;
}

export function * artifactWireChunks(transferId: string, bytes: Buffer): Generator<TransferChunk> {
  let index = 0;
  for (let offset = 0; offset < bytes.length; offset += ARTIFACT_WIRE_CHUNK_BYTES) {
    const part = bytes.subarray(offset, offset + ARTIFACT_WIRE_CHUNK_BYTES);
    yield { transfer_id: transferId, index, offset, data: part.toString('base64'),
      sha256: createHash('sha256').update(part).digest('hex') };
    index += 1;
  }
}

/** Production entry: scanner-approved manifest + bounded bytes become the exact signed offer that
 * the wire sender consumes. Keeping construction here prevents callers from supplying a digest or
 * size that was not derived from the bytes actually sent. */
export async function sendOutboundArtifact(
  input: SendOutboundArtifactInput,
  request: typeof requestEnvelope = requestEnvelope
): Promise<TransferOffer> {
  const offer = makeTransferOffer({ transfer_id: input.transferId ?? randomUUID(), origin: input.originTeam,
    destination: input.destinationTeam, content_type: input.contentType, project: input.project,
    correlation_id: input.correlationId, files: input.files, ...(input.ttlMs ? { ttl_ms: input.ttlMs } : {}) },
  input.bytes, input.fileAllowed);
  await sendArtifactTransfer({ host: input.host, port: input.port, peerPublicKey: input.peerPublicKey,
    privateKeyPem: input.privateKeyPem, offer, bytes: input.bytes, liveGates: input.liveGates,
    nextSequence: input.nextSequence, signal: input.signal }, request);
  return offer;
}

/** One real C6 offer/request/chunk exchange. The receiver must return its signed explicit
 * artifact_request before the first byte is sent; every bounded chunk then needs a signed ACK. */
export async function sendArtifactTransfer(
  input: SendArtifactTransferInput,
  request: typeof requestEnvelope = requestEnvelope
): Promise<void> {
  if (!validateTransferOffer(input.offer) || input.bytes.length !== input.offer.size
    || createHash('sha256').update(input.bytes).digest('hex') !== input.offer.sha256) throw new Error('artifact bytes do not match offer');
  const assertLiveGates = () => {
    const gate = transferGateReason(input.offer.content_type, input.liveGates());
    if (gate) throw new Error(gate);
  };
  assertLiveGates();
  const common = { originTeam: input.offer.origin, destinationTeam: input.offer.destination,
    privateKeyPem: input.privateKeyPem };
  const offerEnvelope = makeArtifactOfferEnvelope({ ...common, seq: input.nextSequence(), offer: input.offer });
  const requested: EnvelopeReply = await request(input.host, input.port, offerEnvelope, input.peerPublicKey, input.signal);
  if (requested.kind === 'ack') return; // idempotent retry: receiver already has the complete blob
  if (requested.kind !== 'artifact_request' || requested.transfer_id !== input.offer.transfer_id) {
    throw new Error(requested.kind === 'bounce' ? requested.reason : 'artifact offer was not explicitly requested');
  }
  for (const chunk of artifactWireChunks(input.offer.transfer_id, input.bytes)) {
    // Consent and STOP are live operator state, not an offer-time snapshot. The preceding request
    // is an async boundary; re-check immediately before every byte-bearing message leaves.
    assertLiveGates();
    const envelope = makeArtifactChunkEnvelope({ ...common, seq: input.nextSequence(), offer: input.offer, chunk });
    const reply = await request(input.host, input.port, envelope, input.peerPublicKey, input.signal);
    if (reply.kind !== 'ack') throw new Error(reply.kind === 'bounce' ? reply.reason : 'artifact chunk was not acknowledged');
  }
}
