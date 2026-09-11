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
// This is ONLY the cast slice of a Knight Rider ThemeConfig — there is no
// `mapRaw`/`tilesets`/seats/coffee/anchors/errandSpots/monitor/palette yet
// (that's a separate, much larger card: a new Tiled map for FLAG's trailer,
// plus tileset art the LimeZu "Modern Interiors" pack doesn't cover — see
// t-452 §4). `ThemeId` and `THEMES` in themeRegistry.ts are UNCHANGED: this
// module is not registered as a selectable theme, it just exists ready to be
// assigned to a future `KNIGHT_RIDER_THEME.cast` field.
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
// Chuck Wallyburton today. This split is possible because the engine already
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

import type { Texture } from 'pixi.js';
import { getCastFrames, type OfficeCharacterName } from './cast';
import type { ThemeCast, ThemeCastMember } from './themeRegistry';

export type KnightRiderCharacterName =
  | 'devon-miles' | 'michael-knight' | 'bonnie-barstow' | 'rc3'
  | 'april-curtis' | 'wilton-knight' | 'elliot-sykes' | 'stevie';

/** Bench characters: pickable, no dedicated seat. See the CORE vs BENCH note
 *  in the file header. */
export type KnightRiderBenchCharacterName = 'chuck-wallyburton';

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
  {
    name: 'stevie', displayName: 'Stevie', shirt: '#8a5a6a',
    blurb: "Recurring ally, Michael's on-and-off flame"
  }
];

/** Chuck Wallyburton (t-456, added by Nicolás after the core 8 were locked).
 *  Verified: "Knight in Disgrace", S3E7, aired 1984-11-18, played by Lee Ryan
 *  — Devon considers Chuck as Michael's replacement after Michael is
 *  apparently dismissed from FLAG. Persona per Nicolás's explicit rule:
 *  competent and legitimately qualified, NOT written as stupid or
 *  incompetent — vain, overconfident, over-enthusiastic, a comic foil KITT
 *  strongly dislikes. Bench, not core: a secondary field operative who
 *  sometimes runs his own missions, not one of the 8 desk-holders. */
export const KNIGHT_RIDER_BENCH: ThemeCastMember[] = [
  {
    name: 'chuck-wallyburton', displayName: 'Chuck Wallyburton', shirt: '#9a7a2a',
    blurb: 'Federal agent, genuinely capable — thinks he\'s cooler than he is; KITT can\'t stand him'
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

/** PLACEHOLDER mapping — see the file header. Arbitrary by list position:
 *  KNIGHT_RIDER_ALL_CAST[i] borrows OFFICE_CAST[i]'s already-rendered frames
 *  (core 0-7, then the bench continuing the same count — Chuck is index 8,
 *  so he borrows OFFICE_CAST[8] = 'phyllis'; still no resemblance implied). */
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
  'stevie': 'stanley',
  'chuck-wallyburton': 'phyllis'
};

/** Same 3-row x 7-frame shape as cast.ts's getCastFrames, because this IS
 *  that function underneath — see the file header for why. An unrecognized
 *  name falls back to the default character's borrowed frames rather than
 *  throwing, matching themeLoader's "never break the floor" convention. */
export function getKnightRiderCastFrames(name: string): Promise<Texture[][]> {
  const officeName =
    BORROWED_FRAME_SOURCE[name as KnightRiderCharacterName | KnightRiderBenchCharacterName] ??
    BORROWED_FRAME_SOURCE[KR_DEFAULT_CHARACTER];
  return getCastFrames(officeName);
}

/** The full `ThemeCast` shape, ready to assign to a future
 *  `KNIGHT_RIDER_THEME.cast` — nothing else in this module needs to change
 *  for that assignment to typecheck once the rest of the theme exists. */
export const KNIGHT_RIDER_THEME_CAST: ThemeCast = {
  byName: KR_CAST_BY_NAME as Record<string, ThemeCastMember>,
  getFrames: getKnightRiderCastFrames,
  defaultCharacter: KR_DEFAULT_CHARACTER
};
