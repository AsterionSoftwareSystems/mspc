'use strict';

/**
 * t-2159 F3 — isFloorQuiet must not count the app's own log.jsonl writes.
 *
 * Before this fix, log.jsonl's mtime was one of the "is the floor quiet" signals, but MSPC
 * itself touches that file on its own ~1 min beats (nudges, router-tick, main-stall,
 * team-pairing-request) — so a perfectly idle floor (no agent inbox/outbox activity, no PTY
 * output) still never read as quiet, and the hourly standup starved to two fires in 17 h.
 *
 * index.ts cannot be imported under node:test (it pulls in electron), so this lifts
 * isFloorQuiet's body by brace-counting (t562t's technique) and runs it in a closure with real
 * fs calls against a temp directory, plus a fake hive/ptyManager.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

function liftIsFloorQuiet() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const at = src.indexOf('function isFloorQuiet(thresholdMs: number): boolean {');
  assert.ok(at > 0, 'isFloorQuiet is gone from src/main/index.ts');
  let depth = 0;
  let i = src.indexOf('{', at);
  const from = at;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  assert.ok(i < src.length, 'unbalanced braces lifting isFloorQuiet');
  // Type annotations (`const times: number[] = []`) are valid TS but not plain JS, which is
  // all `new Function` can parse -- transpile the whole declaration first, strip none of it.
  const tsText = src.slice(from, i + 1);
  return ts.transpileModule(tsText, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
}

function makeIsFloorQuiet({ root, ptys = [] }) {
  const fakes = {
    hive: { root: () => root },
    statSync: fs.statSync,
    existsSync: fs.existsSync,
    readdirSync: fs.readdirSync,
    join: path.join,
    ptyManager: { list: () => ptys }
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(...Object.keys(fakes), `${liftIsFloorQuiet()}\nreturn isFloorQuiet;`);
  return make(...Object.values(fakes));
}

function mkTmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2159-f3-'));
  return root;
}

function touch(p) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'x');
}

test('t2159 F3: a fresh log.jsonl alone does NOT count as floor activity', () => {
  const root = mkTmpRoot();
  touch(path.join(root, 'log.jsonl')); // written "just now", by the app itself
  touch(path.join(root, 'agents', 'alice', 'inbox', '.keep'));
  // back-date alice's inbox well past the threshold -- only log.jsonl is fresh
  const old = Date.now() - 10 * 60_000;
  fs.utimesSync(path.join(root, 'agents', 'alice', 'inbox'), old / 1000, old / 1000);
  const isFloorQuiet = makeIsFloorQuiet({ root });
  assert.equal(isFloorQuiet(5 * 60_000), true,
    'log.jsonl being touched every ~1 min must not keep the floor "never quiet"');
});

test('t2159 F3: genuine agent inbox activity still counts', () => {
  const root = mkTmpRoot();
  touch(path.join(root, 'agents', 'alice', 'inbox', 'msg.json')); // fresh
  const isFloorQuiet = makeIsFloorQuiet({ root });
  assert.equal(isFloorQuiet(5 * 60_000), false, 'a just-touched inbox means the floor is busy');
});

test('t2159 F3: a live PTY\'s recent output still counts', () => {
  const root = mkTmpRoot();
  const isFloorQuiet = makeIsFloorQuiet({ root, ptys: [{ lastOutputAt: Date.now() }] });
  assert.equal(isFloorQuiet(5 * 60_000), false, 'a worker mid-turn keeps the floor busy');
});

test("t2159 F3 nit (Jim's review on PR #7): armHeartbeat seeds lastReengagedAt at 0, not m.lastFiredAt", () => {
  // lastFiredAt is when the BEAT last fired (persisted across restarts), not when god was
  // last re-engaged -- most firings never re-engage at all, so carrying lastFiredAt over
  // could suppress a legitimate re-engage for up to ~2.5*base right after a restart.
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(idx, /let lastReengagedAt = 0;/);
  assert.doesNotMatch(idx, /let lastReengagedAt = m\.lastFiredAt/);
});
