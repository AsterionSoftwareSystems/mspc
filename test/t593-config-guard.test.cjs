'use strict';

/**
 * t-593 (stage 1) — claude's "Configuration error" screen: recognise it, and never start
 * a claude while its config file is a sandbox placeholder.
 *
 * While a Claude Code Bash command runs in its sandbox, ~/.claude/.config.json sits on
 * the host as a 0-byte read-only placeholder. A claude that starts then stops at
 * "Configuration error — 1. Exit / 2. Reset", and an automated Enter picks Exit.
 *
 * What these tests hold (stage 1):
 *   - the screen is recognised as a pure function — through escapes, split chunks and
 *     words placed without spaces — and ordinary text is not; the watch answers only
 *     while armed;
 *   - the config file is classified absent / valid / invalid (a placeholder is invalid);
 *   - before every claude spawn the app waits 3 s, 10 s, 30 s… until the file is absent
 *     or valid (index.ts), and only ever READS it.
 * Stage 2 (after t-591b's submit helper lands) plugs the detection in as a blocker in
 * that helper — the Enter is not touched here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadTs = require('./load-ts.cjs');
const G = loadTs('src/shared/claudeConfigGuard.ts');
const { gateClaudeConfig } = loadTs('src/main/claudeConfigGate.ts');

// Oscar's real screen (t-593 report), with the kind of escapes a TUI prints; "Configuration
// error" placed with a cursor move instead of a space.
const SCREEN = '\x1b[?25l\x1b[2J\x1b[H\x1b[31mClaude configuration file at ~/.claude/.config.json is corrupted: JSON Parse error: Unexpected EOF\x1b[0m\r\n\r\n'
  + '\x1b[1mConfiguration\x1b[1Cerror\x1b[22m\r\n\x1b[36m❯\x1b[39m 1. Exit and fix manually (default)\r\n  2. Reset with default configuration\r\n';

test('t593: the screen is recognised through escapes, split chunks and missing spaces — ordinary text is not', () => {
  assert.equal(G.showsConfigErrorScreen(G.stripTerminal(SCREEN)), true);
  const w = new G.ConfigScreenWatch();
  assert.equal(w.feed(SCREEN.slice(0, 40)), false, 'half a line is not the screen');
  assert.equal(w.feed(SCREEN.slice(40)), true, 'the rest of it is');
  for (const benign of ['Welcome to Claude Code', 'no configuration errors found', 'Configuration error', 'The config file is corrupted? Not here.']) {
    assert.equal(G.showsConfigErrorScreen(benign), false, `must not match: ${benign}`);
  }
  assert.equal(G.showsConfigErrorScreen('Configuration error\n 1. Exit and fix manually'), true);
  assert.equal(G.showsConfigErrorScreen('Claude configuration file at /x/.config.json is corrupted'), true);
});

test('t593: the watch only answers while armed — disarmed, even the real screen is ignored', () => {
  const w = new G.ConfigScreenWatch();
  w.disarm();
  assert.equal(w.feed(SCREEN), false);
  w.rearm();
  assert.equal(w.feed(SCREEN), true);
});

test('t593: the config file is absent, valid or invalid (a 0-byte placeholder is invalid); the ladder is 3s, 10s, 30s…', () => {
  assert.equal(G.classifyClaudeConfig(null), 'absent');
  assert.equal(G.classifyClaudeConfig(new Uint8Array(0)), 'invalid');
  assert.equal(G.classifyClaudeConfig(''), 'invalid');
  assert.equal(G.classifyClaudeConfig('{'), 'invalid');
  assert.equal(G.classifyClaudeConfig(Buffer.from('{"numStartups":3}')), 'valid');
  assert.equal(G.configAllowsStart('absent') && G.configAllowsStart('valid') && !G.configAllowsStart('invalid'), true);
  assert.deepEqual([0, 1, 2, 3, 9].map(G.retryDelay), [3000, 10000, 30000, 30000, 30000]);
});

test('t593: the file claude reads — the agent\'s CLAUDE_CONFIG_DIR, then the app\'s, then ~/.claude', () => {
  assert.equal(G.claudeConfigFilePath({ CLAUDE_CONFIG_DIR: '/p/acct' }, { CLAUDE_CONFIG_DIR: '/app' }, '/h'), '/p/acct/.config.json');
  assert.equal(G.claudeConfigFilePath({}, { CLAUDE_CONFIG_DIR: '/app/' }, '/h'), '/app/.config.json');
  assert.equal(G.claudeConfigFilePath(undefined, {}, '/home/u/'), '/home/u/.claude/.config.json');
});

const kinds = (logs) => logs.map((e) => e.kind);

test('t593: before a claude spawn — no wait when the file is absent or valid; otherwise it waits 3s, 10s, 30s… until it is', async () => {
  let t = 0; const slept = []; const logs = [];
  const sleep = async (ms) => { slept.push(ms); t += ms; };
  const r0 = await gateClaudeConfig('/fake/.config.json', { readConfig: () => null, log: (e) => logs.push(e), sleep, now: () => t });
  assert.deepEqual([r0.state, r0.waitedMs, slept.length, logs.length], ['absent', 0, 0, 0]);
  const rv = await gateClaudeConfig('/fake/.config.json', { readConfig: () => Buffer.from('{}'), log: (e) => logs.push(e), sleep, now: () => t });
  assert.deepEqual([rv.state, slept.length, logs.length], ['valid', 0, 0], 'a valid file: no wait, nothing logged');
  let n = 0;
  const r1 = await gateClaudeConfig('/fake/.config.json', {
    readConfig: () => (n++ < 3 ? new Uint8Array(0) : null), log: (e) => logs.push(e), sleep, now: () => t
  });
  assert.equal(r1.state, 'absent', 'the sandboxed command finished: the placeholder is gone');
  assert.deepEqual(slept, [3000, 10000, 30000]);
  assert.equal(r1.waitedMs, 43000);
  assert.deepEqual(kinds(logs), ['agent-spawn-config-wait', 'agent-spawn-config-ready']);
  assert.equal(logs[0].config, 'invalid');
});

test('t593: past its cap the gate returns anyway and says so; an unreadable file counts as not ready', async () => {
  let t = 0; const logs = [];
  const r = await gateClaudeConfig('/fake/.config.json', {
    readConfig: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
    log: (e) => logs.push(e), sleep: async (ms) => { t += ms; }, now: () => t, maxWaitMs: 60_000
  });
  assert.equal(r.state, 'invalid');
  assert.ok(r.waitedMs >= 60_000);
  assert.deepEqual(kinds(logs), ['agent-spawn-config-wait', 'agent-spawn-config-wait-timeout']);
});

test('t593: index.ts waits for the file before every claude spawn (not an installer PTY), logging to the hive', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /import \{ gateClaudeConfig \} from '\.\/claudeConfigGate';/);
  assert.match(index, /if \(provider === 'claude' && typeof opts\.shellScript !== 'string'\) \{\n\s*const configPath = claudeConfigFilePath\(opts\.env, process\.env, homedir\(\)\);/);
  assert.match(index, /await gateClaudeConfig\(configPath, \{ readConfig, log: \(e\) => \{ try \{ hive\.appendLog\(\{ \.\.\.e, ptyId: opts\.id \}\); \}/);
  const gateAt = index.indexOf('await gateClaudeConfig(configPath');
  const spawnAt = index.indexOf('const res = ptyManager.spawn(opts, owner);');
  assert.ok(gateAt > 0 && gateAt < spawnAt && spawnAt - gateAt < 400, 'the wait sits right before the spawn');
});

test('t593: nothing in the gate or the detection can change the config file — it is only ever read', () => {
  for (const f of ['src/shared/claudeConfigGuard.ts', 'src/main/claudeConfigGate.ts']) {
    const src = read(f);
    for (const w of ['writeFileSync', 'unlinkSync', 'rmSync', 'renameSync', 'chmodSync', 'appendFileSync', 'openSync', 'writeFile(', 'unlink(']) {
      assert.ok(!src.includes(w), `${f} uses ${w}`);
    }
  }
});
