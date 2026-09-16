/**
 * t-651 — the LAN Teams IPC contract (D12), shared between main and renderer.
 *
 * These views are deliberately NOT the internal main-process shapes (PendingPairing,
 * PairingConfirmRecord, TeamRecord): a candidate/pending row crosses the IPC boundary carrying
 * only what is safe to render BEFORE a Trust/Confirm click (D3/D4/F11's naming addendum — the
 * codename, OS family and fingerprint are the pre-trust announce's own fields, nothing more).
 *
 * `TeamPendingView.hasPeerRecord` is the structural half of that guarantee: even once a peer's
 * signed disclosure has arrived (they may have clicked Confirm before this operator did — order
 * never matters, pairing.ts), this view carries only a boolean, never the disclosed
 * team_name/host_name/mspc_version/capabilities/role fields themselves. Those fields only ever
 * reach the renderer inside `TeamPeerView`, i.e. after `finalizeTrust` has actually run — there
 * is no field on this file's pending-row type a renderer component could even read to leak one
 * early, because the type does not have it.
 */

export type TeamOsFamily = 'linux' | 'win';
export type TeamRole = 'normal' | 'orchestrator';

export interface TeamSelfView {
  team_id: string;
  codename: string;
  team_name?: string;
  fingerprint: string;
  host_name: string;
}

/** A discovered, unpaired team (D4). Exactly the pre-trust announce's own fields. */
export interface TeamCandidateView {
  team_id: string;
  codename: string;
  os: TeamOsFamily;
  fingerprint: string;
}

/** An in-flight pairing attempt (D5's both-screens ritual). */
export interface TeamPendingView {
  team_id: string;
  fingerprint: string;
  codename?: string;
  os?: TeamOsFamily;
  confirmedByMe: boolean;
  /** True once the peer's signed disclosure has arrived — never the disclosure itself. */
  hasPeerRecord: boolean;
}

/** A trusted, paired team (D3) — the only view that ever carries the post-trust fields. */
export interface TeamPeerView {
  team_id: string;
  team_name?: string;
  codename?: string;
  host_name: string;
  fingerprint: string;
  role: TeamRole;
  pairedAt?: number;
  last_seen?: number;
}

export interface TeamsSnapshot {
  enabled: boolean;
  self?: TeamSelfView;
  candidates?: TeamCandidateView[];
  pending?: TeamPendingView[];
  peers?: TeamPeerView[];
}

export type TeamsActionResult = { ok: true } | { ok: false; error: string };
