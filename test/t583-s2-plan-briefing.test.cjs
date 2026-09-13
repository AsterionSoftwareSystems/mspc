'use strict';

/**
 * t-583 S2 — each agent is told its plan, and its account's live usage window.
 *
 * - The PLAN rides in the spawn prompt (injectedPrompt) as STABLE facts only —
 *   engine, account, plan, where the window is kept — so the prompt-cache
 *   invariant holds: two spawns with different windows get a byte-identical prompt.
 * - The WINDOW (volatile) is ONE line at the top of the agent's memory.md, right
 *   under its `# Memory …` title: the header, which reflect.ts keeps verbatim, so a
 *   condense never drops it. Written at spawn and rewritten only on a MATERIAL
 *   change (a 50/75/85/95% band crossed, a reset, a plan change), for every agent
 *   whose ticks report that account.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadTs = require('./load-ts.cjs');

const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const { USAGE_LINE_PREFIX, USAGE_BANDS, isMaterialChange, usageLineText, parseRateLimits, UsageWindowStore } = loadTs('src/main/usageWindows.ts');
const { resolvePlan } = loadTs('src/shared/providerPlans.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/main/hooks.ts');
const { parseMemory, rebuild } = loadTs('src/main/reflect.ts');

const MAX20 = resolvePlan({}, 'claude');
const entry = (five, fiveReset = 1789320600, seven = 5, plan = MAX20) => ({
  provider: 'claude', account: 'default', plan, observedAt: 1, agentId: 'x',
  fiveHour: { usedPercentage: five, resetsAt: fiveReset },
  sevenDay: { usedPercentage: seven, resetsAt: 1789887600 }
});
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ── the line ────────────────────────────────────────────────────────────────

test('t583 S2: the memory.md line — plan, then the live window (or why there is none)', () => {
  assert.equal(usageLineText(MAX20, entry(12), true),
    '> **Plan & usage window** — kept current by the harness, do not edit: Claude Max 20x · 5-hour window 12% used, resets 2026-09-13 17:30 UTC · weekly 5% used, resets 2026-09-20 07:00 UTC.');
  assert.equal(usageLineText(MAX20, undefined, true),
    "> **Plan & usage window** — kept current by the harness, do not edit: Claude Max 20x · live usage window not known yet (it appears after this account's first reply).");
  assert.equal(usageLineText(resolvePlan({}, 'kimi'), undefined, false),
    '> **Plan & usage window** — kept current by the harness, do not edit: Kimi Allegretto · this engine reports no live usage window.');
  assert.ok(usageLineText(MAX20, entry(12), true).startsWith(USAGE_LINE_PREFIX));
});

test('t583 S2: only a MATERIAL change is worth telling the agents', () => {
  assert.deepEqual(USAGE_BANDS, [50, 75, 85, 95]);
  assert.equal(isMaterialChange(undefined, entry(12)), true, 'first sight');
  assert.equal(isMaterialChange(entry(12), undefined), false, 'nothing new');
  assert.equal(isMaterialChange(entry(12), entry(12)), false, 'same numbers');
  assert.equal(isMaterialChange(entry(12), entry(49)), false, 'same band');
  assert.equal(isMaterialChange(entry(49), entry(50)), true, 'crossed 50');
  assert.equal(isMaterialChange(entry(84), entry(85)), true, 'crossed 85');
  assert.equal(isMaterialChange(entry(96), entry(99)), false, 'past the last band');
  assert.equal(isMaterialChange(entry(90), entry(3, 1789338600)), true, 'the window reset');
  assert.equal(isMaterialChange(entry(12), entry(3, 1789338600)), true, 'a reset inside one band (t-583 S2b, Kelly): agents must not keep reading a passed reset time');
  assert.equal(isMaterialChange(entry(12, 1789320600, 5), entry(12, 1789320600, 76)), true, 'weekly crossed 75');
  assert.equal(isMaterialChange(entry(12), entry(12, 1789320600, 5, resolvePlan({ 'claude:default': 'pro' }, 'claude'))), true, 'plan changed');
  const noWeekly = { ...entry(12) }; delete noWeekly.sevenDay;
  assert.equal(isMaterialChange(noWeekly, entry(12)), true, 'a window appeared');
});

// ── memory.md ───────────────────────────────────────────────────────────────

async function hiveWith(t) {
  const home = tmp('t583s2-');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  return { hive, mem: (id) => path.join(hive.root(), 'agents', id, 'memory.md') };
}
const LINE_A = usageLineText(MAX20, entry(12), true);
const LINE_B = usageLineText(MAX20, entry(51), true);
const PLAN = { engine: 'Claude Code', account: 'Cuenta 2', plan: 'Claude Max 20x', usageKey: 'claude:cuenta-2' };

test('t583 S2: spawn writes ONE line right under the title; a respawn replaces it; stray copies are removed', async (t) => {
  const { hive, mem } = await hiveWith(t);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, { plan: PLAN, usageLine: LINE_A });
  let lines = fs.readFileSync(mem('jim-1'), 'utf8').split('\n');
  assert.equal(lines[0], '# Memory — Jim (jim-1)');
  assert.equal(lines[1], LINE_A, 'right under the title');

  fs.appendFileSync(mem('jim-1'), `\n## Notes\n- something\n> a quoted note of the agent's own\n${LINE_A}\n`); // a stray copy inside a section
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, { plan: PLAN, usageLine: LINE_B });
  const text = fs.readFileSync(mem('jim-1'), 'utf8');
  lines = text.split('\n');
  assert.equal(lines[1], LINE_B, 'replaced in place');
  assert.equal(lines.filter((l) => l.startsWith(USAGE_LINE_PREFIX)).length, 1, 'never duplicated');
  assert.match(text, /## Notes\n- something/, 'the agent\'s own notes are untouched');
  assert.match(text, /\n> a quoted note of the agent's own\n/, 'only the exact prefix is ours — the agent\'s own blockquote survives (t-583 S2b)');

  assert.equal(hive.writeUsageLine('jim-1', LINE_B), false, 'the same line is not rewritten');
  assert.equal(hive.writeUsageLine('nobody', LINE_B), false, 'no memory.md, nothing written');
});

test('t583 S2: the line survives a condense — reflect.ts keeps the header verbatim', async (t) => {
  const { hive, mem } = await hiveWith(t);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, { usageLine: LINE_A });
  fs.appendFileSync(mem('jim-1'), '\n## Old\n- a\n\n## Newer\n- b\n');
  const parsed = parseMemory(fs.readFileSync(mem('jim-1'), 'utf8'));
  assert.ok(parsed.header.split('\n').includes(LINE_A), 'the line is in the header region');
  const rebuilt = rebuild(parsed.header, [], 'summary of the old sections', parsed.recent.slice(-1));
  assert.ok(rebuilt.split('\n').includes(LINE_A), 'and is still there after the rebuild');
  // CONTROL: a line below the first `##` would be evicted by the same rebuild
  const inSection = parseMemory(`# Memory — Jim (jim-1)\n\n## Old\n${LINE_A}\n\n## Newer\n- b\n`);
  assert.ok(!rebuild(inSection.header, [], 'summary', inSection.recent.slice(-1)).includes(LINE_A));
});

test('t583 S2: no usageLine → memory.md is left exactly as the agent wrote it', async (t) => {
  const { hive, mem } = await hiveWith(t);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, {});
  const before = fs.readFileSync(mem('jim-1'), 'utf8');
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, {});
  assert.equal(fs.readFileSync(mem('jim-1'), 'utf8'), before);
  assert.doesNotMatch(before, /Plan & usage window/);
});

// ── the prompt ──────────────────────────────────────────────────────────────

const promptOf = (inj) => inj.args[inj.args.indexOf('--append-system-prompt') + 1];

test('t583 S2: the prompt names the plan with stable facts only — byte-identical across different windows', async (t) => {
  const { hive } = await hiveWith(t);
  const a = promptOf(await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, { plan: PLAN, usageLine: LINE_A }));
  const b = promptOf(await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, { plan: PLAN, usageLine: LINE_B }));
  assert.equal(a, b, 'the 🔒 prompt-cache invariant: the window never enters the prefix');
  const line = a.split('\n').find((l) => l.startsWith('YOUR PLAN:'));
  assert.ok(line, 'a plan line');
  assert.ok(line.startsWith('YOUR PLAN: you run on Claude Code (account "Cuenta 2"), Claude Max 20x plan.'));
  assert.ok(line.includes(path.join(hive.root(), 'agents', 'jim-1', 'memory.md')), 'where the live line is (native path)');
  assert.ok(line.includes(`${path.join(hive.root(), 'usage.json')}, key "claude:cuenta-2"`));
  assert.doesNotMatch(line, /\d+%|undefined|\$[A-Z]/, 'no numbers, no undefined, no shell variables');
});

test('t583 S2: no plan → no plan line; another engine gets the plan without a window', async (t) => {
  const { hive } = await hiveWith(t);
  const none = promptOf(await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, {}));
  assert.doesNotMatch(none, /YOUR PLAN/);
  const noAccount = promptOf(await hive.ensureAgent({ id: 'jim-2', name: 'Jim2', provider: 'claude', cwd: os.tmpdir() },
    { plan: { engine: 'Claude Code', plan: 'Claude Max 20x', usageKey: 'claude:default' } }));
  assert.match(noAccount, /YOUR PLAN: you run on Claude Code, Claude Max 20x plan\./, 'the CLI\'s own login names no account');
  assert.doesNotMatch(noAccount, /undefined/);
});

// ── the HookServer ──────────────────────────────────────────────────────────

const LIVE = (five, reset = 1789320600) => ({ five_hour: { used_percentage: five, resets_at: reset }, seven_day: { used_percentage: 5, resets_at: 1789887600 } });

test('t583 S2: the HookServer calls back only on a material change, with the account the agent reported', async (t) => {
  const { hive } = await hiveWith(t);
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: os.tmpdir() }, {});
  const calls = [];
  const store = new UsageWindowStore(() => hive.root());
  const server = new HookServer(hive, () => null, () => ({ notifications: false }), undefined, undefined, undefined, undefined, store, (key) => calls.push(key));
  const tick = (five, reset) => server.handle({ agent_id: 'jim-1', hook_event_name: 'Status', rate_limits: LIVE(five, reset) });

  assert.equal(server.usageKeyFor('jim-1'), undefined, 'no tick yet');
  await tick(12);
  assert.deepEqual(calls, ['claude:default'], 'first sight');
  assert.equal(server.usageKeyFor('jim-1'), 'claude:default');
  await tick(13);
  await tick(49);
  assert.deepEqual(calls, ['claude:default'], 'moves inside a band stay in usage.json only');
  await tick(51);
  assert.deepEqual(calls, ['claude:default', 'claude:default'], 'crossing 50 tells the agents');
  await tick(3, 1789338600);
  assert.equal(calls.length, 3, 'a reset tells the agents');
  await tick(2, 1789356600); // t-583 S2b: 3% → 2% with a new reset — same band, still material
  assert.equal(calls.length, 4, 'a reset inside one band tells the agents too');
  assert.equal(parseRateLimits(LIVE(3)).fiveHour.usedPercentage, 3);

  // CONTROL: without the callback nothing is told (and nothing throws)
  const quiet = new HookServer(hive, () => null, () => ({ notifications: false }), undefined, undefined, undefined, undefined, new UsageWindowStore(() => hive.root()));
  await quiet.handle({ agent_id: 'jim-1', hook_event_name: 'Status', rate_limits: LIVE(90) });
  assert.equal(calls.length, 4);
});

// ── pins ────────────────────────────────────────────────────────────────────

test('t583 S2: pins — spawn passes the plan + line, both prompt paths get the plan, material changes reach memory.md', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /\.\.\.spawnPlan\(provider, claudeProvider, claudeAccount\), \/\/ t-583 S2\s*\n\s*proxyUpstream\s*\n\s*\}\s*\n\s*\);/, 'ensureAgent gets plan + usageLine (spread before proxyUpstream, which proxy-upstream-no-env-leak pins as the last option)');
  assert.match(index, /if \(opts\.hive && hive\.enabled\(\)\) \{\s*try \{\s*const inj = await hive\.ensureAgent\(/, 't549 still holds: nothing between try and the call');
  assert.match(index, /const planAccount = claudeProvider \? \(claudeAccount\?\.profile\?\.id \?\? 'default'\) : undefined;/);
  assert.match(index, /usageWindows,\s*\n\s*\(key\) => refreshUsageLines\(key\)\s*\n\);/);
  assert.match(index, /if \(hookServer\.usageKeyFor\(id\) === key\) hive\.writeUsageLine\(id, line\);/);
  const hive = read('src/main/hive.ts');
  assert.equal(hive.split('opts.kgCliPath, opts.plan)').length - 1, 2, 'the Claude and the non-Claude prompt both carry the plan');
  assert.match(hive, /if \(opts\.usageLine\) this\.writeUsageLine\(meta\.id, opts\.usageLine\);/);
  // t-583 S2b (Kelly): memory.md is written atomically (reflect.ts's writer) after a re-read
  assert.match(hive, /import \{ atomicWrite \} from '\.\/reflect';/);
  assert.match(hive, /const latest = readFileSync\(p, 'utf8'\);\s*\n\s*if \(latest !== text\) \{ text = latest; next = place\(text\);/);
  assert.match(hive, /atomicWrite\(p, next\); \/\/ temp → fsync → rename/);
  assert.doesNotMatch(hive.slice(hive.indexOf('writeUsageLine(id: string'), hive.indexOf('patchAgentRole(')), /writeFileSync\(/, 'no plain truncating write left in writeUsageLine');
  const hooks = read('src/main/hooks.ts');
  assert.match(hooks, /if \(isMaterialChange\(before, this\.usageWindows\?\.entry\(key\)\)\) this\.onUsageChange\?\.\(key\);/);
});
