'use strict';
/* t-674 — the t-673 F1 corner (Kelly's probe agents/kelly-mtyi68ku/t673-f1corner
 * -probe.cjs, measured on c3bbf23): in the T-B archived-recipient branch of
 * routeOnce, appendLog + notifySender fired BEFORE the deliver() attempt, so an
 * archived agent whose agents/<id>/inbox dir no longer existed got a log line
 * saying 'archived-delivery' AND a sender note saying "It is preserved there"
 * while nothing was written — two records contradicting each other, the exact
 * class of lie F1 came to fix. The fix delivers FIRST and records/notifies by
 * outcome: 'archived-delivery' + "preserved" on success, a truthful
 * NOT-delivered bounce on failure. Each test asserts the LOG LINE (the record)
 * and the SENDER-VISIBLE outcome, per the t666 doc §8 standard. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

/** A tmp hive with a god, a sender, and one archived agent whose inbox dir may
 *  be left uncreated (deadDir) to reproduce the corner. */
function makeHive(t, { deadDir = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't674-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hiveRoot = path.join(home, 'hive');
  const agents = {
    god: { id: 'god', name: 'god', provider: 'claude' },
    sender: { id: 'sender', name: 'Sender', provider: 'claude' },
    old: { id: 'old', name: 'Old', provider: 'kimi', archived: true }
  };
  for (const id of Object.keys(agents)) {
    fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'outbox', '.sent'), { recursive: true });
    if (!(deadDir && id === 'old')) fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'inbox', '.done'), { recursive: true });
  }
  fs.writeFileSync(path.join(hiveRoot, 'registry.json'), JSON.stringify({ godId: 'god', agents }));
  const hive = new HiveManager(() => home);
  const logPath = path.join(hiveRoot, 'log.jsonl');
  const logs = () => fs.existsSync(logPath)
    ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const inboxDir = (id) => path.join(hiveRoot, 'agents', id, 'inbox');
  const inboxOf = (id) => fs.existsSync(inboxDir(id)) ? fs.readdirSync(inboxDir(id)).filter((f) => f.endsWith('.json')) : null;
  const mailOf = (id) => (inboxOf(id) ?? []).map((f) => JSON.parse(fs.readFileSync(path.join(inboxDir(id), f), 'utf8')));
  const sentOf = (id) => fs.readdirSync(path.join(hiveRoot, 'agents', id, 'outbox', '.sent'));
  const post = (file, msg, agent = 'sender') =>
    fs.writeFileSync(path.join(hiveRoot, 'agents', agent, 'outbox', file), JSON.stringify(msg));
  hive.post = post;
  return { home, hiveRoot, hive, logs, inboxOf, mailOf, sentOf, post };
}

test('CONTROL — archived agent WITH inbox: record and reality agree (t-673 contract kept)', (t) => {
  const { hive, logs, mailOf } = makeHive(t);
  hive.post('m.json', { to: 'old', act: 'inform', subject: 'come-back note', body: 'read me on return' });
  hive.routeOnce();
  assert.equal(mailOf('old').length, 1, 'note IS in the archived inbox — boot-settle relies on come-back reads (t545b)');
  assert.ok(logs().some((l) => l.kind === 'archived-delivery' && l.to === 'old'), 'archived-delivery logged AFTER the write');
  const senderMail = mailOf('sender');
  assert.ok(senderMail.some((m) => /recipient archived/.test(m.subject) && m.body.includes('read me on return') && m.body.includes('preserved')), 'sender told it IS preserved');
  assert.ok(!logs().some((l) => l.kind === 'delivered-to-nobody'), 'no delivered-to-nobody — a recipient took it');
});

test('CORNER — archived agent with NO inbox dir: the record matches reality', (t) => {
  const { hive, logs, mailOf, sentOf } = makeHive(t, { deadDir: true });
  hive.post('m.json', { to: 'old', act: 'inform', subject: 'come-back note', body: 'read me on return' });
  hive.routeOnce();
  assert.equal(mailOf('old').length, 0, 'nothing was delivered — the dir does not exist');
  assert.ok(!logs().some((l) => l.kind === 'archived-delivery'), 'no archived-delivery line claiming a delivery that did not happen');
  const msgLog = logs().find((l) => l.kind === 'message');
  assert.ok(msgLog && Array.isArray(msgLog.bounced) && msgLog.bounced.includes('old'), 'target recorded as bounced in the message log');
  assert.ok(sentOf('sender').some((f) => f.startsWith('bounced-')), 'sender archive name says bounced-*');
  const senderMail = mailOf('sender');
  const bounce = senderMail.find((m) => /recipient archived/.test(m.subject));
  assert.ok(bounce, 'sender IS told about the archived recipient');
  assert.match(bounce.subject, /undelivered/i, 'the notice reads as a non-delivery');
  assert.ok(bounce.body.includes('was NOT delivered'), 'truthful: NOT delivered');
  assert.ok(!bounce.body.includes('It is preserved there'), 'no false "It is preserved there" claim');
  assert.ok(bounce.body.includes('read me on return'), 'original body rides along');
  assert.equal(senderMail.filter((m) => /recipient archived|delivered to nobody/.test(m.subject)).length, 1, 'exactly ONE notification — no D2a double-notify');
  assert.ok(!logs().some((l) => l.kind === 'delivered-to-nobody'), 'the D2a net stays silent — the bounce already explains it');
});
