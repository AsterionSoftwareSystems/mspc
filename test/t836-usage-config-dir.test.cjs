'use strict';

/**
 * t-836 — the telemetry transcript fallback reads where the agent's CLI WRITES.
 *
 * Same defect class as t-835, on the usage path. An agent on a second account runs its CLI with
 * CLAUDE_CONFIG_DIR=<that account's dir>, so its transcripts live under `<dir>/projects`. The
 * fallback that stands in for live OTel called `readAgentUsage(cwd)` with no config dir, read the
 * default `~/.claude`, found nothing, and reported null: no usage at all for every second-account
 * agent without OTel. Not inflated — absent, which is why nothing ever looked wrong.
 *
 * Three levels (the cases marked CONTROL are green by design; every other case is red without the fix):
 *   A. transcript: readAgentUsage honours the config dir it is given;
 *   B. collector: the fallback asks resolveConfigDir and reads that account's transcript;
 *   C. wiring: the REAL resolver lifted out of index.ts, run through the REAL resolveClaudeAccount,
 *      answers the dir spawn would actually use — recorded account, else the default profile, else
 *      the CLI's own default dir (t-2116 F4: NEVER an inherited CLAUDE_CONFIG_DIR any more) — and,
 *      fed into the real collector, closes the loop end to end.
 *
 * HOME is sandboxed so projectDir() never touches a real ~/.claude.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 't836-home-'));
process.env.HOME = FAKE_HOME;
process.env.USERPROFILE = FAKE_HOME;
delete process.env.CLAUDE_CONFIG_DIR;

const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');
const { TelemetryCollector } = loadTs('src/main/telemetry.ts');
const { projectDir, readAgentUsage } = loadTs('src/main/transcript.ts');
const { resolveClaudeAccount } = loadTs('src/shared/claudeProfiles.ts');

const SID = 'sess-cuenta-2';
function assistantRecord(sessionId, outputTokens) {
  return JSON.stringify({ type: 'assistant', sessionId, message: { model: 'claude-sonnet-5',
    usage: { input_tokens: 100, output_tokens: outputTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
}

/** A cwd whose transcript exists ONLY under a second account's config dir — the default
 *  `~/.claude` (inside FAKE_HOME) has nothing for it, exactly like a cuenta-2 agent. */
function secondAccountAgent() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 't836-proj-'));
  const altDir = fs.mkdtempSync(path.join(os.tmpdir(), 't836-cuenta2-'));
  const dir = projectDir(cwd, altDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [assistantRecord(SID, 700), assistantRecord(SID, 300)].join('\n') + '\n');
  assert.equal(fs.existsSync(projectDir(cwd)), false, 'fixture: the DEFAULT config dir holds nothing for this cwd');
  return { cwd, altDir };
}

function collector(cwd, extra = {}) {
  return new TelemetryCollector({ resolveCwd: () => cwd, resolveSessionId: () => SID, resolveProvider: () => 'claude', ...extra });
}

// ── A. transcript ──────────────────────────────────────────────────────────────────────────────

test('t-836 A: readAgentUsage reads the account config dir it is given', () => {
  const { cwd, altDir } = secondAccountAgent();
  const u = readAgentUsage(cwd, { sessionId: SID, configDir: altDir });
  assert.equal(u.outputTokens, 1000, 'both turns of the second-account transcript are counted');
  assert.equal(u.inputTokens, 200);
});

test('t-836 A CONTROL: with no config dir it still reads the default login — and finds nothing here', () => {
  const { cwd } = secondAccountAgent();
  const u = readAgentUsage(cwd, { sessionId: SID });
  assert.equal(u.outputTokens, 0, 'the old behaviour for a default-account agent is unchanged');
});

// ── B. the collector's fallback ─────────────────────────────────────────────────────────────────

test('t-836 B: the telemetry fallback reports a second-account agent\'s usage when it can resolve the config dir', () => {
  const { cwd, altDir } = secondAccountAgent();
  const sample = collector(cwd, { resolveConfigDir: () => altDir }).getAgentUsage('worker-cuenta2');
  assert.ok(sample, 'a second-account agent with no live OTel is no longer null');
  assert.equal(sample.output, 1000);
  assert.equal(sample.input, 200);
});

test('t-836 B CONTROL: without the resolver the fallback is null for that agent — the defect, as users saw it', () => {
  const { cwd } = secondAccountAgent();
  assert.equal(collector(cwd).getAgentUsage('worker-cuenta2'), null);
});

// ── C. the real wiring in index.ts ─────────────────────────────────────────────────────────────

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

/** The `resolveConfigDir` arrow passed to `new TelemetryCollector({...})`, straight from the AST. */
function realResolver({ account, config, configThrows = false, env }) {
  const sf = ts.createSourceFile('index.ts', INDEX, ts.ScriptTarget.Latest, true);
  let arrow = null;
  let found = 0;
  const visit = (n) => {
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'TelemetryCollector'
      && n.arguments && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) {
      for (const p of n.arguments[0].properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'resolveConfigDir') { arrow = p.initializer; found += 1; }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(arrow, 'index.ts no longer passes resolveConfigDir to the TelemetryCollector — the fallback is unwired');
  assert.equal(found, 1, 'exactly one resolveConfigDir is wired into a TelemetryCollector — two would make this test measure one of them');
  const js = ts.transpileModule(`resolver = ${arrow.getText(sf)};`, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  // t-778: seeded from index.ts's derived module handles; the values below win.
  const context = createIndexContext({
    resolver: null,
    hive: { registeredAccount: (id) => (id === 'worker-cuenta2' ? account : undefined) },
    readConfig: () => { if (configThrows) throw new Error('config unreadable'); return config; },
    resolveClaudeAccount,
    legacyClaudeAltDir: () => path.join(FAKE_HOME, '.claude-alt'),
    // t-2116 (F4, Jim's review): the real resolveConfigDir now falls back to defaultClaudeDir()
    // instead of an inherited CLAUDE_CONFIG_DIR — same correction as t-835's resumeConfigDir.
    defaultClaudeDir: () => path.join(FAKE_HOME, '.claude'),
    process: { env: env ?? {} }
  });
  vm.runInContext(js, context);
  return context.resolver;
}

const profiles = (altDir) => [{ id: 'cuenta-2', label: 'Cuenta 2', configDir: altDir }];

test('t-836 C: the wired resolver answers the recorded account\'s profile dir, as spawn would', () => {
  const altDir = fs.mkdtempSync(path.join(os.tmpdir(), 't836-cuenta2-'));
  const resolve = realResolver({ account: 'cuenta-2', config: { claudeProfiles: profiles(altDir) } });
  assert.equal(resolve('worker-cuenta2'), altDir);
});

test('t-836 C: no recorded account → the DEFAULT profile, the same fallback spawn takes', () => {
  const altDir = fs.mkdtempSync(path.join(os.tmpdir(), 't836-cuenta2-'));
  const resolve = realResolver({ account: undefined, config: { claudeProfiles: profiles(altDir), defaultClaudeProfileId: 'cuenta-2' } });
  assert.equal(resolve('worker-cuenta2'), altDir);
});

test('t-836 C (kev4 #1, hardened past t-836\'s original fix): no profile at all -> the CLI\'s own default dir, NEVER an inherited CLAUDE_CONFIG_DIR', () => {
  // Before t-2116's F4 fix, this fell back to process.env.CLAUDE_CONFIG_DIR (the SAME inherited
  // value F1 closed off at spawn time) -- the telemetry fallback would then read transcripts
  // from wherever a stale Windows `setx` happened to point, not where the CLI actually writes.
  const defaultDir = path.join(FAKE_HOME, '.claude');
  assert.equal(realResolver({ account: undefined, config: {}, env: { CLAUDE_CONFIG_DIR: '/inherited' } })('worker-cuenta2'), defaultDir);
  assert.equal(realResolver({ account: undefined, config: {} })('worker-cuenta2'), defaultDir);
});

// R1 (Angela's first pass): the ORDER is the property. Spawn applies the profile's config dir as the LAST
// env write, so the agent's CLI sees the profile OVER an inherited CLAUDE_CONFIG_DIR. Swap the two and,
// whenever the app itself runs with CLAUDE_CONFIG_DIR set, telemetry reads the env's dir while the CLI
// writes to the profile's — the card's defect through the other door. Every other case set only one of them.
test('t-836 C: with a profile AND an inherited CLAUDE_CONFIG_DIR, the PROFILE wins, as it does for the CLI', () => {
  const altDir = fs.mkdtempSync(path.join(os.tmpdir(), 't836-cuenta2-'));
  const resolve = realResolver({ account: 'cuenta-2', config: { claudeProfiles: profiles(altDir) }, env: { CLAUDE_CONFIG_DIR: '/inherited' } });
  assert.equal(resolve('worker-cuenta2'), altDir, 'the inherited dir must not outrank the profile spawn applies last');
});

test('t-836 C (kev4 #1): an unreadable config degrades to the CLI\'s own default instead of throwing into the usage poll, never the inherited env', () => {
  const resolve = realResolver({ account: 'cuenta-2', config: null, configThrows: true, env: { CLAUDE_CONFIG_DIR: '/inherited' } });
  assert.doesNotThrow(() => resolve('worker-cuenta2'));
  assert.equal(resolve('worker-cuenta2'), path.join(FAKE_HOME, '.claude'));
});

test('t-836 C END TO END: the real resolver, fed into the real collector, reports the second account\'s usage', () => {
  const { cwd, altDir } = secondAccountAgent();
  const resolveConfigDir = realResolver({ account: 'cuenta-2', config: { claudeProfiles: profiles(altDir) } });
  const sample = collector(cwd, { resolveConfigDir }).getAgentUsage('worker-cuenta2');
  assert.ok(sample, 'wired end to end, a cuenta-2 agent is no longer null');
  assert.equal(sample.output, 1000);
});
