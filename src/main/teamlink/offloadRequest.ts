/**
 * t-798 — the OUTBOUND entry point: how a local kanban card becomes an offload proposal.
 *
 * Jim's DoD audit (t-795, rev 3) put it plainly: on `ae72e9d` a task cannot LEAVE. Everything
 * downstream of this file exists and is tested — `classifyOffload`, `TeamOffloadStore.propose`,
 * the Inbox rows with Approve/Reject/Cancel, the digest-bound route seam, the signed wire — but
 * `propose()` has no caller outside tests. No proposal is ever created, so `beforeQueue`
 * (index.ts) looks one up by `correlation_id`, finds nothing, and returns null. Outbound is dark
 * not because a gate refuses it, but because nothing ever knocks.
 *
 * This module is the knock, and only the knock. It decides NOTHING about authority: it does not
 * consult consent, roles, emergency stop or budget windows — those gates already exist and stay
 * exactly where they are. What it owns is the one thing that had no owner: turning "this card,
 * to that machine" into the `OffloadProposalFields` the store will accept, or saying precisely
 * why it cannot.
 *
 * THREE DESIGN POINTS WORTH THE WORDS:
 *
 * 1. A FAILURE IS A VALUE, NEVER AN EXCEPTION (the house rule from `persistThenApply`, and
 *    `baseVerify`'s three-state rule one layer up). An operator who picked a card and a machine
 *    and got nothing back concludes the feature is broken. Every refusal here names itself, and
 *    the ones that come from `classifyOffload` are passed through under their own names rather
 *    than flattened into "invalid".
 *
 * 2. `project_id` IS MINTED, NOT INVENTED. god's contract (2026-09-23): it is the OID of the
 *    repository's ROOT COMMIT, identical in every clone regardless of local path or remote URL.
 *    B resolves it back to one of ITS registered clones. So this file mints with the SAME shared
 *    helper B verifies with (`projectId.ts`, t-776) — a second implementation here would be a
 *    second contract, and the failure would only ever show on two real machines.
 *
 * 3. THE REPOSITORY MUST BE REGISTERED. god's bar on the inbound side ("a guessed path in an
 *    envelope is not a repository") is worth just as much going out: a card offloaded from a repo
 *    the operator never registered mints a `project_id` that B has no way to resolve, and the
 *    failure surfaces on the far machine as `absent` — the hardest place to diagnose it. Refuse
 *    here, where the operator is standing.
 *
 * WHAT IS DELIBERATELY NOT HERE: the description itself. A kanban card carries a title and notes;
 * it does not carry tools, boundaries, acceptance criteria or expected evidence, and INVENTING
 * them is the one thing that would make this dangerous — a vacuous proposal that classifies as
 * self-contained and sends a machine off to do something nobody specified. The operator supplies
 * them, and an empty one is refused by `classifyOffload` under its own reason.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { BaseVerifyDeps } from './baseVerify';
import { OID } from './baseVerify';
import { rootCommitOf } from './projectId';
import { hasOpenAsk, isDoneCard, isOpenAskEntry } from '../../shared/humanQA';
import { classifyOffload, type ClassifierFacts, type ClassifyResult, type OffloadProposalFields } from './offload';
import { measurableFrom, type UsageSnapshot } from './remoteTaskResponse';
import type { WorkSpend } from './workflow';

/** What the operator fills in. The card supplies none of this, which is the point. */
export interface OffloadDescription {
  objective: string;
  output: string;
  tools: string[];
  boundaries: string[];
  acceptance_criteria: string[];
  expected_evidence: string[];
}

export interface OffloadRequest {
  /** The local kanban card being offloaded. */
  card_id: string;
  /** The paired peer's team id, as the operator picked it. */
  destination_team_id: string;
  /** The repository the work is against. Must be one of `registeredRepos`. */
  repo_path: string;
  description: OffloadDescription;
  required_capabilities: string[];
  remote_budget_ceiling: WorkSpend;
  deadline_ms: number;
}

export type OffloadRequestRefusal =
  /** The request itself is malformed — a missing card id, peer, or budget. */
  | 'invalid-request'
  /** The repo is not in `registeredRepos`. B could never resolve what we would mint. */
  | 'repo-not-registered'
  /** git could not name the root commit: no repo, no git, no permission. Never "no project". */
  | 'project-undeterminable'
  /** git could not name HEAD. Same three-state rule: not "no base". */
  | 'base-undeterminable'
  /** `classifyOffload` refused, under its own name. */
  | ClassifyRefusal;

type ClassifyRefusal = Extract<ClassifyResult, { ok: false }>['reason'];

export type OffloadRequestResult =
  | { ok: true; proposal_id: string; workflow_id: string; fields: OffloadProposalFields }
  | { ok: false; reason: OffloadRequestRefusal };

const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const list = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * One workflow per card: the budget account a card's remote attempts are charged to. Stable, so
 * a second attempt on the same card is accounted against the same ceiling rather than a fresh one.
 */
export function workflowIdForCard(cardId: string): string {
  return `offload:${cardId}`;
}

/**
 * Stable per (card, peer): re-proposing the same card to the same machine is a REVISION of the
 * same proposal, not a second one. That is what makes C10's digest binding do its job — an
 * approval the operator gave to the previous wording cannot carry over to new wording, because
 * the revision moves and the digest with it. A random id would instead leave the old approved
 * proposal sitting there, dispatchable.
 *
 * It doubles as the `correlation_id`: the route seam looks the proposal up by exactly that.
 */
export function proposalIdFor(cardId: string, destinationTeamId: string): string {
  return createHash('sha256').update(`${workflowIdForCard(cardId)}\u0000${cardId}\u0000${destinationTeamId}`).digest('hex').slice(0, 32);
}

function registered(repoPath: string, registeredRepos: readonly string[]): boolean {
  const wanted = resolve(repoPath);
  return registeredRepos.some((candidate) => text(candidate) && resolve(candidate) === wanted);
}

/** `git rev-parse HEAD`, under the three-state rule: an unanswerable git is not an absent base. */
function headCommit(deps: BaseVerifyDeps, repoPath: string): string | null {
  let run;
  try { run = deps.git(repoPath, ['rev-parse', 'HEAD']); } catch { return null; }
  if (run.status !== 0) return null;
  const oid = run.stdout.trim();
  return OID.test(oid) ? oid.toLowerCase() : null;
}

/**
 * t-798 — can THIS machine account for what it is about to reserve?
 *
 * `measurable()` in the route seam was the literal `{ tokens: false, usd: false }`, and since
 * `outboundTaskAllowed` requires both, outbound was off by construction no matter how the app was
 * configured — the mirror image of the two constants t-776 removed on the inbound side.
 *
 * Stanley's `measurableFrom` (t-797) answers it for ONE sample, and the rule that matters is his:
 * the answer is derived from a SAMPLE, never declared, because "can we measure" and "did we
 * measure" must not be allowed to disagree. His trap, which this function exists to respect: the
 * Codex usage path reports `usd: 0` meaning UNKNOWN, not free, so the absence of a cost basis is
 * `null` and a genuine zero stays `0`.
 *
 * WHAT IS MINE TO DECIDE, and I want it visible rather than buried: a machine has several agents,
 * so several samples, and `measurableFrom` takes one. This ORs FULL measurability across samples —
 * the machine can account if at least one sample proves it counts BOTH tokens and dollars.
 *
 * The two alternatives are both worse, and for opposite reasons:
 *   - OR-ing the FIELDS separately would let tokens from one agent and dollars from another
 *     combine into a machine that can price a task. It cannot; no single agent proved it.
 *   - AND-ing across agents would let one idle or misconfigured agent switch outbound off for the
 *     whole machine, with nothing on screen explaining why.
 * A Codex-only machine still reports `usd: false` and still cannot send, which is Stanley's
 * intended answer and not a limitation to route around.
 */
export function machineMeasurable(samples: Iterable<UsageSnapshot | null>): { tokens: boolean; usd: boolean } {
  for (const sample of samples) {
    const one = measurableFrom(sample);
    if (one.tokens && one.usd) return one;
  }
  return { tokens: false, usd: false };
}

/**
 * How stale a usage reading may be and still count as evidence that this machine can account.
 *
 * Jim's N1: the first cut walked EVERY registry entry and never looked at the sample's age, so a
 * machine could be "measurable" on the strength of one long-archived agent's transcript from weeks
 * ago. The comment said "an agent here, now, can account for this"; the code said "an agent once
 * did". Seven days is deliberately generous — this is a liveness floor against a dead agent's
 * leftovers, not a rate limit, and a machine idle over a long weekend must not lose the ability
 * to send work.
 */
export const MEASURABLE_SAMPLE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** A sample with the age the freshness rule needs. `ts` is epoch ms, as `AgentUsageSample` has it. */
export interface DatedUsageSnapshot extends UsageSnapshot { ts?: number | null }

/**
 * The same OR-of-full-measurability, restricted to agents that are HERE and NOW (Jim's N1).
 *
 * `archived` is taken from the registry rather than inferred, and a sample with no `ts` at all is
 * refused rather than trusted: an undated reading cannot be shown to be recent, and the whole
 * point of deriving this from a sample instead of a declaration is that the evidence has to be
 * real. Same direction as every other refusal on this card — absence is not a permissive default.
 */
export function liveMachineMeasurable(
  entries: Iterable<{ archived?: boolean; sample: DatedUsageSnapshot | null }>,
  now: number,
  maxAgeMs: number = MEASURABLE_SAMPLE_MAX_AGE_MS
): { tokens: boolean; usd: boolean } {
  const fresh: Array<UsageSnapshot | null> = [];
  for (const entry of entries) {
    if (entry.archived === true) continue;
    const ts = entry.sample?.ts;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) continue;
    // A reading from the future is not fresh either — it is a clock nobody can vouch for.
    if (ts > now || now - ts > maxAgeMs) continue;
    fresh.push(entry.sample);
  }
  return machineMeasurable(fresh);
}

/**
 * "This card is waiting on the human" — THE SAME PREDICATE THE FLOOR USES.
 *
 * Jim's N2: my first cut asked `!('a' in entry)`, and that disagreed with the floor's own
 * `openQuestion` (`TasksKanban.tsx`) in two places. One was harmless (a DISMISSED ask blocked
 * offload here while ASK ME considers it resolved — stricter). The other pointed the wrong way:
 * an entry with `a: ''` read as ANSWERED here and as OPEN on the ASK ME board, so a card the floor
 * was still showing as waiting on the human could have been shipped to another machine.
 *
 * t-2006: it is no longer duplicated. The old note here said the copy existed "for the
 * process-boundary reason ... main cannot import a renderer module" — true of a renderer module,
 * and the reason evaporates once the rule lives in `src/shared`. `shared/humanQA` is now the one
 * definition, imported by this gate, the kanban, the ASK ME pile and the archiver, so the drift
 * this header documents cannot happen again. Re-exported under the old name because the
 * cross-checking test and `offloadFactsFor` below both call it that.
 */
export const isOpenAsk = isOpenAskEntry;

/**
 * The classifier facts, with the ONE bit the renderer does not get to assert.
 *
 * A card waiting on the human must never be shipped to another machine, and the floor already
 * KNOWS which cards those are — an entry in `humanQA` with no `a` is an open ask. Taking that bit
 * from the renderer would make an offload's safety depend on a UI that could simply be wrong, or
 * be stale by a beat. So the ledger's answer is OR-ed in: the renderer can only ever make this
 * STRICTER, never looser. Every other fact is the operator's to assert, because only they know
 * whether the work needs credentials or a local path.
 */
export function offloadFactsFor(given: Partial<ClassifierFacts> | null | undefined,
  card: { status?: unknown; humanQA?: unknown } | null | undefined): ClassifierFacts {
  // t-2006: the CARD-level rule, so a card in `done` no longer reads as awaiting
  // the human (god's decision; see shared/humanQA). `status` was added to the
  // parameter for exactly this. The stricter-only property is intact: this is
  // still OR-ed with the renderer's claim below, so the UI can only ever add a
  // reason to refuse, never remove one.
  const awaitsHuman = hasOpenAsk(card);
  return {
    has_credentials: given?.has_credentials === true,
    has_human_qa: given?.has_human_qa === true || awaitsHuman,
    requires_local_paths: given?.requires_local_paths === true,
    is_release_cut: given?.is_release_cut === true,
    result_verifiable: given?.result_verifiable === true,
    // t-2006 (Kelly's hardening): read from the ledger, OR-ed with the renderer's claim like
    // `has_human_qa` — so a UI can still refuse a card main thinks is open, but cannot offer up a
    // finished one. This is what makes the loosening above unable to matter: the state that stops
    // reading as "awaiting the human" is the same state that now refuses outright.
    is_done: given?.is_done === true || isDoneCard(card)
  };
}

/**
 * Turn an operator's request into the fields `TeamOffloadStore.propose` accepts, or name the
 * refusal. Pure with respect to the store: it proposes nothing and writes nothing.
 */
export function describeOffload(
  deps: BaseVerifyDeps,
  request: OffloadRequest,
  facts: ClassifierFacts,
  registeredRepos: readonly string[]
): OffloadRequestResult {
  const d = request?.description;
  if (!request || !text(request.card_id) || !text(request.destination_team_id) || !text(request.repo_path)
    || !d || typeof d !== 'object'
    || !Array.isArray(d.tools) || !Array.isArray(d.boundaries)
    || !Array.isArray(d.acceptance_criteria) || !Array.isArray(d.expected_evidence)
    || !list(request.required_capabilities)
    || !request.remote_budget_ceiling
    || ![request.remote_budget_ceiling.tokens, request.remote_budget_ceiling.usd, request.remote_budget_ceiling.wall_ms].every(amount)
    || !Number.isSafeInteger(request.deadline_ms) || request.deadline_ms <= 0) return { ok: false, reason: 'invalid-request' };

  if (!registered(request.repo_path, registeredRepos)) return { ok: false, reason: 'repo-not-registered' };

  const root = rootCommitOf(deps, request.repo_path);
  if (!root.ok) return { ok: false, reason: 'project-undeterminable' };
  const base = headCommit(deps, request.repo_path);
  if (!base) return { ok: false, reason: 'base-undeterminable' };

  const fields: OffloadProposalFields = {
    workflow_id: workflowIdForCard(request.card_id),
    card_id: request.card_id,
    destination_team_id: request.destination_team_id,
    required_capabilities: [...request.required_capabilities],
    project_id: root.oid,
    base_commit: base,
    remote_budget_ceiling: { ...request.remote_budget_ceiling },
    deadline_ms: request.deadline_ms,
    card: {
      objective: String(d.objective ?? ''),
      output: String(d.output ?? ''),
      tools: [...d.tools],
      boundaries: [...d.boundaries]
    },
    verification: {
      acceptance_criteria: [...d.acceptance_criteria],
      expected_evidence: [...d.expected_evidence]
    }
  };

  // The classifier is the authority on whether this is describable work, and it already has the
  // vocabulary for every way it is not. Pass its refusal through under its own name.
  const classified = classifyOffload(fields, facts);
  if (!classified.ok) return { ok: false, reason: classified.reason };

  return { ok: true, proposal_id: proposalIdFor(request.card_id, request.destination_team_id), workflow_id: fields.workflow_id, fields };
}

/**
 * WHY AN APPROVED PROPOSAL DID NOT LEAVE (Jim's required change).
 *
 * Approving used to flip the state, send the hive message and answer `{ ok: true }` without
 * looking at what happened. The route seam can refuse — `enabled()` false because this machine
 * cannot account for what it reserves, per-peer consent revoked since the proposal, emergency
 * stop, a digest that no longer matches — and when it does, `michael@<team>` is no registry id, so
 * the message ends as delivered-to-nobody in the log with a `notifySender` to `'teams'`, a
 * pseudo-sender with no inbox that no human reads. The operator saw "approved", the proposal sat
 * `approved` forever, and nothing said why. That is the t-770 shape — a control that looked like
 * it worked — inside the one entry point this release adds.
 *
 * Every input is LOCAL and knowable at that moment, so the reason is not a guess. The order is the
 * order the seam itself applies them, so the reason names the FIRST gate that would refuse rather
 * than an arbitrary one. `unknown` is kept as a real answer: if none of these explains it, saying
 * so is honest, and inventing a plausible reason would be worse than admitting the gap.
 */
export type DispatchRefusal =
  | 'emergency-stop' | 'peer-communication-off' | 'outbound-off' | 'not-measurable'
  | 'peer-consent-revoked'
  /** Every gate said yes and the seam still refused: the workflow cap (default $5) is below the
   *  ceiling the operator approved. This used to fall out as `unknown`, which sends the operator
   *  looking at switches that are all correctly on. */
  | 'budget-unavailable'
  | 'unknown';

export function dispatchRefusalReason(facts: {
  emergencyStop: boolean;
  peerComm: boolean;
  remoteTaskOut: boolean;
  measurable: { tokens: boolean; usd: boolean };
  peerConsent: boolean;
  /**
   * Three-valued on purpose. `true`: a reservation is held, so money was never the problem.
   * `false`: the ceiling PROVABLY does not fit the cap. `undefined`: neither could be established
   * — which is not the same as "no reservation", because a `signEnvelope` throw leaves that same
   * absence. Only a `false` may print a budget refusal; the unknown must stay `unknown`.
   */
  budgetReserved?: boolean;
}): DispatchRefusal {
  if (facts.emergencyStop) return 'emergency-stop';
  if (!facts.peerComm) return 'peer-communication-off';
  if (!facts.remoteTaskOut) return 'outbound-off';
  if (!facts.measurable.tokens || !facts.measurable.usd) return 'not-measurable';
  if (!facts.peerConsent) return 'peer-consent-revoked';
  // Everything the operator can see is correct, so the refusal came from inside the seam. The
  // reservation is the one post-approval gate with a name worth printing: `workflows.reserve`
  // returns `budget-unavailable` when the ceiling exceeds the workflow cap.
  if (facts.budgetReserved === false) return 'budget-unavailable';
  return 'unknown';
}

/**
 * Did the signed bytes actually LEAVE?
 *
 * This replaces `wasDispatched(state)`, whose premise was false. That helper read `queued` as "the
 * signed bytes are durably enqueued", but `offload.beforeDispatch` sets `queued` at the TOP of the
 * seam — before signing, before `workflows.reserve`, before `delivery.enqueue` (taskWire.ts). Every
 * refusal after that point left the proposal `queued` with an EMPTY outbox, and the approve handler
 * answered `{ok:true}` for work that had gone nowhere: the exact "looked like it worked, sits
 * forever" shape the card exists to close. The reachable case is not exotic — the default workflow
 * cap is $5 and `describeOffload` happily accepts a larger ceiling.
 *
 * A state is a record of what we TRIED. The outbox is the record of what we DID, so that is what
 * gets asked. `dispatched_at` covers the one case where the envelope has legitimately already left
 * the outbox (a drain that completed), so a success is never reported as a refusal.
 */
export interface DispatchEvidence {
  /** The proposal as the store holds it after the attempt; null/undefined (it vanished) is not success. */
  proposal: { state: string; dispatched_at: number | null } | null | undefined;
  /** The delivery outbox — where `delivery.enqueue` durably puts a signed envelope. */
  outbox: readonly { envelope: { type: string; correlation_id: string } }[];
  proposalId: string;
}

export function dispatchLanded(evidence: DispatchEvidence): boolean {
  const { proposal } = evidence;
  if (!proposal) return false;
  if (typeof proposal.dispatched_at === 'number') return true; // already drained and marked
  return evidence.outbox.some((item) =>
    item.envelope.type === 'task_request' && item.envelope.correlation_id === evidence.proposalId);
}

/**
 * The hive message body the route seam parses (`parseTaskRouteMetadata`). This is the OTHER half
 * of "the only way to describe a task is a hand-written JSON": the shape existed, with no author.
 * It is built from the SAME fields the proposal was digested over, so what the operator approved
 * and what travels are the same bytes' worth of meaning.
 */
export function teamTaskBody(fields: OffloadProposalFields, correlationId: string, priority = 'normal'): string {
  return JSON.stringify({
    team_task: {
      workflow_id: fields.workflow_id,
      correlation_id: correlationId,
      project_id: fields.project_id,
      base_commit: fields.base_commit,
      priority,
      required_capabilities: [...fields.required_capabilities],
      remote_budget_ceiling: { ...fields.remote_budget_ceiling },
      deadline_ms: fields.deadline_ms,
      card: { ...fields.card, tools: [...fields.card.tools], boundaries: [...fields.card.boundaries] },
      verification: {
        acceptance_criteria: [...fields.verification.acceptance_criteria],
        expected_evidence: [...fields.verification.expected_evidence]
      }
    }
  }, null, 2);
}
