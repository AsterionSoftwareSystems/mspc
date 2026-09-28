import { randomUUID } from 'node:crypto';
import type { HiveMessage, HiveRouteExtension } from '../hive';
import { TeamDeliveryStore } from './delivery';
import { signEnvelope, type EnvelopeBudget, type TeamEnvelope, type UnsignedEnvelope } from './envelope';
import { TeamInboundPipeline, type PipelineDecision } from './pipeline';
import { TeamWorkflowStore, type WorkSpend } from './workflow';
import type { OffloadApprovalStamp } from './offload';

export interface TaskRouteMetadata {
  workflow_id: string; correlation_id: string; project_id: string; base_commit: string;
  card: { objective: string; output: string; tools: string[]; boundaries: string[] };
  required_capabilities: string[];
  verification: { acceptance_criteria: string[]; expected_evidence: string[] };
  remote_budget_ceiling: WorkSpend; deadline_ms: number; priority: string;
}

export interface TaskWireDeps {
  delivery: TeamDeliveryStore; workflows: TeamWorkflowStore;
  selfTeamId(): string; resolvePeer(label: string): string | null;
  privateKey(): string; features: ReadonlySet<string>; now(): number;
  enabled(): boolean; measurable(): { tokens: boolean; usd: boolean };
  beforeQueue?(task: TaskRouteMetadata, peerId: string): OffloadApprovalStamp | null;
  onQueued?(peerId: string): void;
  /**
   * t-916: the plain-message path. Separate from the task path on purpose — a message carries no
   * budget, no workflow and no approval, so routing it through `beforeQueue`/`reserve` would demand
   * a reservation for something that spends nothing. Returns the refusal reason, or null on success.
   */
  sendMessage?(peerId: string, message: Readonly<HiveMessage>): string | null;
  /** Why this peer cannot be talked to at all (consent, unknown id). null = it can. */
  peerRefusal?(label: string): string | null;
}

export function outboundTaskAllowed(facts: { stopped: boolean; peerConsent: boolean; selfRole: string; measurable: { tokens: boolean; usd: boolean } }): boolean {
  return !facts.stopped && facts.peerConsent && facts.selfRole === 'orchestrator' && facts.measurable.tokens && facts.measurable.usd;
}

export function inboundTaskBudgetAllowed(envelope: TeamEnvelope): boolean {
  if (envelope.type !== 'task_request') return envelope.type === 'task_response';
  const ceiling = envelope.payload.remote_budget_ceiling as unknown as WorkSpend;
  const budget = envelope.provenance.budget;
  return ['tokens', 'usd', 'wall_ms'].every((key) => typeof ceiling[key as keyof WorkSpend] === 'number'
    && ceiling[key as keyof WorkSpend] <= budget[key as keyof WorkSpend]);
}

export function inboundTaskAllowed(facts: { remoteTaskIn: boolean; stopped: boolean; peerConsent: boolean;
  peerRole: string; selfRole: string; baseKnown: boolean; baseCompatible: boolean; budgetAllowed: boolean }): boolean {
  return facts.remoteTaskIn && !facts.stopped && facts.peerConsent && facts.peerRole === 'orchestrator'
    && facts.selfRole === 'normal' && facts.baseKnown && facts.baseCompatible && facts.budgetAllowed;
}

function object(v: unknown): Record<string, unknown> | null { return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; }
export function parseTaskRouteMetadata(message: Readonly<HiveMessage>): TaskRouteMetadata | null {
  let parsed: unknown; try { parsed = JSON.parse(message.body); } catch { return null; }
  const root = object(parsed), task = object(root?.team_task), card = object(task?.card), verification = object(task?.verification), ceiling = object(task?.remote_budget_ceiling);
  if (!task || !card || !verification || !ceiling) return null;
  const text = (v: unknown) => typeof v === 'string' && v.length > 0;
  const list = (v: unknown) => Array.isArray(v) && v.every(text);
  const amount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (![task.workflow_id, task.correlation_id, task.project_id, task.base_commit, task.priority].every(text)
    || ![card.objective, card.output].every(text) || !list(card.tools) || !list(card.boundaries)
    || !list(task.required_capabilities) || !list(verification.acceptance_criteria) || !list(verification.expected_evidence)
    || ![ceiling.tokens, ceiling.usd, ceiling.wall_ms].every(amount)
    || !Number.isSafeInteger(task.deadline_ms) || (task.deadline_ms as number) <= 0) return null;
  return structuredClone(task) as unknown as TaskRouteMetadata;
}

/** Synchronous core routing seam: returning true means the signed bytes are durably queued. */
export function createTaskRouteExtension(deps: TaskWireDeps): HiveRouteExtension {
  return ({ team, message }) => {
    const task = parseTaskRouteMetadata(message);
    // t-916 2g (Ryan's H3b): the MESSAGE path is decided BEFORE the task gate, for any role.
    // Measured by him with a real sender: `deps.enabled()` includes `outboundTaskAllowed`, which
    // requires `selfRole === 'orchestrator'` — so a plain message from an ordinary agent fell
    // through to a bare `false` and the operator was told the agent did not exist. Sending a
    // sentence to a paired team is not the same permission as dispatching WORK to it, and gating
    // the first behind the second is what made the feature look absent.
    if (!task && deps.sendMessage) {
      const refusal = deps.peerRefusal?.(team);
      if (refusal) return { ok: false as const, reason: refusal };
      const messagePeer = deps.resolvePeer(team);
      if (!messagePeer) return { ok: false as const, reason: `no paired team answers to "${team}"` };
      const sent = deps.sendMessage(messagePeer, message);
      return sent === null ? true : { ok: false as const, reason: sent };
    }
    if (!deps.enabled()) return false;
    const peer = deps.resolvePeer(team);
    if (!peer || !task) return false;
    const approval = deps.beforeQueue?.(task, peer);
    if (!approval) return false;
    if (!deps.measurable().tokens || !deps.measurable().usd) return false;
    const sequence = deps.delivery.nextSequence(), now = deps.now(), selfTeam = deps.selfTeamId();
    const budget: EnvelopeBudget = { ...task.remote_budget_ceiling, bytes: Buffer.byteLength(message.body, 'utf8') };
    const unsigned: UnsignedEnvelope = {
      team_protocol: 1, message_id: randomUUID(), seq: sequence, type: 'task_request',
      origin_team: selfTeam, destination_team: peer, project: task.project_id,
      timestamp: now, correlation_id: task.correlation_id, parent_task_id: null,
      features: [...deps.features], provenance: { workflow_id: task.workflow_id, hop_count: 0,
        generation: 0, created_at: now, budget, operator_policy: { routed_hive_message_id: message.id } },
      payload: { card: task.card, required_capabilities: task.required_capabilities,
        verification: task.verification, project_id: task.project_id, base_commit: task.base_commit,
        remote_budget_ceiling: task.remote_budget_ceiling, deadline_ms: task.deadline_ms,
        correlation_id: task.correlation_id, priority: task.priority, offload_approval: approval }
    };
    let envelope: TeamEnvelope;
    try { envelope = signEnvelope(unsigned, deps.privateKey(), deps.features); }
    catch { return false; }
    // Validate/sign before reserving so malformed metadata cannot strand budget. Reservation is
    // immediately followed by the atomic durable enqueue; any enqueue failure keeps the reserve
    // conservatively held rather than making the same money available twice.
    const reserved = deps.workflows.reserve(task.workflow_id, task.correlation_id, task.remote_budget_ceiling, deps.measurable(),
      { peer_team_id: peer, project_id: task.project_id, destination_team_id: selfTeam });
    if (!reserved.ok) return false;
    try { deps.delivery.enqueue(envelope); }
    catch { return false; }
    deps.onQueued?.(peer);
    return true;
  };
}

export function settleTaskResponse(workflows: TeamWorkflowStore, envelope: TeamEnvelope) {
  if (envelope.type !== 'task_response') return { ok: false as const, reason: 'not-task-response' as const };
  return workflows.settle(envelope.provenance.workflow_id, envelope.correlation_id,
    envelope.payload.actual_remote_spend as unknown as WorkSpend,
    { peer_team_id: envelope.origin_team, project_id: envelope.project, destination_team_id: envelope.destination_team });
}

/** Authenticated receive boundary. Pipeline persistence/policy always runs, but incorporation
 * policy never controls accounting: a late or locally rejected response still spends the remote
 * reservation, while correlation identity makes replays/different message ids idempotent. */
export function receiveTaskEnvelope(
  pipeline: TeamInboundPipeline,
  workflows: TeamWorkflowStore,
  envelope: TeamEnvelope
): { decision: PipelineDecision; settlement: ReturnType<typeof settleTaskResponse> | null } {
  const decision = pipeline.receive(envelope);
  const settlement = envelope.type === 'task_response' ? settleTaskResponse(workflows, envelope) : null;
  return { decision, settlement };
}
