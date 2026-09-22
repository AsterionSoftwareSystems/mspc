'use strict';

/**
 * t-752: `ipc-slow`. A synchronous main-thread handler that takes more than 500 ms appends
 * { kind: 'ipc-slow', channel, ms } to the hive log, so the next main-stall arrives with its cause (t-748
 * needed a replay to name `telemetry:snapshot`). The wrapper only measures.
 *
 * Two halves: (1) ipcSlow.ts behavior, on a fake clock; (2) the wiring in index.ts, read from source
 * (index.ts imports electron and cannot be loaded here): the three handlers are wrapped, the wrapper logs
 * through hive.appendLog, and the F4 provider resolver is wired into the collector.
 *
 * Controls: each half is run against a mutated copy that must fail with the check's own message.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const { makeReplaceOnce } = require('./replace-once.cjs');

const SRC = path.join(__dirname, '..', 'src', 'main');
const SLOW_SOURCE = fs.readFileSync(path.join(SRC, 'ipcSlow.ts'), 'utf8');
const INDEX_SOURCE = fs.readFileSync(path.join(SRC, 'index.ts'), 'utf8');

function loadSlow(source) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ipcslow-t752-'));
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  fs.writeFileSync(path.join(out, 'ipcSlow.js'), js, 'utf8');
  return require(path.join(out, 'ipcSlow.js'));
}

/** A clock that advances by the given amounts, one reading per call. */
function clock(...readings) {
  let i = 0;
  return () => readings[Math.min(i++, readings.length - 1)];
}

function checkBehavior(mod) {
  const { timedSync, IPC_SLOW_MS } = mod;
  assert.equal(IPC_SLOW_MS, 500, 'the threshold is 500 ms');

  let events = [];
  const append = (e) => events.push(e);

  // Fast: nothing logged, result returned.
  assert.equal(timedSync('a', () => 'r1', { append, now: clock(0, 499) }), 'r1', 'the handler result must pass through');
  assert.deepEqual(events, [], 'a handler at 499 ms is not slow');

  // Exactly at the threshold is not slow; just over is.
  timedSync('a', () => 1, { append, now: clock(0, 500) });
  assert.deepEqual(events, [], 'exactly 500 ms is not "> 500 ms"');
  assert.equal(timedSync('telemetry:snapshot', () => 'r2', { append, now: clock(1000, 1501.4) }), 'r2', 'a slow handler still returns its result');
  assert.deepEqual(events, [{ kind: 'ipc-slow', channel: 'telemetry:snapshot', ms: 501 }], 'a 501.4 ms handler logs channel and rounded ms, once');

  // A custom threshold is honored.
  events = [];
  timedSync('b', () => 1, { append, now: clock(0, 60), thresholdMs: 50 });
  assert.equal(events.length, 1, 'thresholdMs is respected');

  // An exception passes through untouched, and a slow one is still logged.
  events = [];
  const boom = new Error('boom');
  assert.throws(() => timedSync('c', () => { throw boom; }, { append, now: clock(0, 2000) }), (e) => e === boom, 'the handler\'s own exception must reach the caller unchanged');
  assert.equal(events.length, 1, 'a slow handler that throws is still logged');

  // A failing sink never changes the result or the exception.
  const bad = () => { throw new Error('disk full'); };
  let result;
  try { result = timedSync('d', () => 'ok', { append: bad, now: clock(0, 5000) }); } catch (e) { assert.fail(`a failing log must not change what the handler returns (it threw: ${e.message})`); }
  assert.equal(result, 'ok', 'a failing log must not change what the handler returns');
  let seen;
  try { timedSync('d', () => { throw boom; }, { append: bad, now: clock(0, 5000) }); } catch (e) { seen = e; }
  assert.equal(seen, boom, 'a failing log must not replace the handler\'s exception');
}

function checkWiring(indexSource) {
  const count = (needle) => indexSource.split(needle).length - 1;
  assert.equal(count("import { timedSync } from './ipcSlow';"), 1, 'index.ts imports timedSync from ./ipcSlow');
  assert.equal(count('function timedIpc<T>(channel: string, fn: () => T): T {\n  return timedSync(channel, fn, { append: (e) => hive.appendLog(e) });\n}'), 1, 'timedIpc logs through hive.appendLog');
  for (const channel of ['telemetry:snapshot', 'hive:agentUsage', 'runBreakerBeat']) {
    assert.equal(count(`timedIpc('${channel}',`), 1, `the ${channel} handler is wrapped in timedIpc, once`);
  }
  assert.equal(count("ipcMain.handle('telemetry:snapshot', () =>\n  timedIpc("), 1, 'telemetry:snapshot registers its wrapped body');
  assert.equal(count("ipcMain.handle('hive:agentUsage', (_evt, cwd: unknown) =>\n  timedIpc("), 1, 'hive:agentUsage registers its wrapped body');
  assert.equal(count("timedIpc('runBreakerBeat', () => runBreakerBeat(300_000))"), 1, 'the 30 s beat runs wrapped');
  assert.equal(count('resolveProvider: (agentId) => hive.registry().agents[agentId]?.provider'), 1, 'the F4 provider resolver is wired into the collector');
}

test('t-752: ipc-slow logs a handler over 500 ms exactly once, and only measures (result, exception, failing sink)', () => {
  checkBehavior(loadSlow(SLOW_SOURCE));
});

test('t-752: index.ts wraps telemetry:snapshot, hive:agentUsage and the breaker beat, and wires the provider resolver', () => {
  checkWiring(INDEX_SOURCE);
});

// ── controls ─────────────────────────────────────────────────────────────────────────────────────
const replaceOnce = makeReplaceOnce('t752-ipc-slow mutation controls');

function failsWith(fn, marker) {
  let caught;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, `expected the check to fail (${marker})`);
  assert.equal(caught.code, 'ERR_ASSERTION', `the failure must be one of the check's own assertions, got ${caught && caught.name}: ${caught && caught.message}`);
  assert.ok(String(caught.message).includes(marker), `expected the failure to say "${marker}", got: ${caught.message}`);
}

test('t-752 control M1: ">=" instead of ">" logs a handler at exactly 500 ms', () => {
  const mutated = replaceOnce(SLOW_SOURCE, 'if (ms > (deps.thresholdMs ?? IPC_SLOW_MS))', 'if (ms >= (deps.thresholdMs ?? IPC_SLOW_MS))');
  failsWith(() => checkBehavior(loadSlow(mutated)), 'exactly 500 ms is not');
});

test('t-752 control M2: a sink that can throw into the handler turns the "only measures" check red', () => {
  const mutated = replaceOnce(SLOW_SOURCE, '    } catch { /* the log is best-effort; never let it change what the handler returns or throws */ }', '    } catch (e) { throw e; }');
  failsWith(() => checkBehavior(loadSlow(mutated)), 'a failing log must');
});

test('t-752 control M3: never logging turns the behavior check red', () => {
  const mutated = replaceOnce(SLOW_SOURCE, "deps.append({ kind: 'ipc-slow', channel, ms: Math.round(ms) });", '/* nothing */');
  failsWith(() => checkBehavior(loadSlow(mutated)), 'a 501.4 ms handler logs');
});

test('t-752 control M4: dropping the wrapper from one handler turns the wiring check red', () => {
  const mutated = replaceOnce(
    INDEX_SOURCE,
    "timedIpc('runBreakerBeat', () => runBreakerBeat(300_000))",
    'runBreakerBeat(300_000)'
  );
  failsWith(() => checkWiring(mutated), 'the runBreakerBeat handler is wrapped in timedIpc');
});

test('t-752 control M5: forgetting to wire the provider resolver turns the wiring check red', () => {
  const mutated = replaceOnce(
    INDEX_SOURCE,
    // t-792: this literal gained a trailing comma when resolveCodexSessions was wired in
    // below it. The anchor guard caught that LOUDLY (matched 0 times, named the literal) —
    // which is the guard working, not failing: a verbatim anchor that silently matched
    // nothing would have left this control unable to fire while still reporting green.
    "  resolveProvider: (agentId) => hive.registry().agents[agentId]?.provider,\n",
    ''
  );
  failsWith(() => checkWiring(mutated), 'the F4 provider resolver is wired');
});
