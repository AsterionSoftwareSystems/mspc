'use strict';

/**
 * t-589 — the first Stapler: a floating, always-on-top puck with a ring of four
 * actions. mic and screen reach Michael; camera and eye are shown disabled.
 *
 * What these tests hold:
 *   - the puck page has NO network (CSP connect-src 'none', no network API in its code)
 *     and talks to main only through its own four-call preload;
 *   - main answers a puck call only when it comes from the puck, and the puck's
 *     session grants the mic alone, audio-only, only while the Stapler is on;
 *   - mic: Stapler off or no Groq key → no transcription call at all; a transcript is
 *     queued for Michael exactly as typed;
 *   - screen: saved under <hive>/stapler/screenshots and attached with the composer's
 *     own "Attached files:" convention;
 *   - off by default and one hook in index.ts (the Settings toggle and its copy:
 *     test/t589-stapler-settings.test.cjs).
 *
 * What they do NOT hold (named, not faked): that a real microphone, a real Groq call
 * or a real compositor behaves — the transcriber, capturer and delivery are injected
 * here. The real-window half is test/t589-stapler.electron.test.cjs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadTs = require('./load-ts.cjs');
const S = loadTs('src/shared/stapler.ts');
const core = loadTs('src/main/staplerCore.ts');

// ─── geometry ───────────────────────────────────────────────────────────────
test('t589: the ring opens and closes around the puck\'s centre, and a saved spot is only trusted when it is a real rect', () => {
  const rest = { x: 100, y: 200, width: S.PUCK_COLLAPSED, height: S.PUCK_COLLAPSED };
  const open = S.resizeAroundCenter(rest, S.PUCK_EXPANDED);
  assert.deepEqual(open, { x: 100 + 38 - 108, y: 200 + 38 - 108, width: 216, height: 216 });
  assert.deepEqual(S.resizeAroundCenter(open, S.PUCK_COLLAPSED), rest, 'closing puts it back exactly');
  const area = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(S.defaultPuckBounds(area), { x: 1920 - 76 - 24, y: 1080 - 76 - 24, width: 76, height: 76 }, 'first placement: bottom-right');
  assert.deepEqual(S.clampToArea({ x: 5000, y: -40, width: 76, height: 76 }, area), { x: 1920 - 76, y: 0, width: 76, height: 76 });
  assert.equal(S.readSavedBounds(null), null);
  assert.equal(S.readSavedBounds({ x: 1, y: 2, width: 'a', height: 3 }), null);
  assert.equal(S.readSavedBounds({ x: 1, y: 2, width: 0, height: 3 }), null);
  assert.equal(S.readSavedBounds({ x: 1, y: NaN, width: 5, height: 3 }), null);
  assert.deepEqual(S.readSavedBounds({ x: 1, y: 2, width: 5, height: 3 }), { x: 1, y: 2, width: 5, height: 3 });
});

// ─── permission ─────────────────────────────────────────────────────────────
test('t589: the puck\'s session grants the microphone only — audio-only, only while the Stapler is on', () => {
  assert.equal(S.allowPuckPermission('media', true, ['audio']), true);
  assert.equal(S.allowPuckPermission('media', true, undefined), true, 'a permission CHECK names no type');
  assert.equal(S.allowPuckPermission('media', false, ['audio']), false, 'off → no mic');
  assert.equal(S.allowPuckPermission('media', true, ['audio', 'video']), false, 'camera is not built: a request with video is refused');
  assert.equal(S.allowPuckPermission('media', true, ['video']), false);
  for (const p of ['clipboard-sanitized-write', 'display-capture', 'notifications', 'geolocation', 'openExternal']) {
    assert.equal(S.allowPuckPermission(p, true, undefined), false, `${p} is refused`);
  }
});

// ─── messages ───────────────────────────────────────────────────────────────
test('t589: a dictation lands as typed; a screenshot uses the composer\'s own attachment convention', () => {
  assert.equal(S.staplerMessage({ kind: 'dictation', text: 'check the build' }), 'check the build');
  const body = S.staplerMessage({ kind: 'screenshot', path: '/h/hive/stapler/screenshots/shot.png', name: 'shot.png' });
  assert.match(body, /\n\nAttached files:\n- \/h\/hive\/stapler\/screenshots\/shot\.png \(shot\.png\)$/);
  const composer = read('src/renderer/src/components/MessageQueueComposer.tsx');
  assert.ok(composer.includes("'Attached files:\\n'") && composer.includes('`- ${a.path} (${a.name})`'),
    'the composer still writes attachments this way — if it changes, change staplerMessage with it');
  assert.equal(S.screenshotFileName(new Date(Date.UTC(2026, 8, 13, 20, 17, 55, 67))), 'shot-20260913-201755-067.png');
  assert.equal(S.pickMichael([{ id: 'a' }, { id: 'god', isGod: true }]).id, 'god');
  assert.equal(S.pickMichael([{ id: 'a' }, { id: 'b', isGod: false }]), null, 'a floor without Michael says so');
});

test('t589: the ring is mic, screen, camera, eye — camera and eye shown but disabled', () => {
  assert.deepEqual(S.PUCK_ACTIONS.map((a) => [a.id, a.enabled]), [['mic', true], ['screen', true], ['camera', false], ['eye', false]]);
});

// ─── mic ────────────────────────────────────────────────────────────────────
function micDeps(over = {}) {
  const calls = { transcribe: [], deliver: [] };
  const d = {
    config: { staplerEnabled: true, groqApiKey: 'gsk_x', freeflowModel: 'whisper-large-v3' },
    transcribe: async (o) => { calls.transcribe.push(o); return { ok: true, text: 'hola Michael' }; },
    deliver: async (b) => { calls.deliver.push(b); return { ok: true }; },
    ...over
  };
  return { d, calls };
}
const audio = () => new Uint8Array([1, 2, 3]).buffer;

test('t589 mic: off, or no Groq key, never reaches the transcriber', async () => {
  for (const config of [{ staplerEnabled: false, groqApiKey: 'gsk_x' }, {}, { staplerEnabled: true }]) {
    const { d, calls } = micDeps({ config });
    const r = await core.dictateToMichael({ audio: audio(), mimeType: 'audio/webm' }, d);
    assert.equal(r.ok, false);
    assert.equal(calls.transcribe.length, 0, `no network call for ${JSON.stringify(config)}`);
    assert.equal(calls.deliver.length, 0);
  }
  const { d, calls } = micDeps();
  assert.deepEqual(await core.dictateToMichael({ audio: 'nope' }, d), { ok: false, error: 'no audio' });
  assert.equal(calls.transcribe.length, 0);
});

test('t589 mic: the transcript is queued for Michael once, with Free Flow\'s key and model', async () => {
  const { d, calls } = micDeps();
  const r = await core.dictateToMichael({ audio: audio(), mimeType: 'audio/ogg' }, d);
  assert.deepEqual(r, { ok: true, text: 'hola Michael' });
  assert.equal(calls.transcribe.length, 1);
  assert.equal(calls.transcribe[0].apiKey, 'gsk_x');
  assert.equal(calls.transcribe[0].model, 'whisper-large-v3');
  assert.equal(calls.transcribe[0].filename, 'stapler.ogg');
  assert.deepEqual(calls.deliver, ['hola Michael']);
});

test('t589 mic: every failure comes back to the puck as an error, never a silent success', async () => {
  let m = micDeps({ transcribe: async () => ({ ok: false, error: 'Groq 401: invalid_api_key' }) });
  assert.deepEqual(await core.dictateToMichael({ audio: audio() }, m.d), { ok: false, error: 'Groq 401: invalid_api_key' });
  assert.equal(m.calls.deliver.length, 0);
  m = micDeps({ transcribe: async () => { throw new Error('boom'); } });
  assert.deepEqual(await core.dictateToMichael({ audio: audio() }, m.d), { ok: false, error: 'boom' });
  m = micDeps({ deliver: async () => ({ ok: false, error: 'Michael is not on this floor' }) });
  assert.deepEqual(await core.dictateToMichael({ audio: audio() }, m.d), { ok: false, error: 'Michael is not on this floor', text: 'hola Michael' },
    'a transcript that could not be delivered is still shown, so it is not lost');
});

// ─── screen ─────────────────────────────────────────────────────────────────
function shotDeps(over = {}) {
  const calls = { capture: 0, save: [], deliver: [] };
  const d = {
    staplerOn: true,
    hiveRoot: '/h/hive',
    now: () => new Date(Date.UTC(2026, 8, 13, 20, 17, 55, 67)),
    capture: async () => { calls.capture++; return new Uint8Array([0x89, 0x50, 0x4e, 0x47]); },
    save: (dir, name, png) => { calls.save.push({ dir, name, bytes: png.byteLength }); },
    join: (...p) => path.posix.join(...p),
    deliver: async (b) => { calls.deliver.push(b); return { ok: true }; },
    ...over
  };
  return { d, calls };
}

test('t589 screen: saved under <hive>/stapler/screenshots and attached to a message to Michael', async () => {
  const { d, calls } = shotDeps();
  const r = await core.screenshotToMichael(d);
  assert.deepEqual(r, { ok: true, path: '/h/hive/stapler/screenshots/shot-20260913-201755-067.png' });
  assert.deepEqual(calls.save, [{ dir: '/h/hive/stapler/screenshots', name: 'shot-20260913-201755-067.png', bytes: 4 }]);
  assert.equal(calls.deliver.length, 1);
  assert.ok(calls.deliver[0].endsWith('Attached files:\n- /h/hive/stapler/screenshots/shot-20260913-201755-067.png (shot-20260913-201755-067.png)'));
});

test('t589 screen: off / no hive capture nothing; an empty or failed capture or save sends nothing', async () => {
  let s = shotDeps({ staplerOn: false });
  assert.equal((await core.screenshotToMichael(s.d)).ok, false);
  assert.equal(s.calls.capture, 0, 'off → the screen is never read');
  s = shotDeps({ hiveRoot: null });
  assert.deepEqual(await core.screenshotToMichael(s.d), { ok: false, error: 'no hive is open' });
  assert.equal(s.calls.capture, 0);
  s = shotDeps({ capture: async () => new Uint8Array(0) });
  assert.deepEqual(await core.screenshotToMichael(s.d), { ok: false, error: 'the screen capture came back empty' });
  assert.equal(s.calls.save.length + s.calls.deliver.length, 0);
  s = shotDeps({ capture: async () => { throw new Error('portal refused'); } });
  assert.deepEqual(await core.screenshotToMichael(s.d), { ok: false, error: 'could not capture the screen: portal refused' });
  s = shotDeps({ save: () => { throw new Error('EACCES'); } });
  assert.deepEqual(await core.screenshotToMichael(s.d), { ok: false, error: 'could not save the screenshot: EACCES' });
  assert.equal(s.calls.deliver.length, 0, 'nothing is attached that was not saved');
});

// ─── the puck page: no network ──────────────────────────────────────────────
test('t589: the puck page has no network — CSP connect-src \'none\' and no remote source anywhere', () => {
  const html = read('src/renderer/puck.html');
  const m = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(m, 'the puck page carries a CSP');
  const csp = Object.fromEntries(m[1].split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const [k, ...v] = d.split(/\s+/); return [k, v.join(' ')]; }));
  assert.equal(csp['default-src'], "'none'");
  assert.equal(csp['connect-src'], "'none'");
  assert.equal(csp['script-src'], "'self'");
  assert.doesNotMatch(m[1], /https?:|wss?:|\*/, 'no remote host, no wildcard');
});

test('t589: the puck\'s code uses no network API and asks the mic for audio only', () => {
  const dir = path.join(root, 'src/renderer/src/puck');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.includes('main.ts'));
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const api of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'window.cth', 'RTCPeerConnection']) {
      assert.ok(!src.includes(api), `${f} uses ${api}`);
    }
  }
  const main = read('src/renderer/src/puck/main.ts');
  assert.deepEqual(main.match(/getUserMedia\([^)]*\)/g), ['getUserMedia({ audio: true })']);
  assert.ok(!/video/.test(main), 'no video capture in the puck');
});

// ─── the puck's preload: four calls, nothing else ───────────────────────────
test('t589: the puck\'s preload exposes exactly the four puck calls, on the pinned channels, importing only electron', () => {
  const src = read('src/preload/stapler.ts');
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((x) => x[1]);
  assert.deepEqual(imports, ['electron'], 'a sandboxed preload cannot load a shared chunk');
  assert.equal((src.match(/exposeInMainWorld\(/g) || []).length, 1);
  assert.match(src, /exposeInMainWorld\('stapler', stapler\)/);
  const channels = [...src.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((x) => x[1]).sort();
  assert.deepEqual(channels, Object.values(S.STAPLER_PUCK_CHANNELS).sort());
  assert.ok(!/ipcRenderer\.(send|on|once|sendSync)\(/.test(src), 'no other way out of the puck');
});

// ─── main: the window and its calls ─────────────────────────────────────────
test('t589: the puck window is transparent, frameless, always on top, sandboxed, in its own session', () => {
  const o = S.puckWindowOptions('/x/preload/stapler.js', { x: 1, y: 2, width: 76, height: 76 });
  assert.equal(o.transparent, true);
  assert.equal(o.frame, false);
  assert.equal(o.alwaysOnTop, true);
  assert.equal(o.skipTaskbar, true);
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.equal(o.webPreferences.partition, 'stapler', 'not the app\'s session, not persisted');
  assert.equal(o.webPreferences.preload, '/x/preload/stapler.js');
  const main = read('src/main/stapler.ts');
  assert.match(main, /puckWindowOptions\(join\(__dirname, '\.\.\/preload\/stapler\.js'\)/);
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(main, /on\('will-navigate', \(e\) => e\.preventDefault\(\)\)/);
});

test('t589: main answers each puck call only when it comes from the puck', () => {
  const main = read('src/main/stapler.ts');
  const handlers = [...main.matchAll(/ipcMain\.handle\(CH\.(\w+),/g)].map((x) => x[1]).sort();
  assert.deepEqual(handlers, Object.keys(S.STAPLER_PUCK_CHANNELS).sort());
  const blocks = main.split('ipcMain.handle(CH.').slice(1);
  for (const b of blocks) {
    const name = b.slice(0, b.indexOf(','));
    const head = b.slice(0, 200);
    assert.ok(head.includes('fromPuck(evt)'), `${name} checks the sender`);
  }
  assert.match(main, /evt\.sender === puck\.webContents/);
  assert.match(main, /if \(!r\.noMichael\) break;/, 'a window that timed out is not followed by a second window (no double send)');
});

test('t589: the app window\'s half of the delivery uses the shared channels and Michael\'s own queue', () => {
  const preload = read('src/preload/index.ts');
  assert.ok(preload.includes(`ipcRenderer.on('${S.STAPLER_DELIVER_CHANNEL}'`));
  assert.ok(preload.includes(`ipcRenderer.send('${S.STAPLER_DELIVERED_CHANNEL}'`));
  const hook = read('src/renderer/src/stapler/useStaplerInbox.ts');
  assert.match(hook, /st\.enqueueMessage\(michael\.id, body\)/);
  assert.match(read('src/renderer/src/App.tsx'), /\n  useStaplerInbox\(\);\n/);
});

// ─── off by default, one toggle, one hook ───────────────────────────────────
test('t589: off by default, and main\'s change is one hook in index.ts', () => {
  const config = read('src/main/config.ts');
  assert.match(config, /\n  staplerEnabled: false,\n/);
  for (const f of ['src/main/config.ts', 'src/preload/index.ts', 'src/renderer/src/store/config.ts']) {
    assert.match(read(f), /staplerEnabled\?: boolean;/, `${f} declares the flag`);
  }
  const index = read('src/main/index.ts');
  assert.equal((index.match(/initStapler\(/g) || []).length, 1);
  assert.ok(!/'stapler:/.test(index), 'the puck\'s channels live in stapler.ts, not index.ts');
  const vite = read('electron.vite.config.ts');
  assert.match(vite, /stapler: resolve\(__dirname, 'src\/preload\/stapler\.ts'\)/);
  assert.match(vite, /puck: resolve\(__dirname, 'src\/renderer\/puck\.html'\)/);
});
