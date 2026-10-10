'use strict';

/**
 * t-524 (Nicolás: "que nunca más una Pam quede ociosa por una orden vieja"): a
 * closing time can never outlive itself. Stage 0 §(c) found that its "do NOT
 * start new work" order lives on in agents' transcripts, that cancel() told only
 * god, and that a completed closing time just closed the app, so resumed agents
 * kept refusing work.
 *
 * ClosingTimeController is driven with a fake hive (a real temp folder for the
 * marker, a fake registry, captured sends) and a fake control. A "next run of the
 * app" is a new controller over the same hive folder.
 *
 * NOT PROVEN: a real agent reading the note and resuming work (that is its own
 * behaviour, not the app's); the startup call through a real Electron main
 * (pinned in the source).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const CT = loadTs('src/main/closingTime.ts');

function floor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t524-ct-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const agents = { god: { isGod: true, name: 'Michael' }, pam: { name: 'Pam' }, jim: { name: 'Jim' }, old: { name: 'Old', archived: true } };
  const hive = {
    root: () => dir,
    registry: () => ({ godId: 'god', agents }),
    send: (m, from) => { sent.push({ ...m, from }); return m; }
  };
  // t-2023: the fake stands in for ControlRegistry, and closing time now ASKS it whether an
  // agent can answer at all (ackExcuse). A fake that omits `snapshot` is a fake that lies about
  // the interface, so it gains the real method's shape — reachable by default here.
  // t-2023: a QUEUE-BACKED fake, not no-ops. closingTime now revokes only its OWN steer notes
  // (peekSteers -> clearSteers -> re-steer the survivors), and a fake whose steer() forgets, and
  // whose peekSteers() does not exist, can show that neither working nor broken. It stands in for
  // ControlRegistry, so it behaves like one.
  const steerQ = new Map();
  const control = {
    steer: (id, text) => { void text; if (!steerQ.has(id)) steerQ.set(id, []); steerQ.get(id).push(text); },
    peekSteers: (id) => [...(steerQ.get(id) ?? [])],
    clearSteers: (id) => { steerQ.delete(id); },
    snapshot: () => ({ paused: false, halted: false, autoDeliveryPaused: false, autoDeliveryPause: null, gatedTools: [], pendingSteers: 0 })
  };
  const run = () => new CT.ClosingTimeController(hive, () => ['god', 'pam', 'jim'], () => null, () => {}, control);
  const marker = () => JSON.parse(fs.readFileSync(path.join(dir, CT.CLOSING_MARKER), 'utf8'));
  const writeMarker = (m) => fs.writeFileSync(path.join(dir, CT.CLOSING_MARKER), JSON.stringify(m));
  return { ct: run(), run, sent, marker, writeMarker };
}

test('start() records the closing time in the hive; cancel() tells EVERY recipient, not only god, and ends it', (t) => {
  const f = floor(t);
  assert.equal(f.ct.start().ok, true);
  assert.deepEqual(f.marker().recipients.sort(), ['god', 'jim', 'pam']);
  assert.equal(f.marker().state, 'active');
  f.sent.length = 0;
  f.ct.cancel();
  const cancelled = f.sent.filter((m) => m.subject === 'CLOSING TIME CANCELLED').map((m) => m.to).sort();
  assert.deepEqual(cancelled, ['god', 'jim', 'pam'], 'the workers that got the steer are told directly');
  assert.equal(f.marker().state, 'ended');
  assert.equal(f.marker().reason, 'cancelled');
});

test('after a crash (closing time still active), the next start tells each recipient still on the floor ONCE that it is a new shift', (t) => {
  const f = floor(t);
  f.writeMarker({ startedAt: '2026-09-12T10:00:00Z', recipients: ['god', 'pam', 'jim', 'old', 'gone'], state: 'active' });
  const told = f.run().settleAfterRestart();
  assert.deepEqual(told.sort(), ['god', 'jim', 'old', 'pam'], 't-545 fix: only an unknown recipient is skipped; an archived one reads the note when restored');
  assert.ok(f.sent.every((m) => m.subject === CT.NEW_SHIFT_SUBJECT && m.from === 'human'));
  assert.equal(f.marker().reason, 'restart');
  assert.ok(f.marker().notifiedAt);
  assert.deepEqual(f.run().settleAfterRestart(), [], 'idempotent: another start sends nothing');
  assert.equal(f.sent.length, 4);
});

test('after a COMPLETED closing time the next start announces the new shift', async (t) => {
  const f = floor(t);
  f.ct.start();
  f.ct.onRouted({ from: 'pam', subject: 'CLOSING-TIME-ACK' }, ['god']);
  f.ct.onRouted({ from: 'jim', subject: 'closing time ack' }, ['god']);
  f.ct.onRouted({ from: 'god', subject: 'CLOSING-TIME-COMPLETE' }, ['human']);
  assert.equal(f.marker().state, 'ended');
  assert.equal(f.marker().reason, 'complete');
  await new Promise((r) => setTimeout(r, 2700)); // the run's own teardown grace (TEARDOWN_GRACE_MS)
  f.sent.length = 0;
  assert.deepEqual(f.run().settleAfterRestart().sort(), ['god', 'jim', 'pam']);
  assert.ok(f.sent.every((m) => m.subject === CT.NEW_SHIFT_SUBJECT));
});

test('after a CANCEL the next start stays quiet (cancel already told everyone) but settles the marker', (t) => {
  const f = floor(t);
  f.ct.start();
  f.ct.cancel();
  f.sent.length = 0;
  assert.deepEqual(f.run().settleAfterRestart(), []);
  assert.deepEqual(f.sent, [], 'no second message after a cancel');
  assert.ok(f.marker().notifiedAt);
});

test('no marker: nothing happens; a closing time ACTIVE in this very run is never settled', (t) => {
  const f = floor(t);
  assert.deepEqual(f.ct.settleAfterRestart(), []);
  assert.deepEqual(f.sent, []);
  f.ct.start();
  f.sent.length = 0;
  assert.deepEqual(f.ct.settleAfterRestart(), [], 'the live run never announces its own closing time as over');
  f.ct.cancel();
});

test('main calls settleAfterRestart once at startup, right after the orphan sweep', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /disconnectOrphanedAgents\(\);[^\n]*\n\s*try \{ const told = closingTime\.settleAfterRestart\(\);/);
  assert.equal(idx.split('closingTime.settleAfterRestart()').length - 1, 1);
});
