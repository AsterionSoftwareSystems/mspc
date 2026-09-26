'use strict';

/**
 * t-857 — when git NEVER RAN, `prepareResultBranch` must not make a claim about the repository.
 *
 * `realGit` (baseVerify) ends `if (result.error) return { status: null, stdout: '' }`: a spawn that
 * fails — ENOENT, EPERM, the 10s timeout, a fork failure, output past the 4MB maxBuffer — comes
 * back as `status: null` and never as a throw. So `status !== 0` is true for a git that produced no
 * answer at all, and two seams here were turning that silence into an accusation:
 *
 *   - `cat-file -e <base>` → `base-missing`     — says the base is NOT in the repo.
 *   - `merge-base --is-ancestor` → `branch-conflict` — accuses an existing branch of a divergence.
 *
 * Both were measured end-to-end (one seam nulled at a time, each with the world needed to reach it)
 * before a line was changed. They now say `undeterminable`, the word `verifyBase` and
 * `bundleCandidate` already use for the same condition — one name for one thing, across the module
 * boundary, which is the vocabulary split that produced this bug class in the first place.
 *
 * THE OTHER TWO SEAMS ARE LEFT ALONE, and that is a finding rather than an omission:
 *
 *   - `rev-parse --verify` null → falls through to the atomic create, which is SAFE BY
 *     CONSTRUCTION (cases 5 and 6 execute both halves of the proof). Do not "fix" it: see case 6.
 *   - `update-ref` null → `git-failed`, which is honest — nothing was claimed about the repo,
 *     only that the write did not happen (case 7).
 *
 * Every case that nulls a seam also asserts `reached === 1`: a row whose seam never executed says
 * nothing about that seam, and an earlier version of this probe had exactly such a row.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { prepareResultBranch } = loadTs('src/main/teamlink/resultBranch.ts');
const { realGit } = loadTs('src/main/teamlink/baseVerify.ts');

const CORR = '11111111-2222-4333-8444-555555555555';
const BRANCH = `team/remote-${CORR}`;

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const gitOrThrow = (dir, args) => {
  const r = git(dir, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.status}`);
  return r.stdout.trim();
};

function repoWithBase(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t857-${label}-`));
  gitOrThrow(dir, ['init', '-q', '-b', 'main']);
  gitOrThrow(dir, ['config', 'user.email', 't857@example.invalid']);
  gitOrThrow(dir, ['config', 'user.name', 't857']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: gitOrThrow(dir, ['rev-parse', 'HEAD']) };
}

/** The card's branch on a history that does NOT descend from the base. */
function withOrphanBranch(repo) {
  gitOrThrow(repo.dir, ['checkout', '-q', '--orphan', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'other.txt'), 'a different history');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'unrelated']);
  gitOrThrow(repo.dir, ['checkout', '-q', 'main']);
  return gitOrThrow(repo.dir, ['rev-parse', BRANCH]);
}

/** The card's branch AT the base — the ordinary "already prepared" world. */
function withBranchAtBase(repo) {
  gitOrThrow(repo.dir, ['branch', BRANCH, repo.base]);
}

/**
 * Real git everywhere except one seam, which answers the way a spawn failure does: no status, no
 * output, no throw. `reached` is the guard against a row that proves nothing.
 */
function nulling(repoPath, match) {
  const box = { reached: 0 };
  box.deps = {
    git: (dir, args) => {
      if (match(args)) { box.reached += 1; return { status: null, stdout: '' }; }
      return git(dir, args);
    },
    resolveRepo: () => ({ ok: true, path: repoPath })
  };
  return box;
}

/**
 * Real git everywhere, nothing faked — but counting. A positive control that passes because some
 * OTHER guard refused first proves nothing about the seam it claims to be about, and `base-missing`
 * in particular has a second source (the oid format check above the try block).
 */
function counting(repoPath, match) {
  const box = { reached: 0 };
  box.deps = {
    git: (dir, args) => { if (match(args)) box.reached += 1; return git(dir, args); },
    resolveRepo: () => ({ ok: true, path: repoPath })
  };
  return box;
}

const isCatFile = (a) => a[0] === 'cat-file';
const isRevParse = (a) => a[0] === 'rev-parse' && a[1] === '--verify';
const isMergeBase = (a) => a[0] === 'merge-base';
const isUpdateRef = (a) => a[0] === 'update-ref';

/* ───────────── 1–2 · cat-file: silence is not an answer about the base ───────────── */

test('t-857 (1) cat-file that never ran is `undeterminable`, not "the base is missing"', () => {
  const repo = repoWithBase('catfile-null');
  const box = nulling(repo.dir, isCatFile);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', repo.base),
    { ok: false, reason: 'undeterminable' });
  assert.equal(box.reached, 1, 'the seam must actually have executed');
  // And the base really IS in the repo: the old answer was not merely unhelpful, it was false.
  assert.equal(gitOrThrow(repo.dir, ['cat-file', '-t', repo.base]), 'commit');
});

test('t-857 (2) a base git really CANNOT find is still `base-missing`', () => {
  // The positive control, and the half that blocks the lazy fix: mapping every non-zero to
  // `undeterminable` would lose a definite answer that an operator can act on.
  const repo = repoWithBase('catfile-real');
  const box = counting(repo.dir, isCatFile);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', 'b'.repeat(40)),
    { ok: false, reason: 'base-missing' });
  // 40 hex characters, so the format check above the try block passes it through: this refusal
  // really is git's answer and not the cheaper guard's.
  assert.equal(box.reached, 1, 'the refusal must come from the seam this case is about');
});

/* ───────────── 3–4 · merge-base: silence is not an accusation ───────────── */

test('t-857 (3) merge-base that never ran is `undeterminable`, not "the branch diverged"', () => {
  const repo = repoWithBase('mergebase-null');
  // The branch must EXIST and sit somewhere other than the base, or the seam is never reached.
  withOrphanBranch(repo);
  const box = nulling(repo.dir, isMergeBase);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', repo.base),
    { ok: false, reason: 'undeterminable' });
  assert.equal(box.reached, 1, 'the seam must actually have executed');
});

test('t-857 (4) a branch that really does NOT descend from the base is still `branch-conflict`', () => {
  const repo = repoWithBase('mergebase-real');
  const tip = withOrphanBranch(repo);
  const box = counting(repo.dir, isMergeBase);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', repo.base),
    { ok: false, reason: 'branch-conflict' });
  assert.equal(box.reached, 1, 'the refusal must come from the seam this case is about');
  // The conflict is real, not an artifact of the fixture: no ancestry either way.
  assert.notEqual(git(repo.dir, ['merge-base', '--is-ancestor', repo.base, tip]).status, 0);
});

/* ───────────── 5–6 · rev-parse: NOT a defect — safe by construction ───────────── */

test('t-857 (5) rev-parse that never ran, with the ref ABSENT: the create is correct', () => {
  // Reads like the same bug — a null falls out of `status === 0` into the create path — and is
  // not one. `update-ref <ref> <base> 0000…` is a compare-and-swap against "no ref at all", so
  // it performs the very check the unanswered rev-parse could not: the branch is created only
  // because it was genuinely absent, and `created: true` is a true statement.
  const repo = repoWithBase('revparse-absent');
  const box = nulling(repo.dir, isRevParse);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', repo.base),
    { ok: true, branch: BRANCH, repo: repo.dir, created: true });
  assert.equal(box.reached, 1);
  assert.equal(gitOrThrow(repo.dir, ['rev-parse', BRANCH]), repo.base);
});

test('t-857 (6) rev-parse that never ran, with the ref PRESENT: refused, and the work survives', () => {
  // The half that makes case 5 a proof instead of a coincidence. With the branch already carrying
  // the card's work, the unanswered rev-parse cannot see it — and the zero old-value makes the
  // create FAIL rather than overwrite. Losing this behaviour is the reason not to "fix" the seam:
  // adding a null guard here would trade a refusal that cannot destroy work for one more name.
  const repo = repoWithBase('revparse-present');
  gitOrThrow(repo.dir, ['branch', BRANCH, repo.base]);
  gitOrThrow(repo.dir, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'work.txt'), 'the card result');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'work']);
  gitOrThrow(repo.dir, ['checkout', '-q', 'main']);
  const tip = gitOrThrow(repo.dir, ['rev-parse', BRANCH]);
  assert.notEqual(tip, repo.base);

  const box = nulling(repo.dir, isRevParse);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', repo.base),
    { ok: false, reason: 'git-failed' });
  assert.equal(box.reached, 1);
  assert.equal(gitOrThrow(repo.dir, ['rev-parse', BRANCH]), tip,
    'the atomic create must never rewind the branch it could not see');
});

/* ───────────── 7 · update-ref: already honest ───────────── */

test('t-857 (7) update-ref that never ran is `git-failed` — a statement about the WRITE, not the repo', () => {
  const repo = repoWithBase('updateref-null');
  const box = nulling(repo.dir, isUpdateRef);
  assert.deepEqual(prepareResultBranch(box.deps, CORR, 'p', repo.base),
    { ok: false, reason: 'git-failed' });
  assert.equal(box.reached, 1);
  assert.equal(git(repo.dir, ['rev-parse', '--verify', '-q', BRANCH]).status, 1,
    'nothing was written, and nothing was claimed to have been');
});

/* ───────────── 8 · the happy paths the fix must not have moved ───────────── */

test('t-857 (8) with real git, every outcome is exactly what t-810 fixed', () => {
  const made = repoWithBase('unchanged-create');
  const d1 = { git, resolveRepo: () => ({ ok: true, path: made.dir }) };
  assert.deepEqual(prepareResultBranch(d1, CORR, 'p', made.base),
    { ok: true, branch: BRANCH, repo: made.dir, created: true });
  assert.deepEqual(prepareResultBranch(d1, CORR, 'p', made.base),
    { ok: true, branch: BRANCH, repo: made.dir, created: false }, 're-preparing stays a no-op');

  const ahead = repoWithBase('unchanged-ahead');
  withBranchAtBase(ahead);
  gitOrThrow(ahead.dir, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(ahead.dir, 'w.txt'), 'w');
  gitOrThrow(ahead.dir, ['add', '-A']); gitOrThrow(ahead.dir, ['commit', '-q', '-m', 'w']);
  gitOrThrow(ahead.dir, ['checkout', '-q', 'main']);
  assert.deepEqual(prepareResultBranch({ git, resolveRepo: () => ({ ok: true, path: ahead.dir }) },
    CORR, 'p', ahead.base), { ok: true, branch: BRANCH, repo: ahead.dir, created: false });
});

/* ───────────── 9 · why null is reachable at all, measured on this machine ───────────── */

test('t-857 (9) realGit answers a blown maxBuffer with status null and no throw', () => {
  // The premise of the whole card, executed rather than quoted: production passes `realGit`, whose
  // last line is `if (result.error) return { status: null, stdout: '' }`. 4MB of `log -p` from the
  // repo hosting this test is past its maxBuffer, so the spawn errors — and the caller gets a null
  // status, not an exception. If this ever stops holding, this case goes red and says so.
  const root = path.resolve(__dirname, '..');
  let run;
  assert.doesNotThrow(() => { run = realGit(root, ['log', '-p', '--max-count=400']); });
  assert.equal(run.status, null, 'a spawn that errored must surface as null, never as a throw');
  assert.equal(realGit(root, ['rev-parse', 'HEAD']).status, 0, 'and ordinary calls still answer');
});

/* ───────────── 10 · the catch is a CONTRACT pin, and says so ───────────── */

test('t-857 (10) a git that THROWS is still `git-failed` — contract, not a reachable path', () => {
  // Unreachable with `realGit` (case 9 measures why), so this pins the contract for any future
  // injected runner that does throw: a throw is a failure to run, never a claim about the repo.
  const repo = repoWithBase('throwing');
  const deps = { git: () => { throw new Error('no git on this machine'); },
    resolveRepo: () => ({ ok: true, path: repo.dir }) };
  assert.deepEqual(prepareResultBranch(deps, CORR, 'p', repo.base), { ok: false, reason: 'git-failed' });
});
