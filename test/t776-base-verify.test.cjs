'use strict';

/**
 * t-776 (2/3) — the two facts that were hardcoded `false`.
 *
 * `inboundTaskAllowed` takes eight facts and was already wired into the inbound pipeline. Six were
 * real; `baseKnown` and `baseCompatible` were passed as literal `false` and ANDed with the rest, so
 * the predicate could not return true for any `task_request`, from any peer, under any config.
 * That was C10's deliberate inbound-dark posture.
 *
 * These tests hold the replacement, and the property that matters most is NOT "inbound now works".
 * It is that the gate still refuses everything it refused before, and refuses MORE: a base we
 * cannot see, a repo we do not have, and — the one a boolean could never express — a git we could
 * not ask.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  verifyBase, verifyBaseCompatible, resolveProjectRepo, baseFactsFor, realGit, OID
} = loadTs('src/main/teamlink/baseVerify.ts');
const { inboundTaskAllowed } = loadTs('src/main/teamlink/taskWire.ts');

const OID_A = 'a'.repeat(40);

/** A git that answers however the test says, recording what it was asked. */
function git(answers) {
  const calls = [];
  return {
    calls,
    deps: {
      git(repoPath, args) {
        calls.push({ repoPath, args });
        const key = args[0] === 'cat-file' ? 'catFile' : 'ancestor';
        const answer = answers[key];
        if (typeof answer === 'function') return answer();
        return answer ?? { status: 1, stdout: '' };
      }
    }
  };
}

const PRESENT = { status: 0, stdout: '' };
const NO = { status: 1, stdout: '' };
/** Spawn itself failed — git never ran, so there is no answer, only the absence of one. */
const NEVER_RAN = { status: null, stdout: '' };

/* ─────────────────────────── presence: three states ─────────────────────────── */

test('t776-base: a commit git confirms is PRESENT', () => {
  const g = git({ catFile: PRESENT });
  assert.equal(verifyBase(g.deps, '/repo', OID_A), 'present');
  assert.deepEqual(g.calls[0].args, ['cat-file', '-e', `${OID_A}^{commit}`]);
});

test('t776-base: a commit git denies is ABSENT', () => {
  assert.equal(verifyBase(git({ catFile: NO }).deps, '/repo', OID_A), 'absent');
});

test('t776-base: THE CASE — a git that could not run at all is UNDETERMINABLE, not absent', () => {
  // The whole reason this is not a boolean. `status: null` is spawn failing (ENOENT/EPERM/timeout).
  // A two-state answer has nowhere to put "I could not find out", so it files an unreadable repo
  // under one of the two real answers — and in a security gate that is how a broken git ends up
  // authorizing remote execution.
  assert.equal(verifyBase(git({ catFile: NEVER_RAN }).deps, '/repo', OID_A), 'undeterminable');
});

test('t776-base: a git that THROWS is undeterminable too, not a crash through the gate', () => {
  const deps = { git() { throw new Error('spawn exploded'); } };
  assert.equal(verifyBase(deps, '/repo', OID_A), 'undeterminable');
});

test('t776-base: a malformed oid is refused without reaching a subprocess argument', () => {
  // This value arrives from a remote machine. It is a definite no, not a mystery — and it must
  // never become a git argument.
  const g = git({ catFile: PRESENT });
  assert.equal(verifyBase(g.deps, '/repo', '--upload-pack=evil'), 'absent');
  assert.equal(verifyBase(g.deps, '/repo', ''), 'absent');
  assert.equal(g.calls.length, 0, 'git was never invoked with it');
  assert.equal(OID.test('--upload-pack=evil'), false);
});

/* ────────────────────────────── ancestry ────────────────────────────── */

test('t776-base: an ancestor (or HEAD itself) is compatible; a fork is not', () => {
  assert.equal(verifyBaseCompatible(git({ ancestor: PRESENT }).deps, '/repo', OID_A), 'ancestor');
  assert.equal(verifyBaseCompatible(git({ ancestor: NO }).deps, '/repo', OID_A), 'unrelated');
  assert.equal(verifyBaseCompatible(git({ ancestor: NEVER_RAN }).deps, '/repo', OID_A), 'undeterminable');
});

/* ──────────────────────── project → repo resolution ──────────────────────── */

test('t776-base: a project resolves only to a REGISTERED repository', () => {
  const repos = ['/home/me/dev/munder', '/home/me/dev/other'];
  assert.deepEqual(resolveProjectRepo('munder', repos), { ok: true, path: '/home/me/dev/munder' });
  assert.deepEqual(resolveProjectRepo('/home/me/dev/munder', repos), { ok: true, path: '/home/me/dev/munder' });
  assert.deepEqual(resolveProjectRepo('not-mine', repos), { ok: false, reason: 'not-registered' });
  assert.deepEqual(resolveProjectRepo('munder', []), { ok: false, reason: 'not-registered' },
    'a machine that registered nothing accepts nothing');
});

test('t776-base: an AMBIGUOUS project is refused, never resolved by list order', () => {
  // Two checkouts of the same project is an ordinary thing to have. Picking the first would make
  // "which repo happened to be listed first" into a security decision about where remote work runs.
  const repos = ['/home/me/a/munder', '/home/me/b/munder'];
  assert.deepEqual(resolveProjectRepo('munder', repos), { ok: false, reason: 'ambiguous' });
});

test('t776-base: an empty or junk project id is invalid, not "not-registered"', () => {
  assert.equal(resolveProjectRepo('', ['/x/munder']).reason, 'invalid');
  assert.equal(resolveProjectRepo('   ', ['/x/munder']).reason, 'invalid');
});

/* ──────────────────── the facts the gate actually consumes ──────────────────── */

const facts = (answers, projectId = 'munder', repos = ['/home/me/dev/munder']) =>
  baseFactsFor(git(answers).deps, { projectId, baseCommit: OID_A, registeredRepos: repos });

test('t776-base (positive control): a registered project with a present ancestor base passes', () => {
  // Without this, a module that refused everything would satisfy every other test in this file.
  const f = facts({ catFile: PRESENT, ancestor: PRESENT });
  assert.deepEqual(f, { baseKnown: true, baseCompatible: true, refusal: null });
});

test('t776-base: every failure closes the gate, and each says something DIFFERENT', () => {
  // Both facts false in every case — the gate shuts identically however we got there. What differs
  // is only the sentence, and that is not decoration: "fetch the base", "your git is broken" and
  // "that project is not registered here" are three different things for a human to go and fix.
  const unreadable = facts({ catFile: NEVER_RAN });
  const missing = facts({ catFile: NO });
  const unregistered = facts({ catFile: PRESENT }, 'somebody-elses-project');

  for (const f of [unreadable, missing, unregistered]) {
    assert.equal(f.baseKnown, false);
    assert.equal(f.baseCompatible, false);
    assert.ok(f.refusal && f.refusal.length > 20, 'a refusal nobody can read reads as "it is broken"');
  }
  const notes = [unreadable.refusal, missing.refusal, unregistered.refusal];
  assert.equal(new Set(notes).size, 3, 'three distinct diagnoses, not one generic failure');
  assert.match(unreadable.refusal, /git/, 'the unreadable case points at git, not at the base');
  assert.match(missing.refusal, /fetch/, 'the missing case tells them to fetch it');
  assert.match(unregistered.refusal, /registered/);
});

test('t776-base: a present base on a FORKED line keeps baseKnown but closes the gate', () => {
  // The distinction is worth keeping: we have the commit, it is simply not on our line of work.
  const f = facts({ catFile: PRESENT, ancestor: NO });
  assert.equal(f.baseKnown, true, 'we really do have the object');
  assert.equal(f.baseCompatible, false, 'but it is not an ancestor of HEAD');
  assert.match(f.refusal, /ancestor/);
});

/* ─────────────── the posture: this must still refuse by default ─────────────── */

test('t776-base: THE POSTURE CONTROL — real base facts do not open the gate by themselves', () => {
  // The control I care about most on this card. Before t-776 the gate was shut because two
  // booleans were hardcoded. After t-776 it must still be shut — but because the OPERATOR's
  // switches are off, not because of a constant. If supplying real base facts were enough to
  // authorize a task, the posture regressed and the card is wrong.
  const good = { baseKnown: true, baseCompatible: true, budgetAllowed: true };

  assert.equal(inboundTaskAllowed({ ...good, remoteTaskIn: false, stopped: false, peerConsent: true,
    peerRole: 'orchestrator', selfRole: 'normal' }), false, 'remoteTaskIn defaults off and still dominates');
  assert.equal(inboundTaskAllowed({ ...good, remoteTaskIn: true, stopped: true, peerConsent: true,
    peerRole: 'orchestrator', selfRole: 'normal' }), false, 'emergency stop still dominates');
  assert.equal(inboundTaskAllowed({ ...good, remoteTaskIn: true, stopped: false, peerConsent: false,
    peerRole: 'orchestrator', selfRole: 'normal' }), false, 'per-peer consent still dominates');
  assert.equal(inboundTaskAllowed({ ...good, remoteTaskIn: true, stopped: false, peerConsent: true,
    peerRole: 'normal', selfRole: 'normal' }), false, 'the peer must hold the orchestrator role');

  // And only with every operator fact deliberately on does a verified base authorize anything.
  assert.equal(inboundTaskAllowed({ ...good, remoteTaskIn: true, stopped: false, peerConsent: true,
    peerRole: 'orchestrator', selfRole: 'normal' }), true);
});

test('t776-base: a verified base cannot rescue an unverified one', () => {
  // The two new facts are ANDed like the rest: neither alone is sufficient.
  const on = { remoteTaskIn: true, stopped: false, peerConsent: true, peerRole: 'orchestrator', selfRole: 'normal', budgetAllowed: true };
  assert.equal(inboundTaskAllowed({ ...on, baseKnown: true, baseCompatible: false }), false);
  assert.equal(inboundTaskAllowed({ ...on, baseKnown: false, baseCompatible: true }), false);
});

/* ─────────────────────────── the real git wrapper ─────────────────────────── */

test('t776-base: realGit reports "never ran" rather than throwing when git is absent', (t) => {
  // Exercised through the real wrapper: an impossible repo path makes git exit non-zero, and a
  // PATH with no git in it makes spawn fail outright. The second is the one that must not look
  // like an answer.
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't776-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const notARepo = realGit(dir, ['cat-file', '-e', `${OID_A}^{commit}`]);
  assert.notEqual(notARepo.status, 0, 'a directory that is not a repo is not a "present" answer');

  const savedPath = process.env.PATH;
  process.env.PATH = path.join(dir, 'no-git-here');
  t.after(() => { process.env.PATH = savedPath; });
  const noGit = realGit(dir, ['cat-file', '-e', `${OID_A}^{commit}`]);
  assert.equal(noGit.status, null, 'git could not run, so there is no answer — not a false "absent"');
  assert.equal(verifyBase({ git: realGit }, dir, OID_A), 'undeterminable');
});
