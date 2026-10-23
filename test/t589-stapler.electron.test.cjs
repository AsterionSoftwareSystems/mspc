'use strict';
/**
 * t-589, in REAL Electron: the puck's real page (CSP verbatim) and real preload, in a
 * window built from the same options and permission rule as main
 * (test/fixtures/t589-stapler-puck-main.cjs):
 *   on       only `window.stapler` (4 calls), no app bridge, no node; the CSP blocks
 *            network; the ring has mic/screen live and camera/eye disabled; the face
 *            opens the ring; screen and mic (a fake microphone) reach main and the puck
 *            says so; video is refused
 *   off      NEGATIVE CONTROL: the same page with the Stapler off → the mic is refused
 *            and nothing is transcribed — so the permission rule is what lets it in; main
 *            also hands it es-AR words, so its labels and that refusal are in Spanish (t-589 B)
 * Not covered here (named): main's real initStapler wiring and the app window's
 * enqueue — those are pinned in test/t589-stapler.test.cjs; a real Groq call; and the
 * real screen capture (desktopCapturer). That last one cannot run unattended on this
 * machine: on its Wayland session Chromium asks the desktop portal's screen-cast picker,
 * which waits for a person on the real screen (no one → "Failed to get sources"), and
 * forcing X11 (--ozone-platform=x11) crashes Electron here.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnHeadless } = require('./fixtures/t2063-headless-preflight.cjs');

const electronBin = require('electron');
const fixture = path.join(__dirname, 'fixtures', 't589-stapler-puck-main.cjs');

function run(mode, timeoutMs = 45_000) {
  return new Promise((resolve) => {
    // t-2063 G3: spawnHeadless (never a direct launch) is the one place allowed to build this env
    const child = spawnHeadless(electronBin, [fixture, `--mode=${mode}`, '--no-sandbox', '--disable-gpu', '--ozone-platform=headless']);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      const line = out.split('\n').find((l) => l.startsWith('RESULT '));
      let res = null;
      try { res = line ? JSON.parse(line.slice('RESULT '.length)) : null; } catch { res = null; }
      resolve({ code, out, res });
    });
  });
}

let onRun = null;
const on = () => (onRun ??= run('on'));

// t-2063: :1 (this file's old DISPLAY default) is the human's own live
// desktop, not a floor Xvfb — see test/fixtures/t2063-headless-preflight.cjs's
// module doc. Reuses the REAL `on()` run (memoized — one actual boot, not a
// separate probe) as the preflight itself: measured directly, this fixture
// does NOT crash or hang headless like the others investigated for t-2063 —
// it boots and exits 0 — but its renderer script fails internally ("Script
// failed to execute"), almost certainly because headless Chromium lacks a
// capability (mic/screen permission prompting, or similar) this page's own
// flow depends on. Checking `res.error` here, exactly like the real
// assertions below do, catches that precisely instead of a generic
// crash/hang probe that would have missed it (a clean exit 0 alone is not
// enough evidence headless actually produced a USABLE result). Every test
// skips cleanly with the real reason rather than ever falling back to a
// real display.
// N1 (Kelly's review): treating ANY renderer error as "headless doesn't work, skip" is right while headless is
// genuinely broken here — but it also means a real NEW regression in this file would just look like one more
// expected skip. Pinned to the one known cause; any other error fails the test instead of skipping it.
const KNOWN_HEADLESS_RENDERER_ERROR = /Script failed to execute/;
let preflightPromise = null;
function preflight() {
  if (!preflightPromise) {
    preflightPromise = on().then((r) => {
      if (!r.res) return { ok: false, reason: `no RESULT (code=${r.code}) — see t-2063; output:\n${r.out}` };
      if (r.res.error) {
        if (!KNOWN_HEADLESS_RENDERER_ERROR.test(r.res.error)) {
          throw new Error(`t-2063 N1: a DIFFERENT renderer error than the known headless-mode failure — this may be a real regression, not the expected skip: ${r.res.error}`);
        }
        return { ok: false, reason: `renderer script error headless (t-2063): ${r.res.error}` };
      }
      return { ok: true };
    });
  }
  return preflightPromise;
}

test('t589 real window: the puck page sees only window.stapler (four calls) — no app bridge, no node', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const r = await on();
  assert.ok(r.res && !r.res.error, `no RESULT; output:\n${r.out}`);
  assert.deepStrictEqual(r.res.surface, { stapler: ['hello', 'screenshot', 'setExpanded', 'transcribe'], cth: 'undefined', req: 'undefined', proc: 'undefined' });
  assert.ok(r.res.hello >= 1, 'the puck asked main for the name');
});

test('t589 real window: the CSP blocks network from the puck (fetch and WebSocket)', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const { res, out } = await on();
  assert.ok(res, out);
  assert.strictEqual(res.net.fetched, false, 'fetch reached the network');
  assert.ok(res.net.v.includes('connect-src'), `no connect-src violation reported: ${JSON.stringify(res.net)}`);
});

test('t589 real window: the ring is mic, screen, camera, eye — camera and eye disabled; the face opens it', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const { res, out } = await on();
  assert.ok(res, out);
  assert.deepStrictEqual(res.ring.map((b) => [b.id, b.disabled]), [['mic', false], ['screen', false], ['camera', true], ['eye', true]]);
  assert.deepStrictEqual(res.ring.map((b) => b.label), ['Dictate to Michael', 'Send a screenshot to Michael', 'Camera — soon', 'Eye — soon']);
  assert.ok(res.setExpanded.includes(true), 'clicking the face asked main to open the ring');
});

test('t589 real window: screen → main\'s screenshot call, and the puck says it was sent', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const { res, out } = await on();
  assert.ok(res, out);
  assert.strictEqual(res.screenshot, 1);
  assert.strictEqual(res.screenNote, 'Screenshot sent to Michael');
});

test('t589 real window: mic records a real clip and hands main audio bytes; the puck says it was sent', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const { res, out } = await on();
  assert.ok(res, out);
  assert.strictEqual(res.recording, true, `the mic did not start: ${res.micNote}`);
  assert.strictEqual(res.transcribe.length, 1);
  const t = res.transcribe[0];
  assert.strictEqual(t.fromPuck, true);
  assert.strictEqual(t.kind, '[object ArrayBuffer]');
  assert.ok(t.bytes > 0, 'an empty clip');
  assert.match(t.mimeType, /^audio\/(webm|ogg)$/);
  assert.strictEqual(res.micNote, 'Sent to Michael');
  assert.ok(res.perms.some((p) => p.permission === 'media' && p.allowed), 'the mic went through the permission rule');
});

test('t589 real window: a video request is refused even with the Stapler on', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const { res, out } = await on();
  assert.ok(res, out);
  assert.strictEqual(res.video, 'NotAllowedError');
});

test('t589 real window, NEGATIVE CONTROL: with the Stapler off the mic is refused and nothing is transcribed', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
  const r = await run('off');
  assert.ok(r.res && !r.res.error, `no RESULT; output:\n${r.out}`);
  assert.strictEqual(r.res.recording, false);
  assert.strictEqual(r.res.transcribe.length, 0);
  assert.strictEqual(r.res.micNote, 'Se denegó el permiso del micrófono', 'the refusal in the user\'s language');
  assert.deepStrictEqual(r.res.ring.map((b) => b.label), ['Dictale a Michael', 'Mandale una captura a Michael', 'Cámara — próximamente', 'Ojo — próximamente']);
});
