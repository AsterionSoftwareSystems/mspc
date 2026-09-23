'use strict';

/**
 * t-800 (D7) — landing a reviewed candidate as a branch in the operator's own clone.
 *
 * Real git throughout: a real quarantine bare repo holding a real candidate commit, a real clone
 * standing in for a registered repo, and the real `git fetch` the module runs. Nothing here is a
 * fake, because every claim this file makes is about what git actually did to a repository.
 *
 * The dangerous sentence in this feature is "take a commit a stranger sent and put it in my
 * repository", so each test below is one refusal it must keep, and each is REMOVAL-RED: drop the
 * check and the assertion fails.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const INC = loadTs('src/main/teamlink/incorporate.ts');

const TEAM = '11111111-2222-4333-8444-555555555555';
const CORR = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const BRANCH = `teams/${TEAM}/${CORR}`;

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C',
    GIT_AUTHOR_NAME: 't800', GIT_AUTHOR_EMAIL: 't800@example.invalid',
    GIT_COMMITTER_NAME: 't800', GIT_COMMITTER_EMAIL: 't800@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t800-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A project repo with one commit, a bare "quarantine" holding a candidate commit on top of it,
 *  and the operator's own clone of the project — the three repositories this step spans. */
function world(t) {
  const base = temp(t);
  const origin = path.join(base, 'origin');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main', '.');
  fs.writeFileSync(path.join(origin, 'README.md'), 'base\n');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-qm', 'base');
  const baseOid = git(origin, 'rev-parse', 'HEAD');

  // The candidate: a commit made on top of the same base, which is what a peer would send.
  const workshop = path.join(base, 'workshop');
  git(base, 'clone', '-q', origin, workshop);
  fs.writeFileSync(path.join(workshop, 'fix.txt'), 'the remote work\n');
  git(workshop, 'add', '-A');
  git(workshop, 'commit', '-qm', 'candidate');
  const candidateOid = git(workshop, 'rev-parse', 'HEAD');

  // Quarantine: a bare repo with the candidate under the exact ref C7 calculates.
  const quarantine = path.join(base, 'quarantine.git');
  git(base, 'init', '-q', '--bare', quarantine);
  git(workshop, 'push', '-q', quarantine, `HEAD:refs/heads/${BRANCH}`);

  // The operator's registered clone — a DIFFERENT path and remote from the workshop, the way a
  // real second machine's clone is.
  const mine = path.join(base, 'mine');
  git(base, 'clone', '-q', origin, mine);

  return { base, origin, quarantine, mine, baseOid, candidateOid };
}

const resolverFor = (repo) => ({ resolve: () => ({ ok: true, repo }) });
const identity = (candidateOid) => ({ peer_team_id: TEAM, correlation_id: CORR, candidate_oid: candidateOid });

test('t-800: a reviewed candidate lands as a branch, and the operator\'s working tree is untouched', (t) => {
  const w = world(t);
  const headBefore = git(w.mine, 'rev-parse', 'HEAD');
  const branchBefore = git(w.mine, 'rev-parse', '--abbrev-ref', 'HEAD');

  const result = INC.landReviewedCandidate(w.quarantine, 'project-id', identity(w.candidateOid), resolverFor(w.mine));

  assert.deepEqual(result, { ok: true, repo: w.mine, branch: BRANCH, oid: w.candidateOid, alreadyLanded: false });
  assert.equal(git(w.mine, 'rev-parse', `refs/heads/${BRANCH}`), w.candidateOid, 'the branch is really there, readable with the operator\'s own git');
  assert.equal(git(w.mine, 'cat-file', '-p', `${BRANCH}:fix.txt`), 'the remote work', 'and the objects came with it');
  // Landing is a REF. Nothing was checked out, merged or rebased: remote work never moves the
  // operator off what they were doing.
  assert.equal(git(w.mine, 'rev-parse', 'HEAD'), headBefore);
  assert.equal(git(w.mine, 'rev-parse', '--abbrev-ref', 'HEAD'), branchBefore);
  assert.equal(git(w.mine, 'status', '--porcelain'), '', 'clean tree, no stray files');
  assert.equal(fs.existsSync(path.join(w.mine, 'fix.txt')), false, 'the candidate\'s file is in the object store, not in the checkout');
});

test('t-800: landing the same candidate twice is idempotent, not an error and not a second write', (t) => {
  const w = world(t);
  assert.equal(INC.landReviewedCandidate(w.quarantine, 'p', identity(w.candidateOid), resolverFor(w.mine)).ok, true);
  const again = INC.landReviewedCandidate(w.quarantine, 'p', identity(w.candidateOid), resolverFor(w.mine));
  assert.deepEqual(again, { ok: true, repo: w.mine, branch: BRANCH, oid: w.candidateOid, alreadyLanded: true });
});

test('t-800: a branch that already points somewhere else is a conflict — never overwritten, never forced', (t) => {
  const w = world(t);
  // The operator has already landed this exchange and committed on top of it: their work is on
  // that branch now. A second landing must not move it.
  git(w.mine, 'branch', BRANCH, w.baseOid);
  const mine = git(w.mine, 'rev-parse', `refs/heads/${BRANCH}`);

  const result = INC.landReviewedCandidate(w.quarantine, 'p', identity(w.candidateOid), resolverFor(w.mine));

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'branch-conflict');
  assert.equal(result.detail, mine);
  assert.equal(git(w.mine, 'rev-parse', `refs/heads/${BRANCH}`), mine, 'the operator\'s branch is exactly where they left it');
});

test('t-800: the candidate must be in quarantine at the reviewed oid — a moved or missing ref lands nothing', (t) => {
  const w = world(t);
  // What was reviewed is not what is on the ref any more.
  const other = git(w.mine, 'rev-parse', 'HEAD');
  assert.deepEqual(INC.landReviewedCandidate(w.quarantine, 'p', identity(other), resolverFor(w.mine)),
    { ok: false, reason: 'candidate-missing' });
  assert.equal(git(w.mine, 'branch', '--list', BRANCH), '', 'nothing was created on the way to that answer');

  const empty = path.join(w.base, 'empty.git');
  git(w.base, 'init', '-q', '--bare', empty);
  assert.deepEqual(INC.landReviewedCandidate(empty, 'p', identity(w.candidateOid), resolverFor(w.mine)),
    { ok: false, reason: 'candidate-missing' });
});

test('t-800: an unresolvable project lands nothing — absent and ambiguous both fail closed', (t) => {
  const w = world(t);
  for (const reason of ['project-absent', 'project-undeterminable']) {
    const resolver = { resolve: () => ({ ok: false, reason }) };
    assert.deepEqual(INC.landReviewedCandidate(w.quarantine, 'p', identity(w.candidateOid), resolver), { ok: false, reason });
  }
  assert.equal(git(w.mine, 'branch', '--list', BRANCH), '', 'no repo was touched: the destination was never decided');
});

test('t-800: the branch name comes from the validated identity, never from wire text', (t) => {
  const w = world(t);
  assert.equal(INC.branchNameFor({ peer_team_id: TEAM, correlation_id: CORR }), BRANCH);
  assert.equal(INC.quarantineRefFor({ peer_team_id: TEAM, correlation_id: CORR }), `refs/heads/${BRANCH}`);
  // Anything that is not a pair of UUIDs cannot name a ref here. `../` is the one that matters:
  // a ref path escaping refs/heads is how "a branch" becomes "any file in .git".
  for (const bad of ['../../HEAD', 'main', `${TEAM} --upload-pack=touch`, '', 'refs/heads/x']) {
    assert.equal(INC.branchNameFor({ peer_team_id: bad, correlation_id: CORR }), null, `team ${bad}`);
    assert.equal(INC.branchNameFor({ peer_team_id: TEAM, correlation_id: bad }), null, `correlation ${bad}`);
    assert.deepEqual(INC.landReviewedCandidate(w.quarantine, 'p', { peer_team_id: bad, correlation_id: CORR, candidate_oid: w.candidateOid }, resolverFor(w.mine)),
      { ok: false, reason: 'invalid-identity' });
  }
  assert.deepEqual(INC.landReviewedCandidate(w.quarantine, 'p', { peer_team_id: TEAM, correlation_id: CORR, candidate_oid: 'not-an-oid' }, resolverFor(w.mine)),
    { ok: false, reason: 'invalid-identity' });
});

test('t-800: a fetch that fails is reported as a failure, with nothing half-landed', (t) => {
  const w = world(t);
  // A quarantine path that is not a repository: the fetch cannot succeed, and the answer must not
  // be a cheerful ok built out of the exit code nobody read.
  const notARepo = path.join(w.base, 'not-a-repo');
  fs.mkdirSync(notARepo);
  const result = INC.landReviewedCandidate(notARepo, 'p', identity(w.candidateOid), resolverFor(w.mine));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'candidate-missing', 'it never gets as far as fetching');

  // And a fetch that runs but leaves the branch elsewhere is caught by reading the ref back.
  const lying = (cwd, args) => (args[0] === 'fetch' ? { status: 0, stdout: '', stderr: '' } : INC.runGit(cwd, args));
  const lied = INC.landReviewedCandidate(w.quarantine, 'p', identity(w.candidateOid), resolverFor(w.mine), lying);
  assert.equal(lied.ok, false);
  assert.equal(lied.reason, 'fetch-failed');
  assert.match(lied.detail, /missing/);
});

test('t-800: the fetch refspec is not forced, so git itself refuses to rewrite the operator\'s history', (t) => {
  const w = world(t);
  const seen = [];
  const spy = (cwd, args) => { seen.push(args.join(' ')); return INC.runGit(cwd, args); };
  INC.landReviewedCandidate(w.quarantine, 'p', identity(w.candidateOid), resolverFor(w.mine), spy);
  const fetch = seen.find((a) => a.startsWith('fetch'));
  assert.ok(fetch, 'a fetch happened');
  assert.equal(fetch.includes(`+refs/heads/${BRANCH}`), false, 'no leading + : a non-fast-forward is git\'s to refuse');
  assert.ok(fetch.includes('--no-tags'), 'the peer\'s tag namespace stays out of the operator\'s repo');
  for (const forbidden of ['--force', '-f', 'merge', 'checkout', 'reset', 'push']) {
    assert.equal(seen.some((a) => a.split(' ').includes(forbidden)), false, `landing never runs ${forbidden}`);
  }
});
