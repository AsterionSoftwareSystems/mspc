// Knight Rider cast — the 8 FLAG staff Nicolás and god settled on for the
// theme's mobile-command-unit layout (t-456; the seat-count/layout proposal
// and the character-by-character sourcing both live in
// hive/research/munder-difflin/t456-elenco-knight-rider-kevin.md).
//
// Every name, blurb, and source is verified against the original 1982-86
// series (not a reboot/spinoff) — see that report for the episode-by-episode
// citations. Devon Miles occupies the god/boss seat; the other 7 are ordered
// by the iconicity ranking in the report, not by anything in this file.
//
// This is the cast slice of the Knight Rider theme. Since t-499 the theme IS
// registered (themeRegistry.ts, KNIGHT_RIDER_THEME) — on a PLACEHOLDER MAP: the
// office's map, tilesets and seats verbatim, because FLAG's own Tiled map and the
// tileset art the LimeZu "Modern Interiors" pack doesn't cover (t-452 §4) are a
// separate, much larger card. This file's `KNIGHT_RIDER_THEME_CAST` is the one
// field of that theme that is Knight Rider's own.
//
// PLACEHOLDER ART, same situation as Brooklyn 99 in themeRegistry.ts:
// portraitArt.ts's recipe engine is hard-typed to `OfficeCharacterName` and
// hand-drawn for the 15 Office characters specifically — drawing 8 new
// likenesses (Devon Miles, Michael Knight, etc.) is real character-art work
// this card cannot do blind, with no way to see the rendered pixels without
// running the app (out of bounds per boundary). Until someone draws real
// Knight Rider recipes, `getKnightRiderCastFrames` borrows an already-drawn
// Office silhouette per character — chosen ONLY by list position, not by any
// resemblance — so the roster renders something correctly-shaped today
// instead of nothing. Swapping in real portraits later touches only
// `BORROWED_FRAME_SOURCE` (and eventually replaces this file's getFrames
// with a real recipe engine); the roster data below (names, blurbs, colors)
// is already real Knight Rider data, not placeholder.
//
// CORE vs BENCH: `KNIGHT_RIDER_CAST` is exactly the 8 Nicolás and god settled
// on — a `primarySeatNames` list of that same length is the plan for a future
// map (t-456 report), one desk per core member. `KNIGHT_RIDER_BENCH` holds
// characters that exist in the pickable roster WITHOUT a dedicated desk —
// Stevie today, moved there (not deleted — client rule "no quitar nada",
// t-367) when Chuck Wallyburton took her seat in the core 8, to match
// Nicolás's art sheet. This split is possible because the engine already
// decouples cast size from seat count: `ThemeCast.byName` is a plain lookup
// keyed by whatever character name an agent was given at creation time
// (AddAgentModal's character picker), and `primarySeatNames` is a list of map
// spawn-point NAMES (physical desks) that OfficeFloor.tsx claims independently
// — a seat is assigned by availability, never by which character occupies it
// (verified reading OfficeFloor.tsx's `claimSeat`). Two things already prove
// this works with a size mismatch in production: Office ships 15 named cast
// members against 16 `primarySeatNames` (already uneven, the other direction),
// and OfficeFloor.tsx's seat list itself has a built-in overflow tier
// (`addZoneSeats('boardroom')`, "conference room overflow") for when there are
// more AGENTS than named desks. A bench character needing no desk of its own
// is the same kind of slack the engine already relies on, just on the cast
// side instead of the seat side.

//
// REAL ART, WHEN IT EXISTS (t-466): Nicolás is drawing the 8 as PNG sheets in
// the format Oscar measured (t-464, references/knight-rider/template/SPEC.md).
// Any character whose PNG is bundled from src/renderer/src/assets/cast/
// knight-rider/ uses it — scene sheet and portrait separately — and every other
// character keeps the borrowed Office frames below. So the art plugs in by
// copying files, with no code change, one character at a time.

import type { Texture } from 'pixi.js';
import { bufToTexture, getCastFrames, paintCastPortrait, type OfficeCharacterName } from './cast';
import { castArtFor, isPortraitFile, sliceCastSheet, PORTRAIT_FILE_W, PORTRAIT_FILE_H } from './castSheet';
import type { ThemeCast, ThemeCastMember } from './themeRegistry';

export type KnightRiderCharacterName =
  | 'devon-miles' | 'michael-knight' | 'bonnie-barstow' | 'rc3'
  | 'april-curtis' | 'wilton-knight' | 'elliot-sykes' | 'chuck-wallyburton';

/** Bench characters: pickable, no dedicated seat. See the CORE vs BENCH note
 *  in the file header. */
export type KnightRiderBenchCharacterName = 'stevie';

/** The 8, in the iconicity order from the t-456 report (Devon first as the
 *  fixed boss seat, then the rest by episode count / narrative weight /
 *  cultural memorability, per that report's stated criterion). */
export const KNIGHT_RIDER_CAST: ThemeCastMember[] = [
  {
    name: 'devon-miles', displayName: 'Devon Miles', shirt: '#3a4a5c',
    blurb: 'FLAG director — runs the mission from the console'
  },
  {
    name: 'michael-knight', displayName: 'Michael Knight', shirt: '#1a1a22',
    blurb: "Field agent, partnered with KITT"
  },
  {
    name: 'bonnie-barstow', displayName: 'Bonnie Barstow', shirt: '#7a5a3a',
    blurb: "KITT's chief technician"
  },
  {
    name: 'rc3', displayName: 'RC3', shirt: '#8c4a2a',
    blurb: '"The Street Avenger" — mobile unit driver and mechanic'
  },
  {
    name: 'april-curtis', displayName: 'April Curtis', shirt: '#5a7a8c',
    blurb: "KITT's technician for a season"
  },
  {
    name: 'wilton-knight', displayName: 'Wilton Knight', shirt: '#4a4a52',
    blurb: "FLAG's founder — the voice behind every mission"
  },
  {
    name: 'elliot-sykes', displayName: 'Elliot Sykes', shirt: '#5a6a3a',
    blurb: 'FLAG engineer, clumsy but brilliant'
  },
  // Chuck Wallyburton — swapped in for Stevie (Nicolás, t-456): his art-sheet
  // cast lands on these exact 8, Chuck included. Verified: "Knight in
  // Disgrace", S3E7, aired 1984-11-18, played by Lee Ryan — Devon considers
  // Chuck as Michael's replacement after Michael is apparently dismissed from
  // FLAG. Persona per Nicolás's explicit rule: competent and legitimately
  // qualified, NOT written as stupid or incompetent — vain, overconfident,
  // over-enthusiastic, a comic foil KITT strongly dislikes.
  {
    name: 'chuck-wallyburton', displayName: 'Chuck Wallyburton', shirt: '#9a7a2a',
    blurb: 'Federal agent, genuinely capable — thinks he\'s cooler than he is; KITT can\'t stand him'
  }
];

/** Stevie (Stephanie Mason/March, Catherine Hickland) — moved to the bench
 *  when Chuck Wallyburton took her seat in the core 8 (Nicolás, t-456: his
 *  art sheet's 8 are Devon/Michael/Bonnie/RC3/April/Wilton/Elliot/Chuck, no
 *  Stevie). Client rule "no quitar nada" (t-367): she is NOT deleted, only
 *  moved — still pickable, just without a dedicated desk. Sourcing (3
 *  episodes across S1/S2/S4: "White Bird", "Let It Be Me", "The Scent of
 *  Roses") is in the t-456 report, unchanged by this move. */
export const KNIGHT_RIDER_BENCH: ThemeCastMember[] = [
  {
    name: 'stevie', displayName: 'Stevie', shirt: '#8a5a6a',
    blurb: "Recurring ally, Michael's on-and-off flame"
  }
];

/** Every pickable character — the 8 core plus the bench. This, not
 *  `KNIGHT_RIDER_CAST` alone, is what a future character picker (and
 *  `KNIGHT_RIDER_THEME_CAST.byName` below) should offer. */
export const KNIGHT_RIDER_ALL_CAST: ThemeCastMember[] = [...KNIGHT_RIDER_CAST, ...KNIGHT_RIDER_BENCH];

export const KR_CAST_BY_NAME: Record<
  KnightRiderCharacterName | KnightRiderBenchCharacterName, ThemeCastMember
> = Object.fromEntries(KNIGHT_RIDER_ALL_CAST.map((c) => [c.name, c])) as
  Record<KnightRiderCharacterName | KnightRiderBenchCharacterName, ThemeCastMember>;

/** Michael Knight, not Devon — mirrors cast.ts's own convention: seat 0 /
 *  the god is the "boss" by construction, but `defaultCharacter` there is
 *  'jim' (a regular, not the boss either), the everyman fallback avatar for
 *  a freshly-added agent. Michael is the closest equivalent here. */
export const KR_DEFAULT_CHARACTER: KnightRiderCharacterName = 'michael-knight';

/** Devon Miles in the boss's chair (t-500): Nicolás put him there when he settled
 *  the cast. God falls back to him on this theme instead of to Michael — only a
 *  FALLBACK: a Knight Rider character god was given by hand is kept. */
export const KR_GOD_CHARACTER: KnightRiderCharacterName = 'devon-miles';

/** PLACEHOLDER mapping — see the file header. Arbitrary by list position:
 *  KNIGHT_RIDER_ALL_CAST[i] borrows OFFICE_CAST[i]'s already-rendered frames
 *  (core 0-7, then the bench continuing the same count). Re-indexed when
 *  Chuck swapped into core position 7 and Stevie moved to bench position 8
 *  (Nicolás, t-456) — still no resemblance implied, purely positional. */
const BORROWED_FRAME_SOURCE: Record<
  KnightRiderCharacterName | KnightRiderBenchCharacterName, OfficeCharacterName
> = {
  'devon-miles': 'michael',
  'michael-knight': 'jim',
  'bonnie-barstow': 'pam',
  'rc3': 'dwight',
  'april-curtis': 'kevin',
  'wilton-knight': 'angela',
  'elliot-sykes': 'oscar',
  'chuck-wallyburton': 'stanley',
  'stevie': 'phyllis'
};

type KrName = KnightRiderCharacterName | KnightRiderBenchCharacterName;

/** An unrecognized name falls back to the default character's borrowed frames
 *  rather than throwing, matching themeLoader's "never break the floor"
 *  convention. */
function borrowedName(name: string): OfficeCharacterName {
  return BORROWED_FRAME_SOURCE[name as KrName] ?? BORROWED_FRAME_SOURCE[KR_DEFAULT_CHARACTER];
}

/** The short file names SPEC.md gives the artist (t-464), so Nicolás's files
 *  load exactly as dropped. The engine id is tried first. Stevie (bench) has no
 *  short name in the SPEC and is found by her engine id only. */
const SPEC_FILE_ID: Partial<Record<KrName, string>> = {
  'devon-miles': 'devon', 'michael-knight': 'michael', 'bonnie-barstow': 'bonnie', 'rc3': 'rc3',
  'april-curtis': 'april', 'wilton-knight': 'wilton', 'elliot-sykes': 'elliot', 'chuck-wallyburton': 'chuck'
};

/** Bundled by Vite from src/renderer/src/assets/cast/knight-rider/ (a hashed
 *  URL, or a data: URL under the inline limit — the renderer CSP's img-src
 *  allows both). Until the PNGs are copied in, this is {} and every character
 *  takes the borrowed fallback. */
const KR_ART_URLS = import.meta.glob('../../assets/cast/knight-rider/*.png', {
  eager: true, query: '?url', import: 'default'
}) as Record<string, string>;

function krArt(name: string) {
  if (!(name in KR_CAST_BY_NAME)) return {};
  const id = name as KrName;
  return castArtFor([id, SPEC_FILE_ID[id]].filter((s): s is string => !!s), KR_ART_URLS);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('failed to load ' + url.slice(0, 40)));
    img.src = url;
  });
}

/** The file's own pixels. colorSpaceConversion:'none' keeps an embedded
 *  gAMA/iCCP chunk from nudging the colours; 0/255 alpha survives the canvas's
 *  premultiply exactly, which is all this pixel art uses. */
async function readRgba(url: string): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const bmp = await createImageBitmap(await loadImage(url), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width; canvas.height = bmp.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
}

const sheetFrames = new Map<string, Promise<Texture[][]>>();

/** Same 3-row x 7-frame shape as cast.ts's getCastFrames. From the character's
 *  PNG sheet when one is bundled; otherwise — or if the file fails to load or is
 *  the wrong size, which is said in the console rather than drawn wrong — the
 *  borrowed Office frames, exactly as before t-466. */
export function getKnightRiderCastFrames(name: string): Promise<Texture[][]> {
  const { sheet } = krArt(name);
  if (!sheet) return getCastFrames(borrowedName(name));
  let frames = sheetFrames.get(sheet);
  if (!frames) {
    frames = readRgba(sheet)
      .then(({ data, width, height }) => {
        const rows = sliceCastSheet(data, width, height);
        if (!rows) throw new Error(`sheet is ${width}x${height}, expected 126x96`);
        return rows.map((row) => row.map(bufToTexture));
      })
      .catch((e: unknown) => {
        console.warn(`[knight-rider] ${name}: sheet not used (${e instanceof Error ? e.message : String(e)}); showing borrowed frames`);
        return getCastFrames(borrowedName(name));
      });
    sheetFrames.set(sheet, frames);
  }
  return frames;
}

/** Portrait for cards / the picker, at the same nearest-neighbour `scale`
 *  contract as cast.ts's paintCastPortrait: the character's 18x28 PNG when one is
 *  bundled, the borrowed Office portrait otherwise. SpritePortrait uses it for
 *  every Knight Rider character since t-499. (Nicolás's larger info-card art is a
 *  different thing — see knightRiderCardArt.ts.) */
export async function paintKnightRiderPortrait(
  ctx: CanvasRenderingContext2D, name: string, scale = 2
): Promise<void> {
  const { portrait } = krArt(name);
  if (portrait) {
    try {
      const img = await loadImage(portrait);
      if (!isPortraitFile(img.naturalWidth, img.naturalHeight)) {
        throw new Error(`portrait is ${img.naturalWidth}x${img.naturalHeight}, expected 18x28`);
      }
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, PORTRAIT_FILE_W * scale, PORTRAIT_FILE_H * scale);
      ctx.drawImage(img, 0, 0, PORTRAIT_FILE_W, PORTRAIT_FILE_H, 0, 0, PORTRAIT_FILE_W * scale, PORTRAIT_FILE_H * scale);
      return;
    } catch (e) {
      console.warn(`[knight-rider] ${name}: portrait not used (${e instanceof Error ? e.message : String(e)}); showing borrowed portrait`);
    }
  }
  await paintCastPortrait(ctx, borrowedName(name), scale);
}

/** The full `ThemeCast` shape — `KNIGHT_RIDER_THEME.cast` in themeRegistry.ts. */
export const KNIGHT_RIDER_THEME_CAST: ThemeCast = {
  byName: KR_CAST_BY_NAME as Record<string, ThemeCastMember>,
  getFrames: getKnightRiderCastFrames,
  defaultCharacter: KR_DEFAULT_CHARACTER,
  godCharacter: KR_GOD_CHARACTER
};
