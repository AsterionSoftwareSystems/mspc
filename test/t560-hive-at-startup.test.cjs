'use strict';

/**
 * t-560 (Nicolás, from t-556): the launch hive picker no longer shows on every start.
 * Default: the last hive opens directly (god bootstrap + auto-restore without a click).
 * Settings → "Hive at startup": the last one used / a specific hive / ask at startup
 * (= the picker as before). A saved hive that is gone or is not a hive → the picker.
 *
 * NOT PROVEN here: a real launch (it shows on the restart after #33: renderer-ready
 * without hive-picker-open in log.jsonl).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const H = loadTs('src/shared/hiveAtStartup.ts');
const P = loadTs('src/main/startupHive.ts');

const OK = (home) => ({ home, ok: true });
const BAD = (home, reason) => ({ home, ok: false, reason });

test('default (unset): the last hive opens without the picker', () => {
  assert.deepEqual(H.decideStartupHive(undefined, '/h/a', { current: OK('/h/a'), pinned: null }), { kind: 'open' });
  assert.deepEqual(H.decideStartupHive({ mode: 'last' }, '/h/a', { current: OK('/h/a'), pinned: null }), { kind: 'open' });
  assert.deepEqual(H.decideStartupHive({ mode: 'nonsense' }, '/h/a', { current: OK('/h/a'), pinned: null }), { kind: 'open' });
});

test("'ask at startup' shows the picker, even for a good hive", () => {
  assert.equal(H.decideStartupHive({ mode: 'ask' }, '/h/a', { current: OK('/h/a'), pinned: null }).kind, 'picker');
});

test('a last hive that is gone or not a hive → the picker (never a broken hive)', () => {
  assert.equal(H.decideStartupHive(undefined, '/h/a', { current: BAD('/h/a', 'missing'), pinned: null }).kind, 'picker');
  assert.equal(H.decideStartupHive(undefined, '/h/a', { current: BAD('/h/a', 'not-a-hive'), pinned: null }).kind, 'picker');
  assert.equal(H.decideStartupHive(undefined, null, { current: null, pinned: null }).kind, 'picker');
});

test('a specific hive: switch to it when it is valid, the picker when it is not, open when it is the current one', () => {
  const pref = { mode: 'hive', home: '/h/b' };
  assert.deepEqual(H.decideStartupHive(pref, '/h/a', { current: OK('/h/a'), pinned: OK('/h/b') }), { kind: 'switch', home: '/h/b' });
  assert.equal(H.decideStartupHive(pref, '/h/a', { current: OK('/h/a'), pinned: BAD('/h/b', 'missing') }).kind, 'picker');
  assert.equal(H.decideStartupHive(pref, '/h/a', { current: OK('/h/a'), pinned: null }).kind, 'picker');
  assert.deepEqual(H.decideStartupHive(pref, '/h/b', { current: OK('/h/b'), pinned: OK('/h/b') }), { kind: 'open' });
});

function deps(probes, changeRes) {
  const calls = { change: [], set: [], removed: [] };
  return {
    calls,
    d: {
      probe: async () => probes,
      changeHome: async (home, mode) => { calls.change.push([home, mode]); if (changeRes instanceof Error) throw changeRes; return changeRes; },
      storage: { setItem: (k, v) => calls.set.push([k, v]), removeItem: (k) => calls.removed.push(k) }
    }
  };
}

test('the runner: open / picker never call changeHome; a switch sets skipHivePickerOnce and relaunches', async () => {
  let x = deps({ current: OK('/h/a'), pinned: null }, { ok: true });
  assert.equal(await H.runStartupHive(undefined, '/h/a', x.d), 'open');
  assert.deepEqual(x.calls.change, []);
  x = deps({ current: OK('/h/a'), pinned: null }, { ok: true });
  assert.equal(await H.runStartupHive({ mode: 'ask' }, '/h/a', x.d), 'picker');
  assert.deepEqual(x.calls.change, []);
  x = deps({ current: OK('/h/a'), pinned: OK('/h/b') }, { ok: true });
  assert.equal(await H.runStartupHive({ mode: 'hive', home: '/h/b' }, '/h/a', x.d), 'switching');
  assert.deepEqual(x.calls.set, [['cth.skipHivePickerOnce', '1']]);
  assert.deepEqual(x.calls.change, [['/h/b', 'fresh']]);
});

test('the runner: a failed switch or a failed probe → the picker, and the one-shot flag is cleared', async () => {
  let x = deps({ current: OK('/h/a'), pinned: OK('/h/b') }, { ok: false, error: 'nope' });
  assert.equal(await H.runStartupHive({ mode: 'hive', home: '/h/b' }, '/h/a', x.d), 'picker');
  assert.deepEqual(x.calls.removed, ['cth.skipHivePickerOnce']);
  x = deps({ current: OK('/h/a'), pinned: OK('/h/b') }, new Error('ipc'));
  assert.equal(await H.runStartupHive({ mode: 'hive', home: '/h/b' }, '/h/a', x.d), 'picker');
  assert.deepEqual(x.calls.removed, ['cth.skipHivePickerOnce']);
  const failing = { probe: async () => { throw new Error('ipc'); }, changeHome: async () => ({ ok: true }), storage: null };
  assert.equal(await H.runStartupHive(undefined, '/h/a', failing), 'picker');
});

test('probeHive: a real hive is ok; missing, a file, a folder that never ran as a hive, and a relative path are not', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't560-'));
  try {
    const good = path.join(tmp, 'good');
    fs.mkdirSync(path.join(good, 'hive'), { recursive: true });
    fs.writeFileSync(path.join(good, 'hive', 'registry.json'), '{"godId":null,"agents":{}}');
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    const file = path.join(tmp, 'file');
    fs.writeFileSync(file, 'x');
    assert.deepEqual(P.probeHive(good), { home: good, ok: true });
    assert.equal(P.probeHive(path.join(tmp, 'gone')).reason, 'missing');
    assert.equal(P.probeHive(file).reason, 'not-a-folder');
    assert.equal(P.probeHive(empty).reason, 'not-a-hive');
    assert.equal(P.probeHive('relative/hive').reason, 'not-absolute');
    assert.equal(P.probeHive(null), null);
    assert.ok(!fs.existsSync(path.join(tmp, 'gone')), 'the probe creates nothing');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Settings values round-trip, and the choices keep a saved hive that left the recents', () => {
  for (const pref of [{ mode: 'last' }, { mode: 'ask' }, { mode: 'hive', home: '/h/b' }]) {
    assert.deepEqual(H.hiveAtStartupFromValue(H.hiveAtStartupValue(pref)), pref);
  }
  assert.equal(H.hiveAtStartupValue(undefined), 'last');
  assert.deepEqual(H.hiveStartupChoices('/h/a', ['/h/a', '/h/c'], { mode: 'hive', home: '/h/b' }), ['/h/a', '/h/c', '/h/b']);
});

test('wiring: main probes the home BEFORE the boot bootstrap and serves it; the picker stays for ask', () => {
  const main = code('src/main/index.ts');
  assert.match(main, /startupHomeProbe = probeHive\(readConfig\(\)\.harnessHome\);\s*bootstrapHiveServices\(\);/);
  assert.match(main, /ipcMain\.handle\('hive:startupProbe', \(\) => \{/);
  assert.match(code('src/preload/index.ts'), /hiveStartupProbe: \(\)[^\n]*\n\s*ipcRenderer\.invoke\('hive:startupProbe'\)/);
  const app = code('src/renderer/src/App.tsx');
  // t-564: hiveOpened is now unconditionally null on the first render — the SKIP_PICKER_ONCE
  // fast path moved into `skipStartupProbe` so the hive-lock check still runs even right
  // after a switch-relaunch (see the t564 wiring tests for that path in full).
  assert.match(app, /const \[hiveOpened, setHiveOpened\] = useState<boolean \| null>\(null\);/, 'hiveOpened starts undecided (null)');
  assert.match(app, /runStartupHive\(config\.hiveAtStartup, config\.harnessHome,/);
  assert.match(app, /if \(hiveOpened === null\) \{\s*return <div/, 'nothing (no picker) is drawn while deciding');
  assert.match(app, /hiveOpened !== false \|\| bootLogged\.current\.picker/, 'hive-picker-open is logged only when the picker really shows');
  assert.match(app, /if \(!hiveOpened\) \{\s*return \(\s*<HivePicker/);
});

test('Settings: one "Hive at startup" row, i18n in every locale', () => {
  const s = code('src/renderer/src/components/SettingsModal.tsx');
  assert.match(s, /aria-label=\{t\('settings\.general\.hiveAtStartup'\)\}/);
  assert.match(s, /onChange=\{\(e\) => stage\(\{ hiveAtStartup: hiveAtStartupFromValue\(e\.target\.value\) \}\)\}/);
  assert.match(s, /<option value="last">\{t\('settings\.general\.hiveAtStartupLast'\)\}<\/option>/);
  assert.match(s, /<option value="ask">\{t\('settings\.general\.hiveAtStartupAsk'\)\}<\/option>/);
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales', `${l}.json`), 'utf8')).settings.general;
    for (const k of ['hiveAtStartup', 'hiveAtStartupDesc', 'hiveAtStartupLast', 'hiveAtStartupAsk']) {
      assert.ok(typeof g[k] === 'string' && g[k].trim(), `${l}: settings.general.${k}`);
    }
  }
});
