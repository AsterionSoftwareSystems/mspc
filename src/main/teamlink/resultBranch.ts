/**
 * t-810 — WHICH COMMITS ARE THIS CARD'S, decided by a name both machines can compute.
 *
 * t-803 bundled `base..HEAD` of the registered repo. Its own header said, correctly, that picking
 * a branch was not its to invent: "there is no result branch convention on B". So the candidate
 * was "HEAD at poll time", and nothing tied HEAD to THIS card — an unrelated commit made on the
 * same branch after the base travelled to the peer as if it were the answer. That is the hole
 * this module closes, now that the convention is decided.
 *
 * THE CONVENTION: the card's work lives on `team/<task-id>`, branched from the agreed base.
 * B creates it before the worker starts, the worker commits only there, and B bundles exactly
 * `base..team/<task-id>`. Commits B makes anywhere else do not travel — that is the guarantee,
 * not a gap.
 *
 * NOTHING NEW CROSSES THE WIRE, and that is deliberate rather than lucky. Measured before
 * choosing: `propose()` is handed a `proposalId`; `drainOffloadPeer` refuses unless
 * `approval.proposal_id === envelope.correlation_id`; and B builds its card id as
 * `remoteTaskCardId(correlationId)`. So the branch name is a pure function of a value that
 * already travels, computable identically on both machines, and the `task_request` allowlist in
 * `envelope.ts` is untouched. A still records it durably at propose time — an audit trail, not a
 * second source of truth. `pinsCorrelationIsProposalId` below is the guard for the one assumption
 * that whole derivation hangs on.
 *
 * NOT TO BE CONFUSED WITH THE QUARANTINE REF. A's quarantine imports onto
 * `refs/heads/teams/<team_id>/<correlation_id>` — `teams`, plural, on the RECEIVING machine. This
 * is `team/<task-id>`, singular, on the WORKING machine. Different machines, different
 * namespaces, no collision; they are named here together because at a glance they read alike.
 */
import type { BaseVerifyDeps } from './baseVerify';

/**
 * The card id B materializes for a remote request. It lives HERE, not in `remoteTaskCard.ts`,
 * purely to keep the import one-way: the branch name is built from the card id, so the module
 * that owns the branch owns the id too. `remoteTaskCard.ts` re-exports it, so every existing
 * caller is unchanged, and there is still exactly ONE definition — which is the property that
 * matters, since two machines derive a branch name from it.
 */
export function remoteTaskCardId(correlationId: string): string {
  return `remote-${correlationId}`;
}

/** A correlation id as the wire validates it: a UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The exact shape `resultBranchFor` produces — so a caller can refuse anything else. */
export const RESULT_BRANCH = /^team\/remote-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The branch this card's result must live on, or `null` when the id is not one we mint.
 *
 * Returns null rather than a best-effort name: a branch name built from an unvalidated string is
 * a shell/ref-injection surface and, worse, a name the two machines could disagree about.
 */
export function resultBranchFor(correlationId: string): string | null {
  if (typeof correlationId !== 'string' || !UUID.test(correlationId)) return null;
  return `team/${remoteTaskCardId(correlationId.toLowerCase())}`;
}

/** The fully-qualified ref, for the calls that must not let git guess. */
export function resultBranchRef(correlationId: string): string | null {
  const branch = resultBranchFor(correlationId);
  return branch && `refs/heads/${branch}`;
}

/** What `prepareResultBranch` can say. Every refusal is a name, not a false `ok`. */
export type PrepareResult =
  | { ok: true; branch: string; repo: string; created: boolean }
  | { ok: false; reason: 'unnameable' | 'repo-unresolved' | 'base-missing' | 'branch-conflict'
      | 'undeterminable' | 'git-failed' };

/** Reuses the floor's git shape rather than declaring a second one — `status` is `number | null`
 *  there. t-857: a null (spawn failed, killed, timed out, output past maxBuffer) is git NOT HAVING
 *  RUN, which `!== 0` silently folded into "the repository says no". The two are different answers
 *  and are now told apart at every seam that makes a claim about the repo: `undeterminable`, the
 *  word `verifyBase` and `bundleCandidate` already use for it. */
export interface PrepareDeps extends BaseVerifyDeps {
  resolveRepo(projectId: string): { ok: true; path: string } | { ok: false; reason: string };
}

/**
 * Put `team/<task-id>` at the agreed base, so the worker has somewhere to commit that the peer
 * will actually accept. Run when B materializes the card — before any worker touches the repo.
 *
 * THREE THINGS IT DELIBERATELY DOES NOT DO.
 *
 *  - It never checks the branch out. `update-ref` moves a ref and leaves the working tree alone;
 *    `git checkout` on a floor whose repo may be dirty, or mid-rebase, or being used by another
 *    agent right now, would destroy work to satisfy bookkeeping. Creating the ref is the part
 *    that is safe to do unasked.
 *  - It never MOVES a branch that already exists and descends from the base. That branch is the
 *    card's work in progress; resetting it to base on a replay or a restart would delete exactly
 *    what this whole convention exists to deliver. Re-preparing is therefore a no-op, which is
 *    what makes it safe to call from the owed-cards sweep that runs on every boot.
 *  - It never force-creates over a branch that does NOT descend from the base. That is
 *    `branch-conflict`: two different histories claiming one card, which an operator has to look
 *    at. Silently picking one would be the t-803 bug again, wearing a convention.
 */
export function prepareResultBranch(
  deps: PrepareDeps, correlationId: string, projectId: string, baseOid: string
): PrepareResult {
  const branch = resultBranchFor(correlationId);
  if (!branch) return { ok: false, reason: 'unnameable' };
  if (typeof baseOid !== 'string' || !/^[0-9a-f]{40}$/i.test(baseOid)) return { ok: false, reason: 'base-missing' };
  const repo = deps.resolveRepo(projectId);
  if (!repo.ok) return { ok: false, reason: 'repo-unresolved' };
  const base = baseOid.toLowerCase();
  const ref = `refs/heads/${branch}`;
  try {
    const known = deps.git(repo.path, ['cat-file', '-e', `${base}^{commit}`]);
    if (known.status === null) return { ok: false, reason: 'undeterminable' };
    if (known.status !== 0) return { ok: false, reason: 'base-missing' };
    // NO null guard here, deliberately (t-857, measured both ways). An unanswered `rev-parse`
    // falls through to the atomic create below, and a zero old-value is a compare-and-swap against
    // "no ref at all" — so it performs the very check this call could not: absent, and the branch
    // is created honestly; present, and the create FAILS instead of rewinding the card's work.
    // Guarding the null here would swap a refusal that cannot destroy anything for one more name.
    const existing = deps.git(repo.path, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
    if (existing.status === 0) {
      const tip = existing.stdout.trim().toLowerCase();
      if (tip === base) return { ok: true, branch, repo: repo.path, created: false };
      const descends = deps.git(repo.path, ['merge-base', '--is-ancestor', base, tip]);
      if (descends.status === null) return { ok: false, reason: 'undeterminable' };
      return descends.status === 0
        ? { ok: true, branch, repo: repo.path, created: false }
        : { ok: false, reason: 'branch-conflict' };
    }
    // `update-ref` with a zero old-value creates only if the ref is still absent, so two sweeps
    // racing cannot both "create" it and the loser fails loudly instead of overwriting.
    // `git-failed` covers a null here too, and honestly: it says the WRITE did not happen, which
    // is true whether git refused it or never ran. Nothing is claimed about the repository.
    if (deps.git(repo.path, ['update-ref', ref, base, '0'.repeat(40)]).status !== 0) return { ok: false, reason: 'git-failed' };
    return { ok: true, branch, repo: repo.path, created: true };
  } catch {
    return { ok: false, reason: 'git-failed' };
  }
}
