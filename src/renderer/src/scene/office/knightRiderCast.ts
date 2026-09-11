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

import type { Texture } from 'pixi.js';
import { getCastFrames, type OfficeCharacterName } from './cast';
import type { ThemeCast, ThemeCastMember } from './themeRegistry';

export type KnightRiderCharacterName =
  | 'devon-miles' | 'michael-knight' | 'bonnie-barstow' | 'rc3'
  | 'april-curtis' | 'wilton-knight' | 'elliot-sykes' | 'stevie';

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

export const KR_CAST_BY_NAME: Record<KnightRiderCharacterName, ThemeCastMember> =
  Object.fromEntries(KNIGHT_RIDER_CAST.map((c) => [c.name, c])) as
    Record<KnightRiderCharacterName, ThemeCastMember>;

/** Michael Knight, not Devon — mirrors cast.ts's own convention: seat 0 /
 *  the god is the "boss" by construction, but `defaultCharacter` there is
 *  'jim' (a regular, not the boss either), the everyman fallback avatar for
 *  a freshly-added agent. Michael is the closest equivalent here. */
export const KR_DEFAULT_CHARACTER: KnightRiderCharacterName = 'michael-knight';

/** PLACEHOLDER mapping — see the file header. Arbitrary by list position:
 *  KNIGHT_RIDER_CAST[i] borrows OFFICE_CAST[i]'s already-rendered frames. */
const BORROWED_FRAME_SOURCE: Record<KnightRiderCharacterName, OfficeCharacterName> = {
  'devon-miles': 'michael',
  'michael-knight': 'jim',
  'bonnie-barstow': 'pam',
  'rc3': 'dwight',
  'april-curtis': 'kevin',
  'wilton-knight': 'angela',
  'elliot-sykes': 'oscar',
  'stevie': 'stanley'
};

/** Same 3-row x 7-frame shape as cast.ts's getCastFrames, because this IS
 *  that function underneath — see the file header for why. An unrecognized
 *  name falls back to the default character's borrowed frames rather than
 *  throwing, matching themeLoader's "never break the floor" convention. */
export function getKnightRiderCastFrames(name: string): Promise<Texture[][]> {
  const officeName =
    BORROWED_FRAME_SOURCE[name as KnightRiderCharacterName] ??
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
