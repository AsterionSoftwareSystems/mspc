'use strict';

/**
 * t-545 (Jim's t-542 investigation, options 1 + 4): at boot, before the renderer respawns
 * anything, no agent owns a PTY, and archiveOrphanedAgents ARCHIVED every non-god agent
 * (one "[migration] archived orphaned agent" line each), so every restart looked like the
 * agents were gone. The sweep now marks them DISCONNECTED:
 *   - none is archived; the guards hold (the breaker skips them; a broadcast skips them,
 *     so nothing bounces into god's inbox for a hookless one);
 *   - one summary log line; the team restore (ensureAgent) clears the mark;
 *   - an agent the user archived stays archived; god is never touched; nothing deleted.
 *
 * NOT PROVEN: a real app restart with real PTYs, and the renderer's auto-restore pass.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const { HiveManager } = loadTs('src/main/hive.ts');
const S = loadTs('src/main/disconnectSweep.ts');
const { selectBroadcastTargets } = loadTs('src/shared/broadcast.ts');

/** A real hive: god, a claude worker, a hookless ('custom') worker whose mail bounces to
 *  god when it cannot be handed over, and one agent the user archived on purpose. */
async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t545-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god', name: 'God', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'w1', name: 'W1', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'w2', name: 'W2', provider: 'custom', cwd: home });
  await hive.ensureAgent({ id: 'kept', name: 'Kept', provider: 'claude', cwd: home });
  hive.setArchived('kept', true);
  return { hive, home };
}

/** The boot sweep exactly as main wires it, with a PTY set standing in for ptyForAgent. */
function bootSweep(hive, live = new Set()) {
  const lines = [];
  const ids = S.sweepDisconnectedAtBoot({
    registry: () => hive.registry(),
    hasLivePty: (id) => live.has(id),
    markDisconnected: (x) => hive.markDisconnected(x),
    log: (l) => lines.push(l)
  });
  return { ids, lines };
}

test('after a boot with PTY-less agents none is archived, all are disconnected, with ONE summary line', async (t) => {
  const { hive } = await floor(t);
  const { ids, lines } = bootSweep(hive);
  const reg = hive.registry();
  assert.deepEqual([...ids].sort(), ['w1', 'w2']);
  for (const id of ['w1', 'w2']) {
    assert.equal(reg.agents[id].archived, false, `${id} is not archived`);
    assert.equal(reg.agents[id].disconnected, true, `${id} is disconnected`);
  }
  assert.deepEqual(lines, ['2 agents disconnected after restart; the team restore will reconnect those with an open terminal']);
  const ev = hive.logTail(100).filter((e) => e.kind === 'disconnect');
  assert.equal(ev.length, 1, 'one log event for the whole set');
  assert.deepEqual([...ev[0].agentIds].sort(), ['w1', 'w2']);
  assert.deepEqual(hive.logTail(100).filter((e) => e.kind === 'archive').map((e) => e.agentId), ['kept'], 'the sweep archived nothing');
});

test('god is never touched, the agent the user archived stays archived, a live one is left alone', async (t) => {
  const { hive } = await floor(t);
  bootSweep(hive, new Set(['w1']));
  const reg = hive.registry();
  assert.equal(reg.agents.god.archived, false);
  assert.notEqual(reg.agents.god.disconnected, true, 'god is never marked');
  assert.equal(reg.agents.kept.archived, true, 'still archived');
  assert.notEqual(reg.agents.kept.disconnected, true, 'the archive is not turned into a disconnect');
  assert.notEqual(reg.agents.w1.disconnected, true, 'a live PTY is genuinely active');
  assert.equal(reg.agents.w2.disconnected, true);
  assert.equal(Object.keys(reg.agents).length, 4, 'nothing deleted');
});

test('the guard holds: a broadcast skips disconnected agents, so nothing bounces into god\'s inbox; a reconnect restores delivery', async (t) => {
  const { hive, home } = await floor(t);
  bootSweep(hive);
  const godBefore = hive.inbox('god').length;
  hive.send({ to: 'broadcast', act: 'inform', subject: 's545-a', body: 'b' }, 'god');
  assert.equal(hive.inbox('god').length, godBefore, 'no bounce for the hookless disconnected w2');
  assert.equal(hive.inbox('w1').filter((m) => m.subject === 's545-a').length, 0, 'w1 got nothing while disconnected');
  // the team restore respawns them through ensureAgent, which clears the mark
  await hive.ensureAgent({ id: 'w1', name: 'W1', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'w2', name: 'W2', provider: 'custom', cwd: home });
  assert.equal(hive.registry().agents.w1.disconnected, false);
  assert.equal(hive.registry().agents.w2.disconnected, false);
  hive.send({ to: 'broadcast', act: 'inform', subject: 's545-b', body: 'b' }, 'god');
  assert.equal(hive.inbox('w1').filter((m) => m.subject === 's545-b').length, 1, 'a reconnected agent is reached again');
  assert.ok(hive.inbox('god').length > godBefore, 'and the instrument sees the hookless bounce once w2 is a target again');
});

test('selectBroadcastTargets skips a disconnected agent like an archived one', () => {
  assert.deepEqual(selectBroadcastTargets({ a: {}, b: { disconnected: true }, c: { archived: true }, god: {} }, 'god'), ['a']);
});

test('main: the boot runs the sweep (never setArchived) right before the closing-time settle; the breaker and the digest skip disconnected (pins)', () => {
  const idx = code('src/main/index.ts');
  assert.doesNotMatch(idx, /archiveOrphanedAgents/);
  const at = idx.indexOf('function disconnectOrphanedAgents');
  assert.ok(at > 0);
  const fn = idx.slice(at, idx.indexOf('\n}\n', at));
  assert.match(fn, /sweepDisconnectedAtBoot\(\{/);
  assert.match(fn, /markDisconnected: \(ids\) => hive\.markDisconnected\(ids\)/);
  assert.doesNotMatch(fn, /setArchived/);
  assert.match(idx, /disconnectOrphanedAgents\(\);[^\n]*\n\s*try \{ const told = closingTime\.settleAfterRestart\(\);/);
  const bAt = idx.indexOf('function runBreakerBeat');
  assert.match(idx.slice(bAt, bAt + 600), /if \(a\.archived \|\| a\.disconnected\) continue;/);
  assert.match(idx, /\.filter\(\(\[id, a\]\) => !a\.archived && !a\.disconnected && id !== reg\.godId\);/);
  assert.match(code('src/main/closingTime.ts'), /if \(!a \|\| notified\.has\(id\)\) continue;/, 't-545 fix: the settle tells disconnected agents (t545b)');
});

test('the voice directory carries the state and says it (the minimal UI, pins)', () => {
  assert.match(code('src/main/index.ts'), /archived: !!a\.archived,\s*disconnected: !!a\.disconnected,/);
  assert.match(code('src/renderer/src/realtime/tools.ts'), /: e\.disconnected\s*\? 'disconnected since the restart/);
});
