'use strict';

/**
 * t-562m: onboarding sets harnessHome through config:update, which bootstraps the
 * hive's services there. A refused bootstrap was ignored and a thrown one only
 * reached the console. Since 1c92c4a the first spawn is refused (the lock is not
 * held), and nothing told the person why. Now:
 *  - openHiveGuarded turns a throw into { ok:false, reason:'error' }, and t-562t: it KEEPS the
 *    lock — the services already started are not lock-gated, so freeing it would admit a second
 *    instance beside them (two routers). "Try again" is a real retry because bootstrapPlan()
 *    RESUMES the remaining steps under the lock we still hold, not because the lock was dropped;
 *  - App asks the gate right after onboarding, like every other open. Not ok → the
 *    existing locked screen (HivePicker) with its Try again.
 * hiveOpen.ts and hiveAtStartup.ts are tested for real; the wiring is pinned
 * against the source.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { openHiveGuarded, bootstrapPlan } = loadTs('src/main/hiveOpen.ts');
const { checkHiveLockOnly } = loadTs('src/shared/hiveAtStartup.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function spy(bootstrap) {
  const calls = [];
  const gate = openHiveGuarded(bootstrap, (e) => calls.push(`log:${e instanceof Error ? e.message : e}`));
  return { gate, calls };
}

test('t562m: a bootstrap that succeeds or is refused passes through untouched', () => {
  const ok = spy(() => ({ ok: true }));
  assert.deepEqual(ok.gate, { ok: true });
  assert.deepEqual(ok.calls, []);
  const refused = { ok: false, reason: 'legacy-owner', pid: 42 };
  const r = spy(() => refused);
  assert.equal(r.gate, refused);
  assert.deepEqual(r.calls, [], 'a refusal is not an error — nothing to log');
});

test('t562m/t562t: a bootstrap that THROWS is logged and becomes an error gate — and the lock is KEPT', () => {
  const s = spy(() => { throw new Error('EACCES: hive/owner.lock'); });
  assert.deepEqual(s.gate, { ok: false, reason: 'error', message: 'EACCES: hive/owner.lock' });
  assert.deepEqual(s.calls, ['log:EACCES: hive/owner.lock'], 'a throw logs and nothing else — no release');
  const odd = spy(() => { throw 'plain string'; }); // eslint-disable-line no-throw-literal
  assert.deepEqual(odd.gate, { ok: false, reason: 'error', message: 'plain string' });
});

test('t562t: openHiveGuarded has NO release hook at all — the lock cannot be dropped on a throw', () => {
  // The signature is the guarantee. A second callback would be a release in waiting: a later
  // edit could pass hive.releaseLock() again and reopen the two-router window with nothing red.
  assert.equal(openHiveGuarded.length, 2, 'openHiveGuarded takes (bootstrap, log) and nothing else');
  const hiveOpen = src('src/main/hiveOpen.ts');
  assert.doesNotMatch(hiveOpen, /releaseLock/, 'hiveOpen.ts must not so much as mention releasing the lock');
});

test('t562t: bootstrapPlan — the whole truth table, because the bug lived in the SHAPE of this choice', () => {
  // Pure function of three booleans, so every case is enumerable. `skip` on !enabled regardless
  // of the rest; `resume` ONLY when the lock is ours and the services are not up — the case main
  // used to conflate with "ok", which is how Try again answered over a half-started hive.
  const table = [
    [false, false, false, 'skip'],
    [false, false, true, 'skip'],
    [false, true, false, 'skip'],
    [false, true, true, 'skip'],
    [true, false, false, 'acquire'],
    [true, false, true, 'acquire'],
    [true, true, false, 'resume'],
    [true, true, true, 'skip']
  ];
  for (const [enabled, holdsLock, ready, want] of table) {
    assert.equal(
      bootstrapPlan(enabled, holdsLock, ready),
      want,
      `bootstrapPlan(enabled=${enabled}, holdsLock=${holdsLock}, servicesReady=${ready}) must be ${want}`
    );
  }
  // The one that matters most, stated on its own so a regression names itself: holding the lock
  // is NOT enough to skip. That equivalence is the defect t-562t closes.
  assert.equal(bootstrapPlan(true, true, false), 'resume', 'holdsLock alone must never mean "everything is up"');
  assert.notEqual(bootstrapPlan(true, true, false), 'acquire', 'a resume must never re-acquire a lock we hold');
});

test('t562m: a throwing logger never masks the failure', () => {
  const gate = openHiveGuarded(() => { throw new Error('boom'); }, () => { throw new Error('no console'); });
  assert.deepEqual(gate, { ok: false, reason: 'error', message: 'boom' });
});

test('t562m: an error gate is LOCKED for the startup check (it used to read open when lockStatus threw)', async () => {
  assert.equal(await checkHiveLockOnly({ lockStatus: async () => ({ ok: false, reason: 'error', message: 'x' }) }), 'locked');
});

test('t562m: main wiring — hive:lockStatus and the onboarding bootstrap both go through openHiveServices', () => {
  const idx = src('src/main/index.ts');
  assert.match(idx, /import \{ openHiveGuarded, bootstrapPlan \} from '\.\/hiveOpen';/);
  // t-562t: the exact call, and that it passes NO release. The old pin matched the 3-arg form
  // with `() => hive.releaseLock()` in it; asserting the 2-arg form is what makes the kept lock
  // a pinned contract rather than a comment.
  assert.match(idx, /function openHiveServices\(\): HiveOpenGate \{\n\s+return openHiveGuarded\(bootstrapHiveServices, \(e\) => console\.error\('\[hive\] bootstrap failed:', e\)\);/);
  const call = idx.slice(idx.indexOf('function openHiveServices'), idx.indexOf('\n}', idx.indexOf('function openHiveServices')));
  assert.doesNotMatch(call, /releaseLock/, 'openHiveServices must not release the lock on a throw');
  assert.match(idx, /ipcMain\.handle\('hive:lockStatus', \(\): HiveOpenGate => openHiveServices\(\)\);/);
  const a = idx.indexOf("ipcMain.handle('config:update'");
  const body = idx.slice(a, idx.indexOf('\n});\n', a));
  assert.match(body, /const gate = openHiveServices\(\);\n\s+if \(!gate\.ok\) console\.error\('\[hive\] bootstrap after onboarding refused:'/);
  assert.doesNotMatch(body, /try \{ bootstrapHiveServices\(\); \} catch/, 'no silent bootstrap left in config:update');
  assert.match(src('src/shared/hiveLock.ts'), /\| \{ ok: false; reason: 'error'; message: string \};/);
});

test('t562m: App asks the gate after onboarding — not ok opens the locked screen, ok goes straight into the hive', () => {
  const app = src('src/renderer/src/App.tsx');
  assert.match(app, /<OnboardingWizard onComplete=\{\(next\) => \{\n\s+setConfig\(next\);\n\s+void window\.cth\.hiveLockStatus\(\)\.then\(\(gate\) => \{\n\s+if \(gate\.ok\) \{ setHiveLockGate\(null\); setHiveOpened\(true\); \}\n\s+else \{ setHiveLockGate\(gate\); setHiveOpened\(false\); \}/);
  assert.doesNotMatch(app, /onComplete=\{\(next\) => \{ setConfig\(next\); setHiveOpened\(true\); \}\}/, 'no unconditional open after onboarding');
});

test('t562m: the locked screen names a failed start — its own title, and the error in the holder line', () => {
  const hp = src('src/renderer/src/components/HivePicker.tsx');
  assert.match(hp, /if \(gate\.reason === 'error'\) return t\('hivePicker\.bootstrapFailed', \{ message: gate\.message \}\);/);
  assert.match(hp, /\{t\(locked\.reason === 'error' \? 'hivePicker\.bootstrapFailedTitle' : 'hivePicker\.lockedTitle'\)\}/);
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const h = JSON.parse(src(`src/renderer/src/i18n/locales/${l}.json`)).hivePicker;
    assert.ok(typeof h.bootstrapFailedTitle === 'string' && h.bootstrapFailedTitle.length > 0, `${l} title`);
    assert.match(h.bootstrapFailed, /\{\{message\}\}/, `${l} line carries the error`);
  }
});
