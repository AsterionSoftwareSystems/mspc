'use strict';

/**
 * t-800b, the last three lines: `project_id` → the local clone the branch lands in.
 *
 * The work is t-776's (Stanley): project_id is the OID of the repository's ROOT commit, matched
 * against the operator's own `registeredRepos` and nothing else. This file does not re-test his
 * helper; it pins the join — that the landing step consumes it, that the two refusals stay
 * refusals, and that a clone reached by a different path and a different remote still resolves,
 * which is the whole reason the key is a root commit instead of a name.
 *
 * DEPENDS ON THE PUBLIC ANSWER ONLY (god, 2026-09-23): `resolveProjectByRootCommit` and nothing
 * else — not its cache, not its keys, not its internals. t-776 is still moving (its R3 caches by
 * (path, HEAD)), and an adapter that reached past the API would have to move with it. Every repo
 * here is a fresh temp directory, so no cache management is needed to keep the cases apart.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const PROJECT = loadTs('src/main/teamlink/projectId.ts');
const BASE = loadTs('src/main/teamlink/baseVerify.ts');
const INC = loadTs('src/main/teamlink/incorporate.ts');

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C',
    GIT_AUTHOR_NAME: 't800c', GIT_AUTHOR_EMAIL: 't800c@example.invalid',
    GIT_COMMITTER_NAME: 't800c', GIT_COMMITTER_EMAIL: 't800c@example.invalid' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** The adapter exactly as index.ts builds it, over a given registry. */
const resolverOver = (repos) => ({
  resolve: (projectId) => {
    const match = PROJECT.resolveProjectByRootCommit({ git: BASE.realGit }, projectId, repos);
    return match.ok ? { ok: true, repo: match.path }
      : { ok: false, reason: match.reason === 'absent' ? 'project-absent' : 'project-undeterminable' };
  }
});

function world(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t800c-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const origin = path.join(base, 'origin');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main', '.');
  fs.writeFileSync(path.join(origin, 'README.md'), 'base\n');
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'root');
  const rootOid = git(origin, 'rev-list', '--max-parents=0', 'HEAD');
  fs.writeFileSync(path.join(origin, 'more.txt'), 'more\n');
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'second');
  // A clone at a different path, so "same repository" cannot be coming from the name.
  const clone = path.join(base, 'a-different-name');
  git(base, 'clone', '-q', origin, clone);
  // An unrelated repository, with its own root.
  const other = path.join(base, 'other');
  fs.mkdirSync(other);
  git(other, 'init', '-q', '-b', 'main', '.');
  fs.writeFileSync(path.join(other, 'x'), 'x\n');
  git(other, 'add', '-A'); git(other, 'commit', '-qm', 'unrelated root');
  return { base, origin, clone, other, rootOid };
}

test('t-800c: a clone registered under another name and path is still the same project', (t) => {
  const w = world(t);
  const resolver = resolverOver([w.other, w.clone]);
  assert.deepEqual(resolver.resolve(w.rootOid), { ok: true, repo: w.clone },
    'the root commit is the identity: the directory name and the remote URL are not');
  assert.deepEqual(resolver.resolve(w.rootOid.toUpperCase()), { ok: true, repo: w.clone }, 'case is not identity either');
});

test('t-800c: a project nobody registered is absent, and two copies of it are undeterminable', (t) => {
  const w = world(t);
  assert.deepEqual(resolverOver([w.other]).resolve(w.rootOid), { ok: false, reason: 'project-absent' },
    'not registered here: a definite no, never a guess');
  const second = path.join(w.base, 'second-copy');
  git(w.base, 'clone', '-q', w.origin, second);
  assert.deepEqual(resolverOver([w.clone, second]).resolve(w.rootOid), { ok: false, reason: 'project-undeterminable' },
    'two clones of the same repository is ordinary; picking one would make registration order a decision about where a stranger\'s commit lands');
});

test('t-800c: garbage, an empty registry and an unreadable repo all refuse', (t) => {
  const w = world(t);
  for (const id of ['', 'not-an-oid', '../../etc/passwd', 'z'.repeat(40)]) {
    assert.equal(resolverOver([w.clone]).resolve(id).ok, false, `id ${JSON.stringify(id)}`);
  }
  assert.deepEqual(resolverOver([]).resolve(w.rootOid), { ok: false, reason: 'project-absent' });
  assert.equal(resolverOver([path.join(w.base, 'not-a-repo')]).resolve(w.rootOid).ok, false);
});

test('t-800c: the landing step consumes exactly this answer', (t) => {
  const w = world(t);
  // Not a re-test of the landing (t800-incorporate-landing owns that): the point here is that the
  // adapter's shape is the one landReviewedCandidate takes, refusals included. The candidate has
  // to exist first, since the landing checks quarantine BEFORE it asks where the project is —
  // a candidate that is not there is not a question about repositories.
  const TEAM = '11111111-2222-4333-8444-555555555555';
  const CORR = '66666666-7777-4888-8999-aaaaaaaaaaaa';
  const candidate = git(w.origin, 'rev-parse', 'HEAD');
  git(w.origin, 'update-ref', `refs/heads/teams/${TEAM}/${CORR}`, candidate);

  assert.deepEqual(INC.landReviewedCandidate(w.origin, w.rootOid, { peer_team_id: TEAM, correlation_id: CORR, candidate_oid: candidate },
    resolverOver([w.other])), { ok: false, reason: 'project-absent' });
  const landed = INC.landReviewedCandidate(w.origin, w.rootOid, { peer_team_id: TEAM, correlation_id: CORR, candidate_oid: candidate },
    resolverOver([w.clone]));
  assert.equal(landed.ok, true, 'and a project the operator really has registered lands');
  assert.equal(landed.repo, w.clone);
  assert.equal(git(w.clone, 'rev-parse', `refs/heads/teams/${TEAM}/${CORR}`), candidate);
});
