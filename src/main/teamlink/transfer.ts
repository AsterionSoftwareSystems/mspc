/**
 * C6 artifact transport: offer → explicit request → inert checksummed chunks → inert blob.
 * This module deliberately has no importer, checkout, process, tool, hook, or execution API.
 * C7 owns inspection/authorization and the first-run sandbox; a completed transfer is data only.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_TRANSFER_TTL_MS = 60 * 60 * 1000;
export const MAX_TRANSFER_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_TRANSFER_BYTES = 64 * 1024 * 1024;
export const MAX_CHUNK_BYTES = 1024 * 1024;
export const MAX_CORRUPT_RETRIES = 3;

export const TRANSFER_CONTENT_TYPES = ['patch', 'bundle', 'report', 'artifact', 'repro'] as const;
export type TransferContentType = typeof TRANSFER_CONTENT_TYPES[number];
export interface TransferOffer {
  transfer_id: string;
  origin: string;
  destination: string;
  content_type: TransferContentType;
  project: string;
  sha256: string;
  size: number;
  correlation_id: string;
  ttl_ms: number;
  /** Explicit relative manifest; no unseen whole-repo transfer. */
  files: string[];
}
export interface TransferGates {
  artifactTransfer: boolean;
  codeTransfer: boolean;
  codeConsent: boolean;
  emergencyStop: boolean;
}
export interface TransferChunk {
  transfer_id: string;
  index: number;
  offset: number;
  data: string;
  sha256: string;
}
export type TransferStatus = 'offered' | 'requested' | 'complete' | 'expired' | 'failed' | 'refused';
export interface TransferView {
  offer: TransferOffer;
  status: TransferStatus;
  expires_at: number;
  received_bytes: number;
  corrupt_attempts: number;
  failure?: string;
}

interface TransferRecord extends TransferView { chunk_count: number }
interface TransferState { version: 1; transfers: Record<string, TransferRecord> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CODE_TYPES = new Set<TransferContentType>(['patch', 'bundle', 'repro']);
const OFFER_KEYS = ['transfer_id', 'origin', 'destination', 'content_type', 'project', 'sha256', 'size', 'correlation_id', 'ttl_ms', 'files'] as const;
const CHUNK_KEYS = ['transfer_id', 'index', 'offset', 'data', 'sha256'] as const;
const RECORD_KEYS = ['offer', 'status', 'expires_at', 'received_bytes', 'corrupt_attempts', 'chunk_count', 'failure'] as const;

const exact = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every((key) => keys.includes(key));
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const safeRelativeFile = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 240
  && !value.startsWith('/') && !value.startsWith('\\') && !/^[A-Za-z]:/.test(value)
  && !value.split(/[\\/]/).some((part) => part === '' || part === '.' || part === '..');

export function validateTransferOffer(value: unknown): value is TransferOffer {
  const v = object(value);
  return !!v && exact(v, OFFER_KEYS) && UUID.test(String(v.transfer_id)) && UUID.test(String(v.origin))
    && UUID.test(String(v.destination)) && UUID.test(String(v.correlation_id))
    && TRANSFER_CONTENT_TYPES.includes(v.content_type as TransferContentType)
    && typeof v.project === 'string' && PROJECT.test(v.project) && SHA256.test(String(v.sha256))
    && Number.isSafeInteger(v.size) && (v.size as number) > 0 && (v.size as number) <= MAX_TRANSFER_BYTES
    && Number.isSafeInteger(v.ttl_ms) && (v.ttl_ms as number) > 0 && (v.ttl_ms as number) <= MAX_TRANSFER_TTL_MS
    && Array.isArray(v.files) && v.files.length > 0 && v.files.length <= 100 && v.files.every(safeRelativeFile);
}

export function transferGateReason(contentType: TransferContentType, gates: TransferGates): string | null {
  if (gates.emergencyStop) return 'emergency-stop';
  if (!gates.artifactTransfer) return 'artifact-transfer-disabled';
  if (CODE_TYPES.has(contentType) && !gates.codeTransfer) return 'code-transfer-disabled';
  if (CODE_TYPES.has(contentType) && !gates.codeConsent) return 'code-consent-required';
  return null;
}

export function makeTransferOffer(
  input: Omit<TransferOffer, 'sha256' | 'size' | 'ttl_ms'> & { ttl_ms?: number },
  bytes: Buffer,
  /** Sender-owned repo ignore/secret scanner. No scanner means no offer API call. */
  fileAllowed: (relativeFile: string) => boolean
): TransferOffer {
  if (!input.files.every(fileAllowed)) throw new Error('transfer manifest refused by scanner');
  const offer = { ...input, sha256: sha256(bytes), size: bytes.length, ttl_ms: input.ttl_ms ?? DEFAULT_TRANSFER_TTL_MS };
  if (!validateTransferOffer(offer)) throw new Error('invalid transfer offer');
  return offer;
}

export class ArtifactTransferStore {
  private state: TransferState = { version: 1, transfers: {} };
  private readonly dir: string;
  private readonly stateFile: string;
  private readonly blobDir: string;
  private readonly chunkRoot: string;

  constructor(private readonly hiveRoot: string, private readonly now: () => number = Date.now) {
    this.dir = join(hiveRoot, 'team', 'transfers');
    this.stateFile = join(this.dir, 'state.json');
    this.blobDir = join(this.dir, 'blobs');
    this.chunkRoot = join(this.dir, 'chunks');
    mkdirSync(this.blobDir, { recursive: true });
    mkdirSync(this.chunkRoot, { recursive: true });
    const ignore = join(hiveRoot, 'team', '.gitignore');
    mkdirSync(join(hiveRoot, 'team'), { recursive: true });
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n!.gitignore\n', 'utf8');
    if (!existsSync(this.stateFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.stateFile, 'utf8')) as TransferState;
      if (parsed.version !== 1 || !object(parsed.transfers)
        || !Object.values(parsed.transfers).every((record) => this.validRecord(record))) throw new Error('invalid transfer state');
      this.state = parsed;
      for (const record of Object.values(this.state.transfers)) this.reconcileChunks(record);
      this.sweepExpired();
    } catch {
      try { renameSync(this.stateFile, `${this.stateFile}.corrupt-${this.now()}-${randomBytes(3).toString('hex')}`); } catch { /* best effort */ }
      try { rmSync(this.chunkRoot, { recursive: true, force: true }); mkdirSync(this.chunkRoot, { recursive: true }); } catch { /* best effort */ }
      this.state = { version: 1, transfers: {} };
    }
  }

  offer(value: unknown, gates: TransferGates): { accepted: boolean; reason?: string } {
    if (!validateTransferOffer(value)) return { accepted: false, reason: 'invalid-offer' };
    const existing = this.state.transfers[value.transfer_id];
    if (existing) return JSON.stringify(existing.offer) === JSON.stringify(value)
      ? { accepted: existing.status !== 'refused', ...(existing.failure ? { reason: existing.failure } : {}) }
      : { accepted: false, reason: 'transfer-id-conflict' };
    const reason = transferGateReason(value.content_type, gates);
    const record: TransferRecord = { offer: structuredClone(value), status: reason ? 'refused' : 'offered',
      expires_at: this.now() + value.ttl_ms, received_bytes: 0, corrupt_attempts: 0, chunk_count: 0, ...(reason ? { failure: reason } : {}) };
    this.state.transfers[value.transfer_id] = record;
    this.save();
    return reason ? { accepted: false, reason } : { accepted: true };
  }

  /** Explicit artifact_request. Merely receiving an offer never accepts bytes. */
  request(transferId: string, gates: TransferGates): { accepted: boolean; reason?: string } {
    const record = this.live(transferId);
    if (!record || record.status !== 'offered') return { accepted: false, reason: 'not-offered' };
    const reason = transferGateReason(record.offer.content_type, gates);
    if (reason) return { accepted: false, reason };
    record.status = 'requested';
    this.save();
    return { accepted: true };
  }

  receiveChunk(value: unknown, gates: TransferGates): { accepted: boolean; complete: boolean; retry: boolean; reason?: string } {
    const chunk = this.parseChunk(value);
    if (!chunk) return { accepted: false, complete: false, retry: false, reason: 'invalid-chunk' };
    const record = this.live(chunk.transfer_id);
    if (!record || record.status !== 'requested') return { accepted: false, complete: false, retry: false, reason: 'not-requested' };
    const gateReason = transferGateReason(record.offer.content_type, gates);
    if (gateReason) return { accepted: false, complete: false, retry: false, reason: gateReason };
    const bytes = Buffer.from(chunk.data, 'base64');
    // An ACK can be lost after a chunk has been durably persisted. Re-sending that exact
    // already-committed chunk is idempotent: ACK it without touching counters or discarding the
    // valid prefix. A conflicting replay is still corruption and resets the attempt.
    if (chunk.index < record.chunk_count) {
      try {
        let persistedOffset = 0;
        for (let index = 0; index < chunk.index; index += 1) {
          persistedOffset += statSync(this.chunkPath(record.offer.transfer_id, index)).size;
        }
        const persisted = readFileSync(this.chunkPath(record.offer.transfer_id, chunk.index));
        if (chunk.offset === persistedOffset && sha256(bytes) === chunk.sha256 && persisted.equals(bytes)) {
          return { accepted: true, complete: false, retry: false };
        }
      } catch { /* missing/corrupt durable prefix is handled as corruption below */ }
      return this.corrupt(record, 'chunk-duplicate-mismatch');
    }
    if (chunk.index !== record.chunk_count || chunk.offset !== record.received_bytes || record.received_bytes + bytes.length > record.offer.size) {
      return this.corrupt(record, 'chunk-order-or-size');
    }
    if (sha256(bytes) !== chunk.sha256) return this.corrupt(record, 'chunk-checksum');
    this.writeChunk(record.offer.transfer_id, chunk.index, bytes);
    record.chunk_count += 1;
    record.received_bytes += bytes.length;
    if (record.received_bytes < record.offer.size) { this.save(); return { accepted: true, complete: false, retry: false }; }
    const all = Buffer.concat(Array.from({ length: record.chunk_count }, (_, index) => readFileSync(this.chunkPath(record.offer.transfer_id, index))));
    if (all.length !== record.offer.size || sha256(all) !== record.offer.sha256) return this.corrupt(record, 'final-checksum');
    // Inert bytes only. C7 may later inspect a blob by transfer id through its own gate.
    const blob = this.blobPath(record.offer.transfer_id);
    if (existsSync(blob)) {
      if (!readFileSync(blob).equals(all)) return this.corrupt(record, 'blob-conflict');
    } else writeFileSync(blob, all, { flag: 'wx' });
    record.status = 'complete';
    record.chunk_count = 0;
    this.save();
    this.cleanupChunks(record.offer.transfer_id);
    return { accepted: true, complete: true, retry: false };
  }

  view(transferId: string): TransferView | undefined {
    this.sweepExpired();
    const record = this.state.transfers[transferId];
    if (!record) return undefined;
    const { chunk_count: _chunkCount, ...view } = record;
    return structuredClone(view);
  }

  /** Explicitly abandons a requested transfer and removes every partial chunk. */
  abort(transferId: string): boolean {
    const record = this.state.transfers[transferId];
    if (!record || record.status !== 'requested') return false;
    record.status = 'failed'; record.failure = 'transfer-aborted'; record.chunk_count = 0; record.received_bytes = 0;
    this.save();
    this.cleanupChunks(transferId);
    return true;
  }

  /** Returns inert bytes only; deliberately no filename/content-type dispatch or execution. */
  readCompleted(transferId: string): Buffer | null {
    const record = this.state.transfers[transferId];
    if (!record || record.status !== 'complete') return null;
    try { return readFileSync(this.blobPath(transferId)); } catch { return null; }
  }

  sweepExpired(): string[] {
    const expired: string[] = [];
    for (const [id, record] of Object.entries(this.state.transfers)) {
      if ((record.status === 'offered' || record.status === 'requested') && this.now() >= record.expires_at) {
        record.status = 'expired'; record.failure = 'offer-expired'; record.chunk_count = 0; record.received_bytes = 0;
        try { unlinkSync(this.blobPath(id)); } catch { /* absent is normal */ }
        expired.push(id);
      }
    }
    if (expired.length) {
      this.save();
      for (const id of expired) this.cleanupChunks(id);
    }
    return expired;
  }

  private live(transferId: string): TransferRecord | null {
    this.sweepExpired();
    return this.state.transfers[transferId] ?? null;
  }

  private corrupt(record: TransferRecord, reason: string): { accepted: false; complete: false; retry: boolean; reason: string } {
    record.corrupt_attempts += 1;
    record.chunk_count = 0; record.received_bytes = 0; record.failure = reason;
    const retry = record.corrupt_attempts < MAX_CORRUPT_RETRIES;
    record.status = retry ? 'requested' : 'failed';
    this.save();
    this.cleanupChunks(record.offer.transfer_id);
    return { accepted: false, complete: false, retry, reason };
  }

  private parseChunk(value: unknown): TransferChunk | null {
    const v = object(value);
    if (!v || !exact(v, CHUNK_KEYS) || !UUID.test(String(v.transfer_id)) || !Number.isSafeInteger(v.index) || (v.index as number) < 0
      || !Number.isSafeInteger(v.offset) || (v.offset as number) < 0 || typeof v.data !== 'string' || !SHA256.test(String(v.sha256))) return null;
    const bytes = Buffer.from(v.data, 'base64');
    if (bytes.length === 0 || bytes.length > MAX_CHUNK_BYTES || bytes.toString('base64') !== v.data) return null;
    return v as unknown as TransferChunk;
  }

  private validRecord(value: unknown): value is TransferRecord {
    const raw = object(value);
    const record = raw as unknown as TransferRecord | null;
    return !!raw && exact(raw, RECORD_KEYS) && !!record && validateTransferOffer(record.offer)
      && ['offered', 'requested', 'complete', 'expired', 'failed', 'refused'].includes(record.status)
      && Number.isSafeInteger(record.expires_at) && record.expires_at >= 0 && Number.isSafeInteger(record.received_bytes) && record.received_bytes >= 0
      && record.received_bytes <= record.offer.size && (record.failure === undefined || typeof record.failure === 'string')
      && Number.isSafeInteger(record.corrupt_attempts) && record.corrupt_attempts >= 0 && record.corrupt_attempts <= MAX_CORRUPT_RETRIES
      && Number.isSafeInteger(record.chunk_count) && record.chunk_count >= 0;
  }

  private blobPath(transferId: string): string { return join(this.blobDir, `${transferId}.blob`); }
  private chunkDir(transferId: string): string { return join(this.chunkRoot, transferId); }
  private chunkPath(transferId: string, index: number): string { return join(this.chunkDir(transferId), `${index}.chunk`); }
  private writeChunk(transferId: string, index: number, bytes: Buffer): void {
    const dir = this.chunkDir(transferId);
    mkdirSync(dir, { recursive: true });
    const destination = this.chunkPath(transferId, index);
    const tmp = `${destination}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
    writeFileSync(tmp, bytes, { flag: 'wx' });
    renameSync(tmp, destination);
  }
  private cleanupChunks(transferId: string): void {
    try { rmSync(this.chunkDir(transferId), { recursive: true, force: true }); } catch { /* best effort */ }
  }
  private reconcileChunks(record: TransferRecord): void {
    const dir = this.chunkDir(record.offer.transfer_id);
    if (record.status !== 'requested') { this.cleanupChunks(record.offer.transfer_id); return; }
    let total = 0;
    for (let index = 0; index < record.chunk_count; index += 1) {
      const size = statSync(this.chunkPath(record.offer.transfer_id, index)).size;
      if (size <= 0 || size > MAX_CHUNK_BYTES) throw new Error('invalid persisted chunk');
      total += size;
    }
    if (total !== record.received_bytes) throw new Error('invalid persisted chunk total');
    if (!existsSync(dir)) return;
    const expected = new Set(Array.from({ length: record.chunk_count }, (_, index) => `${index}.chunk`));
    for (const file of readdirSync(dir)) if (!expected.has(file)) unlinkSync(join(dir, file));
  }
  private save(): void {
    const tmp = `${this.stateFile}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    renameSync(tmp, this.stateFile);
  }
}
