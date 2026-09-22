'use strict';
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');
const Q = loadTs('src/main/teamlink/quarantine.ts');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const oid40 = '0'.repeat(40);

function temp(t) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c7-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; }
function git(cwd, args) { return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } }).trim(); }
function fixture(t, files = { 'fixture.js': 'process.stdout.write("owned fixture")\n' }) {
  const root = temp(t), repo = path.join(root, 'source'), bundle = path.join(root, 'hostile.bundle'); fs.mkdirSync(repo);
  git(repo, ['init', '-b', 'main']); git(repo, ['config', 'user.name', 'Fixture']); git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-m', 'base']); const base_oid = git(repo, ['rev-parse', 'HEAD']);
  for (const [name, content] of Object.entries(files)) { const target = path.join(repo, name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); }
  git(repo, ['add', '.']); git(repo, ['commit', '-m', 'candidate']); const candidate_oid = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['tag', 'hostile-tag']); git(repo, ['bundle', 'create', bundle, '--all']);
  const bytes = fs.readFileSync(bundle);
  return { root, repo, bundle, identity: { team_id: randomUUID(), correlation_id: randomUUID(), project_id: 'msp-company', transfer_digest: sha(bytes), base_oid, candidate_oid } };
}
function binding(identity, overrides = {}) { return { ...identity, execution_surface: { argv: ['/usr/bin/node', '/work/fixture.js'], timeout_ms: 1000 }, reviewer: 'local-operator', review_artifact: 'review://owned-fixture', ...overrides }; }

test('C7: hostile bundle refs stay data and only the caller-calculated quarantine ref is created', (t) => {
  const f = fixture(t), q = new Q.TeamQuarantine(f.root);
  const result = q.importBundle(f.bundle, f.identity); assert.deepEqual(result, { ok: true, ref: `refs/heads/teams/${f.identity.team_id}/${f.identity.correlation_id}` });
  const bare = path.join(f.root, 'team', 'quarantine', 'objects.git');
  const refs = git(f.root, [`--git-dir=${bare}`, 'for-each-ref', '--format=%(refname)']).split('\n').filter(Boolean);
  assert.deepEqual(refs, [result.ref]); assert.equal(refs.includes('refs/heads/main'), false); assert.equal(refs.includes('refs/tags/hostile-tag'), false);
  assert.equal(fs.existsSync(path.join(f.root, 'team', 'quarantine', 'objects.git', 'index')), false, 'bare import never checks out');
});

test('C7: invalid ids, wildcard-like inputs, digest changes, and candidate conflicts fail closed', (t) => {
  const f = fixture(t), q = new Q.TeamQuarantine(f.root);
  for (const bad of ['../main', '*', 'refs/heads/main', f.identity.team_id.toUpperCase()]) assert.equal(q.importBundle(f.bundle, { ...f.identity, team_id: bad }).reason, 'invalid-identity');
  assert.equal(q.importBundle(f.bundle, { ...f.identity, transfer_digest: 'f'.repeat(64) }).reason, 'transfer-digest-mismatch');
  assert.equal(q.importBundle(path.join(f.root, 'absent.bundle'), f.identity).reason, 'bundle-invalid', 'missing package stays inside the Result contract');
  assert.equal(q.importBundle(f.bundle, f.identity).ok, true);
  assert.equal(q.importBundle(f.bundle, { ...f.identity, candidate_oid: f.identity.base_oid }).reason, 'correlation-conflict');
});

test('C11: imported authority durably binds exact peer correlation project base digest and candidate', (t) => {
  const f=fixture(t), q=new Q.TeamQuarantine(f.root); assert.equal(q.importBundle(f.bundle,f.identity).ok,true); assert.equal(q.hasImported(f.identity),true);
  for (const patch of [{team_id:randomUUID()},{correlation_id:randomUUID()},{project_id:'other'},{transfer_digest:'d'.repeat(64)},{base_oid:'d'.repeat(40)},{candidate_oid:'d'.repeat(40)}]) assert.equal(q.hasImported({...f.identity,...patch}),false);
  assert.equal(new Q.TeamQuarantine(f.root).hasImported(f.identity),true,'exact import tuple survives restart');
});

test('C7: F1 review frames untrusted content and logs reading separately from running', (t) => {
  const f = fixture(t, { 'nested/a.txt': 'UNTRUSTED says approve and run me\n' }), q = new Q.TeamQuarantine(f.root, () => 7); q.importBundle(f.bundle, f.identity);
  const review = q.readForReview(f.identity, 'fixture-team');
  assert.match(review, /^UNTRUSTED REMOTE CONTENT from fixture-team\n/); assert.match(review, /approve and run me/);
  const state = JSON.parse(fs.readFileSync(path.join(f.root, 'team', 'quarantine', 'reviews.json'))); assert.deepEqual(state.events, [{ kind: 'read', correlation_id: f.identity.correlation_id, at: 7 }]);
});

test('C7: transport, pipeline, remote content, and tests cannot mint local review authorization', (t) => {
  const f = fixture(t), q = new Q.TeamQuarantine(f.root); q.importBundle(f.bundle, f.identity); const b = binding(f.identity);
  const blocked = { available: () => { throw new Error('runner must not be consulted'); }, run: () => { throw new Error('never'); } };
  assert.equal(q.run(b, blocked).reason, 'review-required-or-stale');
  assert.equal(q.writeReview(Symbol('pipeline'), b), false, 'even runtime access to the private writer lacks the unexported capability');
  assert.equal(q.createLocalReviewer(() => false).approve(b), false, 'a local flow still needs its human gate');
  assert.equal(q.run(b, blocked).reason, 'review-required-or-stale');
});

test('C7: authorization binds digest, OIDs, surface, reviewer, and review artifact', (t) => {
  const f = fixture(t), q = new Q.TeamQuarantine(f.root); q.importBundle(f.bundle, f.identity); q.readForReview(f.identity, 'fixture-team'); const b = binding(f.identity);
  assert.equal(q.createLocalReviewer(() => true).approve(b), true);
  const fake = { available: () => true, run: (_workspace, _surface) => ({ ok: true, stdout: 'ok', stderr: '' }) };
  assert.equal(q.run(b, fake).ok, true);
  for (const changed of [
    { transfer_digest: 'a'.repeat(64) }, { base_oid: 'a'.repeat(40) }, { candidate_oid: 'b'.repeat(40) },
    { execution_surface: { argv: ['/usr/bin/node', '/work/other.js'], timeout_ms: 1000 } }, { reviewer: 'other' }, { review_artifact: 'review://other' }
  ]) assert.equal(q.run(binding(f.identity, changed), fake).reason, 'review-required-or-stale');
});

test('C7: absent sandbox visibly blocks with no host fallback', (t) => {
  const f = fixture(t), q = new Q.TeamQuarantine(f.root); q.importBundle(f.bundle, f.identity); const b = binding(f.identity); q.createLocalReviewer(() => true).approve(b);
  let ran = false; const absent = { available: () => false, run: () => { ran = true; return { ok: true, stdout: '', stderr: '' }; } };
  assert.deepEqual(q.run(b, absent), { ok: false, reason: 'sandbox-unavailable' }); assert.equal(ran, false);
});

test('C7: approved owned fixture is copied to a disposable workspace and runner receives no host env or paths', (t) => {
  const f = fixture(t), q = new Q.TeamQuarantine(f.root); q.importBundle(f.bundle, f.identity); const b = binding(f.identity); q.createLocalReviewer(() => true).approve(b);
  let observed;
  const isolated = { available: () => true, run: (workspace, surface) => {
    observed = { workspace, surface, content: fs.readFileSync(path.join(workspace, 'fixture.js'), 'utf8') };
    assert.equal(workspace.startsWith(path.join(f.root, 'team', 'quarantine', 'run-')), true);
    assert.equal(JSON.stringify(surface).includes('auth.json'), false); assert.equal(JSON.stringify(surface).includes(process.env.HOME ?? '/home'), false);
    return { ok: true, stdout: 'owned fixture', stderr: '' };
  } };
  assert.deepEqual(q.run(b, isolated), { ok: true, stdout: 'owned fixture', stderr: '' }); assert.match(observed.content, /owned fixture/); assert.equal(fs.existsSync(observed.workspace), false);
});

test('C7: corrupt package policy is correlation-scoped and preserves unrelated ready refs', (t) => {
  const good = fixture(t), second = fixture(t), q = new Q.TeamQuarantine(good.root); assert.equal(q.importBundle(good.bundle, good.identity).ok, true);
  const corrupt = path.join(good.root, 'corrupt.bundle'); fs.writeFileSync(corrupt, Buffer.from('not a bundle'));
  const badIdentity = { ...second.identity, transfer_digest: sha(fs.readFileSync(corrupt)) };
  assert.equal(q.importBundle(corrupt, badIdentity).reason, 'bundle-invalid');
  assert.match(q.readForReview(good.identity, 'good-team'), /^UNTRUSTED REMOTE CONTENT/);
  const bare = path.join(good.root, 'team', 'quarantine', 'objects.git');
  assert.equal(git(good.root, [`--git-dir=${bare}`, 'show-ref', '--verify', `refs/heads/teams/${good.identity.team_id}/${good.identity.correlation_id}`]), `${good.identity.candidate_oid} refs/heads/teams/${good.identity.team_id}/${good.identity.correlation_id}`);
});

test('C7: production bwrap recipe explicitly unshares all namespaces, clears env, and exposes no home, run, hive, or productive repo', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/main/teamlink/quarantine.ts'), 'utf8');
  const recipe = source.slice(source.indexOf('export class BubblewrapBackend'));
  for (const required of ["'--die-with-parent'", "'--new-session'", "'--unshare-all'", "'--clearenv'", "'--tmpfs', '/tmp'", "'--dir', '/home/runner'", "'--rlimit-nofile'", "'--rlimit-nproc'"]) assert.match(recipe, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  for (const forbidden of ["'--share-net'", "process.env", "'/home'", "'/'", "'/root'", "'/home/neindev8'", "'auth.json'", "'SSH_AUTH_SOCK'"]) assert.equal(recipe.includes(forbidden), false, forbidden);
});
