'use strict';

/**
 * t-586: THE OTel SAMPLE MAY FILL THE RESUME KEY, NEVER REPLACE IT.
 *
 * Cutover run 20260913T170327: MSPC spawned every Claude agent with
 * `--resume <recorded id>` and the CLI did resume (its SessionStart:resume hook
 * and every transcript record carry the recorded id). ~25s later the breaker
 * beat's OTel sample wrote the process's STARTUP id into the registry — the
 * OTel `session.id` of a resumed process is that startup id, and no transcript
 * exists for it. Step 7 saw the key change and rolled back; the rolled-back app
 * then read the startup ids, could not seed them, and started everyone fresh.
 * 0.4.6 has the same line: after each of its restarts the key flipped to a
 * startup id until the agent's next hook flipped it back.
 *
 * Pinned: a hook-recorded key survives the OTel sample; an empty key is still
 * filled by it (the gap the second source exists for); a hook still replaces a
 * key (a genuinely new session); and main passes the sample as fill-only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const { HiveManager } = loadTs('src/main/hive.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t586-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'kelly', name: 'Kelly', provider: 'claude', cwd: home });
  return hive;
}

const key = (hive, id) => hive.registry().agents[id].sessionId;
const sessionEvents = (hive) => fs.readFileSync(path.join(hive.root(), 'log.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === 'session');

test('a resumed agent keeps its hook-recorded key when the OTel sample reports the startup id', async (t) => {
  const hive = await floor(t);
  hive.recordSession('jim', '6843f84b-resumed');                        // SessionStart:resume hook
  hive.recordSession('jim', '6ace32b3-startup', { fillOnly: true });    // breaker beat, OTel session.id
  assert.equal(key(hive, 'jim'), '6843f84b-resumed');
  assert.equal(hive.lastSession('jim'), '6843f84b-resumed', 'the next restart resumes the recorded id');
  assert.deepEqual(sessionEvents(hive).map((e) => e.sessionId), ['6843f84b-resumed'], 'no session event for the startup id');
});

test('an empty key is still filled by the OTel sample (the gap the second source exists for)', async (t) => {
  const hive = await floor(t);
  hive.recordSession('kelly', 'otel-only', { fillOnly: true });
  assert.equal(key(hive, 'kelly'), 'otel-only');
});

test('a hook still replaces the key: a genuinely new session is recorded', async (t) => {
  const hive = await floor(t);
  hive.recordSession('jim', 'old');
  hive.recordSession('jim', 'new');
  assert.equal(key(hive, 'jim'), 'new');
});

test('main passes the OTel sample as fill-only, and the hook path as a plain record', () => {
  const main = code('src/main/index.ts');
  const calls = main.match(/recordSession\([^;]*\);/g) ?? [];
  const fromSample = calls.filter((c) => c.includes('sample.sessionId'));
  assert.equal(fromSample.length, 1, calls.join('\n'));
  assert.match(fromSample[0], /\{\s*fillOnly:\s*true\s*\}/);
  assert.match(code('src/main/hooks.ts'), /this\.hive\.recordSession\(agentId, p\.session_id\);/);
});
