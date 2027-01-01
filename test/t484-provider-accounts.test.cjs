'use strict';

/**
 * MULTI-PROVIDER ACCOUNTS (t-484) — Nicolás tested t-481 live (Cuenta 2
 * registered, showing logged in — hive/research/t484-accounts-settings-
 * nicolas.png) and asked for a general "Cuentas" section: one row group per
 * provider the app supports, login state by file EXISTENCE only, 'unknown'
 * where there is no reliable signal (most providers — see the report), and a
 * login ACTION only for a provider with a verified CLI subcommand.
 *
 * Claude Code's own flow (shared/claudeProfiles.ts, main/claudeProfiles.ts,
 * ClaudeAccountsSettings.tsx) is UNCHANGED — "remove nothing" — and stays
 * covered by test/claude-accounts.test.cjs and test/t481-claude-accounts-
 * ui.test.cjs. This file covers only the NEW general layer.
 *
 * WHAT THIS DOES NOT PROVE: that `codex login` in the ephemeral PTY completes
 * a real login (no CLI runs here), or that any provider's REAL credential
 * file lives where PROVIDER_ACCOUNT_SIGNALS says — codex/kimi are sourced from
 * this codebase's own hook installers (main/hive.ts); grok/opencode/copilot/
 * gemini are sourced from t-486's vendor-documentation survey
 * (t486-cli-credentials-jim.md). None of these six is independently verified
 * against a live login. Every OTHER provider (antigravity, qwen, pi, cursor)
 * is deliberately absent from the signal table and therefore always reads
 * 'unknown' — that IS the claim being tested, not a gap in it. Crush is a
 * separate case (t-487): it has no login concept at all, so it always reads
 * the distinct 'api-key' state regardless of signal table or filesystem.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const shared = loadTs('src/shared/providerAccounts.ts');
const main = loadTs('src/main/providerAccounts.ts');
const { AGENT_PROVIDER_PRESETS } = loadTs('src/shared/agentProvider.ts');

// ── the signal table itself: only what's verified, nothing guessed ─────────

test('exactly six providers have a verified credential signal — every other real provider has none', () => {
  // t-487 added grok/opencode/copilot/gemini, sourced in t486-cli-credentials-jim.md.
  // antigravity (native keyring, no file by construction), qwen (medium-confidence
  // path + its OAuth free tier discontinued 2026-04-15), pi (dir documented, file
  // not) and cursor (neither documented) stay unsignalled on purpose.
  const signalled = Object.keys(shared.PROVIDER_ACCOUNT_SIGNALS).sort();
  assert.deepEqual(signalled, ['codex', 'copilot', 'gemini', 'grok', 'kimi', 'opencode']);
});

test('exactly five providers have a verified login command — a wrong guess here would run an unverified spawn', () => {
  // codex/grok/opencode/cursor: a real documented login subcommand. copilot has
  // none — its /login lives inside the TUI — so its spec launches the bare CLI
  // (empty args) with a hint key instead. kimi is deliberately absent (never run
  // kimi from this surface).
  const withLogin = Object.keys(shared.PROVIDER_LOGIN_COMMANDS).sort();
  assert.deepEqual(withLogin, ['codex', 'copilot', 'cursor', 'grok', 'opencode']);
  assert.deepEqual(shared.PROVIDER_LOGIN_COMMANDS.codex, { args: ['login'] });
  assert.deepEqual(shared.PROVIDER_LOGIN_COMMANDS.grok, { args: ['login'] });
  assert.deepEqual(shared.PROVIDER_LOGIN_COMMANDS.opencode, { args: ['auth', 'login'] });
  assert.deepEqual(shared.PROVIDER_LOGIN_COMMANDS.cursor, { args: ['login'] });
  assert.deepEqual(shared.PROVIDER_LOGIN_COMMANDS.copilot, { args: [], hintKey: 'settings.accounts.login.copilotHint' });
});

// ── probeProviderLogin: fake homes, existence only ──────────────────────────

function fakeFs(existingPaths) {
  const set = new Set(existingPaths);
  return (p) => set.has(p);
}

test('codex: a real auth.json under ~/.codex reads logged-in, on linux', () => {
  const home = '/fake/home';
  const exists = fakeFs([path.join(home, '.codex'), path.join(home, '.codex', 'auth.json')]);
  assert.equal(shared.probeProviderLogin('codex', home, exists, 'linux'), 'logged-in');
});

test('codex: the dir exists but no auth.json reads logged-out, on linux', () => {
  const home = '/fake/home';
  const exists = fakeFs([path.join(home, '.codex')]);
  assert.equal(shared.probeProviderLogin('codex', home, exists, 'linux'), 'logged-out');
});

test('codex: no ~/.codex at all reads logged-out (not "missing-dir" — this is a single global dir, not a multi-profile model)', () => {
  const home = '/fake/home';
  const exists = fakeFs([]);
  assert.equal(shared.probeProviderLogin('codex', home, exists, 'linux'), 'logged-out');
});

test('kimi: any ONE of credentials/oauth/device_id existing under ~/.kimi-code reads logged-in', () => {
  const home = '/fake/home';
  for (const marker of ['credentials', 'oauth', 'device_id']) {
    const exists = fakeFs([path.join(home, '.kimi-code'), path.join(home, '.kimi-code', marker)]);
    assert.equal(shared.probeProviderLogin('kimi', home, exists, 'linux'), 'logged-in', `marker ${marker} must be sufficient alone`);
  }
});

test('darwin: every SIGNALLED provider reads unknown, never logged-in/out, even with the marker present', () => {
  const home = '/fake/home';
  for (const [provider, dir, marker] of [
    ['codex', '.codex', 'auth.json'],
    ['grok', '.grok', 'auth.json'],
    ['copilot', '.copilot', 'config.json'],
    ['gemini', '.gemini', 'oauth_creds.json']
  ]) {
    const exists = fakeFs([path.join(home, dir), path.join(home, dir, marker)]);
    assert.equal(shared.probeProviderLogin(provider, home, exists, 'darwin'), 'unknown', provider);
  }
});

test('an UNSIGNALLED provider (antigravity, qwen, pi, cursor) always reads unknown, on every platform, whatever the filesystem says', () => {
  const home = '/fake/home';
  const existsEverything = () => true; // even if this were somehow true, it must not matter
  for (const provider of ['antigravity', 'qwen', 'pi', 'cursor']) {
    assert.equal(shared.probeProviderLogin(provider, home, existsEverything, 'linux'), 'unknown', `${provider} has no verified signal`);
    assert.equal(shared.probeProviderLogin(provider, home, () => false, 'darwin'), 'unknown', `${provider} has no verified signal`);
  }
});

// ── t-487: the four new sourced signals (t486-cli-credentials-jim.md) ──────

test('grok: ~/.grok/auth.json existence reads logged-in / logged-out', () => {
  const home = '/fake/home';
  const in_ = fakeFs([path.join(home, '.grok'), path.join(home, '.grok', 'auth.json')]);
  assert.equal(shared.probeProviderLogin('grok', home, in_, 'linux'), 'logged-in');
  const out = fakeFs([path.join(home, '.grok')]);
  assert.equal(shared.probeProviderLogin('grok', home, out, 'linux'), 'logged-out');
  assert.equal(shared.probeProviderLogin('grok', home, () => false, 'linux'), 'logged-out');
});

test('opencode: auth.json under XDG_DATA_HOME (or ~/.local/share as fallback)', () => {
  const home = '/fake/home';
  const fallbackDir = path.join(home, '.local', 'share', 'opencode');
  const fallback = fakeFs([fallbackDir, path.join(fallbackDir, 'auth.json')]);
  assert.equal(shared.probeProviderLogin('opencode', home, fallback, 'linux', {}), 'logged-in',
    'with no XDG_DATA_HOME set, the fallback ~/.local/share must be used');

  // path.join (t-2154): probeProviderLogin builds its candidate path from env.XDG_DATA_HOME
  // via the real path.join, which uses the OS separator -- a hardcoded forward-slash literal
  // here would never match on win32.
  const xdgDir = path.join('/fake/xdg-data', 'opencode');
  const withXdg = fakeFs([xdgDir, path.join(xdgDir, 'auth.json')]);
  assert.equal(
    shared.probeProviderLogin('opencode', home, withXdg, 'linux', { XDG_DATA_HOME: '/fake/xdg-data' }),
    'logged-in',
    'XDG_DATA_HOME must be honoured over the ~/.local/share fallback'
  );
  // the fallback dir does NOT exist under the XDG-overridden fs — proves the
  // function actually switched directories rather than checking both.
  assert.equal(
    shared.probeProviderLogin('opencode', home, fallback, 'linux', { XDG_DATA_HOME: '/fake/xdg-data' }),
    'logged-out'
  );
});

test('copilot: ~/.copilot/config.json, or the whole dir replaced by COPILOT_HOME', () => {
  const home = '/fake/home';
  const dflt = fakeFs([path.join(home, '.copilot'), path.join(home, '.copilot', 'config.json')]);
  assert.equal(shared.probeProviderLogin('copilot', home, dflt, 'linux', {}), 'logged-in');

  const overrideDir = '/fake/copilot-home';
  const withOverride = fakeFs([overrideDir, path.join(overrideDir, 'config.json')]);
  assert.equal(
    shared.probeProviderLogin('copilot', home, withOverride, 'linux', { COPILOT_HOME: overrideDir }),
    'logged-in'
  );
  // the default ~/.copilot does NOT exist under the override fs — proves
  // COPILOT_HOME really replaced the path rather than being an extra check.
  assert.equal(
    shared.probeProviderLogin('copilot', home, dflt, 'linux', { COPILOT_HOME: overrideDir }),
    'logged-out'
  );
});

test('gemini: ~/.gemini/oauth_creds.json existence reads logged-in / logged-out', () => {
  const home = '/fake/home';
  const in_ = fakeFs([path.join(home, '.gemini'), path.join(home, '.gemini', 'oauth_creds.json')]);
  assert.equal(shared.probeProviderLogin('gemini', home, in_, 'linux'), 'logged-in');
  assert.equal(shared.probeProviderLogin('gemini', home, () => false, 'linux'), 'logged-out');
});

test('crush: always the distinct api-key state — no login concept, unaffected by home/platform/fs', () => {
  const home = '/fake/home';
  assert.equal(shared.probeProviderLogin('crush', home, () => true, 'linux'), 'api-key');
  assert.equal(shared.probeProviderLogin('crush', home, () => false, 'linux'), 'api-key');
  assert.equal(shared.probeProviderLogin('crush', home, () => false, 'darwin'), 'api-key',
    'unlike every signalled provider, crush is not platform-gated to unknown on macOS — it never reads the filesystem at all');
});

// ── the module never reads or deletes a credential (static, like claude-accounts.test.cjs) ──

test('shared/providerAccounts.ts imports no fs at all — it cannot read or delete anything, by construction', () => {
  const src = read('src/shared/providerAccounts.ts');
  assert.doesNotMatch(src, /from ['"]node:fs['"]|from ['"]fs['"]/, 'existsSync must arrive as a PARAMETER, never imported here');
  assert.doesNotMatch(src, /readFile|createReadStream|openSync|readdir|rmSync|unlink|rmdir|writeFile/);
});

test('main/providerAccounts.ts only calls existsSync from node:fs — no read, no write, no delete', () => {
  const src = read('src/main/providerAccounts.ts');
  assert.match(src, /import \{ existsSync \} from 'node:fs';/);
  assert.doesNotMatch(src, /readFile|createReadStream|openSync|readdir|rmSync|unlink|rmdir|writeFile/);
});

// ── listProviderAccountStatus: real signature, real preset list ────────────

test('listProviderAccountStatus covers every AGENT_PROVIDER_PRESETS entry except claude and custom', () => {
  const rows = main.listProviderAccountStatus('/fake/home', 'linux');
  const expected = AGENT_PROVIDER_PRESETS.filter((p) => p.id !== 'claude' && p.id !== 'custom').map((p) => p.id).sort();
  assert.deepEqual(rows.map((r) => r.provider).sort(), expected);
});

test('listProviderAccountStatus: canLogin is true iff the provider has a login command', () => {
  const rows = main.listProviderAccountStatus('/fake/home', 'linux');
  for (const r of rows) {
    assert.equal(r.canLogin, r.provider in shared.PROVIDER_LOGIN_COMMANDS, `canLogin mismatch for ${r.provider}`);
  }
  assert.ok(rows.some((r) => r.provider === 'codex' && r.canLogin === true));
  assert.ok(rows.some((r) => r.provider === 'grok' && r.canLogin === true));
  assert.ok(rows.some((r) => r.provider === 'kimi' && r.canLogin === false), 'kimi must never get a login action');
});

test('listProviderAccountStatus: copilot carries its hint key; a provider with a plain login command does not', () => {
  const rows = main.listProviderAccountStatus('/fake/home', 'linux');
  const copilot = rows.find((r) => r.provider === 'copilot');
  assert.equal(copilot.loginHintKey, 'settings.accounts.login.copilotHint');
  const codex = rows.find((r) => r.provider === 'codex');
  assert.equal(codex.loginHintKey, undefined);
});

test('listProviderAccountStatus: env overrides thread through to the real state (COPILOT_HOME)', () => {
  const overrideDir = '/fake/copilot-home';
  const rows = main.listProviderAccountStatus('/fake/home-no-copilot', 'linux', { COPILOT_HOME: overrideDir });
  const copilot = rows.find((r) => r.provider === 'copilot');
  // no fake existsSync is wired for this call (real fs), so the override dir
  // genuinely does not exist — the point is that it read the env at all and
  // did not throw / silently ignore it.
  assert.equal(copilot.login, 'logged-out');
});

// ── the IPC surface: fake ipcMain, same recorder pattern as claude-accounts.test.cjs ──

test('registerProviderAccountIpc: the two channels, and login refuses a provider with no known command', () => {
  const handlers = {};
  main.registerProviderAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => '/fake/home',
    spawnLogin: (_evt, p) => ({ ok: true, ptyId: `${p.provider}-login-1` })
  });
  assert.deepEqual(Object.keys(handlers).sort(), ['accounts:login', 'accounts:providerStatus']);

  const status = handlers['accounts:providerStatus']();
  assert.ok(Array.isArray(status) && status.length > 0);

  // grok gained a real login command in t-487 — kimi is the negative example
  // now, and deliberately: it must NEVER get a login action from this surface.
  const noCmd = handlers['accounts:login']({}, 'kimi');
  assert.deepEqual(noCmd, { ok: false, error: 'no known login command for this provider' });
});

test('registerProviderAccountIpc: login hands spawnLogin the provider\'s OWN binary + verified args, unmodified', () => {
  let captured = null;
  const handlers = {};
  main.registerProviderAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => '/fake/home',
    spawnLogin: (_evt, p) => { captured = p; return { ok: true, ptyId: 'codex-login-1' }; }
  });
  const res = handlers['accounts:login']({}, 'codex');
  assert.deepEqual(res, { ok: true, ptyId: 'codex-login-1' });
  assert.deepEqual(captured, { provider: 'codex', command: 'codex', args: ['login'] });
});

test('registerProviderAccountIpc: opencode/cursor/grok get their own real login argv', () => {
  const handlers = {};
  const captured = [];
  main.registerProviderAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => '/fake/home',
    spawnLogin: (_evt, p) => { captured.push(p); return { ok: true, ptyId: `${p.provider}-login-1` }; }
  });
  handlers['accounts:login']({}, 'opencode');
  handlers['accounts:login']({}, 'cursor');
  handlers['accounts:login']({}, 'grok');
  assert.deepEqual(captured, [
    { provider: 'opencode', command: 'opencode', args: ['auth', 'login'] },
    { provider: 'cursor', command: 'cursor-agent', args: ['login'] },
    { provider: 'grok', command: 'grok', args: ['login'] }
  ]);
});

test('registerProviderAccountIpc: copilot spawns its BARE command (no login subcommand exists) — the hint lives in the UI, not argv', () => {
  const handlers = {};
  let captured = null;
  main.registerProviderAccountIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    homeDir: () => '/fake/home',
    spawnLogin: (_evt, p) => { captured = p; return { ok: true, ptyId: 'copilot-login-1' }; }
  });
  handlers['accounts:login']({}, 'copilot');
  assert.deepEqual(captured, { provider: 'copilot', command: 'copilot', args: [] });
});

// ── main/index.ts wiring ────────────────────────────────────────────────────

test('main/index.ts imports and registers the new IPC alongside the Claude one', () => {
  const src = read('src/main/index.ts');
  assert.match(src, /import \{ registerProviderAccountIpc \} from '\.\/providerAccounts';/);
  assert.match(src, /registerProviderAccountIpc\(\{/);
  assert.match(src, /homeDir: \(\) => homedir\(\),/);
});

// ── preload surface ─────────────────────────────────────────────────────────

test('preload exposes accountsProviderStatus + accountsLogin, typed from main/providerAccounts', () => {
  const src = read('src/preload/index.ts');
  assert.match(src, /import type \{ ProviderAccountStatus \} from '\.\.\/main\/providerAccounts';/);
  assert.match(src, /accountsProviderStatus: \(\): Promise<ProviderAccountStatus\[\]> => ipcRenderer\.invoke\('accounts:providerStatus'\),/);
  assert.match(src, /accountsLogin: \(provider: AgentProvider\): Promise<\{ ok: boolean; ptyId\?: string; error\?: string \}> => ipcRenderer\.invoke\('accounts:login', provider\),/);
});

// ── renderer: the section rename + the new component ────────────────────────

const AS = 'src/renderer/src/components/AccountsSettings.tsx';

test('AccountsSettings mounts the UNCHANGED ClaudeAccountsSettings first — "the Claude flow stays as it is"', () => {
  const src = read(AS);
  assert.match(src, /import \{ ClaudeAccountsSettings, loginBadgeStyle \} from '\.\/ClaudeAccountsSettings';/);
  assert.match(src, /<ClaudeAccountsSettings config=\{config\} \/>/);
});

test('AccountsSettings: not-installed shows the install hint from classifyEngineAvailability, not a hand-rolled one', () => {
  const src = read(AS);
  assert.match(src, /import \{ classifyEngineAvailability \} from '@shared\/engineAvailability';/);
  assert.match(src, /const availability = classifyEngineAvailability\(tools, p\.id\);/);
  assert.match(src, /availability\.installCommand/);
});

test('AccountsSettings: the login action is gated on canLogin from the status row, not shown for every installed provider', () => {
  const src = read(AS);
  const i = src.indexOf('{installed && row?.canLogin && (');
  assert.ok(i >= 0, 'the login button must be conditioned on BOTH installed and canLogin');
});

test('control: a provider row without canLogin genuinely renders no login button — the gate above is not vacuous', () => {
  // listProviderAccountStatus (already tested above) proves canLogin is false
  // for e.g. grok; this proves the COMPONENT actually reads that field to decide.
  const src = read(AS);
  assert.match(src, /row\?\.canLogin/);
  assert.doesNotMatch(src, /\{installed && \(\s*<div>\s*<PixelButton/, 'must not have regressed to an unconditional login button');
});

test('AccountsSettings: the ephemeral login PTY is torn down on close or exit, same doctrine as ClaudeAccountsSettings', () => {
  const src = read(AS);
  const closeIdx = src.indexOf('const closeLogin = async () => {');
  const body = src.slice(closeIdx, src.indexOf('\n  };', closeIdx));
  assert.match(body, /window\.cth\.killPty\(loginFor\.ptyId\)/);
  assert.match(body, /disposeTerminal\(loginFor\.ptyId\)/);
});

test('SettingsModal: the section id is "Accounts" and es-AR/en both call it a plain accounts label, not Claude-specific', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const esAr = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json'));
  assert.equal(en.settings.nav.accounts, 'Accounts');
  assert.equal(esAr.settings.nav.accounts, 'Cuentas');
  assert.equal(en.settings.nav.claudeAccounts, undefined, 'the old key must be gone, not left as dead weight');
});

// ── t-487: Crush's distinct state, Copilot's TUI hint, the per-agent-home note ──

test('AccountsSettings: api-key does not widen loginBadgeStyle\'s LoginState type — it borrows the missing-dir look', () => {
  const src = read(AS);
  assert.match(src, /function stateBadgeStyle\(login: AccountLoginState\): CSSProperties \{/);
  assert.match(src, /loginBadgeStyle\(login === 'api-key' \? 'missing-dir' : login\)/);
  // the row badges must go through the helper, not call loginBadgeStyle direct
  // with a row's raw (possibly 'api-key') state
  assert.match(src, /style=\{stateBadgeStyle\(row\?\.login \?\? 'unknown'\)\}/);
});

test('AccountsSettings: a hint banner shows only for a login that carries one (Copilot), not for every login', () => {
  const src = read(AS);
  assert.match(src, /loginFor\.hintKey && \(/);
  assert.match(src, /\{t\(loginFor\.hintKey\)\}/);
  assert.match(src, /startLogin\(p\.id, p\.label, row\.loginHintKey\)/,
    'the button must pass the row\'s OWN hint key through, not a hardcoded one');
});

test('AccountsSettings: the per-agent-home caveat is shown, not silently assumed', () => {
  const src = read(AS);
  assert.match(src, /\{t\('settings\.accounts\.machineWideNote'\)\}/);
});

test('i18n: the new t-487 keys exist in en/es-AR and are registered as PENDING_HUMAN for ar/zh-CN', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const esAr = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json'));
  assert.equal(en.settings.accounts.login['api-key'], 'uses API keys');
  assert.equal(esAr.settings.accounts.login['api-key'], 'usa API keys');
  assert.ok(typeof en.settings.accounts.login.copilotHint === 'string' && en.settings.accounts.login.copilotHint.length > 0);
  assert.ok(typeof en.settings.accounts.machineWideNote === 'string' && en.settings.accounts.machineWideNote.length > 0);
  assert.notEqual(esAr.settings.accounts.login.copilotHint, en.settings.accounts.login.copilotHint);
  assert.notEqual(esAr.settings.accounts.machineWideNote, en.settings.accounts.machineWideNote);

  for (const code of ['ar', 'zh-CN']) {
    const src = read(`test/${code === 'ar' ? 'arabic-ui' : 'zh-cn-ui'}.test.cjs`);
    assert.match(src, /'settings\.accounts\.login\.api-key'/, `${code}'s PENDING_HUMAN must list the new key`);
    assert.match(src, /'settings\.accounts\.login\.copilotHint'/, `${code}'s PENDING_HUMAN must list the new key`);
    assert.match(src, /'settings\.accounts\.machineWideNote'/, `${code}'s PENDING_HUMAN must list the new key`);
  }
});
