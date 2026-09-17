import { randomUUID } from 'node:crypto';
import { signCanonical, verifyCanonical } from './teamlink';

export const MAX_ENVELOPE_BYTES = 64 * 1024;
export const MAX_LIST_ITEMS = 100;
export const MAX_FEATURES = 32;
export const MAX_STRING_BYTES = 16 * 1024;

export const ENVELOPE_TYPES = [
  'task_request', 'task_response', 'finding', 'audit_request', 'audit_result',
  'dependency_notice', 'code_change_notice', 'artifact_offer', 'artifact_request',
  'autoreturn', 'status', 'heartbeat', 'cancellation', 'ack', 'bounce'
] as const;
export type EnvelopeType = typeof ENVELOPE_TYPES[number];

const TYPE_SET = new Set<string>(ENVELOPE_TYPES);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FEATURE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const PAYLOAD_KEYS: Record<EnvelopeType, readonly string[]> = {
  task_request: ['card', 'required_capabilities', 'verification', 'project_id', 'base_commit', 'remote_budget_ceiling', 'deadline_ms', 'correlation_id', 'priority'],
  task_response: ['correlation_id', 'summary', 'status', 'actual_remote_spend', 'verification', 'artifacts'],
  finding: ['summary', 'severity', 'repro', 'evidence_refs'],
  audit_request: ['objective', 'scope', 'acceptance_criteria'],
  audit_result: ['summary', 'outcome', 'evidence_refs'],
  dependency_notice: ['dependency_id', 'status', 'summary'],
  code_change_notice: ['summary', 'project_id', 'base_commit', 'candidate_commit'],
  artifact_offer: ['transfer_id', 'content_type', 'project_id', 'digest', 'size', 'ttl_ms'],
  artifact_request: ['transfer_id'],
  autoreturn: ['finding_id', 'summary', 'generation', 'evidence_refs'],
  status: ['snapshot_seq', 'measured_at', 'inventory', 'resources', 'projects'],
  heartbeat: ['status'],
  cancellation: ['correlation_id', 'reason'],
  ack: ['message_id', 'seq'],
  bounce: ['message_id', 'reason']
};

export interface EnvelopeBudget { tokens: number; usd: number; wall_ms: number; bytes: number }
export interface EnvelopeProvenance {
  workflow_id: string;
  hop_count: number;
  generation: number;
  created_at: number;
  budget: EnvelopeBudget;
  operator_policy: Record<string, unknown>;
}
export interface UnsignedEnvelope {
  team_protocol: 1;
  message_id: string;
  seq: number;
  type: EnvelopeType;
  origin_team: string;
  destination_team: string;
  project: string;
  timestamp: number;
  correlation_id: string;
  parent_task_id: string | null;
  features: string[];
  provenance: EnvelopeProvenance;
  payload: Record<string, unknown>;
}
export interface TeamEnvelope extends UnsignedEnvelope { sig: string }

const TOP_KEYS = ['team_protocol', 'message_id', 'seq', 'type', 'origin_team', 'destination_team', 'project', 'timestamp', 'correlation_id', 'parent_task_id', 'features', 'provenance', 'payload'] as const;
const PROVENANCE_KEYS = ['workflow_id', 'hop_count', 'generation', 'created_at', 'budget', 'operator_policy'] as const;
const BUDGET_KEYS = ['tokens', 'usd', 'wall_ms', 'bytes'] as const;

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8') <= MAX_STRING_BYTES;
  if (Array.isArray(value)) return value.length <= MAX_LIST_ITEMS && value.every((entry) => safeValue(entry, depth + 1));
  if (!value || typeof value !== 'object') return false;
  const object = value as Record<string, unknown>;
  return Object.keys(object).length <= MAX_LIST_ITEMS && Object.values(object).every((entry) => safeValue(entry, depth + 1));
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort().map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])]));
  }
  return value;
}

export function canonicalizeEnvelope(unsigned: UnsignedEnvelope): string {
  return JSON.stringify(canonicalValue(unsigned));
}

export function validateUnsignedEnvelope(value: unknown, negotiatedFeatures: ReadonlySet<string>): value is UnsignedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  if (!exactKeys(e, TOP_KEYS)) return false;
  if (e.team_protocol !== 1 || typeof e.type !== 'string' || !TYPE_SET.has(e.type)) return false;
  if (![e.message_id, e.origin_team, e.destination_team, e.correlation_id].every((id) => typeof id === 'string' && UUID.test(id))) return false;
  if (e.parent_task_id !== null && (typeof e.parent_task_id !== 'string' || !UUID.test(e.parent_task_id))) return false;
  if (typeof e.project !== 'string' || !PROJECT_ID.test(e.project)) return false;
  if (!Number.isSafeInteger(e.seq) || (e.seq as number) < 1 || !Number.isSafeInteger(e.timestamp) || (e.timestamp as number) < 0) return false;
  if (!Array.isArray(e.features) || e.features.length > MAX_FEATURES || !e.features.every((feature) => typeof feature === 'string' && FEATURE.test(feature) && negotiatedFeatures.has(feature))) return false;
  if (!e.features.includes('envelope-v1')) return false;

  if (!e.provenance || typeof e.provenance !== 'object' || Array.isArray(e.provenance)) return false;
  const provenance = e.provenance as Record<string, unknown>;
  if (!exactKeys(provenance, PROVENANCE_KEYS) || typeof provenance.workflow_id !== 'string' || !UUID.test(provenance.workflow_id)) return false;
  if (!Number.isSafeInteger(provenance.hop_count) || (provenance.hop_count as number) < 0 || !Number.isSafeInteger(provenance.generation) || (provenance.generation as number) < 0 || !Number.isSafeInteger(provenance.created_at) || (provenance.created_at as number) < 0) return false;
  if (!provenance.budget || typeof provenance.budget !== 'object' || Array.isArray(provenance.budget)) return false;
  const budget = provenance.budget as Record<string, unknown>;
  if (!exactKeys(budget, BUDGET_KEYS) || !BUDGET_KEYS.every((key) => typeof budget[key] === 'number' && Number.isFinite(budget[key]) && (budget[key] as number) >= 0)) return false;
  if (!provenance.operator_policy || typeof provenance.operator_policy !== 'object' || Array.isArray(provenance.operator_policy) || !safeValue(provenance.operator_policy)) return false;

  if (!e.payload || typeof e.payload !== 'object' || Array.isArray(e.payload)) return false;
  const payload = e.payload as Record<string, unknown>;
  if (!exactKeys(payload, PAYLOAD_KEYS[e.type as EnvelopeType]) || !safeValue(payload)) return false;
  return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_ENVELOPE_BYTES;
}

export function signEnvelope(unsigned: UnsignedEnvelope, privateKeyPem: string, negotiatedFeatures: ReadonlySet<string>): TeamEnvelope {
  if (!validateUnsignedEnvelope(unsigned, negotiatedFeatures)) throw new Error('invalid team envelope');
  const signed = { ...unsigned, sig: signCanonical(privateKeyPem, canonicalizeEnvelope(unsigned)) };
  if (Buffer.byteLength(JSON.stringify(signed), 'utf8') > MAX_ENVELOPE_BYTES) throw new Error('team envelope exceeds size limit');
  return signed;
}

export function verifyEnvelope(value: unknown, pinnedKeys: ReadonlyMap<string, string>, negotiatedFeatures: ReadonlySet<string>): TeamEnvelope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const signed = value as Record<string, unknown>;
  if (!exactKeys(signed, [...TOP_KEYS, 'sig']) || typeof signed.sig !== 'string') return null;
  if (Buffer.byteLength(JSON.stringify(signed), 'utf8') > MAX_ENVELOPE_BYTES) return null;
  const { sig, ...unsigned } = signed;
  if (!validateUnsignedEnvelope(unsigned, negotiatedFeatures)) return null;
  const key = pinnedKeys.get(unsigned.origin_team);
  if (!key || !verifyCanonical(key, canonicalizeEnvelope(unsigned), sig)) return null;
  return signed as unknown as TeamEnvelope;
}

export class EnvelopeReplayGuard {
  private readonly seen = new Set<string>();
  private readonly lastSeq = new Map<string, number>();

  accept(envelope: TeamEnvelope): boolean {
    const key = `${envelope.origin_team}:${envelope.message_id}`;
    if (this.seen.has(key)) return false;
    const previous = this.lastSeq.get(envelope.origin_team) ?? 0;
    if (envelope.seq <= previous) return false;
    this.seen.add(key);
    this.lastSeq.set(envelope.origin_team, envelope.seq);
    return true;
  }
}

export function newMessageId(): string { return randomUUID(); }
