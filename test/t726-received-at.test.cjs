'use strict';

/**
 * t-726: the delivered copy carries a router-attested arrival time.
 *
 * t-725 proved with a probe that `created_at` is sender-controlled (the harness
 * respects a preexisting value), so the floor's lag rule measured what the sender
 * declares — killable in the silent direction (future stamp -> negative lag ->
 * "fresh"). `received_at` is the mechanism that replaces that convention:
 * stamped by deliver() at the SINGLE delivery write (hive.ts), overwriting any
 * sender-declared value on the delivered copy. The .sent original keeps the
 * sender's bytes untouched (forensic record). Absent = pre-t-726 ("unknown",
 * fall back to mtime) — never backfilled: a measurement nobody made is invented
 * evidence, unlike id bookkeeping.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-received-at-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  return { home, hive };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

test('the common case: a normal message arrives with received_at stamped by the router', async (t) => {
  const { home, hive } = await floor(t);
  const before = Date.now();

  hive.send({ to: 'jim-1', act: 'inform', subject: 'plain mail' }, 'god-1');

  const got = hive.inbox('jim-1');
  assert.equal(got.length, 1);
  assert.match(got[0].received_at, ISO, 'received_at is router-time ISO-8601');
  const at = Date.parse(got[0].received_at);
  assert.ok(at >= before && at <= Date.now() + 1_000, 'received_at is THIS delivery, not a reused value');

  // Kelly's delta-gate survivor: nothing above reads the persisted bytes, so an
  // implementation fabricating received_at at READ time passes the whole set.
  // The card claims a durable attestation ON the delivered copy — pin that.
  const raw = JSON.parse(fs.readFileSync(
    path.join(home, 'hive', 'agents', 'jim-1', 'inbox', `${got[0].id}.json`), 'utf8'));
  assert.match(raw.received_at, ISO, 'received_at is persisted in the delivered file, not fabricated per read');
  assert.equal(raw.received_at, got[0].received_at);
  const reread = hive.inbox('jim-1');
  assert.equal(reread[0].received_at, got[0].received_at, 'stable across reads — written once, at delivery');
});

test('a sender-forged received_at is overwritten on the delivered copy', async (t) => {
  const { hive } = await floor(t);

  hive.send({
    to: 'jim-1', act: 'inform', subject: 'forged',
    received_at: '2020-01-01T00:00:00.000Z' // absurd on purpose: years, not minutes
  }, 'god-1');

  const got = hive.inbox('jim-1');
  assert.equal(got.length, 1);
  assert.notEqual(got[0].received_at, '2020-01-01T00:00:00.000Z', 'the forged value must not survive delivery');
  assert.match(got[0].received_at, ISO);
  assert.ok(Date.parse(got[0].received_at) > Date.parse('2021-01-01'), 'stamped with router time');
});

test('the .sent original keeps the sender bytes — forged value and all', async (t) => {
  const { home, hive } = await floor(t);

  const outbox = path.join(home, 'hive', 'agents', 'jim-1', 'outbox');
  fs.mkdirSync(path.join(outbox, '.sent'), { recursive: true });
  fs.writeFileSync(path.join(outbox, 'loose-name.json'), JSON.stringify({
    id: 'sent-by-jim-726', to: 'god-1', act: 'inform',
    subject: 'from the outbox path', body: 'via routeOnce',
    received_at: '2020-06-01T00:00:00.000Z'
  }));
  const routed = hive.routeOnce();

  assert.equal(routed, 1);
  const delivered = hive.inbox('god-1').find((m) => m.id === 'sent-by-jim-726');
  assert.ok(delivered, 'delivered to god');
  assert.notEqual(delivered.received_at, '2020-06-01T00:00:00.000Z', 'delivered copy is router-stamped');

  const archived = fs.readdirSync(path.join(outbox, '.sent'));
  assert.equal(archived.length, 1);
  const original = JSON.parse(fs.readFileSync(path.join(outbox, '.sent', archived[0]), 'utf8'));
  assert.equal(original.received_at, '2020-06-01T00:00:00.000Z', 'the .sent original keeps the sender bytes');
  assert.equal(original.subject, 'from the outbox path');
});

test('the asymmetry: created_at stays sender-declared, received_at is router-attested', async (t) => {
  const { hive } = await floor(t);

  hive.send({
    to: 'jim-1', act: 'inform', subject: 'asymmetry',
    created_at: '2019-05-05T10:00:00.000Z'
  }, 'god-1');

  const got = hive.inbox('jim-1');
  assert.equal(got[0].created_at, '2019-05-05T10:00:00.000Z', 't-725 behavior unchanged: sender-declared created_at respected');
  assert.match(got[0].received_at, ISO, 'and the router attestation rides alongside');
  assert.notEqual(got[0].received_at, got[0].created_at);
});
