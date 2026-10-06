'use strict';
/**
 * t-2010: the main window fits the display it opens on. A fixed 1280x800 minimum was taller than a 1366x768
 * screen's work area, so the window was born bigger than the screen and could not be resized (the human's
 * Intel Mac). Executes the pure geometry module, and pins that createWindow uses it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { minSizeFor, fitSize, fitPosition, windowGeometryFor, MIN_WIN, DEFAULT_WIN, MIN_WIN_FLOOR } =
  loadTs('src/main/windowGeometry.ts');

const fitsIn = (s, wa) => s.width <= wa.width && s.height <= wa.height;

test('t-2010: the constants are the old ones plus the floor', () => {
  assert.deepEqual({ ...MIN_WIN }, { width: 1280, height: 800 });
  assert.deepEqual({ ...DEFAULT_WIN }, { width: 1440, height: 900 });
  assert.deepEqual({ ...MIN_WIN_FLOOR }, { width: 960, height: 600 });
});

test('t-2010: a 1366x768 Mac (menu bar + dock eat ~25 px and more): the minimum fits and leaves room to resize', () => {
  const wa = { x: 0, y: 25, width: 1366, height: 743 };
  const g = windowGeometryFor(null, wa);
  assert.deepEqual(g.min, { width: 1280, height: 600 }, 'width keeps 1280 (it fits); height drops to the floor');
  assert.ok(fitsIn(g.min, wa) && fitsIn(g.size, wa), 'both the minimum and the window fit the work area');
  assert.deepEqual(g.size, { width: 1366, height: 743 }, 'the 1440x900 default is clamped to the work area');
  assert.ok(g.size.height > g.min.height, 'there is room to resize vertically (the bug: none)');
  assert.equal(g.pos, null);
});

test('t-2010: 1920x1080: unchanged — 1280x800 minimum, 1440x900 default', () => {
  const wa = { x: 0, y: 0, width: 1920, height: 1040 };
  const g = windowGeometryFor(null, wa);
  assert.deepEqual(g.min, { width: 1280, height: 800 });
  assert.deepEqual(g.size, { width: 1440, height: 900 });
});

test('t-2010: a saved size bigger than this screen (from a big monitor) is clamped, and its position pulled inside', () => {
  const wa = { x: 0, y: 25, width: 1366, height: 743 };
  const g = windowGeometryFor({ x: 400, y: 300, width: 1800, height: 1000 }, wa);
  assert.deepEqual(g.size, { width: 1366, height: 743 });
  assert.deepEqual(g.pos, { x: 0, y: 25 }, 'a window as big as the work area sits at its origin');
  const h = windowGeometryFor({ x: 300, y: 200, width: 1300, height: 650 }, wa);
  assert.deepEqual(h.size, { width: 1300, height: 650 }, 'a saved size that fits is kept');
  assert.deepEqual(h.pos, { x: 66, y: 118 }, 'pulled left/up just enough to keep the right/bottom edge on screen');
});

test('t-2010: a saved size below the minimum is raised to it; on a second display the work-area offset is kept', () => {
  const wa = { x: 1920, y: 0, width: 2560, height: 1400 };
  const g = windowGeometryFor({ x: 2000, y: 100, width: 800, height: 500 }, wa);
  assert.deepEqual(g.size, { width: 1280, height: 800 });
  assert.deepEqual(g.pos, { x: 2000, y: 100 });
});

test('t-2010: edge cases: a work area smaller than the floor, and fractional sizes', () => {
  const tiny = { x: 0, y: 0, width: 800, height: 500 };
  assert.deepEqual(minSizeFor(tiny), { width: 800, height: 500 }, 'below the floor the work area itself is the minimum');
  assert.deepEqual(windowGeometryFor(null, tiny).size, { width: 800, height: 500 });
  assert.deepEqual(minSizeFor({ width: 1100.5, height: 700.9 }), { width: 960, height: 600 });
  assert.deepEqual(fitSize({ width: 1000.4, height: 650.6 }, { width: 960, height: 600 }, { width: 1100, height: 700 }),
    { width: 1000, height: 651 });
  assert.deepEqual(fitPosition({ x: -50, y: -50 }, { width: 100, height: 100 }, { x: 0, y: 0, width: 500, height: 500 }),
    { x: 0, y: 0 }, 'a position above/left of the work area is pulled in too');
});

test('t-2010: createWindow takes its size and minimum from windowGeometryFor on the matching display', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  assert.match(src, /import \{ windowGeometryFor \} from '\.\/windowGeometry';/);
  assert.match(src, /const fit = windowGeometryFor\(geom, display\.workArea\);/);
  assert.match(src, /minWidth: fit\.min\.width,\s*\n\s*minHeight: fit\.min\.height,/);
  assert.match(src, /width: fit\.size\.width,\s*\n\s*height: fit\.size\.height,/);
  assert.doesNotMatch(src, /MIN_WIN/, 'no fixed minimum is left in index.ts');
});
