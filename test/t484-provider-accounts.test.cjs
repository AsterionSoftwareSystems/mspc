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
 * file lives where PROVIDER_ACCOUNT_SIGNALS says — those two (codex, kimi)
 * are sourced from this codebase's own hook installers (main/hive.ts), not
 * independently verified against the vendor. Every other provider is
 * deliberately absent from that table and therefore always reads 'unknown' —
 * that IS the claim being tested, not a gap in it.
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

test('exactly codex and kimi have a verified credential signal — every other real provider has none', () => {
  const signalled = Object.keys(shared.PROVIDER_ACCOUNT_SIGNALS).sort();
  assert.deepEqual(signalled, ['codex', 'kimi']);
});

test('exactly codex has a verified login command — a wrong guess here would run an unverified spawn', () => {
  const withLogin = Object.keys(shared.PROVIDER_LOGIN_COMMANDS).sort();
  assert.deepEqual(withLogin, ['codex']);
  assert.deepEqual(shared.PROVIDER_LOGIN_COMMANDS.codex, ['login']);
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
  const exists = fakeFs([path.join(home, '.codex'), path.join(home, '.codex', 'auth.json')]);
  assert.equal(shared.probeProviderLogin('codex', home, exists, 'darwin'), 'unknown');
});

test('an UNSIGNALLED provider (grok, gemini, antigravity, opencode, crush, pi, qwen, copilot, cursor) always reads unknown, on every platform, whatever the filesystem says', () => {
  const home = '/fake/home';
  const existsEverything = () => true; // even if this were somehow true, it must not matter
  for (const provider of ['grok', 'gemini', 'antigravity', 'opencode', 'crush', 'pi', 'qwen', 'copilot', 'cursor']) {
    assert.equal(shared.probeProviderLogin(provider, home, existsEverything, 'linux'), 'unknown', `${provider} has no verified signal`);
    assert.equal(shared.probeProviderLogin(provider, home, () => false, 'darwin'), 'unknown', `${provider} has no verified signal`);
  }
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
  assert.ok(rows.some((r) => r.provider === 'grok' && r.canLogin === false));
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

  const noCmd = handlers['accounts:login']({}, 'grok');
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
