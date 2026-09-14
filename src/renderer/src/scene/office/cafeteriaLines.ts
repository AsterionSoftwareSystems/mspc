// Cafeteria small-talk — The Office edition.
//
// The cast ARE Dunder Mifflin (see cast.ts), so an agent's coffee break is an
// excuse for a one-liner in character. Two kinds of line:
//   • solo  — one quip shown above a single agent at a break spot
//   • pair  — a two-beat exchange between two agents at the same table
//
// Lines are kept short so they fit the ThoughtBubble (≈MAX_WIDTH). Character
// keys match OfficeCharacterName; anyone without bespoke lines falls back to the
// shared GENERIC pool so the floor never feels empty.
//
// t-590c: every pool holds i18n KEYS (cafeteria.*), written out one by one so
// static t('…') scans see each of them; the words live in the locales. The
// pickers return a key and OfficeFloor resolves it with t() when it is shown.
// Pool sizes, order and beat counts are exactly the old ones — selection depends
// on nothing else. The 48 identical punchlines share cafeteria.twss.punchline,
// and the lines that name the boss say {{godName}} (an i18next default variable).

import type { OfficeCharacterName } from './cast';

/** Where an agent is lingering — picks a contextual line pool. */
export type BreakSpot = 'coffee' | 'vending' | 'snack' | 'table';

const pick = <T,>(arr: readonly T[], seed: number): T =>
  arr[((seed % arr.length) + arr.length) % arr.length];

// ─── solo lines, by spot ─────────────────────────────────────────────────────

const COFFEE: readonly string[] = [
  'cafeteria.spot.coffee.0',
  'cafeteria.spot.coffee.1',
  'cafeteria.spot.coffee.2',
  'cafeteria.spot.coffee.3',
  'cafeteria.spot.coffee.4',
  'cafeteria.spot.coffee.5',
];

const VENDING: readonly string[] = [
  'cafeteria.spot.vending.0',
  'cafeteria.spot.vending.1',
  'cafeteria.spot.vending.2',
  'cafeteria.spot.vending.3',
  'cafeteria.spot.vending.4',
  'cafeteria.spot.vending.5',
];

const SNACK: readonly string[] = [
  'cafeteria.spot.snack.0',
  'cafeteria.spot.snack.1',
  'cafeteria.spot.snack.2',
  'cafeteria.spot.snack.3',
  'cafeteria.spot.snack.4',
];

const TABLE: readonly string[] = [
  'cafeteria.spot.table.0',
  'cafeteria.spot.table.1',
  'cafeteria.spot.table.2',
  'cafeteria.spot.table.3',
  'cafeteria.spot.table.4',
  'cafeteria.spot.table.5',
];

const SPOT_POOL: Record<BreakSpot, readonly string[]> = {
  coffee: COFFEE, vending: VENDING, snack: SNACK, table: TABLE,
};

// ─── character flavour — overrides the generic pool when present ─────────────

const BY_CHARACTER: Partial<Record<OfficeCharacterName, readonly string[]>> = {
  michael:  ['cafeteria.character.boss.0', 'cafeteria.character.boss.1', 'cafeteria.character.boss.2', 'cafeteria.character.boss.3'],
  dwight:   ['cafeteria.character.dwight.0', 'cafeteria.character.dwight.1', 'cafeteria.character.dwight.2', 'cafeteria.character.dwight.3', 'cafeteria.character.dwight.4'],
  jim:      ['cafeteria.character.jim.0', 'cafeteria.character.jim.1', 'cafeteria.character.jim.2', 'cafeteria.character.jim.3'],
  pam:      ['cafeteria.character.pam.0', 'cafeteria.character.pam.1', 'cafeteria.character.pam.2'],
  kevin:    ['cafeteria.character.kevin.0', 'cafeteria.character.kevin.1', 'cafeteria.character.kevin.2', 'cafeteria.character.kevin.3'],
  angela:   ['cafeteria.character.angela.0', 'cafeteria.character.angela.1', 'cafeteria.character.angela.2'],
  oscar:    ['cafeteria.character.oscar.0', 'cafeteria.character.oscar.1', 'cafeteria.character.oscar.2'],
  stanley:  ['cafeteria.character.stanley.0', 'cafeteria.character.stanley.1', 'cafeteria.character.stanley.2', 'cafeteria.character.stanley.3'],
  phyllis:  ['cafeteria.character.phyllis.0', 'cafeteria.character.phyllis.1'],
  andy:     ['cafeteria.character.andy.0', 'cafeteria.character.andy.1', 'cafeteria.character.andy.2'],
  kelly:    ['cafeteria.character.kelly.0', 'cafeteria.character.kelly.1', 'cafeteria.character.kelly.2'],
  ryan:     ['cafeteria.character.ryan.0', 'cafeteria.character.ryan.1', 'cafeteria.character.ryan.2'],
  toby:     ['cafeteria.character.toby.0', 'cafeteria.character.toby.1', 'cafeteria.character.toby.2'],
  creed:    ['cafeteria.character.creed.0', 'cafeteria.character.creed.1', 'cafeteria.character.creed.2'],
  meredith: ['cafeteria.character.meredith.0', 'cafeteria.character.meredith.1'],
};

/** A solo break-room line's i18n key. Character flavour ~60% of the time, else the line
 *  fits the spot the agent is standing at. `seed` keeps it deterministic per
 *  call site (avoids Math.random, which Pixi/Electron CSP-safe code prefers). */
export function pickSoloLine(character: string, spot: BreakSpot, seed: number): string {
  // A non-Office character (Knight Rider, t-499) has no flavour lines: spot lines only.
  const flavour = (BY_CHARACTER as Partial<Record<string, readonly string[]>>)[character];
  if (flavour && seed % 5 < 3) return pick(flavour, Math.floor(seed / 5));
  return pick(SPOT_POOL[spot], seed);
}

// ─── paired exchanges (two agents at one table) ──────────────────────────────
//
// Each exchange is a list of beats that ALTERNATE between the two agents:
// beat[0] = the speaker who sat down, beat[1] = their table-mate, beat[2] =
// speaker again, and so on. The director plays them out one beat at a time.
// Lines are trimmed to fit the thought cloud; longer ones auto-truncate.

type Exchange = readonly string[];

// Generic banter — works between any two agents (they're all Dunder Mifflin).
const EXCHANGES: readonly Exchange[] = [
  ['cafeteria.exchange.0.0', 'cafeteria.exchange.0.1', 'cafeteria.exchange.0.2'],
  ['cafeteria.exchange.1.0', 'cafeteria.exchange.1.1', 'cafeteria.exchange.1.2'],
  ['cafeteria.exchange.2.0', 'cafeteria.exchange.2.1', 'cafeteria.exchange.2.2'],
  ['cafeteria.exchange.3.0', 'cafeteria.exchange.3.1'],
  ['cafeteria.exchange.4.0', 'cafeteria.exchange.4.1', 'cafeteria.exchange.4.2'],
  ['cafeteria.exchange.5.0', 'cafeteria.exchange.5.1', 'cafeteria.exchange.5.2'],
  ['cafeteria.exchange.6.0', 'cafeteria.exchange.6.1', 'cafeteria.exchange.6.2'],
  ['cafeteria.exchange.7.0', 'cafeteria.exchange.7.1'],
  ['cafeteria.exchange.8.0', 'cafeteria.exchange.8.1', 'cafeteria.exchange.8.2'],
  ['cafeteria.exchange.9.0', 'cafeteria.exchange.9.1', 'cafeteria.exchange.9.2'],
  ['cafeteria.exchange.10.0', 'cafeteria.exchange.10.1'],
  ['cafeteria.exchange.11.0', 'cafeteria.exchange.11.1', 'cafeteria.exchange.11.2'],
  ['cafeteria.exchange.12.0', 'cafeteria.exchange.12.1', 'cafeteria.exchange.12.2', 'cafeteria.exchange.12.3'],
  ['cafeteria.exchange.13.0', 'cafeteria.exchange.13.1', 'cafeteria.exchange.13.2'],
  ['cafeteria.exchange.14.0', 'cafeteria.exchange.14.1', 'cafeteria.exchange.14.2'],
  ['cafeteria.exchange.15.0', 'cafeteria.exchange.15.1', 'cafeteria.exchange.15.2'],
  ['cafeteria.exchange.16.0', 'cafeteria.exchange.16.1', 'cafeteria.exchange.16.2'],
  ['cafeteria.exchange.17.0', 'cafeteria.exchange.17.1', 'cafeteria.exchange.17.2', 'cafeteria.exchange.17.3'],
  ['cafeteria.exchange.18.0', 'cafeteria.exchange.18.1', 'cafeteria.exchange.18.2', 'cafeteria.exchange.18.3'],
  ['cafeteria.exchange.19.0', 'cafeteria.exchange.19.1', 'cafeteria.exchange.19.2'],
  ['cafeteria.exchange.20.0', 'cafeteria.exchange.20.1', 'cafeteria.exchange.20.2'],
  ['cafeteria.exchange.21.0', 'cafeteria.exchange.21.1', 'cafeteria.exchange.21.2', 'cafeteria.exchange.21.3'],
  ['cafeteria.exchange.22.0', 'cafeteria.exchange.22.1', 'cafeteria.exchange.22.2', 'cafeteria.exchange.22.3'],
  ['cafeteria.exchange.23.0', 'cafeteria.exchange.23.1', 'cafeteria.exchange.23.2'],
  ['cafeteria.exchange.24.0', 'cafeteria.exchange.24.1', 'cafeteria.exchange.24.2', 'cafeteria.exchange.24.3'],
  ['cafeteria.exchange.25.0', 'cafeteria.exchange.25.1', 'cafeteria.exchange.25.2', 'cafeteria.exchange.25.3'],
  ['cafeteria.exchange.26.0', 'cafeteria.exchange.26.1', 'cafeteria.exchange.26.2'],
  ['cafeteria.exchange.27.0', 'cafeteria.exchange.27.1', 'cafeteria.exchange.27.2', 'cafeteria.exchange.27.3'],
  ['cafeteria.exchange.28.0', 'cafeteria.exchange.28.1'],
  ['cafeteria.exchange.29.0', 'cafeteria.exchange.29.1', 'cafeteria.exchange.29.2', 'cafeteria.exchange.29.3'],
  ['cafeteria.exchange.30.0', 'cafeteria.exchange.30.1', 'cafeteria.exchange.30.2', 'cafeteria.exchange.30.3'],
  ['cafeteria.exchange.31.0', 'cafeteria.exchange.31.1'],
  ['cafeteria.exchange.32.0', 'cafeteria.exchange.32.1', 'cafeteria.exchange.32.2'],
  ['cafeteria.exchange.33.0', 'cafeteria.exchange.33.1', 'cafeteria.exchange.33.2'],
  ['cafeteria.exchange.34.0', 'cafeteria.exchange.34.1', 'cafeteria.exchange.34.2'],
  ['cafeteria.exchange.35.0', 'cafeteria.exchange.35.1', 'cafeteria.exchange.35.2'],
  ['cafeteria.exchange.36.0', 'cafeteria.exchange.36.1', 'cafeteria.exchange.36.2'],
  ['cafeteria.twss.punchline', 'cafeteria.exchange.37.1', 'cafeteria.exchange.37.2'],
  ['cafeteria.exchange.38.0', 'cafeteria.exchange.38.1', 'cafeteria.exchange.38.2'],
  ['cafeteria.exchange.39.0', 'cafeteria.exchange.39.1', 'cafeteria.exchange.39.2'],
  ['cafeteria.exchange.40.0', 'cafeteria.exchange.40.1', 'cafeteria.exchange.40.2'],
  ['cafeteria.exchange.41.0', 'cafeteria.exchange.41.1'],
  ['cafeteria.exchange.42.0', 'cafeteria.exchange.42.1', 'cafeteria.exchange.42.2', 'cafeteria.exchange.42.3'],
  ['cafeteria.exchange.43.0', 'cafeteria.exchange.43.1', 'cafeteria.exchange.43.2'],
  ['cafeteria.exchange.44.0', 'cafeteria.exchange.44.1', 'cafeteria.exchange.44.2', 'cafeteria.exchange.44.3'],
  ['cafeteria.exchange.45.0', 'cafeteria.exchange.45.1', 'cafeteria.exchange.45.2', 'cafeteria.exchange.45.3'],
  ['cafeteria.exchange.46.0', 'cafeteria.exchange.46.1', 'cafeteria.exchange.46.2'],
  ['cafeteria.exchange.47.0', 'cafeteria.exchange.47.1'],
  ['cafeteria.exchange.48.0', 'cafeteria.exchange.48.1'],
  ['cafeteria.exchange.49.0', 'cafeteria.exchange.49.1'],
];

// ─── "that's what she said" ──────────────────────────────────────────────────
//
// The office's favourite bit. These are generic (added to the shared pool
// below) so ANY two agents at a table can run them: whoever sits down first
// delivers the innocent setup (beat 0) and their table-mate lands the punchline
// (beat 1). Some carry the show's follow-up beats — a sheepish clarification and
// the inevitable "still counts." Setups are trimmed to fit the thought cloud.
const TWSS_EXCHANGES: readonly Exchange[] = [
  ['cafeteria.twss.0.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.1.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.2.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.3.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.4.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.5.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.6.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.7.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.8.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.9.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.10.0', 'cafeteria.twss.punchline', 'cafeteria.twss.10.2'],
  ['cafeteria.twss.11.0', 'cafeteria.twss.punchline', 'cafeteria.twss.11.2', 'cafeteria.twss.11.3'],
  ['cafeteria.twss.12.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.13.0', 'cafeteria.twss.punchline', 'cafeteria.twss.13.2', 'cafeteria.twss.13.3'],
  ['cafeteria.twss.14.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.15.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.16.0', 'cafeteria.twss.punchline', 'cafeteria.twss.16.2', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.17.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.18.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.19.0', 'cafeteria.twss.punchline', 'cafeteria.twss.19.2', 'cafeteria.twss.19.3'],
  ['cafeteria.twss.20.0', 'cafeteria.twss.punchline', 'cafeteria.twss.20.2', 'cafeteria.twss.20.3'],
  ['cafeteria.twss.21.0', 'cafeteria.twss.punchline', 'cafeteria.twss.21.2'],
  ['cafeteria.twss.22.0', 'cafeteria.twss.punchline', 'cafeteria.twss.22.2'],
  ['cafeteria.twss.23.0', 'cafeteria.twss.punchline', 'cafeteria.twss.23.2'],
  ['cafeteria.twss.24.0', 'cafeteria.twss.punchline', 'cafeteria.twss.24.2'],
  ['cafeteria.twss.25.0', 'cafeteria.twss.punchline'],
  ['cafeteria.twss.26.0', 'cafeteria.twss.punchline', 'cafeteria.twss.26.2', 'cafeteria.twss.26.3'],
  ['cafeteria.twss.27.0', 'cafeteria.twss.punchline', 'cafeteria.twss.27.2', 'cafeteria.twss.27.3'],
  ['cafeteria.twss.28.0', 'cafeteria.twss.punchline', 'cafeteria.twss.28.2', 'cafeteria.twss.28.3'],
  ['cafeteria.twss.29.0', 'cafeteria.twss.punchline', 'cafeteria.twss.29.2', 'cafeteria.twss.29.3'],
  ['cafeteria.twss.30.0', 'cafeteria.twss.punchline', 'cafeteria.twss.30.2', 'cafeteria.twss.30.3'],
  ['cafeteria.twss.31.0', 'cafeteria.twss.punchline', 'cafeteria.twss.31.2', 'cafeteria.twss.31.3'],
  ['cafeteria.twss.32.0', 'cafeteria.twss.punchline', 'cafeteria.twss.32.2'],
  ['cafeteria.twss.33.0', 'cafeteria.twss.punchline', 'cafeteria.twss.33.2', 'cafeteria.twss.33.3'],
  ['cafeteria.twss.34.0', 'cafeteria.twss.punchline', 'cafeteria.twss.34.2', 'cafeteria.twss.34.3'],
  ['cafeteria.twss.35.0', 'cafeteria.twss.punchline', 'cafeteria.twss.35.2', 'cafeteria.twss.35.3'],
  ['cafeteria.twss.36.0', 'cafeteria.twss.punchline', 'cafeteria.twss.36.2'],
  ['cafeteria.twss.37.0', 'cafeteria.twss.punchline', 'cafeteria.twss.37.2', 'cafeteria.twss.37.3'],
  ['cafeteria.twss.38.0', 'cafeteria.twss.punchline', 'cafeteria.twss.38.2', 'cafeteria.twss.38.3'],
  ['cafeteria.twss.39.0', 'cafeteria.twss.punchline', 'cafeteria.twss.39.2', 'cafeteria.twss.39.3'],
  ['cafeteria.twss.40.0', 'cafeteria.twss.40.1', 'cafeteria.twss.40.2'],
  ['cafeteria.twss.41.0', 'cafeteria.twss.41.1', 'cafeteria.twss.41.2'],
  ['cafeteria.twss.42.0', 'cafeteria.twss.42.1', 'cafeteria.twss.42.2'],
  ['cafeteria.twss.43.0', 'cafeteria.twss.43.1', 'cafeteria.twss.43.2'],
  ['cafeteria.twss.44.0', 'cafeteria.twss.punchline', 'cafeteria.twss.44.2', 'cafeteria.twss.44.3'],
  ['cafeteria.twss.45.0', 'cafeteria.twss.punchline', 'cafeteria.twss.45.2', 'cafeteria.twss.45.3'],
  ['cafeteria.twss.46.0', 'cafeteria.twss.punchline', 'cafeteria.twss.46.2', 'cafeteria.twss.46.3'],
  ['cafeteria.twss.47.0', 'cafeteria.twss.47.1', 'cafeteria.twss.punchline', 'cafeteria.twss.47.3', 'cafeteria.twss.47.4'],
  ['cafeteria.twss.48.0', 'cafeteria.twss.48.1', 'cafeteria.twss.48.2', 'cafeteria.twss.48.3', 'cafeteria.twss.48.4', 'cafeteria.twss.48.5'],
  ['cafeteria.twss.49.0', 'cafeteria.twss.49.1', 'cafeteria.twss.49.2', 'cafeteria.twss.punchline', 'cafeteria.twss.49.4'],
];

// Everything any table-mate pair can draw from.
const PAIR_POOL: readonly Exchange[] = [...EXCHANGES, ...TWSS_EXCHANGES];

// Keyed off the SPEAKER so, when the right character sits down first, they get
// to open with their signature bit.
const KEYED_EXCHANGES: Partial<Record<OfficeCharacterName, Exchange>> = {
  michael:  ['cafeteria.twss.punchline', 'cafeteria.keyed.boss.1'],
  dwight:   ['cafeteria.keyed.dwight.0', 'cafeteria.keyed.dwight.1'],
  kevin:    ['cafeteria.keyed.kevin.0', 'cafeteria.keyed.kevin.1'],
  kelly:    ['cafeteria.keyed.kelly.0', 'cafeteria.keyed.kelly.1'],
  oscar:    ['cafeteria.keyed.oscar.0', 'cafeteria.keyed.oscar.1'],
  angela:   ['cafeteria.keyed.angela.0', 'cafeteria.keyed.angela.1'],
  creed:    ['cafeteria.keyed.creed.0', 'cafeteria.keyed.creed.1'],
  stanley:  ['cafeteria.keyed.stanley.0', 'cafeteria.keyed.stanley.1', 'cafeteria.keyed.stanley.2'],
  andy:     ['cafeteria.keyed.andy.0', 'cafeteria.keyed.andy.1', 'cafeteria.keyed.andy.2'],
  jim:      ['cafeteria.keyed.jim.0', 'cafeteria.keyed.jim.1', 'cafeteria.keyed.jim.2'],
};

/** A multi-beat exchange (one i18n key per beat) for two agents sharing a table. Beats alternate:
 *  index 0 = `speaker`, 1 = the table-mate, 2 = speaker, … */
export function pickExchange(speaker: string, seed: number): Exchange {
  const keyed = (KEYED_EXCHANGES as Partial<Record<string, Exchange>>)[speaker];
  if (keyed && seed % 4 === 0) return keyed;
  return pick(PAIR_POOL, seed);
}
