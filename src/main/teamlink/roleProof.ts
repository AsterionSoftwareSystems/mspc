/**
 * t-776 — role confirmation proofs that expire, and say why when they don't verify.
 *
 * Jim's security review (#6): `roleConfirmationCanonical` was `{kind, peer_team_id, role,
 * target_team_id}` — entirely static. Once B confirmed A as orchestrator, A held a proof that
 * verified FOREVER, including after B revoked consent. He called it harmless *today* because B
 * never consults A's proof; B reads its own local `orchestrationConsent`. And he named the day it
 * stops being harmless: "the day any receiving-side check trusts the proof instead of the local
 * flag."
 *
 * t-776 is that day. The inbound authority gate this card switches on is a receiving-side check.
 * So the proof has to grow a lifetime before the gate starts trusting it, not after — which is why
 * this lands as its own commit, ordered BEFORE the base-verification one.
 *
 * WHAT A NONCE AND AN EXPIRY EACH BUY, because they are not the same thing:
 *  - the EXPIRY bounds how long a proof outlives the ceremony that produced it. It is the backstop
 *    for the case Jim described: a pairing that ended, a consent that was withdrawn, a machine that
 *    changed hands.
 *  - the NONCE binds a proof to ONE ceremony. Without it, two ceremonies between the same pair
 *    produce byte-identical proofs, so an old one is indistinguishable from the current one and
 *    re-pairing cannot invalidate anything.
 *
 * Neither replaces the local consent flag. This is defence in depth: local consent is the
 * authority, the proof is evidence the ceremony happened, and evidence should not be eternal.
 *
 * NO v1 FALLBACK — god's ruling, and the reason is the whole point: accepting an unexpiring proof
 * "for compatibility" rebuilds exactly the hole being closed. A v1 proof is REFUSED. But it is
 * refused LOUDLY: `legacy-format` is a distinct verdict precisely so the operator on both sides can
 * be told "that peer runs an older build — update it to orchestrate", instead of watching a pairing
 * that looks fine and quietly does nothing.
 */
import { randomUUID } from 'node:crypto';

/**
 * How long a confirmation stays good. A judgement call, named here so it is tuneable in one place
 * and arguable in review rather than buried.
 *
 * Short TTLs are not free: nothing re-runs this ceremony automatically, so an expiry is operator
 * friction — the human has to set the role again. 30 days keeps a proof from outliving a pairing by
 * any meaningful margin while never interrupting a floor that is working. The real revocation path
 * stays immediate and local (clear `orchestrationConsent`); this only bounds the evidence.
 */
export const ROLE_PROOF_TTL_MS = 30 * 24 * 60 * 60_000;

/** Tolerance for two machines' clocks disagreeing. Beyond this a proof issued "in the future" is
 *  refused rather than trusted — a forward-dated proof is how you'd try to buy extra lifetime. */
export const ROLE_PROOF_CLOCK_SKEW_MS = 5 * 60_000;

/** The v2 proof as it is stored and as it travels. `nonce` binds it to one ceremony. */
export interface RoleConfirmationV2 {
  target_team_id: string;
  role: 'orchestrator';
  nonce: string;
  issued_at: number;
  expires_at: number;
  sig: string;
}

/** What is stored may still be a v1 proof written by an older build: every field beyond the
 *  original three is optional here, and their ABSENCE is what `legacy-format` detects. */
export type StoredRoleConfirmation = {
  target_team_id: string;
  role: 'orchestrator';
  sig: string;
  nonce?: string;
  issued_at?: number;
  expires_at?: number;
};

export type RoleProofRefusal =
  /** No proof at all — the ceremony never happened. */
  | 'no-proof'
  /** A v1 proof: signed, genuine, and unexpiring. Refused ON PURPOSE; tell the operator. */
  | 'legacy-format'
  /** Well-formed v2, but its lifetime is over. Re-run the ceremony. */
  | 'expired'
  /** Issued far enough in the future that we will not accept it. */
  | 'not-yet-valid'
  | 'wrong-target'
  | 'wrong-role'
  | 'bad-signature';

export type RoleProofVerdict = { ok: true; proof: RoleConfirmationV2 } | { ok: false; reason: RoleProofRefusal };

/**
 * The v2 canonical. `kind` carries the version, so a v1 signature can never verify against a v2
 * canonical even if every other field matched — the formats cannot be confused for one another.
 */
export function roleConfirmationCanonicalV2(
  peerTeamId: string, targetTeamId: string, role: 'orchestrator',
  nonce: string, issuedAt: number, expiresAt: number
): string {
  return JSON.stringify({
    kind: 'role-confirmation-v2', peer_team_id: peerTeamId, role, target_team_id: targetTeamId,
    nonce, issued_at: issuedAt, expires_at: expiresAt
  });
}

/** Mint the signed v2 fields for a fresh ceremony. */
export function mintRoleConfirmation(
  sign: (canonical: string) => string,
  issuerTeamId: string, targetTeamId: string, now: number, ttlMs = ROLE_PROOF_TTL_MS
): RoleConfirmationV2 {
  const nonce = randomUUID();
  const issued_at = now;
  const expires_at = now + ttlMs;
  return {
    target_team_id: targetTeamId, role: 'orchestrator', nonce, issued_at, expires_at,
    sig: sign(roleConfirmationCanonicalV2(issuerTeamId, targetTeamId, 'orchestrator', nonce, issued_at, expires_at))
  };
}

/**
 * The single place a role proof is judged. Every call site routes through here so the three
 * existing checks cannot drift into three slightly different ideas of "valid".
 *
 * Returns a REASON rather than a boolean because god's condition on removing the v1 fallback was
 * that the refusal has to be visible on both sides. A boolean cannot tell an operator whether the
 * peer needs updating or the ceremony needs re-running, and those are different actions.
 *
 * Order matters: cheap structural checks first, signature last. The signature is the expensive one
 * and there is nothing to learn from verifying a proof aimed at someone else.
 */
export function verifyRoleConfirmation(deps: {
  verify(publicKey: string, canonical: string, sig: string): boolean;
}, args: {
  peerTeamId: string; peerPublicKey: string; selfTeamId: string;
  proof: StoredRoleConfirmation | undefined | null; now: number;
}): RoleProofVerdict {
  const { proof } = args;
  if (!proof) return { ok: false, reason: 'no-proof' };
  // A v1 proof is exactly one that carries none of the lifetime fields. Checked before anything
  // else so the operator message is about the peer's BUILD, which is the actionable fact.
  if (typeof proof.nonce !== 'string' || !proof.nonce
    || typeof proof.issued_at !== 'number' || typeof proof.expires_at !== 'number') {
    return { ok: false, reason: 'legacy-format' };
  }
  if (proof.role !== 'orchestrator') return { ok: false, reason: 'wrong-role' };
  if (proof.target_team_id !== args.selfTeamId) return { ok: false, reason: 'wrong-target' };
  if (!Number.isFinite(proof.issued_at) || !Number.isFinite(proof.expires_at)
    || proof.expires_at <= proof.issued_at) return { ok: false, reason: 'expired' };
  if (proof.issued_at > args.now + ROLE_PROOF_CLOCK_SKEW_MS) return { ok: false, reason: 'not-yet-valid' };
  if (args.now >= proof.expires_at) return { ok: false, reason: 'expired' };

  const canonical = roleConfirmationCanonicalV2(
    args.peerTeamId, proof.target_team_id, proof.role, proof.nonce, proof.issued_at, proof.expires_at);
  if (!deps.verify(args.peerPublicKey, canonical, proof.sig)) return { ok: false, reason: 'bad-signature' };
  return { ok: true, proof: proof as RoleConfirmationV2 };
}

/**
 * Operator-facing explanation of a refusal. Kept beside the verdict so a new refusal reason cannot
 * be added without someone deciding what the human is supposed to do about it.
 *
 * English here is deliberate: these strings reach the hive log (`team-role-proof-refused`), which
 * is operator/diagnostic surface, not translated product UI.
 */
export function roleProofRefusalNote(reason: RoleProofRefusal): string {
  switch (reason) {
    case 'legacy-format':
      return 'that peer runs an older build whose role confirmation never expires; update it to orchestrate';
    case 'expired':
      return 'the role confirmation has expired; set the role again to re-run the ceremony';
    case 'not-yet-valid':
      return 'the role confirmation is dated in the future; check the clocks on both machines';
    case 'no-proof':
      return 'no role confirmation from that peer yet';
    case 'wrong-target':
      return 'that role confirmation was issued for a different team';
    case 'wrong-role':
      return 'that confirmation does not grant the orchestrator role';
    case 'bad-signature':
      return 'the role confirmation signature did not verify against the pinned peer key';
  }
}

/**
 * t-776 R2 (Ryan H2) — the grant this machine ISSUED to a peer.
 *
 * `onRoleRequest` signs a confirmation saying a peer may orchestrate us, and then forgot it: the
 * proof went out and nothing local remembered that it had been given, or when it lapses. So the
 * inbound gate had nothing to consult and fell back to `peer.role`, a stored string that (as it
 * turns out) NOTHING ever writes to 'orchestrator' — a gate input with no writer, which is the
 * same "wired to a constant" shape as the base booleans, arrived at by accident instead of design.
 *
 * Recording what we issued is what makes the expiry from role-proof-v2 load-bearing. Before this,
 * a proof could expire and nothing on the receiving side would notice, which is precisely the
 * condition Jim said would stop being harmless "the day any receiving-side check trusts the proof".
 */
export interface IssuedRoleGrant {
  role: 'orchestrator';
  nonce: string;
  issued_at: number;
  expires_at: number;
}

/**
 * Is a grant we issued still in force?
 *
 * Absent is not live — a peer we never granted anything to has no authority, and that is the
 * default state of every peer. Expired is not live either: the whole point of an expiry is that
 * someone eventually stops honouring it, and the receiving side is the only one that can.
 */
export function grantIsLive(grant: IssuedRoleGrant | undefined | null, now: number): boolean {
  if (!grant || grant.role !== 'orchestrator') return false;
  if (typeof grant.issued_at !== 'number' || typeof grant.expires_at !== 'number') return false;
  if (!Number.isFinite(grant.issued_at) || !Number.isFinite(grant.expires_at)) return false;
  if (grant.expires_at <= grant.issued_at) return false;
  if (typeof grant.nonce !== 'string' || !grant.nonce) return false; // a v1-shaped grant never expires; refuse it
  return now < grant.expires_at;
}

/**
 * What role a peer may actually act in, from OUR records.
 *
 * Deliberately derived rather than stored: a stored role is a claim that outlives whatever made it
 * true. This is the fact the inbound authority gate consumes.
 */
export function peerRoleAuthority(grant: IssuedRoleGrant | undefined | null, now: number): 'normal' | 'orchestrator' {
  return grantIsLive(grant, now) ? 'orchestrator' : 'normal';
}
