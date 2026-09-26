'use strict';

/**
 * t-852 — `bundleCandidate`: the seams t-850 left unpinned, and the mislabel that asking the right
 * question uncovered.
 *
 * t-850 pinned one guard and measured that six more survived every test. The bar for this card was
 * deliberately higher than "make them red": **reachability measured per clause**. Asking that
 * instead of asking for survival is what produced the fix below — a survival-only pass would have
 * pinned the wrong behaviour and called it done.
 *
 * WHAT REACHABILITY ANSWERED. The production `deps.git` is `realGit`, which ends
 * `if (result.error) return { status: null, stdout: '' }`. It does not throw: a spawn failure
 * (ENOENT, EPERM, the 10s timeout, a fork failure, output past the 4MB maxBuffer) comes back as a
 * NULL STATUS. So the `try/catch` at each seam cannot fire from the production dep — those are
 * CONTRACT pins, worth having because the dep is injectable, but honestly labelled as such. Writing
 * that contract out for all six is what exposed `bundle create` as the one seam that had no catch
 * at all: the case for it failed, and the asymmetry it found is the second fix in this card.
 *
 * AND WHAT IT UNCOVERED. `status: null` is the failure that IS reachable, and two seams misread it.
 * `if (x.status !== 0)` is true for null, so a git that never ran was reported as
 * `result-branch-missing` (asserting the branch is absent) and `result-branch-diverged` (accusing
 * the peer's history of being a different line of work). Both are claims about a repository that
 * nothing examined. `cat-file` and `rev-list` in the same function already split these, and
 * `verifyBase` next door says it outright: "git never ran; we learned nothing".
 *
 * Every seam case below pins BOTH directions, because a fix that returned `undeterminable` for
 * every non-zero status would satisfy the null half while destroying the distinction it exists for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { bundleCandidate } = loadTs('src/main/teamlink/remoteArtifact.ts');
const { realGit } = loadTs('src/main/teamlink/baseVerify.ts');

const CORR = '11111111-2222-4333-8444-555555555555';
const BRANCH = `team/remote-${CORR}`;
const MAX = 64 * 1024 * 1024;

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const gitOrThrow = (dir, args) => {
  const r = git(dir, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return r.stdout.trim();
};

/** A real repo with a base and one commit on the result branch. */
function repo(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t852-${label}-`));
  gitOrThrow(dir, ['init', '-q', '-b', 'main']);
  gitOrThrow(dir, ['config', 'user.email', 't852@example.invalid']);
  gitOrThrow(dir, ['config', 'user.name', 't852']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'base']);
  const base = gitOrThrow(dir, ['rev-parse', 'HEAD']);
  gitOrThrow(dir, ['checkout', '-q', '-b', BRANCH]);
  fs.writeFileSync(path.join(dir, 'card.txt'), 'work');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'card work']);
  return { dir, base, candidate: gitOrThrow(dir, ['rev-parse', 'HEAD']) };
}

/** Real git everywhere; `at` names the ONE subcommand to interfere with. */
function deps(root, at, how) {
  let n = 0;
  return {
    git: (repoPath, args) => {
      const sub = args[0] === 'bundle' ? `bundle ${args[1]}` : args[0];
      if (sub === at) return how(() => git(repoPath, args));
      return git(repoPath, args);
    },
    bundlePath: () => path.join(root, `out-${n++}.bundle`),
    readBundle: (p) => fs.readFileSync(p),
    removeBundle: (p) => { try { fs.unlinkSync(p); } catch { /* best effort */ } }
  };
}
const tmp = (l) => fs.mkdtempSync(path.join(os.tmpdir(), `t852-${l}-`));

/* ─────── THE FIX: "git never ran" is not a finding about the repository ─────── */

test('t-852 FIX: git never answering at `rev-parse` is undeterminable, NOT result-branch-missing', () => {
  const r = repo('null-revparse');
  const made = bundleCandidate(deps(tmp('n1'), 'rev-parse', () => ({ status: null, stdout: '' })),
    r.dir, r.base, BRANCH, MAX);
  assert.deepEqual(made, { ok: false, reason: 'undeterminable' },
    'a spawn failure must not be reported as a missing branch');
});

test('t-852 FIX: a REAL missing branch is still result-branch-missing', () => {
  // The other direction, and the reason it is here: a "fix" that answered `undeterminable` for every
  // non-zero status would pass the case above while destroying the distinction it exists for.
  const r = repo('missing');
  gitOrThrow(r.dir, ['checkout', '-q', 'main']);
  gitOrThrow(r.dir, ['branch', '-D', BRANCH]);
  assert.deepEqual(bundleCandidate(deps(tmp('n2'), '__none__', (real) => real()), r.dir, r.base, BRANCH, MAX),
    { ok: false, reason: 'result-branch-missing' }, 'git ANSWERED, and the answer was "no such ref"');
});

test('t-852 FIX: git never answering at `merge-base` is undeterminable, NOT result-branch-diverged', () => {
  const r = repo('null-mergebase');
  const made = bundleCandidate(deps(tmp('n3'), 'merge-base', () => ({ status: null, stdout: '' })),
    r.dir, r.base, BRANCH, MAX);
  assert.deepEqual(made, { ok: false, reason: 'undeterminable' },
    'a spawn failure must not be an accusation about the peer\'s history');
});

test('t-852 FIX: a REAL divergence is still result-branch-diverged', () => {
  const r = repo('diverged');
  gitOrThrow(r.dir, ['checkout', '-q', '--orphan', 'other']);
  fs.writeFileSync(path.join(r.dir, 'y.txt'), 'y');
  gitOrThrow(r.dir, ['add', '-A']); gitOrThrow(r.dir, ['commit', '-q', '-m', 'other history']);
  gitOrThrow(r.dir, ['branch', '-f', BRANCH, 'other']);
  assert.deepEqual(bundleCandidate(deps(tmp('n4'), '__none__', (real) => real()), r.dir, r.base, BRANCH, MAX),
    { ok: false, reason: 'result-branch-diverged' }, 'git ANSWERED, and the answer was "not an ancestor"');
});

test('t-852: the two seams that were already right stay right', () => {
  // `cat-file` and `rev-list` split null from non-zero before this card. Pinned so the fix cannot
  // drift them, and so the consistency argument the fix rests on is itself checked.
  for (const seam of ['cat-file', 'rev-list']) {
    const r = repo(`ok-${seam}`);
    assert.deepEqual(bundleCandidate(deps(tmp('n5'), seam, () => ({ status: null, stdout: '' })),
      r.dir, r.base, BRANCH, MAX), { ok: false, reason: 'undeterminable' }, `${seam} on null`);
  }
});

/* ─────── P7 (from t-850's gate): the oid check is a PREFIX check ─────── */

test('t-852 (P7): an advertised head whose REF NAME contains the promised oid is refused', () => {
  const r = repo('p7');
  // Kelly first called this mutant unrealistic. It is not: one line, one head, the promised oid
  // present — but as part of the ref NAME, not as the advertised oid. `includes` accepts it.
  const made = bundleCandidate(deps(tmp('p7'), 'bundle list-heads', (real) => {
    real();
    return { status: 0, stdout: `${'0'.repeat(40)} refs/heads/${r.candidate}\n` };
  }), r.dir, r.base, BRANCH, MAX);
  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' },
    'the oid must be the ADVERTISED oid, not a substring of the line');
});

/* ─────── P6: not a gap. A proved equivalence, executed rather than described ─────── */

test('t-852 (P6): `length !== 1` and `length > 1` are the same predicate — nothing can separate them', () => {
  // P6 survived t-850 and was routed here as a gap. It is not one: String.prototype.split never
  // returns an empty array, so length >= 1 always and the two forms agree on every input. Pinning
  // it is impossible; proving it is cheap, and the proof executes so a broken premise goes red.
  for (const s of ['', '\n', 'a', 'a\n', '\na', 'a\nb', '\n\n', 'x'.repeat(200),
    `${'a'.repeat(40)} refs/heads/x`, `${'a'.repeat(40)} refs/heads/x\n${'b'.repeat(40)} refs/heads/y`]) {
    const n = s.split('\n').length;
    assert.ok(n >= 1, `split never yields an empty array; ${JSON.stringify(s)} gave ${n}`);
    assert.equal(n !== 1, n > 1, `the predicates disagree on ${JSON.stringify(s)}`);
  }
});

/* ─────── the seams' CONTRACT with an injected git, labelled as contract ─────── */

for (const [seam, reason] of [
  ['cat-file', 'undeterminable'],
  ['rev-parse', 'undeterminable'],
  ['merge-base', 'undeterminable'],
  ['rev-list', 'undeterminable'],
  ['bundle create', 'bundle-failed'],
  ['bundle list-heads', 'bundle-failed']
]) {
  test(`t-852 CONTRACT: a throwing git at \`${seam}\` becomes ${reason}, never an escape`, () => {
    const r = repo(`s-${seam.replace(/\W+/g, '-')}`);
    let reached = 0;
    const made = bundleCandidate(deps(tmp('s'), seam, () => { reached += 1; throw new Error(`boom at ${seam}`); }),
      r.dir, r.base, BRANCH, MAX);
    assert.equal(reached, 1, `the seam \`${seam}\` was actually reached`);
    assert.deepEqual(made, { ok: false, reason }, 'a throwing dep becomes a NAMED refusal');
  });
}

test('t-852 CONTRACT: a throwing readBundle becomes bundle-failed', () => {
  const r = repo('readbundle');
  const base = deps(tmp('rb'), '__none__', (real) => real());
  assert.deepEqual(bundleCandidate({ ...base, readBundle: () => { throw new Error('EIO'); } },
    r.dir, r.base, BRANCH, MAX), { ok: false, reason: 'bundle-failed' });
});

test('t-852 FIX: a throwing `bundle create` no longer ESCAPES the function', () => {
  // This case began life asserting the opposite. Writing the contract for all six seams and letting
  // the code answer showed `bundle create` was the one without a catch: the throw left
  // bundleCandidate through the outer finally and past sendCandidateArtifact's unguarded call site.
  // It was pinned as it behaved, reported, and fixed — so now it asserts the contract for real.
  //
  // Kept as its own case rather than folded into the loop above: the loop says "this seam honours
  // the contract", while this one says "and it does not escape", which is the specific regression
  // that would return if the catch were removed. `assert.doesNotThrow` is the half the loop cannot
  // express, because a throw there would fail the case without naming why.
  const r = repo('create');
  let made;
  assert.doesNotThrow(() => {
    made = bundleCandidate(deps(tmp('create'), 'bundle create', () => { throw new Error('EIO on create'); }),
      r.dir, r.base, BRANCH, MAX);
  }, 'a throwing `bundle create` must not propagate out of bundleCandidate');
  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' },
    'it becomes the same named refusal the status check already returns');
});

/* ─────── why the contract cases are contract and not live guards: measured ─────── */

test('t-852: realGit turns a spawn failure into status:null and does NOT throw', () => {
  // The measurement that reframes every CONTRACT case above, so it executes instead of sitting in
  // prose. maxBuffer is 4MB; a log with patches exceeds it, spawnSync reports `error`, realGit maps
  // it to a null status. Nothing throws — which is why `status: null`, not an exception, is the
  // failure this function actually meets, and why the mislabel above mattered.
  const root = path.resolve(__dirname, '..');
  let over;
  assert.doesNotThrow(() => { over = realGit(root, ['log', '-p', '--max-count=400']); },
    'realGit must not throw when the child cannot deliver its output');
  assert.equal(over.status, null, 'output past maxBuffer comes back as "git never answered"');
  assert.equal(over.stdout, '', 'and with no stdout to misread as an answer');

  const fine = realGit(root, ['rev-parse', 'HEAD']);
  assert.equal(fine.status, 0, 'and an ordinary command still answers normally');
  assert.match(fine.stdout.trim(), /^[0-9a-f]{40}$/, 'with a real oid');
});
