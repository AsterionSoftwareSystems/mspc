/**
 * t-629c Phase 1 — LAN codename naming (hive/research/munder-difflin/t631-lan-teams-architecture.md,
 * Addendum: naming). Pure, no electron, no fs, no network — every branch is a straight function of
 * its inputs, so this file needs nothing beyond node:crypto for the hash.
 *
 * The codename (ADJECTIVE + OFFICE OBJECT, e.g. "Determined Stapler") is the ONLY name a team
 * shows on the LAN before pairing (D4/D5). It is deterministic from `team_id` so the same team
 * always derives the same default, and a manual rename overrides that default without ever
 * touching `team_id`/fingerprint (Addendum §3 — enforced in teamlink.ts, not here).
 */

import { createHash } from 'node:crypto';

/** Bump only for a display-breaking change (a reorder/deletion), never for an append
 *  (Addendum §5 — appends are index-stable and need no version bump at all; this constant
 *  exists so a future non-append change has somewhere to declare itself). */
export const WORDLIST_VERSION = 1;

// Order is normative — index = array position (Addendum §4). Nicolás's seed words come first
// in each block; extensions are appended at the END, never inserted or reordered (Addendum §5:
// a reorder or a deletion silently renames every team that drew the moved/removed index).
export const ADJECTIVES = [
  // seed (1-15)
  'Determined', 'Curious', 'Steady', 'Reliable', 'Patient', 'Clever', 'Quiet', 'Swift', 'Polite',
  'Diligent', 'Brave', 'Calm', 'Friendly', 'Mighty', 'Focused',
  // extension (16-50)
  'Honest', 'Humble', 'Earnest', 'Loyal', 'Careful', 'Cheerful', 'Gentle', 'Kind', 'Bright',
  'Sharp', 'Lively', 'Eager', 'Ready', 'Alert', 'Prudent', 'Sincere', 'Tidy', 'Orderly',
  'Punctual', 'Thrifty', 'Resourceful', 'Thoughtful', 'Mindful', 'Watchful', 'Graceful', 'Nimble',
  'Solid', 'Sturdy', 'Plucky', 'Jolly', 'Witty', 'Wise', 'Warm', 'Keen', 'Bold'
] as const;

export const NOUNS = [
  // Office, seed (1-16)
  'Stapler', 'Printer', 'Copier', 'Folder', 'Binder', 'Desk', 'Fax', 'Scanner', 'Shredder',
  'Clipboard', 'Envelope', 'Notepad', 'Paperclip', 'Whiteboard', 'Mug', 'Calculator',
  // Office, extension (17-28)
  'Keyboard', 'Monitor', 'Mousepad', 'Holepunch', 'Ruler', 'Eraser', 'Highlighter', 'Marker',
  'Pen', 'Pencil', 'Notebook', 'Briefcase',
  // Paper, seed (29-35)
  'Dunder', 'Ledger', 'Memo', 'Manila', 'Cardstock', 'Letterhead', 'Legalpad',
  // Paper, extension (36-41)
  'Parchment', 'Vellum', 'Tissue', 'Kraft', 'Carbon', 'Receipt',
  // Ridiculous, seed (42-46)
  'Pretzel', 'Chili', 'Beet', 'Dundie', 'Teapot',
  // Ridiculous, extension (47-50)
  'Waffle', 'Pickle', 'Cactus', 'Nacho'
] as const;

/** Frozen seed prefixes (Addendum §5's test anchor): a reorder or a deletion inside these
 *  ranges must fail the wordlist-integrity test loudly, at test time, not at a user's screen. */
export const ADJECTIVE_SEED_PREFIX: readonly string[] = ADJECTIVES.slice(0, 15);
export const NOUN_OFFICE_SEED_PREFIX: readonly string[] = NOUNS.slice(0, 16);
export const NOUN_PAPER_SEED_PREFIX: readonly string[] = NOUNS.slice(28, 35);
export const NOUN_RIDICULOUS_SEED_PREFIX: readonly string[] = NOUNS.slice(41, 46);

/** Deterministic codename from a team_id (Addendum §2): same team_id ⇒ same name, forever,
 *  across processes/restarts/platforms. The modulo bias of 2^64 mod 50 (~2^-45 per name) is
 *  irrelevant for a display label and is left as-is on purpose — "fixing" it would change
 *  every existing team's derived name. */
export function deriveCodename(teamId: string): string {
  const h = createHash('sha256').update(teamId, 'utf8').digest();
  const adjIdx = Number(h.readBigUInt64BE(0) % BigInt(ADJECTIVES.length));
  const nounIdx = Number(h.readBigUInt64BE(8) % BigInt(NOUNS.length));
  return `${ADJECTIVES[adjIdx]} ${NOUNS[nounIdx]}`;
}

/** The codename actually shown/announced: a stored override if one exists, else the derived
 *  default computed fresh. The derived default is NEVER persisted (Addendum §3) — this
 *  function IS "derive at read time." */
export function effectiveCodename(teamId: string, stored: string | undefined | null): string {
  const trimmed = stored?.trim();
  return trimmed ? trimmed : deriveCodename(teamId);
}

/** Last 8 hex chars of a SHA-256 fingerprint, for the duplicate-codename suffix (Addendum §6):
 *  `Determined Stapler · fp 9f3a21c7`. */
export function fingerprintSuffix(fingerprint: string): string {
  const hex = fingerprint.replace(/[^0-9a-fA-F]/g, '');
  return hex.slice(-8).toLowerCase();
}

export interface CodenameRow {
  id: string;
  codename: string;
  fingerprint: string;
}

/** Duplicate-codename display (Addendum §6, D3): rows sharing a codename WITHIN one list
 *  (discovery candidates, or the trusted list — each list is checked separately, never
 *  merged across them) each gain a fingerprint suffix; a unique codename in its list is
 *  shown bare. Names are never a merge key — this only changes what is RENDERED. */
export function displayCodenames<T extends CodenameRow>(rows: readonly T[]): (T & { display: string })[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.codename, (counts.get(r.codename) ?? 0) + 1);
  return rows.map((r) => ({
    ...r,
    display: (counts.get(r.codename) ?? 0) > 1
      ? `${r.codename} · fp ${fingerprintSuffix(r.fingerprint)}`
      : r.codename
  }));
}
