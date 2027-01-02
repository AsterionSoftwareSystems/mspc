'use strict';

/**
 * t-514: the small, non-destructive fixes from the performance audit
 * (hive/research/munder-difflin/t514-perf-audit-oscar.md), each pinned by
 * behaviour where it can be run in node, and each with a negative control.
 *
 *   F1  updateAgent: a patch that changes nothing notifies nobody. It used to
 *       notify 1000/1000 times, measured, and re-render every s.agents subscriber.
 *   F2  tasks.json: read-only callers (the renderer's IPC poll, the realtime floor
 *       watcher) get a parse cached on the file's change stamp; every mutator keeps
 *       a fresh parse; writeTasks drops the cache.
 *   F3  the Office floor's board poll skips while the floor is paused (Pro focus,
 *       IDE, hidden window) and catches up once on resume.
 *   F4  logTail reads only the tail of the append-only log, with exactly the old
 *       result, checked against the old algorithm.
 *
 * F7 (a readConfig cache) was MEASURED and not done: read+parse of the 3.9 KB
 * config is 65 µs, and stat + the copy callers need is 50 µs, so it saves 15 µs a
 * call for a stale-config risk.
 *
 * NOT PROVEN: F3 on a running Pixi floor (it is pinned in the source: the floor
 * needs a WebGL canvas), and the IPC through a real Electron main.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const tmp = (t, tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `md-t514-${tag}-`)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// ── F1 ───────────────────────────────────────────────────────────────────────

test('F1: an unchanged updateAgent patch notifies NOBODY and keeps the same agents array; a real change still lands', () => {
  const { useStore } = loadTs('src/renderer/src/store/store.ts');
  useStore.setState({ agents: [{ id: 'a1', name: 'A', status: 'working', action: 'x' }, { id: 'a2', name: 'B', status: 'idle' }] });
  const before = useStore.getState().agents;
  let notified = 0;
  const unsub = useStore.subscribe(() => { notified += 1; });
  // usePtyParser.ts's `updateAgent(agentId, { status: 'working', blockReason: undefined })`
  // patch, while the agent is already working.
  for (let i = 0; i < 1000; i++) useStore.getState().updateAgent('a1', { status: 'working', blockReason: undefined });
  useStore.getState().updateAgent('nobody', { status: 'idle' });
  assert.equal(notified, 0, 'nothing changed, so nobody is told');
  assert.equal(useStore.getState().agents, before, 'and the agents array is the same object');
  useStore.getState().updateAgent('a1', { status: 'idle' });
  assert.equal(notified, 1, 'a real change is still published');
  const after = useStore.getState().agents;
  assert.notEqual(after, before);
  assert.equal(after[0].status, 'idle');
  assert.equal(after[1], before[1], 'the untouched agent keeps its object');
  useStore.getState().updateAgent('a1', { status: 'idle', action: 'y' });
  assert.equal(notified, 2, 'one changed field among unchanged ones still lands');
  assert.equal(useStore.getState().agents[0].action, 'y');
  unsub();
});

// ── F4 ───────────────────────────────────────────────────────────────────────

const H = loadTs('src/main/hive.ts');
const oldTail = (p, n) => fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).slice(-n);

test('F4: readTailLines returns EXACTLY the whole-file result — any n, any window, unicode, blank and indented lines, partial boundaries', (t) => {
  const dir = tmp(t, 'tail');
  let seed = 7;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  const piece = ['{"ts":1,"kind":"message"}', 'ñandú 🐝 ok', '', '   indented', 'x'.repeat(90), '{"raw":"a\\nb"}', ' ', '日本語のログ'];
  let checked = 0;
  for (let f = 0; f < 60; f++) {
    const count = 1 + rnd(40);
    const lines = Array.from({ length: count }, () => piece[rnd(piece.length)] + (rnd(3) ? `-${rnd(1000)}` : ''));
    const text = (rnd(4) ? '' : '\n  ') + lines.join('\n') + (rnd(2) ? '\n' : '') + (rnd(5) ? '' : '\n\n');
    const p = path.join(dir, `log${f}.jsonl`);
    fs.writeFileSync(p, text);
    const total = oldTail(p, 100000).length;
    for (const n of [1, 2, 3, 7, total - 1, total, total + 5, 0, -2, 2.5]) {
      for (const win of [1, 2, 5, 17, 64, 4096]) {
        assert.deepEqual(H.readTailLines(p, n, win), oldTail(p, n), `file ${f}, n=${n}, window=${win}`);
        checked += 1;
      }
    }
  }
  assert.ok(checked > 3000);
});

test('F4: every window size, every n, on crafted files, including a window that starts EXACTLY on an indented or blank-ish line', (t) => {
  const dir = tmp(t, 'sweep');
  const files = ['a\n   b\nc\n', '\n\n  x\n y\n\tz', '🐝\n  ñ\n \nlast', 'one'];
  let checked = 0;
  files.forEach((text, f) => {
    const p = path.join(dir, `s${f}.jsonl`);
    fs.writeFileSync(p, text);
    const size = fs.statSync(p).size;
    const total = oldTail(p, 1000).length;
    for (let win = 1; win <= size + 1; win++) {
      for (let n = 1; n <= total + 1; n++) {
        assert.deepEqual(H.readTailLines(p, n, win), oldTail(p, n), `crafted ${f}, n=${n}, window=${win}`);
        checked += 1;
      }
    }
  });
  assert.ok(checked > 60);
});

test('F4: logTail goes through the tail reader, never a whole-file read of the log', () => {
  const hv = code('src/main/hive.ts');
  const lt = hv.slice(hv.indexOf('  logTail(n = 200): unknown[] {'), hv.indexOf('  private listMessages('));
  assert.match(lt, /const lines = readTailLines\(join\(root, 'log\.jsonl'\), n\);/);
  assert.doesNotMatch(lt, /readFileSync/, 'the old whole-file read is gone from logTail');
});

// ── F2 ───────────────────────────────────────────────────────────────────────

test('F2: readJsonCached parses once per change — the same object on a repeat, a fresh one after ANY rewrite, and after invalidate', (t) => {
  const dir = tmp(t, 'cache');
  const p = path.join(dir, 'tasks.json');
  const put = (obj, mtime) => { fs.writeFileSync(p, JSON.stringify(obj)); fs.utimesSync(p, mtime, mtime); };
  put({ tasks: [{ id: 'a' }] }, new Date(1_700_000_000_000));
  const a = H.readJsonCached(p, { tasks: [] });
  assert.equal(H.readJsonCached(p, { tasks: [] }), a, 'unchanged file: the cached object, no parse');
  put({ tasks: [{ id: 'b' }] }, new Date(1_700_000_005_000)); // SAME size, new mtime
  const b = H.readJsonCached(p, { tasks: [] });
  assert.notEqual(b, a);
  assert.equal(b.tasks[0].id, 'b', 'a same-size rewrite is seen');
  put({ tasks: [{ id: 'longer-id' }] }, new Date(1_700_000_005_000)); // same mtime, new size
  assert.equal(H.readJsonCached(p, { tasks: [] }).tasks[0].id, 'longer-id', 'a size change is seen');
  H.invalidateJsonCache(p);
  const c = H.readJsonCached(p, { tasks: [] });
  assert.equal(c.tasks[0].id, 'longer-id');
  fs.rmSync(p);
  assert.deepEqual(H.readJsonCached(p, { tasks: [] }), { tasks: [] }, 'a missing file is the fallback');
});

test('F2: only the named READ-ONLY-shaped callers get the shared ledger; every mutator keeps a fresh parse; writeTasks drops the cache', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /ipcMain\.handle\('hive:tasks', \(\) => hive\.tasksShared\(\)\);/);
  assert.match(idx, /tasks: \(\) => hive\.tasksShared\(\),/, 'the realtime floor watcher');
  // t-802 N2 (Jim's review): resolveTerminalWedgeAsk also reads it, to decide WHETHER there is a
  // wedge card to resolve — but the actual write always goes through patchTask, which re-reads
  // fresh (hive.tasks()) before writing, so a stale shared read here only ever delays noticing a
  // just-created card by one cache tick; it can never clobber one (same shape as the two below:
  // read cheap, write through the always-fresh mutator).
  // t-951: the early exit also lets through a card the per-agent book just re-armed, and
  // adoptableWedgeCard reads it once per agent (at its first wedge after the upgrade) to fold the
  // cards written before the book into one — the same shape: a cheap read deciding WHICH card, the
  // write through patchTask/addTask.
  assert.match(idx, /if \(!rearmed && !workerWake\.blockedState\(agentId\)\) return;\n  const ledger = hive\.tasksShared\(\)/, 'resolveTerminalWedgeAsk (t-802 N2)');
  assert.match(idx, /function adoptableWedgeCard\(agentId: string\): AdoptableCard \| null \{\n  const ledger = hive\.tasksShared\(\)/, 'adoptableWedgeCard (t-951)');
  // t-2159 F10b: runWorkerWakeBeat's who-is-assigned-doing pass is read-only too (no
  // writeTasks follows it) -- same shape as the four above, just a plain read with no
  // decision riding on staleness, so the mtime-cached reader is strictly a win here.
  assert.match(idx, /const assignedDoing = new Set<string>\(\);\n  try \{\n    const ledger = hive\.tasksShared\(\)/, 'runWorkerWakeBeat (t-2159 F10b)');
  assert.equal(idx.split('hive.tasksShared()').length - 1, 5, 'exactly the IPC poll, the floor watcher, resolveTerminalWedgeAsk\'s scan, adoptableWedgeCard and runWorkerWakeBeat');
  assert.ok(idx.split('hive.tasks()').length - 1 >= 6, 'the slack/webhook observers, appendTasks and the voice tools keep a fresh parse');
  const hv = code('src/main/hive.ts');
  // t-529 keeps this pin's INTENT (the ledger write is immediately followed by the
  // cache drop) and upgrades the write itself to the atomic helper; t-529b adds
  // the 0600 mode argument to that same call.
  assert.match(hv, /this\.atomicWriteJson\(path, \{ tasks: merged \}, \{ mode: 0o600 \}\);[^\n]*\n\s*invalidateJsonCache\(path\);/);
  assert.equal(hv.split('this.tasksShared()').length - 1, 0, 'no mutator inside HiveManager reads the shared copy');
});

// ── F3 ───────────────────────────────────────────────────────────────────────

test('F3: the Office floor board poll skips while the floor is paused, and catches up once on resume', () => {
  const src = code('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(src, /const taskBoardPoll = setInterval\(\(\) => \{ if \(!pausedRef\.current\) void pollTaskBoard\(\); \}, 5000\);/);
  assert.match(src, /\(app as any\)\.__pollTaskBoard = pollTaskBoard;/);
  const eff = src.slice(src.indexOf('pausedRef.current = paused;'), src.indexOf('}, [paused]);'));
  assert.match(eff, /if \(!paused\) void \(appRef\.current as any\)\?\.__pollTaskBoard\?\.\(\);/, 'one poll on resume');
  assert.match(src, /const paused = !!fullscreenAgentId \|\| ideOpen \|\| docHidden;/, 'paused still means Pro focus, the IDE, or a hidden window');
});
