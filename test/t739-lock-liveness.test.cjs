'use strict';

/**
 * t-739: three holes in t-731 S1's lock liveness, from Oscar's review of 75ae15ea. S1 keeps an index.lock older than the
 * watchdog while a git that owns it is alive, and it has two ways to know: the trace our own async git leaves in .git
 * (ownGitAlive) and a /proc scan for any git whose cwd is the repo (hasLiveGitIn). Each hole blinds one of them:
 *
 *  H1  hasLiveGitIn compared /proc/<pid>/cwd, always canonical, with a raw root: the same live git was seen by the real
 *      path and missed through a symlink, silently. It is the door that covers a FOREIGN git, which leaves no trace.
 *  H2  the trace was written in place: a cut trace did not parse, was skipped (the live git became invisible), and was
 *      never cleaned up. Now it is written to a temp name and renamed; one that does not parse anyway is "unknown", judged
 *      by the pid in its file name, and removed once that pid is not a live git.
 *  H3  `at` was written and never read. Start time is in ticks since boot, so a trace that survived a reboot could match a
 *      new process with the same pid and tick. A trace from before this boot (btime, /proc/stat) is dead.
 *
 * H1 and H2 hide each other — each is covered by the OTHER door — but they compose: a root reached through a symlink plus a
 * cut trace deletes the lock of a live git. That case is pinned here end to end.
 * Red on 75ae15ea: all but "writeGitTrace leaves one whole trace", which is a sanity check (the rename leaves no temp
 * file behind), not a red: no test here can make an in-place write be caught mid-write. The harm of that write is on the
 * READ side, and the cut-trace tests pin it. Each fix, reverted alone, reddens its own tests; the composed one needs both.
 * Real git in temp dirs; Linux only (/proc). No app, no window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const HIVE = loadTs('src/main/hive.ts');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't739-'));
const SKIP = process.platform === 'linux' ? false : 'lock liveness reads /proc, which only Linux has; elsewhere it is lock age alone';
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
const settle = () => new Promise((r) => setTimeout(r, 300));

// A git that is NOT ours (in no live set of this process), sleeping in `cwd`. Killed by every test that starts one.
const orphans = new Set();
function orphanGit(cwd) {
  const child = spawn('git', ['-c', 'alias.slow=!sleep 30', 'slow'], { cwd, stdio: 'ignore' });
  orphans.add(child);
  return child;
}
const gone = (child) => new Promise((res) => { if (child.exitCode !== null || child.signalCode) res(); else child.on('exit', () => res()); });
async function kill(child) { child.kill('SIGKILL'); await gone(child); orphans.delete(child); }
test.after(() => { for (const c of orphans) c.kill('SIGKILL'); });

/** A repo, and a symlink that reaches it. */
function linkedRepo() {
  const base = fs.realpathSync(tmpDir());
  const real = path.join(base, 'real');
  fs.mkdirSync(real);
  git(real, 'init', '-q', '.');
  const link = path.join(base, 'link');
  fs.symlinkSync(real, link);
  return { real, link };
}
/** The first bytes of a trace, as a writer interrupted mid-write would leave it. */
const cutTrace = (root, pid) => {
  const file = path.join(root, '.git', `hive-git-child.${pid}.json`);
  fs.writeFileSync(file, `{"pid":${pid},"sta`);
  return file;
};

test('t-739 H1: a live git is seen through a symlink to the repo, not only through its real path', { skip: SKIP }, async () => {
  const { real, link } = linkedRepo();
  const g = orphanGit(real);
  await settle();
  assert.equal(HIVE.hasLiveGitIn(real), true, 'by the real path (this held before the fix: the control)');
  assert.equal(HIVE.hasLiveGitIn(link), true, 'and by the link to the same directory');
  await kill(g);
  assert.equal(HIVE.hasLiveGitIn(link), false, 'and it is forgotten once it ended');
});

test('t-739 H2: a CUT trace of a live git keeps it visible, and is removed once that git is dead', { skip: SKIP }, async () => {
  const { real } = linkedRepo();
  const elsewhere = linkedRepo().real; // the git runs elsewhere, so only the trace (not the /proc cwd scan) can see it
  const g = orphanGit(elsewhere);
  await settle();
  const file = cutTrace(real, g.pid);
  assert.equal(HIVE.ownGitAlive(real), true, 'a trace that does not parse is "unknown", not "absent": its pid is a live git');
  assert.equal(fs.existsSync(file), true, 'and it is kept while that git lives');
  await kill(g);
  assert.equal(HIVE.ownGitAlive(real), false, 'the pid is gone: dead');
  assert.equal(fs.existsSync(file), false, 'and the unreadable trace is cleaned up, not left forever');
});

test('t-739 H2: a cut trace whose pid is alive but is NOT git is dead, and removed', { skip: SKIP }, () => {
  const { real } = linkedRepo();
  const file = cutTrace(real, process.pid); // this node process: alive, not git
  assert.equal(HIVE.ownGitAlive(real), false);
  assert.equal(fs.existsSync(file), false);
});

test('t-739 H2: writeGitTrace leaves one whole trace and no temp file behind', { skip: SKIP }, () => {
  const { real } = linkedRepo();
  HIVE.writeGitTrace(real, process.pid, 'add');
  const names = fs.readdirSync(path.join(real, '.git')).filter((n) => n.startsWith('hive-git-child.'));
  assert.deepEqual(names, [`hive-git-child.${process.pid}.json`], 'no .tmp left over');
  const t = HIVE.readGitTraces(real)[0];
  assert.equal(t.unreadable, undefined, 'it parses');
  assert.equal(t.start, HIVE.procStartTime(process.pid));
});

test('t-739 H3: a trace written before this boot is dead, even when its pid and start time match a live git now', { skip: SKIP }, async () => {
  const boot = HIVE.bootTimeMs();
  assert.equal(typeof boot, 'number', 'btime is readable from /proc/stat on this machine');
  assert.ok(boot > 0 && boot <= Date.now());
  const { real } = linkedRepo();
  const g = orphanGit(real);
  await settle();
  // The coincidence a reboot makes possible, built on purpose: this pid, this start tick, but written before boot.
  const same = { pid: g.pid, start: HIVE.procStartTime(g.pid), arg: 'add' };
  assert.equal(HIVE.traceGitAlive({ ...same, at: Date.now() }), true, 'CONTROL: the same trace written during this boot is alive');
  assert.equal(HIVE.traceGitAlive({ ...same, at: boot - 1000 }), false, 'written before boot: dead, whatever /proc says now');
  await kill(g);
});

test('t-739 H3: an unreadable trace older than this boot (judged by its mtime) is dead too', { skip: SKIP }, async () => {
  const { real } = linkedRepo();
  const elsewhere = linkedRepo().real;
  const g = orphanGit(elsewhere);
  await settle();
  const file = cutTrace(real, g.pid);
  const before = new Date(HIVE.bootTimeMs() - 60_000);
  fs.utimesSync(file, before, before);
  assert.equal(HIVE.ownGitAlive(real), false, 'a pre-boot file cannot belong to a git of this boot, even if the pid is a git now');
  assert.equal(fs.existsSync(file), false);
  await kill(g);
});

test('t-739 H1+H2 COMPOSED: hive reached through a symlink + a cut trace + a live git -> its 7-minute-old lock is KEPT', { skip: SKIP }, async () => {
  const base = fs.realpathSync(tmpDir());
  const homeReal = path.join(base, 'home');
  fs.mkdirSync(homeReal);
  const homeLink = path.join(base, 'home-link');
  fs.symlinkSync(homeReal, homeLink);
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  const mgr = new HIVE.HiveManager(() => homeLink, undefined, { commitMode: 'async' });
  const root = path.join(homeLink, 'hive');
  mgr.writeTasks([{ id: 't-1', title: 'a card', status: 'todo', detail: '', createdAt: new Date().toISOString() }]);
  assert.equal(await mgr.flushCommits(60_000), true);

  const g = orphanGit(fs.realpathSync(root)); // the git's cwd is the REAL hive root; the manager knows it only by the link
  await settle();
  cutTrace(root, g.pid);
  const lock = path.join(root, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 7 * 60 * 1000);
  fs.utimesSync(lock, old, old);

  mgr.commit('hive: while the git lives');
  await mgr.flushCommits(60_000);
  assert.equal(fs.existsSync(lock), true, 'both doors must see the live git: its lock is older than the watchdog, and kept');

  await kill(g);
  mgr.commit('hive: after it died');
  await mgr.flushCommits(60_000);
  assert.equal(fs.existsSync(lock), false, 'dead owner, old lock: removed');
});
