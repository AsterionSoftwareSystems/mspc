'use strict';

/**
 * t-524 stage 3 fix (Kelly's blocker on 44671d5). Two holes defeated "never again an
 * idle agent from an old order":
 *   1. The recipients were god + the LIVE workers, but god's brief orders a
 *      BROADCAST, which reaches the whole active registry (selectBroadcastTargets),
 *      live or not. A registered agent that was offline at closing time got the
 *      order and never the cancel or the new-shift note.
 *   2. A send that THREW was swallowed and notifiedAt was still written, so that
 *      recipient was dropped for good. Delivery is now per recipient
 *      (marker.notified): a failed send stays pending and the next start retries
 *      it; notifiedAt is written only when every recipient still on the floor has
 *      been told. Delivery is at-least-once (a crash between a send and the marker
 *      write sends again next start; a duplicate note is harmless).
 * Plus: a failed marker write is logged, and the marker is kept out of the hive git.
 *
 * NOT PROVEN: a real agent reading the note and resuming work.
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
const CANCELLED = 'CLOSING TIME CANCELLED';

/** Pam is live; Dwight is registered but OFFLINE (no PTY); Old is archived; Prep is the assistant. */
function floor(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t524-ctb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = opts.rootIsAFile ? path.join(dir, 'a-file') : dir;
  if (opts.rootIsAFile) fs.writeFileSync(root, '');
  const sent = [];
  const logs = [];
  const failFor = new Set();
  const reg = {
    godId: 'god',
    agents: {
      god: { isGod: true, name: 'Michael' }, pam: { name: 'Pam' }, dwight: { name: 'Dwight' },
      old: { name: 'Old', archived: true }, prep: { name: 'Prep', isAssistant: true }
    }
  };
  const hive = {
    root: () => root,
    registry: () => reg,
    send: (m, from) => { if (failFor.has(m.to)) throw new Error('inbox not writable'); sent.push({ ...m, from }); return m; },
    appendLog: (e) => { logs.push(e); }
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
  const run = () => new CT.ClosingTimeController(hive, () => ['god', 'pam'], () => null, () => {}, control);
  const marker = () => JSON.parse(fs.readFileSync(path.join(root, CT.CLOSING_MARKER), 'utf8'));
  const writeMarker = (m) => fs.writeFileSync(path.join(root, CT.CLOSING_MARKER), JSON.stringify(m));
  const to = (subject) => sent.filter((m) => m.subject === subject).map((m) => m.to).sort();
  return { run, sent, logs, failFor, marker, writeMarker, to };
}

test('an agent REGISTERED but OFFLINE at closing time got the broadcast order: it is a recipient, and the cancel tells it', (t) => {
  const f = floor(t);
  const ct = f.run();
  t.after(() => ct.cleanup()); // before any assertion: a failing one must not leak the 6-minute timer
  assert.equal(ct.start().ok, true);
  assert.deepEqual([...f.marker().recipients].sort(), ['dwight', 'god', 'pam'], 'god, the live worker AND the offline one; not the archived one or the assistant');
  f.sent.length = 0;
  ct.cancel();
  assert.deepEqual(f.to(CANCELLED), ['dwight', 'god', 'pam']);
});

test('after a crash, the offline agent gets the new-shift note too', (t) => {
  const f = floor(t);
  const crashed = f.run();
  crashed.start();
  // start() arms a 6-minute timeout; this run "crashed", so clear it without cancelling.
  t.after(() => crashed.cleanup());
  f.sent.length = 0;
  assert.deepEqual(f.run().settleAfterRestart().sort(), ['dwight', 'god', 'pam']);
  assert.deepEqual(f.to(CT.NEW_SHIFT_SUBJECT), ['dwight', 'god', 'pam']);
});

test('a new-shift send that THROWS stays pending: notifiedAt waits for everyone, and the next start delivers it', (t) => {
  const f = floor(t);
  f.writeMarker({ startedAt: 'x', recipients: ['god', 'pam'], state: 'active' });
  f.failFor.add('pam');
  assert.deepEqual(f.run().settleAfterRestart(), ['god']);
  assert.equal(f.marker().notifiedAt, undefined, 'not settled while someone is untold');
  assert.deepEqual(f.marker().notified, ['god']);
  f.failFor.clear();
  assert.deepEqual(f.run().settleAfterRestart(), ['pam'], 'only the one still untold');
  assert.ok(f.marker().notifiedAt);
  assert.deepEqual(f.run().settleAfterRestart(), [], 'and then nothing more');
});

test('a cancel whose send THROWS for one recipient: the next start tells exactly that one', (t) => {
  const f = floor(t);
  const ct = f.run();
  t.after(() => ct.cleanup());
  ct.start();
  f.sent.length = 0;
  f.failFor.add('pam');
  ct.cancel();
  assert.deepEqual(f.to(CANCELLED), ['dwight', 'god']);
  f.failFor.clear();
  f.sent.length = 0;
  assert.deepEqual(f.run().settleAfterRestart(), ['pam']);
  assert.deepEqual(f.to(CT.NEW_SHIFT_SUBJECT), ['pam']);
});

test('a marker write that fails is logged, not swallowed', (t) => {
  const f = floor(t, { rootIsAFile: true });
  const ct = f.run();
  t.after(() => ct.cleanup()); // the 6-minute timeout start() arms
  assert.equal(ct.start().ok, true);
  assert.ok(f.logs.some((e) => e.kind === 'closing-time-marker-write-failed'), 'a log line says the marker was not written');
});

test('the marker and its temp file are kept out of the hive git', () => {
  assert.match(code('src/main/hive.ts'), /const want = \[[^\]]*'closing-time\.json', 'closing-time\.json\.tmp'[^\]]*\];/);
});
