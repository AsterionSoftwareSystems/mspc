// t-2138 (D): condense skips Codex/Kimi agents cleanly when no Claude login can run the hidden
// summarizer (they all ended 'hidden session timed out'); Claude agents are untouched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const REFLECT_FILE = path.join(__dirname, '..', 'src/main/reflect.ts');
function loadReflect(runHiddenClaude) {
  const out = ts.transpileModule(fs.readFileSync(REFLECT_FILE, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: REFLECT_FILE });
  const stubs = { './hiddenClaude': { runHiddenClaude } };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (stubs[r] ? stubs[r] : require(r)));
  return mod.exports;
}
const S = { enabled: true, intervalMs: 999_999, byteTriggerPct: 100, sectionTrigger: 1, recentKeep: 1, minBytes: 0, retryGrowthBytes: 4096, retryCooldownMs: 3_600_000 };
function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 't2138d-'));
  for (const id of ['codex-a', 'claude-b']) {
    const d = path.join(h, 'hive', 'agents', id); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'memory.md'), ['# Memory', '', '## Recent', '', '## A', 'a', '', '## B', 'b', '', '## C', 'c', ''].join('\n'));
  }
  return h;
}

test('skipReason: a skipped agent never reaches the summarizer and is logged ONCE; others are unchanged', async () => {
  const h = home();
  const calls = [];
  const R = loadReflect(async (prompt) => { calls.push(prompt); throw new Error('hidden session timed out'); });
  const log = [];
  const r = new R.MemoryReflector(() => h, () => 'claude', () => ({}), () => S, (e) => log.push(e), (id) => (id === 'codex-a' ? 'no-claude-login' : null));
  await r.reflectNow();
  await r.reflectNow();
  const skips = log.filter((e) => e.kind === 'condense-skip' && e.reason === 'no-claude-login');
  assert.equal(skips.length, 1, 'logged once, not per tick');
  assert.equal(skips[0].agentId, 'codex-a');
  assert.equal(calls.length, 1, 'only the Claude agent called the summarizer (then gated by t-655 back-off)');
  assert.ok(!log.some((e) => e.kind === 'condense-abort' && e.agentId === 'codex-a'), 'no abort for the skipped agent');
  fs.rmSync(h, { recursive: true, force: true });
});

test('no skipReason given: behaviour identical to before (both agents attempted)', async () => {
  const h = home();
  let calls = 0;
  const R = loadReflect(async () => { calls++; throw new Error('x'); });
  const r = new R.MemoryReflector(() => h, () => 'claude', () => ({}), () => S, () => {});
  await r.reflectNow();
  assert.equal(calls, 2);
  fs.rmSync(h, { recursive: true, force: true });
});

test('main wires the skip for codex/kimi only', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(src, /if \(provider !== 'codex' && provider !== 'kimi'\) return null;\n\s*return hasUsableClaudeLogin\(\) \? null : 'no-claude-login';/);
});
