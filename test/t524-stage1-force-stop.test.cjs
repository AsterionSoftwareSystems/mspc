'use strict';

/**
 * t-524 stage 1: a forced stop of an agent's WHOLE process tree, verified gone.
 *
 * Root cause (stage 0, hive/research/munder-difflin/t524-stage0-stuck-agent-oscar.md):
 * the old kill SIGHUPs the pty leader and, 4 s later, SIGKILLs the leader's PROCESS
 * GROUP (procKill.ts, `process.kill(-pid, 'SIGKILL')`). A descendant that left the group (setsid, a detached MCP
 * server) survives. The first real-tree test below SHOWS that with the old kill;
 * the second shows the new one reaping it.
 *
 * procTree is driven three ways: as pure functions (the tree walk, the /proc
 * parser), with a fake kill/list (escalation, a recycled pid, an outsider, a
 * survivor), and against a REAL process tree on Linux.
 *
 * NOT PROVEN: the IPC through a real Electron main (its order is pinned in the
 * source); macOS's `ps` parsing on a real Mac; Windows.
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
const PK = loadTs('src/main/procKill.ts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const e = (pid, ppid, start = `s${pid}`, state = 'S') => ({ pid, ppid, start, state });

// ── pure ─────────────────────────────────────────────────────────────────────

test('parseStat reads ppid, state and start time after the LAST paren (a command name can hold both)', () => {
  const fields = ['S', '42', ...Array.from({ length: 17 }, (_, i) => String(i)), '987654', 'x', 'y'];
  const parsed = P.parseStat(7, `7 (my (weird) name) ${fields.join(' ')}`);
  assert.deepEqual(parsed, { pid: 7, ppid: 42, start: '987654', state: 'S' });
  assert.equal(P.parseStat(8, 'garbage'), null);
});

test('descendantTree: the root and EVERY descendant, never an unrelated process; cycle-safe', () => {
  const table = [e(1, 0), e(100, 1), e(101, 100), e(102, 101), e(103, 100), e(200, 1), e(201, 200)];
  assert.deepEqual(P.descendantTree(100, table).map((x) => x.pid).sort(), [100, 101, 102, 103]);
  assert.deepEqual(P.descendantTree(999, table), [], 'a gone root: nothing to kill');
  const loop = [e(5, 6), e(6, 5)];
  assert.deepEqual(P.descendantTree(5, loop).map((x) => x.pid).sort(), [5, 6]);
});

// ── with a fake kill/list ────────────────────────────────────────────────────

function fakeWorld(table, onKill) {
  const sent = [];
  const dead = new Set();
  let clock = 0;
  const deps = {
    list: () => table().filter((x) => !dead.has(`${x.pid}:${x.start}`)),
    kill: (pid, sig) => { sent.push([pid, sig]); onKill(pid, sig, (key) => dead.add(key)); },
    sleep: async () => {},
    now: () => (clock += 100)
  };
  return { deps, sent };
}

test('TERM to the whole tree, KILL only to what ignored it, and NEVER a process outside the tree', async () => {
  const base = [e(100, 1), e(101, 100), e(102, 101), e(200, 1)];
  const { deps, sent } = fakeWorld(() => base, (pid, sig, die) => {
    if (sig === 'SIGKILL' || pid !== 100) die(`${pid}:s${pid}`); // 100 ignores SIGTERM
  });
  const r = await P.killTreeVerified(100, 300, deps);
  assert.deepEqual(r.survivors, []);
  assert.equal(r.targeted, 3);
  assert.equal(r.forced, 1);
  assert.deepEqual(sent.filter(([, s]) => s === 'SIGTERM').map(([p]) => p).sort(), [100, 101, 102]);
  assert.deepEqual(sent.filter(([, s]) => s === 'SIGKILL').map(([p]) => p), [100]);
  assert.ok(!sent.some(([p]) => p === 200), 'the unrelated process is never signalled');
});

test('a pid recycled into ANOTHER process after TERM is never SIGKILLed (pid + start time)', async () => {
  let recycled = false;
  const { deps, sent } = fakeWorld(
    () => (recycled ? [e(100, 1, 'RECYCLED'), e(101, 100)] : [e(100, 1), e(101, 100)]),
    (pid, sig, die) => { if (sig === 'SIGTERM') { die(`${pid}:s${pid}`); if (pid === 100) recycled = true; } }
  );
  const r = await P.killTreeVerified(100, 300, deps);
  assert.deepEqual(r.survivors, []);
  assert.ok(!sent.some(([, s]) => s === 'SIGKILL'), 'the new process holding pid 100 is left alone');
});

test('whatever survives SIGKILL is REPORTED, never assumed gone', async () => {
  const { deps } = fakeWorld(() => [e(100, 1), e(101, 100)], (pid, sig, die) => { if (pid === 101) die('101:s101'); });
  const r = await P.killTreeVerified(100, 300, deps);
  assert.deepEqual(r.survivors.map((x) => x.pid), [100]);
});

// ── a REAL process tree (Linux: /proc + setsid) ──────────────────────────────

const onLinux = process.platform === 'linux';
/** sh that ignores TERM and HUP, with a child, and a setsid grandchild in its OWN session. */
function spawnEscapingTree() {
  const p = spawn('sh', ['-c', 'trap "" TERM HUP; sleep 300 & setsid sleep 301 & wait'], { detached: true, stdio: 'ignore' });
  p.unref();
  return p.pid;
}
const liveSame = (x) => P.listProcesses().some((y) => y.pid === x.pid && y.start === x.start && !/^[ZX]/.test(y.state));

test('ROOT CAUSE, real tree: the old group kill leaves the setsid grandchild alive', { skip: !onLinux && 'needs /proc and setsid' }, async () => {
  const pid = spawnEscapingTree();
  await wait(400);
  const snap = P.descendantTree(pid, P.listProcesses());
  assert.ok(snap.length >= 3, `sh + sleep + the setsid sleep, got ${snap.length}`);
  PK.hardKillTree(pid); // the old sweep: SIGKILL to the leader's process group
  await wait(400);
  const escaped = snap.filter((x) => x.pid !== pid && liveSame(x));
  try {
    assert.ok(escaped.length >= 1, 'a descendant outside the group survives the old kill');
  } finally {
    for (const x of escaped) { try { process.kill(x.pid, 'SIGKILL'); } catch { /* gone */ } }
  }
});

test('forced stop, real tree: the WHOLE tree is gone, the setsid grandchild included, and verified', { skip: !onLinux && 'needs /proc and setsid' }, async () => {
  const pid = spawnEscapingTree();
  await wait(400);
  const snap = P.descendantTree(pid, P.listProcesses());
  assert.ok(snap.length >= 3);
  const r = await P.killTreeVerified(pid, 800);
  assert.deepEqual(r.survivors, [], 'nothing survives');
  assert.ok(r.forced >= 1, 'the leader ignored SIGTERM, so SIGKILL was needed');
  assert.deepEqual(snap.filter(liveSame).map((x) => x.pid), [], 'every member of the snapshot is gone');
});

// ── the IPC order (source) ───────────────────────────────────────────────────

test('agent:forceStop verifies BEFORE any teardown, tears nothing down with survivors, and clears halt/pause', () => {
  const idx = code('src/main/index.ts');
  // t-624b: the stop moved verbatim into forceStopPty (god's UNSTICK restart calls it too); the IPC handler is a wrapper after it.
  const i = idx.indexOf('async function forceStopPty(');
  assert.ok(i >= 0, 'the stop exists');
  const body = idx.slice(i, idx.indexOf('function agentStuckSignals(', i));
  // The handler still takes ONLY a string id and delegates the whole stop.
  assert.match(body, /ipcMain\.handle\('agent:forceStop', async \(_evt, id: unknown\) => \{\s*if \(typeof id !== 'string'\) return \{ ok: false, error: 'invalid id', survivors: \[\] \};\s*return forceStopPty\(id\);\s*\}\);/);
  const at = (s) => { const k = body.indexOf(s); assert.ok(k >= 0, `missing: ${s}`); return k; };
  assert.ok(at('await killTreeVerified(pid)') < at('if (res.survivors.length) {'));
  // t-524 stage 2: a failed stop clears the app-stopping mark first (Stanley's residual on 85fa5f1).
  assert.match(body, /if \(res\.survivors\.length\) \{\s*ptyManager\.clearStopping\(id\);\s*return \{ ok: false/);
  assert.ok(at('if (res.survivors.length) {') < at('ptyManager.release(id);'));
  assert.ok(at('ptyManager.release(id);') < at('control.resume(agentId);'));
  assert.ok(at('control.resume(agentId);') < at('teardownPty(id);'));
  assert.match(body, /if \(agentId\) \{ control\.resume\(agentId\); control\.clearSteers\(agentId\); \}/,
    'halt/pause AND queued steers go: a closing-time steer still waiting for a hook never reaches the respawn (t-524 addendum)');
  const pty = code('src/main/pty.ts');
  const rel = pty.slice(pty.indexOf('  release(id: string): void {'), pty.indexOf('  list(): Array<'));
  assert.doesNotMatch(rel, /\.kill\(|ensureKilled/, 'release sends no signal and arms no timer');
  assert.match(fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf8'), /agentForceStop: \(id: string\)[^\n]*=>\s*ipcRenderer\.invoke\('agent:forceStop', id\)/);
});
