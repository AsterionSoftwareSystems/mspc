'use strict';

/**
 * t-2159 F12: card/worker lifecycle sync. Archiving (tab close, temp worker done) or
 * deleting an agent used to leave its doing/blocked cards assigned to nobody-running and
 * its unread inbox pending forever, with no sender told. Now both are given back, loudly:
 *  - doing/blocked cards -> todo, unassigned, old assignee in assigneeHistory + a WIP note;
 *  - pending inbox mail from agents/god -> bounced to the sender ('recipient archived'),
 *    moved to inbox/.bounced/ (kept, no longer pending, never bounced twice).
 * Behavioral: a real HiveManager on a temp hive.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

function floor() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2159-f12-'));
  const root = path.join(home, 'hive');
  for (const id of ['michael', 'jim-1', 'kev-1']) fs.mkdirSync(path.join(root, 'agents', id, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify({
    godId: 'michael',
    agents: {
      michael: { id: 'michael', name: 'Michael', cwd: '/', isGod: true },
      'jim-1': { id: 'jim-1', name: 'Jim', cwd: '/' },
      'kev-1': { id: 'kev-1', name: 'Kevin', cwd: '/' }
    }
  }));
  const card = (id, assignee, status, extra = {}) => ({ id, title: id, assignee, status, dependsOn: [], priority: 1, createdAt: '2027-01-01T00:00:00Z', ...extra });
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [
    card('t-1', 'jim-1', 'doing', { notes: 'god: started' }),
    card('t-2', 'jim-1', 'blocked', { humanQA: [{ q: 'D1?', a: 'yes' }], notes: ['old array note'] }),
    card('t-5', 'jim-1', 'blocked', { humanQA: [{ q: 'D2?' }] }),
    card('t-3', 'jim-1', 'done'),
    card('t-4', 'kev-1', 'doing')
  ] }));
  const msg = (id, from, subject) => ({ id, conversation: 'c', in_reply_to: null, from, to: 'jim-1', act: 'request', subject, body: `body of ${id}`, hops: 0, requires_reply: true, needs_human: false, created_at: '2027-01-02T00:00:00Z' });
  const inbox = path.join(root, 'agents', 'jim-1', 'inbox');
  fs.writeFileSync(path.join(inbox, 'm-god.json'), JSON.stringify(msg('m-god', 'michael', 'do the thing')));
  fs.writeFileSync(path.join(inbox, 'm-kev.json'), JSON.stringify(msg('m-kev', 'kev-1', 'review pls')));
  fs.writeFileSync(path.join(inbox, 'm-sys.json'), JSON.stringify(msg('m-sys', 'harness', 'boot note')));
  fs.mkdirSync(path.join(inbox, '.done'));
  fs.writeFileSync(path.join(inbox, '.done', 'old.json'), JSON.stringify(msg('old', 'kev-1', 'handled')));
  return { home, root, hive: new HiveManager(() => home) };
}

const tasksOf = (root) => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(root, 'tasks.json'), 'utf8')).tasks.map((t) => [t.id, t]));
const inboxOf = (root, id) => fs.readdirSync(path.join(root, 'agents', id, 'inbox')).filter((n) => n.endsWith('.json'));
const readInbox = (root, id) => inboxOf(root, id).map((n) => JSON.parse(fs.readFileSync(path.join(root, 'agents', id, 'inbox', n), 'utf8')));

for (const [how, act] of [
  ['archived', (h) => h.setArchived('jim-1', true)],
  ['deleted', (h) => h.removeAgentRecord('jim-1')]
]) {
  test(`${how}: doing/blocked cards go back to todo with history + WIP note; others untouched`, () => {
    const { root, hive } = floor();
    act(hive);
    const t = tasksOf(root);
    for (const [id, from] of [['t-1', 'doing'], ['t-2', 'blocked']]) {
      assert.equal(t[id].status, 'todo', `${id} released`);
      assert.equal(t[id].assignee, null, `${id} unassigned (explicit null clears it through mergeTaskLedger)`);
      assert.equal(t[id].assigneeHistory.length, 1);
      assert.deepEqual({ ...t[id].assigneeHistory[0], releasedAt: 'x' }, { assignee: 'jim-1', releasedAt: 'x', reason: how, fromStatus: from });
      const last = Array.isArray(t[id].notes) ? t[id].notes.at(-1) : t[id].notes.split('\n').at(-1);
      assert.match(last, new RegExp(`^WIP released .*jim-1 was ${how} while this card was ${from}; back to todo`));
      assert.ok(t[id].updatedAt);
    }
    assert.equal(typeof t['t-1'].notes, 'string', 'a STRING notes stays a string');
    assert.match(t['t-1'].notes, /^god: started\nWIP released /, 'existing notes are kept, the WIP line appended');
    assert.deepEqual(t['t-2'].notes.slice(0, 1), ['old array note'], 'an ARRAY notes stays an array (push)');
    assert.deepEqual(t['t-2'].humanQA, [{ q: 'D1?', a: 'yes' }], 'other fields survive');
    // an open human question keeps the card BLOCKED (unassigned, history + note)
    assert.equal(t['t-5'].status, 'blocked', 'unanswered humanQA -> stays blocked');
    assert.equal(t['t-5'].assignee, null);
    assert.equal(t['t-5'].assigneeHistory[0].fromStatus, 'blocked');
    assert.equal(typeof t['t-5'].notes, 'string', 'absent notes -> written as a string');
    assert.match(t['t-5'].notes, /kept blocked \(open human question\)/);
    assert.equal(t['t-3'].status, 'done'); assert.equal(t['t-3'].assignee, 'jim-1', 'done cards keep their assignee');
    assert.equal(t['t-4'].assignee, 'kev-1'); assert.equal(t['t-4'].status, 'doing', "another agent's card is untouched");
  });

  test(`${how}: pending inbox mail is bounced to each agent sender, moved to .bounced, system mail not bounced`, () => {
    const { root, hive } = floor();
    act(hive);
    assert.deepEqual(inboxOf(root, 'jim-1'), [], 'nothing left pending');
    const held = fs.readdirSync(path.join(root, 'agents', 'jim-1', 'inbox', '.bounced')).sort();
    assert.deepEqual(held, ['m-god.json', 'm-kev.json', 'm-sys.json'], 'all kept on disk');
    assert.ok(fs.existsSync(path.join(root, 'agents', 'jim-1', 'inbox', '.done', 'old.json')), '.done is not touched');
    const toGod = readInbox(root, 'michael');
    const toKev = readInbox(root, 'kev-1');
    assert.equal(toGod.length, 1); assert.equal(toKev.length, 1);
    assert.match(toGod[0].subject, new RegExp(`^\\[undelivered — recipient ${how} — "jim-1"`));
    assert.match(toGod[0].subject, /do the thing$/);
    assert.equal(toGod[0].in_reply_to, 'm-god');
    assert.match(toKev[0].body, /body of m-kev/, 'the original body rides along');
    const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
    assert.match(log, /"kind":"cards-released"/);
    assert.match(log, /"kind":"inbox-bounced-on-retire".*"count":2/);
  });
}

test('idempotent: archive, unarchive, archive again bounces nothing twice and adds no second history entry', () => {
  const { root, hive } = floor();
  hive.setArchived('jim-1', true);
  hive.setArchived('jim-1', false);
  hive.setArchived('jim-1', true);
  assert.equal(readInbox(root, 'michael').length, 1);
  assert.equal(readInbox(root, 'kev-1').length, 1);
  assert.equal(tasksOf(root)['t-1'].assigneeHistory.length, 1);
});

test('god is never released', () => {
  const { root, hive } = floor();
  const r = hive.releaseRetiredAgent('michael', 'archived');
  assert.deepEqual(r, { cards: [], bounced: 0 });
  assert.equal(tasksOf(root)['t-1'].status, 'doing');
});
