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
 * WHY THIS CACHES, AND WHY THE KEY IS NOT JUST THE PATH. `rev-list --max-parents=0` walks the whole
 * history, and this runs inside an inbound authorization, over every registered repo, per envelope.
 * It has to be cached.
 *
 * My first version keyed on the path alone and said "a root commit is immutable". That sentence was
 * true about the OBJECT and false about the ANSWER, which is the lexicographic minimum of the roots
 * reachable from HEAD — and merging an unrelated history adds a root. Ryan reproduced the identity
 * changing against real git, with no repointed path and no restart, while the cache kept serving
 * the old one. So the key is (path, HEAD): the answer is stable for a given HEAD, not for a given
 * path, and `rev-parse HEAD` is a constant-time lookup rather than the walk it protects.
 */
import type { BaseVerifyDeps, GitRun } from './baseVerify';

export type RootCommit =
  | { ok: true; oid: string }
  /** git could not answer — not a repo, not readable, not installed. Never "no root". */
  | { ok: false; reason: 'undeterminable' };

const OID_LINE = /^[0-9a-f]{7,64}$/i;

/**
 * (path + HEAD) → root commit.
 *
 * t-776 R2 / Ryan M4: I cached by path alone, on the premise that "a root commit is immutable".
 * The OBJECT is immutable. The **set of roots reachable from HEAD** is not — merging an unrelated
 * history, or switching branches, can add a root, and since the contract picks the lexicographic
 * minimum, the canonical identity legitimately changes. Ryan reproduced it against real git: the
 * identity moved from d0c77be… to 71e954a… with no repointed path and no restart, and the cached
 * value stayed on the old one.
 *
 * So HEAD is part of the key. `rev-parse HEAD` is a constant-time lookup, unlike the history walk
 * it is protecting, so the cache still does its job.
 */
const cache = new Map<string, RootCommit>();

/**
 * The cheap half of the key: which commit HEAD is at, and whether the history is TRUNCATED.
 *
 * Ryan M4 (round 2): (path, HEAD) was still not enough. `git fetch --unshallow` deepens a shallow
 * clone WITHOUT moving HEAD, and the roots reachable from that same HEAD change — a shallow clone's
 * "root" is just the oldest commit it happens to have. Same key, different answer.
 *
 * So shallowness joins the key. It is one more constant-time lookup, and getting this wrong means
 * serving a project identity that no longer matches what the peer computes.
 */
function repoKeyParts(deps: BaseVerifyDeps, repoPath: string): { oid: string; truncated: boolean } | null {
  let head: GitRun, shallow: GitRun;
  try {
    head = deps.git(repoPath, ['rev-parse', 'HEAD']);
    shallow = deps.git(repoPath, ['rev-parse', '--is-shallow-repository']);
  } catch { return null; }
  if (head.status !== 0) return null;
  const oid = head.stdout.trim().toLowerCase();
  if (!OID_LINE.test(oid)) return null;
  // An older git without --is-shallow-repository answers non-zero; unknown is treated exactly like
  // truncated, because not knowing whether the history is complete is not knowing the root.
  const truncated = shallow.status !== 0 || shallow.stdout.trim() !== 'false';
  return { oid, truncated };
}

/** Exposed for tests: a cache that survived a test would make the next one lie. */
export function clearRootCommitCache(): void { cache.clear(); }

export function rootCommitOf(deps: BaseVerifyDeps, repoPath: string): RootCommit {
  // No HEAD means git could not answer at all — there is nothing to key a cache on, and nothing
  // to report but "we could not find out".
  const parts = repoKeyParts(deps, repoPath);
  if (!parts) return { ok: false, reason: 'undeterminable' };
  // god's ruling (2026-09-23), ending the back-and-forth: A SHALLOW HISTORY IS UNDETERMINABLE.
  // A truncated clone does not know its real root — its oldest commit is a graft boundary, not an
  // origin — and the shallow BOOLEAN is not that boundary either: `--deepen 1` moves the root
  // while HEAD and shallow=true both stay put. There is no key that makes this cacheable, so it
  // is not cached and it fails closed.
  if (parts.truncated) return { ok: false, reason: 'undeterminable' };
  const key = `${repoPath}\n${parts.oid}`;
  const hit = cache.get(key);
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
  cache.set(key, answer); // only a real answer is remembered, and only for THIS head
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

  if (matches.length > 1) return { ok: false, reason: 'undeterminable' };

  // Ryan H1. I handled "nothing matched AND something was unreadable" and missed its sibling:
  // SOMETHING matched and something was unreadable. One match is only an answer if it is the ONLY
  // match, and a repo we could not read might have been a second one — so uniqueness is exactly
  // what we failed to establish. The first version returned the match here, and my own test
  // asserted that it should. Both were wrong for the same reason: a resolution has to be unique,
  // and unread is not the same as not-matching.
  if (anyUnreadable) return { ok: false, reason: 'undeterminable' };
  if (matches.length === 1) return { ok: true, path: matches[0] };
  return { ok: false, reason: 'absent' };
}
