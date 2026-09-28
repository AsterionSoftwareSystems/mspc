'use strict';

/**
 * t-916 TIP 3c — the probe both the sweep and the heartbeat use.
 *
 * The limit this file guards: a completed TCP connect says something is LISTENING, not that it is
 * a peer and not that anything is trusted. Ryan's t-917 makes the same point about LocalSend —
 * "an unrelated open TCP port is insufficient" — so the function is named for what it measures.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { probeAll } = loadTs('src/main/teamlink/probe.ts');

const t = (host, port = 53318) => ({ host, port });
const key = (x) => `${x.host}:${x.port}`;

test('t916k (1) every target is probed and its result recorded', async () => {
  const seen = [];
  const out = await probeAll([t('10.0.0.1'), t('10.0.0.2')], {
    concurrency: 5, timeoutMs: 10,
    connect: async (target) => { seen.push(target.host); return target.host === '10.0.0.2'; }
  });
  assert.deepEqual(seen.sort(), ['10.0.0.1', '10.0.0.2']);
  assert.equal(out.get(key(t('10.0.0.2'))), true);
  assert.equal(out.get(key(t('10.0.0.1'))), false);
});

/** The LocalSend divergence, at the layer that actually dials. */
test('t916k (2) one host answering does NOT stop the rest being probed', async () => {
  const seen = [];
  await probeAll([t('10.0.0.1'), t('10.0.0.2'), t('10.0.0.3')], {
    concurrency: 1, timeoutMs: 10,
    connect: async (target) => { seen.push(target.host); return true; }   // the FIRST one answers
  });
  assert.equal(seen.length, 3, 'finding something is not finding everything');
});

test('t916k (3) no more than `concurrency` sockets are open at once', async () => {
  let open = 0, peak = 0;
  await probeAll(Array.from({ length: 20 }, (_v, i) => t(`10.0.0.${i + 1}`)), {
    concurrency: 4, timeoutMs: 10,
    connect: async () => {
      open += 1; peak = Math.max(peak, open);
      await new Promise((r) => setTimeout(r, 1));
      open -= 1; return false;
    }
  });
  assert.ok(peak <= 4, `peak ${peak} must stay within the wave size`);
});

test('t916k (4) a connect that THROWS is a failed probe, never an unhandled rejection', async () => {
  // A probe failing is ordinary; it must not be able to take down a timer.
  const out = await probeAll([t('10.0.0.1')], {
    concurrency: 2, timeoutMs: 10, connect: async () => { throw new Error('EHOSTUNREACH'); }
  });
  assert.equal(out.get(key(t('10.0.0.1'))), false);
});

test('t916k (5) results are reported as each wave settles, not only at the end', async () => {
  const reported = [];
  await probeAll([t('10.0.0.1'), t('10.0.0.2')], {
    concurrency: 1, timeoutMs: 10,
    connect: async () => true,
    onResult: (target, ok) => reported.push([target.host, ok])
  });
  assert.deepEqual(reported, [['10.0.0.1', true], ['10.0.0.2', true]],
    'a caller can record presence while the sweep is still running');
});

test('t916k (6) an aborted signal stops the sweep — a layer going down stops dialling', async () => {
  const signal = { aborted: false };
  let calls = 0;
  await probeAll(Array.from({ length: 30 }, (_v, i) => t(`10.0.0.${i + 1}`)), {
    concurrency: 2, timeoutMs: 10, signal,
    connect: async () => { calls += 1; if (calls >= 2) signal.aborted = true; return false; }
  });
  assert.ok(calls < 30, `stopped early, dialled ${calls} of 30`);
});

test('t916k (7) an empty target list is a no-op, not an error', async () => {
  const out = await probeAll([], { concurrency: 4, timeoutMs: 10, connect: async () => true });
  assert.equal(out.size, 0);
});

test('t916k (8) a concurrency of zero still makes progress rather than hanging', async () => {
  const out = await probeAll([t('10.0.0.1')], { concurrency: 0, timeoutMs: 10, connect: async () => true });
  assert.equal(out.get(key(t('10.0.0.1'))), true, 'a bad option must not deadlock the sweep');
});

test('t916k (9) the same host on two ports is two distinct results', async () => {
  const out = await probeAll([t('10.0.0.1', 53318), t('10.0.0.1', 9999)], {
    concurrency: 4, timeoutMs: 10, connect: async (x) => x.port === 53318
  });
  assert.equal(out.get('10.0.0.1:53318'), true);
  assert.equal(out.get('10.0.0.1:9999'), false);
});

test('t916k (10) the timeout is passed through to the connect, not silently defaulted', async () => {
  let saw = null;
  await probeAll([t('10.0.0.1')], {
    concurrency: 1, timeoutMs: 137, connect: async (_x, ms) => { saw = ms; return false; }
  });
  assert.equal(saw, 137);
});
