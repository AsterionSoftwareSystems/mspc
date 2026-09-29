/**
 * t-651 — the Phase-1 pairing/trust state machine (D5). Pure: every decision here is a plain
 * class/function over in-memory data — no socket, no fs, no electron. discovery.ts and gateway.ts
 * feed it already-verified facts; index.ts wires it to the real transport and IPC; the renderer
 * only ever sees the read-only snapshot this module produces.
 *
 * The "both screens confirm" rule (D5) is enforced HERE, not in gateway.ts: a peer's disclosure
 * is stored the moment it verifies, but `readyToTrust` — the only place a peer is EVER promoted
 * to a pinned TeamRecord — requires BOTH `confirmedByMe` (this operator clicked Confirm) AND a
 * verified peer disclosure whose fingerprint matches the one this operator was actually shown.
 * Neither side's claim is enough alone, and the order they arrive in never matters — whichever
 * artifact shows up first just waits for the other.
 */

import type { OsFamily, Announce } from './discovery';
import type { PairingHandshake, PairingConfirmRecord } from './gateway';
import type { TeamRecord, TeamAddress } from './store';
import type { TeamPairTarget, TeamsActionResult } from '../../shared/teamsIpc';

/** 3 missed 30s announce beats (discovery.ts's OFFLINE_AFTER_MS) — a candidate that stops
 *  announcing ages out of the list the same way a paired peer would go offline. */
const CANDIDATE_STALE_MS = 90_000;

export interface CandidateRow {
  team_id: string;
  codename: string;
  os: OsFamily;
  fingerprint: string;
  host: string;
  port: number;
  team_protocol: number;
  lastSeen: number;
}

export interface PendingPairing {
  team_id: string;
  /** The fingerprint THIS side saw at handshake time — what the confirm dialog shows, and what
   *  every later check (a received disclosure, a stale re-announce) is cross-checked against, so
   *  a mid-flight key swap can never ride in on an already-set `confirmedByMe`. */
  fingerprint: string;
  codename?: string;
  os?: OsFamily;
  host: string;
  port: number;
  confirmedByMe: boolean;
  peerRecord?: PairingConfirmRecord;
}

/** In-flight operator intent survives a config-driven transport rebuild. This is deliberately
 * process-local: completed trust is persisted in teams.json, while an unfinished ceremony is
 * never silently resumed after an app restart. */
export interface PairingSessionSnapshot {
  candidates: CandidateRow[];
  pending: PendingPairing[];
  ignored: string[];
  /** t-940: team_id -> the fingerprint the operator was looking at when they pressed Pair. */
  requests?: [string, string][];
}

export function sessionForTransportRestart(pairing: PairingState | null, nextEnabled: boolean): PairingSessionSnapshot | undefined {
  return nextEnabled ? pairing?.snapshotSession() : undefined;
}

/** The production disclosure boundary: receiving the peer's record is not enough. Only this
 * operator's prior confirmation permits building/sending our private post-trust record. */
export function ownDisclosureIfLocallyConfirmed<T>(
  pending: Pick<PendingPairing, 'confirmedByMe' | 'fingerprint'> | null | undefined,
  verifiedFingerprint: string,
  build: () => T
): T | null {
  return pending?.confirmedByMe && pending.fingerprint === verifiedFingerprint ? build() : null;
}

/**
 * t-940 — the whole disclosure decision for an inbound confirm, in one place.
 *
 * Two ways this machine may hand back its own signed record, and no third:
 *
 *  1. ITS OPERATOR CONFIRMED this exact identity (`ownDisclosureIfLocallyConfirmed` above) — the
 *     D5 ritual, unchanged. Since t-940 that confirmation may have been applied from a press whose
 *     own dial was refused, which is the same click arriving by the direction that works.
 *
 *  2. IT IS ALREADY PAIRED with this exact key. A machine that lost its own half of a pair — a
 *     reinstall, a portable copy — keeps asking, and got nothing back every time, because there
 *     was no pending row to disclose against. The record returned here is one that peer was
 *     already given; the fingerprint equality is what says so. A different key is a different
 *     machine and gets nothing.
 *
 *     PROVENANCE: reproduced synthetically in Ryan's two-world harness, not observed on the
 *     operator's machine. What their log does show is inbound `team-pairing-request` rows that
 *     were never answered; what it does not show is a live pin for that team (the store had no
 *     peers, and the running build was 0.4.658). Said here because a comment that claims a live
 *     measurement it did not make is worse than one that claims nothing.
 *
 * `pinnedFingerprint` is undefined when the peer is not pinned at all, which is the ordinary
 * first-pairing case and falls through to rule 1 alone.
 */
export function ownDisclosureForInbound<T>(args: {
  pending: Pick<PendingPairing, 'confirmedByMe' | 'fingerprint'> | null | undefined;
  verifiedFingerprint: string;
  pinnedFingerprint?: string;
  build: () => T;
}): { record: T; reason: 'confirmed' | 'already-paired' } | null {
  const confirmed = ownDisclosureIfLocallyConfirmed(args.pending, args.verifiedFingerprint, args.build);
  if (confirmed !== null) return { record: confirmed, reason: 'confirmed' };
  if (args.pinnedFingerprint !== undefined && args.pinnedFingerprint === args.verifiedFingerprint) {
    return { record: args.build(), reason: 'already-paired' };
  }
  return null;
}

/**
 * t-940 R2 — the rows whose ceremony THIS machine can still finish on its own.
 *
 * One predicate, two callers: `retryConfirmedPairings` loops over it, and the beat asks whether it
 * is empty before awaiting the retry at all. Written here rather than twice in index.ts because
 * two copies of a condition that decides whether a fix runs is how a fix stops running.
 *
 * `confirmedByMe` without `peerRecord` is exactly "we said yes and our copy never got there": the
 * operator has done everything, the peer's disclosure is the only thing missing, and re-sending our
 * own already-signed confirm is the whole of the remedy.
 */
export function pendingAwaitingOurConfirm(rows: readonly PendingPairing[]): PendingPairing[] {
  return rows.filter((row) => row.confirmedByMe && !row.peerRecord);
}

export type PairingSelection = { kind: 'pending'; pending: PendingPairing } | { kind: 'candidate'; candidate: CandidateRow };

/** Resolve the row the operator actually pressed by team_id AND displayed fingerprint. A
 * competing row that merely reuses the team_id never inherits the click. */
export function resolvePairingSelection(pairing: PairingState, teamId: string, expectedFingerprint: string): PairingSelection | null {
  const pending = pairing.getPending(teamId);
  if (pending?.fingerprint === expectedFingerprint) return { kind: 'pending', pending };
  const candidate = pairing.listCandidates().find((row) => row.team_id === teamId && row.fingerprint === expectedFingerprint);
  return candidate ? { kind: 'candidate', candidate } : null;
}

/** Rolling-upgrade IPC must fail closed when an old renderer supplies only a team_id. Main cannot
 * reconstruct the key that renderer displayed from mutable current state. Identity-bound modern
 * targets and host/port manual targets remain safe to forward unchanged. */
export function identityBoundPairTarget(arg: unknown): TeamPairTarget | null {
  if (!arg || typeof arg !== 'object') return null;
  if (typeof (arg as { team_id?: unknown }).team_id === 'string'
    && typeof (arg as { fingerprint?: unknown }).fingerprint === 'string'
    && (arg as { fingerprint: string }).fingerprint.length > 0) {
    return { team_id: (arg as { team_id: string }).team_id, fingerprint: (arg as { fingerprint: string }).fingerprint };
  }
  if (typeof (arg as { host?: unknown }).host === 'string' && typeof (arg as { port?: unknown }).port === 'number') {
    return { host: (arg as { host: string }).host, port: (arg as { port: number }).port };
  }
  return null;
}

export function dispatchLegacyPairing(
  arg: unknown,
  pair: (target: TeamPairTarget) => Promise<TeamsActionResult>
): Promise<TeamsActionResult> {
  const target = identityBoundPairTarget(arg);
  return target ? pair(target) : Promise.resolve({ ok: false, error: 'pairing identity is missing; refresh or update this client' });
}

export class PairingState {
  private candidates = new Map<string, CandidateRow>();
  private pending = new Map<string, PendingPairing>();
  private ignored = new Set<string>();
  /**
   * t-940 — THE OPERATOR'S PRESS, kept when the dial that followed it did not arrive.
   *
   * MEASURED BY RYAN on two real TeamLink worlds: with A->B refused and B->A working, A's click
   * returned ECONNREFUSED and left NOTHING behind — no pending row, no consent. B's click then
   * succeeded at the socket level and still pinned nobody, because the disclosure B asked A for is
   * only released when A's own operator has confirmed, and A's confirmation had been thrown away
   * with the failed connection. Both operators had pressed Pair; neither machine was paired. That
   * is the "emparejar - emparejar - emparejar" from the report, and no number of presses fixes it.
   *
   * So a press is remembered as an INTENT, bound to the identity it was made about: the team_id AND
   * the fingerprint that was on screen. When a verified handshake later arrives from that same
   * identity — by whichever direction happens to work — the intent applies and the ceremony can
   * close. The binding is the safety: a handshake from that team_id on a DIFFERENT key is a
   * different identity and never inherits the click (`recordHandshake` compares them), which is the
   * same rule `resolvePairingSelection` and `pinnedIdentityConflict` already keep.
   *
   * It is still the operator's own decision, made once, about a machine they were shown. What
   * changes is that a refused TCP connection no longer erases it.
   */
  private requests = new Map<string, string>();

  constructor(snapshot?: PairingSessionSnapshot) {
    for (const row of snapshot?.candidates ?? []) this.candidates.set(row.team_id, { ...row });
    for (const row of snapshot?.pending ?? []) this.pending.set(row.team_id, { ...row, peerRecord: row.peerRecord ? { ...row.peerRecord } : undefined });
    for (const teamId of snapshot?.ignored ?? []) this.ignored.add(teamId);
    for (const [teamId, fingerprint] of snapshot?.requests ?? []) this.requests.set(teamId, fingerprint);
  }

  snapshotSession(): PairingSessionSnapshot {
    return {
      candidates: [...this.candidates.values()].map((row) => ({ ...row })),
      pending: [...this.pending.values()].map((row) => ({ ...row, peerRecord: row.peerRecord ? { ...row.peerRecord } : undefined })),
      ignored: [...this.ignored],
      requests: [...this.requests]
    };
  }

  /**
   * The operator pressed Pair on this identity. Recorded BEFORE anything is dialled, so a refused
   * connection cannot take it with it.
   */
  requestPairing(team_id: string, fingerprint: string): void {
    this.requests.set(team_id, fingerprint);
    this.ignored.delete(team_id);   // pressing Pair supersedes an earlier Ignore, as a handshake does
  }

  /** Does an intent from this operator cover this exact identity? */
  hasRequest(team_id: string, fingerprint: string): boolean {
    return this.requests.get(team_id) === fingerprint;
  }

  /**
   * Drop the intent. Every ending drops it — pairing completed, the operator cancelled or ignored,
   * the peer was unpaired — because an intent that outlives its own ceremony would make the NEXT
   * handshake from that machine confirm itself without anybody pressing anything.
   */
  forgetRequest(team_id: string): void {
    this.requests.delete(team_id);
  }

  /** Discovery feeds every verified, non-self announce here (D4). angela's t-651 nit 1: an
   *  INBOUND-initiated pending row (the peer called us first) has no codename/os of its own —
   *  the bare handshake wire shape doesn't carry them — so the confirm dialog showed "—" where
   *  the other screen showed a real name. If this same team_id is ALSO independently visible on
   *  the LAN with a matching fingerprint, hydrate the pending row from the announce; a
   *  fingerprint mismatch is left alone (recordPeerConfirm's cross-check is the security
   *  boundary, not this cosmetic hydration — this never touches trust state). */
  onAnnounce(a: Announce, host: string): void {
    if (this.ignored.has(a.team_id)) return;
    this.candidates.set(a.team_id, {
      team_id: a.team_id,
      codename: a.codename,
      os: a.os,
      fingerprint: a.fingerprint,
      host,
      port: a.port,
      team_protocol: a.team_protocol,
      lastSeen: Date.now()
    });
    const pendingRow = this.pending.get(a.team_id);
    if (pendingRow && pendingRow.fingerprint === a.fingerprint && !pendingRow.codename) {
      pendingRow.codename = a.codename;
      pendingRow.os = a.os;
    }
  }

  /** Candidates for the UI, aged out like a peer's online/offline status (D4). */
  listCandidates(now = Date.now()): CandidateRow[] {
    return [...this.candidates.values()].filter((c) => now - c.lastSeen <= CANDIDATE_STALE_MS);
  }

  /** Operator clicks Ignore. Phase 1 has no block list in teams.json to persist against (D3) —
   *  this is a session-scoped dismissal; the team can be Trusted again if it re-announces after
   *  a restart. Documented here so a reviewer sees this is a conscious Phase-1 scope line, not a
   *  missing feature. */
  ignore(team_id: string): void {
    this.ignored.add(team_id);
    this.candidates.delete(team_id);
    this.pending.delete(team_id);
    this.requests.delete(team_id);   // t-940: dismissing a team withdraws the press too
  }

  /** Either half of a handshake — we called out, or someone called in — lands here identically.
   *  A handshake is only ever proof of key ownership (gateway.ts's R1 fix), never a trust
   *  decision, so recording one never sets `confirmedByMe`. */
  recordHandshake(h: PairingHandshake, host: string, port: number, codename?: string, os?: OsFamily): PendingPairing {
    if (this.ignored.has(h.team_id)) this.ignored.delete(h.team_id); // an explicit new handshake supersedes a stale Ignore
    const existing = this.pending.get(h.team_id);
    const row: PendingPairing = {
      team_id: h.team_id,
      fingerprint: h.fingerprint,
      // New peers sign these pre-trust announce facts into the handshake. Prefer the signed
      // values so an inbound-only pairing has a readable name/platform and dials the sender's
      // real listen port. The arguments remain as compatibility fallbacks for older peers.
      codename: h.codename ?? codename ?? existing?.codename,
      os: h.os ?? os ?? existing?.os,
      host,
      port: h.port ?? port,
      // t-940: either this operator already confirmed this exact identity, OR they pressed Pair on
      // it and the dial never got through (`requests`). Both are the same click; only the direction
      // that carried it differs. The fingerprint comparison is what keeps it bound to the machine
      // they were actually looking at.
      confirmedByMe: (existing?.fingerprint === h.fingerprint && existing?.confirmedByMe === true)
        || this.requests.get(h.team_id) === h.fingerprint,
      peerRecord: existing?.fingerprint === h.fingerprint ? existing?.peerRecord : undefined
    };
    this.pending.set(h.team_id, row);
    return row;
  }

  listPending(): PendingPairing[] {
    return [...this.pending.values()];
  }

  /** Operator clicks Cancel on an in-flight pairing (before or after their own Confirm). Unlike
   *  `ignore()`, this does NOT block the team_id from resurfacing as a candidate — cancelling a
   *  pairing attempt is not the same operator decision as dismissing a discovery row. */
  cancelPending(team_id: string): void {
    this.pending.delete(team_id);
    this.requests.delete(team_id);   // t-940: Cancel means "I am not asking any more"
  }

  getPending(team_id: string): PendingPairing | undefined {
    return this.pending.get(team_id);
  }

  /** The operator's own Confirm click (D5's "both screens" ritual) — the ONLY place this flag is
   *  ever set. Everything downstream (sending our own disclosure, accepting the peer's) is gated
   *  on it; nothing here infers consent from network activity alone. */
  confirmLocally(team_id: string): PendingPairing | null {
    const row = this.pending.get(team_id);
    if (!row) return null;
    row.confirmedByMe = true;
    return row;
  }

  /** A verified PairingConfirm from the peer (gateway.ts already checked its signature and its
   *  fingerprint/pubkey match). Stored so it is on file the moment THIS side's operator also
   *  confirms, whichever order the two clicks happen in. Refused — not accepted as an update —
   *  if there is no matching pending entry, or its fingerprint doesn't match the one this
   *  operator was actually shown at handshake time. */
  recordPeerConfirm(record: PairingConfirmRecord): boolean {
    const row = this.pending.get(record.team_id);
    if (!row || row.fingerprint !== record.fingerprint) return false;
    row.peerRecord = record;
    return true;
  }

  /** True only once BOTH artifacts exist locally for the SAME fingerprint: our own operator
   *  confirmed, and a verified peer disclosure is on file. This is the one gate that ever
   *  promotes a candidate into a trusted TeamRecord. */
  readyToTrust(team_id: string): boolean {
    const row = this.pending.get(team_id);
    return !!row?.confirmedByMe && !!row.peerRecord && row.peerRecord.fingerprint === row.fingerprint;
  }

  /** Builds the TeamRecord to pin (the caller writes it to teams.json) and clears the pending
   *  entry — pairing is a one-time ritual, not an ongoing state once it succeeds. Returns null
   *  if `readyToTrust` isn't true yet; never partially pins. */
  finalizeTrust(team_id: string, learned: 'discovery' | 'static', persist?: (record: TeamRecord) => boolean): TeamRecord | null {
    if (!this.readyToTrust(team_id)) return null;
    const row = this.pending.get(team_id)!;
    const record = row.peerRecord!;
    const address: TeamAddress = { host: row.host, port: record.port, learned, ts: Date.now() };
    const trusted: TeamRecord = {
      team_id: record.team_id,
      team_name: record.team_name,
      codename: record.codename ?? row.codename,
      os: record.os ?? row.os,
      host_name: record.host_name,
      mspc_version: record.mspc_version,
      team_protocol: record.team_protocol,
      capabilities: record.capabilities,
      role: record.role,
      pubkey: record.pubkey,
      fingerprint: record.fingerprint,
      addresses: [address],
      pairedAt: Date.now(),
      last_seen: Date.now()
    };
    // t-765 R1/MED (Ryan): the pending row is the ONLY way back to this pairing — the peer's
    // disclosure and our confirm both live in it. Deleting it before the record is actually on disk
    // means a refused write (an unreadable teams.json) ends as "paired" with nothing stored and
    // nothing to retry from, which is worse than the failure it came from. Consume it only on a
    // persist that says it succeeded; a refusal leaves the pairing exactly where it was, resumable.
    if (persist && !persist(trusted)) return null;
    this.pending.delete(team_id);
    // t-940: the press has been honoured. Leaving it would auto-confirm the NEXT handshake from
    // this machine — after an unpair, that would be a pairing nobody asked for.
    this.requests.delete(team_id);
    return trusted;
  }
}

/** Bind an outbound handshake reply to the exact candidate the operator pressed. A validly
 * self-signed different identity is still not the machine shown in that row. */
export function recordCandidateHandshake(
  pairing: PairingState,
  candidate: CandidateRow,
  reply: PairingHandshake
): PendingPairing | null {
  if (reply.team_id !== candidate.team_id || reply.fingerprint !== candidate.fingerprint) return null;
  return pairing.recordHandshake(reply, candidate.host, reply.port ?? candidate.port, candidate.codename, candidate.os);
}

/** One operator action after a handshake: grant local consent, send (or resend) our signed
 * disclosure, record the peer's reply when present, then run the sole persistence gate. A failed
 * exchange intentionally leaves `confirmedByMe` set and the pending row intact, so the exact same
 * Pair button is a safe retry instead of a permanently-disabled one-shot. */
export async function completeSymmetricPairing(
  pairing: PairingState,
  teamId: string,
  exchange: (pending: PendingPairing) => Promise<PairingConfirmRecord | { kind: 'pending' }>,
  finalize: (teamId: string) => void,
  onLocalConfirm?: () => void
): Promise<void> {
  const pending = pairing.confirmLocally(teamId);
  if (!pending) throw new Error('no pending pairing for that team');
  onLocalConfirm?.();
  let reply: PairingConfirmRecord | { kind: 'pending' };
  try {
    reply = await exchange(pending);
  } catch (error) {
    // t-940 R1 (Ryan, measured at 787b06e08) — THE EXCHANGE CARRIES TWO THINGS, and only one of
    // them can fail here. It delivers OUR record and brings back THEIRS. If their record is
    // already on file — they pressed first, their confirm arrived over the direction that works —
    // then this operator's click has just completed the pair on this side, and the connection that
    // refused was only our copy going out.
    //
    // He measured what the rethrow cost: with A->B working and B->A refused, A pressing first left
    // B holding A's disclosure, and B's Accept then died on ECONNREFUSED with BOTH stores empty,
    // however many times B pressed. The pairing had every artifact it needed and threw them away
    // because the postman could not go the other way.
    //
    // The rethrow is kept for every other case: with nothing on file this really is a failed
    // pairing, the pending row survives it, and the same button is a safe retry.
    if (pairing.readyToTrust(teamId)) { finalize(teamId); return; }
    throw error;
  }
  if (reply.kind === 'confirm' && !pairing.recordPeerConfirm(reply)) {
    throw new Error('pairing reply no longer matches the pending identity');
  }
  finalize(teamId);
}
