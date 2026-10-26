'use strict';

/**
 * god authors a spawn request's `command` as a full command LINE, but the PTY
 * layer takes one executable plus argv. The unsplit line made node-pty exec a
 * binary literally named `claude --model … --permission-mode …` → ENOENT → the
 * worker died in under a second WHILE its request archived as `.done`. A
 * failure that presents as success is exactly what a unit test is for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { buildWorkerLaunch } = loadTs('src/main/workerLaunch.ts');
const { tokenizeCommand } = loadTs('src/shared/commandLine.ts');

const launch = (over = {}) => buildWorkerLaunch({ autoMode: false, ...over });

test('a bare command spawns as itself, no argv', () => {
  const l = launch({ requestCommand: 'claude' });
  assert.equal(l.bin, 'claude');
  assert.deepEqual(l.args, []);
});

test('a flag-carrying command line splits into executable + argv', () => {
  const l = launch({ requestCommand: 'claude --permission-mode plan --verbose' });
  assert.equal(l.bin, 'claude');
  assert.deepEqual(l.args, ['--permission-mode', 'plan', '--verbose']);
});

test('a quoted model value with spaces stays one token', () => {
  const l = launch({ requestCommand: 'agy --model "Gemini 3.1 Pro (High)"' });
  assert.equal(l.bin, 'agy');
  assert.deepEqual(l.args, ['--model', 'Gemini 3.1 Pro (High)']);
});

test('the separate model field applies only when the line did not pick a model', () => {
  const applied = launch({ requestCommand: 'claude', requestModel: 'opus' });
  assert.deepEqual(applied.args, ['--model', 'opus']);
  const deduped = launch({ requestCommand: 'claude --model sonnet', requestModel: 'opus' });
  assert.deepEqual(deduped.args, ['--model', 'sonnet'], 'the command line wins over raw.model');
});

test('auto-mode ON appends bypassPermissions for a claude worker with no stance', () => {
  const l = launch({ requestCommand: 'claude', autoMode: true });
  assert.deepEqual(l.args, ['--permission-mode', 'bypassPermissions']);
  assert.ok(l.command.includes('--permission-mode bypassPermissions'));
});

test('an explicit --permission-mode in the request always wins over auto-mode', () => {
  const l = launch({ requestCommand: 'claude --permission-mode plan', autoMode: true });
  assert.deepEqual(l.args, ['--permission-mode', 'plan']);
});

test('auto-mode OFF appends nothing', () => {
  assert.deepEqual(launch({ requestCommand: 'claude', autoMode: false }).args, []);
  assert.deepEqual(launch({ requestCommand: 'codex', autoMode: false }).args, []);
});

test("auto-mode appends the PROVIDER'S flag, not claude's", () => {
  // A codex worker given --permission-mode would still stall at its first ask;
  // each provider's preset knows its own flag, same as the renderer's spawn path.
  const codex = launch({ requestCommand: 'codex', autoMode: true });
  assert.deepEqual(codex.args, ['-a', 'never', '-s', 'workspace-write']);
  const agy = launch({ requestCommand: 'agy', autoMode: true });
  assert.deepEqual(agy.args, ['--dangerously-skip-permissions']);
  const kimi = launch({ requestCommand: 'kimi', autoMode: true });
  assert.deepEqual(kimi.args, ['--auto']);
});

test('an explicit stance wins for non-claude providers too (no doubled flag)', () => {
  const l = launch({
    requestCommand: 'codex --dangerously-bypass-approvals-and-sandbox',
    autoMode: true
  });
  assert.deepEqual(l.args, ['--dangerously-bypass-approvals-and-sandbox']);
});

test('a provider whose preset declares no auto flag gets nothing appended', () => {
  assert.deepEqual(launch({ requestCommand: 'opencode', autoMode: true }).args, []);
  assert.deepEqual(launch({ requestCommand: 'my-own-tool', autoMode: true }).args, []);
});

test('a multi-token auto flag appends whole, and the stance check is by token', () => {
  // copilot's flag starts with `-s`; a substring check would read the `-s` inside
  // --summarize as an explicit stance and skip the append.
  const l = launch({ requestCommand: 'copilot --summarize', autoMode: true });
  assert.deepEqual(l.args, ['--summarize', '-s', '--allow-all-tools', '--no-ask-user']);
});

test("an explicit request provider picks that provider's flag for a custom binary", () => {
  const l = launch({ requestCommand: 'my-codex-wrapper', requestProvider: 'codex', autoMode: true });
  assert.deepEqual(l.args, ['-a', 'never', '-s', 'workspace-write']);
});

test('a missing command falls back to the default, then to claude', () => {
  assert.equal(launch({ defaultCommand: 'codex --full-auto' }).bin, 'codex');
  assert.equal(launch({}).bin, 'claude');
});

test("t-2076: a bare provider request (no command) defaults to THAT provider's own binary, not the app's configured default", () => {
  // Before the fix: command stayed `defaultCommand ?? 'claude'` while `provider`
  // was still honoured below for the auto-flag, so a Kimi spawn-request with no
  // `command` produced `claude --auto` -- rejected by claude's own arg parser,
  // failed-start within ~1.5s, nothing ever ran.
  const l = launch({ requestProvider: 'kimi', autoMode: true });
  assert.equal(l.bin, 'kimi');
  assert.deepEqual(l.args, ['--auto']);
});

test('t-2076: an unrecognized requestProvider still falls back to the app default (unchanged behavior)', () => {
  const l = launch({ requestProvider: 'not-a-real-provider', defaultCommand: 'codex --full-auto' });
  assert.equal(l.bin, 'codex');
});

test("t-2076 P2 (Jim's review, a regression in the first cut): an explicit provider that AGREES with a customized defaultCommand keeps the customization", () => {
  // Before the P2 fix: ANY recognized explicit provider overrode defaultCommand with
  // defaultCommandForProvider(...) -- so provider:'claude' + defaultCommand:'claude --model
  // opus' threw the --model flag away and became plain 'claude'. The provider here agrees
  // with what defaultCommand's OWN binary already says (inferAgentProvider('claude --model
  // opus', undefined) === 'claude'), so there is no conflict to correct.
  const l = launch({ requestProvider: 'claude', defaultCommand: 'claude --model opus' });
  assert.equal(l.bin, 'claude');
  assert.deepEqual(l.args, ['--model', 'opus']);
});

test("t-2076 P2: a genuinely conflicting provider still corrects defaultCommand (the original Kimi bug stays fixed)", () => {
  const l = launch({ requestProvider: 'kimi', defaultCommand: 'claude', autoMode: true });
  assert.equal(l.bin, 'kimi');
  assert.deepEqual(l.args, ['--auto']);
});

test("t-2076 K1 (Kelly's review -- a real regression the P2 fix introduced): an UNRECOGNIZED default ('custom') is never treated as conflicting, so provider:'claude' no longer loses a claude wrapper god never named by its own binary", () => {
  // Before K1: inferAgentProvider('ccr code', undefined) === 'custom' !== 'claude' read as a
  // CONFLICT, overriding 'ccr code' with plain 'claude' the moment the request named
  // provider:'claude' (an OPTIONAL field) -- a regression from MAIN, where provider never
  // touched defaultCommand at all. Measured identically for a renamed wrapper with flags.
  assert.equal(launch({ requestProvider: 'claude', defaultCommand: 'ccr code' }).bin, 'ccr', "an unrecognized default must be trusted, same as main");
  const wrapper = launch({ requestProvider: 'claude', defaultCommand: '/opt/w/claude-wrap --model opus' });
  assert.equal(wrapper.bin, '/opt/w/claude-wrap');
  assert.deepEqual(wrapper.args, ['--model', 'opus']);
});

test("t-2076 K1: kimi + an unrecognized default keeps the SAME (imperfect) behavior as main -- a real product question Kelly flagged separately, not this card's regression to fix", () => {
  // Main never overrode defaultCommand for any provider, so an operator running a kimi worker
  // off a 'custom' default already got the hybrid (the wrapper binary + kimi's own auto-flag
  // forced onto it) before this card existed. K1 restores exactly that -- neither better nor
  // worse than main for this one case, deliberately, since fixing it is a separate decision
  // (trusting an unrecognized default's OWN binary over an explicit, recognized provider).
  const l = launch({ requestProvider: 'kimi', defaultCommand: '/opt/w/claude-wrap --model opus', autoMode: true });
  assert.equal(l.bin, '/opt/w/claude-wrap');
  assert.deepEqual(l.args, ['--model', 'opus', '--auto']);
});

test("t-2076 P3 (Jim's review): an explicit command still wins over a bare provider request -- but a CONTRADICTING explicit provider still produces the pre-existing hybrid (unchanged by this card, not newly introduced: the auto-flag line below always honoured `provider` on its own, independent of where `command` came from)", () => {
  const l = launch({ requestCommand: 'claude', requestProvider: 'kimi', autoMode: true });
  assert.equal(l.bin, 'claude');
  assert.deepEqual(l.args, ['--auto'], "an explicit command is never rewritten, but the explicit (contradicting) provider's auto-flag is still appended -- the same hybrid the Kimi bug was, just from an explicit command instead of a missing one. Pre-existing, not this card's job to fix (Jim's triage marks a reject-on-contradiction as 'optionally', a separate follow-up).");
});

test('main and renderer split with the SAME tokenizer (shared module)', () => {
  // The old inline copy was byte-identical to the renderer's; now it IS the
  // renderer's. One example locks the routing through the shared function.
  assert.deepEqual(tokenizeCommand(`a "b c" 'd e' f`), ['a', 'b c', 'd e', 'f']);
});
