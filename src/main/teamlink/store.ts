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

import { existsSync, mkdirSync, readFileSync, renameSync, chmodSync, writeFileSync } from 'node:fs';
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
  /** C5: operator-owned disclosure gates. Pairing and role never imply either permission;
   *  absence is deliberately equivalent to false for stores written before C5. */
  shareCapabilities?: boolean;
  shareResources?: boolean;
  /** Peer-signed approval for THIS team to take the stated role. */
  roleConfirmation?: { target_team_id: string; role: 'orchestrator'; sig: string };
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

/** Returns null when there is no store yet, OR when it existed but was corrupt (quarantined
 *  as a side effect) — both read as "nothing to load," so callers (teamlink.ts's ensureSelf)
 *  can treat a fresh install and a just-quarantined one identically: generate a new self record. */
export function readTeamsStore(hiveRoot: string): TeamsStore | null {
  const p = teamsJsonPath(hiveRoot);
  if (!existsSync(p)) return null;
  let raw: string;
  try { raw = readFileSync(p, 'utf8'); } catch { return null; }
  try {
    const parsed = JSON.parse(raw);
    if (!isTeamRecord(parsed?.self)) throw new Error('teams.json: missing or malformed self record');
    const peers = parsed.peers && typeof parsed.peers === 'object' ? parsed.peers : {};
    return { self: parsed.self, peers };
  } catch {
    moveCorruptTeamsAside(p);
    return null;
  }
}

/** Atomic temp+rename write (the tasks.json rule, D2) — a crash mid-write never leaves a
 *  half-written teams.json for the next read to trip over. */
export function writeTeamsStore(hiveRoot: string, store: TeamsStore): void {
  mkdirSync(hiveRoot, { recursive: true });
  const p = teamsJsonPath(hiveRoot);
  const tmp = `${p}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
  renameSync(tmp, p);
}
