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

const { planMissingCliMessage, missingCliCard, stripAnsi, lastOutputLines, CLAUDE_NPM_NOTE, scmAstralUnavailableCard } = loadTs('src/main/enginePreflight.ts');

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
  // god's N4: the login line is t-2017's own loginCommandFor output — both cards
  // name the same sign-in command, from one source (loginRequired.ts).
  assert.equal(plan.login, '`claude` then /login');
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
  assert.equal(plan.login, '`codex login`');
});

test('kimi: native-only provider — no npm step, no Node prerequisite, kimi login', () => {
  const plan = planMissingCliMessage({ bin: 'kimi', provider: 'kimi', platform: 'linux', nodeUsable: false });
  assert.ok(plan.steps.every((s) => !s.includes('Node.js LTS')), 'a node-free installer needs no Node step');
  assert.ok(plan.steps.some((s) => s.includes('code.kimi.com/kimi-code/install.sh')), plan.steps.join(' | '));
  assert.equal(plan.login, '`kimi login`');
});

test('custom provider: honest manual-only plan, generic login (no invented subcommand)', () => {
  const plan = planMissingCliMessage({ bin: 'myagent', provider: 'custom', platform: 'linux', nodeUsable: true });
  assert.equal(plan.manualOnly, true);
  assert.equal(plan.steps.length, 1);
  assert.ok(plan.steps[0].includes('docs recommend'), plan.steps[0]);
  assert.equal(plan.login, 'start "myagent" and complete the sign-in it shows');
  assert.equal(plan.docsUrl, undefined);
});

test('non-known providers get the generic login line — never an invented `<bin> login` (Kelly delta review)', () => {
  // t-2017's loginCommandFor would invent `gemini login` / `opencode login` here
  // (opencode's real one is `opencode auth login`); only claude/kimi/codex are
  // stated with certainty.
  for (const bin of ['gemini', 'qwen', 'opencode', 'crush', 'cursor', 'antigravity']) {
    const plan = planMissingCliMessage({ bin, provider: bin === 'antigravity' ? 'antigravity' : bin, platform: 'linux', nodeUsable: true });
    assert.equal(plan.login, `start "${bin}" and complete the sign-in it shows`, bin);
  }
});

// ---- the card text: localized frame + English step lines ----

test('missingCliCard frames the plan through t() and keeps step lines verbatim', () => {
  const seen = [];
  const t = (key, vars) => { seen.push([key, vars]); return `${key}=${JSON.stringify(vars)}`; };
  const plan = planMissingCliMessage({ bin: 'claude', provider: 'claude', platform: 'linux', nodeUsable: true });
  const card = missingCliCard(t, plan);
  assert.deepEqual(seen[0], ['mainUi.engineCliMissingHeader', { cli: 'claude', label: 'Claude Code' }]);
  assert.deepEqual(seen[seen.length - 1], ['mainUi.engineCliMissingLogin', { command: '`claude` then /login' }]);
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

// ---- t-2036 (Kelly's gate, N6): scmAstralUnavailableCard — the fail-closed card
// when mode:'astral' can't be delivered. Unlike missingCliCard, there is no
// "steps" ladder here (nothing OS/provider-specific to pick between); all three
// lines are localized frame sentences, including the fix line. ----

test('scmAstralUnavailableCard frames the real reason through t(), including the fix line', () => {
  const seen = [];
  const t = (key, vars) => { seen.push([key, vars]); return `${key}=${JSON.stringify(vars)}`; };
  const card = scmAstralUnavailableCard(t, { agentId: 'Agent 7', reason: 'astral unavailable: package not found ("astral-scm")' });
  assert.deepEqual(seen[0], ['mainUi.scmAstralUnavailableHeader', { agent: 'Agent 7' }]);
  assert.deepEqual(seen[1], ['mainUi.scmAstralUnavailableDetail', { reason: 'astral unavailable: package not found ("astral-scm")' }]);
  assert.deepEqual(seen[2], ['mainUi.scmAstralUnavailableFix', undefined]);
  assert.equal(seen.length, 3, 'every line of this card is localized — there is no ladder of literal, untranslated steps here');
  assert.ok(card.includes('mainUi.scmAstralUnavailableFix='), 'the fix line must actually be IN the card text, not just computed and discarded');
});

// ---- t-2042 (Kelly's N1): cause:'no-repo' swaps the fix line — "switch
// sourceControl.mode" is wrong advice when the real problem is that the cwd
// isn't a git repository at all (switching mode would just silently un-isolate).

test("scmAstralUnavailableCard: cause:'no-repo' picks the no-repo-specific fix line, not the generic one", () => {
  const seen = [];
  const t = (key, vars) => { seen.push([key, vars]); return `${key}=${JSON.stringify(vars)}`; };
  const card = scmAstralUnavailableCard(t, { agentId: 'Agent 7', reason: 'cwd is not a git repository (ASTRAL requires one to manage workspaces)', cause: 'no-repo' });
  assert.deepEqual(seen[2], ['mainUi.scmAstralUnavailableFixNoRepo', undefined]);
  assert.equal(seen.length, 3);
  assert.ok(card.includes('mainUi.scmAstralUnavailableFixNoRepo='), 'the no-repo fix line must be IN the card text');
  assert.ok(!card.includes('mainUi.scmAstralUnavailableFix='), 'and the generic fix key must NOT also appear');
});

test("scmAstralUnavailableCard: no cause (or any other value) keeps the generic fix line — this must stay the default", () => {
  const t = (key) => key;
  assert.ok(scmAstralUnavailableCard(t, { agentId: 'a', reason: 'r' }).includes('mainUi.scmAstralUnavailableFix'));
  assert.ok(!scmAstralUnavailableCard(t, { agentId: 'a', reason: 'r' }).includes('NoRepo'));
  // Kelly's gate (optional, closed): the comparison is `cause === 'no-repo'`, not merely
  // `cause !== undefined` — equivalent under today's `cause?: 'no-repo'` type (nothing else
  // is reachable in production), but this pins the real check against any OTHER truthy
  // value too, not just the title's unexercised claim.
  assert.ok(!scmAstralUnavailableCard(t, { agentId: 'a', reason: 'r', cause: 'x' }).includes('NoRepo'));
});

// ---- the failed-start detail: last lines of a dead PTY's merged output ----

test('stripAnsi is t-2017\'s own (loginRequired.ts): CSI + OSC gone, C0 kept', () => {
  // N4: one shared implementation, vendored byte-identical from dwight/675-path —
  // the semantics below are t-2017's, and the lastOutputLines tests pin how this
  // preflight handles what it keeps (\r\n is normalized there, not here).
  const raw = '\x1b[31mError: not logged in\x1b[0m\r\n\x1b]8;;https://example.com\x07a link\x1b]8;;\x07\x1b[1;42Hend';
  assert.equal(stripAnsi(raw), 'Error: not logged in\r\na linkend');
  assert.equal(stripAnsi('\x07\x00\x1b[2J'), '\x07\x00', 'BEL/NUL survive — C0 is not this helper\'s job');
});

test('lastOutputLines keeps the last N non-empty lines, ANSI-stripped, CRLF- and C0-tolerant', () => {
  const raw = '\x1b[32mfirst\x1b[0m\r\n\r\nsecond\r\nthird\n\n';
  assert.equal(lastOutputLines(raw, 2), 'second\nthird');
  assert.equal(lastOutputLines(raw, 10), 'first\nsecond\nthird');
  assert.equal(lastOutputLines('', 5), '');
  assert.equal(lastOutputLines('\x1b[2J\x1b[H\n  \n', 5), '', 'blank/control-only output omits the section');
  assert.equal(lastOutputLines('ok\x07bell\x08\x08bs\nerr\x00nul', 10), 'okbellbs\nerrnul', 'C0 controls never reach the card or log.jsonl');
  assert.equal(lastOutputLines(raw, 0), '');
});
