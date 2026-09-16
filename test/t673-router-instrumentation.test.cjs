'use strict';
/* t-673 — router instrumentation: the six t-666/t-666turning detectors, each
 * reproduced against a tmp hive with the real HiveManager (load-ts), following
 * the doc's standard: research/munder-difflin/t666-message-bus-delivery.md §8.
 * Every test asserts the LOG LINE (the record) and the SENDER-VISIBLE outcome
 * (the bounce), not just the side effect. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

/** A tmp hive with a god, two live agents, and one archived agent. */
function makeHive(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't673-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hiveRoot = path.join(home, 'hive');
  const agents = {
    god: { id: 'god', name: 'god', provider: 'claude' },
    sender: { id: 'sender', name: 'Sender', provider: 'claude' },
    other: { id: 'other', name: 'Other', provider: 'kimi' },
    old: { id: 'old', name: 'Old', provider: 'kimi', archived: true }
  };
  for (const id of Object.keys(agents)) {
    fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'outbox', '.sent'), { recursive: true });
    fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'inbox', '.done'), { recursive: true });
  }
  fs.writeFileSync(path.join(hiveRoot, 'registry.json'), JSON.stringify({ godId: 'god', agents }));
  const hive = new HiveManager(() => home);
  const logPath = path.join(hiveRoot, 'log.jsonl');
  const logs = () => fs.existsSync(logPath)
    ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const inboxOf = (id) => fs.readdirSync(path.join(hiveRoot, 'agents', id, 'inbox')).filter((f) => f.endsWith('.json'));
  const sentOf = (id) => fs.readdirSync(path.join(hiveRoot, 'agents', id, 'outbox', '.sent'));
  const post = (file, msg, agent = 'sender') =>
    fs.writeFileSync(path.join(hiveRoot, 'agents', agent, 'outbox', file), JSON.stringify(msg));
  hive.post = post; // convenience alias for the tests below
  return { home, hiveRoot, hive, logs, inboxOf, sentOf, post };
}

test('D1 stray: a message loose in agents/ is logged, bounced to god, quarantined — not ignored', (t) => {
  const { hiveRoot, hive, logs, inboxOf } = makeHive(t);
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'loose-t673.json'), JSON.stringify({
    to: 'god', act: 'inform', subject: 'stray probe', body: 'lost in the agents dir'
  }));
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'stray' && l.file === 'loose-t673.json'), 'stray log line');
  const bounce = inboxOf('god').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'god', 'inbox', f), 'utf8')));
  assert.ok(bounce.some((m) => /stray/.test(m.subject) && m.body.includes('lost in the agents dir')), 'bounce to god carries the body');
  assert.ok(fs.existsSync(path.join(hiveRoot, 'agents', '.stray', 'loose-t673.json')), 'quarantined under agents/.stray/, not deleted');
  assert.ok(!fs.existsSync(path.join(hiveRoot, 'agents', 'loose-t673.json')), 'removed from agents/ top level');
});

test('D4 malformed outbox file: quarantine log + bad-* name (was: zero record)', (t) => {
  const { hiveRoot, hive, logs, sentOf } = makeHive(t);
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'sender', 'outbox', 'garbage.json'), '{ not json');
  hive.routeOnce();
  assert.ok(sentOf('sender').includes('bad-garbage.json'), 'renamed bad-*');
  const q = logs().find((l) => l.kind === 'quarantine');
  assert.ok(q && q.file === 'garbage.json' && /JSON|Unexpected|token/i.test(q.error), 'quarantine logged WITH the error bound');
});

test('D4c transient failure retries ONLY when nobody was delivered to (no duplicate mail)', (t) => {
  const { hiveRoot, hive, logs, inboxOf } = makeHive(t);
  hive.post('m1.json', { to: 'other', act: 'inform', subject: 'retry me', body: 'transient hiccup incoming' });
  const orig = hive.deliver.bind(hive);
  let attempts = 0;
  hive.deliver = (m, to) => {
    attempts++;
    if (attempts === 1) { const e = new Error('pretend EMFILE'); e.code = 'EMFILE'; throw e; }
    return orig(m, to);
  };
  hive.routeOnce();
  const delivered = inboxOf('other').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'other', 'inbox', f), 'utf8')));
  assert.equal(delivered.filter((m) => m.subject === 'retry me').length, 1, 'exactly one copy delivered');
  assert.equal(attempts, 2, 'deliver attempted twice (original + retry)');
  assert.ok(logs().some((l) => l.kind === 'route-retry-ok'), 'retry success logged');
  assert.ok(!logs().some((l) => l.kind === 'quarantine'), 'no quarantine on a successful retry');
});

test('D4 non-transient failure: quarantine + sender learns in one turn, nothing delivered', (t) => {
  const { hiveRoot, hive, logs, inboxOf, sentOf } = makeHive(t);
  hive.post('m2.json', { to: 'other', act: 'inform', subject: 'doomed', body: 'boom incoming' });
  const orig2 = hive.deliver.bind(hive);
  hive.deliver = (m, to) => { if (to === 'other') throw new Error('boom'); return orig2(m, to); };
  hive.routeOnce();
  assert.equal(inboxOf('other').length, 0, 'nothing delivered');
  assert.ok(sentOf('sender').includes('bad-m2.json'), 'quarantined bad-*');
  assert.ok(logs().some((l) => l.kind === 'quarantine' && /boom/.test(l.error)), 'quarantine logged with reason');
  const senderMail = inboxOf('sender').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'sender', 'inbox', f), 'utf8')));
  assert.ok(senderMail.some((m) => /quarantined/.test(m.subject) && m.body.includes('boom incoming')), 'sender bounced with the original body');
});

test('D2a hop-cap: sender is told (was: clean .sent name, drop log only)', (t) => {
  const { hiveRoot, hive, logs, inboxOf } = makeHive(t);
  hive.post('loop.json', { to: 'other', act: 'inform', subject: 'runaway', body: 'too many hops', hops: 99 });
  hive.routeOnce();
  const senderMail = inboxOf('sender').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'sender', 'inbox', f), 'utf8')));
  assert.ok(senderMail.some((m) => /hop-cap/.test(m.subject)), 'sender notified about the hop-cap drop');
  assert.ok(logs().some((l) => l.kind === 'drop' && l.reason === 'hop-cap'), 'drop still logged');
  assert.equal(inboxOf('other').length, 0, 'victim never got it');
});

test('D2a does not fire on designed empty targets: god→"human" self-filters to [] and is observer-served (t-673 F2, Kelly gate)', (t) => {
  const { hive, logs, inboxOf } = makeHive(t);
  hive.post('unstick.json', { to: 'human', act: 'request', subject: 'UNSTICK pam', body: 'observer path' }, 'god');
  hive.routeOnce();
  assert.ok(!logs().some((l) => l.kind === 'delivered-to-nobody'), 'no delivered-to-nobody on the designed-empty route');
  assert.equal(inboxOf('god').length, 0, 'god gets no bounce-to-self about it');
});

/* t-673 F3 (Kelly gate): the D4c guard must count TERMINAL-HANDOFF deliveries.
 * Without the increment, a broadcast that hands off to a hookless/proxy target
 * and then fails a later target retries — and the handoff target receives the
 * SAME work order twice (an IPC emission has no ${msg.id}.json overwrite
 * protection). Reachable via broadcast-from-god. */
test('F3: handoff delivery counts for the guard — retry suppressed, exactly one work order', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't673-f3-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hiveRoot = path.join(home, 'hive');
  const agents = {
    god: { id: 'god', name: 'god', provider: 'claude' },
    hookless: { id: 'hookless', name: 'Hookless', provider: 'custom' },
    victim: { id: 'victim', name: 'Victim', provider: 'claude' }
  };
  for (const id of Object.keys(agents)) {
    fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'outbox', '.sent'), { recursive: true });
    fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'inbox', '.done'), { recursive: true });
  }
  fs.writeFileSync(path.join(hiveRoot, 'registry.json'), JSON.stringify({ godId: 'god', agents }));
  const handoffs = [];
  const hive = new HiveManager(() => home, (channel, payload) => {
    if (channel === 'hive:terminalHandoff') handoffs.push(payload.id);
    return true; // renderer accepted the work order
  });
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'god', 'outbox', 'bc.json'), JSON.stringify({
    to: 'broadcast', act: 'inform', subject: 'F3 probe', body: 'handoff then failure'
  }));
  const orig = hive.deliver.bind(hive);
  let victimAttempts = 0;
  hive.deliver = (m, to) => {
    if (to === 'victim') { victimAttempts++; if (victimAttempts === 1) { const e = new Error('pretend EMFILE'); e.code = 'EMFILE'; throw e; } }
    return orig(m, to);
  };
  hive.routeOnce();
  assert.equal(handoffs.length, 1, `exactly ONE work order handed off, got ${handoffs.length} — a retry would duplicate the IPC emission`);
  const logPath = path.join(hiveRoot, 'log.jsonl');
  const ql = fs.readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.kind === 'quarantine');
  assert.ok(ql && ql.delivered === true, 'quarantine records delivered:true — a handoff DID happen');
  assert.ok(!fs.existsSync(path.join(hiveRoot, 'agents', 'victim', 'inbox')) || fs.readdirSync(path.join(hiveRoot, 'agents', 'victim', 'inbox')).filter((f) => f.endsWith('.json')).length === 0, 'victim got nothing on the failed attempt');
});

test('T-B archived recipient: note delivered for come-back AND sender told (t-673 F1, Kelly gate)', (t) => {
  const { hiveRoot, hive, logs, inboxOf } = makeHive(t);
  hive.post('toOld.json', { to: 'old', act: 'inform', subject: 'hello ghost', body: 'anyone there?' });
  hive.routeOnce();
  const oldMail = inboxOf('old').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'old', 'inbox', f), 'utf8')));
  assert.equal(oldMail.length, 1, 'note IS in the archived inbox — boot-settle relies on come-back reads (t545b)');
  assert.ok(logs().some((l) => l.kind === 'archived-delivery' && l.to === 'old'), 'archived-delivery logged');
  const senderMail = inboxOf('sender').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'sender', 'inbox', f), 'utf8')));
  assert.ok(senderMail.some((m) => /recipient archived/.test(m.subject) && m.body.includes('anyone there?')), 'sender still told — nothing silent');
});

test('D3a collective alias: to:"all" fans out as broadcast', (t) => {
  const { hive, logs, inboxOf } = makeHive(t);
  hive.post('all.json', { to: 'all', act: 'inform', subject: 'floor-wide', body: 'everyone should get this' });
  hive.routeOnce();
  assert.equal(inboxOf('other').length, 1, 'live non-sender agent received it');
  assert.ok(logs().some((l) => l.kind === 'message' && l.to === 'broadcast'), 'routed as broadcast');
});

test('T-A poisoned cursor: detected, logged, reset to null (self-heal)', (t) => {
  const { hiveRoot, hive, logs } = makeHive(t);
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'other', 'cursor.json'), JSON.stringify({ lastProcessed: 'god-broadcast-selftest-ban' }));
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'cursor-poisoned' && l.agentId === 'other'), 'cursor-poisoned logged');
  const after = JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'other', 'cursor.json'), 'utf8'));
  assert.equal(after.lastProcessed, null, 'cursor reset');
});

test('T2-D shown-unhandled: a message at/below the cursor is logged once', (t) => {
  const { hiveRoot, hive, logs } = makeHive(t);
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'god', 'cursor.json'), JSON.stringify({ lastProcessed: '2026-09-16T12-00-00.000Z-z' }));
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'god', 'inbox', '2026-09-16T10-00-00.000Z-old.json'), JSON.stringify({
    id: '2026-09-16T10-00-00.000Z-old', from: 'sender', to: 'god', act: 'inform', subject: 'shown then abandoned'
  }));
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'shown-unhandled' && l.file === '2026-09-16T10-00-00.000Z-old.json'), 'shown-unhandled logged');
});

test('D2b inbox-stale: age of the oldest unprocessed file, in minutes, in the log', (t) => {
  const { hiveRoot, hive, logs } = makeHive(t);
  hive.inboxStaleMs = 0; // shrink the window so anything qualifies
  const stale = path.join(hiveRoot, 'agents', 'other', 'inbox', '2026-09-12T10-00-00.000Z-ancient.json');
  fs.writeFileSync(stale, JSON.stringify({ id: '2026-09-12T10-00-00.000Z-ancient', from: 'sender', to: 'other', act: 'inform', subject: 'four days old' }));
  fs.utimesSync(stale, new Date('2026-09-12T10:00:00Z'), new Date('2026-09-12T10:00:00Z'));
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'inbox-stale' && l.agentId === 'other' && l.ageMin >= 1000), 'staleness logged with age');
});

test('router heartbeat: a tick line exists even when nothing routed', (t) => {
  const { hive, logs } = makeHive(t);
  hive.routerHeartbeatMs = 0;
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'router-tick'), 'router-tick logged');
});

test('no regression: unknown recipient still bounces to god loudly', (t) => {
  const { hiveRoot, hive, logs, inboxOf } = makeHive(t);
  hive.post('ghost.json', { to: 'nobody', act: 'inform', subject: 'to a ghost', body: 'is anyone home?' });
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'drop' && l.reason === 'no-inbox'), 'no-inbox drop logged');
  const godMail = inboxOf('god').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'god', 'inbox', f), 'utf8')));
  assert.ok(godMail.some((m) => /no agent "nobody"/.test(m.subject)), 'bounce to god preserved');
});

/* t-673 ruling pins (angela, conv-a673): ONE owner for routeProgress, and the
 * record must not depend on its leftover value. Both tests go RED if someone
 * deletes routeMessage's top reset (B would read A's stale delivered=1 and the
 * retry/record silently change) — the exact failure god's t-668 finding named. */
test('PIN one-owner: A delivers, then B transient-fails — B retries and recovers', (t) => {
  const { hiveRoot, hive, logs, inboxOf } = makeHive(t);
  hive.post('a-deliver.json', { to: 'other', act: 'inform', subject: 'A', body: 'delivers fine' });
  hive.post('b-fail.json', { to: 'other', act: 'inform', subject: 'B', body: 'first attempt dies' });
  const orig = hive.deliver.bind(hive);
  let bAttempts = 0;
  hive.deliver = (m, to) => {
    if (m.subject === 'B') { bAttempts++; if (bAttempts === 1) { const e = new Error('pretend EMFILE'); e.code = 'EMFILE'; throw e; } }
    return orig(m, to);
  };
  hive.routeOnce();
  const got = inboxOf('other').map((f) => JSON.parse(fs.readFileSync(path.join(hiveRoot, 'agents', 'other', 'inbox', f), 'utf8')));
  assert.ok(got.some((m) => m.subject === 'A'), 'A delivered');
  assert.equal(got.filter((m) => m.subject === 'B').length, 1, 'B delivered exactly once (via retry)');
  assert.ok(logs().some((l) => l.kind === 'route-retry-ok'), 'B was retried, not quarantined');
});

test('PIN record honesty: A delivers, then C is unparseable — the quarantine record says delivered:false', (t) => {
  const { hiveRoot, hive, logs } = makeHive(t);
  hive.post('a-deliver.json', { to: 'other', act: 'inform', subject: 'A', body: 'delivers fine' });
  fs.writeFileSync(path.join(hiveRoot, 'agents', 'sender', 'outbox', 'c-bad.json'), '{ not json');
  hive.routeOnce();
  const q = logs().find((l) => l.kind === 'quarantine' && l.file === 'c-bad.json');
  assert.ok(q, 'quarantine logged for the unparseable file');
  assert.equal(q.delivered, false, 'nothing was delivered for C — the record must not inherit A');
});
