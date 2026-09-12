'use strict';

/**
 * t-545 fix (Kelly's block on 231f52a, god's decision). bootstrapHiveServices runs the
 * boot sweep (disconnectOrphanedAgents) and THEN closingTime.settleAfterRestart(). At boot
 * no agent owns a PTY, so the sweep marks every worker disconnected first; the settle
 * skipped disconnected (and, since dfd76aa, archived) recipients and still wrote
 * notifiedAt, so after a real restart NO worker was ever told the new shift: the team
 * restore brought it back with "do NOT start new work" in its transcript (idle Pam).
 * The settle now skips only unknown ids; the note lands in the inbox with or without a
 * PTY and is read on reconnect. notifiedAt is written only when every known recipient
 * has been told.
 *
 * Driven on the REAL modules in the REAL boot order: HiveManager, disconnectSweep and
 * ClosingTimeController. NOT PROVEN: a real Electron restart and a real agent reading it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const { HiveManager } = loadTs('src/main/hive.ts');
const CT = loadTs('src/main/closingTime.ts');
const S = loadTs('src/main/disconnectSweep.ts');

/** god, Pam and Jim (workers), and Old, archived by the user; a closing time from the
 *  previous run is still active (it died mid closing-time), with one id nobody knows. */
async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t545b-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  for (const [id, name] of [['pam', 'Pam'], ['jim', 'Jim'], ['old', 'Old']]) await hive.ensureAgent({ id, name, provider: 'claude', cwd: home });
  hive.setArchived('old', true);
  const markerPath = path.join(hive.root(), CT.CLOSING_MARKER);
  fs.writeFileSync(markerPath, JSON.stringify({ startedAt: '2026-09-12T10:00:00Z', recipients: ['god', 'pam', 'jim', 'old', 'ghost'], state: 'active' }));
  return { hive, home, marker: () => JSON.parse(fs.readFileSync(markerPath, 'utf8')) };
}

/** The boot order of bootstrapHiveServices: the sweep, then the settle. */
function boot(hive, sendVia = hive) {
  S.sweepDisconnectedAtBoot({
    registry: () => hive.registry(),
    hasLivePty: () => false, // nobody owns a PTY at boot
    markDisconnected: (ids) => hive.markDisconnected(ids),
    log: () => {}
  });
  return new CT.ClosingTimeController(sendVia, () => [], () => null, () => {}).settleAfterRestart();
}

const notes = (hive, id) => hive.inbox(id).filter((m) => m.subject === CT.NEW_SHIFT_SUBJECT).length;

test('after a real restart the DISCONNECTED workers are told (Kelly\'s demo), an archived one too; an unknown id is skipped', async (t) => {
  const f = await floor(t);
  const told = boot(f.hive);
  assert.equal(f.hive.registry().agents.pam.disconnected, true, 'the sweep ran first, as at boot');
  assert.equal(f.hive.registry().agents.jim.disconnected, true);
  assert.deepEqual([...told].sort(), ['god', 'jim', 'old', 'pam']);
  for (const id of ['pam', 'jim', 'old']) assert.equal(notes(f.hive, id), 1, `${id} finds the note in its inbox when it comes back`);
  assert.ok(f.marker().notifiedAt, 'settled: every known recipient was told');
  assert.deepEqual([...f.marker().notified].sort(), ['god', 'jim', 'old', 'pam']);
  // the team restore reconnects Pam and Jim; a later start sends nothing more
  await f.hive.ensureAgent({ id: 'pam', name: 'Pam', provider: 'claude', cwd: f.home });
  await f.hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'claude', cwd: f.home });
  assert.deepEqual(boot(f.hive), []);
  assert.equal(notes(f.hive, 'pam'), 1, 'told once');
});

test('notifiedAt is written only when every known recipient has been told; the next start tells the one left', async (t) => {
  const f = await floor(t);
  const flaky = Object.create(f.hive);
  flaky.send = (m, from) => { if (m.to === 'jim') throw new Error('inbox not writable'); return f.hive.send(m, from); };
  assert.deepEqual([...boot(f.hive, flaky)].sort(), ['god', 'old', 'pam']);
  assert.equal(f.marker().notifiedAt, undefined, 'Jim is still untold, so not settled');
  assert.deepEqual(boot(f.hive), ['jim'], 'only the one still untold');
  assert.ok(f.marker().notifiedAt);
  assert.equal(notes(f.hive, 'pam'), 1, 'Pam is not told twice');
});

test('the settle skips only an unknown id (pin)', () => {
  const ct = code('src/main/closingTime.ts');
  assert.match(ct, /if \(!a \|\| notified\.has\(id\)\) continue;/);
  assert.doesNotMatch(ct, /a\.disconnected \|\| notified/);
});

test('the voice layer does not count a disconnected agent as active, and names it (pins)', () => {
  const tools = code('src/renderer/src/realtime/tools.ts');
  assert.match(tools, /entries\.filter\(\(\[, a\]\) => !obj\(a\)\.archived && !obj\(a\)\.disconnected\)/);
  assert.match(tools, /all\.filter\(\(e\) => !e\.archived && !e\.disconnected\)/);
  assert.match(tools, /\.filter\(\(a\) => !a\.archived && !a\.disconnected\)\s*\.map\(\(a\) => \(\{/);
  assert.match(tools, /\.map\(obj\)\.filter\(\(a\) => !a\.archived && !a\.disconnected\);/);
  assert.equal(tools.split("'disconnected agent'").length - 1, 2, 'both spoken counts name them');
  const ra = code('src/main/realtimeActions.ts');
  assert.match(ra, /byName\.filter\(\(\[, m\]\) => !m\.archived && !m\.disconnected\)/);
  assert.match(ra, /\(\[id, m\]\) => !m\.archived && !m\.disconnected && \(/);
});
