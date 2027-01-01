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
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// resolveProjectRepo() normalizes a matched path via path.resolve() (t776-base-verify.ts), which
// is correct, documented behavior — path.resolve('/dev/munder') is Node's own "drive-relative"
// handling on win32 (resolves onto the current drive), not a bug. The fixtures below use POSIX
// path literals as fake repo identities; resolve() them the same way the product code does (t-2154).
const RESOLVED = (p) => path.resolve(p);

const {
  verifyBase, verifyBaseCompatible, resolveProjectRepo, baseFactsFor, realGit, OID
} = loadTs('src/main/teamlink/baseVerify.ts');
const { inboundTaskAllowed } = loadTs('src/main/teamlink/taskWire.ts');
const RP = loadTs('src/main/teamlink/projectId.ts');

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

/* ──────────────────────── project → repo, by ROOT COMMIT ──────────────────────── */

/**
 * The first version of this resolved by exact path or final directory name. Jim found the hole
 * (DoD rev 2): a directory name is a CONVENTION, not an identity, and it only works on the
 * proposing side — on the verifying machine there is nothing but project_id and base_commit, and
 * registeredRepos is indexed by path. god's contract: project_id IS the repository's root commit,
 * the one identity that is the same in every clone regardless of path, remote URL, or fork.
 */

const ROOT_A = 'f'.repeat(40), ROOT_B = 'e'.repeat(40);

/**
 * A git where each repo path has its own root commit (and optionally its own failure).
 *
 * It answers `rev-parse HEAD` too, because the cache is keyed on (path, HEAD) since Ryan's M4 —
 * the set of roots reachable from HEAD is not immutable even though each root object is.
 */
function repos(map) {
  return { git(repoPath, args) {
    const entry = map[repoPath];
    if (!entry) return { status: 128, stdout: '' };
    if (entry.unreadable) return { status: null, stdout: '' };
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'false\n' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${entry.head ?? 'c'.repeat(40)}\n` };
    if (args[0] === 'rev-list') return { status: 0, stdout: `${entry.root}\n` };
    return entry[args[0]] ?? { status: 1, stdout: '' };
  } };
}

test('t776-base: a project resolves to the registered repo with that ROOT COMMIT', () => {
  RP.clearRootCommitCache();
  const deps = repos({ '/dev/munder': { root: ROOT_A }, '/dev/other': { root: ROOT_B } });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_A, ['/dev/munder', '/dev/other']), { ok: true, path: RESOLVED('/dev/munder') });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_B, ['/dev/munder', '/dev/other']), { ok: true, path: RESOLVED('/dev/other') });
});

test('t776-base: the path and the directory NAME are irrelevant — that was the bug', () => {
  // The same repository cloned under a different name on the other machine. Name matching failed
  // here; root-commit matching is exactly as correct as it should be.
  RP.clearRootCommitCache();
  const deps = repos({ '/somewhere/else/renamed-clone': { root: ROOT_A } });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_A, ['/somewhere/else/renamed-clone']),
    { ok: true, path: RESOLVED('/somewhere/else/renamed-clone') });
});

test('t776-base: no registered repo with that root is ABSENT', () => {
  RP.clearRootCommitCache();
  const deps = repos({ '/dev/other': { root: ROOT_B } });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_A, ['/dev/other']), { ok: false, reason: 'absent' });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_A, []), { ok: false, reason: 'absent' },
    'a machine that registered nothing accepts nothing');
});

test('t776-base: TWO registered clones of one repo is UNDETERMINABLE, never list order', () => {
  // Two checkouts of the same project is ordinary. Picking the first would make registration order
  // into a decision about where remote work runs.
  RP.clearRootCommitCache();
  const deps = repos({ '/dev/a/munder': { root: ROOT_A }, '/dev/b/munder': { root: ROOT_A } });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_A, ['/dev/a/munder', '/dev/b/munder']),
    { ok: false, reason: 'undeterminable' });
});

test('t776-base: an unreadable repo makes a non-match UNDETERMINABLE, not absent', () => {
  // The subtle one. Nothing matched — but one repo could not be read, so we do not know whether IT
  // was the match. Saying "absent" there asserts something we never checked.
  RP.clearRootCommitCache();
  const deps = repos({ '/dev/broken': { unreadable: true }, '/dev/other': { root: ROOT_B } });
  assert.deepEqual(resolveProjectRepo(deps, ROOT_A, ['/dev/broken', '/dev/other']),
    { ok: false, reason: 'undeterminable' });

  // RYAN H1 — and this is where my own test ASSERTED THE BUG. It said an unreadable neighbour is
  // irrelevant once a match is found. It is not: one match is an answer only if it is the ONLY
  // match, and the repo we could not read might have been a second one. Uniqueness is precisely
  // what we failed to establish, so this must refuse.
  //
  // Worth naming the shape: a test can be green, deliberate, and a specification of the wrong
  // behaviour. Nothing about it looked careless — it was the wrong rule, written confidently.
  RP.clearRootCommitCache();
  const found = repos({ '/dev/broken': { unreadable: true }, '/dev/munder': { root: ROOT_A } });
  assert.deepEqual(resolveProjectRepo(found, ROOT_A, ['/dev/broken', '/dev/munder']),
    { ok: false, reason: 'undeterminable' },
    'a match beside an unread repo has not proven it is the only match');

  // The control: with every repo readable, one match resolves.
  RP.clearRootCommitCache();
  const clean = repos({ '/dev/other': { root: ROOT_B }, '/dev/munder': { root: ROOT_A } });
  assert.deepEqual(resolveProjectRepo(clean, ROOT_A, ['/dev/other', '/dev/munder']),
    { ok: true, path: RESOLVED('/dev/munder') });
});

test('t776-base: a project_id that is not an oid at all never reaches git', () => {
  RP.clearRootCommitCache();
  let called = 0;
  const deps = { git() { called += 1; return { status: 0, stdout: `${ROOT_A}\n` }; } };
  assert.deepEqual(resolveProjectRepo(deps, 'munder', ['/dev/munder']), { ok: false, reason: 'absent' });
  assert.deepEqual(resolveProjectRepo(deps, '', ['/dev/munder']), { ok: false, reason: 'absent' });
  assert.equal(called, 0, 'a name is not an identity and is refused before any subprocess');
});

test('t776-base: a grafted history picks the lexicographically smallest root, deterministically', () => {
  // Both machines must choose the SAME root from the same commits without talking to each other.
  RP.clearRootCommitCache();
  const multi = { git: (_p, args) => args[0] === 'rev-parse' && args[1] === '--is-shallow-repository' ? { status: 0, stdout: 'false\n' }
    : args[0] === 'rev-parse' ? { status: 0, stdout: `${'c'.repeat(40)}\n` }
    : args[0] === 'rev-list' ? { status: 0, stdout: `${ROOT_A}\n${ROOT_B}\n` } : { status: 1, stdout: '' } };
  assert.deepEqual(RP.rootCommitOf(multi, '/dev/multi'), { ok: true, oid: ROOT_B },
    'e… sorts before f…, and the order git printed them in does not matter');

  RP.clearRootCommitCache();
  const reversed = { git: (_p, args) => args[0] === 'rev-parse' && args[1] === '--is-shallow-repository' ? { status: 0, stdout: 'false\n' }
    : args[0] === 'rev-parse' ? { status: 0, stdout: `${'c'.repeat(40)}\n` }
    : args[0] === 'rev-list' ? { status: 0, stdout: `${ROOT_B}\n${ROOT_A}\n` } : { status: 1, stdout: '' } };
  assert.deepEqual(RP.rootCommitOf(reversed, '/dev/multi'), { ok: true, oid: ROOT_B });
});

test('t776-base: a root commit is cached, but a FAILURE never is', () => {
  // rev-list walks the whole history and this runs per envelope over every registered repo, so the
  // cache is not an optimisation detail. Caching a failure would be: a transient unreadable repo
  // would then stay unreadable for the life of the process.
  RP.clearRootCommitCache();
  let calls = 0;
  const flaky = { git(_p, args) {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'false\n' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${'c'.repeat(40)}\n` };
    if (args[0] !== 'rev-list') return { status: 1, stdout: '' };
    calls += 1;
    return calls === 1 ? { status: null, stdout: '' } : { status: 0, stdout: `${ROOT_A}\n` };
  } };
  assert.equal(RP.rootCommitOf(flaky, '/dev/x').ok, false, 'first read fails');
  assert.deepEqual(RP.rootCommitOf(flaky, '/dev/x'), { ok: true, oid: ROOT_A }, 'and it is retried, not remembered as broken');
  assert.equal(calls, 2);

  RP.rootCommitOf(flaky, '/dev/x');
  assert.equal(calls, 2, 'while a real answer is remembered for the SAME head');
});

/* ──────────────────── the facts the gate actually consumes ──────────────────── */

const PROJECT = 'f'.repeat(40);
/** Base facts for one registered repo whose root commit IS the project id. */
const facts = (answers, projectId = PROJECT, registered = ['/home/me/dev/munder']) => {
  RP.clearRootCommitCache();
  const inner = git(answers).deps;
  const deps = { git(repoPath, args) {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'false\n' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${'c'.repeat(40)}\n` };
    if (args[0] === 'rev-list') return { status: 0, stdout: `${PROJECT}\n` };
    return inner.git(repoPath, args);
  } };
  return baseFactsFor(deps, { projectId, baseCommit: OID_A, registeredRepos: registered });
};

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
  const unregistered = facts({ catFile: PRESENT }, 'd'.repeat(40));

  for (const f of [unreadable, missing, unregistered]) {
    assert.equal(f.baseKnown, false);
    assert.equal(f.baseCompatible, false);
    assert.ok(f.refusal && f.refusal.length > 20, 'a refusal nobody can read reads as "it is broken"');
  }
  const notes = [unreadable.refusal, missing.refusal, unregistered.refusal];
  assert.equal(new Set(notes).size, 3, 'three distinct diagnoses, not one generic failure');
  assert.match(unreadable.refusal, /git/, 'the unreadable case points at git, not at the base');
  assert.match(missing.refusal, /fetch/, 'the missing case tells them to fetch it');
  assert.match(unregistered.refusal, /root commit/, 'and the unregistered case names the identity it looked for');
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

test('t776-base: a merge that adds a root changes the identity, and the cache follows', () => {
  // (path, HEAD) keying, still correct for a COMPLETE history: merging unrelated history adds a
  // root and moves the lexicographic minimum, without repointing the path or restarting.
  RP.clearRootCommitCache();
  let head = 'a'.repeat(40);
  const deps = { git: (_p, args) =>
    args[0] === 'rev-parse' && args[1] === '--is-shallow-repository' ? { status: 0, stdout: 'false\n' }
      : args[0] === 'rev-parse' ? { status: 0, stdout: `${head}\n` }
        : args[0] === 'rev-list'
          ? { status: 0, stdout: head === 'a'.repeat(40) ? `${ROOT_A}\n` : `${ROOT_A}\n${ROOT_B}\n` }
          : { status: 1, stdout: '' } };

  assert.deepEqual(RP.rootCommitOf(deps, '/dev/x'), { ok: true, oid: ROOT_A }, 'before the merge');
  head = 'b'.repeat(40);
  assert.deepEqual(RP.rootCommitOf(deps, '/dev/x'), { ok: true, oid: ROOT_B },
    'after it the canonical identity legitimately changes');
});

test('t776-base: a repo whose HEAD cannot be read is undeterminable, not cached', () => {
  RP.clearRootCommitCache();
  const noHead = { git: (_p, args) => args[0] === 'rev-parse'
    ? { status: null, stdout: '' } : { status: 0, stdout: `${ROOT_A}\n` } };
  assert.deepEqual(RP.rootCommitOf(noHead, '/dev/x'), { ok: false, reason: 'undeterminable' },
    'with no HEAD there is nothing to key a cache on and nothing to report');
});
