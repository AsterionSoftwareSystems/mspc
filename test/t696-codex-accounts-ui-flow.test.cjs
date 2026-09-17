'use strict';

/**
 * CODEX ACCOUNTS — ADD/REMOVE UI FLOW (t-696): brings the Settings → Cuentas
 * "Cuentas de Codex" block to parity with the Claude one. Nicolás rejected
 * t-676 because adding an account meant hand-creating a folder on disk; t-696
 * gives the block an "agregar cuenta" button (inline row, name → sanitizer →
 * mkdir of the EMPTY 0700 dir → chain straight into `codex login`) and a
 * per-account two-click "borrar" (the registry IS the filesystem, so remove =
 * the account dir deleted recursively; ~/.codex is refused before any fs call).
 *
 * Same doctrine as t-676, unchanged: auth.json is NEVER opened, read, printed
 * or copied — not here, and the marker files this suite writes are plain
 * sentinel files (never auth.json). Everything runs against synthetic tmp
 * homes via the injected homeDir (same harness pattern as t-676); the real
 * HOME and the real ~/.codex / ~/.codex-accounts are never touched.
 *
 * WHAT THIS PROVES:
 *  - the shared DECISION functions addCodexAccount/removeCodexAccount
 *    (codes, never English sentences; shared itself never mutates);
 *  - the IPC handlers accounts:codexAdd / accounts:codexRemove: refusals
 *    composed via mainT, EMPTY-0700 mkdir on add, recursive rm on remove,
 *    duplicate refused BEFORE any write, 'default'/traversal refused before
 *    any fs call (the tmp ~/.codex sentinel survives everything);
 *  - the login seam unchanged: the {account, dir} handed to spawnLogin is the
 *    account dir under the root, or the global ~/.codex for 'default';
 *  - the wiring: preload channels, the renderer block's add/remove strings all
 *    routed through t(), the locale keys present in all four locales.
 *
 * WHAT THIS DOES NOT PROVE: the add→login chain itself — that is renderer
 * state flow with no component test harness in this repo (t-696 drives the IPC
 * level only, per the card).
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
const main = loadTs('src/main/codexAccounts.ts');

/** A tmp home — synthetic, torn down after the test; the real HOME is never
 *  redirected and never touched (same pattern as t-676's fakeHome). */
function fakeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't696-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

/** The IPC surface under test: a recorder ipcMain, the injected tmp home and
 *  a spawnLogin spy (the PTY itself is index.ts's business, covered t-676). */
function makeIpc(t, home) {
  const handlers = {};
  const spawns = [];
  main.registerCodexAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => home,
    spawnLogin: (evt, p) => { spawns.push(p); return { ok: true, ptyId: 'codex-login-x' }; }
  });
  return { handlers, spawns };
}

const rootOf = (home) => path.join(home, '.codex-accounts');

// ── shared decision functions: addCodexAccount ──────────────────────────────

test('shared add: invalid names are refused with a code and shared creates nothing', (t) => {
  const home = fakeHome(t);
  for (const bad of ['Default', 'default', 'a/b', '..', '', '   ', 'a b', '-lead']) {
    const r = shared.addCodexAccount(bad, home);
    assert.deepEqual(r, { ok: false, code: 'invalid-name' }, `"${bad}" must refuse as invalid-name`);
  }
  assert.equal(fs.existsSync(rootOf(home)), false, 'an invalid name must not even create the accounts root');
});

test('shared add: a valid name decides ok with the sanitized name and dir — but shared itself never mutates', (t) => {
  const home = fakeHome(t);
  const r = shared.addCodexAccount('work', home);
  assert.deepEqual(r, { ok: true, name: 'work', dir: path.join(rootOf(home), 'work') });
  assert.equal(fs.existsSync(path.join(rootOf(home), 'work')), false,
    'shared is DECISION ONLY — the mkdir is the main handler\'s job');
});

test('shared add: uppercase input decides the lowercased dir (one account, one dir)', (t) => {
  const home = fakeHome(t);
  const r = shared.addCodexAccount('Work', home);
  assert.deepEqual(r, { ok: true, name: 'work', dir: path.join(rootOf(home), 'work') });
});

test('shared add: an existing dir is a duplicate — decided BEFORE any write could happen', (t) => {
  const home = fakeHome(t);
  fs.mkdirSync(path.join(rootOf(home), 'work'), { recursive: true });
  fs.writeFileSync(path.join(rootOf(home), 'work', 'notes.txt'), 'cli material — never touched');
  const r = shared.addCodexAccount('work', home);
  assert.deepEqual(r, { ok: false, code: 'duplicate' });
  assert.equal(fs.readFileSync(path.join(rootOf(home), 'work', 'notes.txt'), 'utf8'), 'cli material — never touched');
});

// ── shared decision functions: removeCodexAccount ───────────────────────────

test('shared remove: "default" is refused (reserved) and a traversal name is refused — both before any fs call', (t) => {
  const home = fakeHome(t);
  assert.deepEqual(shared.removeCodexAccount('default', home), { ok: false, code: 'invalid-name' });
  assert.deepEqual(shared.removeCodexAccount('..', home), { ok: false, code: 'invalid-name' });
  assert.deepEqual(shared.removeCodexAccount('a/b', home), { ok: false, code: 'invalid-name' });
});

test('shared remove: a missing dir is not-found; an existing dir decides ok with name and dir', (t) => {
  const home = fakeHome(t);
  assert.deepEqual(shared.removeCodexAccount('ghost', home), { ok: false, code: 'not-found' });
  fs.mkdirSync(path.join(rootOf(home), 'work'), { recursive: true });
  assert.deepEqual(shared.removeCodexAccount('work', home), { ok: true, name: 'work', dir: path.join(rootOf(home), 'work') });
});

// ── the shared module stays decision-only (static guard, extends t-676's) ───

test('shared/codexAccounts.ts still mutates nothing: no delete/write primitives joined the module', () => {
  const src = read('src/shared/codexAccounts.ts');
  assert.doesNotMatch(src, /rmSync|unlink|rmdir|writeFile|copyFile|mkdirSync|renameSync/,
    'addCodexAccount/removeCodexAccount are decision functions — the mutations live in main/codexAccounts.ts');
});

// ── IPC: accounts:codexAdd ──────────────────────────────────────────────────

test('IPC add: the four channels are registered', (t) => {
  const home = fakeHome(t);
  const { handlers } = makeIpc(t, home);
  assert.deepEqual(Object.keys(handlers).sort(),
    ['accounts:codexAdd', 'accounts:codexList', 'accounts:codexLogin', 'accounts:codexRemove']);
});

test('IPC add: invalid names refuse with the composed (mainT) message, mainT not an English literal, and no dir appears', (t) => {
  const home = fakeHome(t);
  const { handlers, spawns } = makeIpc(t, home);
  for (const bad of ['Default', 'a/b', '..', '', '   ']) {
    const r = handlers['accounts:codexAdd']({}, bad);
    assert.equal(r.ok, false);
    assert.match(r.error, /not a valid account name/, 'the refusal text is the mainUi.codexAccountInvalidName template');
  }
  assert.equal(fs.existsSync(rootOf(home)), false, 'no refusal may create anything on disk');
  assert.equal(spawns.length, 0, 'add never spawns a login PTY — the renderer chains that');
});

test('IPC add: a valid name creates the EMPTY 0700 dir and resolves with the sanitized name — no login spawned', (t) => {
  const home = fakeHome(t);
  const { handlers, spawns } = makeIpc(t, home);
  const r = handlers['accounts:codexAdd']({}, 'work');
  assert.deepEqual(r, { ok: true, name: 'work' });
  const dir = path.join(rootOf(home), 'work');
  assert.equal(fs.existsSync(dir), true);
  assert.deepEqual(fs.readdirSync(dir), [], 'EMPTY — nothing credential-shaped was written');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'mode 0700');
  assert.equal(spawns.length, 0, 'add does NOT auto-start the login; the renderer chains startLogin (mirrors Claude)');
});

test('IPC add: uppercase input resolves with the LOWERCASED name and dir', (t) => {
  const home = fakeHome(t);
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexAdd']({}, '  Work  ');
  assert.deepEqual(r, { ok: true, name: 'work' });
  assert.equal(fs.existsSync(path.join(rootOf(home), 'work')), true);
});

test('IPC add: a duplicate refuses with the composed message and the existing dir is untouched', (t) => {
  const home = fakeHome(t);
  fs.mkdirSync(path.join(rootOf(home), 'work'), { recursive: true });
  fs.writeFileSync(path.join(rootOf(home), 'work', 'notes.txt'), 'cli material — never touched');
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexAdd']({}, 'work');
  assert.equal(r.ok, false);
  assert.match(r.error, /already exists/, 'the refusal text is the mainUi.codexAccountDuplicate template');
  assert.equal(fs.readFileSync(path.join(rootOf(home), 'work', 'notes.txt'), 'utf8'), 'cli material — never touched');
});

// ── IPC: accounts:codexRemove ───────────────────────────────────────────────

test('IPC remove: "default" is refused and the global ~/.codex (sentinel inside) survives untouched', (t) => {
  const home = fakeHome(t);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'sentinel.txt'), 'the global login dir — never deleted');
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'default');
  assert.equal(r.ok, false);
  assert.match(r.error, /not a valid account name/);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'sentinel.txt'), 'utf8'), 'the global login dir — never deleted');
});

test('IPC remove: a traversal name is refused before any fs call', (t) => {
  const home = fakeHome(t);
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, '..');
  assert.equal(r.ok, false);
  assert.match(r.error, /not a valid account name/);
  assert.equal(fs.existsSync(rootOf(home)), false);
});

test('IPC remove: a nonexistent account refuses with the composed not-found message', (t) => {
  const home = fakeHome(t);
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'ghost');
  assert.equal(r.ok, false);
  assert.match(r.error, /does not exist/, 'the refusal text is the mainUi.codexAccountNotFound template');
});

test('IPC remove: an existing account dir is deleted RECURSIVELY (nested dummy file gone)', (t) => {
  const home = fakeHome(t);
  const dir = path.join(rootOf(home), 'work');
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'nested', 'notes.txt'), 'plain dummy — not a credential, and never read');
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'work');
  assert.deepEqual(r, { ok: true, name: 'work' });
  assert.equal(fs.existsSync(dir), false, 'the whole account dir is gone');
});

test('IPC remove: the defense-in-depth assert only ever deletes strictly inside the accounts root', () => {
  const src = read('src/main/codexAccounts.ts');
  assert.match(src, /dir\.startsWith\(root \+ sep\)/, 'the recursive delete is gated on a root+sep prefix assert');
  assert.match(src, /rmSync\(decision\.dir, \{ recursive: true, force: false \}\)/);
});

// ── the login seam is unchanged (t-676 shape, re-pinned here) ───────────────

test('IPC login: the {account, dir} handed to spawnLogin is the account dir, or the global ~/.codex for "default"', (t) => {
  const home = fakeHome(t);
  const { handlers, spawns } = makeIpc(t, home);
  fs.mkdirSync(path.join(rootOf(home), 'work'), { recursive: true });
  handlers['accounts:codexLogin']({}, 'work');
  handlers['accounts:codexLogin']({}, 'default');
  assert.equal(spawns[0].dir, path.join(rootOf(home), 'work'));
  assert.equal(spawns[0].account, 'work');
  assert.equal(spawns[1].dir, path.join(home, '.codex'), 'the default account logs into the global ~/.codex');
  assert.equal(spawns[1].account, 'default');
});

// ── wiring: preload / renderer / locales (static, same convention as t-676) ─

test('preload exposes codexAccountsAdd + codexAccountsRemove next to the t-676 channels', () => {
  const src = read('src/preload/index.ts');
  assert.match(src, /codexAccountsAdd: \(name: string\)/);
  assert.match(src, /ipcRenderer\.invoke\('accounts:codexAdd', name\)/);
  assert.match(src, /codexAccountsRemove: \(name: string\)/);
  assert.match(src, /ipcRenderer\.invoke\('accounts:codexRemove', name\)/);
});

test('renderer block: add is an inline row (no modal) and every new string routes through t()', () => {
  const src = read('src/renderer/src/components/CodexAccountsSettings.tsx');
  assert.match(src, /codexAccountsAdd\(newName\)/);
  assert.match(src, /codexAccountsRemove\(name\)/);
  assert.match(src, /t\('settings\.codexAccounts\.add'\)/);
  assert.match(src, /t\('settings\.codexAccounts\.addPrompt'\)/);
  assert.match(src, /t\('settings\.codexAccounts\.addCreate'\)/);
  assert.match(src, /t\('common\.cancel'\)/, 'cancel reuses the common key');
  assert.match(src, /t\('common\.delete'\)/, 'the remove button reuses the SAME key Claude\'s row uses');
  assert.match(src, /t\('settings\.connections\.sure'\)/, 'two-click confirm arms with the connections.sure word, like Claude');
  assert.doesNotMatch(src, /createPortal|Modal/, 'add is an inline row — deliberately NOT a modal');
  // the add chains into the login with the SANITIZED name the add IPC returns
  assert.match(src, /if \(res\.name\) await startLogin\(res\.name\)/);
  // no borrar while that account's login PTY is live
  assert.match(src, /loginFor\?\.name === entry\.name \? undefined :/);
});

test('locales: the new keys exist in ALL FOUR locales, with the {{name}} interpolation intact', () => {
  for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const loc = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
    const ca = loc.settings.codexAccounts;
    for (const k of ['add', 'addPrompt', 'addCreate']) {
      assert.equal(typeof ca[k], 'string', `${code}: settings.codexAccounts.${k} missing`);
      assert.ok(ca[k].length > 0, `${code}: settings.codexAccounts.${k} empty`);
    }
    for (const k of ['codexAccountDuplicate', 'codexAccountNotFound']) {
      assert.match(loc.mainUi[k], /\{\{name\}\}/, `${code}: mainUi.${k} must interpolate {{name}}`);
    }
  }
});

test('locales: the explainer no longer asks anyone to create a folder by hand', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.doesNotMatch(en.settings.codexAccounts.explainer, /create the folder/i,
    'the t-676 explainer told the user to hand-make the folder — Nicolas rejected exactly that');
  assert.match(en.settings.codexAccounts.explainer, /assign it to a Codex agent/i,
    'the t-696 explainer says what the flow IS: add here, log in, assign');
});
