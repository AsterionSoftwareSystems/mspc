// The Office cast — roster metadata + sprite frames.
//
// Both the static portraits (cards / picker) and the in-scene walking sprites are
// now fully custom-drawn from the same per-character recipes in portraitArt.ts:
// the scene sprite reuses the portrait's exact head/face/clothing and adds legs,
// so an agent on the office floor looks identical to its card. The LimeZu base
// sheets are no longer used for the cast. See assets/ATTRIBUTION.md.

import { Texture } from 'pixi.js';
import { paintPortrait, sceneFrameBufs, SCENE_W, SCENE_H } from './portraitArt';

export type OfficeCharacterName =
  | 'michael' | 'jim' | 'pam' | 'dwight' | 'kevin' | 'angela'
  | 'oscar' | 'stanley' | 'phyllis' | 'andy' | 'kelly' | 'ryan'
  | 'toby' | 'creed' | 'meredith';

export interface CastMember {
  name: OfficeCharacterName;
  displayName: string;
  /** Signature accent color (hex) — used for the in-scene selection glow. */
  shirt: string;
  /** i18n key of the blurb shown when this character is picked (t-590 S10: `office.cast.<name>`, so the
   *  pickers' tooltip reads in the UI language). Display only — `displayName` is what gets matched. */
  blurbKey: string;
}

/** Selectable roster, in display order. */
export const OFFICE_CAST: CastMember[] = [
  { name: 'michael',  displayName: 'Michael',  shirt: '#5a6b8c', blurbKey: 'office.cast.michael' },
  { name: 'jim',      displayName: 'Jim',      shirt: '#6fa8dc', blurbKey: 'office.cast.jim' },
  { name: 'pam',      displayName: 'Pam',      shirt: '#9caf88', blurbKey: 'office.cast.pam' },
  { name: 'dwight',   displayName: 'Dwight',   shirt: '#b89b3e', blurbKey: 'office.cast.dwight' },
  { name: 'kevin',    displayName: 'Kevin',    shirt: '#4a7ab5', blurbKey: 'office.cast.kevin' },
  { name: 'angela',   displayName: 'Angela',   shirt: '#8a86a6', blurbKey: 'office.cast.angela' },
  { name: 'oscar',    displayName: 'Oscar',    shirt: '#7a4b6b', blurbKey: 'office.cast.oscar' },
  { name: 'stanley',  displayName: 'Stanley',  shirt: '#8c5a4b', blurbKey: 'office.cast.stanley' },
  { name: 'phyllis',  displayName: 'Phyllis',  shirt: '#b08bbf', blurbKey: 'office.cast.phyllis' },
  { name: 'andy',     displayName: 'Andy',     shirt: '#6fae6f', blurbKey: 'office.cast.andy' },
  { name: 'kelly',    displayName: 'Kelly',    shirt: '#d16ba5', blurbKey: 'office.cast.kelly' },
  { name: 'ryan',     displayName: 'Ryan',     shirt: '#3a3a44', blurbKey: 'office.cast.ryan' },
  { name: 'toby',     displayName: 'Toby',     shirt: '#9a8c5a', blurbKey: 'office.cast.toby' },
  { name: 'creed',    displayName: 'Creed',    shirt: '#6b7a4b', blurbKey: 'office.cast.creed' },
  { name: 'meredith', displayName: 'Meredith', shirt: '#b5544a', blurbKey: 'office.cast.meredith' },
];

export const CAST_BY_NAME: Record<OfficeCharacterName, CastMember> =
  Object.fromEntries(OFFICE_CAST.map((c) => [c.name, c])) as Record<OfficeCharacterName, CastMember>;

export const DEFAULT_CHARACTER: OfficeCharacterName = 'jim';

export function hexToNumber(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}

// ─── scene frames ────────────────────────────────────────────────────────────
const frameCache = new Map<OfficeCharacterName, Texture[][]>();

/** Exported for the PNG sheet loader (knightRiderCast.ts, t-466): a sliced sheet
 *  cell is the same SCENE_W × SCENE_H RGBA buffer, so it becomes a texture the
 *  same way. Office's own frames are unchanged. */
export function bufToTexture(buf: Uint8ClampedArray): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = SCENE_W; canvas.height = SCENE_H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(SCENE_W, SCENE_H);
  img.data.set(buf);
  ctx.putImageData(img, 0, 0);
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  return tex;
}

/**
 * Frame grid CharacterSprite expects: 3 rows (down, up, right) × 7 frames
 * [walk1, walk2, walk3, type1, type2, read1, read2]. We provide a front view
 * (down — and reused for the side row, so left/right walkers still show a face)
 * and a back view (up — agents seated facing their desk show their back). The
 * three walk frames are stand / step-left / step-right.
 */
export async function getCastFrames(name: OfficeCharacterName): Promise<Texture[][]> {
  const cached = frameCache.get(name);
  if (cached) return cached;
  const { front, back } = sceneFrameBufs(name);
  const toRow = (bufs: Uint8ClampedArray[]): Texture[] => {
    const [stand, stepL, stepR] = bufs.map(bufToTexture);
    return [stand, stepL, stepR, stand, stand, stand, stand];
  };
  const frontRow = toRow(front);
  const frames: Texture[][] = [frontRow, toRow(back), frontRow]; // down, up, right
  frameCache.set(name, frames);
  return frames;
}

/**
 * Paint a character's static portrait for cards / the picker (delegates to the
 * custom procedural composer in portraitArt.ts).
 */
export async function paintCastPortrait(
  ctx: CanvasRenderingContext2D,
  name: OfficeCharacterName,
  scale = 2,
): Promise<void> {
  paintPortrait(ctx, name, scale);
}
