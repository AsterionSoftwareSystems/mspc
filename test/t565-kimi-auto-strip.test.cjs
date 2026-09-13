'use strict';

/**
 * t-565 (god, from the t-562b comparison with the Kimi test build): the Kimi CLI exits at spawn
 * with "Cannot combine --prompt with --auto" when both are on its command line.
 * argsWithAutoModeFlag already stops the APP from adding --auto next to -p/--prompt; a
 * hand-written command could still carry both. The test build dropped --auto at the spawn
 * chokepoint (KIMI_PROMPT_AUTO_EXCLUSION); this ports that: spawnAgentCore strips it and logs
 * a line. Only providers whose preset has autoModeExcludedBy (Kimi) are touched.
 *
 * NOT PROVEN here: a real Kimi spawn (no Kimi CLI run in the suite).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const P = loadTs('src/shared/agentProvider.ts');

test('kimi is a provider and its preset excludes --auto with -p/--prompt (the premise)', () => {
  assert.ok(P.isAgentProvider('kimi'));
  assert.equal(P.autoModeFlagForProvider('kimi'), '--auto');
});

test('Kimi: a hand-written -p/--prompt + --auto loses --auto, and says what it dropped', () => {
  assert.deepEqual(P.stripExcludedAutoMode('kimi', ['-p', 'hi', '--auto']), { args: ['-p', 'hi'], dropped: ['--auto'] });
  assert.deepEqual(P.stripExcludedAutoMode('kimi', ['--auto', '--prompt=hi']), { args: ['--prompt=hi'], dropped: ['--auto'] });
  assert.deepEqual(P.stripExcludedAutoMode('kimi', ['--auto', '-p', 'x', '--auto']), { args: ['-p', 'x'], dropped: ['--auto', '--auto'] });
});

test('Kimi: only -p, or only --auto, stays as it is', () => {
  assert.deepEqual(P.stripExcludedAutoMode('kimi', ['-p', 'hi']), { args: ['-p', 'hi'], dropped: [] });
  assert.deepEqual(P.stripExcludedAutoMode('kimi', ['--auto']), { args: ['--auto'], dropped: [] });
  assert.deepEqual(P.stripExcludedAutoMode('kimi', []), { args: [], dropped: [] });
});

test('other providers with the same flags are untouched', () => {
  for (const prov of ['claude', 'codex']) {
    assert.deepEqual(P.stripExcludedAutoMode(prov, ['-p', 'hi', '--auto']), { args: ['-p', 'hi', '--auto'], dropped: [] }, prov);
  }
});

test('spawnAgentCore applies it after the auto-mode flag, and logs a line when it drops one', () => {
  const main = code('src/main/index.ts');
  assert.match(main, /const stripped = stripExcludedAutoMode\(provider, argsWithAutoModeFlag\(opts\.args \?\? \[\], cfg\.autoMode, provider\)\);\s*if \(stripped\.dropped\.length\) \{\s*console\.warn\(/);
  assert.match(main, /hive\.appendLog\(\{ kind: 'auto-flag-dropped'/);
  assert.match(main, /const args = stripped\.args;/);
});
