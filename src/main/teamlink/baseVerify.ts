/**
 * t-776 — the two facts that were hardcoded `false`, computed for real.
 *
 * `inboundTaskAllowed` already takes eight facts and is already wired into the inbound pipeline's
 * `authorize`. Six of them are real. Two — `baseKnown` and `baseCompatible` — are passed as the
 * literals `false`, ANDed with the rest, so the predicate **cannot return true for any
 * `task_request`, from any peer, under any configuration**. That is the deliberate inbound-dark
 * posture C10 pinned, and Kelly's 6th removal-red control guards it.
 *
 * So this module is not "add an authority layer". The gate exists; it is wired to a constant.
 * This supplies the missing two facts, and nothing else about the gate changes.
 *
 * THE THREE-STATE RULE, which is the whole point of the file. The card asked for "REAL Git/base
 * verification, not `status===0` which accepts EPERM". The precise hazard is not that `status===0`
 * is a wrong test — it is that a BOOLEAN HAS NOWHERE TO PUT "I could not find out", so a repo that
 * cannot be read gets silently filed under one of the two real answers. Here that would mean a
 * broken git authorizing remote execution.
 *
 * `absent` and `undeterminable` are also not the same thing to the human: one means *fetch the
 * base*, the other means *your git is broken*. Collapsing them sends an operator to fetch a commit
 * they already have.
 *
 * Both refuse the task. Only their diagnosis differs — and a gate that refuses for a reason nobody
 * can read is how an operator concludes the feature is simply broken.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { resolveProjectByRootCommit } from './projectId';

export type BasePresence =
  /** git answered, and the commit is here. The ONLY value that sets `baseKnown`. */
  | 'present'
  /** git answered, and it is not here. Fetch it. */
  | 'absent'
  /** git could not answer at all — not installed, not permitted, timed out, no repo. */
  | 'undeterminable';

export type BaseCompatibility = 'ancestor' | 'unrelated' | 'undeterminable';

/** A commit id we are willing to hand to git. Same shape offload.ts already enforces on the way
 *  out; re-checked here because this one arrives from a remote machine. A value that fails this
 *  never reaches a subprocess argument. */
export const OID = /^[0-9a-f]{7,64}$/i;

/**
 * t-776: `project_id` → local repository, by ROOT COMMIT.
 *
 * The first version of this matched an exact path or the final directory name. Jim found the hole
 * (DoD rev 2): that is a convention, not an identity, and it only works on the proposing side. See
 * projectId.ts for the contract god set — the root commit is the one thing a repository carries
 * that is identical in every clone, whatever the path or remote URL.
 *
 * god's bar is unchanged: only `registeredRepos` is scanned, and nothing outside it resolves.
 * Only the key changed, from a name to an identity.
 */
export type ProjectRepoResolution =
  | { ok: true; path: string }
  | { ok: false; reason: 'absent' | 'undeterminable' };

export function resolveProjectRepo(
  deps: BaseVerifyDeps, projectId: string, registeredRepos: readonly string[]
): ProjectRepoResolution {
  const match = resolveProjectByRootCommit(deps, projectId, registeredRepos);
  return match.ok ? { ok: true, path: resolve(match.path) } : match;
}

export interface GitRun { status: number | null; stdout: string }
export interface BaseVerifyDeps { git(repoPath: string, args: string[]): GitRun }

/**
 * Run git with nothing inherited that could change its answer: no system/global config, no
 * credential prompt, no remote protocols. A verification that a hostile repo config can steer is
 * not a verification.
 *
 * `status: null` is the case this whole module exists for — spawn itself failed (ENOENT, EPERM,
 * timeout), so there is no answer, only the absence of one.
 */
export function realGit(repoPath: string, args: string[]): GitRun {
  const result = spawnSync('git', ['-C', repoPath, '-c', 'protocol.allow=never', ...args], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  });
  if (result.error) return { status: null, stdout: '' };
  return { status: result.status, stdout: result.stdout ?? '' };
}

/** Is this exact commit object in this repository? */
export function verifyBase(deps: BaseVerifyDeps, repoPath: string, baseCommit: string): BasePresence {
  if (!OID.test(baseCommit ?? '')) return 'absent'; // malformed is a definite no, not a mystery
  let run: GitRun;
  try { run = deps.git(repoPath, ['cat-file', '-e', `${baseCommit}^{commit}`]); }
  catch { return 'undeterminable'; }
  if (run.status === 0) return 'present';
  if (run.status === null) return 'undeterminable'; // git never ran; we learned nothing
  return 'absent';
}

/**
 * Is the declared base on the line of work we are actually on?
 *
 * Deliberately narrow for 0.4.654: the base must be an ancestor of (or equal to) local HEAD.
 * `merge-base --is-ancestor` exits 0 for both, and 1 for a commit that exists but forked off some
 * other line. Widening this is a policy decision, not a release blocker — and a narrow gate that
 * refuses honestly is worth more than a broad one nobody can reason about.
 */
export function verifyBaseCompatible(deps: BaseVerifyDeps, repoPath: string, baseCommit: string): BaseCompatibility {
  if (!OID.test(baseCommit ?? '')) return 'unrelated';
  let run: GitRun;
  try { run = deps.git(repoPath, ['merge-base', '--is-ancestor', baseCommit, 'HEAD']); }
  catch { return 'undeterminable'; }
  if (run.status === 0) return 'ancestor';
  if (run.status === null) return 'undeterminable';
  return 'unrelated';
}

export interface BaseFacts {
  baseKnown: boolean;
  baseCompatible: boolean;
  /** Why, for the operator. `null` when both facts are true. */
  refusal: string | null;
}

/**
 * The two facts, plus the sentence explaining a refusal.
 *
 * Every path that is not an unambiguous, present, ancestor base yields `false/false` — the gate
 * closes identically however we got there. What changes is only what the operator is told, and
 * that is not decoration: `absent` and `undeterminable` and `not-registered` are three different
 * things for them to go and fix.
 */
export function baseFactsFor(deps: BaseVerifyDeps, args: {
  projectId: string; baseCommit: string; registeredRepos: readonly string[];
}): BaseFacts {
  const repo = resolveProjectRepo(deps, args.projectId, args.registeredRepos);
  if (!repo.ok) {
    const why = repo.reason === 'undeterminable'
      ? `could not tell which local repository project ${args.projectId} means — either two registered repositories share that root commit, or one could not be read`
      : `no registered repository on this machine has root commit ${args.projectId}; register the project first`;
    return { baseKnown: false, baseCompatible: false, refusal: why };
  }

  const presence = verifyBase(deps, repo.path, args.baseCommit);
  if (presence !== 'present') {
    return { baseKnown: false, baseCompatible: false, refusal: presence === 'undeterminable'
      ? `could not read the repository for "${args.projectId}" to check the task's base commit (is git available?)`
      : `the task's base commit is not in the local repository for "${args.projectId}"; fetch it first` };
  }

  const compatible = verifyBaseCompatible(deps, repo.path, args.baseCommit);
  if (compatible !== 'ancestor') {
    return { baseKnown: true, baseCompatible: false, refusal: compatible === 'undeterminable'
      ? `could not determine whether the task's base is on this branch's history for "${args.projectId}"`
      : `the task's base commit is not an ancestor of HEAD for "${args.projectId}"` };
  }
  return { baseKnown: true, baseCompatible: true, refusal: null };
}
