/** C11 convergence joins authenticated responses to imported artifacts. It grants no execution
 * authority of its own: every first run still crosses C7's exact ReviewBinding gate. */
import type { TeamQuarantine, ReviewBinding, RunResult, SandboxBackend } from './quarantine';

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

/** A remote `passed` report is deliberately ignored as authority. The C7 store revalidates the
 * locally minted review binding (team/correlation/digest/base/candidate/surface) immediately before run. */
export function runConvergedArtifact(quarantine: TeamQuarantine, binding: ReviewBinding, backend?: SandboxBackend): RunResult {
  return backend ? quarantine.run(binding, backend) : quarantine.run(binding);
}
