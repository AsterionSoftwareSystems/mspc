'use strict';

/**
 * t-916 2k — Ryan's core regression on db967d165, with the actual HiveManager.
 *
 * 2j changed routeMessage from `boolean` (every target bounced) to `string[]` (who took it), but
 * routeOnce still read the result as the boolean: an array is always truthy, so EVERY routed
 * outbox message — ordinary local mail, nothing to do with Teams — was archived as `bounced-*`.
 * The route result now carries both facts; these pin the archive name for each, through
 * routeOnce itself, plus the paths where "nobody took it" is NOT "every target bounced".
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t916k-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'claude', cwd: home });
  const out = path.join(hive.root(), 'agents', 'god-1', 'outbox');
  fs.mkdirSync(path.join(out, '.sent'), { recursive: true });
  const put = (name, msg) => fs.writeFileSync(path.join(out, name), JSON.stringify(msg));
  const sent = () => fs.readdirSync(path.join(out, '.sent')).sort();
  return { hive, put, sent };
}

const notAccepting = (ids) => (id) => (ids.includes(id) ? { source: 'closing-time', reason: '', since: '2026-09-28T00:00:00Z' } : null);

test('t916k (1) a normal local delivery is archived under its own name, NOT bounced-*', async (t) => {
  const { hive, put, sent } = await floor(t);
  put('normal-delivery.json', { to: 'jim-1', act: 'inform', subject: 'normal', body: 'b' });
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('jim-1').length, 1);
  assert.deepEqual(sent(), ['normal-delivery.json']);
});

test('t916k (2) a dispatch EVERY target bounced is still archived as bounced-*', async (t) => {
  const { hive, put, sent } = await floor(t);
  hive.setAvailabilityProvider(notAccepting(['jim-1']));
  put('refused.json', { to: 'jim-1', act: 'request', subject: 'go', body: 'b' });
  assert.equal(hive.routeOnce(), 1);
  assert.equal(hive.inbox('jim-1').length, 0);
  assert.deepEqual(sent(), ['bounced-refused.json']);
});

test('t916k (3) a broadcast with one target bounced and others delivered is NOT bounced-*', async (t) => {
  const { hive, put, sent } = await floor(t);
  hive.setAvailabilityProvider(notAccepting(['jim-1']));
  put('mixed.json', { to: 'broadcast', act: 'request', subject: 'go', body: 'b' });
  hive.routeOnce();
  assert.ok(hive.inbox('pam-1').length >= 1, 'the accepting agent got it');
  assert.deepEqual(sent(), ['mixed.json']);
});

test('t916k (4) an unknown recipient (delivered to nobody, bounced by nobody) keeps its old clean name', async (t) => {
  // Ryan's caution: `delivered.length === 0` is NOT "every target bounced" — the no-inbox drop
  // notifies the sender and was never archived as bounced-*.
  const { hive, put, sent } = await floor(t);
  put('nobody.json', { to: 'jim', act: 'inform', subject: 'typo', body: 'b' });
  hive.routeOnce();
  assert.deepEqual(sent(), ['nobody.json']);
});

test('t916k (5) sendReporting still reports WHO took delivery', async (t) => {
  const { hive } = await floor(t);
  const ok = hive.sendReporting({ to: 'jim-1', act: 'inform', subject: 's', body: 'b' }, 'god-1');
  assert.deepEqual([...ok.delivered], ['jim-1']);
  const none = hive.sendReporting({ to: 'nobody-here', act: 'inform', subject: 's', body: 'b' }, 'god-1');
  assert.deepEqual([...none.delivered], []);
  assert.ok(ok.message.id, 'and the message itself, as send() returns it');
});

test('t916k (6) every routeMessage caller reads a FIELD of the result, never the result as a value', () => {
  // Source pin for the exact shape of the regression: `const x = this.routeMessage(msg)` used as
  // a condition. Destructuring forces each caller to name the fact it means.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive.ts'), 'utf8');
  const assigned = [...src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*this\.routeMessage\(/g)].map((m) => m[1]);
  assert.deepEqual(assigned, [], `routeMessage result bound whole: ${assigned.join(', ')}`);
  assert.match(src, /private routeMessage\(msg: HiveMessage\): \{ delivered: string\[\]; bouncedAll: boolean \}/);
});
