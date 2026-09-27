'use strict';

/**
 * t-911 (phase B): with the fork's updater disabled (UPDATES_DISABLED), the UI stops pretending
 * otherwise and the upstream opener is closed. Ryan's diagnosis (t911-updater-ryan.md) measured, in
 * the packaged 0.4.658:
 *   - Settings → Updates promised "checked automatically every 6 hours" and drew an ENABLED Check
 *     button whose click awaited a refused IPC ({ ok:false }) and dropped the refusal — a click that
 *     did nothing looked exactly like a check that found nothing;
 *   - the title-bar chip was still a "click to check for updates" button, refused the same way;
 *   - update:openRelease, alone among the update handlers, had no UPDATES_DISABLED guard and opened
 *     github.com/chaitanyagiri/munder-difflin (UPSTREAM) through shell.openExternal.
 * The three other kill switches are unchanged and stay pinned by updates-disabled-layers.
 *
 * Renderer halves run the REAL components through t-520's hook harness (real state, real
 * re-render loop, no jsdom), with @shared/buildFlags stubbed per case so each assertion is shown to
 * come from the flag. The main half loads the REAL updater.ts with electron stubbed, as
 * updates-disabled-layers does, and spies on shell.openExternal.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const REFUSAL = /auto-update is disabled in this fork/;

// ── renderer harness ───────────────────────────────────────────────────────────────────────────
let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, {
  useState: hook('useState'), useEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo')
});
REACT.default = REACT;

function mount(Comp) {
  const slots = [], effects = [];
  let i = 0, e = 0, dirty = false, tree = null;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }];
    },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup };
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn()
  };
  const render = () => {
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0;
      H = fake;
      try { tree = Comp({}); } finally { H = null; }
      for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
      if (!dirty) return tree;
    }
    throw new Error('render loop');
  };
  render();
  return { render, get tree() { return tree; } };
}
const settle = async () => { for (let n = 0; n < 5; n++) await new Promise((r) => setImmediate(r)); };

function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  findAll(node.props.children, pred, out);
  return out;
}
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join(' ');
  return node.props ? text(node.props.children) : '';
}
const byTestId = (tree, id) => findAll(tree, (n) => n.props['data-testid'] === id);

/** t() that shows which key rendered, with its params — so an assertion names the key, not the English. */
const t = (key, p) => (p ? `${key}${JSON.stringify(p)}` : key);

function loadComponent(file, exportName, { disabled }) {
  const abs = path.resolve(root, file);
  const out = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: abs
  });
  const STUBS = {
    react: REACT,
    'react-i18next': { useTranslation: () => ({ t }), Trans: (p) => p.children ?? null },
    './PixelButton': { PixelButton: function PixelButton(p) { return p.children; } },
    '@shared/buildFlags': { UPDATES_DISABLED: disabled },
    '@/design/skin': { useAppSkin: () => 'office' }
  };
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
    if (request.startsWith('@shared/')) return loadTs(`src/shared/${request.slice(8)}.ts`);
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports[exportName];
}

function fakeCth({ current = { state: 'idle' }, answer = { ok: false, error: 'auto-update is disabled in this fork (see UPDATES_DISABLED in updater.ts)' } } = {}) {
  const calls = [];
  const reply = (name) => async (...a) => { calls.push([name, ...a]); return answer; };
  return {
    calls,
    platform: 'linux', arch: 'x64',
    onUpdateStatus: () => () => {},
    updateCurrent: async () => current,
    updateCheckNow: reply('check'),
    updateDownload: reply('download'),
    updateRestartAndInstall: reply('restart'),
    updateOpenRelease: reply('openRelease')
  };
}

async function mountSection({ disabled, cth }) {
  globalThis.__APP_VERSION__ = '9.8.7';
  globalThis.window = { cth };
  const Section = loadComponent('src/renderer/src/components/UpdatesSection.tsx', 'UpdatesSection', { disabled });
  const h = mount(Section);
  await settle();
  h.render();
  return h;
}

// ── Settings → Updates ─────────────────────────────────────────────────────────────────────────
test('Settings, updates disabled: no "checked every 6 hours" promise — the manual-updates reason instead', async () => {
  const h = await mountSection({ disabled: true, cth: fakeCth() });
  const all = text(h.tree);
  assert.match(all, /updatesSection\.disabledDetail/, all);
  assert.doesNotMatch(all, /updatesSection\.idleDetail/, 'the idle detail promises automatic checks this build never runs');
});

test('Settings, updates disabled: the Check button is drawn DISABLED with the reason as its tooltip', async () => {
  const h = await mountSection({ disabled: true, cth: fakeCth() });
  const [btn] = byTestId(h.tree, 'update-action');
  assert.ok(btn, 'the action button is still drawn (it names what a working build would do)');
  assert.equal(btn.props.disabled, true, 'an enabled button here is a click main will refuse');
  assert.equal(btn.props.title, 'updatesSection.disabledDetail');
});

test('Settings, updates disabled: no "download manually" button even when a status names a newer version', async () => {
  const cur = { state: 'available-manual', version: '9.9.0', url: 'https://github.com/x/y/releases/tag/v9.9.0' };
  const h = await mountSection({ disabled: true, cth: fakeCth({ current: cur }) });
  const all = text(h.tree);
  assert.doesNotMatch(all, /updatesSection\.downloadManually/, 'the manual download goes through update:openRelease, which this build refuses');
});

test('CONTROL, updates enabled: the idle detail and an enabled Check button come back — the flag decides', async () => {
  const h = await mountSection({ disabled: false, cth: fakeCth() });
  const all = text(h.tree);
  assert.match(all, /updatesSection\.idleDetail/);
  assert.doesNotMatch(all, /updatesSection\.disabledDetail/);
  const [btn] = byTestId(h.tree, 'update-action');
  assert.equal(btn.props.disabled, false);
});

test('Settings: a REFUSED action ({ ok:false }) is shown, not dropped — with main\'s own reason', async () => {
  for (const disabled of [true, false]) {
    const cth = fakeCth();
    const h = await mountSection({ disabled, cth });
    assert.deepEqual(byTestId(h.tree, 'update-refusal'), [], 'nothing refused yet');
    const [btn] = byTestId(h.tree, 'update-action');
    btn.props.onClick();
    await settle();
    h.render();
    assert.deepEqual(cth.calls.map((c) => c[0]), ['check'], 'the click really asked main');
    const [shown] = byTestId(h.tree, 'update-refusal');
    assert.ok(shown, `disabled=${disabled}: the refusal vanished — a click that did nothing looks like "no update found"`);
    assert.match(text(shown), /updatesSection\.refused/);
    assert.match(text(shown), REFUSAL, 'main\'s reason is carried through, not replaced by a generic line');
  }
});

test('CONTROL: an ACCEPTED action ({ ok:true }) shows no refusal line', async () => {
  const cth = fakeCth({ answer: { ok: true } });
  const h = await mountSection({ disabled: false, cth });
  byTestId(h.tree, 'update-action')[0].props.onClick();
  await settle();
  h.render();
  assert.deepEqual(byTestId(h.tree, 'update-refusal'), []);
});

// ── title-bar chip ─────────────────────────────────────────────────────────────────────────────
async function mountBadge({ disabled }) {
  globalThis.__APP_VERSION__ = '9.8.7';
  globalThis.window = { cth: fakeCth() };
  const Badge = loadComponent('src/renderer/src/components/UpdateBadge.tsx', 'UpdateBadge', { disabled });
  const h = mount(Badge);
  await settle();
  h.render();
  return findAll(h.tree, (n) => n.type === 'button')[0];
}

test('title-bar chip, updates disabled: not a "click to check" button; its tooltip says updates are manual', async () => {
  const btn = await mountBadge({ disabled: true });
  assert.ok(btn, 'the version chip is still drawn');
  assert.equal(btn.props.disabled, true);
  assert.match(btn.props.title, /^updatesSection\.disabledBadgeTitle/);
  assert.match(btn.props['aria-label'], /^updatesSection\.disabledBadgeTitle/);
});

test('CONTROL, title-bar chip with updates enabled: clickable, with the check tooltip', async () => {
  const btn = await mountBadge({ disabled: false });
  assert.equal(btn.props.disabled, false);
  assert.match(btn.props.title, /^updateState\.chip\.idleTitle/);
});

// ── the copy exists in every locale ────────────────────────────────────────────────────────────
test('the new strings exist in all four locales, and the refusal line carries the message', () => {
  for (const code of ['en', 'es-AR', 'zh-CN', 'ar']) {
    const s = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8')).updatesSection;
    for (const k of ['disabledDetail', 'disabledBadgeTitle', 'refused', 'refusedUnknown']) assert.ok(s[k], `${code}: updatesSection.${k}`);
    assert.match(s.refused, /\{\{message\}\}/, `${code}: refused must interpolate main's reason`);
    assert.match(s.disabledBadgeTitle, /\{\{v\}\}/, `${code}: the chip still names the version`);
    assert.doesNotMatch(s.disabledDetail, /6/, `${code}: the disabled detail must not repeat the 6-hour promise`);
  }
});

// ── main: update:openRelease no longer reaches upstream ────────────────────────────────────────
test('main: update:openRelease refuses while updates are disabled — shell.openExternal is never called', async () => {
  const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 't911-'));
  const handlers = new Map();
  const opened = [];
  const electronStub = {
    app: { isPackaged: true, getVersion: () => '0.4.658', getPath: () => USER_DATA },
    ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn); } },
    shell: { openExternal: (u) => { opened.push(u); return Promise.resolve(); } }
  };
  const electronPath = require.resolve('electron');
  const prev = require.cache[electronPath];
  require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, children: [], paths: [], exports: electronStub };
  const https = require('node:https');
  const realRequest = https.request;
  https.request = () => { const req = { on() { return req; }, end() {}, destroy() {}, setTimeout() { return req; } }; return req; };
  try {
    const { initAutoUpdater } = loadTs('src/main/updater.ts');
    initAutoUpdater(() => ({ send() {} }));
    const fn = handlers.get('update:openRelease');
    assert.ok(fn, 'the handler stays registered, so the renderer never calls a missing one');
    const upstream = [
      undefined,
      'https://github.com/chaitanyagiri/munder-difflin/releases/latest',
      'https://github.com/chaitanyagiri/munder-difflin/releases/download/v0.4.659/Munder-Difflin-0.4.659-linux-x86_64.AppImage'
    ];
    for (const url of upstream) {
      const out = await fn({}, url);
      assert.equal(out.ok, false, `openRelease(${url}) must refuse`);
      assert.match(out.error, REFUSAL, 'it names why, like the other three handlers');
    }
    assert.deepEqual(opened, [], 'nothing may be handed to the browser — every URL this opener builds is upstream\'s');
    assert.match(fs.readFileSync(path.join(USER_DATA, 'updater.log'), 'utf8'), /update:openRelease refused/);
  } finally {
    https.request = realRequest;
    if (prev) require.cache[electronPath] = prev; else delete require.cache[electronPath];
    fs.rmSync(USER_DATA, { recursive: true, force: true });
  }
});
