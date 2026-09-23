'use strict';

/**
 * t-803 — the artifacts half of the remote answer.
 *
 * t-797 ships `artifacts: []` on purpose, so a remote CODE task could only ever return prose and
 * C11 — fully wired on A — had nothing to converge. These pin the producer.
 *
 * REAL GIT, REAL BUNDLES. The thing under test is "what did B actually commit on top of the agreed
 * base", and that is a question only git can answer. A stubbed runner would let a wrong rev-range
 * pass forever, and the failure would land on the FAR machine as `artifact-mismatch` — the hardest
 * place to diagnose it. So every case here builds a real repository, commits into it, and asks git
 * to make a real bundle, which is then verified by unbundling it into a fresh clone.
 *
 * The claim shape is checked against C11's OWN validator (`joinConvergence`), not a copy of its
 * rules — t-778.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { bundleCandidate, convergenceBlock, convergenceVerification, bundleDigest } =
  loadTs('src/main/teamlink/remoteArtifact.ts');
const { realGit } = loadTs('src/main/teamlink/baseVerify.ts');
const { joinConvergence } = loadTs('src/main/teamlink/convergence.ts');

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't803', GIT_AUTHOR_EMAIL: 't@803',
  GIT_COMMITTER_NAME: 't803', GIT_COMMITTER_EMAIL: 't@803',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

/** Deps shaped exactly as production wires them: real git, real temp file. */
function deps(tmpRoot) {
  let n = 0;
  return {
    git: realGit,
    bundlePath: () => path.join(tmpRoot, `candidate-${n++}.bundle`),
    readBundle: (p) => fs.readFileSync(p),
    removeBundle: (p) => fs.rmSync(p, { force: true })
  };
}

const MAX = 64 * 1024 * 1024;

// t-810: the card's result lives on `team/<task-id>`, so the fixture models B as B now is —
// base on the trunk, work on the result branch. A fixture that kept committing on `main` would
// be testing a machine this code no longer describes.
const CORR = '11111111-2222-4333-8444-555555555555';
const BRANCH = `team/remote-${CORR}`;

/** A repo with a base commit, then `extra` commits of "remote work" on the RESULT BRANCH. */
function makeRepo(label, extra = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t803-${label}-`));
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', '-b', BRANCH]);
  for (let i = 0; i < extra; i++) {
    fs.writeFileSync(path.join(dir, `work${i}.txt`), `work ${i}`);
    git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', `remote work ${i}`]);
  }
  return { dir, base, head: git(dir, ['rev-parse', 'HEAD']) };
}

test('t-803: the bundle carries exactly the commits made on top of the agreed base', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't803-tmp-'));
  const repo = makeRepo('work', 2);

  const made = bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, MAX);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.candidate_oid, repo.head, 'the candidate is the RESULT BRANCH tip, not HEAD');
  assert.ok(made.bytes.length > 0);

  // PROVE the bytes are a usable bundle rather than trusting git's exit code: unbundle into a
  // fresh clone of the base and check the two work commits arrive.
  const bundleFile = path.join(tmp, 'verify.bundle');
  fs.writeFileSync(bundleFile, made.bytes);
  const receiver = fs.mkdtempSync(path.join(os.tmpdir(), 't803-recv-'));
  assert.equal(spawnSync('git', ['clone', '-q', repo.dir, receiver, '--no-local'], { encoding: 'utf8', env: GIT_ENV }).status, 0);
  git(receiver, ['reset', '--hard', repo.base]);
  git(receiver, ['fetch', bundleFile, `${BRANCH}:refs/heads/candidate`]);
  assert.equal(git(receiver, ['rev-parse', 'refs/heads/candidate']), repo.head, 'the candidate commit arrived');
  assert.equal(git(receiver, ['rev-list', '--count', `${repo.base}..refs/heads/candidate`]), '2', 'both work commits arrived');

  // And the temp bundle does not outlive the call.
  assert.equal(fs.existsSync(path.join(tmp, 'candidate-0.bundle')), false, 'the temp bundle is cleaned up');
});

test('t-803: a card that committed nothing returns NOTHING-COMMITTED, not an empty artifact', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't803-tmp2-'));
  const repo = makeRepo('prose', 0); // the result branch IS the base
  assert.deepEqual(bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, MAX), { ok: false, reason: 'nothing-committed' });

  // Control: one commit and the same repo produces an artifact.
  fs.writeFileSync(path.join(repo.dir, 'later.txt'), 'later');
  git(repo.dir, ['add', '-A']); git(repo.dir, ['commit', '-q', '-m', 'later']);
  assert.equal(bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, MAX).ok, true, 'control: a commit is bundled');
});

test('t-803: git that cannot answer is UNDETERMINABLE — never a silent empty result', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't803-tmp3-'));
  const notARepo = fs.mkdtempSync(path.join(os.tmpdir(), 't803-bare-'));
  assert.deepEqual(bundleCandidate(deps(tmp), notARepo, 'a'.repeat(40), BRANCH, MAX), { ok: false, reason: 'undeterminable' });

  const repo = makeRepo('unknown-base', 1);
  // A base this repo has never heard of: B is on a different history than the request assumed.
  assert.deepEqual(bundleCandidate(deps(tmp), repo.dir, 'b'.repeat(40), BRANCH, MAX), { ok: false, reason: 'undeterminable' });
  // A base that is not even an oid never reaches a subprocess argument.
  assert.deepEqual(bundleCandidate(deps(tmp), repo.dir, 'not-an-oid', BRANCH, MAX), { ok: false, reason: 'undeterminable' });
  assert.deepEqual(bundleCandidate(deps(tmp), repo.dir, '', BRANCH, MAX), { ok: false, reason: 'undeterminable' });
});

test('t-803: a result larger than the transfer ceiling is refused here, not truncated on the wire', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't803-tmp4-'));
  const repo = makeRepo('big', 1);
  const made = bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, MAX);
  assert.equal(made.ok, true, 'control: it fits under the real ceiling');
  // The same bundle against a ceiling smaller than itself.
  assert.deepEqual(bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, made.bytes.length - 1),
    { ok: false, reason: 'too-large' });
  assert.equal(bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, made.bytes.length).ok, true,
    'exactly at the ceiling still fits — the cutoff is "larger than", not "as large as"');
});

test('t-803: the claim is what C11 accepts, and the digest comes from the OFFER', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't803-tmp5-'));
  const repo = makeRepo('claim', 1);
  const made = bundleCandidate(deps(tmp), repo.dir, repo.base, BRANCH, MAX);
  assert.equal(made.ok, true);

  const digest = bundleDigest(made.bytes);
  const offer = { transfer_id: 'transfer-1', sha256: digest };
  const block = convergenceBlock(repo.base, offer, made.candidate_oid);
  assert.deepEqual(block, { base_oid: repo.base,
    artifacts: [{ transfer_id: 'transfer-1', transfer_digest: digest, candidate_oid: repo.head }] });

  // Driven through C11's OWN validator, not a copy of its rules.
  const identity = { peer_team_id: 'B', correlation_id: 'c-1', project_id: 'p-1', base_oid: repo.base };
  const response = { ...identity, status: 'done', artifacts: block.artifacts,
    verification: convergenceVerification({ self_reported: true, spend_basis: 'measured-window' }, ['test output']) };
  const offered = new Map(block.artifacts.map((a) => [a.transfer_id, a]));
  const joined = joinConvergence(identity, response, offered, false);
  assert.equal(joined.ok, true, `C11 accepted the claim: ${JSON.stringify(joined)}`);

  // The negative control that matters: a digest that is NOT the transferred bytes is refused.
  const wrong = { ...response, artifacts: [{ ...block.artifacts[0], transfer_digest: 'f'.repeat(64) }] };
  assert.deepEqual(joinConvergence(identity, wrong, offered, false), { ok: false, reason: 'artifact-mismatch' });
});

test('t-803: verification gains what C11 requires and KEEPS what t-797 put there', () => {
  const t797 = { self_reported: true, spend_basis: 'measured-window', spend_note: 'a window delta' };
  const merged = convergenceVerification(t797, ['test output', 'the diff']);

  // Added — without these three, joinConvergence answers `verification-missing` and every
  // artifact is wasted.
  assert.equal(merged.method, 'self-reported');
  assert.equal(merged.outcome, 'reported-complete');
  assert.deepEqual(merged.evidence_refs, ['test output', 'the diff']);
  // Kept — the settlement side reads these, and they are not this card's to change.
  assert.equal(merged.self_reported, true);
  assert.equal(merged.spend_basis, 'measured-window');
  assert.equal(merged.spend_note, 'a window delta');

  // The outcome is B's own report, and says which it is when there was no report at all.
  assert.equal(convergenceVerification({ self_reported: false }, []).outcome, 'completed-without-report');

  // C11 refuses the un-merged t-797 shape — this is why the merge exists.
  const identity = { peer_team_id: 'B', correlation_id: 'c', project_id: 'p', base_oid: 'a'.repeat(40) };
  assert.deepEqual(joinConvergence(identity, { ...identity, status: 'done', artifacts: [], verification: t797 }, new Map(), false),
    { ok: false, reason: 'verification-missing' }, 'the bare t-797 verification cannot converge');
  assert.equal(joinConvergence(identity, { ...identity, status: 'done', artifacts: [], verification: merged }, new Map(), false).ok,
    true, 'the merged one can');
});

test('t-803: a malformed claim is refused rather than put on the wire', () => {
  const good = { transfer_id: 't', sha256: 'a'.repeat(64) };
  const base = 'b'.repeat(40), candidate = 'c'.repeat(40);
  assert.ok(convergenceBlock(base, good, candidate), 'control');
  assert.equal(convergenceBlock('short', good, candidate), null, 'a base that is not 40 hex');
  assert.equal(convergenceBlock(base, good, 'short'), null, 'a candidate that is not 40 hex');
  assert.equal(convergenceBlock(base, { transfer_id: 't', sha256: 'nope' }, candidate), null, 'a digest that is not sha256');
  assert.equal(convergenceBlock(base, { transfer_id: '', sha256: 'a'.repeat(64) }, candidate), null, 'no transfer id');
  assert.equal(convergenceBlock(base, null, candidate), null, 'no offer at all');
});
