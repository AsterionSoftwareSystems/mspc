// t-2138 (A): the harness-managed Codex CLI update. Decisions only (no npm, no electron).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { parseCodexVersion, compareVersions, planCodexUpdate, codexInstallArgs } = loadTs('src/main/codexUpdate.ts');

const agent = (o = {}) => ({ agentId: 'ryan', name: 'Ryan', idle: true, restartable: true, ...o });

test('versions: parse the CLI banner and npm view output; compare numerically', () => {
  assert.equal(parseCodexVersion('codex-cli 0.154.0\n'), '0.154.0');
  assert.equal(parseCodexVersion('0.174.0'), '0.174.0');
  assert.equal(parseCodexVersion('npm ERR! network'), null);
  assert.equal(compareVersions('0.154.0', '0.174.0'), -1);
  assert.equal(compareVersions('0.174.0', '0.174.0'), 0);
  assert.equal(compareVersions('0.99.0', '0.100.0'), -1, 'numeric, not lexical');
  assert.equal(compareVersions('0.175.0-alpha.1', '0.175.0'), -1);
});

test('plan: up to date, offline, mid-turn wait, update with restart/skip lists', () => {
  assert.equal(planCodexUpdate('0.174.0', '0.174.0', [agent()]).action, 'none');
  assert.equal(planCodexUpdate('0.154.0', null, [agent()]).action, 'none', 'offline: never a blind install');
  const w = planCodexUpdate('0.154.0', '0.174.0', [agent({ idle: false })]);
  assert.equal(w.action, 'wait', 'never interrupts a turn');
  assert.match(w.reason, /Ryan/);
  const u = planCodexUpdate('0.154.0', '0.174.0', [agent(), agent({ agentId: 'pam', name: 'Pam', restartable: false })]);
  assert.deepEqual([u.action, u.restart, u.skipped], ['update', ['ryan'], ['pam']]);
  assert.equal(planCodexUpdate(null, '0.174.0', []).action, 'update', 'not installed: install');
});

test('install is pinned to the version shown to the human', () => {
  assert.deepEqual(codexInstallArgs('0.174.0'), ['install', '-g', '@openai/codex@0.174.0']);
});

test('main: stop BEFORE install, respawn resuming AFTER; paused/halted agents are never stopped', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const body = src.slice(src.indexOf("ipcMain.handle('codex:update',"), src.indexOf('// ─── IPC: semantic memory'));
  const stop = body.indexOf('restartPorts.forceStop'), inst = body.indexOf('codexInstallArgs('), resp = body.indexOf("'agent:unstickRestart'");
  assert.ok(stop > 0 && stop < inst && inst < resp, 'order: stop → install → respawn');
  assert.match(src, /restartable: [^\n]*\n\s*&& !\(\(\) => \{ const c = control\.snapshot\(agentId\); return c\.paused \|\| c\.halted; \}\)\(\)/);
  assert.match(src, /inferAgentProvider\(undefined, a\?\.provider\) !== 'codex'\) continue;/, 'only Codex agents are touched');
});
