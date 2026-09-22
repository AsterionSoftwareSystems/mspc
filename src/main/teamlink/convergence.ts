/** C11 convergence joins authenticated responses to imported artifacts. It grants no execution
 * authority of its own: every first run still crosses C7's exact ReviewBinding gate. */
import type { TeamQuarantine, ReviewBinding, RunResult, SandboxBackend } from './quarantine';
import type { ArtifactTransferStore } from './transfer';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ConvergenceIdentity {
  peer_team_id: string; correlation_id: string; project_id: string; base_oid: string;
}
export interface ConvergenceArtifact {
  transfer_id: string; transfer_digest: string; candidate_oid: string;
}
export interface ConvergenceResponse extends ConvergenceIdentity {
  status: 'done' | 'failed' | 'partial'; artifacts: ConvergenceArtifact[];
  verification: { method: string; evidence_refs: string[]; outcome: string; reviewer_label?: string };
}
export type ConvergenceDecision =
  | { ok: true; late: boolean; response: ConvergenceResponse }
  | { ok: false; reason: 'identity-mismatch' | 'artifact-mismatch' | 'verification-missing' };

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

export function joinConvergence(expected: ConvergenceIdentity, response: ConvergenceResponse,
  offered: ReadonlyMap<string, ConvergenceArtifact>, localWorkCompleted: boolean): ConvergenceDecision {
  if (response.peer_team_id !== expected.peer_team_id || response.correlation_id !== expected.correlation_id
    || response.project_id !== expected.project_id || response.base_oid !== expected.base_oid) return { ok: false, reason: 'identity-mismatch' };
  if (!response.verification?.method || !response.verification.outcome || !Array.isArray(response.verification.evidence_refs)) return { ok: false, reason: 'verification-missing' };
  const seen = new Set<string>();
  for (const artifact of response.artifacts) {
    const offer = offered.get(artifact.transfer_id);
    if (seen.has(artifact.transfer_id) || !offer || offer.transfer_digest !== artifact.transfer_digest
      || offer.candidate_oid !== artifact.candidate_oid || !HEX40.test(artifact.candidate_oid) || !HEX64.test(artifact.transfer_digest)) {
      return { ok: false, reason: 'artifact-mismatch' };
    }
    seen.add(artifact.transfer_id);
  }
  return { ok: true, late: localWorkCompleted, response: structuredClone(response) };
}

/** Resolves wire claims through two independent local authorities: C6's completed checksummed
 * transfer and C7's caller-pinned quarantine ref. Missing/mismatched local state yields no binding. */
export function locallyImportedArtifacts(identity: ConvergenceIdentity, claimed: readonly ConvergenceArtifact[],
  transfers: ArtifactTransferStore, quarantine: TeamQuarantine): ReadonlyMap<string, ConvergenceArtifact> {
  const local = new Map<string, ConvergenceArtifact>();
  for (const artifact of claimed) {
    const transfer = transfers.view(artifact.transfer_id);
    if (transfer?.status !== 'complete' || transfer.offer.origin !== identity.peer_team_id
      || transfer.offer.correlation_id !== identity.correlation_id || transfer.offer.project !== identity.project_id
      || transfer.offer.sha256 !== artifact.transfer_digest) continue;
    if (!quarantine.hasImported({ team_id: identity.peer_team_id, correlation_id: identity.correlation_id,
      project_id: identity.project_id, transfer_digest: transfer.offer.sha256, base_oid: identity.base_oid, candidate_oid: artifact.candidate_oid })) continue;
    local.set(artifact.transfer_id, structuredClone(artifact));
  }
  return local;
}

/** A remote `passed` report is deliberately ignored as authority. The C7 store revalidates the
 * locally minted review binding (team/correlation/digest/base/candidate/surface) immediately before run. */
export function runConvergedArtifact(quarantine: TeamQuarantine, binding: ReviewBinding, backend?: SandboxBackend): RunResult {
  return backend ? quarantine.run(binding, backend) : quarantine.run(binding);
}

export type ConvergenceChoice = 'ignore' | 'review' | 'incorporate';
export interface ConvergenceRecord {
  identity: ConvergenceIdentity; artifacts: ConvergenceArtifact[]; verification: ConvergenceResponse['verification'];
  late: boolean; settled: boolean; choice: ConvergenceChoice | null; received_at: number;
}
interface ConvergenceState { version: 1; records: Record<string, ConvergenceRecord> }

/** Durable Inbox-side state. Receipt may settle budget, but never chooses incorporation or mints
 * C7 review authority. A late result therefore survives restart next to locally completed work. */
export class TeamConvergenceStore {
  private readonly path: string;
  private state: ConvergenceState;
  constructor(hiveRoot: string, private readonly now: () => number = Date.now) {
    const dir = join(hiveRoot, 'team'); mkdirSync(dir, { recursive: true }); this.path = join(dir, 'convergence-state.json');
    this.state = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) as ConvergenceState : { version: 1, records: {} };
    if (this.state.version !== 1 || !this.state.records) throw new Error('convergence state malformed');
  }
  record(response: ConvergenceResponse, late: boolean, settled: boolean): ConvergenceRecord {
    const prior = this.state.records[response.correlation_id];
    const next: ConvergenceRecord = { identity: { peer_team_id: response.peer_team_id, correlation_id: response.correlation_id,
      project_id: response.project_id, base_oid: response.base_oid }, artifacts: structuredClone(response.artifacts),
      verification: structuredClone(response.verification), late, settled, choice: prior?.choice ?? null, received_at: prior?.received_at ?? this.now() };
    if (prior && JSON.stringify({ ...prior, choice: null, received_at: 0 }) !== JSON.stringify({ ...next, choice: null, received_at: 0 })) throw new Error('convergence correlation conflict');
    return this.mutate(() => { this.state.records[response.correlation_id] = next; return structuredClone(next); });
  }
  decide(correlationId: string, choice: ConvergenceChoice): ConvergenceRecord {
    if (choice === 'incorporate') throw new Error('local review and isolated verification required');
    const record = this.state.records[correlationId]; if (!record) throw new Error('convergence result not found');
    return this.mutate(() => { record.choice = choice; return structuredClone(record); });
  }
  incorporate(correlationId: string, binding: ReviewBinding, quarantine: TeamQuarantine, backend?: SandboxBackend): RunResult {
    const record = this.state.records[correlationId];
    if (!record || record.choice !== 'review') return { ok: false, reason: 'local-review-decision-required' };
    const artifact = record.artifacts.find((a) => a.transfer_digest === binding.transfer_digest && a.candidate_oid === binding.candidate_oid);
    if (!artifact || binding.team_id !== record.identity.peer_team_id || binding.correlation_id !== record.identity.correlation_id
      || binding.project_id !== record.identity.project_id || binding.base_oid !== record.identity.base_oid) return { ok: false, reason: 'convergence-binding-mismatch' };
    const run = runConvergedArtifact(quarantine, binding, backend);
    if (run.ok) this.mutate(() => { record.choice = 'incorporate'; });
    return run;
  }
  snapshot(): ConvergenceRecord[] { return Object.values(this.state.records).map((r) => structuredClone(r)); }
  private mutate<T>(change: () => T): T { const before=structuredClone(this.state); try { const value=change(); this.save(); return value; } catch (error) { this.state=before; throw error; } }
  private save(): void { const tmp = `${this.path}.tmp-${process.pid}`; writeFileSync(tmp, JSON.stringify(this.state, null, 2)+'\n'); renameSync(tmp, this.path); }
}
