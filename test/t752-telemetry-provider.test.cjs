'use strict';

/**
 * t-752 F4: telemetry's transcript fallback reads CLAUDE Code transcripts, so for a Kimi/Codex/… agent it can
 * only come back empty, after a parse of the cwd's whole project dir. With `resolveProvider` wired, a
 * resolved non-Claude provider skips the fallback; Claude, and an agent whose provider cannot be resolved,
 * keep the old behavior.
 *
 * The fixture makes the gate the ONLY reason for an empty answer: the non-Claude agent's session id DOES
 * match a record in the project dir, so an ungated read would return usage. The read is also observed
 * directly (openSync on the .jsonl), so "skipped the parse" is measured, not inferred.
 *
 * Controls: the same checks against a copy of telemetry.ts with the gate removed / inverted must fail
 * with their own assertion message (anchors must match exactly once).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeReplaceOnce } = require('./replace-once.cjs');

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
process.env.HOME = FAKE_HOME;
process.env.USERPROFILE = FAKE_HOME;

const REPO = path.join(__dirname, '..');
const loadTs = require('./load-ts.cjs');
const { projectDir } = loadTs('src/main/transcript.ts');
const { AGENT_PROVIDER_PRESETS } = loadTs('src/shared/agentProvider.ts');
const TELEMETRY_PATH = path.join(REPO, 'src', 'main', 'telemetry.ts');
const TELEMETRY_SOURCE = fs.readFileSync(TELEMETRY_PATH, 'utf8');

const realOpenSync = fs.openSync;
const opens = new Map();
fs.openSync = function countingOpenSync(p, ...rest) {
  if (typeof p === 'string' && p.endsWith('.jsonl')) opens.set(p, (opens.get(p) ?? 0) + 1);
  return realOpenSync.call(this, p, ...rest);
};
test.after(() => { fs.openSync = realOpenSync; });

/** telemetry.ts as a module: the real file, or a mutated copy placed in a temp tree whose neighbours are the
 *  real sources (symlinked), so its relative imports resolve to the same code. */
function loadTelemetry(source) {
  if (source === TELEMETRY_SOURCE) return loadTs('src/main/telemetry.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-t752-'));
  fs.mkdirSync(path.join(root, 'src', 'main'), { recursive: true });
  for (const f of fs.readdirSync(path.join(REPO, 'src', 'main'))) {
    if (f !== 'telemetry.ts') fs.symlinkSync(path.join(REPO, 'src', 'main', f), path.join(root, 'src', 'main', f));
  }
  fs.symlinkSync(path.join(REPO, 'src', 'shared'), path.join(root, 'src', 'shared'));
  const file = path.join(root, 'src', 'main', 'telemetry.ts');
  fs.writeFileSync(file, source, 'utf8');
  return loadTs(path.relative(REPO, file));
}

const SESSION = 'the-agents-session';

/** A project dir holding a transcript whose records belong to SESSION (output 10). */
function makeProject() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-t752-'));
  const dir = projectDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SESSION}.jsonl`);
  const rec = { type: 'assistant', sessionId: SESSION, message: { model: 'claude-sonnet-5', usage: { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } };
  fs.writeFileSync(file, `${JSON.stringify(rec)}\n`);
  return { cwd, file };
}

/** provider: a provider id, or the string 'unwired' for a collector built without resolveProvider, or
 *  'unresolved' for one whose resolver returns undefined (an agent the registry has no engine for). */
function ask(mod, provider, { noSession = false } = {}) {
  const { cwd, file } = makeProject();
  const opts = { resolveCwd: () => cwd, resolveSessionId: () => (noSession ? undefined : SESSION) };
  if (provider !== 'unwired') opts.resolveProvider = () => (provider === 'unresolved' ? undefined : provider);
  const telemetry = new mod.TelemetryCollector(opts);
  opens.clear();
  const sample = telemetry.getAgentUsage('agent-x');
  return { sample, read: opens.has(file) };
}

const NON_CLAUDE = AGENT_PROVIDER_PRESETS.map((p) => p.id).filter((id) => id !== 'claude');

// Check A: every non-Claude provider skips the fallback and reads nothing.
function checkNonClaudeSkips(mod) {
  assert.ok(NON_CLAUDE.length >= 3 && NON_CLAUDE.includes('kimi') && NON_CLAUDE.includes('codex'), 'the provider list this test sweeps is real');
  for (const provider of NON_CLAUDE) {
    const { sample, read } = ask(mod, provider);
    assert.equal(read, false, `${provider}: the project dir was read for a non-Claude agent`);
    assert.equal(sample, null, `${provider}: a non-Claude agent got a transcript sample`);
  }
}

// Check B: Claude, an unwired collector and an unresolved provider keep the old behavior (the read happens, usage is returned).
function checkClaudeKeepsFallback(mod) {
  for (const provider of ['claude', 'unwired', 'unresolved']) {
    const { sample, read } = ask(mod, provider);
    assert.equal(read, true, `${provider}: the fallback must still read the transcript`);
    assert.ok(sample, `${provider}: the fallback must still return a sample`);
    assert.equal(sample.output, 10, `${provider}: the sample is the agent's own session`);
  }
}

// Check C: no session id known yet is still "no data" and reads nothing (the D11 behavior, unchanged).
function checkNoSessionReadsNothing(mod) {
  for (const provider of ['claude', 'unwired']) {
    const { sample, read } = ask(mod, provider, { noSession: true });
    assert.equal(read, false, `${provider}: no session id, yet the project dir was read`);
    assert.equal(sample, null, `${provider}: no session id, yet a sample came back`);
  }
}

test('t-752 F4: a Kimi/Codex/… agent gets no transcript fallback and its project dir is not read', () => {
  checkNonClaudeSkips(loadTelemetry(TELEMETRY_SOURCE));
});

test('t-752 F4: Claude, an unwired collector and an unresolved provider keep the transcript fallback', () => {
  checkClaudeKeepsFallback(loadTelemetry(TELEMETRY_SOURCE));
});

test('t-752 F4: with no session id yet the fallback still reads nothing (D11, unchanged)', () => {
  checkNoSessionReadsNothing(loadTelemetry(TELEMETRY_SOURCE));
});

test('t-752 F4: the snapshot path (renderer cold start) skips a Kimi agent and still reports a Claude one', () => {
  const mod = loadTelemetry(TELEMETRY_SOURCE);
  const claude = makeProject();
  const kimi = makeProject();
  const cwds = { 'claude-1': claude.cwd, 'kimi-1': kimi.cwd };
  const telemetry = new mod.TelemetryCollector({
    resolveCwd: (id) => cwds[id],
    resolveSessionId: () => SESSION,
    resolveProvider: (id) => (id === 'kimi-1' ? 'kimi' : 'claude')
  });
  opens.clear();
  const snap = telemetry.snapshot(['claude-1', 'kimi-1']);
  assert.deepEqual(snap.usage.map((u) => u.agentId), ['claude-1'], 'only the Claude agent has a sample');
  assert.equal(opens.has(path.join(projectDir(kimi.cwd), `${SESSION}.jsonl`)), false, 'the Kimi agent\'s project dir was not read');
  assert.equal(opens.has(path.join(projectDir(claude.cwd), `${SESSION}.jsonl`)), true, 'the Claude agent\'s was');
});

// ── mutation controls ────────────────────────────────────────────────────────────────────────────
const replaceOnce = makeReplaceOnce('t752-telemetry-provider mutation controls');

function failsWith(fn, marker) {
  let caught;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, `expected the check to fail (${marker})`);
  assert.equal(caught.code, 'ERR_ASSERTION', `the failure must be one of the check's own assertions, got ${caught && caught.name}: ${caught && caught.message}`);
  assert.ok(String(caught.message).includes(marker), `expected the failure to say "${marker}", got: ${caught.message}`);
}

const GATE = '    if (provider !== undefined && !isClaudeProvider(provider)) return null;\n';

test('t-752 control M1: removing the provider gate turns the non-Claude check red (the project dir is read again)', () => {
  const mutated = replaceOnce(TELEMETRY_SOURCE, GATE, '');
  failsWith(() => checkNonClaudeSkips(loadTelemetry(mutated)), 'the project dir was read for a non-Claude agent');
  checkClaudeKeepsFallback(loadTelemetry(mutated)); // the mutant still serves Claude: only the gate check can see it
});

test('t-752 control M2: gating on the wrong side (skipping Claude) turns the Claude check red', () => {
  const mutated = replaceOnce(TELEMETRY_SOURCE, GATE, '    if (provider !== undefined && isClaudeProvider(provider)) return null;\n');
  failsWith(() => checkClaudeKeepsFallback(loadTelemetry(mutated)), 'the fallback must still read the transcript');
});

test('t-752 control M3: gating an unresolved provider too turns the "keeps old behavior" check red', () => {
  const mutated = replaceOnce(TELEMETRY_SOURCE, GATE, '    if (!isClaudeProvider(provider)) return null;\n');
  failsWith(() => checkClaudeKeepsFallback(loadTelemetry(mutated)), 'the fallback must still read the transcript');
});
