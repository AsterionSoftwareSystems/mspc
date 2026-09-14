'use strict';
/**
 * t-392 (Angela's t-392a gap #6): the install-time degraded notice, at RUNTIME.
 *
 * A hook bridge can install fine and still be deaf: kimi 0.41 -> 0.43 flipped its payload casing,
 * and every event then reached the HookServer as 'Unknown' for the life of the session. The floor
 * stayed green while the operator's tool gate, the breaker and session resume were dead. Now, after
 * 3 hook events IN A ROW arrive as 'Unknown', HookServer raises the same degraded surface as a failed
 * install (a bridge-degraded line in log.jsonl, hive:degraded to the renderer, the "running degraded"
 * notification) once per run. A readable event resets the run and re-arms the notice.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const electron = require.resolve('electron');
const notifications = [];
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: {
    Notification: class {
      constructor(opts) { this.opts = opts; }
      show() { notifications.push(this.opts); }
      static isSupported() { return true; }
    }
  }
};
const ROOT = path.join(__dirname, '..');
const { HiveManager } = loadTs('src/main/hive.ts');
const REAL = fs.readFileSync(path.join(ROOT, 'src/main/hooks.ts'), 'utf8');
const EN = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales/en.json'), 'utf8'));

/** Load hooks.ts from TEXT (the real file, or a mutant of it); its local imports load as usual. */
function hookServerFrom(text) {
  const js = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText;
  const mod = { exports: {} };
  const req = (r) => {
    if (!r.startsWith('.')) return require(r);
    const base = path.posix.join('src/main', r);
    for (const c of [`${base}.ts`, `${base}/index.ts`]) if (fs.existsSync(path.join(ROOT, c))) return loadTs(c);
    throw new Error(`cannot resolve ${r}`);
  };
  new Function('module', 'exports', 'require', js)(mod, mod.exports, req);
  return mod.exports.HookServer;
}

async function floor(t, HookServer = hookServerFrom(REAL)) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t392-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'angela-1', name: 'Angela', provider: 'kimi', cwd: home });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  const sent = [];
  const server = new HookServer(hive, () => ({ send: (ch, p) => sent.push([ch, p]) }), () => ({ notifications: true }));
  notifications.length = 0;
  const fire = (agent, payload = {}) => server.handle({ agent_id: agent, ...payload });
  const unknown = (agent = 'angela-1') => fire(agent, { cwd: home }); // no hook_event_name: what a deaf bridge sends
  const degraded = () => sent.filter(([ch]) => ch === 'hive:degraded');
  const logged = () => {
    const f = path.join(hive.root(), 'log.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      .filter((e) => e.kind === 'bridge-degraded' && e.reason === 'hook-payload-unknown') : [];
  };
  return { fire, unknown, degraded, logged };
}

test('2 Unknown events in a row are not enough; the 3rd raises the degraded surface, exactly once', async (t) => {
  const f = await floor(t);
  f.unknown(); f.unknown();
  assert.equal(f.degraded().length, 0);
  assert.equal(notifications.length, 0);
  f.unknown();
  const [[, evt]] = f.degraded();
  assert.equal(evt.agentId, 'angela-1');
  assert.equal(evt.name, 'Angela');
  assert.equal(evt.reason, 'hook-payload-unknown');
  assert.match(evt.message, /Angela/);
  assert.match(evt.message, /'Unknown'/);
  assert.equal(notifications.length, 1, 'the same "running degraded" notification a failed install shows');
  assert.equal(notifications[0].title, EN.mainUi.degradedTitle);
  assert.equal(f.logged().length, 1, 'one bridge-degraded line in log.jsonl');
  assert.equal(f.logged()[0].events, 3);
  f.unknown(); f.unknown(); f.unknown();
  assert.equal(f.degraded().length, 1, 'once per run, not on every event');
  assert.equal(notifications.length, 1);
});

test('a readable event in between resets the run: the notice needs 100% Unknown', async (t) => {
  const f = await floor(t);
  f.unknown(); f.unknown();
  f.fire('angela-1', { hook_event_name: 'SessionStart', session_id: 's1' });
  f.unknown(); f.unknown();
  assert.equal(f.degraded().length, 0);
  assert.equal(notifications.length, 0);
});

test('a readable event after a notice re-arms it (the next drift is reported again)', async (t) => {
  const f = await floor(t);
  f.unknown(); f.unknown(); f.unknown();
  f.fire('angela-1', { hook_event_name: 'UserPromptSubmit', session_id: 's1' });
  f.unknown(); f.unknown(); f.unknown();
  assert.equal(f.degraded().length, 2);
});

test('engine-agnostic and per agent: readable Claude events never raise it; one deaf agent does not flag another', async (t) => {
  const f = await floor(t);
  for (const e of ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Stop']) f.fire('jim-1', { hook_event_name: e, session_id: 'c1' });
  f.unknown('angela-1'); f.unknown('angela-1');
  f.unknown('jim-1');
  assert.equal(f.degraded().length, 0, 'runs are counted per agent');
  f.unknown('angela-1');
  assert.deepEqual(f.degraded().map(([, e]) => e.agentId), ['angela-1']);
});

test('the notice is translated in every locale, with its name and count', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const v = JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${c}.json`), 'utf8')).mainUi.degradedUnknownEvents;
    assert.ok(v && v.includes('{{name}}') && v.includes('{{n}}'), c);
  }
});

// ── NEGATIVE CONTROLS: each mutant of the real source must turn a check above red ──
function mutant(from, to) {
  assert.equal(REAL.split(from).length, 2, `control anchor must occur exactly once: ${from}`);
  return hookServerFrom(REAL.replace(from, to));
}

test('CONTROL: a readable event no longer resetting the run → the 100%-Unknown check goes red', async (t) => {
  const f = await floor(t, mutant(
    "if (event !== 'Unknown') { this.unknownRun.delete(agentId); this.unknownFlagged.delete(agentId); return; }",
    "if (event !== 'Unknown') return;"));
  f.unknown(); f.unknown();
  f.fire('angela-1', { hook_event_name: 'SessionStart', session_id: 's1' });
  f.unknown();
  assert.equal(f.degraded().length, 1, 'the mutant flags a mixed run, which the real check forbids');
});

test('CONTROL: a threshold of 1 → the "2 are not enough" check goes red', async (t) => {
  const f = await floor(t, mutant('const UNKNOWN_DEGRADED_AFTER = 3;', 'const UNKNOWN_DEGRADED_AFTER = 1;'));
  f.unknown();
  assert.equal(f.degraded().length, 1);
});
