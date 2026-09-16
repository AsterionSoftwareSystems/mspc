/**
 * t-651 — pure display formatting for the LAN Teams UI. Deliberately NOT importing from
 * `src/main/teamlink/naming.ts`: that file pulls in `node:crypto`, which the renderer (a
 * contextIsolation'd, no-nodeIntegration window) cannot resolve at runtime — main computes and
 * sends the codename itself (teamlink.ts's `currentCodename()`), and this file only formats
 * strings the IPC layer already handed over. The dedupe-by-fingerprint-suffix logic below is a
 * small, intentional duplicate of naming.ts's `fingerprintSuffix`/`displayCodenames` for exactly
 * that reason — a process-boundary constraint, not an oversight.
 */

/** Last 8 hex chars of a fingerprint (naming.ts Addendum §6's duplicate-suffix convention). */
export function fingerprintSuffix(fingerprint: string): string {
  const hex = fingerprint.replace(/[^0-9a-fA-F]/g, '');
  return hex.slice(-8).toLowerCase();
}

/** The confirm dialog's "full short fingerprint" (Addendum §6): the same 8 hex chars, grouped
 *  as `XXXX-XXXX` for a human to read aloud or compare side-by-side with the other screen. */
export function shortFingerprint(fingerprint: string): string {
  const hex = fingerprintSuffix(fingerprint).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

export interface CodenameRow {
  team_id: string;
  codename: string;
  fingerprint: string;
}

/** Duplicate-codename display (Addendum §6, D3): rows sharing a codename WITHIN one list each
 *  gain a fingerprint suffix; a unique codename in its own list renders bare. Each list (trusted,
 *  candidates) is deduped separately — call this once per list, never on a combined array. */
export function withDuplicateSuffix<T extends CodenameRow>(rows: readonly T[]): (T & { display: string })[] {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.codename, (counts.get(r.codename) ?? 0) + 1);
  return rows.map((r) => ({
    ...r,
    display: (counts.get(r.codename) ?? 0) > 1 ? `${r.codename} · fp ${fingerprintSuffix(r.fingerprint)}` : r.codename
  }));
}
