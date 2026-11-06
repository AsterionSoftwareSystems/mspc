'use strict';

/**
 * t-583 S3 (Kelly's S1 review note) — a statusLine tick is the most frequent hook event
 * (every few seconds per working Claude agent). S1's harvest read registry.json and
 * config.json on every one. Now:
 * - an agent's account is resolved (registry + config) only when it reports a
 *   CLAUDE_CONFIG_DIR it hasn't reported before;
 * - a tick whose numbers equal the store's in-memory entry returns before any read or
 *   write; config is read for the plan only when the numbers changed.
 * Trade-off: a plan changed in Settings is picked up at the account's next window
 * change (minutes), not the next tick.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { decoyHome } = require('./helpers/decoy-home.cjs');

const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const { HiveManager } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/main/hooks.ts');
const { UsageWindowStore } = loadTs('src/main/usageWindows.ts');

const LIVE = (five, reset = 1789320600) => ({ five_hour: { used_percentage: five, resets_at: reset }, seven_day: { used_percentage: 5, resets_at: 1789887600 } });

async function counted(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't583s3tick-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  decoyHome(t, 't583s3-home-'); // t-2112: the codex spawn below writes under homedir()/.codex
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'codex', cwd: home });
  const reads = { registry: 0, config: 0 };
  const realRegistry = hive.registry.bind(hive);
  hive.registry = () => { reads.registry++; return realRegistry(); };
  const cfg = { notifications: false, claudeProfiles: [{ id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/x/.claude-cuenta-2' }] };
  const server = new HookServer(hive, () => null, () => { reads.config++; return cfg; }, undefined, undefined, undefined, undefined, new UsageWindowStore(() => hive.root()));
  const tick = (id, five, extra = {}) => server.handle({ agent_id: id, hook_event_name: 'Status', rate_limits: LIVE(five), ...extra });
  const usage = () => {
    const f = path.join(hive.root(), 'usage.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).accounts : {};
  };
  return { reads, tick, usage, server };
}

test('t583 S3: ticks with unchanged numbers read neither registry.json nor config.json', async (t) => {
  const { reads, tick, usage } = await counted(t);
  await tick('jim-1', 12);
  assert.equal(usage()['claude:default'].fiveHour.usedPercentage, 12);
  const first = { ...reads };
  assert.ok(first.registry >= 1 && first.config >= 1, 'the first tick resolves the account and the plan');
  for (let i = 0; i < 5; i++) await tick('jim-1', 12);
  assert.deepEqual(reads, first, 'five identical ticks: zero reads');
});

test('t583 S3: changed numbers read config once (for the plan), never the registry', async (t) => {
  const { reads, tick, usage } = await counted(t);
  await tick('jim-1', 12);
  const r = reads.registry; const c = reads.config;
  await tick('jim-1', 13);
  assert.equal(reads.registry, r, 'the account is already known');
  assert.equal(reads.config, c + 1, 'one read, for the plan');
  assert.equal(usage()['claude:default'].fiveHour.usedPercentage, 13);
});

test('t583 S3: a new CLAUDE_CONFIG_DIR re-resolves the account; a non-Claude agent still records nothing', async (t) => {
  const { reads, tick, usage, server } = await counted(t);
  await tick('jim-1', 12);
  const r = reads.registry;
  await tick('jim-1', 40, { claude_config_dir: '/home/x/.claude-cuenta-2' });
  assert.equal(reads.registry, r + 1, 'a dir it had not reported: resolved again');
  assert.equal(usage()['claude:cuenta-2'].fiveHour.usedPercentage, 40);
  assert.equal(server.usageKeyFor('jim-1'), 'claude:cuenta-2');
  await tick('pam-1', 90);
  assert.equal(usage()['claude:default'].fiveHour.usedPercentage, 12, 'pam (codex) changed nothing');
  assert.equal(Object.keys(usage()).length, 2);
});
