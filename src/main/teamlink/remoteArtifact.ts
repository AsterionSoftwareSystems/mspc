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
    const made = deps.git(repoPath, ['bundle', 'create', path, `${baseOid}..HEAD`]);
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
