'use strict';
/**
 * t-2003 (0.4.674): hive integrity, three fixes, each driven through the REAL HiveManager on a tmp hive with real git:
 *   1. a stale .git/HEAD.lock (left by a killed git) no longer blocks every later commit: it is removed, by the same rule
 *      as index.lock, and the removal is logged (sync and async). A FRESH lock, or one a live git holds, stays.
 *   2. gc.autoDetach=false: in the hive repo's own config after the first commit, and on every git the hive runs.
 *   3. an outbox message with literal line breaks inside its strings is repaired and routed, not quarantined;
 *      anything else malformed is still quarantined, and valid JSON is untouched.
 * Reimplemented from upstream 8cb110fe / dc735643 / ce684c58 (MIT, HarnessMD/munder-difflin, (c) 2026 Chaitanya Giri).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { HiveManager, repairJsonStringLineBreaks, parseOutboxJson, HIVE_GIT_LOCKS } = loadTs('src/main/hive.ts');

const HOUR = 60 * 60 * 1000;

function makeHive(t, opts) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2003-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home, undefined, opts);
  hive.ensureHive(); // git init + the first commit
  const root = path.join(home, 'hive');
  const logs = () => fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  const subjects = () => git('log', '--format=%s').stdout.split('\n');
  return { home, root, hive, logs, git, subjects };
}

function plantLock(root, name, ageMs) {
  const lock = path.join(root, '.git', name);
  fs.writeFileSync(lock, '');
  const at = new Date(Date.now() - ageMs);
  fs.utimesSync(lock, at, at);
  return lock;
}

test('t-2003: the lock list is index.lock AND HEAD.lock', () => {
  assert.deepEqual([...HIVE_GIT_LOCKS], ['index.lock', 'HEAD.lock']);
});

test('t-2003 (1) sync: a stale HEAD.lock is removed and logged, and the commit lands', (t) => {
  const h = makeHive(t);
  const lock = plantLock(h.root, 'HEAD.lock', HOUR);
  fs.writeFileSync(path.join(h.root, 'note.txt'), 'after the dead git');
  h.hive.commit('hive: after a stale HEAD.lock');
  assert.equal(fs.existsSync(lock), false, 'the stale HEAD.lock is gone');
  assert.ok(h.subjects().includes('hive: after a stale HEAD.lock'), 'and the commit is in history');
  const removed = h.logs().filter((x) => x.kind === 'stale-lock-removed');
  assert.equal(removed.length, 1);
  assert.equal(removed[0].lock, 'HEAD.lock');
  assert.equal(removed[0].mode, 'sync');
  assert.equal(removed[0].verified, 'age-only', 'sync mode says its decision rested on age alone');
  assert.ok(removed[0].ageMs >= HOUR - 5000);
});

test('t-2003 (1) sync: a FRESH HEAD.lock is left alone (the commit does not land; nothing is logged as removed)', (t) => {
  const h = makeHive(t);
  const lock = plantLock(h.root, 'HEAD.lock', 0);
  fs.writeFileSync(path.join(h.root, 'note.txt'), 'while a git holds HEAD');
  h.hive.commit('hive: under a fresh HEAD.lock');
  assert.equal(fs.existsSync(lock), true, 'a lock younger than the threshold may belong to a live git');
  assert.ok(!h.subjects().includes('hive: under a fresh HEAD.lock'));
  assert.equal(h.logs().filter((x) => x.kind === 'stale-lock-removed').length, 0);
});

test('t-2003 (1) async: a stale HEAD.lock with no live git is removed and logged; one a live git holds stays', async (t) => {
  let live = true;
  const h = makeHive(t, { commitMode: 'async', isLiveGit: () => live });
  await h.hive.flushCommits(60_000); // the init commit
  const lock = plantLock(h.root, 'HEAD.lock', HOUR);
  fs.writeFileSync(path.join(h.root, 'note.txt'), 'a');
  h.hive.commit('hive: a live git holds HEAD');
  await h.hive.flushCommits(60_000);
  assert.equal(fs.existsSync(lock), true, 'old, but a live git holds it: kept');
  assert.equal(h.logs().filter((x) => x.kind === 'stale-lock-removed').length, 0);

  live = false;
  fs.writeFileSync(path.join(h.root, 'note.txt'), 'b');
  h.hive.commit('hive: the holder is gone');
  await h.hive.flushCommits(60_000);
  assert.equal(fs.existsSync(lock), false, 'old and nobody holds it: removed');
  assert.ok(h.subjects().includes('hive: the holder is gone'));
  const removed = h.logs().filter((x) => x.kind === 'stale-lock-removed');
  assert.equal(removed.length, 1);
  assert.equal(removed[0].lock, 'HEAD.lock');
  assert.equal(removed[0].mode, 'async');
});

test('t-2003 (2): the hive repo has gc.autoDetach=false after the first commit, and maintenance says so', (t) => {
  const h = makeHive(t);
  assert.equal(h.git('config', '--local', '--get', 'gc.autoDetach').stdout.trim(), 'false');
  const m = h.logs().find((x) => x.kind === 'hive-repo-maintenance');
  assert.equal(m.ok, true);
  assert.equal(m.gcAutoDetach, true);
});

test('t-2003 (2): every git the hive runs (sync and async) carries -c gc.autoDetach=false', { skip: process.platform === 'win32' }, async (t) => {
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(realGit, 'git on PATH');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't2003-bin-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const argLog = path.join(bin, 'args.log');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${argLog}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; });

  makeHive(t); // sync: init + first commit
  const a = makeHive(t, { commitMode: 'async', isLiveGit: () => false });
  await a.hive.flushCommits(60_000);
  const calls = fs.readFileSync(argLog, 'utf8').split('\n').filter(Boolean);
  assert.ok(calls.some((c) => / commit /.test(` ${c} `)), 'the wrapper saw the commits');
  assert.ok(calls.length >= 6);
  for (const c of calls) assert.ok(c.startsWith('-c commit.gpgsign=false -c gc.autoDetach=false '), `git ${c}`);
});

test('t-2003 (3) unit: only line breaks INSIDE strings are escaped; escapes and structure are respected', () => {
  assert.deepEqual(repairJsonStringLineBreaks('{\n  "a": "x"\n}'), { text: '{\n  "a": "x"\n}', changed: false },
    'line breaks between tokens are whitespace: untouched');
  assert.deepEqual(repairJsonStringLineBreaks('{"a":"l1\nl2\r\nl3"}'), { text: '{"a":"l1\\nl2\\r\\nl3"}', changed: true });
  // an escaped quote does not end the string, so the break after it is still inside it; an escaped backslash does not
  // escape the quote that follows it, so the break after that quote is outside.
  assert.equal(repairJsonStringLineBreaks('{"a":"q\\"\nr","b":"s\\\\"\n}').text, '{"a":"q\\"\\nr","b":"s\\\\"\n}');
  assert.deepEqual(JSON.parse(repairJsonStringLineBreaks('{"a":"q\\"\nr","b":"s\\\\"\n}').text), { a: 'q"\nr', b: 's\\' });
  assert.deepEqual(repairJsonStringLineBreaks(''), { text: '', changed: false }, 'empty input');
  assert.deepEqual(parseOutboxJson('{"a":1}'), { value: { a: 1 }, repaired: false });
  assert.throws(() => parseOutboxJson('{ not json'), SyntaxError, 'nothing to repair: the original error');
  assert.throws(() => parseOutboxJson('{"a":"x\ny"'), SyntaxError, 'repaired but still broken: the original error');
});

function routerHive(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2003r-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  const agents = { god: { id: 'god', name: 'god', provider: 'claude' }, sender: { id: 'sender', name: 'Sender', provider: 'claude' } };
  for (const id of Object.keys(agents)) {
    fs.mkdirSync(path.join(root, 'agents', id, 'outbox', '.sent'), { recursive: true });
    fs.mkdirSync(path.join(root, 'agents', id, 'inbox', '.done'), { recursive: true });
  }
  fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify({ godId: 'god', agents }));
  const hive = new HiveManager(() => home);
  const logPath = path.join(root, 'log.jsonl');
  const logs = () => (fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const post = (file, raw) => fs.writeFileSync(path.join(root, 'agents', 'sender', 'outbox', file), raw);
  const sent = () => fs.readdirSync(path.join(root, 'agents', 'sender', 'outbox', '.sent'));
  const godInbox = () => fs.readdirSync(path.join(root, 'agents', 'god', 'inbox')).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(root, 'agents', 'god', 'inbox', f), 'utf8')));
  return { hive, logs, post, sent, godInbox };
}

test('t-2003 (3) router: a hand-written message with LF and CRLF in its body is repaired, routed and logged', (t) => {
  const r = routerHive(t);
  r.post('lf.json', '{\n  "to": "god",\n  "act": "inform",\n  "subject": "multi-line",\n  "body": "line one\nline two\r\nline three"\n}\n');
  r.hive.routeOnce();
  assert.ok(r.sent().includes('lf.json'), 'archived as sent, not bad-*');
  const got = r.godInbox().find((m) => m.subject === 'multi-line');
  assert.ok(got, 'delivered to god');
  assert.equal(got.body, 'line one\nline two\r\nline three', 'the line breaks survive as line breaks');
  const rep = r.logs().filter((x) => x.kind === 'outbox-repair');
  assert.equal(rep.length, 1);
  assert.deepEqual({ from: rep[0].from, file: rep[0].file, repair: rep[0].repair }, { from: 'sender', file: 'lf.json', repair: 'literal-line-break' });
  assert.equal(r.logs().filter((x) => x.kind === 'quarantine').length, 0);
});

test('t-2003 (3) router: valid JSON is not "repaired"; structural damage is still quarantined, and does not block the next file', (t) => {
  const r = routerHive(t);
  r.post('a-ok.json', JSON.stringify({ to: 'god', act: 'inform', subject: 'valid', body: 'one\ntwo' }));
  r.post('b-broken.json', '{"to":"god","act":"inform","subject":"broken","body":"x\ny"');
  r.post('c-after.json', JSON.stringify({ to: 'god', act: 'inform', subject: 'after the bad one', body: 'z' }));
  r.hive.routeOnce();
  assert.equal(r.logs().filter((x) => x.kind === 'outbox-repair').length, 0, 'neither the valid nor the unrepairable file counts as repaired');
  assert.ok(r.sent().includes('bad-b-broken.json'), 'still quarantined');
  assert.ok(r.logs().some((x) => x.kind === 'quarantine' && x.file === 'b-broken.json'));
  const subjects = r.godInbox().map((m) => m.subject);
  assert.ok(subjects.includes('valid') && subjects.includes('after the bad one'));
  assert.ok(!subjects.includes('broken'));
});

// Jim's gap on f890906a: the retry regexes in commitSync (hive.ts) and HiveCommitter were uncovered; an index-only revert
// stayed green. A git wrapper lets a FRESH HEAD.lock (fresh = not removable as stale) be held for exactly one commit attempt:
// that attempt fails with git's real "Unable to create '.../HEAD.lock'" error and the holder then lets go. The commit lands
// only if that error is treated as a lock error and retried; without the retry it is a non-lock failure and gives up.
function holdHeadLockForOneCommit(t) {
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't2003-hold-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const held = path.join(bin, 'held.log');
  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/bin/sh',
    `case " $* " in *" commit "*) if [ -e .git/HEAD.lock ]; then '${realGit}' "$@"; rc=$?; echo "$rc" >> '${held}'; rm -f .git/HEAD.lock; exit $rc; fi;; esac`,
    `exec '${realGit}' "$@"`, ''
  ].join('\n'), { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
  t.after(() => { process.env.PATH = oldPath; });
  return { heldAttempts: () => (fs.existsSync(held) ? fs.readFileSync(held, 'utf8').split('\n').filter(Boolean) : []) };
}

test('t-2003 (1) sync retry: a commit that hits a HEAD.lock held for one attempt is retried and lands', { skip: process.platform === 'win32' }, (t) => {
  const h = makeHive(t);
  const hold = holdHeadLockForOneCommit(t);
  plantLock(h.root, 'HEAD.lock', 0);
  fs.writeFileSync(path.join(h.root, 'note.txt'), 'x');
  h.hive.commit('hive: after a held HEAD.lock (sync)');
  assert.deepEqual(hold.heldAttempts(), ['128'], 'exactly one attempt met the held lock, and git refused it');
  assert.ok(h.subjects().includes('hive: after a held HEAD.lock (sync)'), 'the retry committed');
  const e = h.logs().filter((x) => x.kind === 'commit' && x.msg === 'hive: after a held HEAD.lock (sync)').pop();
  assert.equal(e.result, 'committed');
  assert.equal(e.attempts, 2);
});

test('t-2003 (1) async retry: the same, through HiveCommitter', { skip: process.platform === 'win32' }, async (t) => {
  const h = makeHive(t, { commitMode: 'async', isLiveGit: () => false });
  await h.hive.flushCommits(60_000);
  const hold = holdHeadLockForOneCommit(t);
  plantLock(h.root, 'HEAD.lock', 0);
  fs.writeFileSync(path.join(h.root, 'note.txt'), 'x');
  h.hive.commit('hive: after a held HEAD.lock (async)');
  await h.hive.flushCommits(60_000);
  assert.deepEqual(hold.heldAttempts(), ['128']);
  assert.ok(h.subjects().includes('hive: after a held HEAD.lock (async)'), 'the retry committed');
  const e = h.logs().filter((x) => x.kind === 'commit' && x.msg === 'hive: after a held HEAD.lock (async)').pop();
  assert.equal(e.result, 'committed');
  assert.equal(e.attempts, 2);
});
