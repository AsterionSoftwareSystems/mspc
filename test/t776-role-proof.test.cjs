'use strict';

/**
 * t-776 (role-proof-v2) — a role confirmation that expires, and refuses out loud.
 *
 * Jim's #6: `roleConfirmationCanonical` was `{kind, peer_team_id, role, target_team_id}` — wholly
 * static, so once B confirmed A as orchestrator, A held a proof that verified FOREVER, including
 * after B revoked consent. He called it harmless *today* because nothing on the receiving side
 * consults the peer's proof, and named the day it stops being harmless: "the day any receiving-side
 * check trusts the proof instead of the local flag."
 *
 * t-776 is that day — the inbound authority gate this card switches on is a receiving-side check —
 * which is why the lifetime lands BEFORE the gate does.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  verifyRoleConfirmation, mintRoleConfirmation, roleConfirmationCanonicalV2, roleProofRefusalNote,
  ROLE_PROOF_TTL_MS, ROLE_PROOF_CLOCK_SKEW_MS
} = loadTs('src/main/teamlink/roleProof.ts');
const { roleConfirmationCanonical } = loadTs('src/main/teamlink/teamlink.ts');

const PEER = 'peer-team-1', SELF = 'self-team-2', NOW = 1_700_000_000_000;

/** A verifier that accepts exactly one (key, canonical, sig) triple — real signing is ed25519's
 *  job and is already covered; what these tests hold is WHICH canonical gets verified. */
const signerFor = (key) => ({
  sign: (canonical) => `sig(${key}|${canonical})`,
  deps: { verify: (publicKey, canonical, sig) => sig === `sig(${publicKey}|${canonical})` }
});

const { sign, deps } = signerFor('peer-pubkey');
const judge = (proof, now = NOW, selfTeamId = SELF) =>
  verifyRoleConfirmation(deps, { peerTeamId: PEER, peerPublicKey: 'peer-pubkey', selfTeamId, proof, now });

const freshProof = (now = NOW, ttl = ROLE_PROOF_TTL_MS) => mintRoleConfirmation(sign, PEER, SELF, now, ttl);

/* ───────────────────────────── the positive control ───────────────────────────── */

test('t776-proof: a freshly minted confirmation verifies', () => {
  const verdict = judge(freshProof());
  assert.equal(verdict.ok, true, verdict.ok ? '' : verdict.reason);
  assert.equal(verdict.proof.target_team_id, SELF);
  assert.ok(verdict.proof.nonce, 'and it carries the ceremony nonce');
});

/* ─────────────────────── the defect Jim named, now closed ─────────────────────── */

test('t776-proof: THE CASE — a proof does not verify forever', () => {
  // The whole of #6 in one assertion: same proof, same key, same everything, later clock.
  const proof = freshProof(NOW);
  assert.equal(judge(proof, NOW + ROLE_PROOF_TTL_MS - 1).ok, true, 'good right up to the edge');

  const after = judge(proof, NOW + ROLE_PROOF_TTL_MS);
  assert.equal(after.ok, false);
  assert.equal(after.reason, 'expired', 'and at the edge it stops — this is what "forever" was');
});

test('t776-proof: two ceremonies between the same pair produce DIFFERENT proofs', () => {
  // What the nonce buys, and it is not the same thing the expiry buys. Without it, an old proof is
  // byte-identical to the current one, so re-pairing can never invalidate anything.
  const a = freshProof(NOW), b = freshProof(NOW);
  assert.notEqual(a.nonce, b.nonce);
  assert.notEqual(a.sig, b.sig, 'so the two ceremonies are distinguishable at the signature');
});

/* ──────────────────── no v1 fallback, and the refusal is LOUD ──────────────────── */

test('t776-proof: a v1 proof is REFUSED, and named as a legacy build', () => {
  // god's ruling: no compatibility fallback, because accepting an unexpiring proof "for
  // compatibility" rebuilds the exact hole being closed. The refusal must say which of the two
  // operator actions applies — update the peer, or re-run the ceremony.
  const v1 = { target_team_id: SELF, role: 'orchestrator', sig: `sig(peer-pubkey|${roleConfirmationCanonical(PEER, SELF, 'orchestrator')})` };

  const verdict = judge(v1);
  assert.equal(verdict.ok, false, 'a genuinely signed v1 proof still does not pass');
  assert.equal(verdict.reason, 'legacy-format',
    'and it is NOT reported as a bad signature — the signature is fine, the format is old');
});

test('t776-proof: every refusal carries an operator note that says what to DO', () => {
  // The condition god attached to removing the fallback: the refusal has to be visible on both
  // sides, never a silent nothing or a pairing that looks fine and does nothing.
  for (const reason of ['no-proof', 'legacy-format', 'expired', 'not-yet-valid', 'wrong-target', 'wrong-role', 'bad-signature']) {
    const note = roleProofRefusalNote(reason);
    assert.equal(typeof note, 'string');
    assert.ok(note.length > 20, `${reason} needs a real sentence, got: ${note}`);
  }
  assert.match(roleProofRefusalNote('legacy-format'), /older build/,
    'the v1 case names the peer’s BUILD, which is the actionable fact');
  assert.match(roleProofRefusalNote('expired'), /set the role again/,
    'and the expired case names the ceremony, which is a different action');
});

test('t776-proof: a v1 signature cannot verify against the v2 canonical', () => {
  // `kind` carries the version, so the two formats cannot be confused even if a caller tried to
  // feed v1 bytes through the v2 path with the lifetime fields bolted on.
  const smuggled = {
    target_team_id: SELF, role: 'orchestrator', nonce: 'n', issued_at: NOW, expires_at: NOW + 1000,
    sig: `sig(peer-pubkey|${roleConfirmationCanonical(PEER, SELF, 'orchestrator')})`
  };
  const verdict = judge(smuggled);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'bad-signature', 'the v1 signature does not cover the lifetime fields');
});

/* ───────────────────────────── the remaining guards ───────────────────────────── */

test('t776-proof: a proof issued for someone else does not authorize us', () => {
  const verdict = judge(freshProof(), NOW, 'a-different-team');
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'wrong-target');
});

test('t776-proof: a forward-dated proof is refused rather than trusted', () => {
  // Dating a proof into the future is how you would try to buy extra lifetime.
  const future = freshProof(NOW + ROLE_PROOF_CLOCK_SKEW_MS + 1_000);
  const verdict = judge(future, NOW);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'not-yet-valid');
});

test('t776-proof: ordinary clock skew between two machines is tolerated', () => {
  // The positive control for the guard above: a real pair of machines disagreeing by seconds must
  // still be able to orchestrate, or the fix is a denial of service.
  const slightlyAhead = freshProof(NOW + ROLE_PROOF_CLOCK_SKEW_MS - 1_000);
  assert.equal(judge(slightlyAhead, NOW).ok, true);
});

test('t776-proof: a tampered signature is refused', () => {
  const proof = { ...freshProof(), sig: 'sig(peer-pubkey|something-else)' };
  const verdict = judge(proof);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'bad-signature');
});

test('t776-proof: no proof at all is its own answer', () => {
  assert.equal(judge(undefined).reason, 'no-proof');
  assert.equal(judge(null).reason, 'no-proof');
});

test('t776-proof: a nonsensical window (expires before it is issued) is refused', () => {
  const proof = freshProof();
  const verdict = judge({ ...proof, expires_at: proof.issued_at - 1 });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, 'expired');
});

test('t776-proof: the canonical binds every field that matters', () => {
  // If a field were left out of the canonical, it could be edited after signing without breaking
  // the signature — which is how an expiry gets quietly extended.
  const base = roleConfirmationCanonicalV2(PEER, SELF, 'orchestrator', 'n1', 10, 20);
  for (const [label, other] of [
    ['peer', roleConfirmationCanonicalV2('other-peer', SELF, 'orchestrator', 'n1', 10, 20)],
    ['target', roleConfirmationCanonicalV2(PEER, 'other-self', 'orchestrator', 'n1', 10, 20)],
    ['nonce', roleConfirmationCanonicalV2(PEER, SELF, 'orchestrator', 'n2', 10, 20)],
    ['issued_at', roleConfirmationCanonicalV2(PEER, SELF, 'orchestrator', 'n1', 11, 20)],
    ['expires_at', roleConfirmationCanonicalV2(PEER, SELF, 'orchestrator', 'n1', 10, 21)]
  ]) {
    assert.notEqual(other, base, `${label} must be inside the signed bytes`);
  }
  assert.match(base, /role-confirmation-v2/, 'and the version is part of what is signed');
});

/* ───────── R2 (Ryan H2): the grant we ISSUE, and honouring its expiry ───────── */

const { grantIsLive, peerRoleAuthority } = loadTs('src/main/teamlink/roleProof.ts');

const grant = (over = {}) => ({ role: 'orchestrator', nonce: 'n-1', issued_at: NOW, expires_at: NOW + ROLE_PROOF_TTL_MS, ...over });

test('t776-proof R2: THE CASE — an EXPIRED grant gives a peer no authority', () => {
  // Ryan H2. The inbound gate read `peer.role`, a stored string, and my commit-1 expiry was
  // verified nowhere that mattered: absent or expired evidence was accepted with the switches on.
  // Authority is now DERIVED from a grant we issued and can watch lapse.
  assert.equal(peerRoleAuthority(grant(), NOW), 'orchestrator');
  assert.equal(peerRoleAuthority(grant(), NOW + ROLE_PROOF_TTL_MS), 'normal',
    'the moment it lapses, the peer is an ordinary peer again');
});

test('t776-proof R2: a peer we granted NOTHING has no authority — the default for every peer', () => {
  assert.equal(peerRoleAuthority(undefined, NOW), 'normal');
  assert.equal(peerRoleAuthority(null, NOW), 'normal');
});

test('t776-proof R2: a v1-shaped grant (no nonce) is refused, not treated as eternal', () => {
  // A grant with no lifetime fields is exactly the thing whose absence of expiry started all this.
  assert.equal(grantIsLive({ role: 'orchestrator', issued_at: NOW, expires_at: NOW + 1000 }, NOW), false);
  assert.equal(grantIsLive(grant({ nonce: '' }), NOW), false);
});

test('t776-proof R2: a nonsensical window grants nothing', () => {
  assert.equal(grantIsLive(grant({ expires_at: NOW - 1 }), NOW), false, 'expires before it is issued');
  assert.equal(grantIsLive(grant({ issued_at: 'soon' }), NOW), false);
  assert.equal(grantIsLive(grant({ expires_at: Infinity }), NOW), false, 'a grant that never ends is not a grant');
});

test('t776-proof R2: a grant for some other role is not an orchestrator grant', () => {
  assert.equal(grantIsLive(grant({ role: 'normal' }), NOW), false);
});

test('t776-proof R2 (control): a live, well-formed grant does authorize', () => {
  // Without this, a predicate that refused everything would satisfy every assertion above.
  assert.equal(grantIsLive(grant(), NOW), true);
  assert.equal(grantIsLive(grant(), NOW + ROLE_PROOF_TTL_MS - 1), true, 'right up to the edge');
});
