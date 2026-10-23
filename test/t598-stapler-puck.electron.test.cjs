'use strict';
/**
 * t-598, in REAL Electron: the puck's real page and CSS, measured as Chromium lays them
 * out (test/fixtures/t589-stapler-puck-main.cjs):
 *   - the drag area: of every pixel of the 60 px disc, at least 70 % must be a drag area
 *     (before t-598 only the 7 px rim was — about 41 %), the centre a click target on
 *     the face, and the window's transparent corner draggable too;
 *   - lang/dir: en → ltr, es-AR → ltr, ar → rtl, from the words main hands over;
 *   - the compositor placement (mode ar): a non-focusable window whose ring opens by a
 *     resize only — as main does under Wayland — with the face staying put in its
 *     corner and every ring button inside the window.
 * On this machine's KDE Wayland session the window is a native Wayland one, so the
 * resize is the compositor's real one. NOT covered (named): a person dragging it, and
 * the compositor raising it from the tray — the checklist sent to Nicolás.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('./load-ts.cjs')('src/shared/stapler.ts');

const { spawnHeadless } = require('./fixtures/t2063-headless-preflight.cjs');

const electronBin = require('electron');
const fixture = path.join(__dirname, 'fixtures', 't589-stapler-puck-main.cjs');

function run(mode, timeoutMs = 45_000) {
  return new Promise((resolve) => {
    // t-2063 G3: every real launch goes through spawnHeadless — the one function allowed to build this env and
    // launch Electron directly, instead of something a text-pattern guardian would have to enumerate.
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

const runs = {};
const get = (mode) => (runs[mode] ??= run(mode));

// t-2063: :1 (this file's old DISPLAY default) is the human's own live
// desktop, not a floor Xvfb — see test/fixtures/t2063-headless-preflight.cjs's
// module doc. Reuses the real `get('on')` run (memoized — one actual boot) as
// the preflight: measured directly (same fixture as t589-stapler.electron.
// test.cjs), headless mode boots and exits 0 but the renderer script fails
// internally ("Script failed to execute"). Checking `res.error` here, exactly
// like the real assertions below do, catches that precisely.
// N1 (Kelly's review): pinned to the one known headless-renderer failure; any OTHER error fails the test
// instead of silently blending into the expected skip set (see t589-stapler.electron.test.cjs's twin).
const KNOWN_HEADLESS_RENDERER_ERROR = /Script failed to execute/;
let preflightPromise = null;
function preflight() {
  if (!preflightPromise) {
    preflightPromise = get('on').then((r) => {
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

for (const [mode, lang, dir] of [['on', 'en', 'ltr'], ['off', 'es-AR', 'ltr'], ['ar', 'ar', 'rtl']]) {
  test(`t598 real window (${lang}): most of the puck is a drag area, its centre a click target; lang=${lang} dir=${dir}`, async (ctx) => {
    const pre = await preflight();
    if (!pre.ok) return ctx.skip(pre.reason);
    const { res, out } = await get(mode);
    assert.ok(res && !res.error, `no RESULT; output:\n${out}`);
    assert.deepStrictEqual([res.doc.lang, res.doc.dir], [lang, dir]);
    assert.ok(res.drag.share >= 0.7, `only ${(res.drag.share * 100).toFixed(0)} % of the disc moves the puck`);
    assert.strictEqual(res.drag.centre, 'no-drag', 'the middle of the face is a click target');
    assert.strictEqual(res.drag.faceTarget, true, 'and that target is the face button');
    assert.strictEqual(res.drag.corner, 'drag', 'the transparent corner moves it too');
  });
}

// t-598b in the app layout (mode on); t-598c also under the compositor (mode ar), the
// non-focusable window where the ✕ is the only cancel besides a right-click.
const AR_CANCEL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/ar.json'), 'utf8')).stapler.cancel;
for (const [mode, placement, label] of [['on', 'app', 'Cancel the recording'], ['ar', 'compositor', AR_CANCEL]]) {
  test(`t598b/c real window (${placement}): a recording is cancelled with the pointer — the ✕ (shown only while recording) and a right-click on the face; nothing is transcribed`, async (ctx) => {
    const pre = await preflight();
    if (!pre.ok) return ctx.skip(pre.reason);
    const { res, out } = await get(mode);
    assert.ok(res && !res.error, `no RESULT; output:\n${out}`);
    assert.deepStrictEqual(res.cancels.map((c) => c.how), ['button', 'contextmenu'], `the cancel phase did not run: ${JSON.stringify(res.cancels)}`);
    const c0 = placement === 'compositor' ? S.PUCK_COLLAPSED / 2 : S.PUCK_EXPANDED / 2;
    const [dx, dy] = S.PUCK_CANCEL_OFFSET[placement];
    for (const c of res.cancels) {
      assert.deepStrictEqual(c.shown.display, 'block', `${c.how}: the ✕ is shown while recording`);
      assert.strictEqual(c.shown.topmost, true, `${c.how}: nothing covers it`);
      assert.strictEqual(c.shown.inWindow, true, `${c.how}: inside the open window`);
      assert.deepStrictEqual(c.shown.centre, [c0 + dx, c0 + dy], `${c.how}: where puckShape leaves it clickable`);
      assert.strictEqual(c.shown.region, 'no-drag', `${c.how}: a click, not a drag`);
      assert.strictEqual(c.shown.label, label, `${c.how}: labelled in the page's language`);
      assert.strictEqual(c.mode, 'idle', `${c.how}: back to idle`);
      assert.strictEqual(c.transcribed, 0, `${c.how}: nothing reached the transcriber`);
      assert.strictEqual(c.displayAfter, 'none', `${c.how}: the ✕ goes away`);
    }
  });
}

test('t598 real window, compositor placement (ar): not focusable; the ring opens by a resize, the face stays in its corner, every button inside', async (ctx) => {
  const pre = await preflight();
  if (!pre.ok) return ctx.skip(pre.reason);
  const { res, out } = await get('ar');
  assert.ok(res && !res.error, `no RESULT; output:\n${out}`);
  assert.strictEqual(res.doc.placement, 'compositor');
  assert.strictEqual(res.focusable, false);
  assert.deepStrictEqual(res.setExpanded, [true]);
  assert.deepStrictEqual(res.closed.size, [76, 76]);
  assert.deepStrictEqual(res.opened.size, [216, 216], 'the compositor applied the new size');
  assert.deepStrictEqual(res.closed.face, [38, 38]);
  assert.deepStrictEqual(res.opened.face, res.closed.face, 'the face did not move when the window grew from its top-left');
  for (const [l, t, r, b] of res.opened.acts) assert.ok(l >= 0 && t >= 0 && r <= 216 && b <= 216, `a ring button outside the window: ${[l, t, r, b]}`);
  assert.deepStrictEqual(res.ring.map((b) => b.label.length > 0), [true, true, true, true]);
  assert.ok(/[؀-ۿ]/.test(res.ring[0].label), `the labels are the Arabic words: ${res.ring[0].label}`);
});
