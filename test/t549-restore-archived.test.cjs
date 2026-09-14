'use strict';

/**
 * t-549 (god, from the t-545 trace): no UI path brought an ARCHIVED agent back. The
 * ARCHIVED list had only delete and an unlabeled × (a local hide), and voice "unarchive"
 * flipped the registry flag and put up a card with no folder and no terminal.
 * Now the ARCHIVED list's "restore" and voice run ONE path, restoreArchivedAgent:
 *   - spawnPty with the agent's ORIGINAL folder and command and `hive`, so main's
 *     spawnAgentCore → hive.ensureAgent writes archived:false and disconnected:false;
 *   - a folder that is gone (or none) spawns nothing and opens Recover ("change folder");
 *   - Recover puts a card on the floor for an agent that is not there yet;
 *   - the × still only hides, now labelled; delete is unchanged.
 *
 * NOT PROVEN: clicking the button in a real window, and a real PTY coming up.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const M = loadTs('src/renderer/src/components/restoreArchivedAgent.ts');

/** An archived card as the store keeps it (archiveAgent clears ptyId). */
const JIM = {
  id: 'jim-549', name: 'Jim', character: 'jim', accent: 'sky', description: 'reviewer', project: 'w',
  tmuxTarget: '', cwd: '/w/jim', command: 'claude --model opus', provider: 'claude', model: 'opus',
  account: 'acc-1', archived: true, ptyId: undefined, status: 'idle', action: 'archived', progress: 0
};

function deps(over = {}) {
  const spawned = [];
  const added = [];
  const d = {
    folderExists: async () => true,
    spawnPty: async (o) => { spawned.push(o); return { ok: true, seedPrompt: 'seed' }; },
    config: null,
    addAgent: (a) => added.push(a),
    ...over
  };
  return { d, spawned, added };
}

test('restore spawns the agent with its ORIGINAL folder and command, through hive (ensureAgent), and puts it on the floor', async () => {
  const { d, spawned, added } = deps();
  const r = await M.restoreArchivedAgent(JIM, d);
  assert.equal(r.ok, true);
  assert.equal(spawned.length, 1);
  const o = spawned[0];
  assert.equal(o.cwd, '/w/jim', 'its own folder');
  assert.equal(o.command, 'claude');
  assert.deepEqual(o.args, ['--model', 'opus'], 'its own command');
  assert.equal(o.id, 'pty-jim-549');
  assert.equal(o.resume, true);
  assert.equal(o.isolate, false);
  assert.equal(o.account, 'acc-1');
  assert.deepEqual({ id: o.hive.id, cwd: o.hive.cwd, provider: o.hive.provider }, { id: 'jim-549', cwd: '/w/jim', provider: 'claude' },
    'hive is passed, so main runs hive.ensureAgent (archived:false, disconnected:false)');
  assert.equal(added.length, 1);
  assert.equal(added[0].archived, false);
  assert.equal(added[0].ptyId, 'pty-jim-549');
  assert.equal(added[0].status, 'idle');
});

test('a folder that is gone, or none, spawns nothing: the caller opens Recover', async () => {
  const gone = deps({ folderExists: async () => false });
  assert.deepEqual(await M.restoreArchivedAgent(JIM, gone.d), { ok: false, folderMissing: true });
  assert.equal(gone.spawned.length, 0);
  const none = deps();
  assert.deepEqual(await M.restoreArchivedAgent({ ...JIM, cwd: undefined }, none.d), { ok: false, folderMissing: true });
  assert.equal(none.spawned.length, 0);
  // not answered (a folder main does not know): try the spawn, main's own check decides
  const unknown = deps({ folderExists: async () => undefined });
  assert.equal((await M.restoreArchivedAgent(JIM, unknown.d)).ok, true);
});

test('no saved command and no config: a clear error, nothing spawned; a failed spawn adds nothing', async () => {
  const bare = deps();
  // t-590: the error is i18n now, and the renderer i18n starts in the OS language (Node 22 has a
  // navigator), so compare with what the app says in whatever language it started in — never a literal.
  const noCommand = require('i18next').t('agentFlow.noSavedCommand');
  assert.ok(noCommand && noCommand !== 'agentFlow.noSavedCommand', 'the key resolves to real words');
  assert.deepEqual(await M.restoreArchivedAgent({ ...JIM, command: undefined }, bare.d), { ok: false, error: noCommand });
  assert.equal(bare.spawned.length, 0);
  const failing = deps({ spawnPty: async () => ({ ok: false, error: 'cwd does not exist' }) });
  assert.deepEqual(await M.restoreArchivedAgent(JIM, failing.d), { ok: false, error: 'cwd does not exist' });
  assert.equal(failing.added.length, 0);
});

test('the live wiring: a folder that is gone opens Recover (requestRecover) and spawns nothing; a live one restores', async (t) => {
  const spawned = [];
  global.window = { cth: {
    getConfig: async () => null,
    floorCwdCheck: async (ps) => ({ [ps[0]]: ps[0] !== '/gone' }),
    spawnPty: async (o) => { spawned.push(o); return { ok: true }; }
  } };
  t.after(() => { delete global.window; });
  const recover = [];
  const added = [];
  const r1 = await M.restoreArchivedLive({ ...JIM, cwd: '/gone' }, { addAgent: (a) => added.push(a), requestRecover: (a) => recover.push(a.id) });
  assert.equal(r1.ok, false);
  assert.deepEqual(recover, ['jim-549'], 'Recover opens for it, "change folder" preselected');
  assert.equal(spawned.length, 0);
  const r2 = await M.restoreArchivedLive(JIM, { addAgent: (a) => added.push(a), requestRecover: (a) => recover.push(a.id) });
  assert.equal(r2.ok, true);
  assert.equal(spawned.length, 1);
  assert.deepEqual(recover, ['jim-549']);
  assert.equal(added.length, 1);
});

test('main: ensureAgent (what a spawn with hive runs) clears archived AND disconnected', async (t) => {
  const { HiveManager } = loadTs('src/main/hive.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t549-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'jim-549', name: 'Jim', provider: 'claude', cwd: home });
  hive.setArchived('jim-549', true);
  hive.markDisconnected(['jim-549']);
  assert.equal(hive.registry().agents['jim-549'].archived, true);
  assert.equal(hive.registry().agents['jim-549'].disconnected, true);
  await hive.ensureAgent({ id: 'jim-549', name: 'Jim', provider: 'claude', cwd: home });
  assert.equal(hive.registry().agents['jim-549'].archived, false);
  assert.equal(hive.registry().agents['jim-549'].disconnected, false);
  assert.match(code('src/main/index.ts'), /if \(opts\.hive && hive\.enabled\(\)\) \{\s*try \{\s*const inj = await hive\.ensureAgent\(/);
});

test('the ARCHIVED list: restore runs the shared path; the × still only hides, now labelled; delete unchanged (pins)', () => {
  const cc = code('src/renderer/src/components/CommandCenterPanel.tsx');
  const at = cc.indexOf('function ArchivedSection()');
  const sec = cc.slice(at, cc.indexOf('\n}\n', at));
  assert.match(sec, /const r = await restoreArchivedLive\(a, \{ addAgent, requestRecover \}\);/);
  assert.match(sec, /onClick=\{\(\) => void restore\(a\)\} title=\{t\('commandCenter\.restoreArchivedTip'/);
  assert.ok(sec.includes('onClick={() => removeArchivedAgent(a.id)}'), 'the × keeps hiding only');
  assert.match(sec, /onClick=\{\(\) => removeArchivedAgent\(a\.id\)\}\s*title=\{t\('commandCenter\.archivedHideTip'/);
  assert.match(sec, /aria-label=\{t\('commandCenter\.archivedHideTip'/);
  assert.ok(sec.includes('onClick={() => setDeleting(a)}'), 'delete unchanged');
});

test('Recover puts an agent that is not on the floor on it; RecoverHost is mounted at the App root (pins)', () => {
  const rm = code('src/renderer/src/components/RecoverAgentModal.tsx');
  assert.match(rm, /if \(!useStore\.getState\(\)\.agents\.some\(\(x\) => x\.id === agent\.id\)\) \{\s*useStore\.getState\(\)\.addAgent\(\{/);
  assert.match(rm, /export function RecoverHost\(\)[\s\S]*?<RecoverAgentModal agent=\{agent\} onClose=\{\(\) => requestRecover\(null\)\} \/>/);
  assert.match(code('src/renderer/src/App.tsx'), /<RecoverHost \/>/);
});

test('voice "unarchive" takes the same path, never a bare flag flip (pins)', () => {
  const ra = code('src/main/realtimeActions.ts');
  const at = ra.indexOf('function execUnarchive(');
  const fn = ra.slice(at, ra.indexOf('\n}\n', at));
  assert.match(fn, /const res = deps\.restoreArchived\(r\.id\);/);
  assert.doesNotMatch(fn, /setArchived/);
  assert.match(code('src/main/index.ts'), /restoreArchived: \(id\) => \{[\s\S]*?wc\.send\('hive:restoreArchived', \{ id, name: rec\.name, provider: rec\.provider, cwd: rec\.cwd, role: rec\.role \}\)/);
  assert.match(code('src/preload/index.ts'), /onHiveRestoreArchived:[\s\S]*?ipcRenderer\.on\('hive:restoreArchived', listener\)/);
  assert.match(code('src/renderer/src/hooks/useHive.ts'), /window\.cth\.onHiveRestoreArchived\?\.\([\s\S]*?void restoreArchivedLive\(a, \{ addAgent: s\.addAgent, requestRecover: s\.requestRecover \}\);/);
});

test('i18n: the four labels exist in English and are translated in Spanish', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales/en.json'), 'utf8')).commandCenter;
  const es = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales/es-AR.json'), 'utf8')).commandCenter;
  for (const k of ['restoreArchived', 'restoreArchivedTip', 'restoreArchivedFailed', 'archivedHideTip']) {
    assert.equal(typeof en[k], 'string', k);
    assert.notEqual(es[k], en[k], `${k} is translated in es-AR`);
  }
  assert.match(en.archivedHideTip, /does not restore or delete/);
});
