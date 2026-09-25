'use strict';

/**
 * t-810 — the commits that travel are THIS CARD'S, and nothing else's.
 *
 * t-803 bundled `base..HEAD` of the registered repo and said so plainly in its own header: there
 * was no result-branch convention, so the candidate was "HEAD at poll time". The cost was exact —
 * an unrelated commit made on the same branch after the base travelled to the peer as this card's
 * answer — and t-803 recorded it rather than hiding it, because closing it needed a decision that
 * was not its to make.
 *
 * The decision: the work lives on `team/<task-id>`, branched from the agreed base; B bundles
 * exactly that range; A refuses a bundle carrying any history that does not descend from the base.
 *
 * WHAT THESE TESTS ARE FOR. Two of them are the ones god asked for by name, and they are written
 * as REMOVAL-RED: delete the guard and they must go red. The rest exist because the convention is
 * only as good as the one assumption it rests on — that the branch name is computable identically
 * on both machines — so that assumption is pinned rather than trusted.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const { resultBranchFor, resultBranchRef, remoteTaskCardId, prepareResultBranch, RESULT_BRANCH } =
  loadTs('src/main/teamlink/resultBranch.ts');

const CORR = '11111111-2222-4333-8444-555555555555';
const BRANCH = `team/remote-${CORR}`;

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const gitOrThrow = (dir, args) => {
  const r = git(dir, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return r.stdout.trim();
};

/** A repo with one base commit on the trunk. Nothing else — B starts here. */
function repoWithBase(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t810-${label}-`));
  gitOrThrow(dir, ['init', '-q', '-b', 'main']);
  gitOrThrow(dir, ['config', 'user.email', 't810@example.invalid']);
  gitOrThrow(dir, ['config', 'user.name', 't810']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: gitOrThrow(dir, ['rev-parse', 'HEAD']) };
}

const deps = (resolved) => ({
  git: (repoPath, args) => git(repoPath, args),
  resolveRepo: () => resolved
});

/* ───────────────────────── the name, on both machines ───────────────────────── */

test('t-810: the branch name is a pure function of an id that already travels', () => {
  assert.equal(resultBranchFor(CORR), BRANCH);
  assert.equal(resultBranchRef(CORR), `refs/heads/${BRANCH}`);
  // Same id in, same name out — that is the whole reason nothing new has to cross the wire.
  assert.equal(resultBranchFor(CORR.toUpperCase()), BRANCH, 'case cannot make two machines disagree');
  assert.equal(resultBranchFor(CORR), `team/${remoteTaskCardId(CORR)}`, 'built from the card id, not beside it');
  assert.ok(RESULT_BRANCH.test(BRANCH));
});

test('t-810: anything that is not an id we mint gets NO name, rather than a best-effort one', () => {
  // A branch name built from an unvalidated string is a ref-injection surface and, worse, a name
  // the two machines could disagree about. Null is the only honest answer.
  for (const bad of ['', '../../etc', 'not-a-uuid', `${CORR} --upload-pack=x`, `${CORR}\nrefs/heads/main`,
                     'refs/heads/main', null, undefined, 42, {}]) {
    assert.equal(resultBranchFor(bad), null, `${JSON.stringify(bad)} must not become a branch name`);
  }
  for (const bad of ['team/main', 'team/remote-', 'teams/remote-' + CORR, `team/remote-${CORR}/x`]) {
    assert.equal(RESULT_BRANCH.test(bad), false, `${bad} must not pass as a result branch`);
  }
});

/* ─────────────────── B: the branch exists before the worker does ─────────────────── */

test('t-810: preparing puts the branch at the base, and says it created it', () => {
  const repo = repoWithBase('prepare');
  const made = prepareResultBranch(deps({ ok: true, path: repo.dir }), CORR, 'p', repo.base);
  assert.deepEqual(made, { ok: true, branch: BRANCH, repo: repo.dir, created: true });
  assert.equal(gitOrThrow(repo.dir, ['rev-parse', BRANCH]), repo.base);
  // And it never touched the working tree: HEAD is where it was.
  assert.equal(gitOrThrow(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
});

test('t-810: preparing twice is a NO-OP, and the second time never rewinds real work', () => {
  const repo = repoWithBase('idempotent');
  const d = deps({ ok: true, path: repo.dir });
  assert.equal(prepareResultBranch(d, CORR, 'p', repo.base).created, true);

  // The worker commits. This is the state a replay, a restart, or the owed-cards sweep will meet.
  gitOrThrow(repo.dir, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'work.txt'), 'the card result');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'work']);
  const tip = gitOrThrow(repo.dir, ['rev-parse', BRANCH]);
  assert.notEqual(tip, repo.base);

  const again = prepareResultBranch(d, CORR, 'p', repo.base);
  assert.deepEqual(again, { ok: true, branch: BRANCH, repo: repo.dir, created: false });
  assert.equal(gitOrThrow(repo.dir, ['rev-parse', BRANCH]), tip,
    'resetting the branch to base here would delete exactly what this convention exists to deliver');
});

test('t-810: a branch on a DIFFERENT history is a conflict an operator must see', () => {
  const repo = repoWithBase('conflict');
  gitOrThrow(repo.dir, ['checkout', '-q', '--orphan', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'other.txt'), 'a different history');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'unrelated']);

  assert.deepEqual(prepareResultBranch(deps({ ok: true, path: repo.dir }), CORR, 'p', repo.base),
    { ok: false, reason: 'branch-conflict' });
});

test('t-810: every other refusal has its own name too', () => {
  const repo = repoWithBase('refusals');
  const ok = deps({ ok: true, path: repo.dir });
  assert.deepEqual(prepareResultBranch(ok, 'not-a-uuid', 'p', repo.base), { ok: false, reason: 'unnameable' });
  assert.deepEqual(prepareResultBranch(ok, CORR, 'p', 'b'.repeat(40)), { ok: false, reason: 'base-missing' });
  assert.deepEqual(prepareResultBranch(ok, CORR, 'p', 'not-an-oid'), { ok: false, reason: 'base-missing' });
  assert.deepEqual(prepareResultBranch(deps({ ok: false, reason: 'project-absent' }), CORR, 'p', repo.base),
    { ok: false, reason: 'repo-unresolved' });
  // A directory that is not a repository is `base-missing` (git cannot vouch for the base),
  // never a statement about a branch on a machine that has no repo.
  const notARepo = fs.mkdtempSync(path.join(os.tmpdir(), 't810-bare-'));
  assert.deepEqual(prepareResultBranch(deps({ ok: true, path: notARepo }), CORR, 'p', repo.base),
    { ok: false, reason: 'base-missing' });
});

/* ─────── (3) B bundles the branch, never HEAD — the removal-red pair ─────── */

const { bundleCandidate } = loadTs('src/main/teamlink/remoteArtifact.ts');

const bundleDeps = (root) => {
  let n = 0;
  return {
    git: (repoPath, args) => git(repoPath, args),
    bundlePath: () => path.join(root, `out-${n++}.bundle`),
    readBundle: (p) => fs.readFileSync(p),
    removeBundle: (p) => { try { fs.unlinkSync(p); } catch { /* best effort */ } }
  };
};

/** base commit, an UNRELATED commit on the trunk, and the card's work on the result branch. */
function repoWithBoth(label) {
  const repo = repoWithBase(label);
  gitOrThrow(repo.dir, ['branch', BRANCH, repo.base]);
  gitOrThrow(repo.dir, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'card.txt'), 'the card result');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'card work']);
  const candidate = gitOrThrow(repo.dir, ['rev-parse', 'HEAD']);
  gitOrThrow(repo.dir, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(repo.dir, 'private.txt'), 'local work nobody asked to send');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'unrelated local work']);
  return { ...repo, candidate, head: gitOrThrow(repo.dir, ['rev-parse', 'HEAD']) };
}

test('t-810 (3) REMOVAL-RED: the candidate is the branch tip; going back to HEAD ships the wrong commits', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't810-b-'));
  const repo = repoWithBoth('bundle');

  const made = bundleCandidate(bundleDeps(tmp), repo.dir, repo.base, BRANCH, 64 * 1024 * 1024);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.candidate_oid, repo.candidate, 'the card\'s branch tip');
  assert.notEqual(made.candidate_oid, repo.head,
    'HEAD carries an unrelated local commit — a producer that reverted to HEAD would ship it');

  // Not a claim about the oid alone: prove the BYTES carry the card commit and not the other one.
  const file = path.join(tmp, 'check.bundle');
  fs.writeFileSync(file, made.bytes);
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 't810-clone-'));
  gitOrThrow(clone, ['init', '-q', '-b', 'main']);
  gitOrThrow(clone, ['fetch', '-q', file, `${BRANCH}:refs/heads/candidate`]);
  const subjects = gitOrThrow(clone, ['log', '--format=%s', 'candidate']).split('\n');
  assert.ok(subjects.includes('card work'), 'the card commit travels');
  assert.equal(subjects.includes('unrelated local work'), false, 'the unrelated commit does NOT');
});

test('t-810 (3) REMOVAL-RED: a missing or diverged branch is NAMED, never silently HEAD', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't810-n-'));

  // No branch, but a perfectly good commit on the trunk: exactly what t-803 would have shipped.
  const absent = repoWithBase('absent');
  fs.writeFileSync(path.join(absent.dir, 'x.txt'), 'x');
  gitOrThrow(absent.dir, ['add', '-A']); gitOrThrow(absent.dir, ['commit', '-q', '-m', 'trunk work']);
  assert.deepEqual(bundleCandidate(bundleDeps(tmp), absent.dir, absent.base, BRANCH, 64 * 1024 * 1024),
    { ok: false, reason: 'result-branch-missing' });

  // A branch, on a history the requester never agreed to.
  const diverged = repoWithBase('diverged');
  gitOrThrow(diverged.dir, ['checkout', '-q', '--orphan', BRANCH]);
  fs.writeFileSync(path.join(diverged.dir, 'y.txt'), 'y');
  gitOrThrow(diverged.dir, ['add', '-A']); gitOrThrow(diverged.dir, ['commit', '-q', '-m', 'other history']);
  assert.deepEqual(bundleCandidate(bundleDeps(tmp), diverged.dir, diverged.base, BRANCH, 64 * 1024 * 1024),
    { ok: false, reason: 'result-branch-diverged' });

  // And a branch name we did not mint is refused before git is asked anything.
  assert.deepEqual(bundleCandidate(bundleDeps(tmp), absent.dir, absent.base, 'refs/heads/main', 64 * 1024 * 1024),
    { ok: false, reason: 'undeterminable' });
});

/* ─── (4) A refuses a bundle carrying history that does not descend from base ─── */

const { TeamQuarantine } = loadTs('src/main/teamlink/quarantine.ts');
const { createHash } = require('node:crypto');

test('t-810 (4) REMOVAL-RED: a bundle advertising an unrelated head is refused, not imported', () => {
  const repo = repoWithBase('import');
  gitOrThrow(repo.dir, ['branch', BRANCH, repo.base]);
  gitOrThrow(repo.dir, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'card.txt'), 'result');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'card work']);
  const candidate = gitOrThrow(repo.dir, ['rev-parse', 'HEAD']);

  // A SECOND head, on a history of its own. A sender that bundled `--all`, or chose to, would
  // put this into A's quarantine where only `candidate_oid` was ever checked.
  gitOrThrow(repo.dir, ['checkout', '-q', '--orphan', 'stowaway']);
  fs.writeFileSync(path.join(repo.dir, 'stowaway.txt'), 'history A never agreed to');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'stowaway']);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't810-q-'));
  const both = path.join(tmp, 'both.bundle');
  gitOrThrow(repo.dir, ['bundle', 'create', '-q', both, BRANCH, 'stowaway']);
  const clean = path.join(tmp, 'clean.bundle');
  gitOrThrow(repo.dir, ['bundle', 'create', '-q', clean, BRANCH]);

  const identity = (file) => ({
    team_id: '22222222-3333-4444-8555-666666666666', correlation_id: CORR, project_id: 'proj',
    transfer_digest: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    base_oid: repo.base, candidate_oid: candidate
  });

  const q1 = new TeamQuarantine(fs.mkdtempSync(path.join(os.tmpdir(), 't810-qa-')));
  assert.deepEqual(q1.importBundle(both, identity(both)), { ok: false, reason: 'bundle-unrelated-history' },
    // t-819: this message used to say "nothing in that file is imported". It is not true — the
    // ancestry check runs after `unbundle`, so the objects ARE here and only the ref is withheld.
    // The wrong belief was written in two places at once (here and in quarantine.ts), which is
    // how a wrong belief survives review: each copy looks like corroboration of the other.
    'the stowaway head does not descend from the base, so no ref is created for it');

  // POSITIVE CONTROL — without this the assertion above would pass against a check that refuses
  // every bundle, which is the only way a "refused" test can lie.
  const q2 = new TeamQuarantine(fs.mkdtempSync(path.join(os.tmpdir(), 't810-qb-')));
  assert.equal(q2.importBundle(clean, identity(clean)).ok, true,
    'the same work, without the stowaway, still imports');
});

/* ───────────────── the assumption the whole derivation rests on ───────────────── */

const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const OFFLOAD = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/offload.ts'), 'utf8');
const ARTIFACT = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/remoteArtifact.ts'), 'utf8');

test('t-810: correlation_id IS the proposal_id — the one fact the branch name hangs on', () => {
  // Nothing new crosses the wire ONLY because both machines can compute the name from an id that
  // already travels. That is true because dispatch refuses unless the approval's proposal_id and
  // the envelope's correlation_id are the same string. If that equality is ever relaxed, A and B
  // would silently derive DIFFERENT branch names and every artifact would come back
  // `result-branch-missing` — so it is pinned here, next to what depends on it.
  assert.match(OFFLOAD, /approval\.proposal_id !== envelope\.correlation_id/,
    'dispatch must keep refusing when the two ids differ');
  assert.match(OFFLOAD, /result_branch: resultBranchFor\(proposalId\)/,
    'A records the branch it expects, from the same id');
});

test('t-810 WIRING: production really prepares the branch and really bundles it', () => {
  // The t-803 lesson, applied to its own successor: `bundleCandidate` and `prepareResultBranch`
  // can both be correct and tested while index.ts hands one the wrong facts or never calls the
  // other. Module tests cannot see that; this reads the real file.
  assert.match(SOURCE, /import \{ prepareResultBranch \} from '\.\/teamlink\/resultBranch';/);
  assert.match(SOURCE, /const prepared = prepareResultBranch\(/,
    'B must prepare the branch when it materializes the card');
  assert.match(SOURCE, /kind: 'team-result-branch-ready'[\s\S]{0,200}?branch: prepared\.branch/,
    'and say so in the log, with the branch it made');
  assert.match(SOURCE, /kind: 'team-result-branch-refused'[\s\S]{0,120}?reason: prepared\.reason/,
    'a refusal is named, never silent');

  // The producer takes the branch from the correlation id and passes it on — not HEAD.
  assert.match(ARTIFACT, /const branch = resultBranchFor\(origin\.correlationId\);/);
  assert.match(ARTIFACT, /bundleCandidate\(deps, repo\.path, origin\.baseCommit, branch, deps\.maxBytes\)/);
  assert.doesNotMatch(ARTIFACT, /'bundle', 'create', path, 'HEAD'/, 'HEAD must never be the range again');
  assert.doesNotMatch(ARTIFACT, /\$\{baseOid\}\.\.HEAD/, 'nor the range spelled against HEAD');
});
