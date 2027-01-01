'use strict';

/**
 * t-583 S1 — every provider account has a PLAN, and each Claude account's REAL
 * usage window (statusLine rate_limits) lands in <hive>/usage.json.
 *
 * - shared/providerPlans.ts: the catalog, Nicolás's prefilled plans, the sanitizer
 *   that keeps only catalog ids, and the Claude account an agent runs on (from its
 *   CLAUDE_CONFIG_DIR — so an unregistered ~/.claude-alt never merges into the
 *   default account's window).
 * - main/usageWindows.ts: rate_limits parsed down to used_percentage + resets_at,
 *   one entry per account, rewritten only when the numbers change.
 * - HookServer: a Claude agent's Status tick feeds it; nothing else does.
 * - The shim (HOOK_SHIM, written by the hive): forwards CLAUDE_CONFIG_DIR on a
 *   status tick — run for real against a socket here.
 *
 * The rate_limits shape is the one captured live on the fork (claude 2.1.270):
 *   { five_hour: { used_percentage: 12, resets_at: 1789320600 },
 *     seven_day: { used_percentage: 5,  resets_at: 1789887600 } }
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadTs = require('./load-ts.cjs');
const { decoyHome } = require('./helpers/decoy-home.cjs');

// hooks.ts pulls Notification from electron (same seed as hive-roster-injection).
const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const plansMod = loadTs('src/shared/providerPlans.ts');
const { PROVIDER_PLAN_CATALOG, DEFAULT_PROVIDER_PLANS, planAccountKey, sanitizeProviderPlans, resolvePlan, claudeAccountIdForDir } = plansMod;
const { parseRateLimits, UsageWindowStore } = loadTs('src/main/usageWindows.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/main/hooks.ts');

const LIVE = {
  five_hour: { used_percentage: 12, resets_at: 1789320600 },
  seven_day: { used_percentage: 5, resets_at: 1789887600 }
};
const PROFILES = { claudeProfiles: [{ id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/x/.claude-cuenta-2' }] };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ── plans ────────────────────────────────────────────────────────────────────

test('t583 S1: the prefilled plans are Nicolás\'s, and every default is in its catalog', () => {
  assert.deepEqual(DEFAULT_PROVIDER_PLANS, { claude: 'max-20x', codex: 'chatgpt-plus', gemini: 'gemini-plus', kimi: 'allegretto' });
  for (const [provider, id] of Object.entries(DEFAULT_PROVIDER_PLANS)) {
    assert.ok(PROVIDER_PLAN_CATALOG[provider].some((o) => o.id === id), `${provider}'s default ${id} is a catalog id`);
  }
  assert.deepEqual(resolvePlan(undefined, 'claude'), { id: 'max-20x', label: 'Claude Max 20x', source: 'default' });
  assert.deepEqual(resolvePlan({}, 'kimi'), { id: 'allegretto', label: 'Kimi Allegretto', source: 'default' });
  assert.equal(resolvePlan({}, 'crush'), undefined, 'a provider with no catalog has no plan');
});

test('t583 S1: account keys — Claude per account (default = the CLI login), everyone else per provider', () => {
  assert.equal(planAccountKey('claude'), 'claude:default');
  assert.equal(planAccountKey('claude', 'cuenta-2'), 'claude:cuenta-2');
  assert.equal(planAccountKey('codex'), 'codex');
  assert.deepEqual(resolvePlan({ 'claude:cuenta-2': 'max-5x' }, 'claude', 'cuenta-2'), { id: 'max-5x', label: 'Claude Max 5x', source: 'entered' });
  assert.equal(resolvePlan({ 'claude:cuenta-2': 'max-5x' }, 'claude').source, 'default', 'another account keeps its own default');
});

test('t583 S1: the sanitizer keeps only catalog ids under valid account keys', () => {
  assert.deepEqual(sanitizeProviderPlans({
    'claude:default': 'pro',
    'claude:cuenta-2': 'max-20x',
    codex: 'chatgpt-pro',
    gemini: 'google-ai-ultra',
    kimi: 'allegro',
    'claude:Bad Id': 'pro',          // not a profile id
    claude: 'pro',                   // Claude is per account, never bare
    codex2: 'chatgpt-plus',          // unknown provider
    crush: 'anything',               // provider without a catalog
    grok: 'pro',                     // same
    'claude:x': 'chatgpt-plus',      // another provider's plan
    kimiX: 'allegretto',
    'claude:y': 42,                  // not a string
    'claude:z': 'max-20x '           // not exactly an id
  }), {
    'claude:default': 'pro', 'claude:cuenta-2': 'max-20x', codex: 'chatgpt-pro', gemini: 'google-ai-ultra', kimi: 'allegro'
  });
  assert.deepEqual(sanitizeProviderPlans(null), {});
  assert.deepEqual(sanitizeProviderPlans(['pro']), {});
  assert.deepEqual(sanitizeProviderPlans('pro'), {});
});

test('t583 S1: the Claude account comes from CLAUDE_CONFIG_DIR — an unregistered dir is never merged into default', () => {
  assert.equal(claudeAccountIdForDir(PROFILES, undefined), 'default');
  assert.equal(claudeAccountIdForDir(PROFILES, ''), 'default');
  assert.equal(claudeAccountIdForDir(PROFILES, '/home/x/.claude-cuenta-2'), 'cuenta-2');
  assert.equal(claudeAccountIdForDir(PROFILES, '/home/x/.claude-cuenta-2/'), 'cuenta-2', 'trailing slash tolerated');
  assert.equal(claudeAccountIdForDir(PROFILES, '/home/x/.claude-alt'), 'unregistered');
  assert.equal(claudeAccountIdForDir({}, '/home/x/.claude-alt'), 'unregistered');
});

// ── rate_limits ──────────────────────────────────────────────────────────────

test('t583 S1: rate_limits is kept down to used_percentage + resets_at (the live shape)', () => {
  assert.deepEqual(parseRateLimits(LIVE), {
    fiveHour: { usedPercentage: 12, resetsAt: 1789320600 },
    sevenDay: { usedPercentage: 5, resetsAt: 1789887600 }
  });
  assert.deepEqual(parseRateLimits({ five_hour: { used_percentage: 99.5, resets_at: 1789320600.9, extra: 'x' }, spend_limit: { used_usd: 3 } }),
    { fiveHour: { usedPercentage: 99.5, resetsAt: 1789320600 } }, 'extra fields and other windows are dropped');
  for (const bad of [null, undefined, 'x', 42, [], {}, { five_hour: null },
    { five_hour: { used_percentage: -1, resets_at: 1 } }, { five_hour: { used_percentage: 101, resets_at: 1 } },
    { five_hour: { used_percentage: '12', resets_at: 1 } }, { five_hour: { used_percentage: 12, resets_at: 0 } },
    { five_hour: { used_percentage: 12 } }, { five_hour: { used_percentage: NaN, resets_at: 1 } }]) {
    assert.equal(parseRateLimits(bad), null, `no window from ${JSON.stringify(bad)}`);
  }
});

test('t583 S1: usage.json is written on first sight and on change only, one entry per account', () => {
  const hiveRoot = tmp('t583-hive-');
  let now = 1000;
  const store = new UsageWindowStore(() => hiveRoot, () => now);
  const file = path.join(hiveRoot, 'usage.json');
  const w = parseRateLimits(LIVE);
  const plan = resolvePlan({}, 'claude');

  assert.equal(store.note('claude:default', w, { account: 'default', agentId: 'jim', plan }), true);
  const first = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(first.accounts['claude:default'], {
    provider: 'claude', account: 'default',
    fiveHour: { usedPercentage: 12, resetsAt: 1789320600 }, sevenDay: { usedPercentage: 5, resetsAt: 1789887600 },
    plan: { id: 'max-20x', label: 'Claude Max 20x', source: 'default' }, observedAt: 1000, agentId: 'jim'
  });
  assert.equal(first.version, 1);

  now = 2000;
  const mtime = fs.statSync(file).mtimeMs;
  assert.equal(store.note('claude:default', parseRateLimits(LIVE), { account: 'default', agentId: 'kevin', plan }), false,
    'the same numbers from another agent on the same account do not rewrite the file');
  assert.equal(fs.statSync(file).mtimeMs, mtime);

  assert.equal(store.note('claude:default', parseRateLimits({ ...LIVE, five_hour: { used_percentage: 13, resets_at: 1789320600 } }),
    { account: 'default', agentId: 'kevin', plan }), true, 'a changed percentage rewrites');
  assert.equal(store.note('claude:default', parseRateLimits({ ...LIVE, five_hour: { used_percentage: 13, resets_at: 1789338600 } }),
    { account: 'default', agentId: 'kevin', plan }), true, 'a new reset rewrites');
  assert.equal(store.note('claude:default', parseRateLimits({ ...LIVE, five_hour: { used_percentage: 13, resets_at: 1789338600 } }),
    { account: 'default', agentId: 'kevin', plan: resolvePlan({ 'claude:default': 'pro' }, 'claude') }), true, 'a changed plan rewrites');

  assert.equal(store.note('claude:cuenta-2', parseRateLimits({ five_hour: { used_percentage: 70, resets_at: 1789330000 } }),
    { account: 'cuenta-2', agentId: 'oscar' }), true);
  const both = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(both.accounts).sort(), ['claude:cuenta-2', 'claude:default']);
  assert.equal(both.accounts['claude:default'].fiveHour.usedPercentage, 13, 'accounts never overwrite each other');
  assert.equal(both.accounts['claude:cuenta-2'].fiveHour.usedPercentage, 70);
  assert.ok(!fs.existsSync(`${file}.tmp`), 'written atomically, no temp file left');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /token|claude-cuenta|\.claude/, 'no token or path is ever stored');
});

test('t583 S1: a restart keeps the other accounts; a corrupt file or no hive never throws', () => {
  const hiveRoot = tmp('t583-hive-');
  new UsageWindowStore(() => hiveRoot).note('claude:cuenta-2', parseRateLimits(LIVE), { account: 'cuenta-2', agentId: 'a' });
  const restarted = new UsageWindowStore(() => hiveRoot);
  restarted.note('claude:default', parseRateLimits(LIVE), { account: 'default', agentId: 'b' });
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(hiveRoot, 'usage.json'), 'utf8')).accounts).sort(),
    ['claude:cuenta-2', 'claude:default']);

  const corrupt = tmp('t583-hive-');
  fs.writeFileSync(path.join(corrupt, 'usage.json'), '{ not json');
  assert.equal(new UsageWindowStore(() => corrupt).note('claude:default', parseRateLimits(LIVE), { account: 'default', agentId: 'b' }), true);
  assert.equal(new UsageWindowStore(() => null).note('claude:default', parseRateLimits(LIVE), { account: 'default', agentId: 'b' }), false);
  assert.equal(new UsageWindowStore(() => '/proc/definitely/not/writable').note('claude:default', parseRateLimits(LIVE), { account: 'default', agentId: 'b' }), false);
});

// ── the HookServer ───────────────────────────────────────────────────────────

async function floor(t, config = {}) {
  const home = tmp('t583-floor-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  decoyHome(t, 't583-floor-home-'); // t-2112: the codex spawn below writes under homedir()/.codex
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'codex', cwd: home });
  const CONFIG = { notifications: false, ...config };
  const store = new UsageWindowStore(() => hive.root());
  const server = new HookServer(hive, () => null, () => CONFIG, undefined, undefined, undefined, undefined, store);
  const status = (agent_id, extra = {}) => server.handle({ agent_id, hook_event_name: 'Status', session_id: 's1', ...extra });
  const usage = () => {
    const f = path.join(hive.root(), 'usage.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).accounts : null;
  };
  return { hive, server, status, usage };
}

test('t583 S1: a Claude agent\'s Status tick records its account\'s window; the context gauge is unchanged', async (t) => {
  const f = await floor(t, { ...PROFILES, providerPlans: { 'claude:cuenta-2': 'max-5x' } });
  await f.status('jim-1', { context_window: { total_input_tokens: 5000, context_window_size: 200000 }, rate_limits: LIVE });
  assert.equal(f.usage()['claude:default'].fiveHour.usedPercentage, 12);
  assert.equal(f.usage()['claude:default'].plan.id, 'max-20x', 'the default account carries its prefilled plan');
  assert.equal(f.server.contextFor('jim-1').tokens, 5000, 'the context gauge still works');

  await f.status('jim-1', { rate_limits: { five_hour: { used_percentage: 40, resets_at: 1789330000 } }, claude_config_dir: '/home/x/.claude-cuenta-2' });
  assert.equal(f.usage()['claude:cuenta-2'].fiveHour.usedPercentage, 40, 'keyed by the account the CLI runs on');
  assert.deepEqual(f.usage()['claude:cuenta-2'].plan, { id: 'max-5x', label: 'Claude Max 5x', source: 'entered' });
  assert.equal(f.usage()['claude:default'].fiveHour.usedPercentage, 12, 'the other account is untouched');

  await f.status('jim-1', { rate_limits: LIVE, claude_config_dir: '/home/x/.claude-alt' });
  assert.ok(f.usage()['claude:unregistered'], 'an unregistered dir gets its own entry, never the default\'s');
});

test('t583 S1: nothing is recorded for a non-Claude agent, a tick without rate_limits, or a server without the store', async (t) => {
  const f = await floor(t);
  await f.status('pam-1', { rate_limits: LIVE });
  await f.status('jim-1', { context_window: { total_input_tokens: 1, context_window_size: 10 } });
  await f.status('jim-1', { rate_limits: { five_hour: { used_percentage: 'lots' } } });
  assert.equal(f.usage(), null);

  // CONTROL: the pre-S1 wiring (no store) records nothing, on the same tick.
  const bare = new HookServer(f.hive, () => null, () => ({ notifications: false }), undefined, undefined);
  await bare.handle({ agent_id: 'jim-1', hook_event_name: 'Status', rate_limits: LIVE });
  assert.equal(f.usage(), null, 'harvesting needs the store — index.ts must pass it');
});

// ── the shim, for real ───────────────────────────────────────────────────────

async function runShim(t, env) {
  const home = tmp('t583-shim-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  const shim = path.join(hive.root(), 'bin', 'cth-hook.cjs');
  assert.ok(fs.existsSync(shim), 'the hive writes the shim');
  const sock = path.join(home, 's.sock');
  const got = [];
  const server = net.createServer((c) => { let d = ''; c.on('data', (x) => { d += x; }); c.on('end', () => got.push(JSON.parse(d))); });
  await new Promise((r) => server.listen(sock, r));
  t.after(() => server.close());
  const run = (args) => new Promise((resolve) => {
    const r = require('node:child_process').spawn(process.execPath, [shim, ...args], { env: { PATH: process.env.PATH, HIVE_SOCK: sock, AGENT_ID: 'jim-1', ...env } });
    let out = '';
    r.stdout.on('data', (d) => { out += d; });
    r.on('close', () => resolve(out));
    r.stdin.end(JSON.stringify({ context_window: { total_input_tokens: 1000, context_window_size: 200000 }, rate_limits: LIVE }));
  });
  const gauge = await run(['--status']);
  await new Promise((r) => setTimeout(r, 100));
  return { gauge, payload: got[0] };
}

test('t583 S1: the shim forwards CLAUDE_CONFIG_DIR and rate_limits on a status tick (run for real)', {
  // t-2138: runShim() (above) listens on a unix-domain-socket-style path; win32 has no such
  // transport (listen() there gives EACCES), so this is parked rather than fixed here.
  skip: process.platform === 'win32' && 't-2138: POSIX-only connector transport (unix socket / login shell)'
}, async (t) => {
  const withDir = await runShim(t, { CLAUDE_CONFIG_DIR: '/home/x/.claude-cuenta-2' });
  assert.equal(withDir.gauge, 'ctx 1k/200k (1%)', 'the in-terminal gauge is unchanged');
  assert.equal(withDir.payload.hook_event_name, 'Status');
  assert.equal(withDir.payload.claude_config_dir, '/home/x/.claude-cuenta-2');
  assert.deepEqual(withDir.payload.rate_limits, LIVE, 'rate_limits reaches the harness untouched');

  const noDir = await runShim(t, {});
  assert.equal('claude_config_dir' in noDir.payload, false, 'no CLAUDE_CONFIG_DIR = the default login, nothing added');
});

// ── pins ─────────────────────────────────────────────────────────────────────

test('t583 S1: pins — config boundary, index wiring, shim scope, the plan selects', () => {
  assert.match(read('src/main/config.ts'), /if \(patch\.providerPlans !== undefined\) next\.providerPlans = sanitizeProviderPlans\(patch\.providerPlans\);/);
  const index = read('src/main/index.ts');
  assert.match(index, /const usageWindows = new UsageWindowStore\(\(\) => hive\.root\(\)\);\s*\n\s*const hookServer = new HookServer\(/);
  // t-583 S2 adds the material-change callback after the store; the store must still be passed.
  assert.match(index, /workerWake\.noteHook\(agentId, event, message\),\s*\n\s*usageWindows(,|\s*\n\);)/);
  const hiveSrc = read('src/main/hive.ts');
  const shim = hiveSrc.slice(hiveSrc.indexOf('const HOOK_SHIM = `'), hiveSrc.indexOf('`;', hiveSrc.indexOf('const HOOK_SHIM = `')));
  const statusBranch = shim.slice(shim.indexOf('if (isStatus) {'), shim.indexOf('return;\n  }', shim.indexOf('if (isStatus) {')));
  assert.match(statusBranch, /if \(process\.env\.CLAUDE_CONFIG_DIR\) payload\.claude_config_dir = process\.env\.CLAUDE_CONFIG_DIR;/,
    'forwarded on status ticks');
  assert.equal(shim.split('CLAUDE_CONFIG_DIR').length - 1, 2 + 1, 'only there (the comment names it once)');
  const hooks = read('src/main/hooks.ts');
  assert.match(hooks, /if \(agentId && this\.usageWindows\) this\.harvestUsage\(agentId, p\);\s*\n\s*return \{\};/);
  assert.match(hooks, /\(this\.hive\.registry\(\)\.agents\[agentId\]\?\.provider \?\? 'claude'\) !== 'claude'\) return;/);
  const claudeUi = read('src/renderer/src/components/ClaudeAccountsSettings.tsx');
  assert.match(claudeUi, /<PlanSelect provider="claude" planKey=\{planAccountKey\('claude'\)\}/, 'the CLI\'s own login row');
  assert.match(claudeUi, /<PlanSelect provider="claude" planKey=\{planAccountKey\('claude', p\.id\)\}/, 'each registered account');
  assert.match(read('src/renderer/src/components/PlanSelect.tsx'), /updateConfig\(\{ providerPlans: \{ \.\.\.\(current\.providerPlans \?\? \{\}\), \[key\]: id \} \}\)/, 'merged with the latest config');
  assert.doesNotMatch(claudeUi, /export function PlanSelect|export async function savePlan/, 'one copy, in PlanSelect.tsx');
  assert.match(read('src/renderer/src/components/AccountsSettings.tsx'), /<PlanSelect provider=\{p\.id\} planKey=\{planAccountKey\(p\.id\)\}/);
});
