'use strict';

/**
 * t-562m: onboarding sets harnessHome through config:update, which bootstraps the
 * hive's services there. A refused bootstrap was ignored and a thrown one only
 * reached the console. Since 1c92c4a the first spawn is refused (the lock is not
 * held), and nothing told the person why. Now:
 *  - openHiveGuarded turns a throw into { ok:false, reason:'error' } and releases
 *    any half-taken lock, so "Try again" is a real retry;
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

const { openHiveGuarded } = loadTs('src/main/hiveOpen.ts');
const { checkHiveLockOnly } = loadTs('src/shared/hiveAtStartup.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function spy(bootstrap) {
  const calls = [];
  const gate = openHiveGuarded(bootstrap, () => calls.push('release'), (e) => calls.push(`log:${e instanceof Error ? e.message : e}`));
  return { gate, calls };
}

test('t562m: a bootstrap that succeeds or is refused passes through untouched — nothing released', () => {
  const ok = spy(() => ({ ok: true }));
  assert.deepEqual(ok.gate, { ok: true });
  assert.deepEqual(ok.calls, []);
  const refused = { ok: false, reason: 'legacy-owner', pid: 42 };
  const r = spy(() => refused);
  assert.equal(r.gate, refused);
  assert.deepEqual(r.calls, [], 'a refusal holds no lock of ours to release');
});

test('t562m: a bootstrap that THROWS is logged, releases the half-taken lock, and becomes an error gate', () => {
  const s = spy(() => { throw new Error('EACCES: hive/owner.lock'); });
  assert.deepEqual(s.gate, { ok: false, reason: 'error', message: 'EACCES: hive/owner.lock' });
  assert.deepEqual(s.calls, ['log:EACCES: hive/owner.lock', 'release']);
  const odd = spy(() => { throw 'plain string'; }); // eslint-disable-line no-throw-literal
  assert.deepEqual(odd.gate, { ok: false, reason: 'error', message: 'plain string' });
});

test('t562m: a throwing logger or release never masks the failure', () => {
  const gate = openHiveGuarded(() => { throw new Error('boom'); }, () => { throw new Error('no lock'); }, () => { throw new Error('no console'); });
  assert.deepEqual(gate, { ok: false, reason: 'error', message: 'boom' });
});

test('t562m: an error gate is LOCKED for the startup check (it used to read open when lockStatus threw)', async () => {
  assert.equal(await checkHiveLockOnly({ lockStatus: async () => ({ ok: false, reason: 'error', message: 'x' }) }), 'locked');
});

test('t562m: main wiring — hive:lockStatus and the onboarding bootstrap both go through openHiveServices', () => {
  const idx = src('src/main/index.ts');
  assert.match(idx, /import \{ openHiveGuarded \} from '\.\/hiveOpen';/);
  assert.match(idx, /function openHiveServices\(\): HiveOpenGate \{\n\s+return openHiveGuarded\(bootstrapHiveServices, \(\) => hive\.releaseLock\(\), /);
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
