/**
 * t-797 — telling the other machine what happened.
 *
 * Measured while finishing t-776, and it is the gap that made "Teams functional" untrue: the ONLY
 * envelope ever constructed in `src/main` is the `task_request` in `taskWire.ts`. `task_response`
 * exists in the type union, in C1's validator, in `settleTaskResponse` and in C11's convergence
 * consumer — every one of them a RECEIVING side. Nothing signs one.
 *
 * So today a worker can be authorized, have the task carded (t-776) and do the work, and have no
 * way to say so. The requester's reservation is never released, which is also why
 * `actual_remote_spend` had no producer: there was nowhere to report a number to.
 *
 * This module is the pure half — card plus meter in, payload out — so the decisions below are
 * testable without a socket, a floor or a clock.
 */
import type { WorkSpend } from './workflow';

/** The origin marker t-776 stamps on a card built from a remote request. Shaped like the `slack`
 *  and `webhook` markers already on HiveTask, for the same reason: the poller has to be able to
 *  tell whose work a finished card was without parsing prose. */
export interface TeamTaskOrigin {
  correlationId: string;
  originTeam: string;
  workflowId: string;
  projectId: string;
  baseCommit: string;
}

/**
 * How the spend number was arrived at. This exists because of t-792's lesson, which cost me a
 * surviving mutant to learn: **a zero that means "we did not measure" is indistinguishable from a
 * zero that means "this was free", and the second is a claim.**
 *
 * The wire's validator requires `actual_remote_spend` to be numbers, so a response always carries
 * one. The basis travels beside it so the receiver can tell an accounted number from a placeholder
 * instead of settling against a fiction.
 */
export type SpendBasis =
  /** Sampled the local usage source before and after the card. god approved this for 0.4.654 on
   *  the condition it is LABELLED: it is a window delta, attributable to the card only if the
   *  agent did nothing else in that window. */
  | 'measured-window'
  /** No usage source could answer. The numbers are zeros and mean nothing. */
  | 'unmeasured';

export interface RemoteSpend { spend: WorkSpend; basis: SpendBasis }

/**
 * One reading of what an agent has spent.
 *
 * BOTH FIELDS ARE NULLABLE, and that is not defensive typing — it is a defect I found by asking
 * what t-798 needs from this module. The Codex usage path (t-792) reports `usd: 0` because nothing
 * in the app knows that provider's price. A zero there means UNKNOWN, not free. If `measurable()`
 * read it as a real cost, outbound would open on a machine that cannot account for money — the
 * same class of bug as the zero-token sample, one layer along.
 *
 * So the absence of a cost basis is `null`, and a real zero stays `0`.
 */
export interface UsageSnapshot { tokens: number | null; usd: number | null }

/**
 * What this machine can honestly account for — the seam `outboundTaskAllowed` consumes through
 * t-798's `measurable()`.
 *
 * Derived from a sample rather than declared, because "can we measure" and "did we measure" must
 * not be allowed to disagree: the only evidence that a machine can account for tokens is that it
 * just produced a number for them.
 *
 * A machine with tokens but no cost basis reports `{ tokens: true, usd: false }`, which leaves
 * outbound closed — `outboundTaskAllowed` requires both. That is the correct answer, not a
 * limitation to work around: sending work you cannot price is how a budget ceiling becomes
 * decorative.
 */
export function measurableFrom(sample: UsageSnapshot | null): { tokens: boolean; usd: boolean } {
  return {
    tokens: typeof sample?.tokens === 'number' && Number.isFinite(sample.tokens),
    usd: typeof sample?.usd === 'number' && Number.isFinite(sample.usd)
  };
}

/**
 * The window delta.
 *
 * `null` on either side means the usage source had nothing to say, and that is NOT zero — it is
 * the absence of a reading. Reporting it as a measured zero is exactly the shape of failure t-792
 * closed on the Codex rollout reader, so the same rule applies here: unreadable is "no sample",
 * never "spent nothing".
 *
 * A negative delta (a counter that reset mid-card, or a respawn) is clamped to zero: we know the
 * reading is not usable as a difference, and a negative spend would corrupt the requester's ledger
 * arithmetic rather than merely being wrong.
 */
export function spendBetween(
  before: UsageSnapshot | null, after: UsageSnapshot | null, wallMs: number
): RemoteSpend {
  const wall_ms = Number.isFinite(wallMs) && wallMs > 0 ? Math.round(wallMs) : 0;
  const can = { before: measurableFrom(before), after: measurableFrom(after) };
  // Either side missing a reading means there is no difference to take. A machine that can count
  // tokens but not money is measured for neither: half a spend reported as a whole one is the
  // number the requester would settle against.
  if (!can.before.tokens || !can.after.tokens || !can.before.usd || !can.after.usd) {
    return { spend: { tokens: 0, usd: 0, wall_ms }, basis: 'unmeasured' };
  }
  const tokenDelta = (after!.tokens as number) - (before!.tokens as number);
  const usdDelta = (after!.usd as number) - (before!.usd as number);
  // Ryan M3: a NEGATIVE delta was clamped to zero and still labelled 'measured-window'. A counter
  // that went backwards — a respawn, a reset, a different session — means the two readings are not
  // two ends of one window, so their difference is not a measurement of anything. Clamping made
  // that unknowable quantity look like an accounted zero, which is the same mistake as every other
  // zero in this family. It is UNMEASURED.
  if (tokenDelta < 0 || usdDelta < 0) return { spend: { tokens: 0, usd: 0, wall_ms }, basis: 'unmeasured' };
  return {
    spend: { tokens: Math.round(tokenDelta), usd: Number(usdDelta.toFixed(4)), wall_ms },
    basis: 'measured-window'
  };
}

export interface RemoteTaskResponsePayload {
  correlation_id: string;
  summary: string;
  status: 'done' | 'failed' | 'partial';
  actual_remote_spend: WorkSpend;
  verification: Record<string, unknown>;
  artifacts: string[];
}

/** What the poller knows about a finished card. */
export interface FinishedCard {
  id: string;
  title: string;
  result?: string;
  description?: string;
  teamTask?: TeamTaskOrigin;
}

/**
 * Build the payload for a finished remote card, or refuse.
 *
 * STATUS IS ALWAYS 'done', and that is a deliberate limit rather than an oversight. This fires on
 * a card reaching `done`, so `done` is the only thing we actually observed. The wire also allows
 * `failed` and `partial`, but nothing on a card distinguishes "finished" from "finished badly" —
 * inferring it from the result prose would be the app inventing a verdict it was never given.
 * Giving the operator a way to say so is a product decision, not something to guess at here.
 *
 * VERIFICATION IS REPORTED, NOT ASSERTED. The requester asked for acceptance criteria and evidence.
 * This machine cannot certify either — it can pass on what the worker wrote and say that is what it
 * is. Labelling it `self_reported` is the difference between evidence and a claim, and the
 * receiving side is entitled to know which it is holding.
 */
/**
 * Ryan H4 — what an UNMEASURED window must report so the requester's ledger stays honest.
 *
 * The fourth appearance of this family, and the most expensive: an unmeasured spend of
 * `{tokens: 0, usd: 0}` SETTLES the requester's real reservation at zero, handing back every token
 * and dollar of the ceiling as if the work had been free. The budget ceiling stops being a
 * ceiling — the requester can re-spend money that is, as far as anyone knows, already gone.
 *
 * Returning the ceiling instead is not a claim that the ceiling was consumed. It is the
 * conservative direction of a quantity we genuinely do not know, and it is paired with
 * `basis: 'unmeasured'` on the wire so nobody mistakes it for accounting. Of the two ways to be
 * wrong, over-reporting costs the requester headroom it can win back by asking; under-reporting
 * silently gives away money that was already spent.
 */
export function settlementSpend(spend: RemoteSpend, ceiling: WorkSpend | null): RemoteSpend {
  if (spend.basis !== 'unmeasured' || !ceiling) return spend;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  return {
    basis: 'unmeasured',
    spend: { tokens: num(ceiling.tokens), usd: num(ceiling.usd), wall_ms: spend.spend.wall_ms }
  };
}

export function buildRemoteTaskResponse(card: FinishedCard, spend: RemoteSpend): RemoteTaskResponsePayload | null {
  const origin = card.teamTask;
  if (!origin || typeof origin.correlationId !== 'string' || !origin.correlationId) return null;

  const reported = (card.result ?? '').trim();
  // A response with no summary is a machine saying "done" and nothing else, which is the shape of
  // report the whole card exists to avoid. Fall back to the title so there is always a sentence.
  const summary = reported || `completed: ${card.title}`.slice(0, 2000);

  return {
    correlation_id: origin.correlationId,
    summary: summary.slice(0, 4000),
    status: 'done',
    actual_remote_spend: spend.spend,
    verification: {
      self_reported: reported.length > 0,
      spend_basis: spend.basis,
      // Said in words as well as in a field: a receiver reading this in a log should not have to
      // know what `unmeasured` implies about the zeros next to it.
      spend_note: spend.basis === 'measured-window'
        ? 'tokens/usd are a usage-window delta for the agent that ran this card, not per-call accounting'
        : 'this machine could not measure the spend; the reserved ceiling is reported so the reservation is not released as free, and it is NOT a measurement'
    },
    // Artifact return is the transfer/convergence path (C6/C11) and is not invented here. An empty
    // list is the honest statement that this response carries no artifacts.
    artifacts: []
  };
}

/**
 * May this response go out?
 *
 * DELIBERATELY NOT GATED ON `remoteTaskOut`, and this is the decision in the function.
 * `remoteTaskOut` is consent to SEND WORK to other machines — to spend their time and budget. A
 * task_response is not work; it is the answer to work this machine already accepted under
 * `remoteTaskIn`. Requiring the outbound-offload switch would mean an operator who turned on "I
 * will do work for my peers" and left "I may send work to my peers" off would accept tasks, run
 * them, and never reply — the requester's reservation stranded forever, with every switch set
 * exactly as they intended.
 *
 * Answering is part of accepting. So the gates here are: the layer is live, the emergency stop is
 * off, peer communication is on, and we genuinely accepted THIS correlation. That last one is what
 * stops this becoming a channel for sending unsolicited envelopes to a paired peer.
 */
export function taskResponseAllowed(facts: {
  layerCurrent: boolean; emergencyStop: boolean; peerComm: boolean; acceptedThisCorrelation: boolean;
}): boolean {
  return facts.layerCurrent && !facts.emergencyStop && facts.peerComm && facts.acceptedThisCorrelation;
}

/** The envelope fields a task_response needs, shaped like taskWire's request builder so the two
 *  cannot drift on protocol/provenance conventions. */
export interface UnsignedTaskResponse {
  team_protocol: 1;
  message_id: string;
  seq: number;
  type: 'task_response';
  origin_team: string;
  destination_team: string;
  project: string;
  timestamp: number;
  correlation_id: string;
  parent_task_id: null;
  features: string[];
  provenance: {
    workflow_id: string; hop_count: number; generation: number; created_at: number;
    budget: WorkSpend & { bytes: number };
    operator_policy: Record<string, unknown>;
  };
  payload: RemoteTaskResponsePayload;
}

/**
 * Build the unsigned response envelope.
 *
 * `provenance.budget` carries what was ACTUALLY spent rather than a fresh ceiling: on the request
 * leg that field is the ceiling being reserved, and on the return leg the honest analogue is the
 * amount being accounted for. `bytes` is the payload's real size, the same way the request measures
 * the routed message.
 */
export function unsignedTaskResponse(args: {
  origin: TeamTaskOrigin; selfTeamId: string; payload: RemoteTaskResponsePayload;
  messageId: string; seq: number; now: number; features: readonly string[];
}): UnsignedTaskResponse {
  const spend = args.payload.actual_remote_spend;
  return {
    team_protocol: 1,
    message_id: args.messageId,
    seq: args.seq,
    type: 'task_response',
    origin_team: args.selfTeamId,
    destination_team: args.origin.originTeam,
    project: args.origin.projectId,
    timestamp: args.now,
    correlation_id: args.origin.correlationId,
    parent_task_id: null,
    features: [...args.features],
    provenance: {
      workflow_id: args.origin.workflowId, hop_count: 0, generation: 0, created_at: args.now,
      budget: { ...spend, bytes: Buffer.byteLength(JSON.stringify(args.payload), 'utf8') },
      operator_policy: { responded_card_id: `remote-${args.origin.correlationId}` }
    },
    payload: args.payload
  };
}
