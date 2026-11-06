'use strict';

/**
 * t-2133 (P0) — human report, Windows, 0.4.679: an agent on the explicit "Default" Claude
 * account (Dwight) runs `/login`, completes it in the browser, then gets "Sign-in completed
 * in the browser, but your credentials could not be saved to the credentials file".
 *
 * Root cause: t-2116/kev4 #1's F1 correction made `claudeConfigDirOverride` answer the EMPTY
 * STRING for the explicit-default/no-profile case, on the assumption that an empty
 * CLAUDE_CONFIG_DIR resolves identically to the var being unset, for every purpose the CLI
 * has. On Windows it does not: the CLI's credentials-path resolution does not treat `''` the
 * same as unset, so the spawned agent's `/login` writes nowhere the CLI will later read from.
 * `~/.claude` exists, is writable, `.credentials.json` is fine — the env the agent was spawned
 * with is the only thing wrong.
 *
 * Fix (src/shared/claudeProfiles.ts, src/main/index.ts): `claudeConfigDirOverride` now takes
 * the target platform and the caller's `defaultClaudeDir()`, and the no-profile/explicit-
 * default case is no longer one value:
 *   - win32, linux: the CLI's own default dir, named explicitly.
 *   - darwin: `undefined` -- the caller OMITS the key from the child env entirely (not '',
 *     not the default dir) -- Keychain's service-name resolution depends on the var's
 *     PRESENCE, not just its value.
 * An empty string must never reach the spawned env again, on any platform.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const acc = loadTs('src/shared/claudeProfiles.ts');
const mainAcc = loadTs('src/main/claudeProfiles.ts');
const { buildPtyEnv } = loadTs('src/main/ptyEnv.ts');

const DEFAULT_DIR = mainAcc.defaultClaudeDir();

// --------------------------------------------------- RED on the pre-fix shape (by hand)

/** The exact pre-t-2133 behaviour, reproduced by hand -- not a reference implementation to
 *  drift against, a CONTROL proving these tests actually discriminate the bug from the fix
 *  (same technique as t-2121's D2-extension verification). */
function oldClaudeConfigDirOverride(resolution) {
  return resolution.profile ? resolution.profile.configDir : '';
}

test('CONTROL: the old (t-2116/F1) answer was the empty string on every platform -- this is the exact bug', () => {
  for (const resolution of [{ explicitDefault: true }, {}]) {
    assert.equal(oldClaudeConfigDirOverride(resolution), '');
  }
});

test('the fixed claudeConfigDirOverride disagrees with the old one on win32/linux (explicit default)', () => {
  const resolution = { explicitDefault: true };
  assert.notEqual(acc.claudeConfigDirOverride(resolution, 'win32', DEFAULT_DIR), oldClaudeConfigDirOverride(resolution));
  assert.notEqual(acc.claudeConfigDirOverride(resolution, 'linux', DEFAULT_DIR), oldClaudeConfigDirOverride(resolution));
});

// --------------------------------------------------------------- the three platform answers

test('win32: the explicit-default / no-profile case resolves to the CLI\'s own default dir, never \'\'', () => {
  assert.equal(acc.claudeConfigDirOverride({ explicitDefault: true }, 'win32', DEFAULT_DIR), DEFAULT_DIR);
  assert.equal(acc.claudeConfigDirOverride({}, 'win32', DEFAULT_DIR), DEFAULT_DIR);
});

test('linux: same answer as win32 -- the CLI\'s own default dir, never \'\'', () => {
  assert.equal(acc.claudeConfigDirOverride({ explicitDefault: true }, 'linux', DEFAULT_DIR), DEFAULT_DIR);
  assert.equal(acc.claudeConfigDirOverride({}, 'linux', DEFAULT_DIR), DEFAULT_DIR);
});

test('darwin: the explicit-default / no-profile case is undefined -- the caller omits the key, never \'\' or the default dir', () => {
  assert.equal(acc.claudeConfigDirOverride({ explicitDefault: true }, 'darwin', DEFAULT_DIR), undefined);
  assert.equal(acc.claudeConfigDirOverride({}, 'darwin', DEFAULT_DIR), undefined);
});

test('a real profile wins on every platform, unaffected by any of this', () => {
  const profile = { id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/u/.claude-alt' };
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.equal(acc.claudeConfigDirOverride({ profile }, platform, DEFAULT_DIR), profile.configDir);
  }
});

// --------------------------------------------------- behavioral: the real spawn-env pipeline

/** Mirrors index.ts's real call site exactly (pinned below), through the REAL buildPtyEnv. */
function spawnEnvFor(platform, resolution, inheritedConfigDir) {
  const configDirOverride = acc.claudeConfigDirOverride(resolution, platform, DEFAULT_DIR);
  const parentEnv = inheritedConfigDir !== undefined
    ? { CLAUDE_CONFIG_DIR: inheritedConfigDir, PATH: '/usr/bin' }
    : { PATH: '/usr/bin' };
  const agentEnv = configDirOverride === undefined ? {} : { CLAUDE_CONFIG_DIR: configDirOverride };
  return buildPtyEnv(parentEnv, '/usr/bin', agentEnv, platform);
}

test('behavioral: Windows, Dwight\'s exact scenario -- explicit Default account, no inherited var -- spawns with the real default dir', () => {
  const env = spawnEnvFor('win32', { explicitDefault: true }, undefined);
  assert.equal(env.CLAUDE_CONFIG_DIR, DEFAULT_DIR);
  assert.notEqual(env.CLAUDE_CONFIG_DIR, '', 't-2133\'s exact regression must not reappear');
});

test('behavioral: Windows, Dwight\'s scenario WITH a lingering setx CLAUDE_CONFIG_DIR -- the default dir still wins, never the empty string, never the stale inherited value', () => {
  const env = spawnEnvFor('win32', { explicitDefault: true }, '/launcher/.claude-stale');
  assert.equal(env.CLAUDE_CONFIG_DIR, DEFAULT_DIR);
  assert.notEqual(env.CLAUDE_CONFIG_DIR, '/launcher/.claude-stale');
  assert.notEqual(env.CLAUDE_CONFIG_DIR, '');
});

test('behavioral: darwin, explicit Default account, NO inherited var -- the key is genuinely absent from the final env, not merely undefined-valued', () => {
  const env = spawnEnvFor('darwin', { explicitDefault: true }, undefined);
  assert.equal('CLAUDE_CONFIG_DIR' in env, false, 'the key must not exist in the final env object at all');
});

test('behavioral: darwin, explicit Default account, WITH an inherited var -- it survives (the accepted platform-specific tradeoff)', () => {
  const env = spawnEnvFor('darwin', { explicitDefault: true }, '/launcher/.claude-other');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/launcher/.claude-other');
});

// ------------------------------------------------------------------- source-text pins

test('the call site passes process.platform and defaultClaudeDir(), and omits the key rather than writing undefined', () => {
  const src = read('src/main/index.ts');
  assert.match(
    src,
    /if \(claudeAccount\) \{\s*\n\s*const configDirOverride = claudeConfigDirOverride\(claudeAccount, process\.platform, defaultClaudeDir\(\)\);\s*\n\s*opts\.env = \{ \.\.\.\(opts\.env \?\? \{\}\) \};\s*\n\s*if \(configDirOverride === undefined\) \{\s*\n\s*delete opts\.env\.CLAUDE_CONFIG_DIR;\s*\n\s*\} else \{\s*\n\s*opts\.env\.CLAUDE_CONFIG_DIR = configDirOverride;\s*\n\s*\}\s*\n\s*\}/
  );
});

test('claudeConfigDirOverride\'s own signature takes platform and defaultDir, returning string | undefined', () => {
  const src = read('src/shared/claudeProfiles.ts');
  assert.match(
    src,
    /export function claudeConfigDirOverride\(\s*\n\s*resolution: \{ profile\?: Pick<ClaudeProfile, 'configDir'>; explicitDefault\?: boolean \},\s*\n\s*platform: NodeJS\.Platform,\s*\n\s*defaultDir: string\s*\n\s*\): string \| undefined \{/
  );
  assert.match(src, /return platform === 'darwin' \? undefined : defaultDir;/);
});
