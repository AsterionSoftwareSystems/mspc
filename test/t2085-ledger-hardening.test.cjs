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
/** The incident's writer, exactly — and K1 (Kelly) is that "exactly" matters. PowerShell 5.1
 *  re-encodes through the ANSI codepage, which on a Western-European Windows is WINDOWS-1252, not
 *  latin1, and the two differ precisely in the bytes that carry UTF-8 continuations: 0x80-0x9F are
 *  C1 controls under latin1 but printable characters above U+00BF under cp1252. The incident's own
 *  string says which one ran: `ñ -> Ã± -> ÃƒÂ±` contains 'ƒ' = U+0192 = cp1252's 0x83.
 *  My first cut's fixtures used latin1, which is why they all passed against a detector that could
 *  not see a cp1252 layer 2 — the state the human actually found.
 *  Undefined cp1252 bytes (0x81, 0x8D, 0x8F, 0x90, 0x9D) map to their own code point, as .NET does. */
const CP1252_HIGH = {
  0x80: 0x20AC, 0x82: 0x201A, 0x83: 0x0192, 0x84: 0x201E, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02C6, 0x89: 0x2030, 0x8A: 0x0160, 0x8B: 0x2039, 0x8C: 0x0152, 0x8E: 0x017D, 0x91: 0x2018,
  0x92: 0x2019, 0x93: 0x201C, 0x94: 0x201D, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02DC,
  0x99: 0x2122, 0x9A: 0x0161, 0x9B: 0x203A, 0x9C: 0x0153, 0x9E: 0x017E, 0x9F: 0x0178
};
/** One PowerShell 5.1 edit. */
const reEncodeOnce = (text) =>
  Array.from(Buffer.from(text, 'utf8'), (b) => String.fromCharCode(CP1252_HIGH[b] ?? b)).join('');
/** The other single-byte reading of the same bytes, kept as a SECOND writer: a floor on a codepage
 *  where 0x80-0x9F really are C1 controls (or a python/iconv latin1 round trip) produces this one,
 *  and both must be caught. */
const reEncodeLatin1 = (text) => Buffer.from(text, 'utf8').toString('latin1');
/** n layers of the same writer, the way sixteen hours of edits did it. */
const reEncodeTimes = (text, n, writer = reEncodeOnce) => {
  let t = text;
  for (let i = 0; i < n; i++) t = writer(t);
  return t;
};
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

test('#2 a ledger past the cap is not read: a good board is served, the file is untouched, and the log says oversize', () => {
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
  // K2's order (god's call): HEAD first, last-good only when HEAD cannot serve. `writeTasks` above
  // committed, so HEAD holds that board and HEAD is where it comes from. WHICH copy answers is
  // pinned by the two #1/K2 tests; what matters here is that a good board answers at all.
  assert.equal(over[0].from, 'head');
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

test('#2 a read error that is not ENOENT is reported as itself, not as "someone is writing"', {
  // fs.chmodSync(..., 0o000) is a no-op on NTFS (t-2154), same family as root ignoring it on POSIX.
  skip: (process.getuid && process.getuid() === 0 && 'root can read anything')
    || (process.platform === 'win32' && 'chmod 0o000 does not restrict reads on NTFS')
    || false
}, () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);
  const p = ledgerPath(root);
  fs.chmodSync(p, 0o000);
  try {
    const served = mgr.tasks();
    assert.deepEqual(served.tasks.map((t) => t.id), ['t-real'], 'a good board, not empty');
    const unreadable = events(root, 'tasks-unreadable');
    assert.equal(unreadable.length, 1);
    assert.equal(unreadable[0].reason, 'EACCES');
    assert.equal(unreadable[0].from, 'head');          // K2's order, as above
    assert.equal(events(root, 'tasks-read-transient').length, 0, 'EACCES is not a writer making progress');
    mgr.writeTasks([card('t-new')]);
    assert.deepEqual(events(root, 'tasks-write-refused').map((e) => e.reason), ['unreadable']);
  } finally { fs.chmodSync(p, 0o600); }
});

// ─── #1: a ledger that parses can still be damage ───────────────────────────

test('#1/K1 the detector: every layer of BOTH writers, and the clean ledger is not flagged', () => {
  const clean = JSON.stringify(spanishLedger(), null, 2);
  const cleanStats = HIVE.mojibakeStats(clean);
  assert.equal(cleanStats.pairs, 0, 'real prose does not contain UTF-8 lead/continuation pairs');
  assert.ok(cleanStats.clean > 200, `a Spanish ledger is full of clean accents (${cleanStats.clean})`);
  assert.equal(HIVE.looksReEncoded(clean), false);
  for (const [name, writer] of [['cp1252 (PowerShell 5.1)', reEncodeOnce], ['latin1', reEncodeLatin1]]) {
    for (const layers of [1, 2, 3]) {
      const damaged = reEncodeTimes(clean, layers, writer);
      const st = HIVE.mojibakeStats(damaged);
      // K1: with a latin1-only continuation class the cp1252 images above U+00BF were counted as
      // CLEAN, so from layer 2 on `clean` buried `pairs` and the ratio never tripped. clean = 0 at
      // every layer is the property that fix restored, and it is what this asserts.
      assert.equal(st.clean, 0, `${name} L${layers}: no clean non-ASCII should survive a re-encode (got ${st.clean})`);
      assert.ok(st.pairs > 200, `${name} L${layers}: ${st.pairs} pairs`);
      assert.equal(HIVE.looksReEncoded(damaged), true, `${name} L${layers} must trip`);
      assert.equal(JSON.parse(damaged).tasks.length, 40, `${name} L${layers} still PARSES — which is why nothing looked`);
    }
  }
  // The exact shape the human found and pasted into the incident note.
  assert.match(reEncodeTimes('ñ', 2), /\u0192/, 'two cp1252 layers of ñ contain ƒ (U+0192), as ÃƒÂ± does');
  assert.equal(HIVE.looksReEncoded(reEncodeTimes(clean, 6)), true, 'the incident ran about eleven; six is well inside it');
});

test('#1/K1 the capitalised corpus: the case a latin1-only class missed at layer ONE', () => {
  // Á É Í Ó Ú Ñ encode to C3 81/89/8D/93/9A/91 — five of those six continuation bytes are in
  // 0x80-0x9F, so under cp1252 their images are U+2026-class characters a latin1 class cannot see.
  // Kelly modelled this one at pairs 2400 / clean 1200: it did not trip even at layer 1.
  const caps = JSON.stringify({ tasks: [{ id: 't-caps', title: 'ÁÉÍÓÚÑ '.repeat(400), status: 'todo' }] }, null, 2);
  const one = reEncodeOnce(caps);
  const st = HIVE.mojibakeStats(one);
  assert.equal(st.clean, 0, `layer 1 of a capitalised corpus leaves no clean characters (got ${st.clean})`);
  assert.equal(HIVE.looksReEncoded(one), true);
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

test('#1/K1 THE RATIO IS LOAD-BEARING: a board where thirty cards quote the incident is not damage', () => {
  // Mutant m05 (`pairs >= floor && pairs > clean * ratio` -> `pairs >= floor`) SURVIVED the first
  // real mutant run, and it survived honestly: my negative control is ONE card quoting the
  // incident, about 7 pairs against 161 clean, which stays under the floor of 200 whether or not
  // the ratio is there. So the floor was measured and the ratio — the counterweight that makes a
  // REFUSAL safe to mint — was not. This is the case the ratio exists for, and it is not
  // hypothetical: every card about this incident quotes `ÃƒÂ±`, so a board that has been discussing
  // it for a week looks exactly like this.
  const tasks = [...spanishLedger(118).tasks, ...Array.from({ length: 30 }, (_, i) => card(`q-${i}`, {
    title: 'Postmortem del reencodeo',
    detail: 'El incidente: ñ -> Ã± -> ÃƒÂ± -> ÃƒÆ’Ã‚Â± (PowerShell 5.1 reencodea en cada edición). '
      + 'Se repitió unas once veces: 670 KB -> 1.17 GB. Más detalle en la nota del incidente.'
  }))];
  const text = JSON.stringify({ tasks }, null, 2);
  const { pairs, clean } = HIVE.mojibakeStats(text);
  // Measured, so the test says what it is standing on: 210 pairs / 1772 clean on this branch.
  assert.ok(pairs >= HIVE.MOJIBAKE_FLOOR_DEFAULT,
    `the quoted sequences are OVER the floor, which is the whole point (${pairs} >= ${HIVE.MOJIBAKE_FLOOR_DEFAULT})`);
  assert.ok(clean > pairs * HIVE.MOJIBAKE_RATIO_DEFAULT,
    `and the board is still full of real accents (${clean} clean vs ${pairs} pairs)`);
  assert.equal(HIVE.looksReEncoded(text), false,
    'so the RATIO is the only thing standing between this floor and a refusal it cannot clear');
});

test('#1 a re-encoded ledger is held: a good board is served, writes are refused, the bytes stay put', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(40).tasks);
  const p = ledgerPath(root);
  // Layer 2, cp1252: the state the human was actually looking at (`ÃƒÂ±`), and the one the first
  // cut's detector served as a healthy board.
  const damaged = reEncodeTimes(fs.readFileSync(p, 'utf8'), 2);
  fs.writeFileSync(p, damaged, 'utf8');
  const served = mgr.tasks();
  assert.match(served.tasks[0].title, /Diseño/, 'the board the app last wrote, with its accents intact');
  assert.equal(fs.readFileSync(p, 'utf8'), damaged, 'held, not quarantined');
  const moji = events(root, 'tasks-mojibake');
  assert.equal(moji.length, 1);
  assert.ok(moji[0].pairs > 200 && moji[0].clean === 0);
  assert.equal(moji[0].from, 'head');                  // K2's order, as above
  mgr.writeTasks([card('t-new')]);
  assert.deepEqual(events(root, 'tasks-write-refused').map((e) => e.reason), ['mojibake'],
    'a merge would carry 40 damaged cards into the next good copy — which is how this survived every normal write');
  assert.equal(fs.readFileSync(p, 'utf8'), damaged);
});

test('#1 the mojibake scan is once per FILE: a poll does not rescan 700 KB fifteen times a tick', () => {
  const { mgr, root } = makeHive();
  // 40 cards, not 10: the floor of 200 pairs is ABSOLUTE, and 10 cards of this shape re-encoded
  // once is 140 pairs — under it, so nothing would be held and this test would have been measuring
  // an empty branch. 40 cards at one layer is 560. (Pinned by the test below.)
  mgr.writeTasks(spanishLedger(40).tasks);
  const p = ledgerPath(root);
  fs.writeFileSync(p, reEncodeOnce(fs.readFileSync(p, 'utf8')), 'utf8');
  mgr.tasks(); mgr.tasks(); mgr.tasks();
  assert.equal(events(root, 'tasks-mojibake').length, 1);
});

test('#1 a repair clears the hold, because the verdict rides the file and not the process', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(40).tasks);    // 40, for the floor: see the test below
  const p = ledgerPath(root);
  const good = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, reEncodeOnce(good), 'utf8');
  assert.equal(events(root, 'tasks-mojibake').length, 0);
  mgr.tasks();
  assert.equal(events(root, 'tasks-mojibake').length, 1);
  fs.writeFileSync(p, good, 'utf8');          // the human undoes the layers
  const after = mgr.tasks();
  assert.equal(after.tasks.length, 40);
  mgr.writeTasks([...after.tasks, card('t-after-repair')]);
  assert.ok(JSON.parse(fs.readFileSync(p, 'utf8')).tasks.some((t) => t.id === 't-after-repair'), 'writes work again');
});

test('#1 THE FLOOR IS ABSOLUTE: a SMALL re-encoded ledger is not held, and that is the trade', () => {
  // Found by running this file for the first time: four of its own tests used 5- and 10-card
  // fixtures, which never reach the floor of 200 pairs, so they were asserting a hold that could
  // not happen. The floor is not a mistake — it is what stops a refusal (a refusal freezes the
  // whole floor's board) from being minted by a card that merely QUOTES the incident. But its cost
  // is real and belongs in a test rather than in my head.
  //
  // Measured on this branch, pairs/clean per layer for n cards of spanishLedger's shape:
  //    n=  5   L1  70/0    L2  145/0   -> neither trips
  //    n= 10   L1 140/0    L2  290/0   -> only layer 2 trips
  //    n= 15   L1 210/0                -> the smallest that trips at ONE layer
  //    n=118   L1 1652/0   L2 3422/0   -> this floor's own ledger, far above
  // So: ~14 accented cards (≈4.6 KB) is the detection threshold at one layer, and a tiny ledger
  // needs two. A ledger with NO non-ASCII cannot be detected by this method at all, at any size —
  // there is nothing for a re-encode to mangle.
  const small = JSON.stringify(spanishLedger(5), null, 2);
  const once = HIVE.mojibakeStats(reEncodeOnce(small));
  const twice = HIVE.mojibakeStats(reEncodeTimes(small, 2));
  assert.equal(once.clean, 0, 'the damage IS visible — every accent was consumed by a sequence');
  assert.ok(once.pairs < HIVE.MOJIBAKE_FLOOR_DEFAULT, `(${once.pairs} pairs, floor ${HIVE.MOJIBAKE_FLOOR_DEFAULT})`);
  assert.equal(HIVE.looksReEncoded(reEncodeOnce(small)), false, 'not enough evidence to freeze a floor on');
  assert.ok(twice.pairs < HIVE.MOJIBAKE_FLOOR_DEFAULT, `(${twice.pairs} pairs at layer 2)`);
  assert.equal(HIVE.looksReEncoded(reEncodeTimes(small, 2)), false);
  // And the first size that DOES trip at one layer, so the threshold is a number and not a feeling.
  assert.equal(HIVE.looksReEncoded(reEncodeOnce(JSON.stringify(spanishLedger(15), null, 2))), true);
  assert.equal(HIVE.looksReEncoded(reEncodeOnce(JSON.stringify(spanishLedger(12), null, 2))), false);
  // A real floor is nowhere near the edge: this hive had 118 cards when the incident happened.
  const real = HIVE.mojibakeStats(reEncodeOnce(JSON.stringify(spanishLedger(118), null, 2)));
  assert.ok(real.pairs > 1600 && real.clean === 0, `(${real.pairs} pairs / ${real.clean} clean)`);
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

test('#1/K2 a HEAD that can still serve is preferred, so an older last-good cannot undo newer cards', () => {
  // Kelly's K2, which my first cut had backwards. last-good is written by writeTasks alone, so once
  // cards move through the helper it ages into "the board as of the last renderer edit" while HEAD
  // is at most one sweep old. Preferring it served — and on the next deliberate write PERSISTED —
  // an older board: t-529's silent shrink by a new route. This is the case that was missing.
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-old')]);                                   // last-good AND HEAD: one card
  const lg = path.join(root, 'tasks.json.last-good');
  const stale = fs.readFileSync(lg, 'utf8');
  mgr.writeTasks([card('t-old'), card('t-new-since')]);              // HEAD now has two
  fs.writeFileSync(lg, stale, 'utf8');                               // last-good left behind, as the helper era leaves it
  fs.writeFileSync(ledgerPath(root), '{"tasks":[{"id":"t-old"', 'utf8');   // the plain t-761 truncation
  const served = mgr.tasks();
  assert.deepEqual(served.tasks.map((t) => t.id), ['t-old', 't-new-since'],
    'the newer board, from HEAD — not the stale copy beside it');
  const corrupt = events(root, 'tasks-corrupt');
  assert.equal(corrupt[corrupt.length - 1].from, 'head');
});

test('#1/K2 last-good is what answers when HEAD cannot — which is the incident', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(40).tasks);
  // The sweep commits the damage: `hiveCommitter` stages `add -A`, so one pass puts the re-encoded
  // ledger INTO HEAD. That is why last-good exists at all — and with K1 fixed, a damaged HEAD now
  // fails `usable`, so the order falls through to the copy this app wrote itself.
  const damaged = reEncodeTimes(fs.readFileSync(ledgerPath(root), 'utf8'), 2);
  fs.writeFileSync(ledgerPath(root), damaged, 'utf8');
  spawnSync('git', ['add', '-A'], { cwd: root });
  // -c user.* (t-2154): a CI runner has no global git identity, which makes this commit fail
  // and leaves HEAD looking undamaged -- masking exactly the case this test exists to hit.
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'the sweep commits the damage'], { cwd: root });
  const served = mgr.tasks();
  assert.match(served.tasks[0].title, /Diseño/, 'the accents are intact: this came from last-good');
  assert.equal(events(root, 'tasks-mojibake')[0].from, 'last-good');
});

test('#1/K1+K2 a damaged HEAD and a damaged last-good are both refused as candidates', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-aside-only', { title: 'migración' })]);
  const real = fs.readFileSync(ledgerPath(root), 'utf8');
  const damaged = reEncodeTimes(JSON.stringify(spanishLedger(40), null, 2), 2);
  fs.writeFileSync(path.join(root, 'tasks.json.last-good'), damaged, 'utf8');
  fs.writeFileSync(ledgerPath(root), damaged, 'utf8');
  spawnSync('git', ['add', '-A'], { cwd: root });
  // -c user.* (t-2154): see the sibling K2 test above for why this needs an explicit identity.
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'damage in HEAD too'], { cwd: root });
  // Only the aside is undamaged. Before K1 a layer-2 HEAD passed `usable` and was handed back.
  fs.writeFileSync(path.join(root, 'tasks.json.corrupt-2026-10-29T00-00-00-000Z-aaaaaa'), real, 'utf8');
  const served = mgr.tasks();
  assert.deepEqual(served.tasks.map((t) => t.id), ['t-aside-only']);
  assert.equal(events(root, 'tasks-mojibake')[0].from, 'aside');
});

test('#1/M1 the renderer’s poll honours the hold too — it was serving the damaged board', () => {
  // Kelly's M1. tasksShared answered from readJsonCached whenever the file PARSED, and a re-encoded
  // ledger parses, so the 5 s poll handed the renderer the damaged cards while the log said
  // last-good was being served and writes were being refused. The human would have been looking at
  // mojibake and reading a log that said otherwise.
  const { mgr, root } = makeHive();
  mgr.writeTasks(spanishLedger(10).tasks);
  const good = fs.readFileSync(ledgerPath(root), 'utf8');
  const shared = mgr.tasksShared();
  assert.match(shared.tasks[0].title, /Diseño/, 'healthy: the poll still serves the live ledger');
  fs.writeFileSync(ledgerPath(root), reEncodeTimes(good, 2), 'utf8');
  const held = mgr.tasksShared();
  assert.match(held.tasks[0].title, /Diseño/, 'held: the poll serves the undamaged board, like tasks() does');
  assert.equal(held.tasks.length, 10);
  assert.equal(events(root, 'tasks-mojibake').length, 1, 'and the poll is what scored it, once');
  // A write while it is held is REFUSED (that is #1), so the board cannot move from under the hold.
  mgr.writeTasks(spanishLedger(3).tasks);
  assert.deepEqual(events(root, 'tasks-write-refused').map((e) => e.reason), ['mojibake']);
  assert.equal(mgr.tasksShared().tasks.length, 10, 'still the held board, not the refused write');
  // Repaired: the verdict rides the stamp, so the poll clears and the CACHE answers from then on.
  fs.writeFileSync(ledgerPath(root), good, 'utf8');
  assert.equal(mgr.tasksShared().tasks.length, 10);
  mgr.writeTasks([...mgr.tasks().tasks, card('t-after-repair')]);
  assert.equal(mgr.tasksShared().tasks.length, 11);
  assert.equal(mgr.tasksShared().tasks.length, 11, 'and again, from the cache this time');
});

test('#1/M1 an oversize ledger is not served to the poll either', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);
  fs.writeFileSync(ledgerPath(root), JSON.stringify({ tasks: [card('t-fat', { detail: 'x'.repeat(20000) })] }), 'utf8');
  withEnv('CTH_TASKS_MAX_BYTES', '4096', () => {
    assert.deepEqual(mgr.tasksShared().tasks.map((t) => t.id), ['t-real']);
  });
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
  writeLock(dir, lockInfo({ startedAt: started, heartbeatAt: new Date().toISOString(),
    startedTicks: 100000, bootId: 'boot-a' }));
  // The process wearing that pid began half an hour AFTER the lock was written: it cannot be the
  // process that wrote it. This is the incident's orphan lock, which had to be deleted by hand.
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, {
    bootId: 'boot-a', startedTicksOf: () => 900000     // the lock says 100000: this pid began later
  }));
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'pid-reused');
});

test('#3 a start a couple of seconds after the lock is not reuse — a startup is not instant', () => {
  const dir = tmpDir('t2085lock-');
  // The fields matter: without `startedTicks` on the lock the rule falls through to the heartbeat
  // and this test goes green without ever reaching the margin — which is what it did on its first
  // real run. A green that proves nothing is worse than a red one.
  writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString(), startedTicks: 100000, bootId: 'boot-a' }));
  // The lock is written when a hive is OPENED, which is a startup's worth of work after the process
  // began, so a small positive difference is normal. The margin is 500 ticks (5 s at USER_HZ 100).
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 100300 }));
  assert.equal(r.ok, false, 'inside the margin: a startup, not a recycled pid');
  // One tick past the margin is reuse, so the margin is a number here and not a hope.
  const far = tmpDir('t2085lock-');
  writeLock(far, lockInfo({ heartbeatAt: new Date().toISOString(), startedTicks: 100000, bootId: 'boot-a' }));
  const r2 = LOCK.acquireHiveLock(far, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 100501 }));
  assert.equal(r2.ok, true);
  assert.equal(r2.reason, 'pid-reused');
});

test('#3/M2 a forward WALL-CLOCK step never produces the RECYCLED verdict — and what it still does', () => {
  // Kelly's M2. The first cut compared a wall-clock-derived start with the lock's `startedAt`, so
  // NTP correcting a drifted clock (or a VM resuming, or a human changing the time) shifted the
  // derived start forward by the whole step and the LIVE holder was judged 'pid-reused'. There is
  // no clock in that comparison any more: both numbers are counted from the same boot.
  //
  // What this test asserted BEFORE it was ever executed was `ok === false` — that a stepped clock
  // cannot take the lock at all. That is NOT true and was never true: the same-host rule falls
  // through to `heartbeatAt`, which is wall-clock, so a step larger than
  // HIVE_LOCK_SAME_HOST_STALE_MS (10 min) makes a LIVE holder's last beat look ancient and the
  // lock is reclaimed as 'stale-heartbeat'. That residual is reported to god as its own item: it is
  // a property of a wall-clock heartbeat, not of the reuse rule this card rewrote, and the holder
  // closes the window itself by writing its next beat (every HIVE_LOCK_HEARTBEAT_MS = 15 s) under
  // the new clock. The honest pin is therefore: the REASON is never 'pid-reused'.
  const dir = tmpDir('t2085lock-');
  const future = Date.now() + 3600000;            // the clock jumped an hour forward since the lock
  writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString(), startedTicks: 100000, bootId: 'boot-a' }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, {
    now: future, bootId: 'boot-a', startedTicksOf: () => 100000
  }));
  assert.notEqual(r.reason, 'pid-reused', 'the reuse rule has no clock in it any more');
  assert.equal(r.reason, 'stale-heartbeat', 'it is the heartbeat that the step moved, and only that');
  // A step SMALLER than the heartbeat window changes nothing at all, which is the common case (NTP
  // steps are seconds, not hours) and the one Kelly's incident would have hit.
  const small = tmpDir('t2085lock-');
  writeLock(small, lockInfo({ heartbeatAt: new Date().toISOString(), startedTicks: 100000, bootId: 'boot-a' }));
  const r2 = LOCK.acquireHiveLock(small, lockOpts(process.pid, {
    now: Date.now() + 60000, bootId: 'boot-a', startedTicksOf: () => 100000
  }));
  assert.equal(r2.ok, false, 'a minute of clock step does not move a hive');
  // And once the live holder writes one beat under the stepped clock, the hour-long step is closed
  // too: nothing about the lock is permanently poisoned by the jump.
  writeLock(dir, lockInfo({ heartbeatAt: new Date(future).toISOString(), startedTicks: 100000, bootId: 'boot-a' }));
  const r3 = LOCK.acquireHiveLock(dir, lockOpts(process.pid, {
    now: future, bootId: 'boot-a', startedTicksOf: () => 100000
  }));
  assert.equal(r3.ok, false, 'the holder is live and breathing on the new clock');
});

test('#3/M2 a startedTicks that is not a NUMBER is not a verdict — null must not read as zero', () => {
  // Mutant m22 made the field check vacuous: `typeof info.startedTicks === 'number'` -> `(... || true)`.
  // It SURVIVED, and working out why is the point. With the field ABSENT the mutant is harmless —
  // `undefined + 500` is NaN and `started > NaN` is false — which is why every test I had passed.
  // With the field present but NULL it is not harmless at all: `null + 500` is 500, so any real
  // process (ticks in the hundreds of thousands) compares greater and a LIVE holder is judged
  // 'pid-reused'. A JSON writer that serialises an absent value as null is all it takes, and the
  // whole reason this rule exists is that reclaiming a live holder means two instances on one hive.
  const dir = tmpDir('t2085lock-');
  writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString(), startedTicks: null, bootId: 'boot-a' }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 900000 }));
  assert.equal(r.ok, false, 'a null is a missing number, not a start at tick zero');
  assert.notEqual(r.reason, 'pid-reused');
  // Same for the other shapes a hand-edited or older lock can carry.
  // Kelly's P2: 0 is the dangerous one, because a writer that defaults a missing int to 0 produces
  // it silently and `started > 0 + 500` is true for every real process. Negatives and fractions are
  // the same class — a tick count is a positive integer or the lock does not say.
  for (const bad of ['100000', true, {}, [], 0, -1, 1.5]) {
    const d = tmpDir('t2085lock-');
    writeLock(d, lockInfo({ heartbeatAt: new Date().toISOString(), startedTicks: bad, bootId: 'boot-a' }));
    const res = LOCK.acquireHiveLock(d, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 900000 }));
    assert.equal(res.ok, false, `startedTicks ${JSON.stringify(bad)} must not decide anything`);
  }
});

test('#3/K3 a bootId that is not a NON-EMPTY STRING does not make it another boot', () => {
  // Kelly's K3, found by her on 8fca1ce9 and executed against the real acquireHiveLock. The old
  // predicate was `info.bootId !== undefined`, which null, '', 0, {} and [] all satisfy, and none of
  // them equals thisBoot — so a LIVE holder on THIS boot, heartbeat written a moment ago, was
  // reclaimed as 'pid-reused'. Two instances writing one hive, which is the single outcome the
  // same-host rule exists to prevent. I had just fixed this exact shape for startedTicks (m22) and
  // did not look three lines down at bootId: a value-or-nothing field needs the same predicate
  // EVERYWHERE it is read, and the place to check is every read, not the one the mutant pointed at.
  for (const bad of [null, '', 0, {}, []]) {
    const dir = tmpDir('t2085lock-');
    writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString(), bootId: bad }));
    const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 100000 }));
    assert.equal(r.ok, false, `bootId ${JSON.stringify(bad)} must not read as another boot`);
    assert.notEqual(r.reason, 'pid-reused');
  }
  // And the two ends that must keep working: the same boot is refused, a genuinely other boot is reuse.
  const same = tmpDir('t2085lock-');
  writeLock(same, lockInfo({ heartbeatAt: new Date().toISOString(), bootId: 'boot-a' }));
  assert.equal(LOCK.acquireHiveLock(same, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 100000 })).ok, false);
  const other = tmpDir('t2085lock-');
  writeLock(other, lockInfo({ heartbeatAt: new Date().toISOString(), bootId: 'boot-b' }));
  const ro = LOCK.acquireHiveLock(other, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 100000 }));
  assert.equal(ro.ok, true);
  assert.equal(ro.reason, 'pid-reused', 'a lock from before the reboot is still reuse, from the LOCK');
});

test('#3/P3 an UNREADABLE heartbeat on this host does not hand over a live hive', () => {
  // Kelly's P3, the third field of the same shape — and the one where my card made things WORSE
  // than before it: until t-2085 the same host decided on the pid alone and never read heartbeatAt,
  // so an unparseable timestamp could not cost anyone their hive. isWellFormed only requires a
  // string, so '' and 'yesterday' and a locale-formatted date all produce NaN, and the old
  // `!Number.isFinite(age)` branch called that STALE. An unreadable timestamp is the lock declining
  // to say; a live pid keeps its hive, and it is the FOURTH time in this card that a value-or-nothing
  // field needed to be parsed once instead of type-checked in passing.
  for (const bad of ['', 'yesterday', '31/10/2026 22:45', 'null', 'Invalid Date']) {
    const dir = tmpDir('t2085lock-');
    writeLock(dir, lockInfo({ heartbeatAt: bad }));
    const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid));
    assert.equal(r.ok, false, `heartbeatAt ${JSON.stringify(bad)} must not read as abandoned`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'owner.lock'), 'utf8')).version, '0.4.674',
      'the holder still owns the lock file');
  }
  // A REAL timestamp still decides, in both directions: the ten-minute rule is untouched.
  const fresh = tmpDir('t2085lock-');
  writeLock(fresh, lockInfo({ heartbeatAt: new Date().toISOString() }));
  assert.equal(LOCK.acquireHiveLock(fresh, lockOpts(process.pid)).ok, false);
  const old = tmpDir('t2085lock-');
  writeLock(old, lockInfo({ heartbeatAt: new Date(Date.now() - 11 * 60000).toISOString() }));
  const ro = LOCK.acquireHiveLock(old, lockOpts(process.pid));
  assert.equal(ro.ok, true);
  assert.equal(ro.reason, 'stale-heartbeat');
  // And the CROSS-HOST rule keeps its own older behaviour: no pid to ask, so NaN is still stale.
  const far = tmpDir('t2085lock-');
  writeLock(far, lockInfo({ hostname: 'otherbox', heartbeatAt: '' }));
  const rf = LOCK.acquireHiveLock(far, lockOpts(process.pid));
  assert.equal(rf.ok, true, 'a lock from another host with no readable beat is still reclaimable');
  assert.equal(rf.reason, 'stale-heartbeat');
});

test('#3/M2 a lock from ANOTHER BOOT cannot be held by anything alive', () => {
  const dir = tmpDir('t2085lock-');
  writeLock(dir, lockInfo({ bootId: 'boot-before-the-reboot', heartbeatAt: new Date().toISOString() }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, { bootId: 'boot-now', startedTicksOf: () => 1 }));
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'pid-reused', 'every process died with that boot, so this pid is somebody else');
});

test('#3/M2 the two fields are written for the next decision to use', () => {
  const dir = tmpDir('t2085lock-');
  LOCK.acquireHiveLock(dir, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 4242 }));
  const written = JSON.parse(fs.readFileSync(path.join(dir, 'owner.lock'), 'utf8'));
  assert.equal(written.startedTicks, 4242);
  assert.equal(written.bootId, 'boot-a');
  // And a host that cannot answer writes neither, which is what the fallback is for.
  const bare = tmpDir('t2085lock-');
  LOCK.acquireHiveLock(bare, lockOpts(process.pid, { bootId: null, startedTicksOf: () => null }));
  const plain = JSON.parse(fs.readFileSync(path.join(bare, 'owner.lock'), 'utf8'));
  assert.equal('startedTicks' in plain, false);
  assert.equal('bootId' in plain, false);
  assert.equal(LOCK.readHiveLock(bare) === null, false, 'and it is still a well-formed lock');
});

test('#3 an OS that cannot answer falls back to the heartbeat, in both directions', () => {
  // This is the Windows path, and the incident's: no ticks, no boot id, so the heartbeat is the
  // whole same-host rule and a recycled pid clears in at most ten minutes.
  const dir = tmpDir('t2085lock-');
  const blind = { bootId: null, startedTicksOf: () => null };
  writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString() }));
  assert.equal(LOCK.acquireHiveLock(dir, lockOpts(process.pid, blind)).ok, false);
  writeLock(dir, lockInfo({ heartbeatAt: new Date(Date.now() - 20 * 60000).toISOString() }));
  const r = LOCK.acquireHiveLock(dir, lockOpts(process.pid, blind));
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat');
  // An OLD lock (written before 0.4.677) carries no fields even where this host CAN answer: the
  // rule must not invent a verdict from a number that is not there.
  writeLock(dir, lockInfo({ heartbeatAt: new Date().toISOString() }));
  assert.equal(LOCK.acquireHiveLock(dir, lockOpts(process.pid, { bootId: 'boot-a', startedTicksOf: () => 999999 })).ok,
    false, 'no startedTicks in the lock: no reuse verdict');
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

test('#3 processStartTicks reads THIS process real start, from boot (Linux), and nothing elsewhere', { skip: process.platform !== 'linux' ? 'no /proc' : false }, () => {
  const mine = LOCK.processStartTicks(process.pid);
  assert.ok(mine !== null, 'on Linux it answers');
  // Boot-relative on both sides, no clock in the comparison: os.uptime() - process.uptime() is how
  // long after boot this process began, in seconds; the ticks are the same thing at USER_HZ 100.
  const expectedTicks = (os.uptime() - process.uptime()) * 100;
  assert.ok(Math.abs(mine - expectedTicks) < 500, `within 5 s: ${Math.round((mine - expectedTicks) / 100)} s`);
  assert.equal(LOCK.processStartTicks(2 ** 30), null, 'a pid that does not exist has no start time');
  assert.equal(typeof LOCK.bootId(), 'string', 'and this boot has an id');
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

test('#5/L2 the helper refuses to WRITE a re-encoded ledger, and still answers a read', () => {
  // Kelly's L2: the app refuses writes on a held ledger while the helper reported ok and rewrote
  // the damaged bytes, so the agent was told its card had moved. A read is still answered — an
  // agent asking what its card says should get an answer — but it is told what it is looking at.
  const { mgr, root } = hiveWithHelper();
  mgr.writeTasks(spanishLedger(40).tasks);    // a board, not a snippet: 5 cards is under the floor
  const damaged = reEncodeTimes(fs.readFileSync(ledgerPath(root), 'utf8'), 2);
  fs.writeFileSync(ledgerPath(root), damaged, 'utf8');
  const w = runHelper(root, ['set', 't-1', 'status=doing']);
  assert.equal(w.status, 3);
  assert.match(w.stderr, /re-encoded \(mojibake\)/);
  assert.match(w.stderr, /Do not edit it, report it/);
  assert.equal(fs.readFileSync(ledgerPath(root), 'utf8'), damaged, 'untouched');
  assert.deepEqual(events(root, 'tasks-helper').map((e) => e.refused), ['mojibake']);
  const r = runHelper(root, ['list', 'todo']);
  assert.equal(r.status, 0, 'a read still works');
  assert.match(r.stderr, /WARNING this ledger looks re-encoded/);
});

test('#5/L2 the helper and the app agree on what damage is — one detector, two runtimes', () => {
  // The shim builds its regex and thresholds from hive.ts's own exported constants, so this pins
  // that they cannot drift: the same two fixtures, the same two verdicts, on both sides.
  const { mgr, root } = hiveWithHelper();
  mgr.writeTasks(spanishLedger(40).tasks);    // see above: the floor of 200 pairs is absolute
  const clean = fs.readFileSync(ledgerPath(root), 'utf8');
  const damaged = reEncodeTimes(clean, 2);
  assert.equal(HIVE.looksReEncoded(clean), false);
  assert.equal(HIVE.looksReEncoded(damaged), true);
  assert.equal(runHelper(root, ['set', 't-1', 'status=doing']).status, 0, 'the app says clean, so does the helper');
  fs.writeFileSync(ledgerPath(root), damaged, 'utf8');
  assert.equal(runHelper(root, ['set', 't-1', 'status=doing']).status, 3, 'the app says damaged, so does the helper');
  // And the negative control both sides have to get right: a card that QUOTES the incident.
  const quoting = JSON.parse(clean);
  quoting.tasks[0].detail = 'ñ -> Ã± -> ÃƒÂ± -> ÃƒÆ’Ã‚Â± (PowerShell 5.1), 670 KB -> 1.17 GB. Más detalle en la nota.';
  fs.writeFileSync(ledgerPath(root), JSON.stringify(quoting, null, 2), 'utf8');
  assert.equal(HIVE.looksReEncoded(JSON.stringify(quoting, null, 2)), false);
  assert.equal(runHelper(root, ['set', 't-2', 'status=doing']).status, 0, 'documentation is not damage, on both sides');
});

/** Kelly's --require mechanism (her message 01:33Z): the helper runs as a subprocess, a shim
 *  wraps ONE fs call, and the interleaving that used to need a timer becomes deterministic. */
const runHelperShimmed = (root, args, shimSrc, env = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2085shim-'));
  const shim = path.join(dir, 'shim.cjs');
  fs.writeFileSync(shim, shimSrc, 'utf8');
  const res = spawnSync(process.execPath, ['--require', shim, path.join(root, 'bin', 'hive-tasks.cjs'), ...args],
    { encoding: 'utf8', env: { ...process.env, K_LEDGER: ledgerPath(root), K_DIR: dir, ...env } });
  return { ...res, dir };
};

test('#5/m13 a writer that lands between the helper’s read and its rename does NOT lose its card', () => {
  // Mutant m13 removes `if (stamp() !== before) continue;`. I had called it an untestable timing
  // race. It is not: the shim makes the helper's OWN first read the trigger, so the other writer
  // lands in exactly the window the guard exists for, every run, with no timers.
  const { root } = hiveWithHelper();
  const p = ledgerPath(root);
  const other = JSON.parse(fs.readFileSync(p, 'utf8'));
  other.tasks.push(card('t-other-writer', { status: 'todo' }));
  const otherText = JSON.stringify(other, null, 2);
  const otherFile = path.join(os.tmpdir(), `t2085other-${process.pid}.json`);
  fs.writeFileSync(otherFile, otherText, 'utf8');
  const res = runHelperShimmed(root, ['set', 't-1', 'status=doing'], `
    const fs = require('fs');
    const realRead = fs.readFileSync.bind(fs);
    const realWrite = fs.writeFileSync.bind(fs);
    let seen = 0;
    fs.readFileSync = function (f, ...rest) {
      const out = realRead(f, ...rest);
      if (typeof f === 'string' && f === process.env.K_LEDGER && ++seen === 1) {
        realWrite(process.env.K_LEDGER, realRead(process.env.K_OTHER, 'utf8'), 'utf8');
      }
      return out;
    };
  `, { K_OTHER: otherFile });
  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(after.tasks.some((c) => c.id === 't-other-writer'),
    `the other writer's card must survive (exit ${res.status}): ${res.stderr}`);
  if (res.status === 0) {
    assert.equal(after.tasks.find((c) => c.id === 't-1').status, 'doing', 'and the retry applied my change too');
  } else {
    assert.equal(res.status, 5, 'or it gave up without writing');
    assert.match(res.stderr, /kept changing under me/);
  }
  fs.rmSync(otherFile, { force: true });
});

test('#5/m12 a temp file that does not read back as what was written never replaces the ledger', () => {
  // Mutant m12 removes the parse-back. The shim truncates the bytes AFTER the write and BEFORE the
  // read-back, by fd: the helper writes with fs.writeFileSync(fd, text), not by path, so a
  // path-keyed shim would intercept nothing and this test would pass while proving nothing.
  const { root } = hiveWithHelper();
  const p = ledgerPath(root);
  const before = fs.readFileSync(p, 'utf8');
  const res = runHelperShimmed(root, ['set', 't-1', 'status=doing'], `
    const fs = require('fs');
    const realOpen = fs.openSync.bind(fs);
    const realWrite = fs.writeFileSync.bind(fs);
    let tmpFd = null, tmpPath = null;
    fs.openSync = function (f, ...rest) {
      const fd = realOpen(f, ...rest);
      if (typeof f === 'string' && f.includes('.tmp-helper-')) { tmpFd = fd; tmpPath = f; }
      return fd;
    };
    fs.writeFileSync = function (target, data, ...rest) {
      if (tmpFd !== null && target === tmpFd) return realWrite(target, String(data).slice(0, 12), ...rest);
      return realWrite(target, data, ...rest);
    };
  `);
  assert.equal(res.status, 5, res.stderr);
  assert.match(res.stderr, /did not read back as the ledger I wrote/);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'the live ledger is byte-identical');
  const leftovers = fs.readdirSync(root).filter((f) => f.includes('.tmp-helper-'));
  assert.deepEqual(leftovers, [], 'and no temp file is left behind');
});

test('#5/m02 an oversize ledger is never READ by the helper, only statted', () => {
  // Mutant m02 makes the cap read the file instead of statting it. The shim counts readFileSync on
  // the ledger; the guard's whole purpose is that a 1.17 GB file is never pulled into memory.
  const { root } = hiveWithHelper();
  const p = ledgerPath(root);
  fs.writeFileSync(p, JSON.stringify({ tasks: [card('t-fat', { detail: 'x'.repeat(20000) })] }), 'utf8');
  const SHIM = `
    const fs = require('fs');
    const realRead = fs.readFileSync.bind(fs);
    let n = 0;
    fs.readFileSync = function (f, ...rest) {
      if (typeof f === 'string' && f === process.env.K_LEDGER) n++;
      return realRead(f, ...rest);
    };
    process.on('exit', () => {
      require('fs').writeFileSync(process.env.K_DIR + '/reads.txt', String(n), 'utf8');
    });
  `;
  const over = runHelperShimmed(root, ['set', 't-fat', 'status=doing'], SHIM, { CTH_TASKS_MAX_BYTES: '4096' });
  assert.notEqual(over.status, 0, 'the write is refused: ' + over.stdout);
  assert.equal(fs.readFileSync(path.join(over.dir, 'reads.txt'), 'utf8'), '0',
    'the oversize ledger was never read, only statted');
  // POSITIVE CONTROL (Kelly): this test counts reads where `f === K_LEDGER`, so if the helper's own
  // LEDGER string ever differs from ledgerPath(root) — a symlinked tmpdir, a realpath difference —
  // the counter stays 0 and this test would PASS WITH THE MUTANT. The same shim on an UNDER-cap
  // ledger must therefore count at least one read, which proves the counter is wired to the path the
  // helper actually uses. Without this, '0 reads' is indistinguishable from 'nothing was counted'.
  const { root: root2 } = hiveWithHelper();
  const under = runHelperShimmed(root2, ['set', 't-1', 'status=doing'], SHIM);
  assert.equal(under.status, 0, under.stderr);
  assert.ok(Number(fs.readFileSync(path.join(under.dir, 'reads.txt'), 'utf8')) >= 1,
    'the counter is live: an under-cap ledger IS read');
});

test('#5/K2 the helper keeps last-good current, so it cannot age into an older board', () => {
  const { root } = hiveWithHelper();
  const lg = path.join(root, 'tasks.json.last-good');
  const before = fs.readFileSync(lg, 'utf8');
  assert.equal(runHelper(root, ['set', 't-4', 'status=doing']).status, 0);
  const after = fs.readFileSync(lg, 'utf8');
  assert.notEqual(after, before, 'the copy moved with the write');
  assert.equal(after, fs.readFileSync(ledgerPath(root), 'utf8'), 'byte-identical to what it wrote');
  assert.equal(JSON.parse(after).tasks.find((t) => t.id === 't-4').status, 'doing');
  assert.equal(fs.readdirSync(root).filter((f) => f.includes('.last-good.tmp-')).length, 0, 'no temp left behind');
});

test('#5/L2 the helper applies the app’s own doneAt rules to the card it touches', () => {
  const { mgr, root } = hiveWithHelper();
  // Into done: stamped, because this is the transition (t-2006). Without this the mandated path
  // would simply stop recording doneAt, and archiving would fall back to the age clock t-2006
  // exists to replace.
  assert.equal(runHelper(root, ['set', 't-1', 'status=done']).status, 0);
  const done = JSON.parse(fs.readFileSync(ledgerPath(root), 'utf8')).tasks.find((t) => t.id === 't-1');
  assert.ok(Date.parse(done.doneAt) > 0, 'doneAt stamped on the transition');
  // Already done: never clobbered.
  const first = done.doneAt;
  assert.equal(runHelper(root, ['set', 't-1', 'assignee=oscar-mtwysxdo']).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(ledgerPath(root), 'utf8')).tasks.find((t) => t.id === 't-1').doneAt, first);
  // Out of done: dropped, exactly as stampDoneAt drops it.
  assert.equal(runHelper(root, ['set', 't-1', 'status=doing']).status, 0);
  const reopened = JSON.parse(fs.readFileSync(ledgerPath(root), 'utf8')).tasks.find((t) => t.id === 't-1');
  assert.equal('doneAt' in reopened, false);
  assert.equal(mgr.tasks().tasks.find((t) => t.id === 't-1').status, 'doing', 'and the app reads it all back');
});

test('#5/N2 a field name that reaches the prototype is refused', () => {
  const { root } = hiveWithHelper();
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const r = runHelper(root, ['set', 't-1', `${key}=x`]);
    assert.equal(r.status, 1, `${key} refused`);
    assert.match(r.stderr, /not a card field/);
  }
  assert.equal(JSON.parse(fs.readFileSync(ledgerPath(root), 'utf8')).tasks.length, 5, 'nothing was written');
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
  assert.match(hive, /hive-tasks\.cjs'\)\}" set <cardId> status=doing/);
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

// ---------------------------------------------------------------------------------------------
// The two mutants that SURVIVED the strict table on 2026-11-01, and why the tests that were
// supposed to kill them could not. Both are my bugs, and both were invisible until m02/m12 lost
// their "gap I expected" flag — which is the argument for making a table strict rather than
// explaining its survivors away.
// ---------------------------------------------------------------------------------------------

test('#5/m02 THE APP never reads an oversize ledger — counted in THIS process, where the cap lives', () => {
  // WHY THIS EXISTS. The first m02 test shims the HELPER (bin/hive-tasks.cjs) and counts its reads.
  // Mutant m02 changes `statSync(p).size` in src/main/hive.ts — the APP's cap. The helper has its
  // own guard and never runs that line, so the helper test could not fail no matter what m02 did:
  // it was measuring a different process from the one the mutant edits. Right property, wrong
  // subject. loadTs compiles hive.ts in THIS process and TypeScript emits `node_fs_1.statSync(...)`,
  // a property lookup at call time, so patching the fs module object here is seen by the cap.
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-real')]);
  const p = ledgerPath(root);
  const fat = JSON.stringify({ tasks: [card('t-fat', { detail: 'x'.repeat(20000) })] });
  fs.writeFileSync(p, fat, 'utf8');
  const realRead = fs.readFileSync.bind(fs);
  let reads = 0;
  fs.readFileSync = function (f, ...rest) {
    if (typeof f === 'string' && path.resolve(f) === path.resolve(p)) reads++;
    return realRead(f, ...rest);
  };
  try {
    withEnv('CTH_TASKS_MAX_BYTES', '4096', () => {
      const served = mgr.tasks();
      assert.deepEqual(served.tasks.map((t) => t.id), ['t-real'], 'a good board still answers');
    });
    assert.equal(reads, 0, 'the oversize ledger was STATTED, never read into memory — m02 makes this 1');
    // POSITIVE CONTROL, the same reason Kelly gave for the helper one: "0 reads" and "nothing was
    // counted" look identical. Under the cap the very same counter must move, which proves it is
    // wired to the path the cap actually stats.
    reads = 0;
    fs.writeFileSync(p, JSON.stringify({ tasks: [card('t-small')] }), 'utf8');
    withEnv('CTH_TASKS_MAX_BYTES', '4096', () => {
      assert.deepEqual(mgr.tasks().tasks.map((t) => t.id), ['t-small'], 'an under-cap ledger is served from itself');
    });
    assert.ok(reads >= 1, 'the counter is live: an under-cap ledger IS read');
  } finally {
    fs.readFileSync = realRead;
  }
});

test('#5/m12 the read-back compares the CARD COUNT, not just that the bytes parse', () => {
  // WHY THIS EXISTS. The first m12 test truncates the temp file to 12 bytes, which is not valid
  // JSON — so JSON.parse throws, the surrounding catch dies with the very message the test asserts,
  // and the test passes whether or not the length comparison exists. It pinned the catch, not the
  // check. Mutant m12 deletes only the length comparison, so the damage has to be VALID JSON with
  // a different number of cards: then nothing but that comparison can notice.
  const { root } = hiveWithHelper();
  const p = ledgerPath(root);
  const before = fs.readFileSync(p, 'utf8');
  const cardsBefore = JSON.parse(before).tasks.length;
  assert.ok(cardsBefore >= 1, 'the fixture has cards to lose');
  const res = runHelperShimmed(root, ['set', 't-1', 'status=doing'], `
    const fs = require('fs');
    const realOpen = fs.openSync.bind(fs);
    const realWrite = fs.writeFileSync.bind(fs);
    let tmpFd = null;
    fs.openSync = function (f, ...rest) {
      const fd = realOpen(f, ...rest);
      if (typeof f === 'string' && f.includes('.tmp-helper-')) tmpFd = fd;
      return fd;
    };
    fs.writeFileSync = function (target, data, ...rest) {
      // VALID JSON, zero cards: it parses, so only the count comparison can catch it.
      if (tmpFd !== null && target === tmpFd) return realWrite(target, '{"tasks":[]}', ...rest);
      return realWrite(target, data, ...rest);
    };
  `);
  assert.equal(res.status, 5, 'the write is refused by the read-back: ' + res.stderr);
  assert.match(res.stderr, new RegExp(`read back 0 cards, wrote ${cardsBefore}`),
    'and it says which count it got, which is the comparison m12 deletes');
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'the live ledger is byte-identical');
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.includes('.tmp-helper-')), [], 'no temp left behind');
});
