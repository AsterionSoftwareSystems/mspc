'use strict';

/**
 * t-800a (D7, P0) — the local review ritual: read the untrusted diff, approve an execution
 * surface, run it in the sandbox. Until this existed, C7's `createLocalReviewer` had no caller,
 * so no ReviewBinding could be minted by anything and reviewed remote work could never run.
 *
 * Real C7 throughout: a real TeamQuarantine with a real bundle imported into it, a real
 * TeamConvergenceStore on disk, real git objects. The sandbox itself is the one injected seam —
 * C7 already takes a SandboxBackend — so the tests are about the ritual's refusals rather than
 * about bwrap, and one test pins what happens on a machine that has no sandbox at all.
 *
 * The property every test here serves: authority is local. A remote `passed`, a reviewer_label
 * from the peer, or a record sitting on disk is never enough — the operator at THIS machine must
 * have read THIS candidate in THIS session, approved the exact command line, and the local
 * sandbox must have run it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const REVIEW = loadTs('src/main/teamlink/review.ts');
const QUAR = loadTs('src/main/teamlink/quarantine.ts');
const CONV = loadTs('src/main/teamlink/convergence.ts');
const CMD = loadTs('src/renderer/src/teams/commandLine.ts');
const INC = loadTs('src/main/teamlink/incorporate.ts');

const TEAM = '11111111-2222-4333-8444-555555555555';
const CORR = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const TRANSFER = 'abcdabcd-1234-4321-8abc-abcdabcdabcd';
const PROJECT = 'root-commit-oid-stands-in';

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C',
    GIT_AUTHOR_NAME: 't800a', GIT_AUTHOR_EMAIL: 't800a@example.invalid',
    GIT_COMMITTER_NAME: 't800a', GIT_COMMITTER_EMAIL: 't800a@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A recording sandbox. C7 owns the real one; what these tests need is to see WHETHER a run was
 *  allowed to happen, and with which command line. */
function fakeBackend({ available = true, ok = true } = {}) {
  const runs = [];
  return {
    runs,
    available: () => available,
    run: (workspace, surface) => {
      runs.push({ workspace, surface, files: fs.readdirSync(workspace).sort() });
      return ok ? { ok: true, stdout: `ran ${surface.argv.join(' ')}`, stderr: '' } : { ok: false, reason: 'sandbox-exit-1' };
    }
  };
}

/** A real imported candidate: a repo, a bundle, C7's import, and a convergence record that has
 *  already been marked `review` by the operator — exactly the state the Inbox row leaves behind. */
function desk(t, { choice = 'review', outcome = 'failed', reviewerLabel } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t800a-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const work = path.join(base, 'work');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main', '.');
  fs.writeFileSync(path.join(work, 'README.md'), 'base\n');
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'base');
  const baseOid = git(work, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(work, 'fix.txt'), 'the remote work\n');
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'candidate');
  const candidateOid = git(work, 'rev-parse', 'HEAD');

  const bundle = path.join(base, 'candidate.bundle');
  git(work, 'bundle', 'create', bundle, '--all');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(bundle)).digest('hex');

  const hiveRoot = path.join(base, 'hive');
  fs.mkdirSync(hiveRoot, { recursive: true });
  const quarantine = new QUAR.TeamQuarantine(hiveRoot);
  const identity = { team_id: TEAM, correlation_id: CORR, project_id: PROJECT, transfer_digest: digest, base_oid: baseOid, candidate_oid: candidateOid };
  assert.deepEqual(quarantine.importBundle(bundle, identity), { ok: true, ref: `refs/heads/teams/${TEAM}/${CORR}` });

  const convergence = new CONV.TeamConvergenceStore(hiveRoot);
  convergence.record({
    peer_team_id: TEAM, correlation_id: CORR, project_id: PROJECT, base_oid: baseOid, status: 'done',
    artifacts: [{ transfer_id: TRANSFER, transfer_digest: digest, candidate_oid: candidateOid }],
    // The peer's own claim about its work. Nothing in the ritual may read it.
    verification: { method: 'peer-suite', evidence_refs: ['ref'], outcome, ...(reviewerLabel ? { reviewer_label: reviewerLabel } : {}) }
  }, false, true);
  if (choice) convergence.decide(CORR, choice);

  const backend = fakeBackend();
  const deps = { quarantine, convergence, teamLabel: () => 'Stamford', backend };
  return { base, work, hiveRoot, quarantine, convergence, backend, deps, identity, candidateOid, baseOid, digest,
    desk: new REVIEW.LocalReviewDesk(deps) };
}

const approval = (candidateOid, over = {}) => ({
  correlation_id: CORR, transfer_id: TRANSFER, argv: ['/bin/sh', '-c', 'cat fix.txt'], timeout_ms: 5000,
  confirm_candidate_oid: candidateOid, ...over
});

test('t-800a: the operator reads the untrusted diff, approves a surface, and it runs in the sandbox', (t) => {
  const w = desk(t);

  const opened = w.desk.open(CORR, TRANSFER);
  assert.equal(opened.ok, true);
  assert.match(opened.review.diff, /^UNTRUSTED REMOTE CONTENT from Stamford\n/, 'the banner C7 writes is what the operator sees');
  assert.match(opened.review.diff, /\+the remote work/, 'and the actual change');
  assert.equal(opened.review.candidate_oid, w.candidateOid);

  const approved = w.desk.approve(approval(w.candidateOid));
  assert.equal(approved.ok, true);
  assert.deepEqual(approved.binding.execution_surface, { argv: ['/bin/sh', '-c', 'cat fix.txt'], timeout_ms: 5000 });

  const ran = w.desk.run(CORR);
  assert.equal(ran.ok, true);
  assert.equal(ran.stdout, 'ran /bin/sh -c cat fix.txt');
  assert.equal(w.backend.runs.length, 1, 'exactly one run, and only after the approval');
  assert.deepEqual(w.backend.runs[0].files, ['README.md', 'fix.txt'], 'the candidate was materialized for it');
  assert.deepEqual(w.backend.runs[0].surface, { argv: ['/bin/sh', '-c', 'cat fix.txt'], timeout_ms: 5000 });
});

test('t-800a: nothing may be approved that was not read first, in this session', (t) => {
  const w = desk(t);
  const refused = w.desk.approve(approval(w.candidateOid));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /read the diff before approving/);
  assert.equal(w.desk.run(CORR).ok, false, 'and with no approval there is nothing to run');
  assert.equal(w.backend.runs.length, 0);

  // A restart is a new session: the record survives on disk, the fact that a human looked at it
  // does not, so the next desk must be shown the diff again before it may approve anything.
  w.desk.open(CORR, TRANSFER);
  assert.equal(w.desk.approve(approval(w.candidateOid)).ok, true);
  const afterRestart = new REVIEW.LocalReviewDesk(w.deps);
  assert.match(afterRestart.approve(approval(w.candidateOid)).error, /read the diff before approving/);
  assert.match(afterRestart.run(CORR).error, /approve an execution surface/);
});

test('t-800a: the approval must name the candidate the operator was shown', (t) => {
  const w = desk(t);
  w.desk.open(CORR, TRANSFER);
  const wrong = w.desk.approve(approval('0'.repeat(40)));
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /does not name the candidate that was shown/);
  assert.equal(w.desk.run(CORR).ok, false, 'a refused approval mints nothing');
});

test('t-800a: a remote "passed" and a peer reviewer_label are never authority', (t) => {
  // The strongest claim a peer can make about its own work, on the record this ritual reads.
  const w = desk(t, { outcome: 'passed', reviewerLabel: 'their senior reviewer' });
  assert.match(w.desk.approve(approval(w.candidateOid)).error, /read the diff before approving/,
    'a passed result still cannot skip the local read');
  assert.match(w.desk.run(CORR).error, /approve an execution surface/, 'nor the local approval');
  assert.equal(w.backend.runs.length, 0);
  // And the ritual never consults the claim: read from the AST, so the prose in the module's own
  // header (which names these fields to explain why it ignores them) is not mistaken for code.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/teamlink/review.ts'), 'utf8');
  const sf = ts.createSourceFile('review.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const read = [];
  const visit = (n) => {
    if (ts.isPropertyAccessExpression(n) && ['reviewer_label', 'verification', 'outcome'].includes(n.name.text)) read.push(n.getText(sf));
    if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && ['reviewer_label', 'verification', 'outcome'].includes(n.argumentExpression.text)) read.push(n.getText(sf));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.deepEqual(read, [], 'the module does not read the peer\'s verdict at all');
});

test('t-800a: the operator must have chosen local review — ignored and undecided results open nothing', (t) => {
  for (const choice of [null, 'ignore']) {
    const w = desk(t, { choice });
    const opened = w.desk.open(CORR, TRANSFER);
    assert.equal(opened.ok, false, `choice=${choice}`);
    assert.match(opened.error, /local review has not been chosen/);
    assert.match(w.desk.approve(approval(w.candidateOid)).error, /local review has not been chosen/);
  }
});

test('t-800a: an execution surface nobody could have chosen is refused, not repaired', (t) => {
  const w = desk(t);
  w.desk.open(CORR, TRANSFER);
  const bad = [
    { argv: [] }, { argv: 'rm -rf /' }, { argv: ['ok', 42] }, { argv: [''] },
    { argv: new Array(33).fill('x') }, { timeout_ms: 0 }, { timeout_ms: 5 * 60_000 + 1 },
    { timeout_ms: 1.5 }, { timeout_ms: '5000' }
  ];
  for (const over of bad) {
    const r = w.desk.approve(approval(w.candidateOid, over));
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.match(r.error, /invalid execution surface/);
  }
  assert.equal(w.desk.run(CORR).ok, false, 'none of them minted a binding');
  assert.equal(w.backend.runs.length, 0);
});

test('t-800a: an artifact this machine never imported cannot be reviewed', (t) => {
  const w = desk(t);
  // The claim names a transfer that is not in the record at all.
  assert.match(w.desk.open(CORR, 'ffffffff-1111-4111-8111-111111111111').error, /artifact not found/);
  // And a correlation nobody reported.
  assert.match(w.desk.open('99999999-8888-4777-8666-555555555555', TRANSFER).error, /convergence result not found/);
  // A candidate whose quarantine ref no longer matches: C7 itself refuses to produce the diff.
  const ref = `refs/heads/teams/${TEAM}/${CORR}`;
  spawnSync('git', ['--git-dir', path.join(w.hiveRoot, 'team', 'quarantine', 'objects.git'), 'update-ref', ref, w.baseOid], { encoding: 'utf8' });
  assert.match(w.desk.open(CORR, TRANSFER).error, /candidate changed/);
});

test('t-800a: a machine with no sandbox refuses the run instead of running unprotected', (t) => {
  const w = desk(t);
  const noSandbox = fakeBackend({ available: false });
  const bare = new REVIEW.LocalReviewDesk({ ...w.deps, backend: noSandbox });
  bare.open(CORR, TRANSFER);
  assert.equal(bare.approve(approval(w.candidateOid)).ok, true);
  const ran = bare.run(CORR);
  assert.deepEqual(ran, { ok: false, error: 'sandbox-unavailable' });
  assert.equal(noSandbox.runs.length, 0, 'nothing executed');
});

test('t-800a: a failing run is reported as a failure, and the binding is still the reviewed one', (t) => {
  const w = desk(t);
  const failing = fakeBackend({ ok: false });
  const d = new REVIEW.LocalReviewDesk({ ...w.deps, backend: failing });
  d.open(CORR, TRANSFER);
  d.approve(approval(w.candidateOid));
  assert.deepEqual(d.run(CORR), { ok: false, error: 'sandbox-exit-1' });
  assert.equal(d.approvedBinding(CORR).candidate_oid, w.candidateOid, 'a failed run does not invent or discard authority');
});

test('t-800a: re-reading a result drops the approval that came before it', (t) => {
  const w = desk(t);
  w.desk.open(CORR, TRANSFER);
  assert.equal(w.desk.approve(approval(w.candidateOid)).ok, true);
  assert.ok(w.desk.approvedBinding(CORR), 'approved');
  w.desk.open(CORR, TRANSFER);
  assert.equal(w.desk.approvedBinding(CORR), null, 'looking again means deciding again');
  assert.match(w.desk.run(CORR).error, /approve an execution surface/);
});

test('t-800a: turning Teams off clears every approval this desk was holding', (t) => {
  const w = desk(t);
  w.desk.open(CORR, TRANSFER);
  w.desk.approve(approval(w.candidateOid));
  w.desk.clear();
  assert.equal(w.desk.approvedBinding(CORR), null);
  assert.match(w.desk.run(CORR).error, /approve an execution surface/);
  assert.match(w.desk.approve(approval(w.candidateOid)).error, /read the diff before approving/);
});

test('t-800a: with the layer off, every door is shut rather than half-open', (t) => {
  const off = new REVIEW.LocalReviewDesk({ quarantine: null, convergence: null, teamLabel: () => 'x' });
  assert.deepEqual(off.open(CORR, TRANSFER), { ok: false, error: 'teams is not enabled' });
  assert.deepEqual(off.approve(approval('0'.repeat(40))), { ok: false, error: 'teams is not enabled' });
  assert.deepEqual(off.run(CORR), { ok: false, error: 'teams is not enabled' });
});

// ─── the command line the operator types is argv, not a shell ───────────────

test('t-800a: what the operator types becomes argv literally — it is not a shell', () => {
  const split = CMD.splitCommandLine;
  assert.deepEqual(split('/bin/sh -c "npm test"'), ['/bin/sh', '-c', 'npm test'], 'quotes keep one argument together');
  assert.deepEqual(split("node --test 'a file.cjs'"), ['node', '--test', 'a file.cjs']);
  assert.deepEqual(split('  spaced   out  '), ['spaced', 'out']);
  assert.deepEqual(split(''), []);
  assert.deepEqual(split('cmd ""'), ['cmd', ''], 'an explicitly empty argument is an argument');
  // The dangerous half: none of this is interpreted. Every one of these is a literal token that
  // the sandbox will hand to execve as-is, so nothing expands, chains or redirects.
  assert.deepEqual(split('rm -rf $HOME'), ['rm', '-rf', '$HOME']);
  assert.deepEqual(split('a && b'), ['a', '&&', 'b']);
  assert.deepEqual(split('a | b > c'), ['a', '|', 'b', '>', 'c']);
  assert.deepEqual(split('echo `id`'), ['echo', '`id`']);
  assert.deepEqual(split('echo *'), ['echo', '*']);
  assert.deepEqual(split('x;y'), ['x;y'], 'a semicolon is a character in a filename here, not a separator');
});

test('t-800a: the approval carries the parsed tokens, so the sandbox runs what was shown', (t) => {
  const w = desk(t);
  w.desk.open(CORR, TRANSFER);
  const argv = CMD.splitCommandLine('/bin/sh -c "cat fix.txt"');
  assert.equal(w.desk.approve(approval(w.candidateOid, { argv })).ok, true);
  assert.equal(w.desk.run(CORR).ok, true);
  assert.deepEqual(w.backend.runs[0].surface.argv, ['/bin/sh', '-c', 'cat fix.txt'],
    'the tokens the UI displayed are the tokens that ran');
});

/* ────────────────── t-800b: the Incorporate click, end to end ────────────────── */

/** The operator's own clone of the same project, so a landing has somewhere real to go. */
function registeredClone(w) {
  const clone = path.join(w.base, 'mine');
  spawnSync('git', ['clone', '-q', w.work, clone], { encoding: 'utf8' });
  return clone;
}
const quarantineRepo = (w) => path.join(w.hiveRoot, 'team', 'quarantine', 'objects.git');
const incorporateDeps = (w, over = {}) => ({
  desk: w.desk, convergence: w.convergence, quarantine: w.quarantine,
  quarantineRepo: quarantineRepo(w), backend: w.backend,
  resolver: { resolve: () => ({ ok: true, repo: w.mine }) }, ...over
});

test('t-800b: incorporate runs it locally FIRST, then lands the branch in the operator\'s clone', (t) => {
  const w = desk(t);
  w.mine = registeredClone(w);
  w.desk.open(CORR, TRANSFER);
  assert.equal(w.desk.approve(approval(w.candidateOid)).ok, true);

  const reply = INC.incorporateRequest(incorporateDeps(w), CORR);

  assert.deepEqual(reply, { ok: true, repo: w.mine, branch: `teams/${TEAM}/${CORR}`, oid: w.candidateOid, alreadyLanded: false });
  assert.equal(w.backend.runs.length, 1, 'the isolated run is part of incorporating, not a thing the operator can skip');
  const landed = spawnSync('git', ['rev-parse', `refs/heads/teams/${TEAM}/${CORR}`], { cwd: w.mine, encoding: 'utf8' }).stdout.trim();
  assert.equal(landed, w.candidateOid, 'and the branch is really there');
  assert.equal(w.convergence.snapshot()[0].choice, 'incorporate');
});

test('t-800b: nothing lands without a local approval, and nothing runs either', (t) => {
  const w = desk(t);
  w.mine = registeredClone(w);
  const reply = INC.incorporateRequest(incorporateDeps(w), CORR);
  assert.equal(reply.ok, false);
  assert.match(reply.error, /approve an execution surface before incorporating/);
  assert.equal(w.backend.runs.length, 0);
  assert.equal(spawnSync('git', ['branch', '--list', `teams/${TEAM}/${CORR}`], { cwd: w.mine, encoding: 'utf8' }).stdout.trim(), '');
  assert.equal(w.convergence.snapshot()[0].choice, 'review', 'the record is untouched');
});

test('t-800b: a run that FAILS lands nothing', (t) => {
  const w = desk(t);
  w.mine = registeredClone(w);
  const failing = { runs: [], available: () => true, run: () => ({ ok: false, reason: 'sandbox-exit-1' }) };
  const d = new REVIEW.LocalReviewDesk({ ...w.deps, backend: failing });
  d.open(CORR, TRANSFER);
  d.approve(approval(w.candidateOid));
  const reply = INC.incorporateRequest(incorporateDeps(w, { desk: d, backend: failing }), CORR);
  assert.deepEqual(reply, { ok: false, error: 'sandbox-exit-1' });
  assert.equal(spawnSync('git', ['branch', '--list', `teams/${TEAM}/${CORR}`], { cwd: w.mine, encoding: 'utf8' }).stdout.trim(), '');
  assert.notEqual(w.convergence.snapshot()[0].choice, 'incorporate');
});

test('t-800b: a landing that fails says "verified, NOT landed" — never that the branch is there', (t) => {
  const w = desk(t);
  w.mine = registeredClone(w);
  // The operator already has that branch, pointing at their own work — a DIFFERENT commit from
  // the candidate (the same oid would be the idempotent re-land, which is a success, not a clash).
  spawnSync('git', ['branch', `teams/${TEAM}/${CORR}`, w.baseOid], { cwd: w.mine, encoding: 'utf8' });
  const theirs = spawnSync('git', ['rev-parse', `refs/heads/teams/${TEAM}/${CORR}`], { cwd: w.mine, encoding: 'utf8' }).stdout.trim();
  w.desk.open(CORR, TRANSFER);
  w.desk.approve(approval(w.candidateOid));

  const reply = INC.incorporateRequest(incorporateDeps(w), CORR);

  assert.equal(reply.ok, false);
  assert.equal(reply.verified, true, 'the isolated run DID happen: saying otherwise would be its own lie');
  assert.match(reply.error, /verified locally, but NOT landed/);
  assert.match(reply.error, /already exists here pointing somewhere else/);
  assert.equal(spawnSync('git', ['rev-parse', `refs/heads/teams/${TEAM}/${CORR}`], { cwd: w.mine, encoding: 'utf8' }).stdout.trim(), theirs,
    'their branch is exactly where they left it');
});

test('t-800b: an unresolvable project is refused in the operator\'s words, with nothing landed', (t) => {
  // A world each: C7's store marks the record `incorporate` as soon as its run passes, so a second
  // attempt in the SAME world would be refused for that reason instead of the one under test.
  for (const [reason, pattern] of [['project-absent', /no registered repository is this project/], ['project-undeterminable', /would have to guess/]]) {
    const w = desk(t);
    w.mine = registeredClone(w);
    w.desk.open(CORR, TRANSFER);
    assert.equal(w.desk.approve(approval(w.candidateOid)).ok, true);
    const reply = INC.incorporateRequest(incorporateDeps(w, { resolver: { resolve: () => ({ ok: false, reason }) } }), CORR);
    assert.equal(reply.ok, false, reason);
    assert.match(reply.error, pattern);
    assert.equal(spawnSync('git', ['branch', '--list', `teams/${TEAM}/${CORR}`], { cwd: w.mine, encoding: 'utf8' }).stdout.trim(), '');
  }
});

test('t-800b: with no resolver at all, it refuses rather than guessing a repository', (t) => {
  const w = desk(t);
  w.mine = registeredClone(w);
  w.desk.open(CORR, TRANSFER);
  w.desk.approve(approval(w.candidateOid));
  const reply = INC.incorporateRequest(incorporateDeps(w, { resolver: null }), CORR);
  assert.equal(reply.ok, false);
  assert.match(reply.error, /cannot resolve which repository/);
  assert.equal(w.backend.runs.length, 0, 'and it does not even run: a verification it cannot land is not worth a sandbox');
});

test('t-800b WIRING: the IPC refuses to guess a repository until the t-776 resolver is in place', () => {
  // The adapter that fills `teamProjectResolver` is its own commit on top of t-776 (god, 2026-09-23:
  // do not duplicate Stanley's root-commit helper). Until it lands, the handler must answer the
  // honest refusal rather than pick a path — and the refusal is the one incorporateRequest gives.
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  let handler = null;
  const visit = (n) => {
    if (ts.isCallExpression(n) && n.expression.getText(sf) === 'ipcMain.handle'
      && ts.isStringLiteral(n.arguments[0]) && n.arguments[0].text === 'teams:convergenceIncorporate') handler = n;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(handler, 'the Incorporate channel exists');
  const body = handler.getText(sf);
  assert.match(body, /incorporateRequest\(/, 'and it decides through the committed function, not inline');
  assert.match(body, /resolver: teamProjectResolver/, 'with the resolver as a dependency');
  assert.match(body, /desk: teamReviewDesk/, 'and the binding from the desk, never from the renderer');
  // The adapter commit fills it, through t-776's root-commit contract and the operator's own
  // registeredRepos — never a path from the wire, and never a guess between two clones.
  assert.match(source, /const teamProjectResolver: ProjectResolver = \{/);
  assert.match(source, /resolveProjectByRootCommit\(\{ git: realGit \}, projectId, readConfig\(\)\.registeredRepos \?\? \[\]\)/);
  assert.match(source, /reason: match\.reason === 'absent' \? 'project-absent' : 'project-undeterminable'/,
    'both of t-776\'s refusals stay refusals');
  // god, 2026-09-23: t-776 is still moving, so the adapter takes its public answer and nothing
  // else. Anything more imported from that module here would have to be rebased with it.
  const imported = /import \{([^}]*)\} from '\.\/teamlink\/projectId'/.exec(source);
  assert.ok(imported, 'index.ts imports the resolver');
  assert.deepEqual(imported[1].split(',').map((n) => n.trim()).filter(Boolean), ['resolveProjectByRootCommit'],
    'only the public answer: not the cache, not its keys, not its internals');
});
