'use strict';

/**
 * t-732: a message id is a filename, so it gets treated like one.
 *
 * Angela measured two holes, both rooted in the sender-supplied id passing
 * into deliver() verbatim: (1) id '../esc-probe' made the delivered copy land
 * OUTSIDE the recipient's inbox (path traversal); (2) a reused id silently
 * overwrote the earlier copy. The remedy (god, t-723 thread) lives in
 * normalize(): a character whitelist, so every path that builds a message —
 * send(), routeOnce, bounces, recovery — is covered by construction.
 *
 * A same-id re-delivery of the SAME message stays an idempotent overwrite:
 * the t-673 D4c retry re-hands a work order whose overwrite is load-bearing.
 * A DIFFERENT message reusing an id is kept under a suffixed name instead of
 * clobbering, and the collision is said out loud in the router log.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-safe-id-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  return { home, hive };
}

function dropOutbox(home, fromId, filename, msg) {
  const outbox = path.join(home, 'hive', 'agents', fromId, 'outbox');
  fs.mkdirSync(outbox, { recursive: true });
  fs.writeFileSync(path.join(outbox, filename), JSON.stringify(msg));
  return outbox;
}

test('the common case still lands at <id>.json — the whitelist breaks nothing', async (t) => {
  const { home, hive } = await floor(t);

  hive.send({ to: 'jim-1', act: 'inform', subject: 'plain mail' }, 'god-1');

  const got = hive.inbox('jim-1');
  assert.equal(got.length, 1);
  assert.ok(fs.existsSync(path.join(home, 'hive', 'agents', 'jim-1', 'inbox', `${got[0].id}.json`)));
});

test('send() refuses a traversal id before anything is written', async (t) => {
  const { hive } = await floor(t);

  assert.throws(
    () => hive.send({ id: '../../esc-probe', to: 'jim-1', act: 'inform', subject: 'escape' }, 'god-1'),
    /unsafe message id/,
    'a ../ id must never reach deliver()'
  );
  assert.equal(hive.inbox('jim-1').length, 0, 'nothing was delivered');
});

test('an id with a newline is refused too — it would forge router-log lines', async (t) => {
  const { hive } = await floor(t);

  assert.throws(
    () => hive.send({ id: 'x\n{"kind":"message","from":"forged"', to: 'jim-1', act: 'inform', subject: 'log forge' }, 'god-1'),
    /unsafe message id/
  );
});

test('an outbox file with a traversal id is quarantined, and the escaped path stays empty', async (t) => {
  const { home, hive } = await floor(t);

  dropOutbox(home, 'jim-1', 'loose-traversal.json', {
    id: '../../esc-probe', to: 'god-1', act: 'inform',
    subject: 'via outbox', body: 'route me'
  });
  const routed = hive.routeOnce();

  assert.equal(routed, 0, 'nothing routed');
  assert.equal(hive.inbox('god-1').length, 0, 'god received nothing');
  assert.ok(!fs.existsSync(path.join(home, 'hive', 'agents', 'esc-probe.json')),
    'the escaped path the id pointed at was never written');
  const sent = fs.readdirSync(path.join(home, 'hive', 'agents', 'jim-1', 'outbox', '.sent'));
  assert.ok(sent.some((f) => f.startsWith('bad-')), 'quarantined under bad-* (loud, preserved)');
  const log = fs.readFileSync(path.join(home, 'hive', 'log.jsonl'), 'utf8');
  assert.match(log, /quarantine/, 'the refusal left a record in the router log');
});

test('a reused id used to silently clobber: a different message now keeps both copies', async (t) => {
  const { home, hive } = await floor(t);

  dropOutbox(home, 'jim-1', 'first.json', {
    id: 'dup-id-1', to: 'god-1', act: 'inform', subject: 'first', body: 'the original'
  });
  dropOutbox(home, 'jim-1', 'second.json', {
    id: 'dup-id-1', to: 'god-1', act: 'inform', subject: 'second', body: 'a different message, same id'
  });
  const routed = hive.routeOnce();

  assert.equal(routed, 2);
  const files = fs.readdirSync(path.join(home, 'hive', 'agents', 'god-1', 'inbox'));
  const dupFiles = files.filter((f) => f.startsWith('dup-id-1'));
  assert.equal(dupFiles.length, 2, 'both copies preserved, one under a suffixed name');
  const bodies = dupFiles.map((f) => JSON.parse(fs.readFileSync(path.join(home, 'hive', 'agents', 'god-1', 'inbox', f), 'utf8')).body).sort();
  assert.deepEqual(bodies, ['a different message, same id', 'the original']);
  const log = fs.readFileSync(path.join(home, 'hive', 'log.jsonl'), 'utf8');
  assert.match(log, /"kind":"id-collision"/, 'the collision is said out loud');
});

test('a same-id re-delivery of the same message stays an idempotent overwrite', async (t) => {
  const { home, hive } = await floor(t);

  dropOutbox(home, 'jim-1', 'once.json', {
    id: 'retry-id-1', to: 'god-1', act: 'inform', subject: 'same', body: 'same bytes'
  });
  dropOutbox(home, 'jim-1', 'twice.json', {
    id: 'retry-id-1', to: 'god-1', act: 'inform', subject: 'same', body: 'same bytes'
  });
  hive.routeOnce();

  const files = fs.readdirSync(path.join(home, 'hive', 'agents', 'god-1', 'inbox'))
    .filter((f) => f.startsWith('retry-id-1'));
  assert.equal(files.length, 1, 'the D4c retry overwrite is load-bearing: one file, no duplicate');
});

test('a bad stray quarantines with its reason and the sweep still recovers later strays', async (t) => {
  const { home, hive } = await floor(t);
  const agentsDir = path.join(home, 'hive', 'agents');

  // Sorts FIRST: the traversal id normalize() refuses. Without the per-file
  // guard, the throw killed the whole sweep and zzz-good starved behind it,
  // tick after tick (angela's R1, probe-stray.cjs).
  fs.writeFileSync(path.join(agentsDir, 'aaa-bad.json'), JSON.stringify({
    id: '../../esc-probe', to: 'god-1', act: 'inform', subject: 'traversal stray', body: 'x'
  }));
  fs.writeFileSync(path.join(agentsDir, 'zzz-good.json'), JSON.stringify({
    to: 'god-1', act: 'inform', subject: 'legit correction recovered', body: 'real'
  }));

  hive.routeOnce();
  hive.routeOnce(); // second tick must be a no-op, not a re-throw on the same file

  const loose = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.json'));
  assert.deepEqual(loose, [], 'nothing loose: the bad file was quarantined too');
  const quarantined = fs.readdirSync(path.join(agentsDir, '.stray'));
  assert.ok(quarantined.some((f) => f.includes('aaa-bad')), 'bad stray preserved in .stray/');
  assert.ok(quarantined.some((f) => f.includes('zzz-good')), 'good stray recovered and archived');
  const badBytes = JSON.parse(fs.readFileSync(
    path.join(agentsDir, '.stray', quarantined.find((f) => f.includes('aaa-bad'))), 'utf8'));
  assert.equal(badBytes.id, '../../esc-probe', 'the bad file keeps its original bytes (forensic)');

  const delivered = hive.inbox('god-1');
  assert.equal(delivered.length, 1, 'exactly the good stray reached god');
  assert.match(delivered[0].subject, /^\[stray/);
  assert.match(delivered[0].subject, /legit correction recovered/);
  assert.ok(!delivered.some((m) => m.subject.includes('traversal stray')), 'the bad one was never delivered');

  const log = fs.readFileSync(path.join(home, 'hive', 'log.jsonl'), 'utf8');
  assert.match(log, /"kind":"stray-rejected"/, 'the rejection is loud in the log');
  assert.match(log, /unsafe message id/, 'with the reason');
});
