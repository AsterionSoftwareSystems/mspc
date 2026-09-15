'use strict';

/**
 * t-611b (Kelly's nits on c98a739):
 *  1. The headless ephemeral-worker spawn fails fast on a missing CLI and tells god.
 *     For a present-but-NOT-executable engine it said `engine CLI "claude" is not
 *     installed`, so god might try to install it. It now names the path and the fix
 *     (chmod +x), plus the npm install.cjs fix for a claude-code stub. A truly missing
 *     CLI keeps the old words.
 *  2. BLOCKED_NOTICE_SCRIPT's doc comment had ended up stacked above
 *     claudeNpmPackageOf's; it sits on its own const again.
 * index.ts is pinned against its source (it cannot be loaded here); shellEnv.ts is
 * loaded for real to prove the move changed no behaviour.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('t611b: the headless worker names a present-but-not-executable engine with its fix, instead of "not installed"', () => {
  const idx = src('src/main/index.ts');
  const a = idx.indexOf('  if (!ptyManager.isCommandAvailable(bin)) {\n');
  assert.ok(a !== -1, 'the fail-fast branch keeps its guard literal');
  const block = idx.slice(a, idx.indexOf('\n    return;\n  }', a));
  assert.match(block, /const blockedAt = ptyManager\.commandBlockedAt\(bin\);/);
  assert.match(block, /is present but not executable at \$\{blockedAt\}: chmod \+x \$\{blockedAt\}/);
  assert.match(block, /const pkg = claudeNpmPackageOf\(blockedAt\);[\s\S]*node \$\{pkg\}\/install\.cjs/);
  assert.match(block, /\} else \{\n\s+fail\(`engine CLI "\$\{bin\}" is not installed`\);/, 'a truly missing CLI keeps the old words');
  assert.match(idx, /import \{[^}]*\bclaudeNpmPackageOf\b[^}]*\} from '\.\/shellEnv';/);
  // command-name-validation's order still holds: the name guard precedes the availability check
  assert.ok(idx.indexOf('if (!isSafeCommandName(bin) && !isAbsolute(bin)) {') < idx.indexOf('if (!ptyManager.isCommandAvailable(bin))'));
});

test("t611b: BLOCKED_NOTICE_SCRIPT's doc sits on its own const again (not stacked on claudeNpmPackageOf's)", () => {
  const se = src('src/main/shellEnv.ts');
  assert.match(se, /reach the shell\. \*\/\nexport const BLOCKED_NOTICE_SCRIPT = /);
  assert.doesNotMatch(se, /reach the shell\. \*\/\n\/\*\* t-611: the @anthropic-ai\/claude-code npm package/);
  assert.equal(loadTs('src/main/shellEnv.ts').BLOCKED_NOTICE_SCRIPT, 'printf \'%s\\n\' "$1"; exit 1', 'the move changed nothing');
});
