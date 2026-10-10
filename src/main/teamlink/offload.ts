/** C10 offload proposal authority. This store decides whether a request MAY enter C9's
 * signed/durable wire; it never executes remote-authored text and never changes kanban state. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkSpend } from './workflow';
import type { TeamEnvelope } from './envelope';
import type { SendResult, TeamDeliveryStore } from './delivery';

import { RESULT_BRANCH, resultBranchFor } from './resultBranch';

export const MAX_OFFLOAD_DEADLINE_MS = 24 * 60 * 60 * 1000;
export const AUTO_GLOBAL_LIMIT = 1;
export const AUTO_WORKFLOW_LIMIT = 1;

export interface OffloadCard {
  objective: string;
  output: string;
  tools: string[];
  boundaries: string[];
}
export interface OffloadVerification { acceptance_criteria: string[]; expected_evidence: string[] }
export interface OffloadProposalFields {
  workflow_id: string;
  card_id: string;
  destination_team_id: string;
  required_capabilities: string[];
  project_id: string;
  base_commit: string;
  remote_budget_ceiling: WorkSpend;
  deadline_ms: number;
  card: OffloadCard;
  verification: OffloadVerification;
}
export type OffloadMode = 'manual' | 'auto';
export type DelegatedState = 'proposed' | 'approved' | 'queued' | 'accepted' | 'running'
  | 'overdue' | 'deadline-uncertain' | 'rejected' | 'cancelled' | 'completed' | 'abandoned';
export interface OffloadProposal extends OffloadProposalFields {
  proposal_id: string;
  /**
   * t-810 — the branch this card's result must arrive on, fixed when the offer is made.
   *
   * It lives on the RECORD and not in `OffloadProposalFields` for a reason worth keeping: the
   * fields are what `proposalDigest` covers and what the operator approves, and they are digested
   * BEFORE a `proposal_id` exists. A value derived from the id cannot be part of the thing the id
   * is assigned to. Putting it here also means adding it perturbs no stored digest and invalidates
   * no approval stamp.
   *
   * `null` means this proposal's id is not one we can name a branch from (it predates the rule, or
   * is not a UUID). Nothing downstream treats null as permission: `bundleCandidate` refuses any
   * branch that is not `RESULT_BRANCH`, so an unnameable proposal simply returns no artifact.
   */
  result_branch: string | null;
  revision: number;
  digest: string;
  mode: OffloadMode;
  reason: string;
  state: DelegatedState;
  created_at: number;
  decided_at: number | null;
  deadline_at: number | null;
  dispatched_at: number | null;
  cancellation_requested: boolean;
}
export interface OffloadApprovalStamp { proposal_id: string; revision: number; digest: string }
interface OffloadState { version: 1; saved_at: number; proposals: Record<string, OffloadProposal> }

export interface ClassifierFacts {
  has_credentials: boolean;
  has_human_qa: boolean;
  requires_local_paths: boolean;
  is_release_cut: boolean;
  result_verifiable: boolean;
  /**
   * t-2006 (Kelly's hardening): the card is finished. Unlike the four facts above it is NOT the
   * operator's to assert — it is read from the ledger in `offloadFactsFor`, the same way
   * `has_human_qa` is, because the board's own record of a card's status is not a UI opinion.
   *
   * It exists because t-2006 made `done` the human's "stop asking", which stopped `has_human_qa`
   * from refusing a done card that still carried an open ask. That was argued as harmless on the
   * grounds that "done is not an offload target anyway" — and Kelly's review found that claim was
   * nowhere in the code: nothing between here and dispatch read `status`. This is the claim.
   */
  is_done: boolean;
}
export type ClassifyResult = { ok: true } | { ok: false; reason: 'not-self-contained' | 'credentials' | 'human-qa' | 'local-paths' | 'release-cut' | 'unverifiable-result' | 'card-done' };
export interface AutoRouteFacts {
  auto_route: boolean;
  emergency_stop: boolean;
  peer_allowed: boolean;
  scope_allowed: boolean;
  budget_available: boolean;
  capability_available: boolean;
  classifier: ClassifyResult;
}
export type DispatchDecision = { ok: true; proposal: OffloadProposal } | { ok: false; reason: 'not-approved' | 'approval-digest-mismatch' | 'deadline-uncertain' | 'overdue' | 'cancelled' | 'emergency-stop' | 'permission-revoked' | 'budget-unavailable' };

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const nonempty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const clone = <T>(v: T): T => structuredClone(v);
const terminal = new Set<DelegatedState>(['rejected', 'cancelled', 'completed', 'abandoned']);
const occupiesAutoSlot = (p: OffloadProposal): boolean => p.mode === 'auto' && !terminal.has(p.state);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
export function proposalDigest(fields: OffloadProposalFields, revision: number): string {
  const exact: OffloadProposalFields = {
    workflow_id: fields.workflow_id, card_id: fields.card_id, destination_team_id: fields.destination_team_id,
    required_capabilities: fields.required_capabilities, project_id: fields.project_id, base_commit: fields.base_commit,
    remote_budget_ceiling: fields.remote_budget_ceiling, deadline_ms: fields.deadline_ms, card: fields.card,
    verification: fields.verification
  };
  return createHash('sha256').update(canonical({ revision, ...exact })).digest('hex');
}

export function classifyOffload(fields: OffloadProposalFields, facts: ClassifierFacts): ClassifyResult {
  if (!nonempty(fields.card.objective) || !nonempty(fields.card.output) || fields.card.tools.length === 0
    || fields.card.boundaries.length === 0 || !nonempty(fields.project_id) || !/^[0-9a-f]{7,64}$/i.test(fields.base_commit)) return { ok: false, reason: 'not-self-contained' };
  // First among the fact gates, and deliberately so: the others ask whether the WORK can be
  // described and shipped, while this one says there is no work left to ship. It is also the only
  // one of them the operator cannot talk their way past.
  if (facts.is_done) return { ok: false, reason: 'card-done' };
  if (facts.has_credentials) return { ok: false, reason: 'credentials' };
  if (facts.has_human_qa) return { ok: false, reason: 'human-qa' };
  if (facts.requires_local_paths) return { ok: false, reason: 'local-paths' };
  if (facts.is_release_cut) return { ok: false, reason: 'release-cut' };
  if (!facts.result_verifiable || fields.verification.acceptance_criteria.length === 0 || fields.verification.expected_evidence.length === 0) return { ok: false, reason: 'unverifiable-result' };
  return { ok: true };
}

function validFields(v: OffloadProposalFields): boolean {
  return !!v && [v.workflow_id, v.card_id, v.destination_team_id, v.project_id, v.base_commit].every(nonempty)
    && Array.isArray(v.required_capabilities) && v.required_capabilities.every(nonempty)
    && finite(v.deadline_ms) && v.deadline_ms > 0 && v.deadline_ms <= MAX_OFFLOAD_DEADLINE_MS
    && !!v.remote_budget_ceiling && [v.remote_budget_ceiling.tokens, v.remote_budget_ceiling.usd, v.remote_budget_ceiling.wall_ms].every(finite)
    && !!v.card && Array.isArray(v.card.tools) && Array.isArray(v.card.boundaries)
    && !!v.verification && Array.isArray(v.verification.acceptance_criteria) && Array.isArray(v.verification.expected_evidence);
}
function validProposal(id: string, p: OffloadProposal): boolean {
  return !!p && p.proposal_id === id && validFields(p) && Number.isSafeInteger(p.revision) && p.revision > 0
    && p.digest === proposalDigest(p, p.revision) && (p.mode === 'manual' || p.mode === 'auto') && nonempty(p.reason)
    && finite(p.created_at) && (p.decided_at === null || finite(p.decided_at)) && (p.deadline_at === null || finite(p.deadline_at))
    && (p.dispatched_at === null || finite(p.dispatched_at)) && typeof p.cancellation_requested === 'boolean'
    // t-810: TOLERANT ON LOAD BY DESIGN. A proposal written before this field existed is still a
    // valid proposal — rejecting it here would quietly drop live delegations on upgrade, which is
    // a worse failure than a missing audit string. `undefined` is normalised to null on read.
    && (p.result_branch === undefined || p.result_branch === null || RESULT_BRANCH.test(p.result_branch));
}

export class TeamOffloadStore {
  private readonly dir: string;
  private readonly path: string;
  private state: OffloadState;
  private clockUncertain = false;

  constructor(hiveRoot: string, private readonly now: () => number = Date.now) {
    this.dir = join(hiveRoot, 'team'); this.path = join(this.dir, 'offload-state.json'); mkdirSync(this.dir, { recursive: true });
    this.state = this.read();
    const current = now();
    if (current < this.state.saved_at) {
      this.clockUncertain = true;
      for (const p of Object.values(this.state.proposals)) if (!terminal.has(p.state)) p.state = 'deadline-uncertain';
      this.save();
    }
  }

  propose(proposalId: string, fields: OffloadProposalFields, mode: OffloadMode, reason: string,
    classifier: ClassifyResult, auto?: AutoRouteFacts): OffloadProposal {
    if (!nonempty(proposalId) || !validFields(fields) || !nonempty(reason)) throw new Error('invalid offload proposal');
    if (!classifier.ok) throw new Error(`not offloadable: ${classifier.reason}`);
    const prior = this.state.proposals[proposalId]; const revision = (prior?.revision ?? 0) + 1;
    if (mode === 'auto') {
      if (!auto || !auto.auto_route || auto.emergency_stop || !auto.peer_allowed || !auto.scope_allowed || !auto.budget_available || !auto.capability_available || !auto.classifier.ok) throw new Error('auto-route policy refused');
      const active = Object.values(this.state.proposals).filter(occupiesAutoSlot);
      const workflowOccupied = Object.values(this.state.proposals).some((p) => p.workflow_id === fields.workflow_id && !terminal.has(p.state));
      if (active.length >= AUTO_GLOBAL_LIMIT || workflowOccupied) throw new Error('auto-route slot unavailable');
    }
    const created = this.now();
    const p: OffloadProposal = { ...clone(fields), proposal_id: proposalId, result_branch: resultBranchFor(proposalId), revision, digest: proposalDigest(fields, revision), mode, reason,
      state: mode === 'auto' ? 'approved' : 'proposed', created_at: created, decided_at: mode === 'auto' ? created : null,
      deadline_at: mode === 'auto' ? created + fields.deadline_ms : null, dispatched_at: null, cancellation_requested: false };
    return this.mutate(() => { this.state.proposals[proposalId] = p; return clone(p); });
  }

  approve(proposalId: string, revision: number, digest: string): OffloadProposal {
    const p = this.required(proposalId);
    if (p.state !== 'proposed' || p.revision !== revision || p.digest !== digest) throw new Error('proposal revision/digest mismatch');
    return this.mutate(() => { const now = this.now(); p.state = 'approved'; p.decided_at = now; p.deadline_at = now + p.deadline_ms; return clone(p); });
  }
  reject(proposalId: string, revision: number, digest: string): OffloadProposal {
    const p = this.required(proposalId);
    if (p.state !== 'proposed' || p.revision !== revision || p.digest !== digest) throw new Error('proposal revision/digest mismatch');
    return this.mutate(() => { p.state = 'rejected'; p.decided_at = this.now(); return clone(p); });
  }
  requestCancel(proposalId: string, revision: number, digest: string): OffloadProposal { const p = this.required(proposalId); if (p.revision !== revision || p.digest !== digest) throw new Error('proposal revision/digest mismatch'); return this.mutate(() => { p.cancellation_requested = true; if (p.dispatched_at === null) p.state = 'cancelled'; return clone(p); }); }
  mark(proposalId: string, state: Extract<DelegatedState, 'accepted' | 'running' | 'completed' | 'abandoned'>): OffloadProposal { const p = this.required(proposalId); if (terminal.has(p.state)) throw new Error('proposal is terminal'); return this.mutate(() => { p.state = state; return clone(p); }); }

  beforeDispatch(proposalId: string, approvedDigest: string, facts: { emergency_stop: boolean; permission_current: boolean; budget_available: boolean }): DispatchDecision {
    const p = this.required(proposalId);
    if (this.clockUncertain || p.state === 'deadline-uncertain') return { ok: false, reason: 'deadline-uncertain' };
    if (p.cancellation_requested || p.state === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (facts.emergency_stop) return { ok: false, reason: 'emergency-stop' };
    if (!facts.permission_current) return { ok: false, reason: 'permission-revoked' };
    if (!facts.budget_available) return { ok: false, reason: 'budget-unavailable' };
    if (!['approved', 'queued'].includes(p.state)) return { ok: false, reason: 'not-approved' };
    if (p.digest !== approvedDigest) return { ok: false, reason: 'approval-digest-mismatch' };
    if (p.deadline_at === null || this.now() >= p.deadline_at) { this.mutate(() => { p.state = 'overdue'; }); return { ok: false, reason: 'overdue' }; }
    return this.mutate(() => { p.state = 'queued'; return { ok: true, proposal: clone(p) } as const; });
  }
  markDispatched(proposalId: string): OffloadProposal { const p = this.required(proposalId); if (p.state !== 'queued') throw new Error('proposal not queued'); return this.mutate(() => { p.dispatched_at = this.now(); return clone(p); }); }
  sweep(): OffloadProposal[] { const now = this.now(); const due = Object.values(this.state.proposals).some((p) => !terminal.has(p.state) && p.deadline_at !== null && now >= p.deadline_at && p.state !== 'overdue'); if (due) this.mutate(() => { for (const p of Object.values(this.state.proposals)) if (!terminal.has(p.state) && p.deadline_at !== null && now >= p.deadline_at && p.state !== 'overdue') p.state = 'overdue'; }); return this.inbox(); }
  inbox(): OffloadProposal[] { return Object.values(this.state.proposals).sort((a, b) => b.created_at - a.created_at).map(clone); }
  snapshot(proposalId: string): OffloadProposal | null { const p = this.state.proposals[proposalId]; return p ? clone(p) : null; }

  private required(id: string): OffloadProposal { const p = this.state.proposals[id]; if (!p) throw new Error('proposal not found'); return p; }
  private mutate<T>(change: () => T): T { const before = clone(this.state); try { const result = change(); this.save(); return result; } catch (error) { this.state = before; throw error; } }
  private read(): OffloadState {
    if (!existsSync(this.path)) return { version: 1, saved_at: this.now(), proposals: {} };
    const value = JSON.parse(readFileSync(this.path, 'utf8')) as OffloadState;
    if (value?.version !== 1 || !finite(value.saved_at) || !value.proposals || !Object.entries(value.proposals).every(([id, p]) => validProposal(id, p))) throw new Error('offload state malformed');
    return value;
  }
  private save(): void { this.state.saved_at = this.now(); const tmp = `${this.path}.tmp-${process.pid}`; writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8'); renameSync(tmp, this.path); }
}

export async function drainOffloadPeer(args: {
  delivery: TeamDeliveryStore; offload: TeamOffloadStore; peerId: string;
  peer: () => { addresses: { host: string; port: number }[]; pubkey: string; orchestrationConsent?: boolean } | undefined;
  facts: (envelope: TeamEnvelope) => { layer_current: boolean; emergency_stop: boolean; peer_comm: boolean; remote_task_out: boolean; budget_available: boolean };
  send: (envelope: TeamEnvelope, peer: { addresses: { host: string; port: number }[]; pubkey: string }) => Promise<SendResult>;
}): Promise<void> {
  await args.delivery.drainPeer(args.peerId, Boolean(args.peer()?.addresses[0]), async (envelope) => {
    const peer = args.peer(), address = peer?.addresses[0], facts = args.facts(envelope);
    if (!peer || !address || !facts.layer_current) return { kind: 'no-ack', error: 'peer offline' };
    // t-940 H2 (Ryan, measured through the REAL queue, drain, signer and receiver at 787b06e08) —
    // A MESSAGE IS NOT A TASK, and this function used to demand a task's paperwork from both.
    //
    // What he measured: the IPC returned success, the envelope went on the queue, and the drain
    // bounced it with "offload approval missing" — zero sends, nothing on the wire, and the
    // operator told it had been sent. That is the whole of the operator's third complaint, still
    // there after the per-peer permission came off the send path: the refusal had simply moved one
    // layer down, out of sight of the screen that reported success.
    //
    // A plain message carries no `offload_approval` because it reserves no budget, belongs to no
    // workflow and was never proposed — the send path says so in as many words. Giving it one to
    // satisfy this check would be inventing a proposal for something nobody proposed.
    //
    // WHAT STILL STOPS A MESSAGE, and it is every gate that has a control on screen: the emergency
    // stop, peer communication, and the peer still being one we are paired with (the `peer()`
    // lookup above — an unpaired peer never gets here). The TASK branch below is untouched: its
    // approval, its digest, its `permission_current` and its budget all stay exactly as they were.
    if (envelope.type === 'message') {
      if (facts.emergency_stop) return { kind: 'bounced', reason: 'emergency-stop' };
      if (!facts.peer_comm) return { kind: 'bounced', reason: 'peer communication is off on this machine' };
      return args.send(envelope, peer);
    }
    const approval = envelope.payload.offload_approval as OffloadApprovalStamp | undefined;
    if (!approval || approval.proposal_id !== envelope.correlation_id) return { kind: 'bounced', reason: 'offload approval missing' };
    const current = args.offload.snapshot(approval.proposal_id);
    if (!current || current.revision !== approval.revision || current.digest !== approval.digest) return { kind: 'bounced', reason: 'approval-digest-mismatch' };
    const dispatch = args.offload.beforeDispatch(approval.proposal_id, approval.digest, {
      emergency_stop: facts.emergency_stop,
      permission_current: facts.peer_comm && facts.remote_task_out && peer.orchestrationConsent === true,
      budget_available: facts.budget_available
    });
    if (!dispatch.ok) return { kind: 'bounced', reason: dispatch.reason };
    const result = await args.send(envelope, peer);
    args.offload.markDispatched(approval.proposal_id);
    return result;
  });
}
