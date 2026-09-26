'use strict';

/**
 * t-841 — THE TWO SURVIVORS FROM t-819'S GATE, AND WHY NEITHER WAS DECORATIVE.
 *
 * The gate on t-819 mutated the importer's head-reading and found two changes the whole suite
 * slept through: deleting the "no heads advertised" refusal, and swallowing a `list-heads`
 * failure and carrying on as if the bundle simply had none. Both were recorded as defensive —
 * our producer writes exactly one ref, so zero heads looked unreachable.
 *
 * IT IS NOT UNREACHABLE. The file being parsed did not come from our producer; it came from
 * another team, which is the entire reason a quarantine exists. A bundle carrying no refs at all
 * is a VALID bundle: real git verifies it and lists nothing — measured here, not argued — so the
 * refusal is the only thing standing between a headless bundle and `unbundle`. "No current
 * producer emits this" is a statement about our side of a trust boundary; the check lives on the
 * other side of it.
 *
 * THE SECOND ONE IS ABOUT WHAT WE CLAIM, NOT WHETHER WE REFUSE. A failing `list-heads` means the
 * file went away or git could not run. That is `bundle-invalid` — a statement about the FILE.
 * Swallowing it and continuing with an empty head list produces `bundle-unrelated-history` — a
 * statement about the PEER, that they sent history we never agreed to. Both refuse the import,
 * which is exactly why every existing test stayed green: they asked whether it was refused,
 * never which of the two things we were saying. An operator reading the second one goes looking
 * at the sender for a problem that is on this machine.
 *
 * HOW BOTH ARE PROVOKED: with real git, on real files, at the real seam. The headless bundle is
 * a real bundle git accepts. The failure case removes the bundle between `verify` and
 * `list-heads` — the importer genuinely reads the path more than once — so git fails for its own
 * reasons on a file that is genuinely missing. Neither case stubs an answer to the question
 * being asked, which is t-832's lesson and the one t-819's own tests were written to respect.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const { TeamQuarantine, parseBundleHeads } = loadTs('src/main/teamlink/quarantine.ts');

const CORR = '33333333-4444-4555-8666-777777777777';
const TEAM = '44444444-5555-4666-8777-888888888888';
const BRANCH = `team/remote-${CORR}`;
const OID_A = '0123456789abcdef0123456789abcdef01234567';
const OID_B = 'fedcba9876543210fedcba9876543210fedcba98';

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const gitOrThrow = (dir, args) => {
  const r = git(dir, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return r.stdout.trim();
};

function repoWithWork(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t841-${label}-`));
  gitOrThrow(dir, ['init', '-q', '-b', 'main']);
  gitOrThrow(dir, ['config', 'user.email', 't841@example.invalid']);
  gitOrThrow(dir, ['config', 'user.name', 't841']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'base']);
  const base = gitOrThrow(dir, ['rev-parse', 'HEAD']);
  gitOrThrow(dir, ['checkout', '-q', '-b', BRANCH]);
  fs.writeFileSync(path.join(dir, 'card.txt'), 'the card result');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'card work']);
  const candidate = gitOrThrow(dir, ['rev-parse', 'HEAD']);
  gitOrThrow(dir, ['checkout', '-q', 'main']);
  return { dir, base, candidate };
}

const identityFor = (bundle, base, candidate) => ({
  team_id: TEAM, correlation_id: CORR, project_id: 'proj',
  transfer_digest: createHash('sha256').update(fs.readFileSync(bundle)).digest('hex'),
  base_oid: base, candidate_oid: candidate
});

/** A real, git-accepted bundle that advertises NO refs: the v2 header with an empty ref list,
 *  followed by a pack of zero objects written by git itself. */
function headlessBundle(dir) {
  const file = path.join(dir, 'headless.bundle');
  const pack = spawnSync('git', ['-C', dir, 'pack-objects', '--stdout'], { input: '', maxBuffer: 1 << 20 });
  assert.equal(pack.status, 0, 'git pack-objects produced the empty pack');
  fs.writeFileSync(file, Buffer.concat([Buffer.from('# v2 git bundle\n\n'), pack.stdout]));
  return file;
}

const objectsDirOf = (hiveRoot) => path.join(hiveRoot, 'team', 'quarantine', 'objects.git');
const newHive = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `t841-hive-${label}-`));

/* ─────────── P3: a bundle that advertises nothing is refused BEFORE anything is imported ─────────── */

test('t-841 P3 REMOVAL-RED: a headless bundle is refused, and nothing at all is imported', () => {
  const repo = repoWithWork('headless');
  const bundle = headlessBundle(repo.dir);

  // THE PREMISE, MEASURED FIRST. If git rejected this file the import would be refused by
  // `bundle verify` one line earlier and this test would pass without ever reaching the guard
  // it exists for — the way a "refused" test lies.
  assert.equal(git(repo.dir, ['bundle', 'verify', bundle]).status, 0,
    'real git accepts a bundle with no refs — this case is reachable across the trust boundary');
  assert.equal(git(repo.dir, ['bundle', 'list-heads', bundle]).stdout.trim(), '',
    'and it advertises nothing at all');

  const hiveRoot = newHive('headless');
  const q = new TeamQuarantine(hiveRoot);
  assert.deepEqual(q.importBundle(bundle, identityFor(bundle, repo.base, repo.candidate)),
    { ok: false, reason: 'bundle-unrelated-history' });

  // The mirror of t-819 (a), and the reason both facts are worth having written down: THERE the
  // refusal comes after `unbundle` and the objects really do stay behind. HERE the refusal comes
  // before it, so nothing arrives at all. The boundary is in a different place depending on
  // which rule refused, and only a test can keep that straight.
  const objects = objectsDirOf(hiveRoot);
  // Non-zero rather than a specific code: `cat-file -e` answers "absent" with 128 for a name it
  // cannot resolve at all and 1 for one it can, and which of the two you get is a detail of the
  // revision parser, not of the claim being made here.
  assert.notEqual(git(objects, ['cat-file', '-e', `${repo.candidate}^{commit}`]).status, 0,
    'unbundle never ran: the candidate is NOT in the object store');
  assert.equal(git(objects, ['for-each-ref', '--format=%(refname)']).stdout.trim(), '');
  assert.equal(q.hasImported(identityFor(bundle, repo.base, repo.candidate)), false);
});

/* ─────────── P4: a failing read is about the FILE, never about the peer ─────────── */

test('t-841 P4 REMOVAL-RED: a list-heads that fails is bundle-invalid, not an accusation', () => {
  const repo = repoWithWork('vanish');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't841-vanish-'));
  const bundle = path.join(tmp, 'good.bundle');
  gitOrThrow(repo.dir, ['bundle', 'create', '-q', bundle, BRANCH]);
  const identity = identityFor(bundle, repo.base, repo.candidate);

  const hiveRoot = newHive('vanish');
  const q = new TeamQuarantine(hiveRoot);

  // The real window: the importer reads this path more than once. Removing the file after
  // `verify` has accepted it makes the NEXT read fail for git's own reasons, on a file that is
  // genuinely not there — rather than handing the code a fabricated error at the same seam.
  let vanished = false;
  const realGit = q.git.bind(q);
  q.git = (args, allowFailure) => {
    if (!vanished && args[0] === 'bundle' && args[1] === 'list-heads') {
      fs.unlinkSync(bundle);
      vanished = true;
    }
    return realGit(args, allowFailure);
  };

  const result = q.importBundle(bundle, identity);

  assert.ok(vanished, 'the removal ran at the list-heads seam');
  assert.equal(fs.existsSync(bundle), false, 'the file really is gone when git reads it');
  assert.deepEqual(result, { ok: false, reason: 'bundle-invalid' },
    'a read we could not perform is a statement about the FILE');
  assert.notEqual(result.reason, 'bundle-unrelated-history',
    'and never about the peer: that reason sends the operator to the wrong machine');

  const objects = objectsDirOf(hiveRoot);
  assert.equal(git(objects, ['for-each-ref', '--format=%(refname)']).stdout.trim(), '');
  assert.equal(q.hasImported(identity), false);
});

test('t-841 POSITIVE CONTROL: the same harness imports a good bundle, so "refused" can mean something', () => {
  // Both cases above assert a refusal. Without this, they would pass equally well against an
  // importer that refused everything — the only way a refusal test can be vacuous.
  const repo = repoWithWork('ok');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't841-ok-'));
  const bundle = path.join(tmp, 'ok.bundle');
  gitOrThrow(repo.dir, ['bundle', 'create', '-q', bundle, BRANCH]);
  const identity = identityFor(bundle, repo.base, repo.candidate);

  const hiveRoot = newHive('ok');
  const q = new TeamQuarantine(hiveRoot);
  const result = q.importBundle(bundle, identity);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(git(objectsDirOf(hiveRoot), ['cat-file', '-e', `${repo.candidate}^{commit}`]).status, 0);
  assert.equal(q.hasImported(identity), true);
});

/* ─────────── the parser, by behaviour ─────────── */

test('t-841 parse: no output and blank output are both "advertises nothing"', () => {
  assert.deepEqual(parseBundleHeads(''), []);
  assert.deepEqual(parseBundleHeads('\n'), []);
  assert.deepEqual(parseBundleHeads('   \n  \n'), []);
});

test('t-841 parse: the oid is the FIRST field of each line, lower-cased', () => {
  assert.deepEqual(parseBundleHeads(`${OID_A} refs/heads/${BRANCH}\n`), [OID_A]);
  assert.deepEqual(parseBundleHeads(`${OID_A.toUpperCase()} refs/heads/x\n`), [OID_A],
    'compared against the alphabet the ancestry loop uses');
});

test('t-841 parse: every advertised head is returned, not just the first', () => {
  // The ancestry loop checks each one; dropping any of them is how a stowaway gets in, which is
  // the defect t-810 found and t-819 pinned. This keeps the parser honest about the same thing.
  assert.deepEqual(parseBundleHeads(`${OID_A} refs/heads/a\n${OID_B} refs/heads/b\n`), [OID_A, OID_B]);
});

test('t-841 parse: a blank line between heads is dropped, not turned into an empty oid', () => {
  // An empty string here would reach the shape test below it and be refused as a malformed oid —
  // the right outcome for the wrong reason, and a confusing one to debug.
  assert.deepEqual(parseBundleHeads(`${OID_A} refs/heads/a\n\n${OID_B} refs/heads/b\n`), [OID_A, OID_B]);
});
