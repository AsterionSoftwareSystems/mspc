'use strict';

/**
 * t-819 — the two items t-810's gate recorded and did not fix.
 *
 * (a) A COMMENT THAT WAS WRONG, and a test message that was wrong the same way. Both said that
 *     reading `bundle list-heads` before `unbundle` means a refusal "leaves no objects behind".
 *     It cannot: `merge-base --is-ancestor` needs the commits to exist in the repo, so the
 *     ancestry test necessarily runs AFTER the import. The objects are there; what the refusal
 *     withholds is the REF. The prose is corrected in both places, and the FACT is pinned here,
 *     because a corrected comment is still a comment — the next person to "clean up on refusal"
 *     should have to make a test say so out loud.
 *
 * (b) THE PRODUCER'S TOCTOU GUARD HAD NO PIN. `bundleCandidate` resolves the branch tip, writes
 *     the bundle from the REF, then re-reads the bundle's advertised head to catch the branch
 *     having moved in between. Deleting that re-read left the whole suite green, so the guard was
 *     one edit away from being read as decorative — the exact class t-824 deleted guards for.
 *
 * HOW (b) IS PROVOKED, and this is the part worth reading: the race is reproduced for REAL, not
 * simulated. The injected `git` does not fake `list-heads` output — it commits a new commit on
 * the result branch at the moment `bundle create` is about to run, exactly where the real window
 * is. Everything after that is unmodified git: the bundle genuinely carries the newer tip, and
 * `list-heads` genuinely reports an oid the producer never promised. A stub that simply returned
 * a mismatched string would prove the comparison compiles, not that the guard catches the thing
 * it exists for — t-832's lesson, applied before it could bite again.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { bundleCandidate } = loadTs('src/main/teamlink/remoteArtifact.ts');
const { TeamQuarantine } = loadTs('src/main/teamlink/quarantine.ts');

const CORR = '11111111-2222-4333-8444-555555555555';
const TEAM = '22222222-3333-4444-8555-666666666666';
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

function repoWithBase(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t819-${label}-`));
  gitOrThrow(dir, ['init', '-q', '-b', 'main']);
  gitOrThrow(dir, ['config', 'user.email', 't819@example.invalid']);
  gitOrThrow(dir, ['config', 'user.name', 't819']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'base']);
  return { dir, base: gitOrThrow(dir, ['rev-parse', 'HEAD']) };
}

/** base + the card's work on the result branch, checked out on the trunk again. */
function repoWithWork(label) {
  const repo = repoWithBase(label);
  gitOrThrow(repo.dir, ['branch', BRANCH, repo.base]);
  gitOrThrow(repo.dir, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(repo.dir, 'card.txt'), 'the card result');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'card work']);
  const candidate = gitOrThrow(repo.dir, ['rev-parse', 'HEAD']);
  gitOrThrow(repo.dir, ['checkout', '-q', 'main']);
  return { ...repo, candidate };
}

const bundleDeps = (root, onGit) => {
  let n = 0;
  return {
    git: (repoPath, args) => { if (onGit) onGit(repoPath, args); return git(repoPath, args); },
    bundlePath: () => path.join(root, `out-${n++}.bundle`),
    readBundle: (p) => fs.readFileSync(p),
    removeBundle: (p) => { try { fs.unlinkSync(p); } catch { /* best effort */ } }
  };
};

/* ───────────────────────── (b) the producer's TOCTOU guard ───────────────────────── */

test('t-819 (b) REMOVAL-RED: a branch that moves after the tip is read is caught, not shipped', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't819-toctou-'));
  const repo = repoWithWork('toctou');

  // The real window: the tip has been resolved, the bundle has not been written yet. Advancing
  // the branch HERE is what a concurrent commit on the worker's result branch does.
  let moved = null;
  const deps = bundleDeps(tmp, (repoPath, args) => {
    if (moved || args[0] !== 'bundle' || args[1] !== 'create') return;
    gitOrThrow(repoPath, ['checkout', '-q', BRANCH]);
    fs.writeFileSync(path.join(repoPath, 'late.txt'), 'committed while the bundle was being made');
    gitOrThrow(repoPath, ['add', '-A']); gitOrThrow(repoPath, ['commit', '-q', '-m', 'late work']);
    moved = gitOrThrow(repoPath, ['rev-parse', 'HEAD']);
    gitOrThrow(repoPath, ['checkout', '-q', 'main']);
  });

  const made = bundleCandidate(deps, repo.dir, repo.base, BRANCH, MAX);

  // The premise is MEASURED, not assumed: the branch really did move, and to something other
  // than the tip the producer resolved. Without this the test could pass for the wrong reason.
  assert.ok(moved, 'the injected commit ran');
  assert.notEqual(moved, repo.candidate, 'the branch really moved off the resolved tip');

  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' },
    'the producer must not hand back a candidate_oid the bytes do not contain');
});

test('t-819 (b) POSITIVE CONTROL: the same path with nothing moving still produces a bundle', () => {
  // Without this, the assertion above would pass just as well against a producer that refused
  // every bundle — the only way a "refused" test can lie.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't819-ok-'));
  const repo = repoWithWork('ok');
  const made = bundleCandidate(bundleDeps(tmp), repo.dir, repo.base, BRANCH, MAX);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.candidate_oid, repo.candidate);
  assert.ok(made.bytes.length > 0);
});

/* ─────────────── (a) what a refused import actually leaves behind ─────────────── */

test('t-819 (a) a refused import leaves the OBJECTS and withholds the REF — the comment said the opposite', () => {
  const repo = repoWithWork('refusal');
  // A second, unrelated head in the same bundle: the case the ancestry check exists for.
  gitOrThrow(repo.dir, ['checkout', '-q', '--orphan', 'stowaway']);
  fs.writeFileSync(path.join(repo.dir, 'stowaway.txt'), 'history A never agreed to');
  gitOrThrow(repo.dir, ['add', '-A']); gitOrThrow(repo.dir, ['commit', '-q', '-m', 'stowaway']);
  const stowaway = gitOrThrow(repo.dir, ['rev-parse', 'HEAD']);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't819-ref-'));
  const bundle = path.join(tmp, 'both.bundle');
  gitOrThrow(repo.dir, ['bundle', 'create', '-q', bundle, BRANCH, 'stowaway']);

  const hiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't819-hive-'));
  const q = new TeamQuarantine(hiveRoot);
  const identity = {
    team_id: TEAM, correlation_id: CORR, project_id: 'proj',
    transfer_digest: createHash('sha256').update(fs.readFileSync(bundle)).digest('hex'),
    base_oid: repo.base, candidate_oid: repo.candidate
  };
  assert.deepEqual(q.importBundle(bundle, identity), { ok: false, reason: 'bundle-unrelated-history' });

  const objects = path.join(hiveRoot, 'team', 'quarantine', 'objects.git');
  // THE CORRECTION, as a fact rather than as prose: the stowaway commit is sitting in the
  // quarantine repo right now. `merge-base --is-ancestor` cannot be asked before `unbundle`,
  // so there is no arrangement of this code in which the refusal precedes the import.
  assert.equal(git(objects, ['cat-file', '-e', `${stowaway}^{commit}`]).status, 0,
    'the refused history IS in the object store — reading list-heads early does not prevent this');
  assert.equal(git(objects, ['cat-file', '-e', `${repo.candidate}^{commit}`]).status, 0);

  // And the thing that actually protects the receiver: nothing points at any of it.
  assert.equal(git(objects, ['for-each-ref', '--format=%(refname)']).stdout.trim(), '',
    'no ref is created, so nothing is reachable and no reader can resolve it');
  assert.equal(q.hasImported(identity), false);
});
