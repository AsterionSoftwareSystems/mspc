'use strict';

/**
 * CODEX ACCOUNTS (t-676) — the codex counterpart of the Claude accounts model
 * (t-480): a codex hive agent runs on a chosen account; the registry records
 * it; nothing in the code ever reads, prints, copies, moves or deletes a
 * credential file. The app only ever POINTS (symlinks the isolated CODEX_HOME's
 * auth.json at the account's auth.json) and probes login state by file
 * EXISTENCE. An account IS a directory under ~/.codex-accounts/<name>/;
 * ~/.codex stays the default account. The registry IS the filesystem — there
 * is no app-side list; v1 had no remove, t-696 added the app-managed add/remove
 * (add = mkdir the EMPTY dir, remove = move it into ~/.codex-accounts/.trash;
 * rename is still not built).
 *
 * WHAT THIS PROVES (all against synthetic tmp homes, load-ts like t-484/t-673):
 *  - the sanitize → resolve → list → link-plan chain in shared/codexAccounts.ts,
 *    including EVERY branch of the t-676 link decision table;
 *  - the IPC surface (main/codexAccounts.ts): channels, the login argv handed to
 *    the spawn dep, and the EMPTY-0700-dir creation for a not-yet-existing
 *    account (an empty dir is not a credential);
 *  - installCodexHooks is account-aware end to end (hive-level, via the same
 *    $HOME redirect hive-hook-node.test.cjs uses — no real homedir is touched);
 *  - the wiring: main/index.ts registration, preload surface, the renderer
 *    blocks/pickers (static, same convention as t484-provider-accounts).
 *
 * WHAT THIS DOES NOT PROVE: that `codex login` completes a real login (no CLI
 * runs here), or that a garbage-byte auth.json placeholder behaves like a real
 * credential (it is an EXISTENCE MARKER only — its contents are never read,
 * by construction, and the static guard below pins that).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const shared = loadTs('src/shared/codexAccounts.ts');
const { sanitizeCodexAccountName: sanitize, listCodexAccounts } = shared;
const main = loadTs('src/main/codexAccounts.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

/** A tmp home with an EMPTY-CODED marker file — existence only, contents are
 *  garbage bytes that no code path may ever open (the static guard pins that). */
function fakeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't676-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

const touchAuth = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'auth.json'), Buffer.from([0x00, 0xff, 0xfe, 0x7f, 0x13, 0x37]));
};

// ── sanitizeCodexAccountName ────────────────────────────────────────────────

test('sanitize: a plain slug passes through', () => {
  assert.equal(shared.sanitizeCodexAccountName('work'), 'work');
  assert.equal(shared.sanitizeCodexAccountName('cuenta-2'), 'cuenta-2');
  assert.equal(shared.sanitizeCodexAccountName('x_y-z9'), 'x_y-z9');
  assert.equal(shared.sanitizeCodexAccountName('a'), 'a');
});

test('sanitize: uppercase is lowercased (the operator\'s "Work" folder is the work account)', () => {
  assert.equal(shared.sanitizeCodexAccountName('Work'), 'work');
  assert.equal(shared.sanitizeCodexAccountName('  MIXED_case-1 '), 'mixed_case-1');
});

test('sanitize: path traversal and separators are rejected, not escaped', () => {
  for (const bad of ['..', '.', '../x', 'a/../b', 'a/b', 'a\\b', '/abs', 'a b', 'a.b', '.hidden', '', '   ', '-lead', '_lead']) {
    assert.equal(shared.sanitizeCodexAccountName(bad), null, `"${bad}" must be null`);
  }
  assert.equal(shared.sanitizeCodexAccountName(null), null);
  assert.equal(shared.sanitizeCodexAccountName(undefined), null);
  assert.equal(shared.sanitizeCodexAccountName(42), null);
});

// ── resolveCodexAccountDir ──────────────────────────────────────────────────

test('resolve: undefined / null / "default" all mean the global ~/.codex (dir null)', () => {
  const home = '/fake/home';
  assert.deepEqual(shared.resolveCodexAccountDir(undefined, home), { ok: true, dir: null });
  assert.deepEqual(shared.resolveCodexAccountDir(null, home), { ok: true, dir: null });
  assert.deepEqual(shared.resolveCodexAccountDir('default', home), { ok: true, dir: null });
});

test('resolve: a named account resolves to its dir under the accounts root', () => {
  const home = '/fake/home';
  assert.deepEqual(shared.resolveCodexAccountDir('work', home), { ok: true, dir: path.join(home, '.codex-accounts', 'work') });
  // uppercase resolves to the SAME lowercased dir — one account, one dir
  assert.deepEqual(shared.resolveCodexAccountDir('WORK', home), { ok: true, dir: path.join(home, '.codex-accounts', 'work') });
});

test('resolve: an invalid name is not ok, with the code, and never a path', () => {
  const r = shared.resolveCodexAccountDir('../escape', '/fake/home');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'invalid-name', 'the refusal is a machine-readable CODE, never an English sentence in shared — the human text is composed at the user-facing consumption point via mainT');
});

// ── listCodexAccounts ───────────────────────────────────────────────────────

test('list: an empty home yields just the synthetic default entry (missing-dir)', (t) => {
  const home = fakeHome(t);
  const list = shared.listCodexAccounts(home);
  assert.deepEqual(list, [{ name: 'default', dir: path.join(home, '.codex'), login: 'missing-dir' }]);
});

test('list: login states are judged by auth.json EXISTENCE only (garbage-byte markers)', (t) => {
  const home = fakeHome(t);
  touchAuth(path.join(home, '.codex')); // global default logged in
  const root = path.join(home, '.codex-accounts');
  touchAuth(path.join(root, 'alpha')); // logged in
  fs.mkdirSync(path.join(root, 'beta'), { recursive: true }); // dir exists, no auth.json → logged out
  const list = shared.listCodexAccounts(home);
  assert.deepEqual(list.map((e) => [e.name, e.login]), [
    ['default', 'logged-in'],
    ['alpha', 'logged-in'],
    ['beta', 'logged-out']
  ]);
});

test('list: a loose file, an invalidly named dir and a dot-dir are not accounts', (t) => {
  const home = fakeHome(t);
  const root = path.join(home, '.codex-accounts');
  fs.mkdirSync(path.join(root, 'real'), { recursive: true });
  fs.writeFileSync(path.join(root, 'notes.txt'), 'not an account');
  fs.mkdirSync(path.join(root, 'Bad Name'), { recursive: true }); // sanitize rejects it — cannot be assigned or linked
  fs.mkdirSync(path.join(root, '.hidden'), { recursive: true });
  const names = shared.listCodexAccounts(home).map((e) => e.name);
  assert.deepEqual(names, ['default', 'real']);
});

// ── codexAuthLinkPlan: EVERY branch of the t-676 decision table ─────────────

test('plan: no account (undefined / null / default) links the global auth.json — today\'s behavior', (t) => {
  const home = fakeHome(t);
  const globalAuth = path.join(home, '.codex', 'auth.json');
  for (const account of [undefined, null, 'default']) {
    assert.deepEqual(shared.codexAuthLinkPlan(account, home), { action: 'link', src: globalAuth }, String(account));
  }
});

test('plan: named account, dir exists, auth.json exists → link the ACCOUNT\'s auth.json', (t) => {
  const home = fakeHome(t);
  const accountAuth = path.join(home, '.codex-accounts', 'work', 'auth.json');
  touchAuth(path.dirname(accountAuth));
  const plan = shared.codexAuthLinkPlan('work', home);
  assert.deepEqual(plan, { action: 'link', src: accountAuth });
});

test('plan: named account, dir exists, NO auth.json yet → skip — NO link, NO fallback (honest logged-out)', (t) => {
  const home = fakeHome(t);
  fs.mkdirSync(path.join(home, '.codex-accounts', 'work'), { recursive: true });
  assert.deepEqual(shared.codexAuthLinkPlan('work', home), { action: 'skip' });
});

test('plan: named account, dir MISSING → fallback-default to the global link, loud about it', (t) => {
  const home = fakeHome(t);
  const plan = shared.codexAuthLinkPlan('ghost', home);
  assert.equal(plan.action, 'fallback-default');
  assert.equal(plan.src, path.join(home, '.codex', 'auth.json'));
  assert.equal(plan.requested, 'ghost');
  assert.match(plan.warning, /"ghost"/);
  assert.match(plan.warning, /default Codex login/);
});

test('plan: INVALID name → fallback-default, keeping the raw requested name in the warning', (t) => {
  const home = fakeHome(t);
  const plan = shared.codexAuthLinkPlan('../escape', home);
  assert.equal(plan.action, 'fallback-default');
  assert.equal(plan.src, path.join(home, '.codex', 'auth.json'));
  assert.equal(plan.requested, '../escape');
  assert.match(plan.warning, /not a valid account name/);
});

test('plan: uppercase account name links the LOWERCASE dir (one account, one dir)', (t) => {
  const home = fakeHome(t);
  const accountAuth = path.join(home, '.codex-accounts', 'work', 'auth.json');
  touchAuth(path.dirname(accountAuth));
  const plan = shared.codexAuthLinkPlan('WORK', home);
  assert.deepEqual(plan, { action: 'link', src: accountAuth });
});

// ── the module never reads or deletes a credential (static, like t-484) ─────

test('shared/codexAccounts.ts opens no file: existence + readdir only, no read/write/delete primitives', () => {
  const src = read('src/shared/codexAccounts.ts');
  assert.match(src, /from 'node:fs';/);
  assert.doesNotMatch(src, /readFile|createReadStream|openSync|readSync|rmSync|unlink|rmdir|writeFile|copyFile|cpSync|renameSync/,
    'nothing here may read, write, copy, move or delete — existsSync/readdirSync only');
});

// t-696: main now also MOVES an account DIR into .trash on the app's own remove
// action (god's ruling: rename, never rm). The static guard keeps forbidding
// every read/write/copy primitive AND every delete primitive; mkdir + rename are
// the only mutations, and lstat/realpath are metadata-only (the symlink check).
test('main/codexAccounts.ts only mkdirs EMPTY account dirs and renames one into .trash — no read, no write, no copy, no delete', () => {
  const src = read('src/main/codexAccounts.ts');
  assert.match(src, /import \{ existsSync, lstatSync, mkdirSync, realpathSync, renameSync \} from 'node:fs';/);
  assert.doesNotMatch(src, /readFile|createReadStream|openSync|readdir|unlink|rmdir|rmSync|writeFile|copyFile/);
});

// ── the IPC surface: fake ipcMain, same recorder pattern as t-484 ───────────

test('registerCodexAccountIpc: the two channels, and the login argv is codex\'s OWN verified one', (t) => {
  const home = fakeHome(t);
  const handlers = {};
  let captured = null;
  main.registerCodexAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => home,
    spawnLogin: (_evt, p) => { captured = p; return { ok: true, ptyId: 'codex-login-1' }; }
  });
  assert.deepEqual(Object.keys(handlers).sort(), ['accounts:codexAdd', 'accounts:codexList', 'accounts:codexLogin', 'accounts:codexRemove', 'accounts:codexRename'] /* t-948: naming an account */);

  fs.mkdirSync(path.join(home, '.codex-accounts', 'work'), { recursive: true });
  const res = handlers['accounts:codexLogin']({}, 'work');
  assert.deepEqual(res, { ok: true, ptyId: 'codex-login-1' });
  assert.deepEqual(captured, { account: 'work', dir: path.join(home, '.codex-accounts', 'work'), command: 'codex', args: ['login'] });
});

test('IPC login: a MISSING account dir is created EMPTY (0700) for the CLI to log into — then the login spawns', (t) => {
  const home = fakeHome(t);
  const handlers = {};
  let captured = null;
  main.registerCodexAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => home,
    spawnLogin: (_evt, p) => { captured = p; return { ok: true, ptyId: 'codex-login-2' }; }
  });
  const dir = path.join(home, '.codex-accounts', 'brand-new');
  assert.equal(fs.existsSync(dir), false);
  handlers['accounts:codexLogin']({}, 'brand-new');
  assert.equal(fs.existsSync(dir), true, 'the empty dir exists now');
  assert.equal(fs.readdirSync(dir).length, 0, 'it is EMPTY — nothing credential-shaped was written');
  // NTFS has no POSIX mode bits — fs.mkdirSync's mode option is a no-op on
  // win32, so this assertion cannot hold there (t-2154).
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'mode 0700');
  }
  assert.equal(captured.dir, dir);
  assert.equal(captured.args[0], 'login');
});

test('IPC login: the default account logs into the global ~/.codex; an invalid name refuses without spawning', (t) => {
  const home = fakeHome(t);
  const handlers = {};
  let spawns = 0;
  main.registerCodexAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => home,
    spawnLogin: () => { spawns++; return { ok: true, ptyId: 'x' }; }
  });
  const dflt = handlers['accounts:codexLogin']({}, 'default');
  assert.equal(dflt.ok, true);
  assert.equal(spawns, 1);
  const bad = handlers['accounts:codexLogin']({}, '../escape');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not a valid account name/);
  assert.equal(spawns, 1, 'an invalid name must not spawn anything');
  const notStr = handlers['accounts:codexLogin']({}, 42);
  assert.equal(notStr.ok, false);
});

test('IPC list: hands back the shared listing for the injected home', (t) => {
  const home = fakeHome(t);
  touchAuth(path.join(home, '.codex-accounts', 'work'));
  const handlers = {};
  main.registerCodexAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => home,
    spawnLogin: () => ({ ok: true, ptyId: 'x' })
  });
  const list = handlers['accounts:codexList']();
  assert.deepEqual(list.map((e) => [e.name, e.login]), [['default', 'missing-dir'], ['work', 'logged-in']]);
});

// ── hive level: installCodexHooks is account-aware ($HOME redirect, like ────
// ── hive-hook-node.test.cjs — the real homedir is never touched) ────────────

/** A hive rooted at a tmp harness home, with the PROCESS home redirected to a
 *  tmp OS home so installCodexHooks' homedir() calls resolve inside the test. */
function makeHive(t) {
  const harness = fs.mkdtempSync(path.join(os.tmpdir(), 't676-hive-'));
  t.after(() => fs.rmSync(harness, { recursive: true, force: true }));
  fs.mkdirSync(path.join(harness, 'hive'), { recursive: true });
  const hive = new HiveManager(() => harness);
  const realHome = process.env.HOME;
  const realProfile = process.env.USERPROFILE;
  const osHome = fs.mkdtempSync(path.join(os.tmpdir(), 't676-oshome-'));
  t.after(() => fs.rmSync(osHome, { recursive: true, force: true }));
  process.env.HOME = osHome;
  process.env.USERPROFILE = osHome; // os.homedir() reads USERPROFILE, not HOME, on win32 (t-2154)
  t.after(() => {
    if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
    if (realProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = realProfile;
  });
  assert.equal(os.homedir(), osHome, 'home redirect failed — aborting before touching the real home');
  const agentDir = path.join(harness, 'hive', 'agents', 'a1');
  const logs = () => {
    const p = path.join(harness, 'hive', 'log.jsonl');
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  return { harness, osHome, agentDir, hive, logs };
}

const authLinkOf = (agentDir) => {
  const dest = path.join(agentDir, '.codex', 'auth.json');
  return fs.existsSync(dest) ? fs.realpathSync(dest) : null;
};

test('installCodexHooks: a named account with auth.json links the AGENT\'s CODEX_HOME at the ACCOUNT\'s auth.json', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  touchAuth(path.join(osHome, '.codex')); // global login also present — must NOT win
  const accountAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  touchAuth(path.dirname(accountAuth));
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), accountAuth, 'auth.json links to the account dir, not ~/.codex');
  assert.ok(!logs().some((l) => l.kind === 'account-fallback'), 'no fallback was logged');
});

test('installCodexHooks: an account dir with NO auth.json gets NO link at all — honest logged-out, no fallback', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  touchAuth(path.join(osHome, '.codex')); // the global login EXISTS — linking it would be a silent fallback
  fs.mkdirSync(path.join(osHome, '.codex-accounts', 'work'), { recursive: true });
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), null, 'no auth.json link was created');
  assert.ok(!logs().some((l) => l.kind === 'account-fallback'), 'skip is not a fallback — nothing to announce');
});

test('installCodexHooks: a MISSING account dir falls back to the global link AND logs account-fallback with the request', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  const globalAuth = path.join(osHome, '.codex', 'auth.json');
  touchAuth(path.dirname(globalAuth));
  hive.installCodexHooks(agentDir, 'a1', 'ghost');
  assert.equal(authLinkOf(agentDir), globalAuth);
  const line = logs().find((l) => l.kind === 'account-fallback');
  assert.ok(line, 'an account-fallback line was appended');
  assert.equal(line.agentId, 'a1');
  assert.equal(line.requested, 'ghost');
  assert.match(line.warning, /"ghost"/);
});

test('installCodexHooks: an INVALID account name falls back loudly, keeping the raw requested name', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  touchAuth(path.join(osHome, '.codex'));
  hive.installCodexHooks(agentDir, 'a1', '../escape');
  assert.equal(authLinkOf(agentDir), path.join(osHome, '.codex', 'auth.json'));
  const line = logs().find((l) => l.kind === 'account-fallback');
  assert.ok(line, 'an account-fallback line was appended');
  assert.equal(line.requested, '../escape');
  assert.match(line.warning, /not a valid account name/);
});

test('installCodexHooks: no account links the global login — byte-for-byte today\'s behavior', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  const globalAuth = path.join(osHome, '.codex', 'auth.json');
  touchAuth(path.dirname(globalAuth));
  hive.installCodexHooks(agentDir, 'a1');
  assert.equal(authLinkOf(agentDir), globalAuth);
  assert.ok(!logs().some((l) => l.kind === 'account-fallback'), 'the default path is not a fallback');
});

test('installCodexHooks: same account twice is idempotent — same link, no flicker (t-676 R1 re-pin)', (t) => {
  const { osHome, agentDir, hive } = makeHive(t);
  const accountAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  touchAuth(path.dirname(accountAuth));
  hive.installCodexHooks(agentDir, 'a1', 'work');
  const first = fs.readlinkSync(path.join(agentDir, '.codex', 'auth.json'));
  const firstCtime = fs.lstatSync(path.join(agentDir, '.codex', 'auth.json')).ctimeMs;
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(fs.readlinkSync(path.join(agentDir, '.codex', 'auth.json')), first, 'same account: the link is not re-made');
  assert.equal(fs.lstatSync(path.join(agentDir, '.codex', 'auth.json')).ctimeMs, firstCtime, 'same inode — no unlink/relink flicker');
});

// t-676 R1 (angela's first pass): the per-agent .codex dir persists across
// spawns, so an account SWITCH must reconcile the link — the original
// create-only-if-absent behavior silently kept the OLD credential.
test('installCodexHooks R1 S1: switch work -> play RE-POINTS the link at spawn (no silence, no stale auth)', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  const workAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  const playAuth = path.join(osHome, '.codex-accounts', 'play', 'auth.json');
  touchAuth(path.dirname(workAuth));
  touchAuth(path.dirname(playAuth));
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), workAuth);
  hive.installCodexHooks(agentDir, 'a1', 'play');
  assert.equal(authLinkOf(agentDir), playAuth, 'the link follows the account switch');
  assert.ok(!logs().some((l) => l.kind === 'account-fallback'), 'a successful switch is not a fallback');
});

test('installCodexHooks R1 S2: switch to a logged-out account REMOVES the stale link — the worker must not stay authenticated as the old account', (t) => {
  const { osHome, agentDir, hive } = makeHive(t);
  const workAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  touchAuth(path.dirname(workAuth));
  fs.mkdirSync(path.join(osHome, '.codex-accounts', 'idle'), { recursive: true }); // dir, NO auth.json
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), workAuth);
  hive.installCodexHooks(agentDir, 'a1', 'idle');
  assert.equal(authLinkOf(agentDir), null, 'stale link removed — honest logged-out, doctrine not inverted');
});

test('installCodexHooks R1 S3: switch to a MISSING account falls back to the global link AND the warning is TRUE', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  const workAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  const globalAuth = path.join(osHome, '.codex', 'auth.json');
  touchAuth(path.dirname(workAuth));
  touchAuth(path.dirname(globalAuth));
  hive.installCodexHooks(agentDir, 'a1', 'work');
  hive.installCodexHooks(agentDir, 'a1', 'ghost');
  assert.equal(authLinkOf(agentDir), globalAuth, 'the warning says default — the link must BE default');
  const fb = logs().find((l) => l.kind === 'account-fallback');
  assert.ok(fb && /ghost/.test(fb.requested), 'fallback logged with the requested account');
});

test('installCodexHooks R1: a regular file at authDest is NEVER deleted (credential safety) — left in place and logged', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  const playAuth = path.join(osHome, '.codex-accounts', 'play', 'auth.json');
  touchAuth(path.dirname(playAuth));
  const dest = path.join(agentDir, '.codex', 'auth.json');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, 'not-a-symlink-stands-in-for-cli-written-material');
  hive.installCodexHooks(agentDir, 'a1', 'play');
  assert.equal(fs.readFileSync(dest, 'utf8'), 'not-a-symlink-stands-in-for-cli-written-material', 'the file is untouched');
  assert.ok(!fs.lstatSync(dest).isSymbolicLink(), 'still not a symlink');
  assert.ok(logs().some((l) => l.kind === 'account-reconcile-skipped'), 'the corner is logged, not papered over');
});

// N1 (angela nit, taken as a fix): 'default' is a reserved account name.
test('sanitize: "default" is rejected (reserved — resolve maps it to the global ~/.codex) and a dir literally named default is skipped by the listing', () => {
  assert.equal(sanitize('default'), null);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't676-def-'));
  try {
    fs.mkdirSync(path.join(home, '.codex-accounts', 'default'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex-accounts', 'default', 'auth.json'), 'x');
    fs.mkdirSync(path.join(home, '.codex-accounts', 'work'), { recursive: true });
    const list = listCodexAccounts(home);
    assert.ok(!list.some((a) => a.dir === path.join(home, '.codex-accounts', 'default')), 'the reserved-name dir is not listed as an assignable account');
    assert.ok(list.some((a) => a.name === 'work'));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

// ── wiring: main / preload / renderer (static, same convention as t-484) ────

// t-676 R2 (angela's re-verification): existsSync FOLLOWS symlinks, so a
// DANGLING dest (the account dir deleted — the documented v1 remove flow)
// defeated the R1 reconcile and made the fallback warning lie.
test('installCodexHooks R2 a: deleting the assigned account dir — the DANGLING link is re-pointed at the global default AND the warning is TRUE', (t) => {
  const { osHome, agentDir, hive, logs } = makeHive(t);
  const workAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  const globalAuth = path.join(osHome, '.codex', 'auth.json');
  touchAuth(path.dirname(workAuth));
  touchAuth(path.dirname(globalAuth));
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), workAuth);
  fs.rmSync(path.join(osHome, '.codex-accounts', 'work'), { recursive: true, force: true }); // operator removes the account
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), globalAuth, 'dangling link re-pointed at the default — the warning can now be true');
  assert.ok(logs().some((l) => l.kind === 'account-fallback' && /work/.test(l.requested)), 'fallback logged with the requested account');
});

test('installCodexHooks R2 b: skip with a DANGLING dest — the stale NAME is removed (no EEXIST, no phantom auth)', (t) => {
  const { osHome, agentDir, hive } = makeHive(t);
  const workAuth = path.join(osHome, '.codex-accounts', 'work', 'auth.json');
  touchAuth(path.dirname(workAuth));
  fs.mkdirSync(path.join(osHome, '.codex-accounts', 'idle'), { recursive: true }); // dir, NO auth.json
  hive.installCodexHooks(agentDir, 'a1', 'work');
  assert.equal(authLinkOf(agentDir), workAuth);
  fs.rmSync(path.join(osHome, '.codex-accounts', 'work'), { recursive: true, force: true });
  hive.installCodexHooks(agentDir, 'a1', 'idle');
  let nameGone = false;
  try { fs.lstatSync(path.join(agentDir, '.codex', 'auth.json')); } catch { nameGone = true; }
  assert.ok(nameGone, 'dangling NAME removed — lstat presence, not existsSync (existsSync is false for a dangling link even while the name stays)');
});

test('main/index.ts registers the codex account IPC next to the provider one, CODEX_HOME on the spawn', () => {
  const src = read('src/main/index.ts');
  assert.match(src, /import \{ registerCodexAccountIpc \} from '\.\/codexAccounts';/);
  assert.match(src, /registerCodexAccountIpc\(\{/);
  assert.match(src, /env: \{ CODEX_HOME: p\.dir \}/, 'the login PTY\'s only difference is CODEX_HOME');
  // the registry records the requested account for codex spawns (same rule as Claude)
  assert.match(src, /else if \(provider === 'codex' && opts\.hive\)/);
});

// t-689 (a): the refusal text for an invalid/duplicate/removed codex account is
// composed via mainT on the mainUi.codexAccountInvalidName route (rename, add,
// remove, login), and the claudeProfiles fallback label uses mainUi.accountN.
// A hardcoded-English bypass here would ship an untranslated sentence, and
// t-590's literal scan does not cover src/main — this static pin is the guard
// (angela's t-676 hardening, god's card).
test('t-689 (a): refusal/label text routes through the mainT routes (static pin; t-590 does not scan src/main)', () => {
  const routes = read('src/main/codexAccounts.ts').match(/'mainUi\.codexAccountInvalidName'/g) || [];
  assert.equal(routes.length, 4, 'rename, add, remove, login — every refusal composes its text via the mainT route');
  assert.match(read('src/main/claudeProfiles.ts'), /mainT\('mainUi\.accountN'/, 'the claudeProfiles fallback label shares the same exposure');
});

test('preload exposes codexAccountsList + codexAccountsLogin, typed from shared/codexAccounts', () => {
  const src = read('src/preload/index.ts');
  assert.match(src, /codexAccountsList: \(\): Promise<CodexAccountEntry\[\]> => ipcRenderer\.invoke\('accounts:codexList'\)/);
  assert.match(src, /codexAccountsLogin: \(account: string\)/);
});

test('AccountsSettings: mounts CodexAccountsSettings and takes codex out of the generic provider rows', () => {
  const src = read('src/renderer/src/components/AccountsSettings.tsx');
  assert.match(src, /import \{ CodexAccountsSettings \} from '\.\/CodexAccountsSettings';/);
  assert.match(src, /<CodexAccountsSettings plans=\{plans\}/);
  assert.match(src, /p\.id !== 'claude' && p\.id !== 'custom' && p\.id !== 'codex'/);
});

test('Add/Edit Agent: the account picker renders for codex too, with the codex default wording', () => {
  const add = read('src/renderer/src/components/AddAgentModal.tsx');
  assert.match(add, /codexAccountsList\(\)/, 'Add loads the account names from the new IPC');
  assert.match(add, /accountFamily\(provider\) !== null/, 'the picker gate is account-family based, claude or codex');
  assert.match(add, /addAgent\.accountDefaultCodex/);
  const edit = read('src/renderer/src/components/EditAgentModal.tsx');
  assert.match(edit, /codexAccountsList\(\)/, 'Edit loads the account names from the new IPC');
  assert.match(edit, /isClaudeProvider\(provider\) \|\| provider === 'codex'/);
  // the new-session confirm stays CLAUDE-ONLY (codex takes effect at next spawn)
  assert.match(edit, /isClaudeProvider\(provider\) && accountChangeStartsNewSession/);
});
