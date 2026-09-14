'use strict';
/**
 * t-392c (god's decision on Kelly's review of 3614378): 'hive:degraded' had NO listener. The main
 * process sent it (a failed Kimi hook install, a proxy that never bound, and t-392's all-'Unknown'
 * notice), but nothing in preload or the renderer received it, so with notifications off a degraded
 * agent (tool gate, breaker and resume dead) was invisible on the floor. Now the floor keeps a badge
 * on that agent's card until a readable hook event from it clears the state. Plus Kelly's two nits.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const RULE = read('src/renderer/src/hooks/degraded.ts');
function ruleFrom(text) {
  const js = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', js)(mod, mod.exports, require);
  return mod.exports;
}
const { degradedFromPayload, clearsDegraded } = ruleFrom(RULE);

test('a hive:degraded payload (every shape the main process sends) puts the degraded state on the agent', () => {
  for (const reason of ['kimi-hooks', 'proxy-bind', 'hook-payload-unknown']) {
    const d = degradedFromPayload({ agentId: 'angela-1', name: 'Angela', reason, message: `Angela is degraded (${reason})` });
    assert.deepEqual(d, { agentId: 'angela-1', degraded: { reason, message: `Angela is degraded (${reason})` } });
  }
  for (const bad of [null, 'x', {}, { agentId: 'a' }, { message: 'm' }, { agentId: '', message: 'm' }, { agentId: 'a', message: '' }]) {
    assert.equal(degradedFromPayload(bad), undefined, JSON.stringify(bad));
  }
});

test('only a READABLE hook event clears it: what a deaf bridge sends does not', () => {
  for (const e of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'Status']) assert.equal(clearsDegraded(e), true, e);
  for (const e of ['Unknown', '', undefined]) assert.equal(clearsDegraded(e), false, String(e));
});

test('the wiring: preload listens, useHive keeps the state on the agent (no notifications gate), the cards badge it', () => {
  const preload = read('src/preload/index.ts');
  assert.match(preload, /onHiveDegraded: \(/);
  assert.match(preload, /ipcRenderer\.on\('hive:degraded', listener\)/);
  const hive = read('src/renderer/src/hooks/useHive.ts');
  const sub = hive.slice(hive.indexOf('window.cth.onHiveDegraded'), hive.indexOf('}, []);', hive.indexOf('window.cth.onHiveDegraded')));
  assert.ok(sub.includes('degradedFromPayload(p)') && sub.includes('updateAgent(d.agentId, { degraded: d.degraded })'));
  assert.doesNotMatch(sub, /notifications/, 'the badge never depends on the notifications setting');
  assert.match(hive, /if \(self\.degraded && clearsDegraded\(e\.event\)\) updateAgent\(e\.agentId, \{ degraded: undefined \}\);/);
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /degraded\?: \{ reason: string; message: string \};/);
  assert.match(store, /'seedPrompt' \| 'degraded'>/, 'a live state, never persisted');
  assert.match(store, /void seedPrompt; void degraded;/);
  assert.match(read('src/renderer/src/components/AgentStrip.tsx'), /degraded=\{a\.degraded\?\.message\}/);
  const card = read('src/renderer/src/components/AgentCard.tsx');
  assert.match(card, /\{degraded && \(\n\s+<span data-degraded title=\{degraded\}/, 'the Office card: a badge only while degraded');
  assert.match(read('src/renderer/src/components/CommandCenterPanel.tsx'),
    /\{a\.degraded && <span data-degraded title=\{a\.degraded\.message\}[^\n]*\{t\('agentCard\.degraded'\)\}<\/span>\}/, 'the floor cards, both skins');
});

test('the badge label is translated in every locale', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const v = JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).agentCard.degraded;
    assert.ok(typeof v === 'string' && v.trim(), c);
  }
});

test('index.ts no longer claims hive:degraded reached the floor before; a deleted agent is forgotten', () => {
  const idx = read('src/main/index.ts');
  assert.doesNotMatch(idx, /pushed hive:degraded to the floor/);
  assert.match(idx, /if \(r\.ok && typeof id === 'string'\) hookServer\.forgetAgent\(id\);/);
});

test("Kelly's nit: each doc comment sits on its own method in hooks.ts", () => {
  const h = read('src/main/hooks.ts');
  assert.match(h, /Fire a native desktop notification[\s\S]*?\*\/\n {2}private notify\(/);
  assert.match(h, /t-392 \(Angela's gap #6\)[\s\S]*?\*\/\n {2}private noteUnknown\(/);
});

test('forgetAgent drops the agent\'s Unknown run: after it, the notice can fire again', async (t) => {
  const electron = require.resolve('electron');
  require.cache[electron] = { id: electron, filename: electron, loaded: true,
    exports: { Notification: class { show() {} static isSupported() { return false; } } } };
  const { HiveManager } = loadTs('src/main/hive.ts');
  const { HookServer } = loadTs('src/main/hooks.ts');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t392c-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'angela-1', name: 'Angela', provider: 'kimi', cwd: home });
  const sent = [];
  const server = new HookServer(hive, () => ({ send: (ch, p) => sent.push([ch, p]) }), () => ({ notifications: false }));
  const unknown = () => server.handle({ agent_id: 'angela-1', cwd: home });
  unknown(); unknown(); unknown();
  assert.equal(sent.filter(([ch]) => ch === 'hive:degraded').length, 1, 'sent even with notifications off');
  server.forgetAgent('angela-1');
  unknown(); unknown(); unknown();
  assert.equal(sent.filter(([ch]) => ch === 'hive:degraded').length, 2);
});

// ── NEGATIVE CONTROL: a mutant of the real rule must turn a check above red ──
test('CONTROL: a rule that lets Unknown clear the badge → the readable-event check goes red', () => {
  const from = "event !== '' && event !== 'Unknown'";
  assert.equal(RULE.split(from).length, 2, 'control anchor must occur exactly once');
  const M = ruleFrom(RULE.replace(from, "event !== ''"));
  assert.equal(M.clearsDegraded('Unknown'), true, 'the mutant clears on the deaf event, which the real rule forbids');
});
