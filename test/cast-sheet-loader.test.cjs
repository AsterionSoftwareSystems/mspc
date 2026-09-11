'use strict';

/**
 * A CAST PNG SHEET BECOMES THE SAME FRAME GRID THE ENGINE DRAWS. (t-466)
 *
 * Nicolás is drawing the Knight Rider 8 as PNG sheets in the format Oscar
 * measured in the engine (t-464, references/knight-rider/template/SPEC.md):
 * <id>.png 126x96 = 3 rows x 7 columns of 18x32 cells, <id>-portrait.png 18x28.
 * castSheet.ts cuts the sheet; knightRiderCast.ts feeds the cells to Pixi, or
 * falls back to the borrowed Office frames when a character has no PNG.
 *
 * The strongest check here is not a count: example-filled.png is Michael
 * (Office) drawn BY THE ENGINE in that format, so slicing it must give back,
 * byte for byte, the engine's own sceneFrameBufs('michael') — which pins cell
 * size, row order (down, up, right) and column order in one comparison, against
 * the thing the sheet has to replace.
 *
 * The four fixtures are COPIES of Oscar's template files (t-464), kept in
 * test/fixtures/cast-sheet/ so the test is hermetic: every NIGHTLY control runs in
 * an isolated clone, and reading them from references/ next to the repo made that
 * clone show 4 phantom reds (t-385). None is character art for the new cast: two
 * are fully transparent grids, and the two examples are Michael (Office) as the
 * engine renders him — fork-original, not LimeZu. A missing fixture still fails
 * loudly (ENOENT) rather than skipping: a detector that cannot see the case is not
 * evidence of absence.
 *
 * WHAT THIS DOES NOT PROVE: the browser half — the <img> load, the
 * createImageBitmap/canvas read-back, Pixi textures and the console warning on a
 * failed load — runs only in the renderer, and is pinned here as source text
 * (last test), which is weaker than running it. Vite's glob of the assets folder
 * is checked on a built copy, not here. How the art looks is Nicolás's call.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const loadTs = require('./load-ts.cjs');

const sheet = loadTs('src/renderer/src/scene/office/castSheet.ts');
const art = loadTs('src/renderer/src/scene/office/portraitArt.ts');
const TEMPLATE = path.join(__dirname, 'fixtures', 'cast-sheet');

/** Minimal PNG reader for what the template uses: 8-bit RGBA, not interlaced.
 *  Anything else throws — a decoder that guessed would make every assertion
 *  below about its guess, not about the file. */
function readPng(file) {
  const b = fs.readFileSync(path.join(TEMPLATE, file));
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file}: not a PNG`);
  let off = 8, w = 0, h = 0; const idat = [];
  while (off < b.length) {
    const len = b.readUInt32BE(off), type = b.toString('ascii', off + 4, off + 8), data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error(`${file}: only 8-bit RGBA non-interlaced`);
    } else if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * 4, out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4] : 0, up = y ? out[(y - 1) * stride + x] : 0, c = y && x >= 4 ? out[(y - 1) * stride + x - 4] : 0;
      const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c);
      const pred = [0, a, up, (a + up) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? up : c][f];
      if (pred === undefined) throw new Error(`${file}: filter ${f}`);
      out[y * stride + x] = (line[x] + pred) & 255;
    }
  }
  return { data: out, width: w, height: h };
}

test('the sheet geometry is the engine\'s: an 18x32 cell is SCENE_W x SCENE_H, the portrait is PORTRAIT_W x PORTRAIT_H', () => {
  assert.equal(sheet.CELL_W, art.SCENE_W);
  assert.equal(sheet.CELL_H, art.SCENE_H);
  assert.equal(sheet.PORTRAIT_FILE_W, art.PORTRAIT_W);
  assert.equal(sheet.PORTRAIT_FILE_H, art.PORTRAIT_H);
  assert.deepEqual([sheet.SHEET_W, sheet.SHEET_H, sheet.SHEET_ROWS, sheet.SHEET_COLS], [126, 96, 3, 7]);
});

test('the blank template slices into 3 rows x 7 cells of 18x32, fully transparent', () => {
  const png = readPng('template-sprite-blank.png');
  const rows = sheet.sliceCastSheet(png.data, png.width, png.height);
  assert.ok(rows, 'the blank template is refused');
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.length, 7);
    for (const cell of row) {
      assert.equal(cell.length, 18 * 32 * 4);
      for (let i = 3; i < cell.length; i += 4) assert.equal(cell[i], 0);
    }
  }
});

test('example-filled.png slices back into the engine\'s own Michael frames, byte for byte', () => {
  const png = readPng('example-filled.png');
  const rows = sheet.sliceCastSheet(png.data, png.width, png.height);
  const { front, back } = art.sceneFrameBufs('michael');
  const eq = (a, b, what) => assert.ok(Buffer.from(a).equals(Buffer.from(b)), what);
  // The engine's getCastFrames grid: rows [down=front, up=back, right=front],
  // columns [stand, stepL, stepR, then stand x4].
  const want = [front, back, front];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 7; c++) eq(rows[r][c], want[r][c < 3 ? c : 0], `row ${r} col ${c} differs from the engine`);
  }
  // Presence: the frames are real art, not two empty buffers that happen to match.
  const opaque = rows[0][0].filter((_, i) => i % 4 === 3 && rows[0][0][i] === 255).length;
  assert.ok(opaque > 100, `only ${opaque} opaque pixels in Michael's standing frame`);
  assert.ok(!Buffer.from(rows[0][0]).equals(Buffer.from(rows[1][0])), 'front and back must differ, or row order is untested');
});

test('row and column order, on a sheet where every cell carries its own coordinates', () => {
  // example-filled.png cannot pin ROW order on its own: its row 2 is a copy of
  // row 0 (today's engine reuses the front view for the side row) and row 1 sits
  // in the middle, so reversing the rows gives back the very same grid. Measured:
  // a reversed-rows mutation passed every other test in this file. Here each cell
  // is painted R=row, G=column, so any reorder of either axis shows up.
  const buf = new Uint8Array(126 * 96 * 4);
  for (let y = 0; y < 96; y++) for (let x = 0; x < 126; x++) {
    const i = (y * 126 + x) * 4;
    buf[i] = Math.floor(y / 32); buf[i + 1] = Math.floor(x / 18); buf[i + 2] = 7; buf[i + 3] = 255;
  }
  const rows = sheet.sliceCastSheet(buf, 126, 96);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 7; c++) {
    const cell = rows[r][c];
    for (let i = 0; i < cell.length; i += 4) {
      if (cell[i] !== r || cell[i + 1] !== c) assert.fail(`cell [${r}][${c}] holds pixels of sheet cell [${cell[i]}][${cell[i + 1]}]`);
    }
  }
});

test('alpha passes through untouched: 0/255 in, the same 0/255 out, every byte copied', () => {
  const png = readPng('example-filled.png');
  const rows = sheet.sliceCastSheet(png.data, png.width, png.height);
  const seen = new Set();
  for (let r = 0; r < 3; r++) for (let c = 0; c < 7; c++) {
    const cell = rows[r][c];
    for (let y = 0; y < 32; y++) for (let x = 0; x < 18; x++) for (let k = 0; k < 4; k++) {
      const v = cell[(y * 18 + x) * 4 + k];
      assert.equal(v, png.data[((r * 32 + y) * 126 + c * 18 + x) * 4 + k]);
      if (k === 3) seen.add(v);
    }
  }
  assert.deepEqual([...seen].sort((a, b) => a - b), [0, 255], 'both alpha values present, nothing in between');
});

test('a file of the wrong size is refused, not sliced; the portrait size is recognized', () => {
  const portrait = readPng('template-portrait-blank.png');
  assert.equal(sheet.sliceCastSheet(portrait.data, portrait.width, portrait.height), null);
  assert.equal(sheet.sliceCastSheet(new Uint8Array(126 * 95 * 4), 126, 95), null, 'one row short');
  assert.equal(sheet.sliceCastSheet(new Uint8Array(10), 126, 96), null, 'buffer shorter than it claims');
  for (const f of ['template-portrait-blank.png', 'example-portrait.png']) {
    const p = readPng(f);
    assert.equal(sheet.isPortraitFile(p.width, p.height), true, f);
  }
  const s = readPng('example-filled.png');
  assert.equal(sheet.isPortraitFile(s.width, s.height), false);
});

test('files are found by engine id or by the SPEC short name; a missing file is the fallback signal', () => {
  const urls = {
    '../../assets/cast/knight-rider/devon.png': 'u:devon',
    '../../assets/cast/knight-rider/devon-portrait.png': 'u:devon-p',
    '../../assets/cast/knight-rider/rc3.png': 'u:rc3',
    '../../assets/cast/knight-rider/chuck-wallyburton-portrait.png': 'u:chuck-p'
  };
  assert.deepEqual(sheet.castArtFor(['devon-miles', 'devon'], urls), { sheet: 'u:devon', portrait: 'u:devon-p' });
  assert.deepEqual(sheet.castArtFor(['rc3', 'rc3'], urls), { sheet: 'u:rc3', portrait: undefined });
  assert.deepEqual(sheet.castArtFor(['chuck-wallyburton', 'chuck'], urls), { sheet: undefined, portrait: 'u:chuck-p' });
  // The fallback: nothing bundled, nothing found.
  assert.deepEqual(sheet.castArtFor(['michael-knight', 'michael'], {}), { sheet: undefined, portrait: undefined });
  // An engine-id file wins over a short-name one.
  assert.equal(sheet.castArtFor(['devon-miles', 'devon'], { ...urls, 'x/devon-miles.png': 'u:long' }).sheet, 'u:long');
  // "devon-portrait.png" is never mistaken for a sheet, nor "devon.png" for a portrait.
  assert.equal(sheet.castArtFor(['devon'], { 'x/devon-portrait.png': 'p' }).sheet, undefined);
});

test('the renderer wiring: bundled from the assets folder, sheet cells become textures, no PNG keeps the borrowed frames', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/scene/office/knightRiderCast.ts'), 'utf8');
  assert.match(src, /import\.meta\.glob\('\.\.\/\.\.\/assets\/cast\/knight-rider\/\*\.png'/);
  assert.match(src, /if \(!sheet\) return getCastFrames\(borrowedName\(name\)\);/, 'no sheet → borrowed Office frames');
  assert.match(src, /sliceCastSheet\(data, width, height\)/);
  assert.match(src, /rows\.map\(\(row\) => row\.map\(bufToTexture\)\)/);
  assert.match(src, /\.catch\([\s\S]{0,200}?return getCastFrames\(borrowedName\(name\)\)/, 'a failed load also falls back');
  assert.match(src, /await paintCastPortrait\(ctx, borrowedName\(name\), scale\)/, 'no portrait → borrowed portrait');
  // t-466 kept the theme unregistered; t-499 registered it (on the office map, as a
  // placeholder) — so this now pins that the loader above is what that theme draws with.
  const reg = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/scene/office/themeRegistry.ts'), 'utf8');
  const themeId = reg.match(/export type ThemeId =[\s\S]*?;/)[0];
  const themes = reg.match(/export const THEMES[\s\S]*?\n\};/)[0];
  assert.match(themes, /office: OFFICE_THEME/, 'presence: the THEMES block was actually found');
  assert.match(themeId, /'knightrider'/, 'ThemeId names Knight Rider (t-499)');
  assert.match(themes, /knightrider: KNIGHT_RIDER_THEME/, 'THEMES registers it (t-499)');
  assert.match(reg, /cast: KNIGHT_RIDER_THEME_CAST,/, 'with this module\'s cast');
});
