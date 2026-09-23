/**
 * t-776 — what a `project_id` IS, so both machines can mean the same repository by it.
 *
 * My first cut resolved `project_id` against `registeredRepos` by exact path or final directory
 * name. Jim (DoD rev 2) found the hole: that only works on A, and by luck. `project_id` was an
 * opaque string nobody minted, `registeredRepos` is indexed by PATH, and on B — the side that
 * actually verifies the base — there is nothing but the envelope's `project_id` and `base_commit`.
 * Two machines naming a directory the same is a convention, not an identity, so B could mostly
 * only answer `undeterminable`.
 *
 * god's contract (2026-09-23): **`project_id` is the OID of the repository's ROOT COMMIT.**
 *
 * It is the one identity a repository carries that is the same in every clone: independent of the
 * local path, of the remote URL (ssh vs https), and of whether the peer is working from a fork. A
 * name can collide or be renamed; a root commit cannot be either without being a different
 * repository.
 *
 * Multiple roots (grafted or merged histories) are real, so the rule is the lexicographically
 * smallest — an arbitrary tie-break, but a DETERMINISTIC one, which is the only property that
 * matters: both sides must pick the same root from the same history without talking to each other.
 *
 * A ROOT COMMIT IS IMMUTABLE, WHICH IS WHY THIS CACHES. `rev-list --max-parents=0` walks the whole
 * history, and this runs inside an inbound authorization on a per-envelope path, over every
 * registered repo. Computing it once per path per process is safe precisely because the answer
 * cannot change for a given repository — and a path re-pointed at a DIFFERENT repository is a
 * restart-shaped event, not something to invalidate a cache over.
 */
import type { BaseVerifyDeps, GitRun } from './baseVerify';

export type RootCommit =
  | { ok: true; oid: string }
  /** git could not answer — not a repo, not readable, not installed. Never "no root". */
  | { ok: false; reason: 'undeterminable' };

const OID_LINE = /^[0-9a-f]{7,64}$/i;

/** path → root commit, for the life of the process. See the note above on why that is safe. */
const cache = new Map<string, RootCommit>();

/** Exposed for tests: a cache that survived a test would make the next one lie. */
export function clearRootCommitCache(): void { cache.clear(); }

export function rootCommitOf(deps: BaseVerifyDeps, repoPath: string): RootCommit {
  const hit = cache.get(repoPath);
  if (hit) return hit;

  let run: GitRun;
  try { run = deps.git(repoPath, ['rev-list', '--max-parents=0', 'HEAD']); }
  catch { return { ok: false, reason: 'undeterminable' }; } // not cached: a transient failure is not an answer
  if (run.status !== 0) return { ok: false, reason: 'undeterminable' };

  const roots = run.stdout.split('\n').map((line) => line.trim()).filter((line) => OID_LINE.test(line));
  if (!roots.length) return { ok: false, reason: 'undeterminable' };

  // Deterministic tie-break for a grafted/merged history: both sides must choose the same root
  // from the same commits without consulting each other.
  const oid = roots.map((r) => r.toLowerCase()).sort()[0];
  const answer: RootCommit = { ok: true, oid };
  cache.set(repoPath, answer); // only a real answer is remembered
  return answer;
}

export type ProjectMatch =
  | { ok: true; path: string }
  /** No registered repository has this root commit. A definite "not here". */
  | { ok: false; reason: 'absent' }
  /** Two registered repos share it, or git could not tell us. Fails closed either way. */
  | { ok: false; reason: 'undeterminable' };

/**
 * `project_id` → a local repository path, by root commit.
 *
 * Scans ONLY `registeredRepos` — god's bar, unchanged from the first design: "a guessed path in an
 * inbound gate is an execution hole". Only the key changed, from a name to an identity.
 *
 * Two registered clones of the same repository is an ordinary thing to have, and it is reported as
 * `undeterminable` rather than resolved by list order. Picking the first would make which repo
 * happened to be registered first into a decision about where remote work runs.
 */
export function resolveProjectByRootCommit(
  deps: BaseVerifyDeps, projectId: string, registeredRepos: readonly string[]
): ProjectMatch {
  if (typeof projectId !== 'string' || !OID_LINE.test(projectId.trim())) return { ok: false, reason: 'absent' };
  const wanted = projectId.trim().toLowerCase();

  const matches: string[] = [];
  let anyUnreadable = false;
  for (const repo of registeredRepos) {
    if (typeof repo !== 'string' || !repo) continue;
    const root = rootCommitOf(deps, repo);
    if (!root.ok) { anyUnreadable = true; continue; }
    if (root.oid === wanted) matches.push(repo);
  }

  if (matches.length === 1) return { ok: true, path: matches[0] };
  if (matches.length > 1) return { ok: false, reason: 'undeterminable' };
  // Nothing matched. If some repo could not be read, we genuinely do not know whether IT was the
  // one — saying "absent" there would be asserting something we did not check.
  return anyUnreadable ? { ok: false, reason: 'undeterminable' } : { ok: false, reason: 'absent' };
}
