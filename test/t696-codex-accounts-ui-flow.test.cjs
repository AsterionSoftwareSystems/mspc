'use strict';

/**
 * CODEX ACCOUNTS — ADD/REMOVE UI FLOW (t-696): brings the Settings → Cuentas
 * "Cuentas de Codex" block to parity with the Claude one. Nicolás rejected
 * t-676 because adding an account meant hand-creating a folder on disk; t-696
 * gives the block an "agregar cuenta" button (inline row, name → sanitizer →
 * mkdir of the EMPTY 0700 dir → chain straight into `codex login`) and a
 * per-account two-click "borrar" (the registry IS the filesystem, so remove =
 * the account dir MOVED into ~/.codex-accounts/.trash/<name>-<ts> — god's
 * ruling: rename, never rm; ~/.codex is refused before any fs call).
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
 *    composed via mainT, EMPTY-0700 mkdir on add, a MOVE to .trash on remove
 *    (contents intact, nothing deleted, undoable), a symlinked account dir or
 *    a symlinked .trash refused on disk before the move,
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
    ['accounts:codexAdd', 'accounts:codexList', 'accounts:codexLogin', 'accounts:codexRemove', 'accounts:codexRename'] /* t-948: naming an account */);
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
  // NTFS has no POSIX mode bits — fs.mkdirSync's mode option is a no-op on
  // win32, so this assertion cannot hold there (t-2154).
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'mode 0700');
  }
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

test('IPC remove: the account dir is MOVED into .trash — contents intact, original gone, not listed, trash 0700', (t) => {
  const home = fakeHome(t);
  const dir = path.join(rootOf(home), 'work');
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'nested', 'notes.txt'), 'plain dummy — not a credential, and never read');
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'work');
  assert.equal(r.ok, true);
  assert.equal(r.name, 'work');
  assert.equal(fs.existsSync(dir), false, 'the account is gone from the root');
  // where it went is DECLARED in the reply, and it is a direct child of .trash
  assert.equal(path.dirname(r.trashedTo), path.join(rootOf(home), '.trash'));
  assert.match(path.basename(r.trashedTo), /^work-\d{8}T\d{6}Z$/);
  // nothing was deleted: the nested file is there, byte for byte
  assert.equal(fs.readFileSync(path.join(r.trashedTo, 'nested', 'notes.txt'), 'utf8'),
    'plain dummy — not a credential, and never read');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(rootOf(home), '.trash')).mode & 0o777, 0o700, 'the trash is private, like the account dirs');
  }
  // and the trash never reappears as an account
  assert.deepEqual(shared.listCodexAccounts(home).map((e) => e.name), ['default']);
});

test('IPC remove: UNDO is moving the folder back — the account returns, login state and all', (t) => {
  const home = fakeHome(t);
  const dir = path.join(rootOf(home), 'work');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'auth.json'), '');   // existence-only marker: never opened by the app
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'work');
  assert.equal(r.ok, true);
  fs.renameSync(r.trashedTo, dir);
  const work = shared.listCodexAccounts(home).find((e) => e.name === 'work');
  assert.ok(work, 'moved back = listed again');
  assert.equal(work.login, 'logged-in', 'the login came back with it: a remove destroyed nothing');
});

test('IPC remove: the same account removed twice in one second never overwrites the first trashed copy', (t) => {
  const home = fakeHome(t);
  const at = new Date('2026-09-17T13:05:12.345Z');
  const first = shared.codexTrashTarget('work', at, home);
  assert.equal(first, path.join(rootOf(home), '.trash', 'work-20260917T130512Z'));
  // POSIX rename onto an EXISTING EMPTY dir succeeds silently and REPLACES it —
  // so a taken target must never be handed out again.
  fs.mkdirSync(first, { recursive: true });
  const second = shared.codexTrashTarget('work', at, home);
  assert.equal(second, first + '-2');
  fs.mkdirSync(second, { recursive: true });
  assert.equal(shared.codexTrashTarget('work', at, home), first + '-3');
});

test('IPC remove: a SYMLINKED account dir is refused — neither the link nor its target moves', { skip: process.platform === 'win32' }, (t) => {
  const home = fakeHome(t);
  const outside = path.join(home, 'elsewhere');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'outside the accounts root');
  fs.mkdirSync(rootOf(home), { recursive: true });
  fs.symlinkSync(outside, path.join(rootOf(home), 'work'));
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'work');
  assert.equal(r.ok, false);
  assert.match(r.error, /not a plain folder/, 'the refusal is the mainUi.codexAccountUnsafePath template');
  assert.ok(fs.lstatSync(path.join(rootOf(home), 'work')).isSymbolicLink(), 'the link stays where it was');
  assert.equal(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8'), 'outside the accounts root');
  assert.equal(fs.existsSync(path.join(rootOf(home), '.trash')), false, 'refused BEFORE the trash was even created');
});

test('IPC remove: a SYMLINKED .trash is refused — the account is not carried out of the root', { skip: process.platform === 'win32' }, (t) => {
  const home = fakeHome(t);
  const outside = path.join(home, 'elsewhere');
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(path.join(rootOf(home), 'work'), { recursive: true });
  fs.symlinkSync(outside, path.join(rootOf(home), '.trash'));
  const { handlers } = makeIpc(t, home);
  const r = handlers['accounts:codexRemove']({}, 'work');
  assert.equal(r.ok, false);
  assert.match(r.error, /not a plain folder/);
  assert.ok(fs.existsSync(path.join(rootOf(home), 'work')), 'the account stays put');
  assert.deepEqual(fs.readdirSync(outside), [], 'nothing landed outside the root');
});

test('IPC remove: main imports NO delete primitive — a remove can only ever be a move', () => {
  const src = read('src/main/codexAccounts.ts');
  assert.match(src, /import \{ existsSync, lstatSync, mkdirSync, realpathSync, renameSync \} from 'node:fs';/);
  assert.doesNotMatch(src, /rmSync|unlinkSync|rmdirSync|\brm\(|\bunlink\(|\brmdir\(/,
    'god ruled rename, NOT rm: with no delete primitive imported, no future edit can quietly turn remove into a wipe');
  assert.match(src, /renameSync\(decision\.dir, target\)/);
});

test('listing: dot-dirs are never accounts — the explicit check is pinned, not left to the slug rule', (t) => {
  const home = fakeHome(t);
  fs.mkdirSync(path.join(rootOf(home), '.trash', 'work-20260917T130512Z'), { recursive: true });
  fs.mkdirSync(path.join(rootOf(home), 'live'), { recursive: true });
  assert.deepEqual(shared.listCodexAccounts(home).map((e) => e.name), ['default', 'live']);
  // HONEST LIMIT: today sanitize ALSO rejects a leading '.', so the behaviour
  // above passes with or without the explicit skip. The explicit skip exists so
  // the trash stays hidden if the slug rule is ever relaxed — and a redundant
  // guard can only be kept from silently disappearing by pinning its text.
  assert.match(read('src/shared/codexAccounts.ts'), /if \(entry\.name\.startsWith\('\.'\)\) continue;/);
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
  // god's ruling: the confirm click SAYS trash, so a move is never read as a wipe
  assert.match(src, /t\('settings\.codexAccounts\.removeConfirm'\)/);
  assert.doesNotMatch(src, /settings\.connections\.sure/, 'the generic "sure?" would hide where the account goes');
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
    for (const k of ['add', 'addPrompt', 'addCreate', 'removeConfirm']) {
      assert.equal(typeof ca[k], 'string', `${code}: settings.codexAccounts.${k} missing`);
      assert.ok(ca[k].length > 0, `${code}: settings.codexAccounts.${k} empty`);
    }
    for (const k of ['codexAccountDuplicate', 'codexAccountNotFound', 'codexAccountUnsafePath']) {
      assert.match(loc.mainUi[k], /\{\{name\}\}/, `${code}: mainUi.${k} must interpolate {{name}}`);
    }
  }
});

test('locales: the confirm text names the TRASH where it can be checked (en, es-AR)', () => {
  assert.match(JSON.parse(read('src/renderer/src/i18n/locales/en.json')).settings.codexAccounts.removeConfirm, /trash/i);
  assert.match(JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json')).settings.codexAccounts.removeConfirm, /papelera/i);
});

test('locales: the explainer no longer asks anyone to create a folder by hand', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.doesNotMatch(en.settings.codexAccounts.explainer, /create the folder/i,
    'the t-676 explainer told the user to hand-make the folder — Nicolas rejected exactly that');
  assert.match(en.settings.codexAccounts.explainer, /assign it to a Codex agent/i,
    'the t-696 explainer says what the flow IS: add here, log in, assign');
});
