'use strict';

/**
 * t-562c (Nicolás: an in-place update, not a migration): the PACKAGED app uses 0.4.6's
 * identity (name 'munder-difflin', ~/.config/munder-difflin): same settings, same database,
 * same single-instance lock. Dev runs keep the isolated 'msp-company' (t-377;
 * test/userdata-isolation.test.cjs keeps pinning that on the compiled bundle).
 *
 * NOT PROVEN here: a packaged launch (Stanley's stage 1 package; the cutover script checks
 * which config folder the new app's lock appears in).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const A = loadTs('src/main/appIdentity.ts');

test('packaged = 0.4.6 identity (its config folder); dev = the isolated one', () => {
  assert.deepEqual(A.resolveAppIdentity(true, {}), { name: 'munder-difflin', isolated: false });
  assert.deepEqual(A.resolveAppIdentity(false, {}), { name: 'msp-company', isolated: true });
  assert.deepEqual(A.resolveAppIdentity(false, { MSPC_ISOLATED_USERDATA: '0' }), { name: 'msp-company', isolated: true });
});

test('MSPC_ISOLATED_USERDATA=1 keeps a packaged probe build isolated', () => {
  assert.deepEqual(A.resolveAppIdentity(true, { MSPC_ISOLATED_USERDATA: '1' }), { name: 'msp-company', isolated: true });
});

test('main applies it before the single-instance lock and before ready: setName, and setPath userData when packaged', () => {
  const main = code('src/main/index.ts');
  const block = main.search(/const appIdentity = resolveAppIdentity\(app\.isPackaged, process\.env\);\s*if \(appIdentity\.isolated\) \{\s*app\.setName\('msp-company'\);\s*\} else \{\s*app\.setName\(appIdentity\.name\);\s*app\.setPath\('userData', join\(app\.getPath\('appData'\), appIdentity\.name\)\);\s*\}/);
  assert.notEqual(block, -1, 'the identity block');
  const lock = main.search(/app\.requestSingleInstanceLock\(\)/);
  const ready = main.search(/app\.whenReady\(\)/);
  assert.ok(lock !== -1 && block < lock, 'before the lock: the lock lives in the userData folder, so it follows it');
  assert.ok(ready !== -1 && block < ready, 'before ready');
});

test("0.4.6's name is the folder it uses and the desktop name its links go to", () => {
  assert.equal(A.UPSTREAM_APP_NAME, 'munder-difflin');
  // Electron names the desktop entry after package.json's name (CHROME_DESKTOP=munder-difflin.desktop
  // in the running 0.4.6), which is where munderdifflin:// is registered: keep it.
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).name, 'munder-difflin');
});
