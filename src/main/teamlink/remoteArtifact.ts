/**
 * t-803 — the artifacts half of the remote answer: what B actually produced, as bytes A can hold.
 *
 * t-797 ships `artifacts: []` on purpose, with the note that "artifact return is the
 * transfer/convergence path (C6/C11) and is not invented here". That was right, and it left a
 * hole: **a remote code task could only ever return prose.** C11 is wired on A and does nothing,
 * because a response with no artifacts has nothing to converge.
 *
 * This module is the producer. It does two things and refuses to guess at a third:
 *
 *  1. BUNDLE WHAT WAS ACTUALLY COMMITTED. `git bundle create <file> <base>..HEAD` over the repo
 *     the request named, which is exactly "the commits this card added on top of the agreed base".
 *     The candidate is HEAD at the moment the card finished. If HEAD *is* the base, nothing was
 *     committed and the honest answer is NO ARTIFACT — not an empty bundle, which git refuses to
 *     make anyway, and not a diff of the working tree, which would ship uncommitted noise nobody
 *     reviewed.
 *
 *  2. STATE THE CLAIM IN C11'S OWN SHAPE. `joinConvergence` matches on
 *     `{transfer_id, transfer_digest, candidate_oid}` and validates the digest as 64 hex and the
 *     candidate as 40 hex. The digest is the sha256 of the bundle bytes that were actually sent —
 *     taken from the C6 offer, never recomputed here — so the claim on the wire and the bytes on
 *     the disk cannot disagree.
 *
 * WHAT IT REFUSES TO DO: pick a branch. There is no "result branch" convention on B; an agent
 * works the card and commits, and HEAD is where that lands. Inventing a naming scheme here would
 * put a convention on the wire that nothing else in the system enforces, and it would silently
 * bundle the wrong commits the first time someone worked on a different branch.
 *
 * EVERY REFUSAL IS A VALUE WITH A NAME, for the same reason as the rest of this family: the
 * operator on B has to be able to tell "the work was never committed" from "your git is broken"
 * from "the result is too big to send".
 */
import { createHash } from 'node:crypto';
import type { BaseVerifyDeps } from './baseVerify';
import { OID } from './baseVerify';
import type { ConvergenceArtifact } from './convergence';
import type { TransferOffer } from './transfer';

/** A commit id we are willing to hand to git, and the shape C11 validates `candidate_oid` as. */
const FULL_OID = /^[0-9a-f]{40}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/i;

export type ArtifactRefusal =
  /** The request named a project this machine cannot resolve to one registered repo. */
  | 'repo-unresolved'
  /** git could not answer — not a repo, not readable, not installed. Never "no commits". */
  | 'undeterminable'
  /** HEAD is the base: the card finished without committing anything. Not a failure. */
  | 'nothing-committed'
  /** The bundle is larger than the transfer layer will carry. */
  | 'too-large'
  /** git produced no usable bundle. */
  | 'bundle-failed';

export type CandidateBundle =
  | { ok: true; candidate_oid: string; bytes: Buffer }
  | { ok: false; reason: ArtifactRefusal };

export interface BundleDeps extends BaseVerifyDeps {
  /** Where git should write the bundle. The caller owns creation and cleanup. */
  bundlePath(): string;
  readBundle(path: string): Buffer;
  removeBundle(path: string): void;
}

/**
 * Bundle `base..HEAD` of `repoPath`, or name why there is nothing to send.
 *
 * `maxBytes` is the transfer layer's own ceiling, passed in rather than imported so this module
 * cannot drift from the limit the sender actually enforces.
 */
export function bundleCandidate(deps: BundleDeps, repoPath: string, baseOid: string, maxBytes: number): CandidateBundle {
  if (!OID.test(baseOid)) return { ok: false, reason: 'undeterminable' };

  let head;
  try { head = deps.git(repoPath, ['rev-parse', 'HEAD']); } catch { return { ok: false, reason: 'undeterminable' }; }
  if (head.status !== 0) return { ok: false, reason: 'undeterminable' };
  const candidate = head.stdout.trim().toLowerCase();
  if (!FULL_OID.test(candidate)) return { ok: false, reason: 'undeterminable' };

  // The base must be a commit this repo actually has, or the range below is meaningless. This is
  // also the honest answer when B is on a different history than the request assumed.
  let known;
  try { known = deps.git(repoPath, ['cat-file', '-e', `${baseOid}^{commit}`]); } catch { return { ok: false, reason: 'undeterminable' }; }
  if (known.status !== 0) return { ok: false, reason: 'undeterminable' };

  // Nothing committed on top of the base is a real, ordinary outcome — the card was prose, or the
  // worker never committed. git bundle refuses an empty range, so ask first and say so plainly.
  let range;
  try { range = deps.git(repoPath, ['rev-list', '--count', `${baseOid}..HEAD`]); } catch { return { ok: false, reason: 'undeterminable' }; }
  if (range.status !== 0) return { ok: false, reason: 'undeterminable' };
  if (Number(range.stdout.trim()) === 0) return { ok: false, reason: 'nothing-committed' };

  const path = deps.bundlePath();
  try {
    // SELF-CONTAINED ON PURPOSE, and this is the one place the obvious thing is wrong. The
    // obvious bundle is the thin `base..HEAD` — just the new commits — but C7 unbundles into its
    // OWN empty bare repo and then requires BOTH `base_oid` and `candidate_oid` to resolve there.
    // A thin bundle names the base as a prerequisite it does not carry, so it imports as
    // `bundle-invalid`: the receiver has nothing to hang the new commits on. Bundling from HEAD
    // carries the history the base is part of, which is what C7's own fixture does (`--all`).
    //
    // The cost is real and worth naming rather than hiding: a first transfer carries the project's
    // history, not just the diff. The cheaper path is for the quarantine to seed the base from A's
    // own clone and accept a thin bundle — that is a change to C7, not to this producer, so it is
    // a follow-up rather than something to invent here.
    const made = deps.git(repoPath, ['bundle', 'create', path, 'HEAD']);
    if (made.status !== 0) return { ok: false, reason: 'bundle-failed' };
    let bytes: Buffer;
    try { bytes = deps.readBundle(path); } catch { return { ok: false, reason: 'bundle-failed' }; }
    if (!bytes.length) return { ok: false, reason: 'bundle-failed' };
    if (bytes.length > maxBytes) return { ok: false, reason: 'too-large' };
    return { ok: true, candidate_oid: candidate, bytes };
  } finally {
    // The bundle is a temp file with the repo's commits in it; it does not outlive this call.
    try { deps.removeBundle(path); } catch { /* best effort: a leftover temp file is not a failure */ }
  }
}

/**
 * The `convergence` block of the signed response, in the shape `index.ts` already reads and
 * `joinConvergence` already validates.
 *
 * THE DIGEST COMES FROM THE OFFER, NOT FROM A RE-HASH. The offer's `sha256` is what C6 actually
 * transferred and what A's `locallyImportedArtifacts` compares against its completed transfer. If
 * this recomputed it from a buffer, a mismatch between the bytes sent and the bytes claimed could
 * never surface here — it would surface on the far machine as `artifact-mismatch`, with nothing on
 * either side saying which of the two was wrong.
 */
export interface ConvergenceBlock {
  base_oid: string;
  artifacts: ConvergenceArtifact[];
}

export function convergenceBlock(baseOid: string, offer: TransferOffer, candidateOid: string): ConvergenceBlock | null {
  if (!FULL_OID.test(baseOid) || !FULL_OID.test(candidateOid) || !SHA256_HEX.test(offer?.sha256 ?? '')
    || typeof offer?.transfer_id !== 'string' || !offer.transfer_id) return null;
  return {
    base_oid: baseOid.toLowerCase(),
    artifacts: [{
      transfer_id: offer.transfer_id,
      transfer_digest: offer.sha256.toLowerCase(),
      candidate_oid: candidateOid.toLowerCase()
    }]
  };
}

/**
 * The verification block C11 requires, carrying t-797's fields UNCHANGED beside it.
 *
 * `joinConvergence` refuses a response whose verification lacks `method`, `outcome` or
 * `evidence_refs` — so without these three the join returns `verification-missing` and every
 * artifact is wasted. They are added, never substituted: t-797's `self_reported`, `spend_basis`
 * and `spend_note` are load-bearing for the settlement side and stay exactly where they were.
 *
 * `outcome` IS DATA, NOT AUTHORITY, and the wording says so. C11 already treats a remote `passed`
 * as a claim — C7 revalidates the locally minted review binding before anything runs — so what
 * travels here is what B observed, labelled as B's own report. `self-reported` is the honest
 * method name: this machine ran no acceptance criteria of its own.
 */
export function convergenceVerification(base: Record<string, unknown>, evidenceRefs: readonly string[]): Record<string, unknown> {
  return {
    ...base,
    method: 'self-reported',
    outcome: base.self_reported === true ? 'reported-complete' : 'completed-without-report',
    evidence_refs: [...evidenceRefs]
  };
}

/** The digest of bytes about to be offered, for callers that need it before an offer exists. */
export function bundleDigest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The WHOLE artifact step of B's answer, as one call.
 *
 * It is one function rather than a dozen lines inlined in the poller for a reason this card
 * learned the hard way: t-797's production harness EXTRACTS the poller's source and evaluates it
 * with a fixed list of injected names, so every free variable the poller gains breaks that harness
 * with `X is not defined`. That is exactly t-778 — a harness that re-creates the environment of
 * the code under test goes stale when the product gains a dependency — and the answer is not to
 * keep widening the injection list. It is to give the poller ONE new name.
 *
 * It also makes the step drivable on its own, which the inlined version was not (t-771).
 *
 * NEVER THROWS. A refused or failed transfer must not block the answer: the spend settlement is
 * the requester's money and is owed either way, and an answer with no artifacts is the same honest
 * empty list t-797 already shipped. Every path that returns null logs why.
 */
export interface SendCandidateDeps extends BundleDeps {
  registeredRepos(): readonly string[];
  resolveRepo(projectId: string, repos: readonly string[]): { ok: true; path: string } | { ok: false; reason: string };
  maxBytes: number;
  /** Performs the real C6 offer/request/chunk exchange and returns the offer that was sent. */
  send(args: { bytes: Buffer; file: string; transferId: string }): Promise<TransferOffer>;
  log(event: Record<string, unknown>): void;
}

export async function sendCandidateArtifact(
  deps: SendCandidateDeps,
  origin: { correlationId: string; originTeam: string; projectId: string; baseCommit: string }
): Promise<ConvergenceBlock | null> {
  const repo = deps.resolveRepo(origin.projectId, deps.registeredRepos());
  if (!repo.ok) {
    deps.log({ kind: 'team-task-artifact-skipped', team_id: origin.originTeam,
      correlation_id: origin.correlationId, reason: `project unresolved: ${repo.reason}` });
    return null;
  }
  const made = bundleCandidate(deps, repo.path, origin.baseCommit, deps.maxBytes);
  if (!made.ok) {
    // `nothing-committed` is an ordinary outcome, not a failure: the card was prose, or the worker
    // never committed. Logged either way so the operator can tell which of the two happened.
    deps.log({ kind: 'team-task-artifact-skipped', team_id: origin.originTeam,
      correlation_id: origin.correlationId, reason: made.reason });
    return null;
  }
  const file = 'candidate.bundle';
  try {
    const offer = await deps.send({ bytes: made.bytes, file, transferId: artifactTransferId(origin.correlationId) });
    deps.log({ kind: 'team-task-artifact-sent', team_id: origin.originTeam,
      correlation_id: origin.correlationId, transfer_id: offer.transfer_id, bytes: made.bytes.length });
    return convergenceBlock(origin.baseCommit, offer, made.candidate_oid);
  } catch (e) {
    deps.log({ kind: 'team-task-artifact-failed', team_id: origin.originTeam,
      correlation_id: origin.correlationId, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/**
 * The transfer id for a correlation — DERIVED, not random, and that is the whole point.
 *
 * The response is built once, signed and stored before anything is sent (Ryan H2, t-797). The
 * artifact has to go out BEFORE that, because its id and digest are inside the signature. So if
 * the response then fails to persist, the next tick comes back here and sends the artifact again.
 * With a random id that is a second complete copy of the same bytes on the wire and a second
 * pending transfer on the receiver; with this one it is the SAME id, and C6's receiver acks an id
 * it already holds and takes nothing.
 */
export function artifactTransferId(correlationId: string): string {
  const d = createHash('sha256').update(`t-803:candidate:${correlationId}`).digest('hex');
  // `validateTransferOffer` requires a well-formed UUID, version 1-8 and variant 8/9/a/b — a bare
  // hash slice is refused as `invalid transfer offer`, which my own end-to-end test caught before
  // this ever reached a wire. Pin the version and variant nibbles; the rest stays derived, so the
  // id is still the same for the same correlation.
  const version = '4';
  const variant = '89ab'[parseInt(d[16], 16) % 4];
  return `${d.slice(0, 8)}-${d.slice(8, 12)}-${version}${d.slice(13, 16)}-${variant}${d.slice(17, 20)}-${d.slice(20, 32)}`;
}
