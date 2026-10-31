'use strict';

/**
 * t-2085 — the five guards the t-2084 incident asked for (Jim's audit:
 * research/munder-difflin/t-2084-audit-jim.md; the incident itself:
 * research/munder-difflin/t-2084-incident-mojibake.md).
 *
 * What happened, on the Windows floor, 2026-10-28/29, MSPC 0.4.674: an agent edited
 * hive/tasks.json with PowerShell 5.1 and no explicit encoding. Every edit re-encoded the
 * accented characters one layer further (ñ -> Ã± -> ÃƒÂ± …) and the file grew from ~670 KB to
 * 1.17 GB in sixteen hours. Nothing in the app noticed, because mojibake is still valid UTF-8 and
 * valid JSON: it parsed, it was served, and the git sweep committed it. Then every read of the
 * oversize file took 19-106 s on the main thread, failed on V8's maximum string length, was never
 * cached, and served an EMPTY board — which the log labelled "someone is writing". The human, now
 * looking at a team with no cards and an owner.lock naming a pid they believed dead, pointed the
 * app at a new, empty folder.
 *
 * So the five guards here are one failure in five places, and each test below stages the real
 * shape rather than a mock of it:
 *   #2 a ledger past a size cap is NOT READ; last-good is served, writes are held, and a read
 *      error that is not ENOENT is reported as itself instead of as "someone is writing".
 *   #5 a shipped ledger editor (hive/bin/hive-tasks.cjs) + the protocol lines that point at it,
 *      so no agent has to bring its own serializer. This is the CAUSE.
 *   #3 a same-host lock is stale when the pid is alive but is demonstrably not the holder, or has
 *      not written a heartbeat in ten minutes.
 *   #1 a ledger that has been re-encoded is detected although it parses, and tasks.json.last-good
 *      is kept so the restore does not depend on a HEAD the sweep can poison.
 *   #4 the picker asks before it re-points the app at a folder that has never been a config, and
 *      every window title says which config it is showing.
 *
 * Source checks are labelled as such. Everything else runs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const HIVE = loadTs('src/main/hive.ts');
const LOCK = loadTs('src/main/hiveLock.ts');
const STARTUP = loadTs('src/shared/hiveAtStartup.ts');

const tmpDir = (p = 't2085-') => fs.mkdtempSync(path.join(os.tmpdir(), p));

function makeHive() {
  const home = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  const mgr = new HIVE.HiveManager(() => home);
  return { mgr, root: path.join(home, 'hive') };
}
const card = (id, extra = {}) => ({ id, title: `card ${id}`, status: 'todo', detail: '', createdAt: '2026-10-31T00:00:00.000Z', ...extra });
const ledgerPath = (root) => path.join(root, 'tasks.json');
const events = (root, kind) => {
  const p = path.join(root, 'log.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((e) => e && (!kind || e.kind === kind));
};
const withEnv = (name, value, fn) => {
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const before = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (had) process.env[name] = before; else delete process.env[name]; }
};
/** The incident's writer, exactly: read the UTF-8 BYTES as a single-byte codepage and write those
 *  characters back out as UTF-8. One call is one PowerShell edit. */
const reEncodeOnce = (text) => Buffer.from(text, 'utf8').toString('latin1');
/** A ledger that looks like a real floor's: Spanish titles, accents everywhere. */
const spanishLedger = (n = 40, status = 'todo') => ({
  tasks: Array.from({ length: n }, (_, i) => card(`t-${i}`, {
    status,
    title: `Diseño de la conexión número ${i}: autenticación, migración y más`,
    detail: 'Está pendiente la revisión del diseño — según la última reunión, falta la configuración.'
  }))
});

// ─── #2: a ledger too big to be a board is not read at all ──────────────────

test('#2 the cap: 32 MB by default, and the seam is what the tests move', () => {
  withEnv('CTH_TASKS_MAX_BYTES', undefined, () => {
    assert.equal(HIVE.tasksMaxBytes(), 32 * 1024 * 1024);
  });
  withEnv('CTH_TASKS_MAX_BYTES', '4096', () => assert.equal(HIVE.tasksMaxBytes(), 4096));
  // A junk or hostile value falls back to the default rather than disabling the guard.
  withEnv('CTH_TASKS_MAX_BYTES', '0', () => assert.equal(HIVE.tasksMaxBytes(), 32 * 1024 * 1024));
  withEnv('CTH_TASKS_MAX_BYTES', 'none', () => assert.equal(HIVE.tasksMaxBytes(), 32 * 1024 * 1024));
});

test('#2 a ledger past the cap is not read: last-good is served, the file is untouched, and the log says oversize', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);                       // a healthy board, and a last-good beside it
  const p = ledgerPath(root);
  const fat = JSON.stringify({ tasks: [card('t-fat', { detail: 'x'.repeat(20000) })] });
  fs.writeFileSync(p, fat, 'utf8');
  const before = fs.readFileSync(p, 'utf8');
  withEnv('CTH_TASKS_MAX_BYTES', '4096', () => {
    const served = mgr.tasks();
    assert.deepEqual(served.tasks.map((t) => t.id), ['t-real'], 'the board the app last wrote, not the fat one and not empty');
  });
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'a READ never takes the live bytes away (t-761s rule)');
  const over = events(root, 'tasks-oversize');
  assert.equal(over.length, 1);
  assert.equal(over[0].bytes, Buffer.byteLength(fat));
  assert.equal(over[0].max, 4096);
  assert.equal(over[0].from, 'last-good');
});

test('#2 the oversize line is one per FILE, not one per read — and a file that keeps growing says so again', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);
  const p = ledgerPath(root);
  withEnv('CTH_TASKS_MAX_BYTES', '4096', () => {
    fs.writeFileSync(p, JSON.stringify({ tasks: [card('a', { detail: 'x'.repeat(9000) })] }), 'utf8');
    mgr.tasks(); mgr.tasks(); mgr.tasks();
    assert.equal(events(root, 'tasks-oversize').length, 1, 'a 5 s poll must not mint a line per tick');
    fs.writeFileSync(p, JSON.stringify({ tasks: [card('a', { detail: 'x'.repeat(19000) })] }), 'utf8');
    mgr.tasks();
    assert.equal(events(root, 'tasks-oversize').length, 2, 'it grew: that is news');
  });
});

test('#2 a write against an oversize ledger is refused before anything reads the file whole', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);
  const p = ledgerPath(root);
  fs.writeFileSync(p, JSON.stringify({ tasks: [card('t-fat', { detail: 'x'.repeat(20000) })] }), 'utf8');
  const before = fs.readFileSync(p, 'utf8');
  withEnv('CTH_TASKS_MAX_BYTES', '4096', () => { mgr.writeTasks([card('t-new')]); });
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'the broken writers bytes are the only evidence there is');
  const refused = events(root, 'tasks-write-refused');
  assert.equal(refused.length, 1);
  assert.equal(refused[0].reason, 'oversize');
  assert.equal(events(root, 'tasks-corrupt').length, 0, 'nothing is quarantined and no aside is minted');
});

test('#2 readJsonCached declines a file over the cap it was given, and still serves one under it', () => {
  const dir = tmpDir();
  const p = path.join(dir, 'x.json');
  fs.writeFileSync(p, JSON.stringify({ a: 1, pad: 'y'.repeat(500) }), 'utf8');
  assert.equal(HIVE.readJsonCached(p, null, { maxBytes: 100 }), null);
  assert.equal(HIVE.readJsonCached(p, null, { maxBytes: 10000 }).a, 1);
  assert.equal(HIVE.readJsonCached(p, null).a, 1, 'no cap given, no cap applied');
});

test('#2 a read error that is not ENOENT is reported as itself, not as "someone is writing"', { skip: process.getuid && process.getuid() === 0 ? 'root can read anything' : false }, () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);
  const p = ledgerPath(root);
  fs.chmodSync(p, 0o000);
  try {
    const served = mgr.tasks();
    assert.deepEqual(served.tasks.map((t) => t.id), ['t-real'], 'served from last-good, not empty');
    const unreadable = events(root, 'tasks-unreadable');
    assert.equal(unreadable.length, 1);
    assert.equal(unreadable[0].reason, 'EACCES');
    assert.equal(unreadable[0].from, 'last-good');
    assert.equal(events(root, 'tasks-read-transient').length, 0, 'EACCES is not a writer making progress');
    mgr.writeTasks([card('t-new')]);
    assert.deepEqual(events(root, 'tasks-write-refused').map((e) => e.reason), ['unreadable']);
  } finally { fs.chmodSync(p, 0o600); }
});

// ─── #1: a ledger that parses can still be damage ───────────────────────────

test('#1 the detector: one PowerShell layer over a Spanish ledger is unmistakable, and the clean one is not flagged', () => {
  const clean = JSON.stringify(spanishLedger(), null, 2);
  const layer1 = reEncodeOnce(clean);
  const cleanStats = HIVE.mojibakeStats(clean);
  const layerStats = HIVE.mojibakeStats(layer1);
  assert.equal(cleanStats.pairs, 0, 'real prose does not contain UTF-8 lead/continuation pairs');
  assert.ok(cleanStats.clean > 200, `a Spanish ledger is full of clean accents (${cleanStats.clean})`);
  assert.ok(layerStats.pairs > 200, `one layer turns every one of them into a pair (${layerStats.pairs})`);
  assert.equal(layerStats.clean, 0, 'and leaves no clean ones behind');
  assert.equal(HIVE.looksReEncoded(clean), false);
  assert.equal(HIVE.looksReEncoded(layer1), true);
  assert.equal(HIVE.looksReEncoded(reEncodeOnce(layer1)), true, 'the second layer too — the incident ran six');
  assert.equal(JSON.parse(layer1).tasks.length, 40, 'the point of this card: it PARSES, so nothing before now looked');
});

test('#1 NEGATIVE CONTROL: a card that QUOTES mojibake is documentation, not damage', () => {
  // Every card about this incident contains these sequences, including the ones that fixed it.
  const quoting = spanishLedger();
  quoting.tasks[0].detail = 'El incidente: ñ -> Ã± -> ÃƒÂ± -> ÃƒÆ’Ã‚Â± (PowerShell 5.1 reencodea en cada edición). '
    + 'Se repitió unas once veces: 670 KB -> 1.17 GB. Más detalle en la nota del incidente.';
  const text = JSON.stringify(quoting, null, 2);
  const { pairs, clean } = HIVE.mojibakeStats(text);
  assert.ok(pairs > 0, `the quote really is there (${pairs} pairs)`);
  assert.ok(clean > pairs * 4, `and the file is still full of real accents (${clean} clean)`);
  assert.equal(HIVE.looksReEncoded(text), false, 'a ratio, not a count: this must not stop the floor');
});

test('#1 a re-encoded ledger is held: last-good is served, writes are refused, the bytes stay put', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(40).tasks);
  const p = ledgerPath(root);
  const damaged = reEncodeOnce(fs.readFileSync(p, 'utf8'));
  fs.writeFileSync(p, damaged, 'utf8');
  const served = mgr.tasks();
  assert.match(served.tasks[0].title, /Diseño/, 'the board the app last wrote, with its accents intact');
  assert.equal(fs.readFileSync(p, 'utf8'), damaged, 'held, not quarantined');
  const moji = events(root, 'tasks-mojibake');
  assert.equal(moji.length, 1);
  assert.ok(moji[0].pairs > 200 && moji[0].clean === 0);
  assert.equal(moji[0].from, 'last-good');
  mgr.writeTasks([card('t-new')]);
  assert.deepEqual(events(root, 'tasks-write-refused').map((e) => e.reason), ['mojibake'],
    'a merge would carry 40 damaged cards into the next good copy — which is how this survived every normal write');
  assert.equal(fs.readFileSync(p, 'utf8'), damaged);
});

test('#1 the mojibake scan is once per FILE: a poll does not rescan 700 KB fifteen times a tick', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(10).tasks);
  const p = ledgerPath(root);
  fs.writeFileSync(p, reEncodeOnce(fs.readFileSync(p, 'utf8')), 'utf8');
  mgr.tasks(); mgr.tasks(); mgr.tasks();
  assert.equal(events(root, 'tasks-mojibake').length, 1);
});

test('#1 a repair clears the hold, because the verdict rides the file and not the process', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(10).tasks);
  const p = ledgerPath(root);
  const good = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, reEncodeOnce(good), 'utf8');
  assert.equal(events(root, 'tasks-mojibake').length, 0);
  mgr.tasks();
  assert.equal(events(root, 'tasks-mojibake').length, 1);
  fs.writeFileSync(p, good, 'utf8');          // the human undoes the layers
  const after = mgr.tasks();
  assert.equal(after.tasks.length, 10);
  mgr.writeTasks([...after.tasks, card('t-after-repair')]);
  assert.ok(JSON.parse(fs.readFileSync(p, 'utf8')).tasks.some((t) => t.id === 't-after-repair'), 'writes work again');
});

test('#1 last-good: written beside every good write, byte-identical, and git-ignored', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(5).tasks);
  const lg = path.join(root, 'tasks.json.last-good');
  assert.ok(fs.existsSync(lg));
  assert.equal(fs.readFileSync(lg, 'utf8'), fs.readFileSync(ledgerPath(root), 'utf8'));
  mgr.writeTasks([card('t-second')]);
  assert.equal(fs.readFileSync(lg, 'utf8'), fs.readFileSync(ledgerPath(root), 'utf8'), 'and it keeps up');
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^tasks\.json\.last-good$/m,
    'a second copy of the ledger in every commit is not free');
});

test('#1 last-good is preferred over HEAD, because the sweep can commit the damage', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-in-head')]);                       // committed: HEAD holds this
  const lg = path.join(root, 'tasks.json.last-good');
  fs.writeFileSync(lg, JSON.stringify({ tasks: [card('t-in-last-good')] }, null, 2), 'utf8');
  fs.writeFileSync(ledgerPath(root), reEncodeOnce(JSON.stringify(spanishLedger(40), null, 2)), 'utf8');
  const served = mgr.tasks();
  assert.deepEqual(served.tasks.map((t) => t.id), ['t-in-last-good']);
  assert.equal(events(root, 'tasks-mojibake')[0].from, 'last-good');
});

test('#1 a last-good that is itself re-encoded is not used — it falls through to HEAD', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-in-head', { title: 'migración' })]);
  const lg = path.join(root, 'tasks.json.last-good');
  fs.writeFileSync(lg, reEncodeOnce(JSON.stringify(spanishLedger(40), null, 2)), 'utf8');
  fs.writeFileSync(ledgerPath(root), reEncodeOnce(JSON.stringify(spanishLedger(40), null, 2)), 'utf8');
  const served = mgr.tasks();
  assert.deepEqual(served.tasks.map((t) => t.id), ['t-in-head']);
  assert.equal(events(root, 'tasks-mojibake')[0].from, 'head');
});

// ─── #3: a same-host lock that nobody is holding ────────────────────────────

const lockOpts = (pid, extra = {}) => ({ pid, appIdentity: 'msp-company', isolated: true, version: '0.4.677', hostname: 'thisbox', ...extra });
const writeLock = (dir, info) => fs.writeFileSync(path.join(dir, 'owner.lock'), JSON.stringify(info, null, 2), 'utf8');
const lockInfo = (extra = {}) => ({
  pid: process.pid, hostname: 'thisbox', appIdentity: 'other-mspc', isolated: false, version: '0.4.674',
  startedAt: new Date(Date.now() - 3600000).toISOString(),
  heartbeatAt: new Date().toISOString(), ...extra
});

test('#3 same host, live pid, heartbeat older than ten minutes → stale, with its own reason', () => {
  const dir = tmpDir('t2085lock-');
  writeLock(dir, lockInfo({ heartbeatAt: new Date(Date.now() - 11 * 60000).toISOString() }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid));
  assert.equal(r.ok, true);
  assert.equal(r.reclaimed, true);
  assert.equal(r.reason, 'stale-heartbeat');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'owner.lock'), 'utf8')).version, '0.4.677', 'and the lock is ours now');
});

test('#3 same host, live pid, a recent heartbeat → REFUSED: a frozen holder is not stolen from', () => {
  const dir = tmpDir('t2085lock-');
  // The oversize-ledger freezes of this very incident were 19-106 s. Two minutes is well past the
  // worst one measured and must still be refused, or the fix for #2 becomes a way to lose a hive.
  writeLock(dir, lockInfo({ heartbeatAt: new Date(Date.now() - 120000).toISOString() }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid));
  assert.equal(r.ok, false);
  assert.equal(r.info.version, '0.4.674');
});

test('#3 a RECYCLED pid is stale however fresh its heartbeat looks', () => {
  const dir = tmpDir('t2085lock-');
  const started = new Date(Date.now() - 3600000).toISOString();
  writeLock(dir, lockInfo({ startedAt: started, heartbeatAt: new Date().toISOString() }));
  // The process wearing that pid began half an hour AFTER the lock was written: it cannot be the
  // process that wrote it. This is the incident's orphan lock, which had to be deleted by hand.
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, {
    startedMsOf: () => Date.parse(started) + 30 * 60000
  }));
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'pid-reused');
});

test('#3 a start time that merely LOOKS later by a second is not pid reuse', () => {
  const dir = tmpDir('t2085lock-');
  const started = new Date(Date.now() - 120000).toISOString();
  writeLock(dir, lockInfo({ startedAt: started, heartbeatAt: new Date().toISOString() }));
  // os.uptime() has second granularity on some kernels, so the derived boot time disagrees with the
  // lock by a second or two routinely. Treating that as reuse would steal live hives.
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, { startedMsOf: () => Date.parse(started) + 1500 }));
  assert.equal(r.ok, false);
});

test('#3 an OS that cannot answer falls back to the heartbeat, in both directions', () => {
  const dir = tmpDir('t2085lock-');
  writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString() }));
  assert.equal(LOCK.acquireHiveLock(dir, lockOpts(process.pid, { startedMsOf: () => null })).ok, false);
  writeLock(dir, lockInfo({ heartbeatAt: new Date(Date.now() - 20 * 60000).toISOString() }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, { startedMsOf: () => null }));
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat');
});

test('#3 a dead pid is still simply dead, and the cross-host rule is untouched', () => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const dir = tmpDir('t2085lock-');
  writeLock(dir, lockInfo({ pid: dead }));
  assert.equal(LOCK.acquireHiveLock(dir, lockOpts(process.pid)).reason, 'dead');
  // Another host: a pid cannot be checked at all, so 45 s of silence is the rule — unchanged.
  const far = tmpDir('t2085lock-');
  writeLock(far, lockInfo({ hostname: 'otherbox', heartbeatAt: new Date(Date.now() - 20000).toISOString() }));
  assert.equal(LOCK.acquireHiveLock(far, lockOpts(process.pid)).ok, false, '20 s is still a live holder over there');
  writeLock(far, lockInfo({ hostname: 'otherbox', heartbeatAt: new Date(Date.now() - 60000).toISOString() }));
  assert.equal(LOCK.acquireHiveLock(far, lockOpts(process.pid)).reason, 'stale-heartbeat');
});

test('#3 processStartMs reads THIS process real start time (Linux), and nothing elsewhere', { skip: process.platform !== 'linux' ? 'no /proc' : false }, () => {
  const mine = LOCK.processStartMs(process.pid);
  const expected = Date.now() - process.uptime() * 1000;
  assert.ok(mine !== null, 'on Linux it answers');
  assert.ok(Math.abs(mine - expected) < 5000, `within the margin: ${Math.round(mine - expected)} ms`);
  assert.equal(LOCK.processStartMs(2 ** 30), null, 'a pid that does not exist has no start time');
});

// ─── #5: the cause — a ledger editor the protocol can point at ──────────────

function hiveWithHelper() {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(5).tasks);     // ensureHive writes the shim; this also seeds a board
  return { mgr, root, helper: path.join(root, 'bin', 'hive-tasks.cjs') };
}
const runHelper = (root, args, env = {}) => spawnSync(process.execPath, [path.join(root, 'bin', 'hive-tasks.cjs'), ...args], {
  encoding: 'utf8', env: { ...process.env, ...env }
});

test('#5 the helper is written into the hive on bootstrap, and it is valid JavaScript on disk', () => {
  const { helper } = hiveWithHelper();
  assert.ok(fs.existsSync(helper));
  const check = spawnSync(process.execPath, ['--check', helper], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const text = fs.readFileSync(helper, 'utf8');
  assert.doesNotMatch(text, /\uFEFF/, 'a shim that starts with a BOM is the bug this card is about');
});

test('#5 set: one card changes, the bytes are the ones the app writes, and nothing else moves', () => {
  const { root } = hiveWithHelper();
  const before = JSON.parse(fs.readFileSync(ledgerPath(root), 'utf8'));
  const r = runHelper(root, ['set', 't-2', 'status=doing', 'assignee=oscar-mtwysxdo', 'priority=2']);
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(ledgerPath(root), 'utf8');
  const after = JSON.parse(text);
  assert.equal(text, JSON.stringify(after, null, 2), 'two-space indent, no trailing newline: byte-for-byte the app writer');
  assert.doesNotMatch(text, /^\uFEFF/, 'no BOM — Set-Content -Encoding utf8 writes one, and the app reads that as corruption');
  assert.match(text, /Diseño de la conexión/, 'the accents of the other cards survived the round trip');
  const t2 = after.tasks.find((t) => t.id === 't-2');
  assert.equal(t2.status, 'doing');
  assert.equal(t2.assignee, 'oscar-mtwysxdo');
  assert.equal(t2.priority, 2, 'a value that parses as JSON is read as JSON, so this is a number');
  assert.ok(Date.parse(t2.updatedAt) > 0, 'and the edit is stamped');
  // Every other card byte-identical: the helper edits a card, it does not rewrite a file.
  const strip = (l) => l.tasks.filter((t) => t.id !== 't-2');
  assert.deepEqual(strip(after), strip(before));
  assert.equal(after.tasks.length, before.tasks.length);
  const logged = events(root, 'tasks-helper');
  assert.equal(logged.length, 1);
  assert.deepEqual(logged[0].fields, ['status', 'assignee', 'priority']);
  assert.equal(logged[0].card, 't-2');
});

test('#5 the app reads what the helper wrote, and finds nothing wrong with it', () => {
  const { mgr, root } = hiveWithHelper();
  assert.equal(runHelper(root, ['set', 't-3', 'status=blocked', 'notes=esperando a god']).status, 0);
  const served = mgr.tasks();
  assert.equal(served.tasks.find((t) => t.id === 't-3').status, 'blocked');
  assert.equal(served.tasks.find((t) => t.id === 't-3').notes, 'esperando a god');
  assert.equal(events(root, 'tasks-mojibake').length, 0);
  assert.equal(events(root, 'tasks-oversize').length, 0);
  assert.equal(events(root, 'tasks-corrupt').length, 0);
  // And the app can still write on top of it — the helper leaves a ledger, not a format of its own.
  mgr.writeTasks([card('t-app-after-helper')]);
  assert.ok(mgr.tasks().tasks.some((t) => t.id === 't-app-after-helper'));
});

test('#5 the helper refuses the two states in which writing would make things worse', () => {
  const { root } = hiveWithHelper();
  const p = ledgerPath(root);
  const fat = JSON.stringify({ tasks: [card('t-fat', { detail: 'x'.repeat(20000) })] });
  fs.writeFileSync(p, fat, 'utf8');
  const over = runHelper(root, ['set', 't-fat', 'status=doing'], { CTH_TASKS_MAX_BYTES: '4096' });
  assert.equal(over.status, 2);
  assert.match(over.stderr, /do not edit it, report it/);
  assert.equal(fs.readFileSync(p, 'utf8'), fat, 'untouched');
  fs.writeFileSync(p, '{"tasks": [{"id": "t-1"', 'utf8');     // a half-written file
  const broken = runHelper(root, ['set', 't-1', 'status=doing']);
  assert.equal(broken.status, 3);
  assert.equal(fs.readFileSync(p, 'utf8'), '{"tasks": [{"id": "t-1"', 'untouched');
});

test('#5 get, list, and the ways to ask for something that is not there', () => {
  const { root } = hiveWithHelper();
  const got = runHelper(root, ['get', 't-1']);
  assert.equal(got.status, 0);
  assert.equal(JSON.parse(got.stdout).id, 't-1');
  assert.equal(runHelper(root, ['get', 't-nope']).status, 4);
  assert.equal(runHelper(root, ['set', 't-nope', 'status=doing']).status, 4);
  const listed = runHelper(root, ['list', 'todo']);
  assert.equal(listed.status, 0);
  assert.equal(listed.stdout.trim().split('\n').length, 5);
  assert.equal(runHelper(root, ['list', 'doing']).stdout.trim(), '', 'nothing is doing yet');
  assert.equal(runHelper(root, []).status, 1);
  assert.equal(runHelper(root, ['set', 't-1', 'id=t-other']).status, 1, 'the id is how the card is found');
  assert.equal(runHelper(root, ['set', 't-1', 'statusdoing']).status, 1);
});

test('#5 the protocol in the hive says tasks.json goes through the helper, and warns about PowerShell 5.1', () => {
  const { root } = hiveWithHelper();
  const protocol = fs.readFileSync(path.join(root, 'PROTOCOL.md'), 'utf8');
  assert.match(protocol, /bin\/hive-tasks\.cjs set <cardId> status=doing/);
  assert.match(protocol, /Never write `tasks\.json` with your own tools/);
  assert.match(protocol, /PowerShell 5\.1 does not write UTF-8/);
  assert.match(protocol, /Set-Content/);
  assert.match(protocol, /WriteAllText/);
  assert.match(protocol, /1\.17 GB/, 'the reason, so the rule is not folklore');
});

// ─── #4: say which config this is, and ask before changing it ───────────────

test('#4 the picker asks only when asking helps', () => {
  const probe = (reason) => ({ home: '/h/x', ok: false, reason });
  assert.equal(STARTUP.shouldWarnNotAConfig('open', probe('not-a-hive'), '/h/current'), true);
  assert.equal(STARTUP.shouldWarnNotAConfig('create', probe('not-a-hive'), '/h/current'), false, 'an empty folder is the point of "new"');
  assert.equal(STARTUP.shouldWarnNotAConfig('open', { home: '/h/x', ok: true }, '/h/current'), false);
  assert.equal(STARTUP.shouldWarnNotAConfig('open', probe('not-writable'), '/h/current'), false, 'that is an error, not a wrong folder');
  assert.equal(STARTUP.shouldWarnNotAConfig('open', probe('not-a-hive'), null), false, 'nothing to offer instead');
  assert.equal(STARTUP.shouldWarnNotAConfig('open', null, '/h/current'), false, 'no probe, no claim');
  assert.equal(STARTUP.shouldWarnNotAConfig('open', undefined, '/h/current'), false);
});

test('#4 a config is named by its folder on both platforms', () => {
  assert.equal(STARTUP.configFolderName('/home/n/HarnessAgents'), 'HarnessAgents');
  assert.equal(STARTUP.configFolderName('C:\\Users\\Nicolas\\HarnessAgents'), 'HarnessAgents',
    'the incident happened on the platform the old split could not read');
  assert.equal(STARTUP.configFolderName('C:\\Users\\Nicolas\\Desktop\\TEMPORAL\\'), 'TEMPORAL');
  assert.equal(STARTUP.configFolderName('/home/n/hive/'), 'hive');
  assert.equal(STARTUP.configFolderName(''), '');
});

// The locked banner, actually rendered — the same harness t564 uses.
const EN = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
const enT = (k, o = {}) => String(k.split('.').reduce((n, p) => (n == null ? n : n[p]), EN) ?? k)
  .replace(/\{\{(\w+)\}\}/g, (_, v) => (v in o ? String(o[v]) : `{{${v}}}`));
function loadJsx(file, stubs) {
  const out = ts.transpileModule(read(file), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports;
}
const { HivePicker } = loadJsx('src/renderer/src/components/HivePicker.tsx', {
  'react-i18next': { useTranslation: () => ({ t: enT }) },
  '@shared/fork': loadTs('src/shared/fork.ts'),
  '@shared/hiveAtStartup': STARTUP,
  './PixelPanel': { PixelPanel: (p) => React.createElement('div', { 'data-panel-title': p.title }, p.children) },
  './PixelButton': { PixelButton: (p) => React.createElement('button', { onClick: p.onClick, disabled: p.disabled }, p.children) },
  './Icon': { Icon: () => null }
});

test('#4 the locked banner says how long ago the holder last breathed', () => {
  const gate = {
    ok: false, reason: 'mspc-owner',
    info: {
      pid: 9368, hostname: 'box', appIdentity: 'other-mspc', isolated: false, version: '0.4.674',
      startedAt: new Date(Date.now() - 6 * 3600000).toISOString(),
      heartbeatAt: new Date(Date.now() - 11 * 60000).toISOString()
    }
  };
  const html = renderToStaticMarkup(React.createElement(HivePicker, {
    config: { harnessHome: 'C:\\Users\\Nicolas\\HarnessAgents', recentHives: [] },
    onOpenCurrent: () => {}, lockGate: gate
  }));
  assert.match(html, /pid 9368/);
  assert.match(html, /Last sign of life from it: 11m ago\./,
    'a pid alone cannot say whether anything is running — this is the fact that can');
});

test('#4 a Windows config is named, not pasted, in the picker', () => {
  const html = renderToStaticMarkup(React.createElement(HivePicker, {
    config: { harnessHome: 'C:\\Users\\Nicolas\\HarnessAgents', recentHives: ['C:\\Users\\Nicolas\\Desktop\\TEMPORAL'] },
    onOpenCurrent: () => {}
  }));
  assert.match(html, />HarnessAgents</, 'the folder name, on its own line');
  assert.match(html, />TEMPORAL</);
});

// ─── wiring, by source read (labelled: these are source checks) ─────────────

test('#4 SOURCE CHECK: every window title names the config, and the chosen folder is probed for the picker', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /title: hiveWindowTitle\(isFloor\),/);
  assert.match(index, /function hiveWindowTitle\(isFloor: boolean\): string \{/);
  assert.match(index, /probe: probeHive\(res\.filePaths\[0\]\)/);
});

test('#5 SOURCE CHECK: rule 7 of the hive protocol points every agent at the helper', () => {
  const hive = read('src/main/hive.ts');
  assert.match(hive, /7\. The task ledger \$\{inRoot\('tasks\.json'\)\} is edited ONLY through/);
  assert.match(hive, /hive-tasks\.cjs"\} set <cardId> status=doing/);
  assert.match(hive, /Windows PowerShell 5\.1 does NOT write UTF-8/);
  assert.match(hive, /writeFileSync\(this\.tasksHelperPath\(\)!, TASKS_SHIM, 'utf8'\)/);
});

test('#4 SOURCE CHECK: the picker asks through the shared decision, and offers both answers', () => {
  const picker = read('src/renderer/src/components/HivePicker.tsx');
  assert.match(picker, /if \(shouldWarnNotAConfig\(intent, probe, knownConfig\)\) \{/);
  for (const key of ['notAHiveTitle', 'notAHiveBody', 'notAHiveOpenKnown', 'notAHiveCreate']) {
    assert.match(picker, new RegExp(`hivePicker\\.${key}`), `${key} is rendered`);
  }
  assert.match(picker, /onClick=\{\(\) => browse\('open'\)\}/);
  assert.match(picker, /onClick=\{\(\) => browse\('create'\)\}/);
});
