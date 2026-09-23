/**
 * t-800a (D7, P0) — the local review ritual that C7 always required and nothing could perform.
 *
 * TeamQuarantine (C7, Toby) has held the whole apparatus since it landed: a diff marked as
 * untrusted, a reviewer that only a local human gate may create, a binding digest re-checked
 * immediately before every run, and a sandboxed run. What was missing was any way for the person
 * at the keyboard to REACH it — no IPC ever called readForReview or createLocalReviewer, so the
 * ReviewBinding that `incorporate()` demands could not be minted by anything, and reviewed remote
 * work could never run. This module is that path and only that path; it re-implements none of C7.
 *
 * The rule the whole feature rests on, which C11 already pins on the wire side: a remote `passed`,
 * or a reviewer_label from the peer, is NEVER authority. Nothing here reads them. Authority is
 * exactly one thing — this operator read THIS candidate, approved THIS execution surface, and the
 * local sandbox ran it.
 *
 * Hence the desk below, and why it is in memory on purpose: an approval must follow a read in the
 * SAME session. After a restart nobody at this machine has seen the diff, so nobody may approve
 * it, and the one artifact that could pretend otherwise (a record on disk) is not allowed to.
 */

import { runConvergedArtifact } from './convergence';
import type { TeamConvergenceStore } from './convergence';
import type { ExecutionSurface, QuarantineIdentity, ReviewBinding, SandboxBackend, TeamQuarantine } from './quarantine';

export interface ReviewDeps {
  quarantine: TeamQuarantine | null;
  convergence: TeamConvergenceStore | null;
  /** How the peer is named in the UNTRUSTED banner. Display only — never an identity. */
  teamLabel: (teamId: string) => string;
  /** C7's own seam, passed through so a machine without bwrap refuses rather than pretends. */
  backend?: SandboxBackend;
}

export interface OpenedReview {
  correlation_id: string;
  transfer_id: string;
  candidate_oid: string;
  project_id: string;
  peer_team_id: string;
  /** The diff, as C7 produced it, banner and all. Untrusted text for display only. */
  diff: string;
}

export type ReviewReply<T> = ({ ok: true } & T) | { ok: false; error: string };

const MAX_ARGV = 32;
const MAX_TIMEOUT_MS = 5 * 60_000;

/** What the operator was actually shown, this session. The approval is checked against it. */
interface ShownCandidate {
  identity: QuarantineIdentity;
  shownAt: number;
}

export class LocalReviewDesk {
  private shown = new Map<string, ShownCandidate>();
  private approved = new Map<string, ReviewBinding>();

  constructor(private readonly deps: ReviewDeps, private readonly now: () => number = Date.now) {}

  /** The identity of one claimed artifact, rebuilt from OUR record rather than from the request:
   *  the caller names a correlation and a transfer, and every oid/digest comes from what this
   *  machine already stored. A renderer cannot smuggle a different candidate in here. */
  private identityFor(correlationId: unknown, transferId: unknown): QuarantineIdentity | { error: string } {
    const { convergence } = this.deps;
    if (!convergence) return { error: 'teams is not enabled' };
    if (typeof correlationId !== 'string' || typeof transferId !== 'string') return { error: 'invalid request' };
    const record = convergence.snapshot().find((r) => r.identity.correlation_id === correlationId);
    if (!record) return { error: 'convergence result not found' };
    // `ignore` is the operator's own decision to not look at this. `null` means they have not
    // decided yet, and the existing Inbox row asks them to before anything is opened.
    if (record.choice !== 'review') return { error: 'local review has not been chosen for this result' };
    const artifact = record.artifacts.find((a) => a.transfer_id === transferId);
    if (!artifact) return { error: 'artifact not found in this result' };
    return {
      team_id: record.identity.peer_team_id,
      correlation_id: record.identity.correlation_id,
      project_id: record.identity.project_id,
      transfer_digest: artifact.transfer_digest,
      base_oid: record.identity.base_oid,
      candidate_oid: artifact.candidate_oid
    };
  }

  /** Show the operator the untrusted diff. This is the ONLY door to an approval: nothing may be
   *  approved that was not read here first, in this session. */
  open(correlationId: unknown, transferId: unknown): ReviewReply<{ review: OpenedReview }> {
    const { quarantine } = this.deps;
    if (!quarantine) return { ok: false, error: 'teams is not enabled' };
    const identity = this.identityFor(correlationId, transferId);
    if ('error' in identity) return { ok: false, error: identity.error };
    // C7 refuses to produce a diff unless the candidate is imported and the ref still points at
    // the exact oid; a claimed artifact with nothing behind it locally stops here.
    let diff: string;
    try {
      diff = quarantine.readForReview(identity, this.deps.teamLabel(identity.team_id));
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    this.shown.set(identity.correlation_id, { identity, shownAt: this.now() });
    // A new read invalidates an older approval for the same exchange: what is approved is always
    // the artifact most recently looked at.
    this.approved.delete(identity.correlation_id);
    return { ok: true, review: {
      correlation_id: identity.correlation_id,
      transfer_id: String(transferId),
      candidate_oid: identity.candidate_oid,
      project_id: identity.project_id,
      peer_team_id: identity.team_id,
      diff
    } };
  }

  /** The operator's explicit approval of a specific command line, for a specific candidate they
   *  confirm by oid. Both halves are theirs: C7 will not run anything whose argv nobody chose, and
   *  this refuses to approve anything whose oid the operator did not echo back. */
  approve(arg: unknown): ReviewReply<{ binding: { candidate_oid: string; execution_surface: ExecutionSurface } }> {
    const { quarantine } = this.deps;
    if (!quarantine) return { ok: false, error: 'teams is not enabled' };
    if (!arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
    const value = arg as { correlation_id?: unknown; transfer_id?: unknown; argv?: unknown; timeout_ms?: unknown; confirm_candidate_oid?: unknown; reviewer?: unknown };

    const identity = this.identityFor(value.correlation_id, value.transfer_id);
    if ('error' in identity) return { ok: false, error: identity.error };

    const shown = this.shown.get(identity.correlation_id);
    if (!shown) return { ok: false, error: 'read the diff before approving it: nothing has been shown for this result' };
    if (shown.identity.candidate_oid !== identity.candidate_oid) {
      return { ok: false, error: 'the candidate changed since it was shown; read it again' };
    }
    if (value.confirm_candidate_oid !== identity.candidate_oid) {
      return { ok: false, error: 'the approval does not name the candidate that was shown' };
    }

    const argv = Array.isArray(value.argv) ? value.argv : null;
    const timeout = value.timeout_ms;
    if (!argv || argv.length === 0 || argv.length > MAX_ARGV || !argv.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 1024)
      || !Number.isInteger(timeout) || (timeout as number) <= 0 || (timeout as number) > MAX_TIMEOUT_MS) {
      return { ok: false, error: 'invalid execution surface' };
    }
    const reviewer = typeof value.reviewer === 'string' && value.reviewer.trim() ? value.reviewer.trim() : 'local operator';

    const binding: ReviewBinding = {
      ...identity,
      execution_surface: { argv: [...(argv as string[])], timeout_ms: timeout as number },
      reviewer,
      // What the approval was made against, recorded in the binding itself: the oid the operator
      // confirmed and the moment they were shown it.
      review_artifact: `local-read:${identity.candidate_oid}@${shown.shownAt}`
    };

    // C7 mints the review; the gate is this desk's own evidence that a human here read this exact
    // candidate. createLocalReviewer is the only way to write a review, and it is called with a
    // gate that cannot be satisfied by anything arriving from the wire.
    const reviewerGate = quarantine.createLocalReviewer((candidate) =>
      candidate.candidate_oid === shown.identity.candidate_oid
      && candidate.correlation_id === shown.identity.correlation_id
      && candidate.transfer_digest === shown.identity.transfer_digest);
    if (!reviewerGate.approve(binding)) return { ok: false, error: 'the local review was refused (the candidate may have changed)' };

    this.approved.set(identity.correlation_id, binding);
    return { ok: true, binding: { candidate_oid: binding.candidate_oid, execution_surface: binding.execution_surface } };
  }

  /** The isolated run. C7 re-validates the binding digest and the ref before anything executes, so
   *  this cannot run a candidate that changed after approval. */
  run(correlationId: unknown): ReviewReply<{ stdout: string; stderr: string }> {
    const { quarantine } = this.deps;
    if (!quarantine) return { ok: false, error: 'teams is not enabled' };
    if (typeof correlationId !== 'string') return { ok: false, error: 'invalid request' };
    const binding = this.approved.get(correlationId);
    if (!binding) return { ok: false, error: 'approve an execution surface before running it' };
    const result = runConvergedArtifact(quarantine, binding, this.deps.backend);
    if (!result.ok) return { ok: false, error: result.reason };
    // Trimmed at the boundary: this is untrusted output being handed to a renderer.
    return { ok: true, stdout: result.stdout.slice(0, 64_000), stderr: result.stderr.slice(0, 64_000) };
  }

  /** For t-800b: the binding a successful local run was performed against, or nothing. Incorporate
   *  takes it from here rather than from the renderer, so the thing that lands is the thing that
   *  was reviewed and ran. */
  approvedBinding(correlationId: string): ReviewBinding | null {
    return this.approved.get(correlationId) ?? null;
  }

  /** The layer is going down (or Teams was turned off): approvals do not outlive it. */
  clear(): void {
    this.shown.clear();
    this.approved.clear();
  }
}
