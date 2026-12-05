'use strict';

/**
 * t-758 root cause #1 (confirmed: research/munder-difflin/t758-root-cause-ryan.md §1, reproduced
 * by Ryan's own trust.cjs probe before this fix): `installCodexHooks` regenerated each agent's
 * `config.toml` from the GLOBAL one on every spawn, discarding a project trust decision Codex
 * itself had written into that agent's OWN, agent-local config.toml. A real session that accepted
 * "/stable/hive" as trusted lost that trust on the very next respawn — no changing AppImage mount
 * path required.
 *
 * "removal-red conductual" (per the dispatch): this drives the REAL `installCodexHooks` method,
 * extracted from the real source by its actual AST node (Ryan's own technique in trust.cjs, not a
 * rewritten description of it), against real temp directories — no stub of the method itself.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const HIVE_FILE = path.join(root, 'src/main/hive.ts');
const { preserveProjectTrust } = loadTs('src/main/hive.ts');

/** The real `installCodexHooks` method body, standalone — same extraction Ryan's trust.cjs used:
 *  find the method by name in the real AST, transpile just its text, and run it as a plain
 *  function against injected dependencies (never Electron, never a real Codex CLI). `mutate` lets
 *  the control below delete the fix's own call and prove the test catches that. */
function loadInstallCodexHooks(mutate) {
  const src = fs.readFileSync(HIVE_FILE, 'utf8');
  const sourceFile = ts.createSourceFile('hive.ts', src, ts.ScriptTarget.Latest, true);
  let node;
  const visit = (n) => {
    if (ts.isMethodDeclaration(n) && n.name?.getText(sourceFile) === 'installCodexHooks') node = n;
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(sourceFile, visit);
  assert.ok(node, 'installCodexHooks not found by AST — has it moved or been renamed?');
  let methodText = node.getText(sourceFile);
  if (mutate) methodText = mutate(methodText);
  const js = ts.transpileModule(`class Probe {${methodText}}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const deps = {
    ...fs, ...path,
    homedir: () => global.__T758_USER_HOME__,
    codexAuthLinkPlan: () => ({ action: 'skip' }),
    seedReasoningEffort: (s) => s,
    seedTopLevelSetting: (s) => s, // t-2138
    CODEX_REASONING_EFFORT: 'high',
    preserveProjectTrust
  };
  const Probe = new Function(...Object.keys(deps), `${js};return Probe`)(...Object.values(deps));
  const p = new Probe();
  p.shimPath = () => '';
  p.exposeCodexDataDirs = () => {};
  p.appendLog = () => {};
  return p;
}

function makeWorld() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't758-'));
  const user = path.join(home, 'user'), agent = path.join(home, 'agent');
  fs.mkdirSync(path.join(user, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(agent, '.codex'), { recursive: true });
  global.__T758_USER_HOME__ = user;
  return { home, user, agent, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

const GLOBAL_CONFIG = 'model = "test-model"\n';
const TRUSTED_BLOCK = '\n[projects."/stable/hive"]\ntrust_level = "trusted"\n';

test('t758 #1: a real session\'s accepted project trust SURVIVES a respawn (the confirmed defect, closed)', () => {
  const w = makeWorld();
  try {
    fs.writeFileSync(path.join(w.user, '.codex/config.toml'), GLOBAL_CONFIG);
    // The agent-local config Codex itself would have written after accepting the trust prompt.
    fs.writeFileSync(path.join(w.agent, '.codex/config.toml'), GLOBAL_CONFIG + TRUSTED_BLOCK);
    const p = loadInstallCodexHooks();
    p.installCodexHooks(w.agent, 'fixture');
    const after = fs.readFileSync(path.join(w.agent, '.codex/config.toml'), 'utf8');
    assert.match(after, /\[projects\."\/stable\/hive"\]/, 'the project trust table must survive the respawn');
    assert.match(after, /trust_level = "trusted"/, 'the trust_level itself must survive');
  } finally { w.cleanup(); }
});

test('t758 #1: an EXPLICIT global revocation for the SAME path still wins over the stale local `trusted`', () => {
  const w = makeWorld();
  try {
    fs.writeFileSync(path.join(w.user, '.codex/config.toml'), GLOBAL_CONFIG + '\n[projects."/stable/hive"]\ntrust_level = "untrusted"\n');
    fs.writeFileSync(path.join(w.agent, '.codex/config.toml'), GLOBAL_CONFIG + TRUSTED_BLOCK);
    const p = loadInstallCodexHooks();
    p.installCodexHooks(w.agent, 'fixture');
    const after = fs.readFileSync(path.join(w.agent, '.codex/config.toml'), 'utf8');
    const occurrences = (after.match(/\[projects\."\/stable\/hive"\]/g) ?? []).length;
    assert.equal(occurrences, 1, 'exactly one table for this path — no duplicate, no leftover stale one');
    assert.match(after, /trust_level = "untrusted"/, 'the global revocation must win');
  } finally { w.cleanup(); }
});

test('t758 #1: an agent that never had any local project trust regenerates exactly as before (no behaviour change for the common case)', () => {
  const w = makeWorld();
  try {
    fs.writeFileSync(path.join(w.user, '.codex/config.toml'), GLOBAL_CONFIG);
    fs.writeFileSync(path.join(w.agent, '.codex/config.toml'), GLOBAL_CONFIG);
    const p = loadInstallCodexHooks();
    p.installCodexHooks(w.agent, 'fixture');
    assert.equal(fs.readFileSync(path.join(w.agent, '.codex/config.toml'), 'utf8'), GLOBAL_CONFIG);
  } finally { w.cleanup(); }
});

test('t758 #1 control: removing the fix\'s own preserveProjectTrust call reopens the defect (removal-red)', () => {
  const anchor = "config = preserveProjectTrust(config, previousAgentConfig);";
  const mutate = (text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return text.replace(anchor, '');
  };
  const w = makeWorld();
  try {
    fs.writeFileSync(path.join(w.user, '.codex/config.toml'), GLOBAL_CONFIG);
    fs.writeFileSync(path.join(w.agent, '.codex/config.toml'), GLOBAL_CONFIG + TRUSTED_BLOCK);
    const p = loadInstallCodexHooks(mutate);
    p.installCodexHooks(w.agent, 'fixture');
    const after = fs.readFileSync(path.join(w.agent, '.codex/config.toml'), 'utf8');
    assert.throws(
      () => assert.match(after, /\[projects\."\/stable\/hive"\]/, 'the project trust table must survive the respawn'),
      (e) => e instanceof assert.AssertionError,
      'with the fix removed, trust must be lost again and the survival check must fail with its own message'
    );
    assert.equal(after, GLOBAL_CONFIG, 'and it is really the pre-fix bug: the config is exactly the bare global one');
  } finally { w.cleanup(); }
});
