/**
 * t-629c Phase 1 — team identity core (D2, D3, D5). Pure in the availability.ts sense: no
 * electron import, so it is unit-testable without a running app — every fs/crypto touch is a
 * plain node builtin, and every external fact (hive root, userData dir, host name, app version)
 * arrives through TeamLinkDeps rather than a direct `app.getPath(...)` call.
 *
 * Identity is the ed25519 keypair + the persistent `team_id` UUID (D3/D5) — never the IP or
 * hostname, which are only ever hints (D3 "identity ≠ network"). The key never leaves
 * `<userData>/team-key` and is never written into the hive or any payload (D2).
 */

import { peerRoleAuthority, verifyRoleConfirmation, type IssuedRoleGrant, type RoleProofRefusal, type RoleProofVerdict, type StoredRoleConfirmation } from './roleProof';
import { generateKeyPairSync, createHash, sign as cryptoSign, verify as cryptoVerify, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { readTeamsStore, readTeamsStoreResult, writeTeamsStoreResult, type TeamRecord, type TeamsStore } from './store';
import { effectiveCodename } from './naming';

/** t-772/t-766: why a peer write did not happen. Every one of these was previously indistinguishable
 *  from success at the call site — that is the fail-open family this card closes. The IPC layer
 *  (controls.ts) owns the wording; this file owns the facts. */
export type PeerWriteFailure = 'no-hive-root' | 'store-unreadable' | 'peer-not-found' | 'write-refused';
export type PeerWriteResult = { ok: true } | { ok: false; reason: PeerWriteFailure };

/** t-772 R1/M3: a rename's verdict, with the record the caller should display either way — the
 *  new one when it persisted, the STORED one when it did not. */
export type SelfPatchResult = { ok: true; record: TeamRecord } | { ok: false; reason: PeerWriteFailure; record: TeamRecord };

/** The four operator-owned per-peer switches, always written together (see setPeerControls).
 *  t-799 added `codeTransferConsent` (D9 code bytes are separate authority). It joins the same
 *  single write rather than getting a second one: the panel changes these in ONE gesture, and
 *  two writes behind one verdict is exactly the fail-open t-772 closed. */
export interface PeerControls {
  shareCapabilities: boolean;
  shareResources: boolean;
  orchestrationConsent: boolean;
  codeTransferConsent: boolean;
}

/** `v` in the announce/pairing schema (D4/D6) — bumps only on a breaking wire change. */
export const TEAM_PROTOCOL = 1;

export interface TeamKeyPaths { priv: string; pub: string; }

export function teamKeyPaths(userDataDir: string): TeamKeyPaths {
  return { priv: join(userDataDir, 'team-key'), pub: join(userDataDir, 'team-key.pub') };
}

/** ed25519 team identity key, generated once and reused forever after (D3/D5). Node's own
 *  `crypto.generateKeyPairSync` — no ssh-keygen shell-out, no OpenSSL dependency, and it works
 *  identically on the Linux and Windows targets (the announce's `os` field covers both). */
export function loadOrCreateTeamKey(userDataDir: string): { privateKeyPem: string; publicKeyPem: string } {
  const { priv, pub } = teamKeyPaths(userDataDir);
  if (existsSync(priv) && existsSync(pub)) {
    return { privateKeyPem: readFileSync(priv, 'utf8'), publicKeyPem: readFileSync(pub, 'utf8') };
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(priv, privateKeyPem, { mode: 0o600 });
  try { chmodSync(priv, 0o600); } catch { /* best effort on platforms without POSIX modes */ }
  writeFileSync(pub, publicKeyPem, 'utf8');
  return { privateKeyPem, publicKeyPem };
}

function publicKeyPemToDer(pem: string): Buffer {
  const body = pem.replace(/-----BEGIN PUBLIC KEY-----/, '').replace(/-----END PUBLIC KEY-----/, '').replace(/\s+/g, '');
  return Buffer.from(body, 'base64');
}

/** SHA-256 of the raw SPKI DER, hex — the team's fingerprint (D3), stable regardless of the
 *  PEM's own line-wrapping/whitespace. */
export function fingerprintOf(publicKeyPem: string): string {
  return createHash('sha256').update(publicKeyPemToDer(publicKeyPem)).digest('hex');
}

/** ed25519 is PureEdDSA — Node requires `null` as the digest algorithm for it (it hashes
 *  internally); passing anything else throws. */
export function signCanonical(privateKeyPem: string, canonical: string): string {
  return cryptoSign(null, Buffer.from(canonical, 'utf8'), privateKeyPem).toString('base64');
}

export function verifyCanonical(publicKeyPem: string, canonical: string, sigB64: string): boolean {
  try {
    return cryptoVerify(null, Buffer.from(canonical, 'utf8'), publicKeyPem, Buffer.from(sigB64, 'base64'));
  } catch {
    return false;
  }
}

export interface TeamLinkDeps {
  /** null when the hive is locked out (hive.ts's root()) — identity still generates and
   *  lives in memory, but nothing persists until a root exists. */
  hiveRoot: () => string | null;
  userDataDir: () => string;
  hostName: string;
  mspcVersion: string;
  capabilities: string[];
}

/** The team identity + self-record core. One instance per running app. */
export class TeamLink {
  /** angela's t-629c review (nit 1): without this cache, a locked-out hive root (hiveRoot()
   *  returning null — no store to read back) made ensureSelf() mint a FRESH team_id on every
   *  call, and since Discovery re-reads the codename every 30s announce tick, that team_id
   *  churn made the announced identity flap every interval — not the "lives in memory" identity
   *  a caller would reasonably expect from a class instance. Caching makes it genuinely stable
   *  for the lifetime of this instance regardless of whether a root exists; a root additionally
   *  makes it stable ACROSS restarts (a fresh instance re-reads the persisted record first). */
  private cachedSelf: TeamRecord | null = null;

  constructor(private deps: TeamLinkDeps) {}

  /** t-772: ONE read, ONE write, and the verdict is whatever actually reached the disk.
   *
   *  Both peer-permission setters used to end `this.persist(root, store); return true;` — the
   *  persist result dropped on the floor. A refused write (the provisional-identity guard, an
   *  EACCES, a full disk) therefore answered the operator with success while teams.json still
   *  said the old thing, which is the fail-open this card is named after. The write is also the
   *  only place a mutation can be observed: the peer object is rebuilt rather than mutated in
   *  place, so a refusal leaves neither disk nor caller holding a changed record. */
  private mutatePeer(teamId: string, mutate: (peer: TeamRecord) => TeamRecord): PeerWriteResult {
    const root = this.deps.hiveRoot();
    if (!root) return { ok: false, reason: 'no-hive-root' };
    const read = readTeamsStoreResult(root);
    // t-765's rule, applied to permissions: a store we cannot READ must not be written over — the
    // peer map out of reach here is the whole trust list, and rewriting it from nothing would
    // revoke every other pairing to grant one checkbox.
    if (read.state === 'unreadable') {
      console.error('[teamlink] teams.json unreadable: refusing to change peer permissions over a store we cannot see.');
      return { ok: false, reason: 'store-unreadable' };
    }
    const store = read.state === 'ok' ? read.store : null;
    const peer = store?.peers[teamId];
    if (!store || !peer) return { ok: false, reason: 'peer-not-found' };
    const next = { ...store, peers: { ...store.peers, [teamId]: mutate({ ...peer }) } };
    return this.persist(root, next) ? { ok: true } : { ok: false, reason: 'write-refused' };
  }

  /** The main-process Settings IPC is the only production caller. Keeping this mutation on
   *  TeamLink means no renderer or transport can write teams.json directly. */
  setPeerSharing(teamId: string, permissions: { shareCapabilities: boolean; shareResources: boolean }): boolean {
    return this.mutatePeer(teamId, (peer) => ({ ...peer,
      shareCapabilities: permissions.shareCapabilities,
      shareResources: permissions.shareResources })).ok;
  }

  /**
   * t-916 TIP 1: refresh a paired peer's reachable ADDRESS when its announce arrives from somewhere
   * new. Returns true only when something actually changed, so the caller can avoid a write.
   *
   * WHY ONLY THE ADDRESS AND NOT `last_seen`, which is the bug this card is about: `last_seen` had
   * exactly one writer (pairing) and was never refreshed, so every paired peer read "disconnected"
   * 90s after pairing forever. The fix for that is NOT to write it here — teams.json is the
   * git-committed trust store (14 changes in its whole history; its own header says durability
   * matters more than churn), and an announce arrives every 30s per peer. Persisting freshness here
   * would turn the trust store into ~2,880 commits-worth of diff per peer per day. Liveness is
   * therefore kept in memory by the layer and merged into the snapshot; only the address, which is
   * rare and is what an outbound send needs after a restart, is durable.
   */
  markPeerAddress(teamId: string, address: { host: string; port: number }): boolean {
    const current = this.listPeers()[teamId];
    if (!current) return false;
    const first = current.addresses[0];
    if (first && first.host === address.host && first.port === address.port) return false;
    return this.mutatePeer(teamId, (peer) => ({ ...peer,
      addresses: [{ host: address.host, port: address.port, learned: 'discovery', ts: Date.now() },
        ...peer.addresses.filter((a) => a.host !== address.host || a.port !== address.port)]
    })).ok;
  }

  /** C8: coordination is a separate, operator-owned grant. Trust, disclosure and a peer's
   * self-announced role never imply it. This is called only by the Settings IPC. */
  setPeerOrchestrationConsent(teamId: string, consent: boolean): boolean {
    return this.mutatePeer(teamId, (peer) => ({ ...peer, orchestrationConsent: consent })).ok;
  }

  /** t-772: the Settings panel's peer-controls row is THREE switches that the operator moves as
   *  one gesture, and the handler used to apply them as two separate calls — setPeerSharing then
   *  setPeerOrchestrationConsent — while returning a single verdict for the pair. Two writes, one
   *  answer: the second could be refused after the first had already landed, leaving a peer that
   *  discloses its capabilities but (or) may not coordinate, under an error message that said
   *  "trusted peer not found". The operator then sees the switches snap back to a state that is
   *  not what is on disk.
   *
   *  All three permissions now ride ONE temp+rename, so the change is whole or it never happened,
   *  and the single verdict is finally about a single write. */
  setPeerControls(teamId: string, controls: PeerControls): PeerWriteResult {
    return this.mutatePeer(teamId, (peer) => ({ ...peer,
      shareCapabilities: controls.shareCapabilities,
      shareResources: controls.shareResources,
      orchestrationConsent: controls.orchestrationConsent,
      codeTransferConsent: controls.codeTransferConsent }));
  }

  /** D9 code bytes are separate authority: pairing or orchestration consent cannot imply it. */
  setPeerCodeTransferConsent(teamId: string, consent: boolean): boolean {
    const root = this.deps.hiveRoot();
    if (!root) return false;
    const store = readTeamsStore(root), peer = store?.peers[teamId];
    if (!store || !peer) return false;
    peer.codeTransferConsent = consent;
    this.persist(root, store);
    return true;
  }

  /** C8 role ritual: promotion requires an existing trusted peer, that peer's explicit
   * confirmation, and our operator's per-peer orchestration consent. A wire role claim alone
   * can never call this method or satisfy these checks. Demotion is always locally safe. */
  setSelfRole(role: 'normal' | 'orchestrator', peerTeamId?: string): boolean {
    const root = this.deps.hiveRoot();
    if (!root) return false;
    const store = readTeamsStore(root);
    if (!store) return false;
    if (role === 'orchestrator') {
      const peer = peerTeamId ? store.peers[peerTeamId] : undefined;
      if (!peer || peer.orchestrationConsent !== true) return false;
      // t-776: local consent is still the authority; the proof is evidence the ceremony happened,
      // and evidence expires. One verdict function for all three checks so they cannot drift.
      const verdict = verifyRoleConfirmation({ verify: verifyCanonical }, { peerTeamId: peer.team_id,
        peerPublicKey: peer.pubkey, selfTeamId: store.self.team_id, proof: peer.roleConfirmation, now: Date.now() });
      if (!verdict.ok) { this.lastRoleProofRefusal = verdict.reason; return false; }
    }
    store.self = { ...store.self, role };
    if (!this.persist(root, store)) return false;
    this.cachedSelf = store.self;
    return true;
  }

  /** Transport-only intake for the peer's signed half of the ritual. No preload/IPC writer. */
  recordPeerRoleConfirmation(teamId: string, confirmation: StoredRoleConfirmation): RoleProofVerdict | { ok: false; reason: 'no-peer' } {
    const root = this.deps.hiveRoot();
    if (!root) return { ok: false, reason: 'no-peer' };
    const store = readTeamsStore(root), peer = store?.peers[teamId];
    if (!store || !peer) return { ok: false, reason: 'no-peer' };
    // t-776: returns the VERDICT, not a boolean. god's condition on refusing v1 proofs outright was
    // that the refusal be visible on both sides — and a boolean cannot tell an operator whether the
    // peer needs updating or the ceremony needs re-running. Those are different actions.
    const verdict = verifyRoleConfirmation({ verify: verifyCanonical }, { peerTeamId: teamId,
      peerPublicKey: peer.pubkey, selfTeamId: store.self.team_id, proof: confirmation, now: Date.now() });
    if (!verdict.ok) { this.lastRoleProofRefusal = verdict.reason; return verdict; }
    peer.roleConfirmation = { ...verdict.proof };
    this.persist(root, store);
    return verdict;
  }

  /** t-776: why the last role proof was refused, for the caller that owns the operator surface. */
  lastRoleProofRefusal: RoleProofRefusal | null = null;

  /** t-776 R2 (Ryan H2): remember the grant we just issued, so its expiry can be honoured later.
   *  Issuing authority and forgetting it is how an expiry becomes decorative. */
  recordIssuedRoleGrant(teamId: string, grant: IssuedRoleGrant): boolean {
    const root = this.deps.hiveRoot();
    if (!root) return false;
    const store = readTeamsStore(root), peer = store?.peers[teamId];
    if (!store || !peer) return false;
    peer.grantedRole = { ...grant };
    return this.persist(root, store);
  }

  /** t-776 R2: the role a peer may ACT in right now, derived from a live grant we issued — never
   *  from a stored role string, which outlives whatever made it true. */
  peerRoleAuthority(teamId: string, now = Date.now()): 'normal' | 'orchestrator' {
    const root = this.deps.hiveRoot();
    const store = root ? readTeamsStore(root) : null;
    return peerRoleAuthority(store?.peers[teamId]?.grantedRole, now);
  }

  peerHasValidRoleConfirmation(teamId: string): boolean {
    const root = this.deps.hiveRoot();
    const store = root ? readTeamsStore(root) : null, peer = store?.peers[teamId];
    if (!store || !peer) return false;
    return verifyRoleConfirmation({ verify: verifyCanonical }, { peerTeamId: teamId, peerPublicKey: peer.pubkey,
      selfTeamId: store.self.team_id, proof: peer.roleConfirmation, now: Date.now() }).ok;
  }

  peerSharing(teamId: string): { shareCapabilities: boolean; shareResources: boolean } {
    const root = this.deps.hiveRoot();
    const peer = root ? readTeamsStore(root)?.peers[teamId] : undefined;
    return { shareCapabilities: peer?.shareCapabilities === true, shareResources: peer?.shareResources === true };
  }

  /** Idempotent: the first call generates the key + team_id and persists them (when a hive
   *  root exists); every later call — this instance, or a future restart's fresh instance —
   *  returns the SAME record (identity stable across restarts, D13 tier 1). */
  /** t-772 R2/H2 (Ryan): the identity as an ANSWER, not as a record that looks like every other.
   *
   *  Calling the fallback "provisional" in a comment and a log line does not stop anything using
   *  it: startTeamLink took whatever ensureSelf returned and handed it to discovery and to the
   *  pairing handshake, whose closures then held it for the life of that layer. So the machine
   *  announced identity A, the disk later healed and stored identity B, and the two never met —
   *  the peer that paired with A had pinned a team_id this machine would never claim again.
   *
   *  Publication is now a question with a yes-or-no answer, and only `ok` may reach the wire. */
  durableSelf(): { ok: true; record: TeamRecord } | { ok: false; reason: PeerWriteFailure; record: TeamRecord } {
    const root = this.deps.hiveRoot();
    if (!root) return { ok: false, reason: 'no-hive-root', record: this.ensureSelf() };
    const record = this.ensureSelf();
    // The provisional record is the one thing that is never on disk. Everything else came from a
    // successful read or a successful write, which is exactly what durable means here.
    if (this.degraded && record.team_id === this.degraded.team_id) {
      const read = readTeamsStoreResult(root);
      return { ok: false, reason: read.state === 'unreadable' ? 'store-unreadable' : 'write-refused', record };
    }
    return { ok: true, record };
  }

  ensureSelf(): TeamRecord {
    if (this.cachedSelf) return this.cachedSelf;

    const root = this.deps.hiveRoot();
    const read = root ? readTeamsStoreResult(root) : ({ state: 'absent' } as const);
    if (read.state === 'unreadable') {
      // t-765: the store is THERE and we could not read it. Minting here is what wiped the peers:
      // a new team_id plus `peers: {}` written straight over a store we never managed to look at.
      // Nothing is written and nothing is cached as the durable identity — `cachedSelf` stays null
      // on purpose, so the very next call re-reads and the real record wins the moment the file
      // comes back. What is returned is a clearly degraded, in-memory-only record, stable for this
      // process so the identity does not flap while the fault lasts.
      return this.degradedSelf();
    }
    const existing = read.state === 'ok' ? read.store : null;
    if (existing?.self) {
      // Local runtime facts are not identity. Refresh them on every app version/config change
      // while preserving the stable key/team_id and every operator-owned permission.
      const refreshed = { ...existing.self, host_name: this.deps.hostName,
        mspc_version: this.deps.mspcVersion, capabilities: [...this.deps.capabilities] };
      if (JSON.stringify(refreshed) !== JSON.stringify(existing.self)) this.persist(root!, { ...existing, self: refreshed });
      this.cachedSelf = refreshed;
      return refreshed;
    }

    const { publicKeyPem } = loadOrCreateTeamKey(this.deps.userDataDir());
    const self: TeamRecord = {
      team_id: randomUUID(),
      host_name: this.deps.hostName,
      mspc_version: this.deps.mspcVersion,
      team_protocol: TEAM_PROTOCOL,
      capabilities: this.deps.capabilities,
      role: 'normal',
      pubkey: publicKeyPem,
      fingerprint: fingerprintOf(publicKeyPem),
      addresses: []
    };
    // `absent` (nothing was ever there) or `corrupt` (the bytes are safe in an aside and the path
    // is free): both are legitimately empty, so an empty peer map is the truth, not a wipe.
    //
    // t-772 R1/H2 (Ryan): this used to ignore the persist verdict — and once t-772 turned a write
    // error into a `false` instead of a throw, that became a fail-open of its own: the freshly
    // minted team_id was cached and returned although nothing reached the disk, so the identity
    // this machine announced was one the next instance would never recognise (it mints another).
    // An identity that did not persist is not an identity: fall back to the same provisional record
    // the unreadable case uses — stable for this process, never cached as durable, so the very next
    // call tries again and the real one wins the moment the disk comes back.
    if (root && !this.persist(root, { self, peers: existing?.peers ?? {} })) {
      console.error('[teamlink] the new team identity could not be persisted; serving a provisional one instead.');
      return this.degradedSelf();
    }
    this.cachedSelf = self;
    return self;
  }

  /** t-765: the identity used while teams.json exists but cannot be read. Never persisted, never
   *  promoted to `cachedSelf`, and minted once per process so it does not flap. The key itself
   *  lives in userData, not the hive, so the pubkey/fingerprint here are the REAL ones — only the
   *  team_id is provisional, which is what keeps this from being mistaken for the stored identity. */
  private degraded: TeamRecord | null = null;
  private degradedSelf(): TeamRecord {
    if (this.degraded) return this.degraded;
    const { publicKeyPem } = loadOrCreateTeamKey(this.deps.userDataDir());
    console.error('[teamlink] teams.json is unreadable: serving a provisional identity, NOT writing one.');
    this.degraded = {
      team_id: randomUUID(),
      host_name: this.deps.hostName,
      mspc_version: this.deps.mspcVersion,
      team_protocol: TEAM_PROTOCOL,
      capabilities: this.deps.capabilities,
      role: 'normal',
      pubkey: publicKeyPem,
      fingerprint: fingerprintOf(publicKeyPem),
      addresses: []
    };
    return this.degraded;
  }

  /** The codename actually shown/announced right now (Addendum §3: "derive at read time"). */
  currentCodename(): string {
    const self = this.ensureSelf();
    return effectiveCodename(self.team_id, self.codename);
  }

  /** Rename (Settings → Teams, single-writer IPC): writes ONLY `codename`. team_id, fingerprint,
   *  pubkey and every peer's trust state are untouched (Addendum §3) — a rename cannot re-pair
   *  or un-pair anything, it just changes a display label. */
  renameCodename(next: string): SelfPatchResult {
    return this.patchSelf((self) => ({ ...self, codename: next.trim() }));
  }

  /** "Reset to default" (Addendum §3): clears the stored override so the derived name (naming.ts)
   *  returns on the next read. Identity stays byte-identical. */
  resetCodename(): SelfPatchResult {
    return this.patchSelf((self) => {
      const { codename: _drop, ...rest } = self;
      return rest;
    });
  }

  /** Operator-chosen team/office name (D3) — disclosed to peers only after pairing, never in
   *  the pre-trust announce (Addendum §1). */
  renameTeam(next: string): SelfPatchResult {
    return this.patchSelf((self) => ({ ...self, team_name: next.trim() }));
  }

  /** Trusted peers (D3, keyed by team_id). Mirrors ensureSelf()'s "no root ⇒ nothing persists"
   *  contract — without a hive root there is nowhere to read a peer list back from, so a
   *  locked-out hive simply shows none rather than a stale in-memory guess. */
  listPeers(): Record<string, TeamRecord> {
    const root = this.deps.hiveRoot();
    const store = root ? readTeamsStore(root) : null;
    return store?.peers ?? {};
  }

  /** t-651: pairing.ts's finalizeTrust() is the ONLY caller — this method itself decides nothing
   *  about trust, it only persists a decision already made (D5's both-screens confirm). */
  pinPeer(record: TeamRecord): boolean {
    const root = this.deps.hiveRoot();
    if (!root) return false;
    const read = readTeamsStoreResult(root);
    // t-765: pinning a NEW peer must never be the act that forgets the old ones. On `unreadable`
    // the existing peer map is out of reach, so writing `{ [new]: record }` would drop every other
    // pairing — one EIO at the wrong moment and the operator re-pairs the whole team.
    if (read.state === 'unreadable') {
      console.error('[teamlink] teams.json unreadable: refusing to pin a peer over a store we cannot see.');
      return false;
    }
    // t-765 R1/MED (Ryan): the caller consumes a pending pairing and logs `team-paired` on the
    // strength of this call, so a refusal that returns void reads as success — the pairing is
    // announced, the pending row is gone, and nothing is on disk. It now reports what happened.
    const store = read.state === 'ok' ? read.store : { self: this.ensureSelf(), peers: {} };
    return this.persist(root, { ...store, peers: { ...store.peers, [record.team_id]: record } });
  }

  /** Revocation (D5): "unpair = delete the record." Queues are Phase 2+ and don't exist yet, so
   *  there is nothing else to preserve-then-mark-dead in Phase 1 — this is the whole operation.
   *
   *  t-766 (Oscar, in the t-765 gate): this returned void, and every one of its three early exits
   *  — no hive root, a store that would not read, a write the identity guard refuses — looked
   *  exactly like success to the caller, which then told the operator the peer was revoked. It was
   *  not: the pubkey is still pinned, the peer is still trusted, and the one person who could act
   *  on that has been told the opposite. Revocation is the security-critical direction of this
   *  file, so it is the last place a silent failure belongs. It now reports what happened; the IPC
   *  handler (controls.ts) turns the reason into something the operator can read. */
  unpinPeer(team_id: string): PeerWriteResult {
    const root = this.deps.hiveRoot();
    if (!root) return { ok: false, reason: 'no-hive-root' };
    const read = readTeamsStoreResult(root);
    if (read.state === 'unreadable') {
      console.error('[teamlink] teams.json unreadable: refusing to rewrite the peer list, so the unpair did NOT happen.');
      return { ok: false, reason: 'store-unreadable' };
    }
    const store = read.state === 'ok' ? read.store : null;
    // `absent`/`corrupt` (quarantined aside) both mean nothing is pinned any more, so an unpair
    // has nothing to remove. Reported as not-found rather than as success: the operator asked to
    // revoke a specific peer, and "there is no such pinned peer" is the honest answer to that.
    if (!store || !store.peers[team_id]) return { ok: false, reason: 'peer-not-found' };
    const { [team_id]: _drop, ...rest } = store.peers;
    return this.persist(root, { ...store, peers: rest }) ? { ok: true } : { ok: false, reason: 'write-refused' };
  }

  /** t-765 R1/HIGH (Ryan): the provisional identity must never reach disk, by ANY path.
   *
   *  Refusing at each call site was not enough, and the hole he found proves why: renameCodename on
   *  a fresh instance, with the fault on the FIRST read only, asked ensureSelf() (→ provisional) and
   *  then did its own read (→ ok). Neither call broke its own rule, and between them the provisional
   *  team_id was written straight over the real one. Two reads of a file that changed underneath are
   *  a race, not a mistake, so the guard belongs where the bytes leave: nothing whose `self` is the
   *  provisional record is written, whatever route asked for it. */
  private persist(root: string, store: TeamsStore): boolean {
    if (this.degraded && store.self?.team_id === this.degraded.team_id) {
      console.error('[teamlink] refusing to persist the provisional identity minted while teams.json was unreadable.');
      return false;
    }
    // t-772: a throw from here is not a verdict. It used to travel up through unpinPeer/the
    // permission setters into the IPC handler, where an `await` in the renderer turned it into a
    // rejected promise that nobody caught: the switch stayed stuck on `busy`, and no one was ever
    // told the write had been refused. The failure becomes a `false` that the caller must answer for.
    return writeTeamsStoreResult(root, store).ok;
  }

  /** t-772 R1/M3 (Ryan): this returned a TeamRecord and nothing else, so every refusal below came
   *  back looking exactly like a successful rename — the IPC then answered `{ ok: true }` over an
   *  unchanged disk. The record is still returned (callers show the name); what is new is that the
   *  caller is now told whether it is on disk. */
  private patchSelf(patch: (self: TeamRecord) => TeamRecord): SelfPatchResult {
    const root = this.deps.hiveRoot();
    if (!root) {
      // Nothing persists without a root (ensureSelf's own contract), so the patch is in-memory only.
      const updated = patch(this.ensureSelf());
      this.cachedSelf = updated;
      return { ok: false, reason: 'no-hive-root', record: updated };
    }
    const read = readTeamsStoreResult(root);
    // t-765: a rename is not worth the peer list. On `unreadable` the patch is refused outright —
    // writing `{ self: updated, peers: {} }` would trade a codename for every pairing, and caching
    // it would make a later successful read look like it had been applied.
    if (read.state === 'unreadable') {
      console.error('[teamlink] teams.json unreadable: refusing to rewrite self over a store we cannot see.');
      return { ok: false, reason: 'store-unreadable', record: this.ensureSelf() };
    }
    // R1/HIGH: patch the self we just READ, not whatever ensureSelf() happened to return earlier.
    // The stored record is the identity; ensureSelf is only consulted where there is none to read.
    const base = read.state === 'ok' ? read.store.self : this.ensureSelf();
    const updated = patch(base);
    const store = read.state === 'ok' ? read.store : { self: updated, peers: {} };
    // A refused write leaves the STORED record as the truth, and says so: the caller must not show
    // the new name as if it had been saved.
    if (!this.persist(root, { ...store, self: updated })) return { ok: false, reason: 'write-refused', record: base };
    this.cachedSelf = updated; // keep the cache in step, or the next ensureSelf() would revert it
    return { ok: true, record: updated };
  }
}

/** t-776: the v1 canonical. Kept ONLY so an old stored proof is still recognisable as v1;
 *  nothing verifies against it any more — see roleProof.ts for why there is no fallback. */
export function roleConfirmationCanonical(peerTeamId: string, targetTeamId: string, role: 'orchestrator'): string {
  return JSON.stringify({ kind: 'role-confirmation', peer_team_id: peerTeamId, role, target_team_id: targetTeamId });
}
