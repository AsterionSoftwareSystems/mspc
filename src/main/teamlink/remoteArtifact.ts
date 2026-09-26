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
 *  1. BUNDLE WHAT THIS CARD COMMITTED. t-810: the range is `base..team/<task-id>`, the card's own
 *     result branch, NOT `base..HEAD`. If the branch is missing or does not descend from the base
 *     the answer is a named refusal; it is never silently "whatever HEAD happens to be". If the
 *     branch IS the base, nothing was committed and the honest answer is NO ARTIFACT — not an
 *     empty bundle, which git refuses to make anyway, and not a diff of the working tree, which
 *     would ship uncommitted noise nobody reviewed.
 *
 *  2. STATE THE CLAIM IN C11'S OWN SHAPE. `joinConvergence` matches on
 *     `{transfer_id, transfer_digest, candidate_oid}` and validates the digest as 64 hex and the
 *     candidate as 40 hex. The digest is the sha256 of the bundle bytes that were actually sent —
 *     taken from the C6 offer, never recomputed here — so the claim on the wire and the bytes on
 *     the disk cannot disagree.
 *
 * WHAT IT USED TO REFUSE TO DO, AND WHY THAT CHANGED. This module said: "picking a branch is not
 * mine to invent — there is no result branch convention on B", and that was right at the time. The
 * cost of having no convention was exact and is worth keeping written down: the candidate was HEAD
 * of the registered repo at poll time, so an UNRELATED commit made on the same branch after the
 * base travelled to the peer as this card's answer. t-810 decided the convention
 * (`resultBranch.ts`), so the naming scheme is no longer invented here — it is imported, and both
 * machines compute it from a correlation id that already travels.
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
import { RESULT_BRANCH, resultBranchFor } from './resultBranch';

/** A commit id we are willing to hand to git, and the shape C11 validates `candidate_oid` as. */
const FULL_OID = /^[0-9a-f]{40}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/i;

export type ArtifactRefusal =
  /** The request named a project this machine cannot resolve to one registered repo. */
  | 'repo-unresolved'
  /** git could not answer — not a repo, not readable, not installed. Never "no commits". */
  | 'undeterminable'
  /** The result branch is the base: the card finished without committing anything. Not a failure. */
  | 'nothing-committed'
  /** t-810: `team/<task-id>` does not exist — the worker never started, or committed elsewhere. */
  | 'result-branch-missing'
  /** t-810: the result branch exists but is not descended from the agreed base. */
  | 'result-branch-diverged'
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
export function bundleCandidate(deps: BundleDeps, repoPath: string, baseOid: string, branch: string, maxBytes: number): CandidateBundle {
  if (!OID.test(baseOid)) return { ok: false, reason: 'undeterminable' };
  // t-810: only a name this system mints. A branch string that reached here from anywhere else is
  // a ref we cannot vouch for, and `undeterminable` is the honest answer — not a guess at HEAD.
  if (typeof branch !== 'string' || !RESULT_BRANCH.test(branch)) return { ok: false, reason: 'undeterminable' };
  const ref = `refs/heads/${branch}`;

  // ORDER IS LOAD-BEARING, and a test caught me getting it wrong. `rev-parse --verify -q` exits
  // non-zero BOTH when the ref is absent AND when git cannot answer at all — so asking about the
  // branch first reported a directory that is not a repository as `result-branch-missing`, which
  // sends an operator looking for a branch on a machine that has no repo. Establish that git can
  // answer, and that the base is real, BEFORE any statement about the branch.
  let known;
  try { known = deps.git(repoPath, ['cat-file', '-e', `${baseOid}^{commit}`]); } catch { return { ok: false, reason: 'undeterminable' }; }
  if (known.status !== 0) return { ok: false, reason: 'undeterminable' };

  // THE WHOLE POINT OF THIS CARD IS THAT THIS LINE IS NOT `HEAD`. The tip we bundle is the card's
  // own branch, so a commit the worker made anywhere else on this machine cannot travel.
  let tip;
  try { tip = deps.git(repoPath, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); } catch { return { ok: false, reason: 'undeterminable' }; }
  // t-852: `status === null` is realGit saying git NEVER RAN (spawn failed: ENOENT, EPERM, the 10s
  // timeout, a fork failure, output past maxBuffer) — it is the absence of an answer, not an answer.
  // `!== 0` alone reported that as `result-branch-missing`, which ASSERTS the branch is not there:
  // the same mistake the order-of-checks comment above was written to prevent, one step later. The
  // two neighbours in this function (`cat-file`, `rev-list`) and `verifyBase` next door already
  // split these; this line did not.
  if (tip.status === null) return { ok: false, reason: 'undeterminable' };
  if (tip.status !== 0) return { ok: false, reason: 'result-branch-missing' };
  const candidate = tip.stdout.trim().toLowerCase();
  if (!FULL_OID.test(candidate)) return { ok: false, reason: 'result-branch-missing' };

  // t-803 S1 asked this of HEAD; t-810 asks it of the result branch, which is the question that
  // was worth asking all along. A branch that does not descend from the agreed base is not a
  // rebase to be tolerated — it is a different history, and `base..<tip>` over it would ship
  // commits A never agreed to build on.
  let ancestor;
  try { ancestor = deps.git(repoPath, ['merge-base', '--is-ancestor', baseOid, candidate]); } catch { return { ok: false, reason: 'undeterminable' }; }
  // t-852: and here the wrong label is worse than unhelpful — `result-branch-diverged` ACCUSES the
  // peer's history of being a different line of work. A git that never ran has not told us that.
  if (ancestor.status === null) return { ok: false, reason: 'undeterminable' };
  if (ancestor.status !== 0) return { ok: false, reason: 'result-branch-diverged' };

  // Nothing committed on top of the base is a real, ordinary outcome — the card was prose, or the
  // worker never committed. git bundle refuses an empty range, so ask first and say so plainly.
  let range;
  try { range = deps.git(repoPath, ['rev-list', '--count', `${baseOid}..${candidate}`]); } catch { return { ok: false, reason: 'undeterminable' }; }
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
    // t-810, and this is a place the obvious code is simply wrong — MEASURED, not reasoned:
    // `git bundle create <file> <oid>` REFUSES ("refusing to create an empty bundle"), because a
    // raw oid is not a ref and a bundle with nothing to advertise is empty by git's definition.
    // So the range is the REF, exactly as the old code passed `HEAD`. The tip was resolved from
    // this same ref a few lines up, and the check below closes the gap between the two reads.
    // t-852: this was the ONE seam without a catch, and the asymmetry was invisible until the
    // contract was written down for all six: the other five turn a throwing `deps.git` into a named
    // refusal, while a throw here left `bundleCandidate` through the outer finally and past
    // `sendCandidateArtifact`'s unguarded call site. `bundle-failed` is the same answer the status
    // check below already gives, so the caller's handling does not change — only whether it is
    // reached at all.
    let made;
    try { made = deps.git(repoPath, ['bundle', 'create', path, ref]); } catch { return { ok: false, reason: 'bundle-failed' }; }
    if (made.status !== 0) return { ok: false, reason: 'bundle-failed' };
    // The branch could have moved between the rev-parse above and the bundle just written. Cheap
    // to rule out, and the alternative is claiming a `candidate_oid` the bytes do not contain —
    // which would surface on the far machine as `artifact-mismatch`, blaming the wrong side.
    let advertised;
    try { advertised = deps.git(repoPath, ['bundle', 'list-heads', path, ref]); } catch { return { ok: false, reason: 'bundle-failed' }; }
    if (advertised.status !== 0 || advertised.stdout.trim().split('\n').length !== 1
      || !advertised.stdout.trim().toLowerCase().startsWith(candidate)) return { ok: false, reason: 'bundle-failed' };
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
 * t-803, A side — the step nothing performed: a completed transfer becoming an IMPORTED one.
 *
 * `TeamQuarantine.importBundle` existed, was tested by C7 and C11, and had **no production caller
 * anywhere** — I checked main, t-797 and t-799. `locallyImportedArtifacts` demands BOTH a
 * completed C6 transfer AND `quarantine.hasImported(...)`, so until something imports, any
 * non-empty artifact list joins as `artifact-mismatch` no matter how correct the response is.
 * C11 was complete and unreachable.
 *
 * WHY IT RUNS HERE AND NOT WHEN THE LAST CHUNK LANDS. The quarantine identity needs `base_oid` and
 * `candidate_oid`, and neither exists at chunk time: the base is the requester's own offload
 * proposal and the candidate only arrives in the response's claim. Importing earlier would mean
 * inventing one of them, so the import waits until the bytes and the claim are both in hand —
 * which is also the first moment the pair can be checked against each other.
 *
 * IT GRANTS NO EXECUTION AUTHORITY. `importBundle` puts the commits behind a quarantine ref and
 * nothing else; C7 still revalidates the locally minted review binding immediately before any run,
 * and C11 still treats the remote `outcome` as a claim. What this adds is the ability for a
 * correct response to be *joinable at all*.
 *
 * Failure is per-artifact and silent to the join: an artifact that cannot be imported simply does
 * not appear in the local map, which is exactly what `locallyImportedArtifacts` already means by
 * "missing/mismatched local state yields no binding". The caller logs the reason.
 */
export interface ImportDeps {
  /** The transfer's DURABLE record, as C6 stored it. The binding is read from here, never from
   *  the wire — see `importClaimedArtifacts`. */
  viewTransfer(transferId: string): { status: string; offer: { origin: string; correlation_id: string; project: string; sha256: string } } | undefined;
  /** Bytes of a COMPLETED transfer, or null. */
  readCompleted(transferId: string): Buffer | null;
  /** Where the bundle is staged for git. The caller owns cleanup. */
  stagePath(transferId: string): string;
  writeStaged(path: string, bytes: Buffer): void;
  removeStaged(path: string): void;
  importBundle(bundleFile: string, identity: {
    team_id: string; correlation_id: string; project_id: string;
    transfer_digest: string; base_oid: string; candidate_oid: string;
  }): { ok: true; ref: string } | { ok: false; reason: string };
}

export interface ImportOutcome {
  transfer_id: string;
  ok: boolean;
  /** Set when the import did not happen; `already-imported` is a success, not a failure. */
  reason?: string;
}

export function importClaimedArtifacts(
  deps: ImportDeps,
  identity: { peer_team_id: string; correlation_id: string; project_id: string; base_oid: string },
  claimed: readonly ConvergenceArtifact[]
): ImportOutcome[] {
  const out: ImportOutcome[] = [];
  for (const artifact of claimed) {
    if (typeof artifact?.transfer_id !== 'string' || !FULL_OID.test(artifact?.candidate_oid ?? '')
      || !SHA256_HEX.test(artifact?.transfer_digest ?? '')) {
      out.push({ transfer_id: String(artifact?.transfer_id ?? ''), ok: false, reason: 'malformed-claim' });
      continue;
    }
    // t-803 B2 (first-pass): the wire chooses WHICH transfer id to claim, so the transfer's own
    // durable record has to be bound to THIS peer, correlation and project BEFORE anything is
    // written. `locallyImportedArtifacts` makes exactly this comparison — but only AFTER the
    // import has already persisted a quarantine ref and an `imports[correlation]` entry. That
    // ordering let a response claim a transfer completed from ANOTHER peer under another
    // correlation: the join still refused it, but a durable ref bound to a foreign peer's bytes
    // was left behind, and the legitimate import for that correlation would then hit
    // `correlation-conflict`. Transfer ids are derivable (`artifactTransferId` is deterministic
    // and public), so the id is not a secret and must not be treated as one.
    const record = deps.viewTransfer(artifact.transfer_id);
    if (!record || record.status !== 'complete') {
      out.push({ transfer_id: artifact.transfer_id, ok: false, reason: 'transfer-not-complete' });
      continue;
    }
    if (record.offer.origin !== identity.peer_team_id || record.offer.correlation_id !== identity.correlation_id
      || record.offer.project !== identity.project_id || record.offer.sha256 !== artifact.transfer_digest.toLowerCase()) {
      out.push({ transfer_id: artifact.transfer_id, ok: false, reason: 'transfer-not-bound-to-this-response' });
      continue;
    }
    const bytes = deps.readCompleted(artifact.transfer_id);
    if (!bytes) { out.push({ transfer_id: artifact.transfer_id, ok: false, reason: 'transfer-not-complete' }); continue; }

    // A RE-READ GUARD, and its job narrowed when the binding check above was added. C6 verifies
    // the whole blob against the offer before marking a transfer `complete` (transfer.ts,
    // final-checksum), and the binding check has just required the claim's digest to BE that
    // offer's digest. So this can now only fire when the stored blob CHANGED ON DISK after
    // completion — corruption, or something editing the store between C6 finishing and this read.
    // Kept rather than deleted for that case, and because refusing before anything is staged is
    // better than letting `importBundle` refuse it later as a generic `transfer-digest-mismatch`.
    // Covered by "a stored blob that changed on disk after completion" — it was NOT, for one
    // commit, because adding the binding check moved its old test onto the new gate.
    if (createHash('sha256').update(bytes).digest('hex') !== artifact.transfer_digest.toLowerCase()) {
      out.push({ transfer_id: artifact.transfer_id, ok: false, reason: 'digest-does-not-match-bytes' });
      continue;
    }

    const staged = deps.stagePath(artifact.transfer_id);
    try {
      deps.writeStaged(staged, bytes);
      const result = deps.importBundle(staged, {
        team_id: identity.peer_team_id, correlation_id: identity.correlation_id,
        project_id: identity.project_id, transfer_digest: artifact.transfer_digest.toLowerCase(),
        base_oid: identity.base_oid, candidate_oid: artifact.candidate_oid.toLowerCase()
      });
      out.push(result.ok ? { transfer_id: artifact.transfer_id, ok: true }
        : { transfer_id: artifact.transfer_id, ok: false, reason: result.reason });
    } catch (e) {
      out.push({ transfer_id: artifact.transfer_id, ok: false, reason: e instanceof Error ? e.message : String(e) });
    } finally {
      try { deps.removeStaged(staged); } catch { /* a leftover staged bundle is not a failure */ }
    }
  }
  return out;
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
  const branch = resultBranchFor(origin.correlationId);
  if (!branch) {
    deps.log({ kind: 'team-task-artifact-skipped', team_id: origin.originTeam,
      correlation_id: origin.correlationId, reason: 'result-branch-unnameable' });
    return null;
  }
  const made = bundleCandidate(deps, repo.path, origin.baseCommit, branch, deps.maxBytes);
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
