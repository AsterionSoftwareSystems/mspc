'use strict';

/**
 * CLEARING THE qwen/crush BASE URL IN SETTINGS HAS TO TAKE EFFECT ON THE NEXT SPAWN.
 *
 * The spawn handler (main/index.ts) used to hand the Settings value to
 * hive.ensureAgent by writing it into the MAIN process.env under the preset's
 * bridge.baseUrlEnv — and it never deleted it. Emptying the field therefore kept
 * the old endpoint as the proxy's upstream until the app restarted, and because
 * the pty env is built from process.env, every later spawn inherited it too
 * (OPENAI_BASE_URL is qwen's key, and it is not only qwen that reads it). State
 * outliving the condition that produced it: same family as t-416. (t-461)
 *
 * The value now travels as ensureAgent's `proxyUpstream` option, read fresh per
 * spawn, and process.env is never written. These drive the REAL ensureAgent with
 * only the sidecar stubbed, and read the upstream the sidecar would have dialled.
 *
 * WHAT THIS DOES NOT PROVE: that a live qwen/crush then reaches that endpoint (no
 * CLI runs here), nor that the Settings field writes providerBaseUrls — the spawn
 * handler's read of the config is pinned as source text (last test), which is
 * weaker than driving index.ts and is said so here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const KEYS = ['OPENAI_BASE_URL', 'CRUSH_PROXY_BASE_URL'];

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-proxy-upstream-'));
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  t.after(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    fs.rmSync(home, { recursive: true, force: true });
  });
  const hive = new HiveManager(() => home, () => true);
  const upstreams = [];
  hive.startProxyBridge = async (_id, o) => { upstreams.push(o.upstream); return 43210; };
  return { hive, upstreams };
}

const spawn = (hive, provider, proxyUpstream) =>
  hive.ensureAgent({ id: `${provider}-1`, name: `${provider} worker`, provider, cwd: hive.root() }, { proxyUpstream });

test('qwen: set, then clear — the second spawn is back on the default and the key is gone', async (t) => {
  const { hive, upstreams } = setup(t);

  const first = await spawn(hive, 'qwen', 'http://127.0.0.1:11434/v1');
  const second = await spawn(hive, 'qwen', undefined);

  // Presence first: both spawns went through the proxy arm, or every absence below is vacuous.
  assert.equal(upstreams.length, 2, 'the proxy arm ran on both spawns');
  assert.equal(first.env.OPENAI_BASE_URL, 'http://127.0.0.1:43210', 'the CLI is pointed at the loopback');
  assert.equal(upstreams[0], 'http://127.0.0.1:11434/v1', 'the Settings value is the upstream');
  assert.equal(upstreams[1], 'https://api.openai.com/v1', 'cleared → cloud default, no restart needed');
  assert.equal(second.env.OPENAI_BASE_URL, 'http://127.0.0.1:43210');
  // ...and the main process never carried it.
  assert.equal('OPENAI_BASE_URL' in process.env, false, 'the main process.env was never written');
});

test('crush: the sentinel key never lands in the main process.env either', async (t) => {
  const { hive, upstreams } = setup(t);
  await spawn(hive, 'crush', 'http://127.0.0.1:1234/v1');
  await spawn(hive, 'crush', '');
  assert.deepEqual(upstreams, ['http://127.0.0.1:1234/v1', 'https://api.openai.com/v1']);
  assert.equal('CRUSH_PROXY_BASE_URL' in process.env, false);
});

test('an env var the app INHERITED still works as the fallback — nothing was removed', async (t) => {
  const { hive, upstreams } = setup(t);
  process.env.OPENAI_BASE_URL = 'http://inherited.example/v1';
  await spawn(hive, 'qwen', undefined);
  await spawn(hive, 'qwen', 'http://127.0.0.1:11434/v1');
  await spawn(hive, 'qwen', undefined);
  assert.deepEqual(upstreams, [
    'http://inherited.example/v1', // no Settings value: the inherited one, as before
    'http://127.0.0.1:11434/v1', // Settings value wins over it
    'http://inherited.example/v1' // cleared: back to the inherited one, not stuck on Settings
  ]);
  assert.equal(process.env.OPENAI_BASE_URL, 'http://inherited.example/v1', 'the inherited value is untouched');
});

test('the spawn handler passes the value and no longer writes process.env', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.doesNotMatch(src, /process\.env\[[^\]]*baseUrlEnv\]\s*=(?!=)/, 'index.ts writes a baseUrlEnv into process.env again');
  // Presence: the value is still read from config and handed to ensureAgent.
  assert.match(src, /providerBaseUrls\?\.\[provider\]/);
  assert.match(src, /hive\.ensureAgent\([\s\S]{0,2500}?\bproxyUpstream\b[\s\S]{0,40}?\}\s*\)/,
    'ensureAgent is no longer given proxyUpstream');
});
