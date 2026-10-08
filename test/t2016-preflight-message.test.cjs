'use strict';

/**
 * t-2016 (Steady Monitor BUG 1, cut a): the engine-CLI preflight message.
 *
 * On a machine without the configured engine CLI, MSPC used to look broken: the
 * 'manual' installer rung prints a hint into a terminal tab the user may never
 * open, and the noAutoInstall relaunch after a failed install spawns → dies →
 * failed-start with nothing on the floor saying WHY. The preflight plan +
 * missingCliCard helpers (src/main/enginePreflight.ts, pure) are what the
 * spawnAgentCore wiring turns into the engine-cli-missing degraded card:
 * which CLI, how to install it (per OS; claude carries the npm 11
 * --allow-scripts flag), and how to log in.
 *
 * BOUNDARY (card): detection and messages only — nothing here installs or
 * probes auth state.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { planMissingCliMessage, missingCliCard, stripAnsi, lastOutputLines, CLAUDE_NPM_NOTE } = loadTs('src/main/enginePreflight.ts');

// ---- the missing-CLI plan: which CLI, install steps per OS, login ----

test('claude with a usable node: npm step carries the npm 11 --allow-scripts flag + note', () => {
  const plan = planMissingCliMessage({ bin: 'claude', provider: 'claude', platform: 'linux', nodeUsable: true });
  assert.equal(plan.bin, 'claude');
  assert.equal(plan.label, 'Claude Code');
  assert.equal(plan.manualOnly, false);
  const npm = plan.steps.find((s) => s.includes('npm install -g @anthropic-ai/claude-code'));
  assert.ok(npm, `steps: ${plan.steps.join(' | ')}`);
  assert.ok(npm.includes('--allow-scripts'), 'the flag is spelled out IN the command');
  assert.ok(npm.includes(CLAUDE_NPM_NOTE), 'the npm 11 reason rides along');
  assert.ok(npm.startsWith('1.'), 'no Node prerequisite is listed when npm already works');
  assert.ok(plan.steps.some((s) => s.includes('curl -fsSL https://claude.ai/install.sh | bash')), 'posix native installer is offered');
  assert.equal(plan.login, 'claude /login');
  assert.equal(plan.docsUrl, 'https://docs.claude.com/en/docs/claude-code');
});

test('claude without node: Node.js LTS is step 1, the npm command is step 2', () => {
  const plan = planMissingCliMessage({ bin: 'claude', provider: 'claude', platform: 'linux', nodeUsable: false });
  assert.ok(plan.steps[0].startsWith('1.') && plan.steps[0].includes('Node.js LTS'), plan.steps[0]);
  assert.ok(plan.steps[1].startsWith('2.') && plan.steps[1].includes('npm install -g @anthropic-ai/claude-code --allow-scripts'), plan.steps[1]);
});

test('claude on Windows: the win32 native installer is the self-contained step', () => {
  const plan = planMissingCliMessage({ bin: 'claude', provider: 'claude', platform: 'win32', nodeUsable: true });
  assert.ok(plan.steps.some((s) => s.includes('https://claude.ai/install.ps1')), plan.steps.join(' | '));
  assert.ok(!plan.steps.some((s) => s.includes('install.sh')), 'the posix installer never leaks into a Windows card');
});

test('codex: plain npm step, NO claude-only flag, codex login', () => {
  const plan = planMissingCliMessage({ bin: 'codex', provider: 'codex', platform: 'linux', nodeUsable: true });
  const npm = plan.steps.find((s) => s.includes('npm install -g @openai/codex'));
  assert.ok(npm, plan.steps.join(' | '));
  assert.ok(!npm.includes('--allow-scripts'), 'the npm 11 note is claude-specific');
  assert.ok(!plan.steps.some((s) => s.includes(CLAUDE_NPM_NOTE)));
  assert.equal(plan.login, 'codex login');
});

test('kimi: native-only provider — no npm step, no Node prerequisite, kimi login', () => {
  const plan = planMissingCliMessage({ bin: 'kimi', provider: 'kimi', platform: 'linux', nodeUsable: false });
  assert.ok(plan.steps.every((s) => !s.includes('Node.js LTS')), 'a node-free installer needs no Node step');
  assert.ok(plan.steps.some((s) => s.includes('code.kimi.com/kimi-code/install.sh')), plan.steps.join(' | '));
  assert.equal(plan.login, 'kimi login');
});

test('custom provider: honest manual-only plan with the generic login instruction', () => {
  const plan = planMissingCliMessage({ bin: 'myagent', provider: 'custom', platform: 'linux', nodeUsable: true });
  assert.equal(plan.manualOnly, true);
  assert.equal(plan.steps.length, 1);
  assert.ok(plan.steps[0].includes('docs recommend'), plan.steps[0]);
  assert.equal(plan.login, 'start "myagent" and complete the sign-in it shows');
  assert.equal(plan.docsUrl, undefined);
});

// ---- the card text: localized frame + English step lines ----

test('missingCliCard frames the plan through t() and keeps step lines verbatim', () => {
  const seen = [];
  const t = (key, vars) => { seen.push([key, vars]); return `${key}=${JSON.stringify(vars)}`; };
  const plan = planMissingCliMessage({ bin: 'claude', provider: 'claude', platform: 'linux', nodeUsable: true });
  const card = missingCliCard(t, plan);
  assert.deepEqual(seen[0], ['mainUi.engineCliMissingHeader', { cli: 'claude', label: 'Claude Code' }]);
  assert.deepEqual(seen[seen.length - 1], ['mainUi.engineCliMissingLogin', { command: 'claude /login' }]);
  assert.equal(seen.length, 2, 'only the frame sentences are localized; steps are literal');
  for (const step of plan.steps) assert.ok(card.includes(step), step);
  assert.ok(card.includes('Docs: https://docs.claude.com/en/docs/claude-code'));
  assert.ok(card.startsWith('mainUi.engineCliMissingHeader='));
});

test('missingCliCard omits the Docs line when the preset has none', () => {
  const plan = planMissingCliMessage({ bin: 'myagent', provider: 'custom', platform: 'linux', nodeUsable: true });
  const card = missingCliCard((k, v) => `${k}:${v?.command ?? v?.cli ?? ''}`, plan);
  assert.ok(!card.includes('Docs:'), card);
});

// ---- the failed-start detail: last lines of a dead PTY's merged output ----

test('stripAnsi removes CSI colors, OSC hyperlinks, and C0 garbage but keeps newlines and tabs', () => {
  const raw = '\x1b[31mError: not logged in\x1b[0m\r\n\x1b]8;;https://example.com\x07a link\x1b]8;;\x07\x1b[1;42H\x07\x00after';
  // \r is a C0 control: it goes away too (the failed-start card must not carry
  // carriage returns; lastOutputLines normalizes line endings before splitting).
  assert.equal(stripAnsi(raw), 'Error: not logged in\na linkafter');
  assert.equal(stripAnsi('plain\n\ttext'), 'plain\n\ttext');
});

test('lastOutputLines keeps the last N non-empty lines, ANSI-stripped, CRLF-tolerant', () => {
  const raw = '\x1b[32mfirst\x1b[0m\r\n\r\nsecond\r\nthird\n\n';
  assert.equal(lastOutputLines(raw, 2), 'second\nthird');
  assert.equal(lastOutputLines(raw, 10), 'first\nsecond\nthird');
  assert.equal(lastOutputLines('', 5), '');
  assert.equal(lastOutputLines('\x1b[2J\x1b[H\n  \n', 5), '', 'blank/control-only output omits the section');
  assert.equal(lastOutputLines(raw, 0), '');
});
