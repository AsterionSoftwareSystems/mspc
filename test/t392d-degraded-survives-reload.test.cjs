'use strict';
/**
 * t-392d (Kelly's follow-up on t-392c): the degraded badge lived only in the renderer, fed by the live
 * hive:degraded events, so a renderer reload (or a second window) lost a still-degraded agent's badge.
 * Main now keeps that state (HiveManager): every hive:degraded records into it, and it is cleared where the
 * renderer clears it (the agent's first readable hook event) and when the agent is deleted. A renderer asks
 * for it on load (hive:degradedAgents).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// hooks.ts notifies through electron's Notification (off here); stubbed as in t392-unknown-degraded.
const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return true; } } }
};

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { HiveManager } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/main/hooks.ts');

/** A hive with two Claude agents (no spawn-time notice of their own), its emit and its hook server spied. */
async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t392d-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const emitted = [];
  const hive = new HiveManager(() => home, (ch, p) => { emitted.push([ch, p]); });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'claude', cwd: home });
  const sent = [];
  const server = new HookServer(hive, () => ({ send: (ch, p) => sent.push([ch, p]) }), () => ({ notifications: false }));
  const fire = (agent, payload = {}) => server.handle({ agent_id: agent, ...payload });
  const unknown = (agent) => fire(agent, { cwd: home }); // no hook_event_name: what a deaf bridge sends
  const readable = (agent) => fire(agent, { hook_event_name: 'UserPromptSubmit', session_id: 's1' });
  const degradedEmits = () => emitted.filter(([ch]) => ch === 'hive:degraded').map(([, p]) => p);
  const degradedSent = () => sent.filter(([ch]) => ch === 'hive:degraded').map(([, p]) => p);
  return { hive, server, home, unknown, readable, degradedEmits, degradedSent };
}
const ids = (hive) => hive.degradedAgents().map((n) => n.agentId).sort();
const PROXY = { agentId: 'jim-1', name: 'Jim', reason: 'proxy-bind', message: 'Jim is running degraded' };

test('a spawn-time notice (markDegraded) is kept in main AND still sent as hive:degraded', async (t) => {
  const f = await floor(t);
  assert.deepEqual(f.hive.degradedAgents(), [], 'nothing degraded after two clean spawns');
  f.hive.markDegraded(PROXY);
  assert.deepEqual(f.hive.degradedAgents(), [PROXY]);
  assert.deepEqual(f.degradedEmits(), [PROXY], 'the live event is unchanged');
});

test("the hook server's 'every event Unknown' notice is kept too, exactly as it was sent", async (t) => {
  const f = await floor(t);
  f.unknown('pam-1'); f.unknown('pam-1');
  assert.deepEqual(f.hive.degradedAgents(), [], 'two Unknown events are not a notice yet');
  f.unknown('pam-1');
  const [sent] = f.degradedSent();
  assert.equal(sent.reason, 'hook-payload-unknown');
  assert.deepEqual(f.hive.degradedAgents(), [sent], 'what a reloaded renderer loads is what the live event carried');
});

test('a readable hook event clears it (the renderer\'s own rule); a deaf one does not', async (t) => {
  const f = await floor(t);
  f.unknown('pam-1'); f.unknown('pam-1'); f.unknown('pam-1'); f.unknown('pam-1');
  assert.deepEqual(ids(f.hive), ['pam-1']);
  f.readable('pam-1');
  assert.deepEqual(ids(f.hive), []);
  f.hive.markDegraded(PROXY);
  f.readable('jim-1');
  assert.deepEqual(ids(f.hive), [], 'a spawn-time notice clears the same way');
});

test("per agent: one agent's readable events never clear another's notice", async (t) => {
  const f = await floor(t);
  f.hive.markDegraded(PROXY);
  f.readable('pam-1'); f.readable('pam-1');
  assert.deepEqual(ids(f.hive), ['jim-1']);
});

test('a deleted agent is forgotten: forgetAgent (the delete handler) and removeAgentRecord both clear it', async (t) => {
  const f = await floor(t);
  f.hive.markDegraded(PROXY);
  f.server.forgetAgent('jim-1');
  assert.deepEqual(ids(f.hive), []);
  f.hive.markDegraded({ ...PROXY, agentId: 'pam-1', name: 'Pam' });
  f.hive.removeAgentRecord('pam-1');
  assert.deepEqual(ids(f.hive), []);
});

test('a respawn alone does not clear it: only a readable event proves the bridge works again', async (t) => {
  const f = await floor(t);
  f.hive.markDegraded(PROXY);
  await f.hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: f.home });
  assert.deepEqual(ids(f.hive), ['jim-1']);
});

test('degradedAgents returns copies: a caller cannot edit what main keeps', async (t) => {
  const f = await floor(t);
  f.hive.markDegraded(PROXY);
  const [n] = f.hive.degradedAgents();
  n.message = 'edited';
  assert.equal(f.hive.degradedAgents()[0].message, PROXY.message);
});

test('the wiring: the query in main and preload, the renderer asks on load, the t-392c subscription untouched', () => {
  assert.match(read('src/main/index.ts'), /ipcMain\.handle\('hive:degradedAgents', \(\) => hive\.degradedAgents\(\)\);/);
  const preload = read('src/preload/index.ts');
  assert.match(preload, /hiveDegradedAgents: \(\): Promise<Array<\{ agentId: string; name\?: string; reason: string; message: string \}>> =>\n\s+ipcRenderer\.invoke\('hive:degradedAgents'\)/);
  const hive = read('src/renderer/src/hooks/useHive.ts');
  const at = hive.indexOf('window.cth.hiveDegradedAgents?.()');
  assert.ok(at > 0, 'useHive asks main on load');
  const load = hive.slice(at, hive.indexOf('}, []);', at));
  assert.ok(load.includes('degradedFromPayload(p)') && load.includes('updateAgent(d.agentId, { degraded: d.degraded })'));
  assert.doesNotMatch(load, /notifications/, 'the badge never depends on the notifications setting');
  const sub = hive.slice(hive.indexOf('window.cth.onHiveDegraded'), hive.indexOf('}, []);', hive.indexOf('window.cth.onHiveDegraded')));
  assert.doesNotMatch(sub, /hiveDegradedAgents/, 'the live subscription is its own effect, as t-392c left it');
});

test('every notice goes through the state: no bare hive:degraded emit left in hive.ts; hooks.ts records before it sends', () => {
  const h = read('src/main/hive.ts');
  assert.doesNotMatch(h, /this\.emit\?\.\('hive:degraded', \{/, 'no notice is emitted around the state');
  assert.equal((h.match(/this\.emit\?\.\('hive:degraded'/g) || []).length, 1, 'the one emit left is markDegraded\'s own');
  assert.match(h, /markDegraded\(n: DegradedNotice\): void \{\n\s+this\.recordDegraded\(n\);\n\s+this\.emit\?\.\('hive:degraded', n\);/);
  assert.equal((h.match(/this\.markDegraded\(\{ agentId: meta\.id/g) || []).length, 2, 'the Kimi-hooks and the proxy-bind notices');
  const k = read('src/main/hooks.ts');
  assert.ok(k.indexOf('this.hive.recordDegraded(notice)') > 0
    && k.indexOf('this.hive.recordDegraded(notice)') < k.indexOf("this.getWebContents()?.send('hive:degraded', notice)"));
});
