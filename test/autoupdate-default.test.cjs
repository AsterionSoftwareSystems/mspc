'use strict';

/**
 * The fork's config used to be BORN with `autoUpdate: true` — upstream's default —
 * while its build refuses every update (UPDATES_DISABLED in updater.ts). Jim's
 * forensics on a real first boot (t-448) found exactly that on disk, and Settings
 * read it straight into an ON toggle that could not do anything: a flag that lies
 * at rest.
 *
 * This runs readConfig() for real, with electron's `app.getPath('userData')`
 * pointed at a throwaway directory so no real config is read or written.
 *
 * WHAT THIS DOES NOT COVER, stated rather than implied: installs whose config
 * already SAYS `true`. Changing the default cannot reach them — a stored value is
 * indistinguishable from a user's choice — so their toggle still shows ON until
 * the renderer can learn that the build disables updates. That needs updater.ts
 * to expose it, which is reported in t-450 rather than done here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'autoupdate-default-'));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [],
  exports: { app: { getPath: () => USER_DATA, isPackaged: true, getVersion: () => '0.0.0' } }
};

const loadTs = require('./load-ts.cjs');
const { readConfig } = loadTs('src/main/config.ts');

const cfgFile = path.join(USER_DATA, 'config.json');
const fresh = () => { try { fs.unlinkSync(cfgFile); } catch { /* not there */ } };
test.after(() => fs.rmSync(USER_DATA, { recursive: true, force: true }));

test('a fresh install is born with autoUpdate OFF', () => {
  fresh();
  assert.equal(readConfig().autoUpdate, false,
    'a fresh config claims an update preference the build will never honour');
});

test('a STORED preference is not flipped — the default only fills a missing key', () => {
  // The control that keeps the fix honest about its own reach. If this ever
  // started returning false for a stored `true`, a user's explicit choice would
  // be overwritten silently by a default.
  fs.writeFileSync(cfgFile, JSON.stringify({ autoUpdate: true }));
  assert.equal(readConfig().autoUpdate, true, 'a stored true was rewritten by the default');
  fs.writeFileSync(cfgFile, JSON.stringify({ notifications: true }));
  assert.equal(readConfig().autoUpdate, false, 'a config missing the key must take the default');
});

test('the default never claims a preference the build refuses', () => {
  // Couples the two decisions so they cannot drift: if someone re-enables
  // updates in updater.ts, this does not force the default either way — but while
  // the build refuses them, a default of true is a lie, and this goes red.
  // Imported, not regex-read: since t-450 the flag lives in shared/buildFlags.ts,
  // the one value updater.ts and Settings both obey. Reading the real export means
  // this cannot drift out of sync with a renamed or relocated literal.
  const { UPDATES_DISABLED } = loadTs('src/shared/buildFlags.ts');
  assert.equal(typeof UPDATES_DISABLED, 'boolean', 'shared/buildFlags.ts no longer exports UPDATES_DISABLED');
  fresh();
  if (UPDATES_DISABLED) {
    assert.equal(readConfig().autoUpdate, false,
      'updates are disabled by the build, yet a fresh config says autoUpdate: true');
  }
});
