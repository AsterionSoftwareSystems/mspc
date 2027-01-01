'use strict';

/**
 * t-524 stage 1 follow-up: Kelly's blocker on d342399. A tree member that answers
 * SIGTERM by starting a NEW child (a trap, a supervisor) left that child running
 * while killTreeVerified reported survivors: []. God's decision:
 *   - fallback, every platform: re-walk the live members' descendants in each grace
 *     lap and before SIGKILL, adopting newcomers by pid + start time;
 *   - Linux with the agent's own t-531 scope: cgroup.kill that scope and verify
 *     cgroup.procs is empty, and never touch any other scope.
 *
 * The first test is Kelly's own probe on a REAL tree, matched by exact argv; it is
 * red on d342399.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const P = loadTs('src/main/procTree.ts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const onLinux = process.platform === 'linux';

/** Pids whose argv is EXACTLY this (no shell or pgrep can match itself). */
function pidsWithArgv(argv) {
  const out = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const a = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (a.length === argv.length && a.every((x, i) => x === argv[i])) out.push(Number(d));
    } catch { /* gone */ }
  }
  return out;
}

test('REAL tree (Kelly\'s probe): a member that starts a new child on SIGTERM leaves NOTHING behind, and survivors tell the truth', { skip: !onLinux && 'needs /proc' }, async () => {
  const TAG = `${4000 + Math.floor(Math.random() * 900)}.${process.pid % 1000}`;
  const p = spawn('sh', ['-c', `sh -c 'trap "sleep ${TAG} &" TERM; while :; do sleep 0.2; done' & wait`], { detached: true, stdio: 'ignore' });
  p.unref();
  await wait(500);
  const r = await P.killTreeVerified(p.pid, 1000);
  await wait(300);
  const left = pidsWithArgv(['sleep', TAG]);
  try {
    assert.deepEqual(left, [], 'the child the SIGTERM trap started is gone too');
    assert.deepEqual(r.survivors, [], 'and the report says so truthfully');
  } finally {
    for (const x of left) { try { process.kill(x, 'SIGKILL'); } catch { /* gone */ } }
    try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ }
  }
});

const CG = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/mspc-agent-pty-a1-kx2.scope\n';

test('scopeCgroupDir: only the agent\'s OWN mspc-agent scope, read from its leader; anything else is null', { skip: !onLinux && 'cgroup v2 is a Linux-only mechanism (t-2154)' }, () => {
  const read = () => CG;
  const yes = () => true;
  assert.equal(P.scopeCgroupDir(42, 'mspc-agent-pty-a1-kx2.scope', read, yes),
    '/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/mspc-agent-pty-a1-kx2.scope');
  assert.equal(P.scopeCgroupDir(42, 'mspc-agent-pty-OTHER.scope', read, yes), null, 'a different scope: never');
  assert.equal(P.scopeCgroupDir(42, 'app-msp-company.scope', () => '0::/user.slice/app-msp-company.scope\n', yes), null, 'not an agent scope: never');
  assert.equal(P.scopeCgroupDir(42, null, read, yes), null, 'no scope (tty/ssh launch)');
  assert.equal(P.scopeCgroupDir(42, 'mspc-agent-pty-a1-kx2.scope', () => '1:name=systemd:/x\n', yes), null, 'no cgroup v2 line');
  assert.equal(P.scopeCgroupDir(42, 'mspc-agent-pty-a1-kx2.scope', read, () => false), null, 'no cgroup.kill (kernel < 5.14)');
});

test('killScopeVerified: writes cgroup.kill once and verifies cgroup.procs is EMPTY; what is still listed is reported', { skip: !onLinux && 'cgroup v2 is a Linux-only mechanism (t-2154)' }, async () => {
  const run = async (sequence) => {
    let i = 0;
    const writes = [];
    const r = await P.killScopeVerified('/cg/mspc-agent-x.scope', {
      read: () => sequence[Math.min(i++, sequence.length - 1)],
      write: (p, v) => writes.push([p, v]),
      sleep: async () => {}
    });
    return { r, writes };
  };
  const ok = await run(['101\n102\n', '']);
  assert.deepEqual(ok.r.survivors, []);
  assert.deepEqual(ok.writes, [['/cg/mspc-agent-x.scope/cgroup.kill', '1']]);
  const stuck = await run(['101\n102\n', '102\n']);
  assert.deepEqual(stuck.r.survivors, [102]);
  const empty = await run(['']);
  assert.deepEqual(empty.writes, [], 'an already-empty scope is not written to');
});

test('agent:forceStop reads the scope BEFORE any signal, kills the tree, then the scope, and the scope decides the survivors', () => {
  const idx = code('src/main/index.ts');
  // t-624b: the stop moved verbatim into forceStopPty (god's UNSTICK restart calls it too); the IPC handler is a wrapper after it.
  const i = idx.indexOf('async function forceStopPty(');
  const body = idx.slice(i, idx.indexOf('function agentStuckSignals(', i));
  const at = (s) => { const k = body.indexOf(s); assert.ok(k >= 0, `missing: ${s}`); return k; };
  assert.ok(at('const scopeDir = pid ? scopeCgroupDir(pid, ptyManager.scopeOf(id)) : null;') < at('await killTreeVerified(pid)'));
  assert.ok(at('await killTreeVerified(pid)') < at('const scope = scopeDir ? await killScopeVerified(scopeDir) : null;'));
  // t-524 stage 2 (b): the survivors are the union of the scope's and the tree's.
  assert.match(body, /survivors: mergeSurvivors\(tree\.survivors, scope \? scope\.survivors : null\)/);
  assert.match(code('src/main/pty.ts'), /scopeOf\(id: string\): string \| null \{\s*return this\.sessions\.get\(id\)\?\.scopeUnit \?\? null;/);
});
