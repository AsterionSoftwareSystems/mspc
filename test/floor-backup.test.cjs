'use strict';

/**
 * FLOOR BACKUP/RESTORE, STAGE 1 — THE ROSTER TRAVELS. (t-477; design by Jim)
 *
 * One auditable JSON. Export = a field-by-field whitelist; import = untrusted
 * input, merged into this floor as dormant (restorable) agents, never spawned.
 *
 * The six the card asks for, plus the gates:
 *   whitelist (presence AND absence) · secret rejection · THE TRAP (a hive with
 *   agents/<id>/.codex/auth.json never lands in a package) · cwd remap · round-trip
 *   merge · zero change when nothing is imported · size/schema/id/catalog gates.
 *
 * WHAT THIS DOES NOT PROVE: the Settings buttons and the remap table on screen
 * (stage 1 UI is its own commit), the native save/open dialogs (injected here), or
 * the restore flow actually spawning an imported agent (it is the existing
 * useRestoreTeam path, not re-driven). Skin/theme travel since stage 2 (floor-backup-e2).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const F = loadTs('src/shared/floorPackage.ts');
const MB = loadTs('src/main/floorBackup.ts');
const { codedText } = loadTs('src/shared/codedError.ts');
// t-590 S11: a refusal is a code now; `en` renders it through en.json, as main does before it answers.
const en = (e) => codedText(loadTs('src/main/i18n.ts').mainT, F.FLOOR_ERRORS_NS, e);

const CATS = { characters: new Set(['jim', 'pam', 'dwight', 'michael']), accents: new Set(['sky', 'mint', 'coral']) };
const src = (over = {}) => ({
  id: 'jim-1', name: 'Jim', character: 'jim', accent: 'sky', description: 'sales',
  project: 'paper', goal: 'close Q3', note: 'likes pranks', provider: 'claude', model: 'claude-fable-5',
  cwd: '/home/nico/work', account: 'cuenta-2',
  // runtime / machine / secret-ish fields a store record really carries — none may travel
  ptyId: 'pty-jim-1', status: 'working', action: 'bash npm test', progress: 42, command: 'claude-alt --x',
  worktreePath: '/home/nico/wt/jim', sessionId: 'sess-123', seedPrompt: 'You are…', lastPrompt: 'hi',
  recentAssistantText: 'done', contextTokens: 1234, tmuxTarget: 'x:1', terminalGeneration: 3,
  ...over
});
const build = (agents, extra = {}) => F.buildFloorPackage({
  agents, archived: [], godId: 'god', appVersion: '0.4.646', platform: 'linux',
  profiles: [{ id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/nico/.claude-alt' }], now: new Date(0), ...extra
});

test('whitelist: only the named fields travel — presence AND absence', () => {
  assert.deepEqual([...F.FLOOR_AGENT_FIELDS].sort(), ['accent', 'account', 'character', 'cwdHint', 'description', 'goal', 'id',
    'isAssistant', 'isGod', 'model', 'name', 'note', 'onHold', 'project', 'provider'].sort());
  const pkg = build([src()]);
  const a = pkg.floor.agents[0];
  assert.deepEqual(a, { id: 'jim-1', name: 'Jim', character: 'jim', accent: 'sky', description: 'sales', project: 'paper',
    goal: 'close Q3', note: 'likes pranks', provider: 'claude', model: 'claude-fable-5', cwdHint: '/home/nico/work',
    account: { id: 'cuenta-2', label: 'Cuenta 2' } });
  for (const k of Object.keys(a)) assert.ok(F.FLOOR_AGENT_FIELDS.includes(k), `${k} is not on the whitelist`);
  const text = JSON.stringify(pkg);
  for (const leak of ['pty-jim-1', 'sess-123', 'claude-alt', '/home/nico/wt', 'You are', '.claude-alt', 'configDir', 'working', 'bash npm test'])
    assert.ok(!text.includes(leak), `the package carries ${leak}`);
  assert.deepEqual(pkg.manifest, { format: 'msp-floor', schemaVersion: 1, appVersion: '0.4.646', createdAt: '1970-01-01T00:00:00.000Z',
    sourcePlatform: 'linux', sections: ['floor'], counts: { agents: 1, archived: 0 } });
  assert.deepEqual(F.findSecretShapes(pkg), [], 'our own export passes our own secret scan');
  // Built by whitelist, not by spreading: the source object is never spread.
  assert.doesNotMatch(read('src/shared/floorPackage.ts').replace(/\/\/.*$/gm, ''), /\.\.\.a\b|\.\.\.r\b|\.\.\.raw\b|Object\.assign/);
});

test('secret rejection: a package with a secret-shaped key or value is refused WHOLE', () => {
  const good = build([src()]);
  const variants = {
    token: (p) => { p.floor.agents[0].slackBotToken = 'x'; },
    apiKey: (p) => { p.groqApiKey = 'x'; },
    webhookSecret: (p) => { p.floor.webhookTriggers = [{ secret: 'x' }]; },
    sessionId: (p) => { p.floor.agents[0].sessionId = 'abc'; },
    configDir: (p) => { p.floor.agents[0].account.configDir = '/home/nico/.claude-alt'; },
    value: (p) => { p.floor.agents[0].note = 'my key is sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV'; },
    proto: (p) => { p.floor.agents[0] = JSON.parse('{"__proto__":{"polluted":1},"id":"a","name":"a","character":"jim","accent":"sky","description":""}'); }
  };
  for (const [name, mutate] of Object.entries(variants)) {
    const p = JSON.parse(JSON.stringify(good)); mutate(p);
    const r = F.parseFloorPackage(JSON.stringify(p), CATS);
    assert.equal(r.ok, false, `${name} was accepted`);
    assert.match(en(r.error), /REJECTED|secret/i, name);
  }
  assert.equal(({}).polluted, undefined, 'no prototype pollution');
  // main refuses to WRITE such a package too (defence in depth).
  assert.match(MB.checkPackageText(JSON.stringify({ ...good, x: { password: 'p' } })), /secret-shaped/);
  assert.equal(MB.checkPackageText(JSON.stringify(good)), null);
});

test('THE TRAP: a hive with agents/<id>/.codex/auth.json never lands in the package', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-floor-trap-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const MARK = 'TRAP-OAUTH-9f3c';
  fs.mkdirSync(path.join(home, 'hive', 'agents', 'jim-1', '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, 'hive', 'agents', 'jim-1', '.codex', 'auth.json'), JSON.stringify({ access_token: MARK }));
  fs.writeFileSync(path.join(home, 'hive', 'agents', 'jim-1', 'memory.md'), `memory ${MARK}`);
  const pkg = build([src({ cwd: path.join(home, 'hive', 'agents', 'jim-1') })]);
  // Through the real main save path, to a real file.
  const out = path.join(home, 'out.mdfloor.json');
  const handlers = {};
  MB.registerFloorBackupIpc({ ipcMain: { handle: (c, fn) => { handlers[c] = fn; } }, saveDialog: async () => out, openDialog: async () => out, cwdStatus: () => ({ valid: true, issue: null }) });
  assert.equal((await handlers['floor:saveFile']({}, JSON.stringify(pkg), 'x.mdfloor.json')).ok, true);
  const written = fs.readFileSync(out, 'utf8');
  assert.ok(written.includes('"jim-1"'), 'presence: the package really is about this agent');
  assert.ok(!written.includes(MARK), 'the token (or memory) inside the hive reached the package');
  // NTFS has no POSIX mode bits — a file written with mode 0600 does not come
  // back that way from fs.statSync on win32 (t-2154).
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(out).mode & 0o077, 0, 'written private (0600)');
  }
  // Neither module can read the hive: no directory walks, no fs in the package builder.
  assert.doesNotMatch(read('src/shared/floorPackage.ts'), /from 'fs'|from 'node:fs'|require\(/);
  const mainCode = read('src/main/floorBackup.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(mainCode, /readdir|harnessHome|agentDir|\bhive\./, 'code only — its comments may SAY "hive"');
});

test('import gates: size before parse, schema version, id as a folder name, catalogs', () => {
  const ok = JSON.stringify(build([src()]));
  assert.equal(F.parseFloorPackage(ok, CATS).ok, true);
  assert.match(en(F.parseFloorPackage(ok, CATS, 100).error), /at most 100/);
  const bump = (fn) => { const p = JSON.parse(ok); fn(p); return F.parseFloorPackage(JSON.stringify(p), CATS); };
  assert.match(en(bump((p) => { p.manifest.schemaVersion = 2; }).error), /Update the app/);
  assert.match(en(bump((p) => { delete p.manifest.format; }).error), /not a floor package/);
  for (const id of ['../../etc', 'a/b', '.hidden', '', 'x..y']) assert.match(en(bump((p) => { p.floor.agents[0].id = id; }).error), /safe folder name/, id);
  assert.match(en(bump((p) => { p.floor.agents[0].character = 'toby-evil'; }).error), /not in this app's cast/);
  assert.match(en(bump((p) => { p.floor.agents[0].accent = 'neon'; }).error), /not a known colour/);
  assert.match(en(bump((p) => { p.floor.agents[0].provider = 'rm -rf'; }).error), /not one this build knows/);
  assert.match(en(bump((p) => { p.floor.agents[0].account = { id: 'c', label: 'C', extra: 1 }; }).error), /exactly \{id, label\}/);
  assert.equal(F.parseFloorPackage('{not json', CATS).ok, false);
});

test('cwd remap: a folder that does not exist here stays unassigned (onHold) until one is picked', () => {
  const pkg = build([src({ id: 'a', cwd: '/exists' }), src({ id: 'b', cwd: '/home/nico/gone' }), src({ id: 'c', cwd: '/home/nico/gone2', provider: 'kimi' })]);
  const rows = F.planFloorMerge(pkg, {
    existingIds: new Set(), cwdValid: (p) => p === '/exists',
    engine: (prov) => (prov === 'kimi' ? { state: 'not-installable', installCommand: '' } : { state: 'installed' }),
    localAccountIds: new Set()
  });
  assert.deepEqual(rows.map((r) => [r.agent.id, r.cwdValid, r.engine]), [['a', true, 'installed'], ['b', false, 'installed'], ['c', false, 'not-installable']]);
  const noPick = F.applyFloorMerge(rows, {});
  assert.deepEqual(noPick.map((a) => [a.id, a.cwd, !!a.onHold]), [['a', '/exists', false], ['b', '', true], ['c', '', true]]);
  const picked = F.applyFloorMerge(rows, { b: '/Users/nico/work', c: '/Users/nico/x' });
  assert.deepEqual(picked.map((a) => [a.id, a.cwd, !!a.onHold]), [['a', '/exists', false], ['b', '/Users/nico/work', false], ['c', '/Users/nico/x', true]],
    'a picked folder assigns it; a not-installable engine keeps it onHold (never blocks the import)');
  assert.equal(rows[1].account, 'unknown', 'no local account with that id → imports on the default, and the table says so');
  // The remap reuses hive's own rule, and the restore flow says why an unassigned agent waits.
  assert.match(read('src/main/index.ts'), /cwdStatus: \(cwd\) => hive\.cwdStatus\(cwd\)/);
  assert.match(read('src/main/hive.ts'), /cwdStatus\(cwd: string \| undefined\)[\s\S]{0,80}?return this\.cwdValidity\(cwd\);/);
  // t-590: the words live in i18n now; the hook still says it (agentFlow.noFolderAssigned).
  assert.match(read('src/renderer/src/hooks/useRestoreTeam.ts'), /i18n\.t\('agentFlow\.noFolderAssigned', \{ name: a\.name \}\)/);
  assert.match(require('../src/renderer/src/i18n/locales/en.json').agentFlow.noFolderAssigned, /no folder assigned yet/);
});

test('round-trip merge: export → parse → plan → apply reproduces the portable fields; collisions and god are skipped', () => {
  const pkg = build([src({ id: 'god', name: 'Michael', character: 'michael', isGod: true }), src({ id: 'jim-1' }), src({ id: 'pam-1', name: 'Pam', character: 'pam', accent: 'mint', account: undefined, provider: 'codex' })]);
  const parsed = F.parseFloorPackage(JSON.stringify(pkg), CATS);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.pkg.floor.agents, pkg.floor.agents, 'parse(export) is lossless on the whitelist');
  const rows = F.planFloorMerge(parsed.pkg, { existingIds: new Set(['pam-1']), cwdValid: () => true, engine: () => ({ state: 'installed' }), localAccountIds: new Set(['cuenta-2']) });
  assert.deepEqual(rows.map((r) => [r.agent.id, r.action, r.skipReason ?? null]), [['god', 'skip', 'god'], ['jim-1', 'add', null], ['pam-1', 'skip', 'id-exists']]);
  const [jim] = F.applyFloorMerge(rows, {});
  assert.deepEqual(jim, { id: 'jim-1', name: 'Jim', character: 'jim', accent: 'sky', description: 'sales', project: 'paper', tmuxTarget: '',
    cwd: '/home/nico/work', goal: 'close Q3', note: 'likes pranks', status: 'idle', action: 'imported', progress: 0,
    provider: 'claude', model: 'claude-fable-5', account: 'cuenta-2' });
});

test('zero change: importing nothing changes nothing', () => {
  const empty = build([]);
  const parsed = F.parseFloorPackage(JSON.stringify(empty), CATS);
  assert.equal(parsed.ok, true);
  const rows = F.planFloorMerge(parsed.pkg, { existingIds: new Set(['x']), cwdValid: () => true, engine: () => ({ state: 'installed' }), localAccountIds: new Set() });
  assert.deepEqual(rows, []);
  assert.deepEqual(F.applyFloorMerge(rows, {}), []);
  // The store action writes nothing when nothing is new (no persist, no set).
  const store = read('src/renderer/src/store/store.ts');
  const action = store.slice(store.indexOf('  importRestorableAgents: (incoming) => {'), store.indexOf('  removeRestorableAgent: (id) =>'));
  assert.match(action, /if \(!fresh\.length\) return \[\];\s*const restorableAgents/);
  assert.match(action, /const taken = new Set\(\[\.\.\.s\.agents, \.\.\.s\.archivedAgents, \.\.\.s\.restorableAgents\]/, 'merge never touches an id already on this floor');
});

test('main: open refuses an oversize file BEFORE reading it; cwdCheck answers by the hive rule', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-floor-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const big = path.join(dir, 'big.json');
  fs.writeFileSync(big, 'x'.repeat(F.MAX_FLOOR_BYTES + 1));
  const handlers = {};
  MB.registerFloorBackupIpc({ ipcMain: { handle: (c, fn) => { handlers[c] = fn; } }, saveDialog: async () => null, openDialog: async () => big, cwdStatus: (p) => ({ valid: p === dir, issue: null }),
    registeredCwds: () => [dir, '/nope'] }); // t-540: cwdCheck answers only for folders main knows
  const r = await handlers['floor:openFile']({});
  assert.equal(r.ok, false); assert.match(r.error, /at most/);
  assert.equal(r.text, undefined);
  assert.deepEqual(await handlers['floor:cwdCheck']({}, [dir, '/nope', 7, '/etc']), { [dir]: true, '/nope': false }, 't-540: an unknown path gets no answer');
  assert.deepEqual(await handlers['floor:saveFile']({}, JSON.stringify(build([])), 'x.json'), { ok: false, cancelled: true });
});
