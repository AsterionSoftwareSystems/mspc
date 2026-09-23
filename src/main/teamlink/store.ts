/**
 * t-629c Phase 1 — teams.json: the team identity + peer trust store (D2, D3, D11).
 *
 * `<harnessHome>/hive/teams.json` is the ONLY teamlink file this phase commits to git (D2/F9):
 * the self record plus pinned peer records (pubkey/fingerprint/pairing metadata). It is the
 * trust store, so durability matters more than churn-avoidance — unlike the Phase-2 team/
 * outbox|inbox|log.jsonl churn (gitignored, not built in this phase at all).
 *
 * Same idioms as config.ts: atomic temp+rename write (the tasks.json rule), and a corrupt file
 * is quarantined aside — never overwritten, never silently discarded (config.ts's
 * moveCorruptConfigAside, mirrored here for teams.json per D2/D11's "quarantine-aside idiom").
 */
import type { IssuedRoleGrant, StoredRoleConfirmation } from './roleProof';

import { existsSync, mkdirSync, readFileSync, renameSync, chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export interface TeamAddress {
  host: string;
  port: number;
  iface?: string;
  learned: 'discovery' | 'static';
  ts: number;
}

export interface TeamRecord {
  team_id: string;
  /** Operator-chosen, renamable (D3). Disclosed only after pairing (Addendum §1/§3) — a
   *  peer record therefore has no team_name until it has actually paired. */
  team_name?: string;
  /** LAN codename override. Absent ⇒ derive at read time (naming.ts, Addendum §3). Never
   *  set to the derived default itself — a stored value always means "chosen," never
   *  "computed," so a future wordlist append can never freeze a stale generated name here. */
  codename?: string;
  /** Human-readable platform family learned from the peer's signed pairing exchange. */
  os?: 'linux' | 'win';
  host_name: string;
  mspc_version: string;
  team_protocol: number;
  capabilities: string[];
  role: 'normal' | 'orchestrator';
  status?: 'available' | 'busy' | 'offline';
  pubkey: string;
  fingerprint: string;
  addresses: TeamAddress[];
  pairedAt?: number;
  last_seen?: number;
  /** F7: trusting a team to exchange findings/status is not consent to be coordinated by it.
   *  Operator-granted per peer; Phase 1 always leaves this false (nothing to consent to yet —
   *  no task_request exists before Phase 4), but the field lives in the record now so a later
   *  phase never needs a peer-record migration for it. */
  orchestrationConsent?: boolean;
  /** D9: independent local consent for code-class (patch/bundle/repro) bytes. */
  codeTransferConsent?: boolean;
  /** C5: operator-owned disclosure gates. Pairing and role never imply either permission;
   *  absence is deliberately equivalent to false for stores written before C5. */
  shareCapabilities?: boolean;
  shareResources?: boolean;
  /** Peer-signed approval for THIS team to take the stated role.
   *  t-776: v2 adds nonce/issued_at/expires_at. They are OPTIONAL here because a store
   *  written by an older build still holds a v1 proof — their absence is what
   *  `verifyRoleConfirmation` reports as `legacy-format` rather than silently accepting. */
  roleConfirmation?: StoredRoleConfirmation;
  /** t-776 R2: the grant WE issued to this peer (they may orchestrate us), with its lifetime.
   *  The inbound gate derives the peer's authority from this rather than from `role`, which
   *  nothing writes. Absent = no authority, which is every peer's default. */
  grantedRole?: IssuedRoleGrant;
}

export interface TeamsStore {
  self: TeamRecord;
  /** Keyed by team_id — never by codename or display name (D3: "names are labels, keys are
   *  identities"). */
  peers: Record<string, TeamRecord>;
}

function teamsJsonPath(hiveRoot: string): string {
  return join(hiveRoot, 'teams.json');
}

/** Mirrors config.ts's moveCorruptConfigAside (D2/D11's quarantine-aside idiom): a teams.json
 *  that exists but cannot be parsed is moved aside as `teams.json.corrupt-<ts>-<rand>`, never
 *  overwritten — the bytes (a peer's pinned pubkey material) are kept for manual recovery. */
function moveCorruptTeamsAside(p: string): string | null {
  const aside = `${p}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
  try {
    renameSync(p, aside);
    try { chmodSync(aside, 0o600); } catch { /* the bytes matter more than the mode */ }
    console.error(`[teamlink] teams.json failed to parse; moved aside to ${aside}`);
    return aside;
  } catch (e) {
    console.error('[teamlink] teams.json failed to parse AND could not be moved aside:', e);
    return null;
  }
}

function isTeamRecord(v: unknown): v is TeamRecord {
  return !!v && typeof v === 'object'
    && typeof (v as TeamRecord).team_id === 'string'
    && typeof (v as TeamRecord).pubkey === 'string'
    && typeof (v as TeamRecord).fingerprint === 'string';
}

/** t-765: the four answers a read can give, kept apart on purpose.
 *
 *  This used to be one `null`, and that is the whole bug the card names. "There is no store yet"
 *  and "I could not read the store that is there" look identical to a caller, so a SINGLE failed
 *  read — one EIO on a spinning disk, an EACCES while a backup tool holds the file — made
 *  ensureSelf() mint a new team_id and write `peers: {}` over a perfectly good store: every paired
 *  peer gone, no aside, nothing in the log to explain it. Same shape as t-761 on tasks.json.
 *
 *  - `ok`         — parsed; the store is in hand.
 *  - `absent`     — there is genuinely no file (including one that vanished between the stat and
 *                   the read: ENOENT from readFileSync is absence, not a read failure).
 *  - `unreadable` — the file EXISTS and its bytes could not be obtained. Nothing may be minted or
 *                   written on this answer: what is on disk is presumed good and simply out of
 *                   reach, so the only safe move is to leave it exactly where it is.
 *  - `corrupt`    — the bytes were read and are not a usable store. The file is quarantined aside
 *                   (the pinned pubkey material is kept for manual recovery) and the path is then
 *                   genuinely free, so minting is legitimate from here. */
export type TeamsStoreRead =
  | { state: 'ok'; store: TeamsStore }
  | { state: 'absent' }
  | { state: 'unreadable'; error: unknown }
  | { state: 'corrupt'; aside: string | null };

export function readTeamsStoreResult(hiveRoot: string): TeamsStoreRead {
  const p = teamsJsonPath(hiveRoot);
  if (!existsSync(p)) return { state: 'absent' };
  let raw: string;
  try {
    raw = readFileSync(p, 'utf8');
  } catch (error) {
    // A file that disappeared between the stat above and this read was never there to protect.
    // Anything else (EIO, EACCES, EBUSY, EMFILE…) is a file we simply could not reach.
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { state: 'absent' };
    console.error('[teamlink] teams.json exists but could not be read; NOT regenerating identity:', error);
    return { state: 'unreadable', error };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!isTeamRecord(parsed?.self)) throw new Error('teams.json: missing or malformed self record');
    const peers = parsed.peers && typeof parsed.peers === 'object' ? parsed.peers : {};
    return { state: 'ok', store: { self: parsed.self, peers } };
  } catch {
    return { state: 'corrupt', aside: moveCorruptTeamsAside(p) };
  }
}

/** The read-only view, for callers that only ever ANSWER a question (does this peer exist, what
 *  are its permissions). They cannot destroy anything with a null, so the collapsed answer is
 *  still the right shape for them. Every caller that goes on to WRITE must use
 *  readTeamsStoreResult instead, and refuse on `unreadable`. */
export function readTeamsStore(hiveRoot: string): TeamsStore | null {
  const res = readTeamsStoreResult(hiveRoot);
  return res.state === 'ok' ? res.store : null;
}

/** Atomic temp+rename write (the tasks.json rule, D2) — a crash mid-write never leaves a
 *  half-written teams.json for the next read to trip over.
 *
 *  t-772: a write that fails partway (the temp is written, the rename is refused) used to leave
 *  its `.tmp-*` behind on every attempt. The store itself was never in danger — that is what the
 *  rename buys — but the litter accumulated next to the trust file, so the temp is removed on the
 *  way out. The error still propagates: this function's contract is "it happened or it threw". */
export function writeTeamsStore(hiveRoot: string, store: TeamsStore): void {
  mkdirSync(hiveRoot, { recursive: true });
  const p = teamsJsonPath(hiveRoot);
  const tmp = `${p}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
  try {
    writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
    renameSync(tmp, p);
  } catch (error) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* the failed write is the news, not this */ }
    throw error;
  }
}

/** t-772: the same write, with the failure as a VALUE instead of a throw.
 *
 *  Every operator-facing mutation (consent, unpair) has to answer one question — did it happen? —
 *  and a throw raised two frames under a handler that returns `{ ok: true }` unconditionally is
 *  exactly how a refused write reached the screen as a success. Callers that must REPORT use this;
 *  callers that can do nothing with the failure keep using writeTeamsStore and let it throw. */
export type TeamsStoreWrite = { ok: true } | { ok: false; error: unknown };

export function writeTeamsStoreResult(hiveRoot: string, store: TeamsStore): TeamsStoreWrite {
  try {
    writeTeamsStore(hiveRoot, store);
    return { ok: true };
  } catch (error) {
    console.error('[teamlink] teams.json could not be written; the change was NOT applied:', error);
    return { ok: false, error };
  }
}
