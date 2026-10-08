'use strict';

/**
 * t-554 (god, restart #31): stopping the app's systemd scope SIGTERMs the claude PTYs and
 * main at the same instant. teardownPty archived the agent of every PTY that exited, and
 * only teardownAndQuit's killAll() (which unhooks the exit handler) protected a quit, so a
 * PTY exit processed before main's signal handler ran archived god and Jim like closed
 * tabs. Now a NATURAL exit goes through quitGuard: while the app is closing (or if it turns
 * out to be closing within a short grace) the agent is marked disconnected (t-545), never
 * archived; with the app alive it is archived as before. Deliberate kills are unchanged.
 *
 * NOT PROVEN: a real scope stop racing real PTYs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const Q = loadTs('src/main/quitGuard.ts');

function guard() {
  const timers = [];
  const g = Q.createQuitGuard((fn, ms) => timers.push({ fn, ms }));
  const archived = [];
  const disconnected = [];
  const act = { archive: (a) => archived.push(a), disconnect: (a) => disconnected.push(a) };
  return { g, timers, archived, disconnected, act, runTimers: () => timers.splice(0).forEach((t) => t.fn()) };
}

test('an exit with the app alive is archived, as today (after the short grace)', () => {
  const f = guard();
  f.g.onNaturalExit('jim', f.act);
  assert.deepEqual(f.archived, [], 'not before the grace');
  assert.equal(f.timers.length, 1);
  assert.ok(f.timers[0].ms > 0 && f.timers[0].ms <= 3000, `a short grace (${f.timers[0].ms} ms)`);
  f.runTimers();
  assert.deepEqual(f.archived, ['jim']);
  assert.deepEqual(f.disconnected, []);
});

test('an exit while the app is closing is marked disconnected, never archived', () => {
  const f = guard();
  f.g.markClosing();
  f.g.onNaturalExit('god', f.act);
  f.g.onNaturalExit('jim', f.act);
  f.runTimers();
  assert.deepEqual(f.disconnected, ['god', 'jim']);
  assert.deepEqual(f.archived, []);
});

test('the SIGTERM race: the exit is processed BEFORE main marks closing → still not archived', () => {
  const f = guard();
  f.g.onNaturalExit('god', f.act); // the PTY died of the shared SIGTERM first
  f.g.markClosing(); // then main's signal handler ran teardownAndQuit
  f.runTimers();
  assert.deepEqual(f.disconnected, ['god']);
  assert.deepEqual(f.archived, []);
});

test('on a real hive: disconnected keeps the agent unarchived; alive archives it', async (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t554-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  for (const id of ['god', 'jim', 'pam']) await hive.ensureAgent({ id, name: id, provider: 'claude', cwd: home, isGod: id === 'god' });
  const act = { archive: (a) => hive.setArchived(a, true), disconnect: (a) => hive.markDisconnected([a]) };
  const timers = [];
  const g = Q.createQuitGuard((fn) => timers.push(fn));
  g.onNaturalExit('pam', act); // app alive
  timers.splice(0).forEach((fn) => fn());
  g.markClosing();
  g.onNaturalExit('god', act);
  g.onNaturalExit('jim', act);
  const reg = hive.registry().agents;
  assert.equal(reg.pam.archived, true, 'a real death with the app alive: archived as today');
  for (const id of ['god', 'jim']) {
    assert.equal(reg[id].archived, false, `${id} is not archived`);
    assert.equal(reg[id].disconnected, true, `${id} is disconnected (t-545), so the boot restores it`);
  }
});

test('main: teardownAndQuit marks closing first; only the natural-exit path asks quitGuard; kills archive at once (pins)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /function teardownAndQuit\(\): void \{\s*allowQuit = true;\s*quitGuard\.markClosing\(\);/);
  assert.match(idx, /teardownPty\(id, \{ naturalExit: true, exitCode, exitOutput: ptyManager\.exitTail\(id\) \?\? '' \}\);[^\n]*\n\}\);\n/, 'the exit handler (t-2016: it also hands the teardown the exit code and the dead PTY\'s tail)');
  assert.equal(idx.split('naturalExit: true').length - 1, 1, 'only the exit handler');
  const at = idx.indexOf('function teardownPty(');
  const fn = idx.slice(at, idx.indexOf('\n}\n', at));
  assert.match(fn, /if \(opts\.naturalExit\) \{\s*quitGuard\.onNaturalExit\(agentId, \{/);
  assert.match(fn, /disconnect: \(a\) => \{ try \{ hive\.markDisconnected\(\[a\]\); \}/);
  assert.match(fn, /\} else \{\s*try \{ hive\.setArchived\(agentId, true\); \}/, 'a deliberate kill archives at once');
  assert.match(code('src/main/quitGuard.ts'), /setTimeout\(fn, ms\)\.unref\?\.\(\)/, 'the grace never keeps a quitting app alive');
});
