'use strict';

/**
 * t-2089 — a synchronous git call could not return a ledger over 1 MiB, and said nothing about it.
 *
 * Found by Kelly as an aside while reviewing t-2085 (research/munder-difflin/review-t-2085-kelly.md,
 * L1): `HiveManager.git` runs `spawnSync` with no `maxBuffer`, so it gets Node's default of 1 MiB.
 * Going past that is not a truncated read — it is an ENOBUFS **error**, with `status` null and
 * `stderr` empty. The old line mapped that to `{ ok: false, out: '', err: '' }`, which every caller
 * reads as "git said no".
 *
 * The call that matters is `git show HEAD:tasks.json`, the restore source t-529, t-761 and t-2085 all
 * lean on. So on any floor whose ledger passed 1 MiB, restore-from-HEAD was silently unavailable:
 * a corrupt ledger served an empty board (or an older aside) and nothing in the log said why. This
 * floor's own ledger is 433 KB, so it is not far away, and a ledger grows with the team.
 *
 * Two halves, both executed:
 *   - the buffer is big enough, derived from the ledger cap so raising the cap cannot reintroduce
 *     the bug, and a >1 MiB ledger really does come back from HEAD;
 *   - when a git call DOES fail for a reason that is not git's answer (ENOBUFS, ENOENT, a timeout),
 *     it is named in the log instead of looking like a refusal.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const HIVE = loadTs('src/main/hive.ts');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't2089-'));

function makeHive() {
  const home = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  return { mgr: new HIVE.HiveManager(() => home), root: path.join(home, 'hive') };
}
const card = (id, extra = {}) => ({ id, title: `card ${id}`, status: 'todo', detail: '', createdAt: '2026-10-31T00:00:00.000Z', ...extra });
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
/** ~1.6 MB of cards: comfortably past Node's 1 MiB default, which is the whole point. */
const bigLedger = (n = 1200) => Array.from({ length: n }, (_, i) => card(`t-${i}`, { detail: 'x'.repeat(1200) }));

test('t-2089 the buffer is derived from the ledger cap, and never smaller than 64 MiB', () => {
  withEnv('CTH_TASKS_MAX_BYTES', undefined, () => {
    assert.equal(HIVE.gitSyncMaxBuffer(), 64 * 1024 * 1024, 'the floor, with the default 32 MB cap');
  });
  // A floor that raises the cap must not be left with a buffer that cannot carry its own ledger.
  withEnv('CTH_TASKS_MAX_BYTES', String(100 * 1024 * 1024), () => {
    assert.equal(HIVE.gitSyncMaxBuffer(), 200 * 1024 * 1024);
  });
  withEnv('CTH_TASKS_MAX_BYTES', String(1024), () => {
    assert.equal(HIVE.gitSyncMaxBuffer(), 64 * 1024 * 1024, 'a small cap does not shrink it');
  });
  // Kelly P3-1 (KG4): her mutant replaced `Math.min(test, real)` with `return test` and SURVIVED —
  // the N1 fix she asked for was not pinned by anything. The seam may only LOWER the buffer, which
  // is what the comment claims and now what a test enforces: a seam that could RAISE it would let a
  // green run hide a real ENOBUFS, the exact silence this card exists to end.
  withEnv('CTH_TEST_GIT_MAX_BUFFER', '1e12', () => {
    assert.equal(HIVE.gitSyncMaxBuffer(), 64 * 1024 * 1024, 'the seam cannot raise the buffer above the derived value');
  });
  withEnv('CTH_TEST_GIT_MAX_BUFFER', '64', () => {
    assert.equal(HIVE.gitSyncMaxBuffer(), 64, 'and it can still lower it, which is what the tests need it for');
  });
  for (const junk of ['0', '-1', 'abc', '', 'Infinity', 'NaN']) {
    withEnv('CTH_TEST_GIT_MAX_BUFFER', junk, () => {
      assert.equal(HIVE.gitSyncMaxBuffer(), 64 * 1024 * 1024, `junk seam ${JSON.stringify(junk)} is ignored, not obeyed`);
    });
  }
});

test('t-2089 NEGATIVE CONTROL: the default buffer really is the bug — same command, two buffers', () => {
  // This is the measurement the fix rests on. Without it, the test below could pass for any reason.
  const { mgr, root } = makeHive();
  mgr.writeTasks(bigLedger());
  const size = fs.statSync(path.join(root, 'tasks.json')).size;
  assert.ok(size > 1024 * 1024, `the fixture is past the default buffer (${size} bytes)`);
  const show = (maxBuffer) => spawnSync('git', ['show', 'HEAD:tasks.json'], { cwd: root, encoding: 'utf8', maxBuffer });
  const dflt = show(1024 * 1024);                       // Node's default, i.e. the old behaviour
  assert.equal(dflt.status, null, 'no exit status: it did not fail, it was cut off');
  assert.equal(dflt.error?.code, 'ENOBUFS', 'and the reason lives in `error`, not in stderr');
  assert.equal(dflt.stderr, '', 'which is exactly why the old code could report nothing');
  const wide = show(HIVE.gitSyncMaxBuffer());
  assert.equal(wide.status, 0);
  assert.equal(JSON.parse(wide.stdout).tasks.length, 1200, 'the whole ledger comes back');
});

test('t-2089 a ledger over 1 MiB is restored from HEAD, which is what silently stopped working', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks(bigLedger());                           // writes AND commits: HEAD holds it
  const p = path.join(root, 'tasks.json');
  // HEAD must be the only candidate, or this would pass through t-2085's last-good instead and
  // prove nothing about the git call.
  fs.rmSync(path.join(root, 'tasks.json.last-good'), { force: true });
  fs.writeFileSync(p, '{"tasks":[{"id":"t-0"', 'utf8');   // stable garbage, nobody writing
  const served = mgr.tasks();
  assert.equal(served.tasks.length, 1200, 'the board came back from HEAD');
  assert.equal(served.tasks[0].id, 't-0');
  const corrupt = events(root, 'tasks-corrupt');
  assert.equal(corrupt[corrupt.length - 1].from, 'head');
  assert.equal(events(root, 'git-failed').length, 0, 'and nothing failed on the way');
});

test('t-2089 a git call that fails for a reason that is not git’s answer says so, by name', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-in-head')]);
  const p = path.join(root, 'tasks.json');
  fs.rmSync(path.join(root, 'tasks.json.last-good'), { force: true });
  fs.writeFileSync(p, '{"tasks":[{"id":"t-in-head"', 'utf8');
  // The seam exists for exactly this: executing the ENOBUFS branch without minting 64 MB.
  withEnv('CTH_TEST_GIT_MAX_BUFFER', '64', () => {
    const served = mgr.tasks();
    assert.deepEqual(served.tasks, [], 'nothing could be restored — that part is honest');
    const failed = events(root, 'git-failed');
    assert.ok(failed.length >= 1, 'the failure is in the log');
    assert.equal(failed[0].code, 'ENOBUFS');
    assert.match(failed[0].op, /show/, 'and it names which call');
    // Kelly P3-2 (KG6): her mutant returned an EMPTY err on a spawn error and survived — the log
    // was pinned but the value handed back to the CALLER was not. An empty err is exactly what the
    // old code did, and it is what every caller reads as "git said no".
    const direct = mgr.git(['show', 'HEAD:tasks.json'], root);
    assert.equal(direct.ok, false);
    assert.match(direct.err, /ENOBUFS/, 'the caller is told the failure class by name, not handed an empty string');
  });
  // Without the seam the same state restores fine: the log line above was about the buffer, not
  // about the ledger or the repo.
  const again = makeHive();
  again.mgr.writeTasks([card('t-in-head')]);
  fs.rmSync(path.join(again.root, 'tasks.json.last-good'), { force: true });
  fs.writeFileSync(path.join(again.root, 'tasks.json'), '{"tasks":[{"id":"t-in-head"', 'utf8');
  assert.equal(again.mgr.tasks().tasks.length, 1);
  assert.equal(events(again.root, 'git-failed').length, 0);
});

test('t-2089 P3: a repeated failure is ONE line per op+code, and a different op still gets its own', () => {
  // Kelly's P3. The dedupe key is op+code against the LAST failure, so this test has to show both
  // halves: that a repeat is silent, and that the dedupe is "not twice in a row" rather than "once
  // per process lifetime" — a recurring failure that stopped being reported would be the same
  // silence this card exists to end, just quieter.
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-dup')]);
  withEnv('CTH_TEST_GIT_MAX_BUFFER', '64', () => {
    mgr.git(['show', 'HEAD:tasks.json'], root);
    mgr.git(['show', 'HEAD:tasks.json'], root);
    mgr.git(['show', 'HEAD:tasks.json'], root);
    let failed = events(root, 'git-failed');
    assert.equal(failed.length, 1, 'three identical failures, one line');
    assert.equal(failed[0].code, 'ENOBUFS');
    assert.equal(failed[0].op, 'show HEAD:tasks.json');

    mgr.git(['show', 'HEAD'], root);                  // same code, DIFFERENT op
    failed = events(root, 'git-failed');
    assert.equal(failed.length, 2, 'a different op is a different failure and says so');
    assert.equal(failed[1].op, 'show HEAD');

    mgr.git(['show', 'HEAD:tasks.json'], root);       // the first op, after something intervened
    failed = events(root, 'git-failed');
    assert.equal(failed.length, 3, 'still reporting: the dedupe suppresses a repeat, never the fact');
  });
});

test('t-2089 SOURCE CHECK: the one sync git call site carries the buffer, leaves t-731’s pinned line intact, and reports its errors', () => {
  const hv = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive.ts'), 'utf8');
  assert.equal(hv.split('maxBuffer: gitSyncMaxBuffer()').length - 1, 1, 'exactly one sync call site carries the buffer');
  // t-731 pins this exact substring in this same file and asserts it matches ONCE. My first
  // attempt inserted maxBuffer INTO the middle of it, which made their anchor 0 and failed another
  // card's test — found by a suite run 50 minutes after I wrote it. Pinning it here as well turns
  // their pin into MY red light, in my own file, in seconds. A stacked card is supposed to keep its
  // parents' checks working; this is the cheapest way to notice when it does not.
  const T731_ANCHOR = "timeout: 8000, env: { ...process.env, LC_ALL: 'C' }";
  assert.equal(hv.split(T731_ANCHOR).length - 1, 1,
    `t-731's pinned options line must survive verbatim (and exactly once): ${T731_ANCHOR}`);
  assert.match(hv, /if \(res\.error\) \{/);
  assert.match(hv, /kind: 'git-failed', op, code/);
  // runGitAsync streams into strings and has no maxBuffer to hit, so it is deliberately untouched.
  const asyncFn = hv.slice(hv.indexOf('export function runGitAsync'), hv.indexOf('export function runGitAsync') + 1200);
  assert.doesNotMatch(asyncFn, /maxBuffer/, 'the async path has no buffer limit to raise');
});
