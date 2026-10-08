'use strict';

/**
 * t-751 (cuts a and b of Oscar's t-749 diagnosis): Pam, Ryan and Toby archived themselves ~99 s into
 * EVERY launch.
 *  (a) The poison pill: a queued nudge whose write died with its Codex counted that failure in the
 *      drain's in-memory map, so each launch started again at 0, MAX_SEND_ATTEMPTS was never reached,
 *      and the same persisted message killed the same agent on the next launch. The count now lives on
 *      the queued message (persisted with the queue), so the third failed write drops it.
 *  (b) A PTY that exits on its own within FAILED_START_MS of its spawn is a failed start, not a closed
 *      tab: it is left DISCONNECTED with the cause on its card, not archived after the grace.
 *
 * NOT PROVEN here: a real Codex dying under a real write, a real relaunch, or the card's pixels
 * (t-699: no real app). Those are pinned at the seams below.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const Q = loadTs('src/main/quitGuard.ts');
const F = loadTs('src/renderer/src/store/queueFailures.ts');
const D = loadTs('src/renderer/src/hooks/degraded.ts');
const SV = loadTs('src/shared/submitVerify.ts');

function guard(live = new Set()) {
  const timers = [];
  const g = Q.createQuitGuard((fn) => timers.push(fn));
  const calls = [];
  const act = {
    archive: (a) => calls.push(['archive', a]),
    disconnect: (a) => calls.push(['disconnect', a]),
    isLive: (a) => live.has(a),
    failedStart: (a, ms) => calls.push(['failedStart', a, ms])
  };
  return { g, act, calls, live, fire: () => timers.splice(0).forEach((fn) => fn()) };
}

// ---- (b) a failed start is not archived ----

test('(b) a natural exit 99 s after the spawn, app alive: failed start, NOT archived', () => {
  const f = guard();
  f.g.onNaturalExit('pam', f.act, 99_000);
  f.fire();
  assert.deepEqual(f.calls, [['failedStart', 'pam', 99_000]]);
});

test('(b) an exit after FAILED_START_MS is a closed tab: archived as before', () => {
  const f = guard();
  f.g.onNaturalExit('pam', f.act, Q.FAILED_START_MS);
  f.fire();
  assert.deepEqual(f.calls, [['archive', 'pam']]);
});

test('(b) an exit whose spawn time is unknown is archived as before', () => {
  const f = guard();
  f.g.onNaturalExit('pam', f.act, undefined);
  f.fire();
  assert.deepEqual(f.calls, [['archive', 'pam']]);
});

test('(b) an early exit while the app closes is disconnected, not reported as a failed start (t-554 wins)', () => {
  const f = guard();
  f.g.onNaturalExit('pam', f.act, 5_000);
  f.g.markClosing();
  f.fire();
  assert.deepEqual(f.calls, [['disconnect', 'pam']]);
});

test('(b) an early exit respawned within the grace is left alone (t-554b wins)', () => {
  const f = guard();
  f.g.onNaturalExit('pam', f.act, 5_000);
  f.live.add('pam');
  f.fire();
  assert.deepEqual(f.calls, []);
});

test('(b) the failed-start window: under five minutes, finite, non-negative', () => {
  assert.equal(Q.FAILED_START_MS, 5 * 60_000);
  assert.equal(Q.isFailedStart(0), true);
  assert.equal(Q.isFailedStart(Q.FAILED_START_MS - 1), true);
  for (const v of [Q.FAILED_START_MS, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) assert.equal(Q.isFailedStart(v), false, String(v));
});

test('(b) main measures the PTY age and marks a failed start DISCONNECTED with its cause (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /ptyToAgent\.set\(opts\.id, opts\.hive\.id\);[\s\S]{0,600}?closingTime\.settleAgent\(opts\.hive\.id\)[^\n]*\n\s*ptySpawnedAt\.set\(opts\.id, Date\.now\(\)\);/);
  assert.match(idx, /const spawnedAt = ptySpawnedAt\.get\(id\);\s*ptySpawnedAt\.delete\(id\);/);
  assert.match(idx, /\}, spawnedAt === undefined \? undefined : Date\.now\(\) - spawnedAt\);/);
  const fs0 = idx.slice(idx.indexOf('failedStart: (a, ageMs) =>'));
  const body = fs0.slice(0, fs0.indexOf('}, spawnedAt'));
  assert.match(body, /hive\.markDisconnected\(\[a\]\)/);
  // t-2016: the card composes the base text with the death details (exit code +
  // last output lines) instead of one mainT call — the composition is pinned in
  // t2016-failed-start-output.test.cjs; here we only pin that the base text and
  // the failed-start markDegraded both survived.
  assert.match(body, /const base = mainT\('mainUi\.failedStart', \{ name, seconds: Math\.round\(ageMs \/ 1000\) \}\)/);
  assert.match(body, /hive\.markDegraded\(\{ agentId: a, name, reason: 'failed-start', message: parts\.join\('\\n'\) \}\)/);
  assert.doesNotMatch(body, /setArchived/);
});

test('(b) a respawn clears the failed-start badge, and only that kind (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /ptySpawnedAt\.set\(opts\.id, Date\.now\(\)\);(?: \/\/[^\n]*)?\s*try \{ if \(hive\.clearFailedStart\(opts\.hive\.id\)\) liveWebContents\(\)\?\.send\('hive:degraded', \{ agentId: opts\.hive\.id, cleared: true \}\); \}/);
  const hive = code('src/main/hive.ts');
  assert.match(hive, /clearFailedStart\(agentId: string\): boolean \{\s*if \(this\.degraded\.get\(agentId\)\?\.reason !== 'failed-start'\) return false;\s*this\.degraded\.delete\(agentId\);\s*return true;/);
});

test('(b) a cleared payload takes the badge off the card; a malformed one still does nothing', () => {
  assert.deepEqual(D.degradedFromPayload({ agentId: 'pam', cleared: true }), { agentId: 'pam', degraded: undefined });
  for (const bad of [{ cleared: true }, { agentId: '', cleared: true }, { agentId: 'pam', cleared: 'yes' }]) {
    assert.equal(D.degradedFromPayload(bad), undefined, JSON.stringify(bad));
  }
});

test('(b) the failed-start text exists in every locale and names the agent and the seconds', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${loc}.json`), 'utf8'));
    assert.match(j.mainUi.failedStart, /\{\{name\}\}[\s\S]*\{\{seconds\}\}/, loc);
  }
});

// ---- (a) the poison pill: the failure count survives the launch ----

const msg = (id, extra = {}) => ({ id, text: 'You have new hive inbox message(s)', ts: 1, ...extra });
const relaunch = (q) => JSON.parse(JSON.stringify(q)); // what persistQueues + the next launch's load do

test('(a) a failed write is counted ON the message, and survives a relaunch', () => {
  const r = F.withWriteFailure([msg('q-2')], 'q-2', 3);
  assert.equal(r.dropped, false);
  assert.equal(relaunch(r.queue)[0].failedWrites, 1);
});

test('(a) the same message failing once per launch is dropped on the third launch', () => {
  let q = [msg('q-2'), msg('q-46', { text: '/compact' })];
  const seen = [];
  for (let launch = 1; launch <= 3; launch++) {
    q = relaunch(q); // each death restarts the app: nothing in memory survives, only the queue
    const r = F.withWriteFailure(q, 'q-2', 3);
    seen.push([r.attempts, r.dropped]);
    q = r.queue;
  }
  assert.deepEqual(seen, [[1, false], [2, false], [3, true]]);
});

test('(a) dropping the poisoned head frees what was queued behind it', () => {
  const r = F.withWriteFailure([msg('q-2', { failedWrites: 2 }), msg('q-46', { text: '/compact' })], 'q-2', 3);
  assert.deepEqual(r.queue.map((m) => m.id), ['q-46']);
});

test('(a) a failure counts only against its own message', () => {
  const r = F.withWriteFailure([msg('q-2'), msg('q-46')], 'q-2', 3);
  assert.equal(r.queue[1].failedWrites, undefined);
});

test('(a) a message no longer queued is not counted or invented', () => {
  const q = [msg('q-46')];
  assert.deepEqual(F.withWriteFailure(q, 'gone', 3), { queue: q, attempts: 0, dropped: false });
});

test('(a) the drain counts through the persisted store action, not session memory (pin)', () => {
  const hook = code('src/renderer/src/hooks/useHive.ts');
  assert.doesNotMatch(hook, /sendFailures/);
  assert.match(hook, /const \{ attempts, dropped \} = useStore\.getState\(\)\.recordQueuedWriteFailure\(srcId, next\.id, MAX_SEND_ATTEMPTS\);/);
  const store = code('src/renderer/src/store/store.ts');
  const act = store.slice(store.indexOf('recordQueuedWriteFailure: (agentId, messageId, max) =>'));
  assert.match(act.slice(0, act.indexOf('releaseQueuedMessage')), /withWriteFailure\(current, messageId, max\)[\s\S]*persistQueues\(messageQueues\)/);
});

test('(a) a failed write is logged, so a nudge with no deliver is no longer silent', () => {
  const ev = SV.sanitizeDeliveryLog({ kind: 'deliver-failed', agentId: 'pam-mthquy9g', messageId: 'q-1789768375409-2', attempts: 3, dropped: true }, 'renderer');
  assert.deepEqual(ev, { kind: 'deliver-failed', path: 'renderer', agentId: 'pam-mthquy9g', messageId: 'q-1789768375409-2', attempts: 3, dropped: true });
  const bad = SV.sanitizeDeliveryLog({ kind: 'deliver-failed', agentId: 'pam', attempts: 0, dropped: 'y' }, 'renderer');
  assert.deepEqual(bad, { kind: 'deliver-failed', path: 'renderer', agentId: 'pam' });
});

// ---- (a) Oscar's criterion (t-749 addendum): the PTY dies BETWEEN the text and the Enter ----
// The real Codex death reproduces in only 8/16 launches, so (a) is tested by simulating it on the real
// delivery path (typeAndSubmit + deliverVerified), not by watching real agents across a launch.

const QD = loadTs('src/renderer/src/hooks/queueDelivery.ts');

/** One launch's delivery of the queue head: the text is written, then the PTY dies and the Enter fails. */
async function launchDiesMidWrite(queue) {
  const writes = [];
  const io = {
    write: (d) => { writes.push(d); return d === '\r' ? { ok: false, error: 'pty exited' } : { ok: true }; },
    sleep: async () => {}
  };
  let acknowledged = false;
  const head = queue[0];
  const verdict = await QD.deliverVerified(() => SV.typeAndSubmit(io, head.text, { enterGapMs: 0 }), () => { acknowledged = true; });
  return { writes, verdict, acknowledged, head };
}

test('(a) PTY death between text and Enter: not acknowledged, not re-queued identical, count survives the death, dropped on the third launch', async () => {
  const original = msg('q-1789768375409-2');
  let q = [original, msg('q-1789770688472-46', { text: '/compact' })];
  const perLaunch = [];
  for (let launch = 1; launch <= 3; launch++) {
    q = relaunch(q); // the agent died and the app restarted: only the persisted queue survives
    const d = await launchDiesMidWrite(q);
    assert.deepEqual(d.writes, [original.text, '\r'], `launch ${launch}: the text went in, then the Enter was attempted`);
    assert.equal(d.verdict, 'failed', `launch ${launch}`);
    assert.equal(d.acknowledged, false, `launch ${launch}`);
    const r = F.withWriteFailure(q, d.head.id, 3); // the drain's 'failed' branch (pinned above)
    q = r.queue;
    perLaunch.push({ attempts: r.attempts, dropped: r.dropped, headIsIdentical: JSON.stringify(q[0]) === JSON.stringify(original) });
  }
  assert.deepEqual(perLaunch, [
    { attempts: 1, dropped: false, headIsIdentical: false },
    { attempts: 2, dropped: false, headIsIdentical: false },
    { attempts: 3, dropped: true, headIsIdentical: false }
  ]);
  assert.deepEqual(q.map((m) => m.id), ['q-1789770688472-46']);
});
