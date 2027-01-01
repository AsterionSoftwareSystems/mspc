'use strict';
/**
 * t-529c (Stanley's two open points on t-529).
 *  (a) An UNRESTORED tasks.json corruption tripped by a READER (the renderer's 5 s poll) used
 *      to let the next write start a fresh ledger in silence. Now the first write that starts a
 *      fresh ledger after an unrestored corruption logs tasks-write-fresh-after-corruption with
 *      the aside(s). Not a sticky refusal, on purpose: the bytes are unparseable and HEAD has no
 *      good copy, so refusing every later write recovers nothing (they are already in the aside)
 *      and would stop the floor until a human steps in. The writer-first path (Jim's test) keeps
 *      its one refusal; both paths now leave the same record.
 *  (e) A config.json that parses but fails migration keeps its bytes (0600 aside) when a save
 *      replaces it. No JSON value reaches that path today (migrateTriggersV1 swallows its own
 *      errors, the rest only spreads and filters), so the test injects the failure through the
 *      shared './fs' module (expandTilde), which config.ts calls at run time.
 * Synthetic fixtures only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 't529c-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const cfgDir = path.join(base, 'userData'); fs.mkdirSync(cfgDir);
process.env.CTH_TEST_CONFIG_DIR = cfgDir;
const FS = loadTs('src/main/fs.ts');
const CONFIG = loadTs('src/main/config.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const card = (id) => ({ id, title: id, status: 'todo', createdAt: '2026-09-12T00:00:00.000Z' });
const logOf = (root) => (fs.existsSync(path.join(root, 'log.jsonl')) ? fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8') : '');
const events = (root, kind) => logOf(root).split('\n').filter((l) => l.includes(`"${kind}"`)).map((l) => JSON.parse(l));

/** A hive whose tasks.json is corrupt BEFORE git exists, so HEAD can never restore it. */
function brokenHive() {
  const home = fs.mkdtempSync(path.join(base, 'home-'));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'tasks.json'), '{"tasks":[{"id":"t-lost"', 'utf8');
  return { root, mgr: new HiveManager(() => home) };
}

test('(a) reader first: the renderer poll trips the protocol, and the first fresh write says so, naming the aside', () => {
  const { root, mgr } = brokenHive();
  mgr.tasksShared();                                   // the 5 s poll gets there first
  const aside = fs.readdirSync(root).find((f) => f.startsWith('tasks.json.corrupt-'));
  assert.ok(aside, 'the corrupt bytes went aside');
  mgr.writeTasks([card('t-new')]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'tasks.json'), 'utf8')).tasks.map((c) => c.id), ['t-new'], 'the floor keeps working');
  const ev = events(root, 'tasks-write-fresh-after-corruption');
  assert.equal(ev.length, 1, 'one record of the restart');
  assert.ok(ev[0].asides.some((a) => a.endsWith(aside)), 'the record names the aside');
  assert.ok(!fs.existsSync(path.join(root, 'tasks.json.unresolved')), 'the marker is cleared');
  mgr.writeTasks([card('t-new'), card('t-2')]);
  assert.equal(events(root, 'tasks-write-fresh-after-corruption').length, 1, 'only the first fresh write reports');
});
test('(a) writer first (Jim\'s shape): one refusal, then the fresh write reports the same way', () => {
  const { root, mgr } = brokenHive();
  mgr.writeTasks([card('t-new')]);
  // t-761: the corrupt bytes are copied aside and LEFT in place (a reader must not take a path it
  // cannot replace). One refusal, and the bytes untouched, is what this test is really about.
  assert.equal(events(root, 'tasks-write-refused').length, 1);
  assert.ok(fs.readdirSync(root).some((f) => f.startsWith('tasks.json.corrupt-')), 'the bytes are safe aside');
  mgr.writeTasks([card('t-new')]);
  assert.equal(events(root, 'tasks-write-fresh-after-corruption').length, 1);
});
test('(a) a human restores tasks.json before the next write: no restart record, and the marker is cleared', () => {
  const { root, mgr } = brokenHive();
  mgr.tasksShared();
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [card('t-lost')] }));
  mgr.writeTasks([card('t-lost'), card('t-new')]);
  assert.equal(events(root, 'tasks-write-fresh-after-corruption').length, 0);
  assert.ok(!fs.existsSync(path.join(root, 'tasks.json.unresolved')));
});
test('(a) negative control: without the marker (the pre-t-529c state) the same restart leaves no record at all', () => {
  const { root, mgr } = brokenHive();
  mgr.tasksShared();
  fs.rmSync(path.join(root, 'tasks.json.unresolved'), { force: true });   // what the old code never kept
  mgr.writeTasks([card('t-new')]);
  assert.equal(events(root, 'tasks-write-fresh-after-corruption').length, 0, 'silent: exactly what t-529c closes');
  assert.equal(events(root, 'tasks-write-refused').length, 0, 'and no refusal either on the reader-first path');
});

const cfgPath = path.join(cfgDir, 'config.json');
function withUnmigratable(t) {
  const real = FS.expandTilde;
  FS.expandTilde = () => { throw new Error('injected migration failure'); };
  t.after(() => { FS.expandTilde = real; });
}
function freshCfg() { for (const f of fs.readdirSync(cfgDir)) fs.rmSync(path.join(cfgDir, f), { force: true }); }
const VALID = JSON.stringify({ triggersMigratedV1: true, harnessHome: '/srv/synthetic-home', slackSigningSecret: 'synthetic-secret-e' });

test('(e) a config that parses but cannot be migrated keeps its bytes (0600 aside) when a save replaces it', (t) => {
  freshCfg(); fs.writeFileSync(cfgPath, VALID);
  withUnmigratable(t);
  const served = CONFIG.readConfig();
  assert.equal(served.slackSigningSecret, undefined, 'the run is on defaults');
  CONFIG.writeConfig({ analyticsEnabled: false });
  const asides = fs.readdirSync(cfgDir).filter((f) => f.startsWith('config.json.unmigrated-'));
  assert.equal(asides.length, 1);
  assert.equal(fs.readFileSync(path.join(cfgDir, asides[0]), 'utf8'), VALID, 'the original bytes, untouched');
  // NTFS has no POSIX mode bits (t-2154).
  if (process.platform !== 'win32') {
    assert.equal((fs.statSync(path.join(cfgDir, asides[0])).mode & 0o777).toString(8), '600');
  }
  assert.equal(JSON.parse(fs.readFileSync(cfgPath, 'utf8')).analyticsEnabled, false, 'the save itself landed');
});
test('(e) reading an unmigratable config many times makes no aside; only a save does', (t) => {
  freshCfg(); fs.writeFileSync(cfgPath, VALID);
  withUnmigratable(t);
  for (let i = 0; i < 5; i++) CONFIG.readConfig();
  assert.equal(fs.readdirSync(cfgDir).filter((f) => f.startsWith('config.json.unmigrated-')).length, 0);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), VALID, 'reads never touch the file');
});
test('(e) a healthy config: a save makes no unmigrated aside', () => {
  freshCfg(); fs.writeFileSync(cfgPath, VALID);
  CONFIG.readConfig();
  CONFIG.writeConfig({ analyticsEnabled: false });
  assert.equal(fs.readdirSync(cfgDir).filter((f) => f.startsWith('config.json.unmigrated-')).length, 0);
});
test('(e) negative control: without the guard (the pre-t-529c persist), that save destroys the only copy of the secret', (t) => {
  freshCfg(); fs.writeFileSync(cfgPath, VALID);
  withUnmigratable(t);
  const current = CONFIG.readConfig();                 // defaults, as served
  fs.writeFileSync(cfgPath, JSON.stringify({ ...current, analyticsEnabled: false }, null, 2));  // the old direct replace
  assert.ok(!fs.readdirSync(cfgDir).some((f) => fs.readFileSync(path.join(cfgDir, f), 'utf8').includes('synthetic-secret-e')), 'gone');
});
