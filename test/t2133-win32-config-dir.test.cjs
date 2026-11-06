'use strict';

/**
 * t-2133 (P0) — human report, Windows, 0.4.679: an agent on the explicit "Default" Claude
 * account (Dwight) runs `/login`, completes it in the browser, then gets "Sign-in completed
 * in the browser, but your credentials could not be saved to the credentials file".
 *
 * This bug was fixed TWICE. Both earlier answers were wrong for the same underlying reason,
 * caught by Jim's re-measurement against the real CLI (2.1.319, decoy HOME, cwd deliberately
 * NOT $HOME):
 *
 *   | CLAUDE_CONFIG_DIR | .claude.json               | config dir (projects/, backups/, plugins/) |
 *   | unset             | $HOME/.claude.json         | $HOME/.claude/...                          |
 *   | $HOME/.claude     | $HOME/.claude/.claude.json | $HOME/.claude/...                          |
 *   | '' (empty)        | $HOME/.claude.json         | the CWD (!)                                |
 *
 *   - Round 1 (t-2116/kev4 #1's F1): the no-profile/explicit-default case answered the EMPTY
 *     STRING, on the (wrong) assumption it resolves identically to unset. It does not: the
 *     CLI's CONFIG DIR (where credentials, transcripts and backups actually live) resolves
 *     against the spawn's CWD instead of $HOME/.claude -- the exact Windows "/login can't
 *     save credentials" bug, and a live Linux bug besides (writes `projects/`/`backups/`/
 *     `plugins/` into the agent's repo cwd).
 *   - Round 2 (t-2133's first correction): named `defaultClaudeDir()` out loud on win32/linux
 *     instead. That reopened F1's ORIGINAL finding -- the CLI moves `.claude.json` INSIDE the
 *     named dir instead of reading the sibling file, de-identifying every real agent on the
 *     default login. Jim confirmed this still reproduces on 2.1.319.
 *   - Round 3 (this file): the only answer with no failure mode on any platform is for
 *     CLAUDE_CONFIG_DIR to be GENUINELY ABSENT from the spawned env -- never '', never a
 *     named dir, and (on every platform, not just darwin) stripped from whatever was
 *     INHERITED too, or an operator export / Windows `setx` would still win.
 *
 * Fix: claudeConfigDirOverride(resolution) is back to a 1-arg pure function returning
 * `string | undefined` (no platform parameter -- the answer no longer varies by platform).
 * buildPtyEnv (ptyEnv.ts) gained an `unset` parameter that deletes named keys from the
 * INHERITED layer too (case-insensitively on win32), and index.ts's call site uses it
 * whenever claudeConfigDirOverride answers undefined.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const acc = loadTs('src/shared/claudeProfiles.ts');
const { buildPtyEnv } = loadTs('src/main/ptyEnv.ts');

// --------------------------------------------------- RED on both prior (wrong) shapes

/** Round 1's exact answer -- not a reference to drift against, a CONTROL proving these
 *  tests actually discriminate the bug from the fix. */
function round1EmptyString(resolution) {
  return resolution.profile ? resolution.profile.configDir : '';
}

/** Round 2's exact answer (t-2133's own first, also-wrong correction). */
function round2NamedDefaultDir(resolution, defaultDir) {
  return resolution.profile ? resolution.profile.configDir : defaultDir;
}

test('CONTROL: round 1 (F1) answered the empty string -- the CLI then resolves its config dir against the spawn\'s cwd, not $HOME/.claude', () => {
  for (const resolution of [{ explicitDefault: true }, {}]) {
    assert.equal(round1EmptyString(resolution), '');
  }
});

test('CONTROL: round 2 (t-2133\'s own first correction) named defaultClaudeDir() out loud -- reopens F1\'s original de-identification finding', () => {
  for (const resolution of [{ explicitDefault: true }, {}]) {
    assert.equal(round2NamedDefaultDir(resolution, '/home/u/.claude'), '/home/u/.claude');
  }
});

test('the real claudeConfigDirOverride disagrees with BOTH prior answers for the no-profile case', () => {
  for (const resolution of [{ explicitDefault: true }, {}]) {
    const real = acc.claudeConfigDirOverride(resolution);
    assert.notEqual(real, round1EmptyString(resolution));
    assert.notEqual(real, round2NamedDefaultDir(resolution, '/home/u/.claude'));
    assert.equal(real, undefined);
  }
});

// --------------------------------------------------------------- the final answer

test('claudeConfigDirOverride: the explicit-default / no-profile case is undefined, on every platform, no platform parameter needed any more', () => {
  assert.equal(acc.claudeConfigDirOverride({ explicitDefault: true }), undefined);
  assert.equal(acc.claudeConfigDirOverride({}), undefined);
});

test('claudeConfigDirOverride: a real profile wins, unaffected by any of this', () => {
  const profile = { id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/u/.claude-alt' };
  assert.equal(acc.claudeConfigDirOverride({ profile }), profile.configDir);
});

// --------------------------------------------------- behavioral: the real spawn-env pipeline

/** Mirrors index.ts's real call site exactly (pinned below), through the REAL buildPtyEnv. */
function spawnEnvFor(platform, resolution, inheritedConfigDir) {
  const configDirOverride = acc.claudeConfigDirOverride(resolution);
  const parentEnv = inheritedConfigDir !== undefined
    ? { CLAUDE_CONFIG_DIR: inheritedConfigDir, PATH: '/usr/bin' }
    : { PATH: '/usr/bin' };
  const agentEnv = configDirOverride === undefined ? {} : { CLAUDE_CONFIG_DIR: configDirOverride };
  const unset = configDirOverride === undefined ? ['CLAUDE_CONFIG_DIR'] : undefined;
  return buildPtyEnv(parentEnv, '/usr/bin', agentEnv, platform, unset);
}

for (const platform of ['win32', 'linux', 'darwin']) {
  test(`behavioral (${platform}): Dwight's exact scenario -- explicit Default account, no inherited var -- the key is genuinely absent`, () => {
    const env = spawnEnvFor(platform, { explicitDefault: true }, undefined);
    assert.ok(!('CLAUDE_CONFIG_DIR' in env), 'the key must not exist in the final env object at all');
  });

  test(`behavioral (${platform}): Dwight's scenario WITH a lingering setx/export CLAUDE_CONFIG_DIR -- it must NOT survive either`, () => {
    const env = spawnEnvFor(platform, { explicitDefault: true }, '/launcher/.claude-stale');
    assert.ok(!('CLAUDE_CONFIG_DIR' in env), 'an inherited value must not win on ANY platform (t-2133 round 3 closes the darwin-only exception round 2 had accepted)');
  });

  test(`behavioral (${platform}): a real profile always wins, inherited value or not`, () => {
    const profile = { id: 'cuenta-2', configDir: '/data/cuenta-2' };
    assert.equal(spawnEnvFor(platform, { profile }, undefined).CLAUDE_CONFIG_DIR, profile.configDir);
    assert.equal(spawnEnvFor(platform, { profile }, '/launcher/.claude-stale').CLAUDE_CONFIG_DIR, profile.configDir);
  });
}

test('behavioral (win32): a differently-cased inherited setx (Claude_Config_Dir) must not survive either', () => {
  const env = buildPtyEnv(
    { Claude_Config_Dir: 'C:\\launcher\\.claude-stale', PATH: 'C:\\x' },
    'C:\\bin',
    {},
    'win32',
    ['CLAUDE_CONFIG_DIR']
  );
  assert.ok(!('Claude_Config_Dir' in env));
  assert.ok(!('CLAUDE_CONFIG_DIR' in env));
});

test('mutant check: a fix that keeps the inherited key (forgets to pass `unset`) must fail this suite', () => {
  // Reproduces exactly what index.ts would do if it only deleted opts.env.CLAUDE_CONFIG_DIR
  // (round 3's layer-3 half) without also populating opts.unsetEnv (the layer-1 half Jim
  // flagged as missing from the first round-3 attempt).
  const configDirOverride = acc.claudeConfigDirOverride({ explicitDefault: true });
  assert.equal(configDirOverride, undefined);
  const agentEnvOnly = {}; // key correctly excluded from agentEnv
  const envWithoutUnset = buildPtyEnv(
    { CLAUDE_CONFIG_DIR: '/launcher/.claude-stale', PATH: '/x' },
    '/bin',
    agentEnvOnly,
    'linux'
    // `unset` omitted on purpose -- this is the mutant-equivalent incomplete fix.
  );
  assert.equal(envWithoutUnset.CLAUDE_CONFIG_DIR, '/launcher/.claude-stale', 'without `unset`, CLAUDE_CONFIG_KEEP lets the inherited value through -- this is the exact bug an incomplete fix would reintroduce, proving the real call site\'s `unset` wiring (pinned below) is load-bearing, not cosmetic');
});

// ------------------------------------------------------------------- source-text pins

test('the call site passes claudeConfigDirOverride(claudeAccount) with no extra args, and pushes onto opts.unsetEnv when absent', () => {
  const src = read('src/main/index.ts');
  assert.match(
    src,
    /if \(claudeAccount\) \{\s*\n\s*const configDirOverride = claudeConfigDirOverride\(claudeAccount\);\s*\n\s*opts\.env = \{ \.\.\.\(opts\.env \?\? \{\}\) \};\s*\n\s*if \(configDirOverride === undefined\) \{\s*\n\s*delete opts\.env\.CLAUDE_CONFIG_DIR;\s*\n\s*opts\.unsetEnv = \[\.\.\.\(opts\.unsetEnv \?\? \[\]\), 'CLAUDE_CONFIG_DIR'\];\s*\n\s*\} else \{\s*\n\s*opts\.env\.CLAUDE_CONFIG_DIR = configDirOverride;\s*\n\s*\}\s*\n\s*\}/
  );
});

test('claudeConfigDirOverride\'s own signature is back to one argument, returning string | undefined', () => {
  const src = read('src/shared/claudeProfiles.ts');
  assert.match(
    src,
    /export function claudeConfigDirOverride\(\s*\n\s*resolution: \{ profile\?: Pick<ClaudeProfile, 'configDir'>; explicitDefault\?: boolean \}\s*\n\s*\): string \| undefined \{/
  );
  assert.match(src, /return resolution\.profile \? resolution\.profile\.configDir : undefined;/);
});

test('buildPtyEnv\'s signature carries the new `unset` parameter and strips it from `inherited`', () => {
  const src = read('src/main/ptyEnv.ts');
  assert.match(src, /unset\?: string\[\]/);
  assert.match(src, /if \(unset\?\.length\)/);
});

test('pty.ts\'s SpawnOptions carries unsetEnv and threads it into buildPtyEnv', () => {
  const src = read('src/main/pty.ts');
  assert.match(src, /unsetEnv\?: string\[\];/);
  assert.match(src, /buildPtyEnv\(\{ \.\.\.shellVars, \.\.\.process\.env \}, userPath, opts\.env, undefined, opts\.unsetEnv\)/);
});
