'use strict';
/**
 * t-624a: the t-524 gaps that left a resumed agent (the Inspiron's Phyllis) refusing work under an old
 * closing-time steer. Jim's spec: hive/research/munder-difflin/t620-roster-availability.md, '## t-624'.
 *   G1  the new shift also goes as a STEER, the rail and rank of the order it revokes, not only as a note;
 *   G2/G5  a per-agent settle on every spawn (settleAgent), not only the once-per-hive boot pass, and no
 *          global notifiedAt short-circuit: the per-recipient `notified` set decides;
 *   G3  an agent outside the marker's recipients that still carries an order is told and recorded;
 *   G4  a closing order with no marker at all is revoked.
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
const { ControlRegistry } = loadTs('src/main/control.ts');
const NEW = CT.NEW_SHIFT_SUBJECT;

/** God and Pam are live; Phyllis is a recipient; Kevin was hired after the closing time (not a recipient). */
function floor(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t624a-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sent = [];
  const inboxes = {};
  const failFor = new Set();
  const reg = { godId: 'god', agents: { god: { isGod: true, name: 'Michael' }, pam: { name: 'Pam' }, phyllis: { name: 'Phyllis' }, kevin: { name: 'Kevin' } } };
  const hive = {
    root: () => root,
    registry: () => reg,
    send: (m, from) => {
      if (failFor.has(m.to)) throw new Error('inbox not writable');
      sent.push({ ...m, from });
      (inboxes[m.to] ??= []).push({ subject: m.subject });
      return m;
    },
    inbox: (id) => [...(inboxes[id] ?? [])],
    appendLog: () => {}
  };
  const control = new ControlRegistry();
  const ct = new CT.ClosingTimeController(hive, () => ['god', 'pam'], () => null, () => {}, control);
  const markerPath = path.join(root, CT.CLOSING_MARKER);
  return {
    ct, control, sent, inboxes, failFor, markerPath,
    marker: () => JSON.parse(fs.readFileSync(markerPath, 'utf8')),
    writeMarker: (m) => fs.writeFileSync(markerPath, JSON.stringify(m)),
    notes: (id) => sent.filter((m) => m.to === id && m.subject === NEW).length,
    shiftSteers: (id) => control.peekSteers(id).filter((s) => s === CT.NEW_SHIFT_BODY).length
  };
}
const ENDED = { startedAt: '2026-09-14T20:00:00Z', recipients: ['god', 'pam', 'phyllis'], state: 'ended', reason: 'complete' };
const TOLD = { ...ENDED, notified: ['god', 'pam', 'phyllis'], notifiedAt: '2026-09-14T21:00:00Z' };

test('G1: a spawn of a recipient still untold gets the new shift on BOTH rails, the inbox note and a steer, once', (t) => {
  const f = floor(t);
  f.writeMarker(ENDED);
  assert.equal(f.ct.settleAgent('pam'), true);
  assert.equal(f.notes('pam'), 1);
  assert.deepEqual(f.control.peekSteers('pam'), [CT.NEW_SHIFT_BODY], 'the rail and rank of the CLOSING_STEER_WORKER it revokes');
  assert.ok(f.marker().notified.includes('pam') && f.marker().steered.includes('pam'));
  assert.equal(f.ct.settleAgent('pam'), false, 'a second spawn repeats nothing');
  assert.equal(f.notes('pam'), 1);
  assert.equal(f.shiftSteers('pam'), 1);
});

test("G5 (the Inspiron's Phyllis): an older build told her by note and stamped notifiedAt; her next spawn still steers her, once, with no second note", (t) => {
  const f = floor(t);
  f.writeMarker(TOLD);
  assert.deepEqual(f.ct.settleAfterRestart(), [], 'the boot pass: everyone had the note');
  assert.equal(f.marker().notifiedAt, TOLD.notifiedAt, 'a settled marker is left exactly as it was');
  assert.equal(f.ct.settleAgent('phyllis'), true);
  assert.equal(f.notes('phyllis'), 0, 'she has the note already');
  assert.equal(f.shiftSteers('phyllis'), 1, 'the steer the note could not outrank');
  assert.equal(f.ct.settleAgent('phyllis'), false);
  assert.equal(f.shiftSteers('phyllis'), 1);
});

test('G2: notifiedAt no longer ends the boot pass; a known recipient missing from `notified` is told, once, and notifiedAt keeps its time', (t) => {
  const f = floor(t);
  f.writeMarker({ ...TOLD, notified: ['god', 'pam'] });
  assert.deepEqual(f.ct.settleAfterRestart(), ['phyllis']);
  assert.deepEqual(f.ct.settleAfterRestart(), [], 'idempotent');
  assert.equal(f.notes('phyllis'), 1);
  assert.equal(f.marker().notifiedAt, TOLD.notifiedAt);
});

test('a note that THROWS leaves the agent untold and unsteered, for its next spawn', (t) => {
  const f = floor(t);
  f.writeMarker(ENDED);
  f.failFor.add('pam');
  assert.equal(f.ct.settleAgent('pam'), false);
  assert.deepEqual(f.control.peekSteers('pam'), []);
  assert.ok(!(f.marker().notified ?? []).includes('pam') && !(f.marker().steered ?? []).includes('pam'));
  f.failFor.delete('pam');
  assert.equal(f.ct.settleAgent('pam'), true);
  assert.equal(f.notes('pam'), 1);
  assert.equal(f.shiftSteers('pam'), 1);
});

test('G3: an agent outside the recipients that still carries an order steer is told, after the order, and recorded', (t) => {
  const f = floor(t);
  f.writeMarker(TOLD);
  f.control.steer('kevin', CT.CLOSING_STEER_WORKER);
  assert.equal(f.ct.settleAgent('kevin'), true);
  assert.equal(f.notes('kevin'), 1);
  assert.deepEqual(f.control.peekSteers('kevin'), [CT.CLOSING_STEER_WORKER, CT.NEW_SHIFT_BODY], 'the revocation rides right after the order');
  assert.ok(f.marker().notified.includes('kevin') && f.marker().steered.includes('kevin'));
  assert.equal(f.ct.settleAgent('kevin'), false, 'revoked: nothing more');
});

test('G4: with no marker at all, an order pending in the inbox is revoked; chatter, a healthy agent and an unknown id are left alone', (t) => {
  const f = floor(t);
  f.inboxes.pam = [{ subject: CT.CLOSING_BRIEF_SUBJECT }];
  assert.equal(f.ct.settleAgent('pam'), true);
  assert.equal(f.notes('pam'), 1);
  assert.equal(f.shiftSteers('pam'), 1);
  assert.equal(fs.existsSync(f.markerPath), false, 'no marker is invented');
  assert.equal(f.ct.settleAgent('pam'), false, 'its inbox holds the new shift now');
  f.inboxes.phyllis = [{ subject: 'Closing time fix: the banner' }];
  assert.equal(f.ct.settleAgent('phyllis'), false, 'talk about the feature is not an order');
  assert.equal(f.ct.settleAgent('kevin'), false);
  f.inboxes.nobody = [{ subject: CT.CLOSING_BRIEF_SUBJECT }];
  assert.equal(f.ct.settleAgent('nobody'), false, 'an id the registry does not know');
  assert.equal(f.sent.length, 1);
});

test("Angela's note 2: both legs are position-aware; an order that arrives AFTER an old new-shift note is pending again", (t) => {
  const f = floor(t);
  f.inboxes.kevin = [{ subject: NEW }, { subject: CT.CLOSING_BRIEF_SUBJECT }];
  assert.equal(f.ct.settleAgent('kevin'), true);
  assert.equal(f.notes('kevin'), 1, 'a fresh note, read after the order');
  assert.equal(f.shiftSteers('kevin'), 1);
  assert.equal(f.ct.settleAgent('kevin'), false, 'the new note now follows the order');
});

test("Angela's note 1: without a control registry, `steered` is not recorded (no steer went out)", (t) => {
  const f = floor(t);
  f.writeMarker(ENDED);
  const bare = new CT.ClosingTimeController({ root: () => path.dirname(f.markerPath), registry: () => ({ godId: 'god', agents: { pam: {} } }),
    send: (m) => { f.sent.push(m); return m; }, inbox: () => [], appendLog: () => {} }, () => [], () => null, () => {});
  assert.equal(bare.settleAgent('pam'), true);
  assert.ok(f.marker().notified.includes('pam'));
  assert.ok(!(f.marker().steered ?? []).includes('pam'));
});

test('a closing time running NOW is current: a spawn during it settles nothing', (t) => {
  const f = floor(t);
  t.after(() => f.ct.cleanup()); // before any assertion: a failing one must not leak the 6-minute timer
  assert.equal(f.ct.start().ok, true);
  f.sent.length = 0;
  assert.equal(f.ct.settleAgent('pam'), false);
  assert.equal(f.ct.settleAgent('phyllis'), false);
  assert.deepEqual(f.sent, []);
  assert.equal(f.shiftSteers('pam'), 0);
});

test('the wiring: every hive-agent spawn runs the per-agent settle; the boot pass stays once, after the orphan sweep', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /ptyToAgent\.set\(opts\.id, opts\.hive\.id\);\s*workerWake\.noteSpawn\(opts\.id\);\s*try \{ if \(closingTime\.settleAgent\(opts\.hive\.id\)\)/);
  assert.equal(idx.split('closingTime.settleAgent(').length - 1, 1);
  assert.equal(idx.split('closingTime.settleAfterRestart()').length - 1, 1);
});
