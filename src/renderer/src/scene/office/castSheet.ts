// Cast sprites from PNG sheets — the pure half of the loader (t-466).
//
// The format is the one Oscar measured in the engine for Nicolás's Knight Rider
// art (t-464; references/knight-rider/template/SPEC.md, outside the repo):
//   <id>.png           126 × 96 — 3 rows × 7 columns of 18 × 32 cells
//                      row 0 down (facing camera), row 1 up (back), row 2 right
//                      (left is the engine mirroring row 2); columns in the
//                      same order CharacterSprite plays getCastFrames' rows
//   <id>-portrait.png  18 × 28 — the card / picker portrait
// So a sheet sliced here IS a getCastFrames grid: same rows, same columns, same
// cell size (SCENE_W × SCENE_H in portraitArt.ts, pinned by the test).
//
// No DOM and no Pixi on purpose: this works on RGBA bytes, so the test drives the
// real code on the real template files. The pixels are copied untouched — no
// premultiply, no colour work — because the art is 0/255-alpha pixel art and a
// soft edge the artist did not draw would be a lie about their file.

export const CELL_W = 18;
export const CELL_H = 32;
export const SHEET_COLS = 7;
export const SHEET_ROWS = 3;
export const SHEET_W = CELL_W * SHEET_COLS; // 126
export const SHEET_H = CELL_H * SHEET_ROWS; // 96
export const PORTRAIT_FILE_W = 18;
export const PORTRAIT_FILE_H = 28;

/** Cut a 126 × 96 RGBA sheet into rows[3][7] of 18 × 32 RGBA cells, in the
 *  sheet's own row/column order. Anything that is not exactly that size returns
 *  null — the caller falls back rather than slicing a wrong-shaped file into
 *  frames that would be quietly off by a pixel row. */
export function sliceCastSheet(
  rgba: ArrayLike<number>, width: number, height: number
): Uint8ClampedArray[][] | null {
  if (width !== SHEET_W || height !== SHEET_H || rgba.length !== width * height * 4) return null;
  const rows: Uint8ClampedArray[][] = [];
  for (let r = 0; r < SHEET_ROWS; r++) {
    const row: Uint8ClampedArray[] = [];
    for (let c = 0; c < SHEET_COLS; c++) {
      const cell = new Uint8ClampedArray(CELL_W * CELL_H * 4);
      for (let y = 0; y < CELL_H; y++) {
        const src = ((r * CELL_H + y) * SHEET_W + c * CELL_W) * 4;
        for (let i = 0; i < CELL_W * 4; i++) cell[y * CELL_W * 4 + i] = rgba[src + i];
      }
      row.push(cell);
    }
    rows.push(row);
  }
  return rows;
}

export function isPortraitFile(width: number, height: number): boolean {
  return width === PORTRAIT_FILE_W && height === PORTRAIT_FILE_H;
}

export interface CastArt { sheet?: string; portrait?: string }

/** Find a character's files among bundled assets (path → url, as import.meta.glob
 *  returns them). `ids` are tried in order, so a character can be found by its
 *  engine id ("devon-miles.png") or by the short name the SPEC gives the artist
 *  ("devon.png") — the files work as dropped, with no renaming step. Missing
 *  files are simply absent from the result: that is the fallback signal. */
export function castArtFor(ids: readonly string[], urls: Record<string, string>): CastArt {
  const byFile = new Map<string, string>();
  for (const [p, url] of Object.entries(urls)) byFile.set(p.slice(p.lastIndexOf('/') + 1), url);
  const art: CastArt = {};
  for (const id of ids) {
    art.sheet ??= byFile.get(`${id}.png`);
    art.portrait ??= byFile.get(`${id}-portrait.png`);
  }
  return art;
}
