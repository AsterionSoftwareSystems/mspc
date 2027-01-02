'use strict';

/**
 * t-2159 F10b — scanInboxes already skips archived agents (T-B); it never skipped a
 * PAUSED (onHold) one. Jim's assessment found the router's per-tick cost dominated by
 * exactly these inbox stats for paused agents (angela 33 files: 34 ms; toby 19; pam 32),
 * every 1.5 s -- pure cost, since a paused agent is 1:1 with the human and not draining
 * mail on its own cadence, so its inbox cannot go stale in any way this scan would act on.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

function makeHive(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2159-f10b-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hiveRoot = path.join(home, 'hive');
  const agents = {
    god: { id: 'god', name: 'god', provider: 'claude' },
    sender: { id: 'sender', name: 'Sender', provider: 'claude' },
    held: { id: 'held', name: 'Held', provider: 'claude', onHold: true }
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
  return { home, hiveRoot, hive, logs };
}

test('t2159 F10b: a PAUSED agent\'s ancient inbox file is never flagged inbox-stale', (t) => {
  const { hiveRoot, hive, logs } = makeHive(t);
  hive.inboxStaleMs = 0; // shrink the window so anything qualifies, same as t673's D2b case
  const stale = path.join(hiveRoot, 'agents', 'held', 'inbox', '2026-09-12T10-00-00.000Z-ancient.json');
  fs.writeFileSync(stale, JSON.stringify({ id: '2026-09-12T10-00-00.000Z-ancient', from: 'sender', to: 'held', act: 'inform', subject: 'four days old' }));
  fs.utimesSync(stale, new Date('2026-09-12T10:00:00Z'), new Date('2026-09-12T10:00:00Z'));
  hive.routeOnce();
  assert.equal(logs().some((l) => l.kind === 'inbox-stale' && l.agentId === 'held'), false,
    'a paused agent is 1:1 with the human, not draining on its own cadence -- nothing to flag');
});

test('t2159 F10b: a LIVE (not paused) agent in the same hive is still checked as before', (t) => {
  const { hiveRoot, hive, logs } = makeHive(t);
  hive.inboxStaleMs = 0;
  const stale = path.join(hiveRoot, 'agents', 'sender', 'inbox', '2026-09-12T10-00-00.000Z-ancient.json');
  fs.writeFileSync(stale, JSON.stringify({ id: '2026-09-12T10-00-00.000Z-ancient', from: 'god', to: 'sender', act: 'inform', subject: 'four days old' }));
  fs.utimesSync(stale, new Date('2026-09-12T10:00:00Z'), new Date('2026-09-12T10:00:00Z'));
  hive.routeOnce();
  assert.ok(logs().some((l) => l.kind === 'inbox-stale' && l.agentId === 'sender'),
    'staleness detection for everyone else is unchanged');
});

// index.ts cannot be imported under node:test (it pulls in electron) -- pinned against the
// source, same convention as t562r's "index.ts wires the watch" case.
test('t2159 F10b: runWorkerWakeBeat reads the mtime-cached tasksShared(), not a fresh tasks() parse every beat', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const at = idx.indexOf('function runWorkerWakeBeat(): void {');
  assert.ok(at > 0, 'runWorkerWakeBeat is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\nfunction ', at + 10));
  assert.match(body, /hive\.tasksShared\(\)/, 'the read-only assignedDoing pass must use the cached reader');
  assert.doesNotMatch(body, /hive\.tasks\(\)/, 'must not fall back to a fresh parse every 15 s beat');
});
