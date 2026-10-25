// t-2062 S9 — the other half of the migration evidence: a store that actually HOLDS records.
// The real store on this machine is empty, so it proves the 1->2 path but not the "already
// current, leave it alone" branch against real data. This builds a store with a project, a
// workspace and a checkpoint, then runs the same call MSPC makes on open.
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const work = mkdtempSync(join(tmpdir(), 't2062-rec-'));
const repo = join(work, 'repo'); const store = join(work, 'store');
mkdirSync(repo); mkdirSync(store);
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8',
  env: { ...process.env, GIT_AUTHOR_NAME: 't2062', GIT_AUTHOR_EMAIL: 't@2062',
         GIT_COMMITTER_NAME: 't2062', GIT_COMMITTER_EMAIL: 't@2062',
         GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'a.txt'), 'one\n');
git('add', '-A'); git('commit', '-q', '-m', 'root');

const { Astral } = await import('/home/neindev8/Escritorio/ASTRAL/dist/index.js');
const astral = Astral.open(store, {});
console.log('fresh store schema =', astral.schema);
const prj = await astral.registerProject(repo);
console.log('registerProject ->', prj.id, '| repoPath recorded, repo itself untouched');
const ws = await astral.createWorkspace(prj.id, 'main', { taskId: 't-2062' });
writeFileSync(join(ws.path, 'b.txt'), 'two\n');
const cp = await astral.checkpoint(ws.id, 'probe');
console.log('checkpoint ->', cp.id);
console.log('records now:', readdirSync(join(store, 'meta')).length, 'kinds in meta/');

// This is the exact call MSPC makes on open (astralStoreMigrate -> store.migrate()).
const report = await astral.migrate();
console.log('migrate() on a CURRENT store with records =', report === undefined ? 'undefined (no-op)' : JSON.stringify(report));
const v = await astral.verify();
console.log('verify() after =', JSON.stringify({ checkpoints: v.checkpoints, objects: v.objects, corrupt: v.corrupt.length }));
// registerProject is idempotent: MSPC calls it on every allocate.
const again = await astral.registerProject(repo);
console.log('registerProject twice -> same project id:', again.id === prj.id);
console.log('git repo still intact:', git('rev-parse', '--abbrev-ref', 'HEAD').trim(), '| status clean:', git('status', '--porcelain').trim() === '');
