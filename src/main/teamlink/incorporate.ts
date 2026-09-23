/**
 * t-800 (D7, from Jim's gap audit) — the step that was missing at the end of convergence: reviewed
 * remote work ran in the sandbox and then had nowhere to go. `incorporate()` existed in the store,
 * no IPC reached it, and nothing ever put the candidate where a human could look at it with their
 * own tools.
 *
 * This module is that last step and nothing else. It does not decide whether the work is good —
 * C7 owns that, and the run happens before anything here is called. What it owns is the one
 * dangerous sentence in the feature: "take a commit a stranger sent and put it in my repository."
 *
 * The rules it keeps, all of them refusals rather than repairs:
 *   - the branch name is derived from the VALIDATED identity (two UUIDs), never from wire text;
 *   - the destination repo comes from the operator's own registered clones, resolved by the
 *     project_id contract (root-commit OID) — never from a path in an envelope;
 *   - the fetch is a plain ref create/fast-forward with no `+`, so git itself refuses to rewrite
 *     history, and a branch already pointing somewhere else is a conflict, not an overwrite;
 *   - nothing is ever checked out, merged, rebased or pushed: the landing is a REF, so the
 *     operator's working tree, index and HEAD are exactly where they left them;
 *   - re-landing the same candidate is idempotent, because a double click is not a new decision.
 *
 * Pure in the availability.ts sense: git runs through an injected runner, so the tests drive real
 * repositories without an app.
 */

import { spawnSync } from 'node:child_process';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OID = /^[0-9a-f]{40}$/;

/** Who sent it and which exchange it belongs to — the same two ids the quarantine ref is built
 *  from, so the branch in the operator's repo can be matched back to the row in the Inbox. */
export interface LandingIdentity {
  peer_team_id: string;
  correlation_id: string;
  candidate_oid: string;
}

export type ProjectResolution =
  | { ok: true; repo: string }
  /** Nothing registered here has that root commit — the project is simply not on this machine. */
  | { ok: false; reason: 'project-absent' }
  /** Two registered clones answer to the same project, or one could not be read. Ambiguity fails
   *  closed: landing into "probably the right repo" is not a thing this feature may do. */
  | { ok: false; reason: 'project-undeterminable' };

/** t-776's contract, consumed here as a seam: project_id is the OID of the repo's ROOT commit, and
 *  the resolver scans ONLY the operator's registeredRepos. This module never learns a path from
 *  the wire and never guesses one. */
export interface ProjectResolver {
  resolve(projectId: string): ProjectResolution;
}

export type LandingResult =
  | { ok: true; repo: string; branch: string; oid: string; alreadyLanded: boolean }
  | { ok: false; reason: 'invalid-identity' | 'project-absent' | 'project-undeterminable'
    | 'candidate-missing' | 'branch-conflict' | 'fetch-failed'; detail?: string };

export interface GitRun { status: number; stdout: string; stderr: string }
export type GitRunner = (cwd: string, args: readonly string[]) => GitRun;

/** The default runner. `core.hooksPath` is emptied because a fetch DOES run the
 *  reference-transaction hook, and the repository a candidate lands in is the operator's own —
 *  the one place where a hook they already trust must not be fired by remote work arriving. */
export const runGit: GitRunner = (cwd, args) => {
  const result = spawnSync('git', ['-c', 'core.hooksPath=', '-c', 'advice.detachedHead=false', ...args],
    { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' } });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

/** `teams/<team_id>/<correlation_id>` — the name the audit's D7 row asks for, and the same shape
 *  the quarantine already uses for its own ref, so the two are obviously the same thing. */
export function branchNameFor(identity: Pick<LandingIdentity, 'peer_team_id' | 'correlation_id'>): string | null {
  if (!UUID.test(identity.peer_team_id) || !UUID.test(identity.correlation_id)) return null;
  return `teams/${identity.peer_team_id}/${identity.correlation_id}`;
}

export function quarantineRefFor(identity: Pick<LandingIdentity, 'peer_team_id' | 'correlation_id'>): string | null {
  const branch = branchNameFor(identity);
  return branch && `refs/heads/${branch}`;
}

const oidOf = (git: GitRunner, repo: string, rev: string): string | null => {
  const seen = git(repo, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]);
  const oid = seen.stdout.trim();
  return seen.status === 0 && OID.test(oid) ? oid : null;
};

/**
 * Lands an ALREADY REVIEWED AND RUN candidate as a branch in the operator's own clone.
 *
 * The caller is responsible for the authority: this is only ever reached after C7's store has
 * revalidated the local review binding and the isolated run has passed. A remote `passed` claim
 * cannot reach here, because it is not an argument.
 */
export function landReviewedCandidate(
  quarantineRepo: string,
  projectId: string,
  identity: LandingIdentity,
  resolver: ProjectResolver,
  git: GitRunner = runGit
): LandingResult {
  const branch = branchNameFor(identity);
  if (!branch || !OID.test(identity.candidate_oid)) return { ok: false, reason: 'invalid-identity' };
  const sourceRef = `refs/heads/${branch}`;

  // The candidate must be in quarantine, at the exact oid we were told to land. A ref that moved
  // since the review means the thing that was reviewed is not the thing that would land.
  if (oidOf(git, quarantineRepo, sourceRef) !== identity.candidate_oid) return { ok: false, reason: 'candidate-missing' };

  const project = resolver.resolve(projectId);
  if (!project.ok) return { ok: false, reason: project.reason };
  const repo = project.repo;

  const existing = oidOf(git, repo, `refs/heads/${branch}`);
  // Already there, at exactly this candidate: the operator clicked twice, or the layer restarted.
  if (existing === identity.candidate_oid) return { ok: true, repo, branch, oid: existing, alreadyLanded: true };
  // Already there, pointing at something else: never rewritten from here. The operator's branch is
  // theirs — they may have committed on top of it — so this is reported and left alone.
  if (existing) return { ok: false, reason: 'branch-conflict', detail: existing };

  // No leading `+`: git refuses a non-fast-forward itself, so even a future caller that stops
  // checking `existing` cannot turn this into a history rewrite. `--no-tags` keeps the remote's
  // tag namespace out of the operator's repo entirely.
  const fetched = git(repo, ['fetch', '--no-tags', '--no-write-fetch-head', quarantineRepo, `${sourceRef}:refs/heads/${branch}`]);
  if (fetched.status !== 0) return { ok: false, reason: 'fetch-failed', detail: (fetched.stderr || fetched.stdout).trim().slice(0, 300) };

  // What is actually on the branch now, read back from the repo rather than assumed from the exit
  // code: the landing is only true if the operator can `git log` it.
  const landed = oidOf(git, repo, `refs/heads/${branch}`);
  if (landed !== identity.candidate_oid) return { ok: false, reason: 'fetch-failed', detail: `branch is ${landed ?? 'missing'}` };
  return { ok: true, repo, branch, oid: landed, alreadyLanded: false };
}
