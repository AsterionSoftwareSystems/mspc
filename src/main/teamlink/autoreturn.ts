/** C6 correlation registry for the Phase-3 finding → AutoReturn → audit loop. Data only. */
import type { TeamEnvelope } from './envelope';
import { normalizedFindingFingerprint, PIPELINE_LIMITS } from './pipeline';

export const AUTORETURN_TYPES = ['finding', 'autoreturn', 'audit_request', 'audit_result'] as const;
export type AutoReturnType = typeof AUTORETURN_TYPES[number];

export interface AutoReturnLink {
  workflow_id: string;
  correlation_id: string;
  origin_team: string;
  destination_team: string;
  generation: number;
  type: AutoReturnType;
  finding_fingerprint?: string;
}

export type AutoReturnDecision =
  | { accepted: true; link: AutoReturnLink }
  | { accepted: false; reason: 'unsupported-type' | 'generation-limit' | 'correlation-mismatch' | 'duplicate' };

export class AutoReturnRegistry {
  private readonly links = new Map<string, AutoReturnLink[]>();
  private readonly messages = new Set<string>();

  register(envelope: TeamEnvelope): AutoReturnDecision {
    if (!AUTORETURN_TYPES.includes(envelope.type as AutoReturnType)) return { accepted: false, reason: 'unsupported-type' };
    if (envelope.provenance.generation > PIPELINE_LIMITS.maxGeneration) return { accepted: false, reason: 'generation-limit' };
    const messageKey = `${envelope.origin_team}:${envelope.message_id}`;
    if (this.messages.has(messageKey)) return { accepted: false, reason: 'duplicate' };
    const prior = this.links.get(envelope.correlation_id) ?? [];
    if (prior.some((link) => link.workflow_id !== envelope.provenance.workflow_id)) return { accepted: false, reason: 'correlation-mismatch' };
    if (prior.length && envelope.provenance.generation <= prior[prior.length - 1].generation) return { accepted: false, reason: 'correlation-mismatch' };
    const findingFingerprint = envelope.type === 'finding' ? normalizedFindingFingerprint(envelope) : null;
    const link: AutoReturnLink = {
      workflow_id: envelope.provenance.workflow_id, correlation_id: envelope.correlation_id,
      origin_team: envelope.origin_team, destination_team: envelope.destination_team,
      generation: envelope.provenance.generation, type: envelope.type as AutoReturnType,
      ...(findingFingerprint ? { finding_fingerprint: findingFingerprint } : {})
    };
    this.messages.add(messageKey);
    this.links.set(envelope.correlation_id, [...prior, link]);
    return { accepted: true, link: structuredClone(link) };
  }

  correlation(correlationId: string): AutoReturnLink[] {
    return structuredClone(this.links.get(correlationId) ?? []);
  }
}
