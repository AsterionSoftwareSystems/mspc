/**
 * The app-level overlay slot (t-579, porting 0.5.2's `AppOverlaySlot` /
 * `.cth-app-overlay` architecture — see research/munder-difflin/t368-ui-pro-052-jim.md
 * §"Arquitectura de overlays de la app" and t577-gaps-vs-052-jim.md row G6).
 *
 * Pro only. Under Office every modal and toast keeps its own independent
 * position/z-index exactly as it always has (t-577's boundary: no overlay
 * removed, Office stays byte-identical) — this file is imported and used
 * only from App.tsx's `skin === 'professional'` branch.
 *
 * Two jobs, same split 0.5.2 draws:
 *
 *  1. MODAL — at most one full-screen overlay renders at a time. Today
 *     QuitWarningModal / AddAgentModal / SettingsModal are each toggled by
 *     their own independent boolean in App.tsx with no arbitration between
 *     them: `onCloseRequested` (main asking to quit) can fire at ANY time,
 *     including while Settings or Add-agent is already open, so today they
 *     can genuinely pile up on screen together (confirmed: nothing in
 *     App.tsx closes Settings/AddAgent when a quit is requested). A modal
 *     "covers the window on its own and gets the whole surface", so when one
 *     is shown the transient corner is hidden too — the same rule 0.5.2
 *     documents in its own CSS comment.
 *  2. TRANSIENT (toast) — with no modal shown, the corner is ONE ordered
 *     column instead of each toast self-positioning (see
 *     `.cth-app-overlay-transients` in design/global.css). Callers pass
 *     `transients` most-urgent-first; `column-reverse` puts that first item
 *     nearest the corner, the most reachable spot.
 *
 * `computeOverlaySlot` is the pure half of (1): no React state, no DOM, so it
 * is unit-testable directly. A REQUESTED candidate that loses the slot is not
 * dropped — it is "queued": its own boolean state is untouched by this
 * function, so it renders itself the moment it is the highest-priority (or
 * only) candidate still requesting.
 */
import type { ReactNode } from 'react';

export interface OverlayCandidate<Id extends string = string> {
  id: Id;
  /** Higher wins the slot. A tie is broken by array order — first requested wins. */
  priority: number;
  node: ReactNode;
}

export interface OverlaySlotResult<Id extends string = string> {
  shownId: Id | null;
  queuedIds: Id[];
}

/** Only pass candidates that are ACTUALLY requesting the slot right now — an
 *  idle modal has no entry at all, not an entry with a low priority. */
export function computeOverlaySlot<Id extends string = string>(
  candidates: OverlayCandidate<Id>[]
): OverlaySlotResult<Id> {
  if (candidates.length === 0) return { shownId: null, queuedIds: [] };
  let winner = candidates[0];
  for (const c of candidates.slice(1)) {
    if (c.priority > winner.priority) winner = c;
  }
  return {
    shownId: winner.id,
    queuedIds: candidates.filter((c) => c.id !== winner.id).map((c) => c.id)
  };
}

export function AppOverlaySlot({ modal, transients }: { modal?: ReactNode; transients?: ReactNode[] }) {
  const shown = (transients ?? []).filter(Boolean);
  if (!modal && shown.length === 0) return null;
  return (
    <div className="cth-app-overlay">
      {modal ?? <div className="cth-app-overlay-transients">{shown}</div>}
    </div>
  );
}
