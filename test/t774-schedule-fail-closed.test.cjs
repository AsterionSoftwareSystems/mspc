'use strict';

/**
 * t-774 (3) and (4) — a schedule or a cadence that could not be saved must not be
 * reported as saved, and must never leave a timer running behind a switch that reads off.
 *
 * The premise these fixes rest on is that `writeConfig` THROWS. That is not asserted from
 * the source here — t-769 escaped through exactly that kind of check — it is PRODUCED: the
 * writer below is a real `fs` write into a directory with the write bit taken off, so the
 * error travelling through the module is a genuine EACCES raised by the kernel, in the
 * same shape `persistConfig`'s own mkdir/temp-write/rename raises it. A test whose failure
 * is `new Error('nope')` proves only that the module handles errors it was handed; this
 * one proves it handles the error the system actually makes.
 *
 * Each fix carries its positive control, because a module that refused everything would
 * pass every failure assertion here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { saveMissions, mergeLastFired } = loadTs('src/main/missionsSave.ts');
const { saveContextTrigger } = loadTs('src/main/contextTriggerSave.ts');

const MISSION = (over = {}) => ({
  id: 'ops-standup', label: 'Hourly ops standup', to: 'god', body: 'status?',
  intervalMs: 3_600_000, enabled: true, ...over
});

const CADENCE = (everyMs) => ({
  compact: { enabled: true, everyMs, minContextPct: 35, minContextPctLargeWindow: 30, message: '' },
  clear: { enabled: false, everyMs: 7_200_000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' }
});

/**
 * A writer that fails the way the real one does. Returns { write, sealed, file } where
 * `write` throws EACCES once `sealed()` has been called.
 *
 * Skipped rather than faked if the filesystem lets root (or this sandbox) write anyway —
 * "I could not reproduce the failure" is a finding, not a pass.
 */
function realWriter(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't774-'));
  const file = path.join(dir, 'config.json');
  let stored = null;
  t.after(() => { try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ } fs.rmSync(dir, { recursive: true, force: true }); });
  return {
    file,
    write(value) {
      // Temp + rename, the same two syscalls persistConfig uses — so a read-only
      // directory fails here for the same reason it fails there.
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value));
      fs.renameSync(tmp, file);
      stored = value;
    },
    read: () => stored,
    seal() { fs.chmodSync(dir, 0o500); },
    /** True when the seal really took — under some sandboxes/roots it does not. */
    sealHolds() {
      try { fs.writeFileSync(path.join(dir, 'probe'), 'x'); fs.rmSync(path.join(dir, 'probe')); return false; }
      catch { return true; }
    }
  };
}

/* ─────────────────────────── (3) scheduled missions ─────────────────────────── */

test('t774-3: a schedule that could not be saved is NOT reported as saved', (t) => {
  const w = realWriter(t);
  const persisted = [MISSION({ enabled: true, lastFiredAt: 1000 })];
  w.write({ missions: persisted });
  w.seal();
  if (!w.sealHolds()) return t.skip('this filesystem let the sealed write through — the failure could not be produced');

  let armed = 0;
  const deps = {
    readMissions: () => (w.read()?.missions ?? []),
    writeMissions: (m) => w.write({ missions: m }),
    arm: () => { armed += 1; }
  };
  // The user switches the mission OFF. This is the run that used to go silent.
  const reply = saveMissions(deps, [MISSION({ enabled: false })]);

  assert.equal(reply.ok, false, 'a write that threw is not a success');
  assert.match(reply.error, /can still fire/, 'and the reason says what is at stake, not just "error"');
  assert.match(reply.error, /EACCES|permission denied/i, 'the real cause survives to the user');
  assert.equal(reply.missions[0].enabled, true,
    'the reply carries the STORED list — still enabled, because nothing was written');
  assert.equal(armed, 1, 'the timers were re-armed from what is stored, so no timer runs on an unstored cadence');
});

test('t774-3: a save that lands but cannot re-arm is not a success either', () => {
  // The second half of the same fail-open, one step later: the list IS stored, so it
  // looks saved, and the timers keep the previous arming until the app restarts.
  const stored = { missions: [MISSION({ enabled: true })] };
  const deps = {
    readMissions: () => stored.missions,
    writeMissions: (m) => { stored.missions = m; },
    arm: () => { throw new Error('clearInterval failed'); }
  };
  const reply = saveMissions(deps, [MISSION({ enabled: false })]);

  assert.equal(reply.ok, false);
  assert.match(reply.error, /can keep firing until the app restarts/);
  assert.equal(stored.missions[0].enabled, false, 'the write really did land');
  assert.equal(reply.missions[0].enabled, false, 'and the reply reflects it, so the screen is not rolled back wrongly');
});

test('t774-3 (positive control): a healthy save says ok, stores, and re-arms', () => {
  const stored = { missions: [MISSION({ enabled: true, lastFiredAt: 4242 })] };
  let armed = 0;
  const reply = saveMissions({
    readMissions: () => stored.missions,
    writeMissions: (m) => { stored.missions = m; },
    arm: () => { armed += 1; }
  }, [MISSION({ enabled: false })]);

  assert.equal(reply.ok, true);
  assert.equal(reply.error, undefined);
  assert.equal(armed, 1);
  assert.equal(stored.missions[0].enabled, false, 'the disable actually landed');
  assert.equal(stored.missions[0].lastFiredAt, 4242, 'and the scheduler-owned stamp was not clobbered');
});

test('t774-3: the lastFiredAt merge still holds — a stale renderer array cannot erase a stamp', () => {
  // Pre-existing behaviour, pinned on the way past: the fix moved this code, and a merge
  // that quietly stopped merging would lose data in a way no assertion above would see.
  const merged = mergeLastFired(
    [MISSION({ lastFiredAt: undefined }), MISSION({ id: 'beat', lastFiredAt: 5 })],
    [MISSION({ lastFiredAt: 9999 }), MISSION({ id: 'beat', lastFiredAt: 1 })]
  );
  assert.equal(merged[0].lastFiredAt, 9999, 'the persisted stamp wins over a stale undefined');
  assert.equal(merged[1].lastFiredAt, 5, 'and the newer of the two wins when both have one');
});

/* ───────────────────────── (4) context trigger cadence ───────────────────────── */

test('t774-4: a cadence that could not be saved is NOT echoed back as the new one', (t) => {
  const w = realWriter(t);
  w.write({ contextTrigger: CADENCE(2_400_000) });
  w.seal();
  if (!w.sealHolds()) return t.skip('this filesystem let the sealed write through — the failure could not be produced');

  let armed = 0;
  const wanted = CADENCE(60_000);
  const reply = saveContextTrigger({
    read: () => w.read().contextTrigger,
    write: (cfg) => w.write({ contextTrigger: cfg }),
    arm: () => { armed += 1; }
  }, wanted);

  assert.equal(reply.ok, false);
  assert.match(reply.error, /still running the previous one/);
  assert.match(reply.error, /EACCES|permission denied/i);
  assert.equal(reply.config.compact.everyMs, 2_400_000,
    'the reply is the cadence the TIMERS are on, not the one that was asked for');
  assert.equal(armed, 1);
});

test('t774-4: saved-but-not-re-armed is reported, with the cadence that was stored', () => {
  const stored = { cfg: CADENCE(2_400_000) };
  const reply = saveContextTrigger({
    read: () => stored.cfg,
    write: (cfg) => { stored.cfg = cfg; },
    arm: () => { throw new Error('timer teardown failed'); }
  }, CADENCE(60_000));

  assert.equal(reply.ok, false);
  assert.match(reply.error, /old rhythm until the app restarts/);
  assert.equal(stored.cfg.compact.everyMs, 60_000, 'the write landed');
  assert.equal(reply.config.compact.everyMs, 60_000);
});

test('t774-4 (positive control): a healthy save stores the cadence and re-arms', () => {
  const stored = { cfg: CADENCE(2_400_000) };
  let armed = 0;
  const reply = saveContextTrigger({
    read: () => stored.cfg,
    write: (cfg) => { stored.cfg = cfg; },
    arm: () => { armed += 1; }
  }, CADENCE(600_000));

  assert.equal(reply.ok, true);
  assert.equal(reply.error, undefined);
  assert.equal(armed, 1);
  assert.equal(stored.cfg.compact.everyMs, 600_000);
  assert.equal(reply.config.compact.everyMs, 600_000);
});

test('t774: a failing READ on the failure path does not mask the failure it is reporting', () => {
  // Both modules re-read to answer with the stored truth. If that read throws too, the
  // reply must still be a refusal — the one outcome that must never come out of a double
  // failure is `ok: true`.
  const missions = saveMissions({
    readMissions: () => { throw new Error('config unreadable'); },
    writeMissions: () => { throw new Error('disk full'); },
    arm: () => {}
  }, [MISSION()]);
  assert.equal(missions.ok, false);
  assert.deepEqual(missions.missions, [], 'nothing is invented to fill the gap');

  const cadence = saveContextTrigger({
    read: () => { throw new Error('config unreadable'); },
    write: () => { throw new Error('disk full'); },
    arm: () => {}
  }, CADENCE(60_000));
  assert.equal(cadence.ok, false);
  assert.ok(cadence.config, 'and the caller still gets a usable object rather than undefined');
});
