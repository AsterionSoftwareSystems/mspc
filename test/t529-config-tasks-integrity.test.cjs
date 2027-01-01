'use strict';

// t-529 (W1+W2 of t523-integrity-audit-jim.md): config.json and tasks.json must
// never reset silently.
//
//   W1 config.json — atomic write (tmp+rename, the roster's pattern) and, on a
//   file that EXISTS but does not parse, a move-aside to config.json.corrupt-<ts>
//   (0600) instead of the old silent return of DEFAULTS that the next save then
//   cemented over the corrupt file.
//
//   W2 tasks.json — atomicWriteJson instead of the plain write, and 'corrupt'
//   told apart from 'missing': corrupt goes aside and is restored from
//   `git show HEAD:tasks.json`; unrestorable refuses the write. The old code
//   merged against silently-empty and committed the shrunken ledger.
//
// Each failure path has a NEGATIVE CONTROL reproducing the pre-t-529 pattern
// verbatim on the same fixture, proving that pattern loses the data — so if the
// guards regress to it, the loss the controls demonstrate is what returns.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't529-'));
const asideOf = (dir, base) =>
  fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.corrupt-`)).map((f) => path.join(dir, f));

// ─── W1: config.json ─────────────────────────────────────────────────────────
// configPath() honors CTH_TEST_CONFIG_DIR (the module's test seam), read at
// call time — so one loaded module serves every test, each in its own dir.
const CONFIG = loadTs('src/main/config.ts');

function inConfigDir(fn) {
  const dir = tmpDir();
  const prev = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try { return fn(dir, path.join(dir, 'config.json')); }
  finally {
    if (prev === undefined) delete process.env.CTH_TEST_CONFIG_DIR;
    else process.env.CTH_TEST_CONFIG_DIR = prev;
  }
}

/** t-2085 (#1): the ledger now also keeps `tasks.json.last-good`, written by the app's own writer
 *  and PREFERRED over HEAD and the asides (a git sweep can commit the damage into HEAD; that copy
 *  cannot be reached by another writer's serializer). Every case in this file is about HEAD and the
 *  asides, so each one drops that newer copy first and keeps staging exactly the state it was
 *  written for. last-good has its own coverage in t2085-ledger-hardening.test.cjs. */
const dropLastGood = (root) => fs.rmSync(path.join(root, 'tasks.json.last-good'), { force: true });

test('W1: writeConfig lands atomically and leaves no tmp behind', () => {
  inConfigDir((dir, p) => {
    CONFIG.writeConfig({ analyticsEnabled: false });
    const onDisk = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(onDisk.analyticsEnabled, false);
    assert.ok(!fs.existsSync(`${p}.tmp`), 'no tmp file left behind');
  });
});

test('W1: a stale partial tmp from a crashed write never reaches config.json', () => {
  inConfigDir((dir, p) => {
    fs.writeFileSync(p, JSON.stringify({ analyticsEnabled: true }), 'utf8');
    fs.writeFileSync(`${p}.tmp`, '{"analyticsEn', 'utf8'); // the crash's leftovers
    CONFIG.writeConfig({ freeflowEnabled: false });
    const onDisk = JSON.parse(fs.readFileSync(p, 'utf8')); // parses — never truncated
    assert.equal(onDisk.freeflowEnabled, false);
    assert.ok(!fs.existsSync(`${p}.tmp`), 'the stale tmp was consumed by the rename');
  });
});

test('W1: corrupt config.json is moved aside (0600) and readConfig returns defaults', () => {
  inConfigDir((dir, p) => {
    fs.writeFileSync(p, '{"slackBotToken":"synthetic-not-a-real-secret', 'utf8'); // truncated
    const cfg = CONFIG.readConfig();
    assert.equal(typeof cfg, 'object');
    assert.ok(!fs.existsSync(p), 'the corrupt file no longer sits at the live path');
    const asides = asideOf(dir, 'config.json');
    assert.equal(asides.length, 1, 'exactly one aside');
    assert.equal(fs.readFileSync(asides[0], 'utf8'), '{"slackBotToken":"synthetic-not-a-real-secret',
      'the corrupt bytes survive, byte for byte');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(asides[0]).mode & 0o777, 0o600, 'aside is 0600');
    }
  });
});

test('W1: valid JSON that is not an object counts as corrupt too', () => {
  inConfigDir((dir, p) => {
    fs.writeFileSync(p, '"just a string"', 'utf8');
    CONFIG.readConfig();
    assert.ok(!fs.existsSync(p));
    assert.equal(asideOf(dir, 'config.json').length, 1);
  });
});

test('W1: writeConfig over a corrupt file preserves the corrupt bytes in an aside', () => {
  inConfigDir((dir, p) => {
    const corrupt = '{"webhookSecret":"synthetic-value-tr';
    fs.writeFileSync(p, corrupt, 'utf8');
    CONFIG.writeConfig({ analyticsEnabled: false }); // internally reads (→ aside) then persists fresh
    const asides = asideOf(dir, 'config.json');
    assert.equal(asides.length, 1, 'the corrupt copy went aside, not into the void');
    assert.equal(fs.readFileSync(asides[0], 'utf8'), corrupt);
    const onDisk = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(onDisk.analyticsEnabled, false, 'the save itself landed, on a fresh file');
  });
});

test('W1 negative control: the pre-t-529 pattern destroys a corrupt config', () => {
  // Verbatim shape of the old code: readConfig's `catch { return DEFAULTS }`
  // followed by persistConfig's direct writeFileSync of {current+patch}.
  const dir = tmpDir();
  const p = path.join(dir, 'config.json');
  const corrupt = '{"slackSigningSecret":"synthetic-si';
  fs.writeFileSync(p, corrupt, 'utf8');
  let current;
  try { current = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { current = { /* DEFAULTS */ }; }
  fs.writeFileSync(p, JSON.stringify({ ...current, analyticsEnabled: false }, null, 2), 'utf8');
  assert.equal(asideOf(dir, 'config.json').length, 0, 'old code keeps no copy anywhere');
  assert.ok(!fs.readFileSync(p, 'utf8').includes('slackSigningSecret'),
    'the only copy of the secret is gone — this loss is what t-529 prevents');
});

test('W1 source pin: persistConfig writes via tmp+rename, not directly', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'config.ts'), 'utf8');
  assert.ok(!/writeFileSync\(p, JSON\.stringify\(next/.test(src),
    'the direct config write is gone');
  assert.ok(/renameSync\(tmp, p\)/.test(src), 'the atomic rename is present');
  assert.ok(/moveCorruptConfigAside/.test(src), 'the corrupt-aside protocol is present');
});

// ─── W2: tasks.json ──────────────────────────────────────────────────────────
const HIVE = loadTs('src/main/hive.ts');

/** A manager over a temp home. CTH_TEST_CONFIG_DIR stays pointed at a temp dir
 *  for the whole block: hive's scaffolding reads config, which must never touch
 *  Electron's app object under node:test. */
function makeHive() {
  const home = tmpDir();
  const cfgDir = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = cfgDir;
  const mgr = new HIVE.HiveManager(() => home);
  return { mgr, home, root: path.join(home, 'hive') };
}
const card = (id, title) => ({ id, title, status: 'todo', detail: '', createdAt: new Date().toISOString() });

test('W2: missing tasks.json is an empty ledger, and NOT treated as corruption', () => {
  const { mgr, root } = makeHive();
  const ledger = mgr.tasks();
  assert.deepEqual(ledger, { tasks: [] });
  assert.ok(!fs.existsSync(root) || asideOf(root, 'tasks.json').length === 0, 'no aside for a missing file');
});

test('W2: corrupt tasks.json is moved aside and restored from git HEAD', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-good', 'the surviving card')]); // seeds hive, writes, commits to HEAD
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  assert.ok(JSON.parse(fs.readFileSync(p, 'utf8')).tasks.length === 1, 'fixture sane');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-good","tit', 'utf8'); // the truncation a crash leaves

  const ledger = mgr.tasks(); // first reader trips the protocol
  assert.equal(ledger.tasks.length, 1, 'the ledger came back from HEAD');
  assert.equal(ledger.tasks[0].id, 't-good');
  // t-761 R2/H2b: a READ no longer writes the path — replacing it would detach the fd of a writer that
  // is merely paused, so their finished ledger would land in an aside and be served no more. The ledger
  // is served from memory and the bytes stay exactly where they are; a deliberate WRITE heals the file.
  assert.ok(fs.readFileSync(p, 'utf8').startsWith('{"tasks":[{"id":"t-good","tit'), 'the live bytes are untouched');
  const asides = asideOf(root, 'tasks.json');
  assert.equal(asides.length, 1, 'the corrupt bytes went aside');
  assert.ok(fs.readFileSync(asides[0], 'utf8').startsWith('{"tasks":[{"id":"t-good","tit'));
  // The shared cache must serve what the read recovered, NOT a silent empty — asserted before the heal
  // write below, because that write legitimately changes the ledger and would mask a stale-cache bug.
  assert.deepEqual(mgr.tasksShared(), ledger, 'the shared cache serves the restored ledger, not a stale one');
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.ok(log.includes('"tasks-corrupt"') && log.includes('"restored":"in-memory"'), 'the event is on the record, and says the recovery was served rather than written');
  // A deliberate WRITE is what heals the file, and it is based on the recovered ledger, not on empty.
  mgr.writeTasks([card('t-good', 'the surviving card')]);
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')).tasks[0].id, 't-good', 'and the next write heals the file');
});

test('W2: unrestorable corruption refuses the write instead of merging against empty', () => {
  const { mgr, root } = makeHive();
  // A hive whose HEAD has never held a parseable ledger: the corrupt file is
  // present BEFORE the first ensureHive, so the init commit snapshots it broken.
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'tasks.json'), '{"tasks":[{"id":"t-lost"', 'utf8');

  mgr.writeTasks([card('t-new', 'arrives during the corruption')]);

  const p = path.join(root, 'tasks.json');
  // t-761: the reader used to RENAME the corrupt ledger away, so this asserted its absence. A reader
  // that removes a path it cannot replace is the incident this card exists for (a paused writer's file
  // renamed out from under it), so the bytes are now COPIED aside and the path is left alone. The
  // property this test is about is unchanged and asserted here directly: nothing was written OVER the
  // corruption — the corrupt bytes are still exactly what is on disk.
  assert.equal(fs.readFileSync(p, 'utf8'), '{"tasks":[{"id":"t-lost"', 'nothing was written over the corruption');
  assert.equal(asideOf(root, 'tasks.json').length, 1, 'the corrupt bytes are aside');
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.ok(log.includes('"tasks-write-refused"'), 'the refusal is on the record');

  // The path is now free and the bytes are safe: the NEXT write legitimately
  // starts a fresh ledger, so the floor keeps working.
  mgr.writeTasks([card('t-new', 'arrives during the corruption')]);
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).tasks[0].id, 't-new');
});

test('W2: writeTasks leaves no tmp files behind (atomic write)', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1', 'one')]);
  const leftovers = fs.readdirSync(root).filter((f) => f.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});

test('W2 negative control: the pre-t-529 pattern commits the shrunken ledger', () => {
  // Verbatim shape of the old code: readJson's shared `catch { return fallback }`
  // then merge-and-plain-write. On a corrupt fixture holding one card, the
  // "merge" runs against nothing and the surviving file holds only the new card.
  const dir = tmpDir();
  const p = path.join(dir, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-lost","title":"was here"', 'utf8');
  let current;
  try { current = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { current = { tasks: [] }; }
  const merged = [...current.tasks, card('t-new', 'the only survivor')];
  fs.writeFileSync(p, JSON.stringify({ tasks: merged }, null, 2), 'utf8');
  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(after.tasks.length, 1, 'old code: t-lost is simply gone');
  assert.equal(after.tasks[0].id, 't-new');
  assert.equal(asideOf(dir, 'tasks.json').length, 0, 'old code: and no copy survives anywhere');
});

test('W2 source pin: writeTasks writes atomically and reads through the ledger guard', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'hive.ts'), 'utf8');
  const body = src.slice(src.indexOf('writeTasks(tasks: HiveTask[])'), src.indexOf('addTask(task: HiveTask)'));
  assert.ok(/this\.atomicWriteJson\(path, \{ tasks: merged \}, \{ mode: 0o600 \}\)/.test(body), 'atomic write in writeTasks (0600 since t-529b)');
  assert.ok(!/this\.writeJson\(path, \{ tasks: merged \}\)/.test(body), 'the plain write is gone');
  assert.ok(/readTasksLedger/.test(body), 'writeTasks reads through the corrupt/missing-aware reader');
  assert.ok(/git\(\['show', 'HEAD:tasks\.json'\]/.test(src), 'the git restore path exists');
});

// ─── t-529 review blockers (Stanley B1/B2): the two paths mutations slipped past ──

test('W2 (review B1): tasksShared as the FIRST reader of a corrupt ledger serves the restored one, never silent empty', () => {
  // The renderer's 5s poll reads through tasksShared, so it is almost always the
  // FIRST to meet the corruption. Stanley's M8 (tasksShared back on the silent
  // empty fallback) passed every earlier test; this one exists to catch it.
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-first', 'survives')]);
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-first"', 'utf8');
  const shared = mgr.tasksShared(); // FIRST reader — no tasks() call before it
  assert.equal(shared.tasks.length, 1, 'restored from HEAD, not the silent empty fallback');
  assert.equal(shared.tasks[0].id, 't-first');
  assert.equal(asideOf(root, 'tasks.json').length, 1, 'the corrupt bytes went aside');
  // t-761 R3: a READ never replaces the live path (that is what detaches a paused writer's fd), so the
  // corrupt bytes are still exactly where they were and the recovery was served from memory. The file
  // is healed by the next deliberate WRITE, which is asserted here so the property is not just absent.
  assert.equal(fs.readFileSync(p, 'utf8'), '{"tasks":[{"id":"t-first"', 'the live bytes are untouched by a read');
  mgr.writeTasks([card('t-second', 'arrives after')]);
  const healed = JSON.parse(fs.readFileSync(p, 'utf8')).tasks.map((t) => t.id);
  assert.deepEqual(healed, ['t-second'], 'the write heals the file (membership comes from the caller list)');
});

test('W1 (review B2): resetConfig over a corrupt config preserves the bytes in an aside', () => {
  // resetConfig is persistConfig's ONE caller that does not read first (writeConfig
  // and the rest go through readConfig, which already moves the file aside), so it
  // is the only path that exercises the guard INSIDE persistConfig. Stanley's M2
  // (guard removed) passed every earlier test; this one exists to catch it.
  inConfigDir((dir, p) => {
    const corrupt = '{"groqApiKey":"synthetic-not-a-real-key-g';
    fs.writeFileSync(p, corrupt, 'utf8');
    CONFIG.resetConfig();
    const asides = asideOf(dir, 'config.json');
    assert.equal(asides.length, 1, 'the persistConfig guard moved it aside');
    assert.equal(fs.readFileSync(asides[0], 'utf8'), corrupt, 'byte for byte');
    assert.ok(JSON.parse(fs.readFileSync(p, 'utf8')), 'the reset itself landed on a fresh file');
  });
});

test('B1 negative control: the pre-t-529 tasksShared serves silent empty and keeps no copy', () => {
  // Verbatim shape of the old path: readJsonCached(p, { tasks: [] }) — a parse
  // failure returns the fallback with no aside and no restore. Same fixture as
  // the B1 test above; the old reader loses the ledger from the renderer's view.
  const dir = tmpDir();
  const p = path.join(dir, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-first"', 'utf8');
  let served;
  try { served = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { served = { tasks: [] }; }
  assert.equal(served.tasks.length, 0, 'old code: the renderer poll sees an empty board');
  assert.equal(asideOf(dir, 'tasks.json').length, 0, 'old code: and no copy went aside');
  assert.ok(fs.readFileSync(p, 'utf8').startsWith('{"tasks":[{"id":"t-first"'),
    'the corruption still sits at the live path, one write away from being cemented');
});

test('B2 negative control: the pre-t-529 resetConfig destroys the corrupt bytes', () => {
  // Verbatim shape of the old path: resetConfig -> persistConfig({...DEFAULTS})
  // with NO read before it — a direct writeFileSync over whatever is on disk.
  const dir = tmpDir();
  const p = path.join(dir, 'config.json');
  const corrupt = '{"groqApiKey":"synthetic-not-a-real-key-g';
  fs.writeFileSync(p, corrupt, 'utf8');
  fs.writeFileSync(p, JSON.stringify({ /* DEFAULTS */ }, null, 2), 'utf8');
  assert.equal(asideOf(dir, 'config.json').length, 0, 'old code: no copy anywhere');
  assert.ok(!fs.readFileSync(p, 'utf8').includes('groqApiKey'),
    'old code: the only copy of the secret is gone — the loss B2 pins against');
});

// ─── t-529b: owner-only tmp writes (c) + random aside suffix (d) ─────────────

test('t-529b (c): a config save lands config.json owner-only (0600) even under a permissive umask',
  { skip: process.platform === 'win32' ? 'NTFS has no POSIX mode bits/umask (t-2154)' : false }, () => {
  const prevMask = process.umask(0o022); // the umask that would open the file without the mode arg
  try {
    inConfigDir((dir, p) => {
      CONFIG.writeConfig({ analyticsEnabled: false });
      assert.equal(fs.statSync(p).mode & 0o777, 0o600,
        'the tmp is created 0600 and rename carries that mode onto config.json');
      assert.ok(!fs.existsSync(`${p}.tmp`), 'no tmp left behind');
    });
  } finally { process.umask(prevMask); }
});

test('t-529b (c): writeTasks lands tasks.json owner-only (0600) even under a permissive umask',
  { skip: process.platform === 'win32' ? 'NTFS has no POSIX mode bits/umask (t-2154)' : false }, () => {
  const prevMask = process.umask(0o022);
  try {
    const { mgr, root } = makeHive();
    mgr.writeTasks([card('t-mode', 'mode probe')]);
    assert.equal(fs.statSync(path.join(root, 'tasks.json')).mode & 0o777, 0o600,
      'atomicWriteJson honored the 0600 mode the ledger write passes');
  } finally { process.umask(prevMask); }
});

test('(c) negative control: the pre-t-529b write shape leaves the secret-bearing file world-readable',
  { skip: process.platform === 'win32' ? 'NTFS has no POSIX mode bits/umask (t-2154)' : false }, () => {
  // Verbatim shape of the old write: writeFileSync(tmp, json, 'utf8') + rename.
  // The tmp is created at 0666 & ~umask and rename carries THAT onto the target,
  // so under the same 0o022 umask the file ends up group/world-readable.
  const prevMask = process.umask(0o022);
  try {
    const dir = tmpDir();
    const p = path.join(dir, 'config.json');
    const tmp = `${p}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ groqApiKey: 'synthetic-not-a-real-key' }, null, 2), 'utf8');
    fs.renameSync(tmp, p);
    assert.equal(fs.statSync(p).mode & 0o777, 0o644,
      'old code: the file holding the secret is readable by group and world');
  } finally { process.umask(prevMask); }
});

test('t-529b (d): two config corruptions in the same millisecond keep BOTH asides', () => {
  // The aside name embeds a millisecond timestamp; the random tail is what keeps
  // a same-ms second corruption from renaming onto the first aside. Freeze the
  // clock so both asides would collide without it.
  const realToISOString = Date.prototype.toISOString;
  Date.prototype.toISOString = function () { return '2026-09-12T00:00:00.000Z'; };
  try {
    inConfigDir((dir, p) => {
      fs.writeFileSync(p, '{"first-corruption', 'utf8');
      CONFIG.readConfig(); // → aside #1
      fs.writeFileSync(p, '{"second-corruption', 'utf8');
      CONFIG.readConfig(); // → aside #2, same frozen timestamp
      const asides = asideOf(dir, 'config.json');
      assert.equal(asides.length, 2, 'the random tail keeps same-ms asides apart');
      const bodies = asides.map((f) => fs.readFileSync(f, 'utf8')).sort();
      assert.deepEqual(bodies, ['{"first-corruption', '{"second-corruption'],
        'both corruptions kept their bytes');
    });
  } finally { Date.prototype.toISOString = realToISOString; }
});

test('t-529b (d): two tasks.json corruptions in the same millisecond keep BOTH asides', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-keep', 'seeded to HEAD')]); // real clock; commits to HEAD
  const p = path.join(root, 'tasks.json');
  const realToISOString = Date.prototype.toISOString;
  Date.prototype.toISOString = function () { return '2026-09-12T00:00:00.000Z'; };
  try {
    fs.writeFileSync(p, '{"tasks":[{"id":"one', 'utf8');
    mgr.tasks(); // aside #1, then restore from HEAD
    fs.writeFileSync(p, '{"tasks":[{"id":"two', 'utf8');
    mgr.tasks(); // aside #2, same frozen timestamp
    const asides = asideOf(root, 'tasks.json');
    assert.equal(asides.length, 2, 'the random tail keeps same-ms asides apart');
    const bodies = asides.map((f) => fs.readFileSync(f, 'utf8')).sort();
    assert.deepEqual(bodies, ['{"tasks":[{"id":"one', '{"tasks":[{"id":"two'],
      'both corruptions kept their bytes');
  } finally { Date.prototype.toISOString = realToISOString; }
});

test('(d) negative control: the pre-t-529b aside name clobbers the earlier aside in the same ms', () => {
  // Verbatim shape of the old naming — `${p}.corrupt-<ISO ts, : and . escaped>`
  // with no random tail. renameSync onto an existing name replaces it silently,
  // so the second same-ms corruption destroys the first one's only copy.
  const realToISOString = Date.prototype.toISOString;
  Date.prototype.toISOString = function () { return '2026-09-12T00:00:00.000Z'; };
  try {
    const dir = tmpDir();
    const p = path.join(dir, 'tasks.json');
    const asideName = () => `${p}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.writeFileSync(p, '{"tasks":[{"id":"one', 'utf8');
    fs.renameSync(p, asideName());
    fs.writeFileSync(p, '{"tasks":[{"id":"two', 'utf8');
    fs.renameSync(p, asideName());
    const asides = asideOf(dir, 'tasks.json');
    assert.equal(asides.length, 1, 'old code: one name, one survivor');
    assert.equal(fs.readFileSync(asides[0], 'utf8'), '{"tasks":[{"id":"two',
      "old code: the first corruption's only copy is gone");
  } finally { Date.prototype.toISOString = realToISOString; }
});

// git must exist for the restore test to mean anything; fail loudly if not.
test('fixture sanity: git is available to the suite', () => {
  const res = spawnSync('git', ['--version'], { encoding: 'utf8' });
  assert.equal(res.status, 0);
});
