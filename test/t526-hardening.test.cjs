'use strict';

/**
 * t-526 — small hardening from Jim's platform audit (t522-platform-audit-jim.md).
 *   F3: a will-navigate guard: the window never leaves the app's own page.
 *   F6: permissions deny-by-default, keeping exactly what the app uses today.
 *   F7: package.json overrides lift localtunnel's axios 0.21.4 and tunnelmole's
 *       deprecated multer 1.x to patched versions. Neither feature is removed.
 * The decisions live in two pure modules (no electron import), so they are
 * tested as functions; the wiring in index.ts is pinned separately.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── F3 ──────────────────────────────────────────────────────────────────────

test('F3: only navigation inside the app\'s own page is allowed', () => {
  const { isInAppNavigation: nav } = loadTs('src/main/navigationGuard.ts');
  const DEV = 'http://localhost:5173/';
  const PKG = 'file:///opt/app/resources/app.asar/out/renderer/index.html';
  assert.equal(nav('http://localhost:5173/?x=1', DEV), true, 'dev: same origin');
  assert.equal(nav(`${PKG}#/settings`, PKG), true, 'packaged: the same page');
  for (const [target, current] of [
    ['https://example.com/', DEV],
    ['http://localhost:5174/', DEV],
    ['https://github.com/', PKG],
    ['file:///etc/passwd', PKG],
    ['file:///opt/app/resources/app.asar/out/renderer/other.html', PKG],
    [PKG, DEV],
    ['javascript:alert(1)', DEV],
    ['not a url', DEV],
    ['https://example.com/', '']
  ]) assert.equal(nav(target, current), false, `${target} from ${current || '(nothing loaded)'} is blocked`);
});

test('F3: every app window cancels a navigation the guard refuses; the external-link handler is unchanged', () => {
  const src = read('src/main/index.ts');
  assert.ok(src.includes("import { isInAppNavigation } from './navigationGuard';"));
  const guard = "win.webContents.on('will-navigate', (e, url) => {\n    if (!isInAppNavigation(url, win.webContents.getURL())) e.preventDefault();\n  });";
  assert.equal(src.split(guard).length - 1, 1, 'one guard, registered with the other per-window handlers');
  assert.ok(src.indexOf(guard) > src.indexOf('const win = new BrowserWindow('), 'on the window createWindow builds (primary and floors)');
  assert.ok(src.includes("    if (/^https?:\\/\\//i.test(url)) shell.openExternal(url);\n    return { action: 'deny' };"),
    'external links still go to the OS browser through the scheme-checked handler');
});

// ── F6 ──────────────────────────────────────────────────────────────────────

const UNUSED = ['geolocation', 'notifications', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'pointerLock',
  'fullscreen', 'openExternal', 'clipboard-read', 'display-capture', 'idle-detection', 'window-management',
  'keyboardLock', 'speaker-selection', 'storage-access', 'mediaKeySystem', 'unknown'];

test('F6: deny by default; keep exactly the mic (still feature-gated) and the clipboard write', () => {
  const p = loadTs('src/main/permissionPolicy.ts');
  assert.deepEqual([...p.USED_PERMISSIONS], ['media', 'clipboard-sanitized-write']);
  assert.equal(p.allowPermissionRequest('clipboard-sanitized-write', false, false), true);
  assert.equal(p.allowPermissionCheck('clipboard-sanitized-write', false), true);
  assert.equal(p.allowPermissionRequest('media', true, true), true, 'mic feature on + audio');
  assert.equal(p.allowPermissionRequest('media', false, true), false, 'mic feature off');
  assert.equal(p.allowPermissionRequest('media', true, false), false, 'video-only request');
  assert.equal(p.allowPermissionCheck('media', true), true);
  assert.equal(p.allowPermissionCheck('media', false), false);
  for (const perm of UNUSED) {
    assert.equal(p.allowPermissionRequest(perm, true, true), false, `${perm} request is refused`);
    assert.equal(p.allowPermissionCheck(perm, true), false, `${perm} check is refused`);
  }
});

test('F6: both session handlers decide through the policy — no allow-all fallthrough left', () => {
  const src = read('src/main/index.ts');
  const req = src.slice(src.indexOf('ses.setPermissionRequestHandler('), src.indexOf('ses.setPermissionCheckHandler('));
  assert.ok(req.includes('allowPermissionRequest(permission, micFeatureLive(), wantsAudio)'));
  assert.ok(req.includes('callback(allowPermissionRequest(permission, false, false));'));
  assert.doesNotMatch(req, /callback\(true\)/, 'the old allow-all is gone');
  assert.ok(src.includes("ses.setPermissionCheckHandler((_wc, permission) => allowPermissionCheck(permission, permission === 'media' && micFeatureLive()));"));
});

test('F6: the keep-list is complete — the renderer uses no other permission-gated API', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
    const rel = path.join(d, e.name);
    if (e.isDirectory()) walk(rel); else if (/\.(tsx?|js)$/.test(e.name)) files.push(rel);
  } };
  walk('src/renderer/src');
  const all = files.map((f) => read(f)).join('\n');
  assert.ok(all.includes('navigator.clipboard.writeText'), 'control: the kept clipboard write is really used');
  assert.ok(all.includes('getUserMedia'), 'control: the kept mic is really used');
  for (const api of ['navigator.clipboard.readText', 'navigator.clipboard.read(', 'new Notification', 'Notification.requestPermission',
    'navigator.geolocation', 'requestMIDIAccess', 'navigator.hid', 'navigator.serial', 'navigator.usb', 'requestPointerLock',
    'requestFullscreen', 'getDisplayMedia', 'keyboard.lock']) {
    assert.ok(!all.includes(api), `${api} is used now: add its permission to USED_PERMISSIONS, or it will be refused`);
  }
});

// ── F7 ──────────────────────────────────────────────────────────────────────

test('F7: the overrides lift the old transitive deps, and neither tunnel is removed', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(pkg.overrides.localtunnel, { axios: '0.33.0' });
  assert.deepEqual(pkg.overrides.tunnelmole, { multer: '2.3.0' });
  assert.deepEqual(pkg.overrides['app-builder-lib'], { '@electron/rebuild': '$@electron/rebuild' }, 'the existing override is untouched');
  assert.ok(pkg.devDependencies.localtunnel, 'localtunnel stays');
  assert.ok(pkg.dependencies.tunnelmole, 'tunnelmole stays');
  const lock = JSON.parse(read('package-lock.json')).packages;
  const entries = (name) => Object.entries(lock).filter(([k]) => k.endsWith(`node_modules/${name}`));
  assert.ok(entries('axios').length > 0 && entries('multer').length > 0);
  for (const [k, v] of entries('axios')) assert.ok(!v.version.startsWith('0.21.'), `${k} is no longer 0.21.x (${v.version})`);
  for (const [k, v] of entries('multer')) {
    assert.ok(!v.version.startsWith('1.'), `${k} is no longer multer 1.x (${v.version})`);
    assert.ok(!v.deprecated, `${k} is not a deprecated release`);
  }
});
