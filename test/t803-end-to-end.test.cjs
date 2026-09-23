'use strict';

/**
 * t-803 — A -> B -> A, end to end: an artifact PRODUCED on B reaches A and C11 joins it.
 *
 * This is the test god asked for, and the one the card exists for. Everything in it is real
 * except the socket: real git repositories on both sides, a real `git bundle` made from B's
 * commits, the real `ArtifactTransferStore` on A ingesting real chunks, the real `TeamQuarantine`
 * importing the real bundle, and the real `joinConvergence` deciding. Nothing about git,
 * transfers, quarantine or convergence is re-created here (t-778) — the only thing standing in
 * for the network is handing A the bytes B produced.
 *
 * WHY THE WHOLE CHAIN AND NOT THREE UNIT TESTS. Each link was already correct in isolation before
 * this card: C6 carried bytes, C7 could import a bundle, C11 could join a response. The defect was
 * that NOTHING CONNECTED THEM — `artifacts: []` on one end and no caller of `importBundle` on the
 * other. A test that stubbed either neighbour would have passed on the broken tree.
 *
 * The negative controls are the point of the file: each one removes exactly one link and shows the
 * join going red, so a future change that quietly breaks a link cannot leave this green.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { bundleCandidate, convergenceBlock, convergenceVerification, importClaimedArtifacts,
  artifactTransferId } = loadTs('src/main/teamlink/remoteArtifact.ts');
const { realGit } = loadTs('src/main/teamlink/baseVerify.ts');
const { joinConvergence, locallyImportedArtifacts } = loadTs('src/main/teamlink/convergence.ts');
const { ArtifactTransferStore, makeTransferOffer } = loadTs('src/main/teamlink/transfer.ts');
const { TeamQuarantine } = loadTs('src/main/teamlink/quarantine.ts');
const { artifactWireChunks } = loadTs('src/main/teamlink/statusTransferWire.ts');

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't803', GIT_AUTHOR_EMAIL: 't@803',
  GIT_COMMITTER_NAME: 't803', GIT_COMMITTER_EMAIL: 't@803',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (cwd, args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};
const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `t803-${label}-`));

// The transfer layer validates every id as a UUID (validateTransferOffer), so the fixtures use
// real ones rather than readable labels — a readable label is exactly what it refuses.
const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';
const CORRELATION = '33333333-3333-4333-8333-333333333333';
const GATES = { artifactTransfer: true, codeTransfer: true, codeConsent: true, emergencyStop: false };

/** The shared project, cloned to BOTH machines at different paths — as the real thing is. */
function shared() {
  const origin = tmp('origin');
  git(origin, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(origin, 'base.txt'), 'base');
  git(origin, ['add', '-A']); git(origin, ['commit', '-q', '-m', 'base']);
  const base = git(origin, ['rev-parse', 'HEAD']);
  const projectId = git(origin, ['rev-list', '--max-parents=0', 'HEAD']);

  const onB = tmp('machine-b');
  assert.equal(spawnSync('git', ['clone', '-q', origin, onB], { encoding: 'utf8', env: GIT_ENV }).status, 0);
  const onA = tmp('machine-a');
  assert.equal(spawnSync('git', ['clone', '-q', origin, onA], { encoding: 'utf8', env: GIT_ENV }).status, 0);
  return { base, projectId, onA, onB };
}

/** B does the work: a real commit on top of the agreed base. */
// t-810: B's work belongs on the card's result branch, so the helper puts it there. Everything
// downstream reads the branch, never HEAD — which is the whole point of the convention.
const CORR = '11111111-2222-4333-8444-555555555555';
const BRANCH = `team/remote-${CORR}`;

function workOnB(repo, message = 'the remote result') {
  if (!git(repo, ['branch', '--list', BRANCH])) git(repo, ['branch', BRANCH]);
  git(repo, ['checkout', '-q', BRANCH]);
  fs.writeFileSync(path.join(repo, 'result.txt'), message);
  git(repo, ['add', '-A']); git(repo, ['commit', '-q', '-m', message]);
  return git(repo, ['rev-parse', 'HEAD']);
}

function bundleDeps(root) {
  let n = 0;
  return { git: realGit, bundlePath: () => path.join(root, `out-${n++}.bundle`),
    readBundle: (p) => fs.readFileSync(p), removeBundle: (p) => fs.rmSync(p, { force: true }) };
}

function importDeps(transfers, quarantine, root) {
  return {
    viewTransfer: (id) => transfers.view(id),
    readCompleted: (id) => transfers.readCompleted(id),
    stagePath: (id) => path.join(root, `in-${id}.bundle`),
    writeStaged: (p, bytes) => fs.writeFileSync(p, bytes),
    removeStaged: (p) => fs.rmSync(p, { force: true }),
    importBundle: (file, qid) => quarantine.importBundle(file, qid)
  };
}

/**
 * The wire, minus the socket: B's real offer and real chunks into A's real store, in C6's own
 * order — offer, EXPLICIT request, then bytes. The request step is not a formality: C6 sends no
 * byte until the receiver has asked for the blob it was offered.
 */
function carry(transfers, offer, bytes) {
  assert.equal(transfers.offer(offer, GATES).accepted, true, 'A accepted the offer');
  assert.equal(transfers.request(offer.transfer_id, GATES).accepted, true, 'A explicitly requested the blob');
  for (const chunk of artifactWireChunks(offer.transfer_id, bytes)) {
    const got = transfers.receiveChunk(chunk, GATES);
    assert.equal(got.accepted, true, `A accepted chunk ${chunk.index}: ${got.reason ?? ''}`);
  }
  assert.equal(transfers.view(offer.transfer_id).status, 'complete', 'the transfer completed on A');
}

/** Everything B does to answer, producing the bytes and the signed-response claim. */
function answerFromB(env) {
  const candidate = workOnB(env.onB);
  const made = bundleCandidate(bundleDeps(env.work), env.onB, env.base, BRANCH, 64 * 1024 * 1024);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.equal(made.candidate_oid, candidate);

  const offer = makeTransferOffer({ transfer_id: artifactTransferId(CORRELATION), origin: TEAM_B,
    destination: TEAM_A, content_type: 'bundle', project: env.projectId, correlation_id: CORRELATION,
    files: ['candidate.bundle'] }, made.bytes, (f) => f === 'candidate.bundle');

  const block = convergenceBlock(env.base, offer, made.candidate_oid);
  assert.ok(block, 'B built a well-formed convergence block');
  return { offer, bytes: made.bytes, block, candidate };
}

function setup() {
  const env = shared();
  env.work = tmp('work');
  env.stage = tmp('stage');
  env.transferRoot = tmp('transfers');
  env.transfers = new ArtifactTransferStore(env.transferRoot);
  env.quarantine = new TeamQuarantine(env.onA);
  env.identity = { peer_team_id: TEAM_B, correlation_id: CORRELATION, project_id: env.projectId, base_oid: env.base };
  return env;
}

const respond = (env, block) => ({
  ...env.identity, status: 'done', artifacts: block.artifacts,
  verification: convergenceVerification({ self_reported: true, spend_basis: 'measured-window' },
    [`bundle:${block.artifacts[0].transfer_digest.slice(0, 12)}`])
});

test('t-803 A->B->A: an artifact produced on B reaches A and C11 joins it', () => {
  const env = setup();
  const answer = answerFromB(env);

  carry(env.transfers, answer.offer, answer.bytes);

  // THE STEP THAT DID NOT EXIST: a completed transfer becomes an imported one.
  const imported = importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage),
    env.identity, answer.block.artifacts);
  assert.deepEqual(imported, [{ transfer_id: answer.offer.transfer_id, ok: true }], JSON.stringify(imported));

  // A's two independent local authorities now both hold it, and C11 joins.
  const local = locallyImportedArtifacts(env.identity, answer.block.artifacts, env.transfers, env.quarantine);
  assert.equal(local.size, 1, 'the artifact is locally held by BOTH C6 and C7');
  const joined = joinConvergence(env.identity, respond(env, answer.block), local, false);
  assert.equal(joined.ok, true, `C11 joined: ${JSON.stringify(joined)}`);

  // And B's actual commit is really on A — in the QUARANTINE's own bare repo under the calculated
  // ref, NOT in A's working clone. That separation is the point of C7: the bytes arrive somewhere
  // a human can read them before anything can run, and A's checkout is untouched until Incorporate.
  const ref = `refs/heads/teams/${TEAM_B}/${CORRELATION}`;
  const quarantineRepo = path.join(env.onA, 'team', 'quarantine', 'objects.git');
  assert.equal(git(quarantineRepo, ['rev-parse', ref]), answer.candidate, 'B\'s commit is under the quarantine ref');
  assert.equal(git(quarantineRepo, ['show', `${ref}:result.txt`]), 'the remote result', 'and its CONTENT arrived');
  // The working clone is deliberately NOT advanced by an import.
  assert.equal(git(env.onA, ['rev-parse', 'HEAD']), env.base, 'A\'s own checkout is untouched');
});

test('t-803 NEGATIVE CONTROL: without the import step the join is artifact-mismatch', () => {
  const env = setup();
  const answer = answerFromB(env);
  carry(env.transfers, answer.offer, answer.bytes);

  // Everything except importClaimedArtifacts — which is exactly the tree before this card.
  const local = locallyImportedArtifacts(env.identity, answer.block.artifacts, env.transfers, env.quarantine);
  assert.equal(local.size, 0, 'a completed transfer alone is NOT a local binding');
  assert.deepEqual(joinConvergence(env.identity, respond(env, answer.block), local, false),
    { ok: false, reason: 'artifact-mismatch' }, 'this is what C11 did for every response before t-803');
});

test('t-803 NEGATIVE CONTROL: without the convergence block there is nothing to join at all', () => {
  const env = setup();
  const answer = answerFromB(env);
  carry(env.transfers, answer.offer, answer.bytes);
  importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage), env.identity, answer.block.artifacts);

  // t-797's shipped response: `artifacts: []` and no convergence block. The join "succeeds"
  // vacuously and carries NOTHING — which is why the empty list was never enough.
  const empty = { ...env.identity, status: 'done', artifacts: [],
    verification: convergenceVerification({ self_reported: true }, []) };
  const joined = joinConvergence(env.identity, empty, new Map(), false);
  assert.equal(joined.ok, true, 'an empty response is not a FAILURE...');
  assert.deepEqual(joined.response.artifacts, [], '...it simply has no artifacts to converge');
});

test('t-803 NEGATIVE CONTROL: a claim whose digest is not the stored offer is refused by the BINDING check', () => {
  const env = setup();
  const answer = answerFromB(env);
  carry(env.transfers, answer.offer, answer.bytes);

  // The claim names a digest the stored offer does not have. After the first-pass B2 fix this is
  // caught by the binding check — the transfer's DURABLE record is compared to this response
  // before anything is staged — rather than by the bytes comparison further down.
  const lying = [{ ...answer.block.artifacts[0], transfer_digest: 'a'.repeat(64) }];
  const outcome = importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage), env.identity, lying);
  assert.equal(outcome[0].ok, false);
  assert.equal(outcome[0].reason, 'transfer-not-bound-to-this-response');
  assert.equal(locallyImportedArtifacts(env.identity, lying, env.transfers, env.quarantine).size, 0);
});

/**
 * t-803 B2 (first-pass). The WIRE chooses which transfer id a response claims, and
 * `artifactTransferId` is deterministic and public, so the id is not a secret. Before the fix the
 * only gates were "is it complete" and "do the bytes hash to the claimed digest", and neither asks
 * whether that transfer belongs to THIS peer, correlation and project. `locallyImportedArtifacts`
 * does ask — but only after the import has already written a durable quarantine ref and an
 * `imports[correlation]` entry bound to another peer's bytes, which then makes the legitimate
 * import for that correlation fail as `correlation-conflict`.
 */
test('t-803 NEGATIVE CONTROL: a transfer completed for ANOTHER peer cannot be claimed by this response', () => {
  const env = setup();
  const answer = answerFromB(env);

  // The same bytes, but transferred from a THIRD machine under a different correlation.
  const TEAM_C = '44444444-4444-4444-8444-444444444444';
  const OTHER_CORR = '55555555-5555-4555-8555-555555555555';
  const foreign = makeTransferOffer({ transfer_id: artifactTransferId(OTHER_CORR), origin: TEAM_C,
    destination: TEAM_A, content_type: 'bundle', project: env.projectId, correlation_id: OTHER_CORR,
    files: ['candidate.bundle'] }, answer.bytes, () => true);
  carry(env.transfers, foreign, answer.bytes);

  // B's response claims C's completed transfer. The digest is genuine — it is the same bundle —
  // so the bytes check alone would have let this through.
  const claim = [{ transfer_id: foreign.transfer_id, transfer_digest: foreign.sha256,
    candidate_oid: answer.candidate }];
  const outcome = importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage), env.identity, claim);
  assert.deepEqual(outcome, [{ transfer_id: foreign.transfer_id, ok: false,
    reason: 'transfer-not-bound-to-this-response' }]);

  // And NOTHING durable was written: no ref, no import record, so the legitimate import for this
  // correlation can still happen afterwards.
  assert.equal(env.quarantine.hasImported({ team_id: TEAM_B, correlation_id: CORRELATION,
    project_id: env.projectId, transfer_digest: foreign.sha256, base_oid: env.base,
    candidate_oid: answer.candidate }), false, 'no durable quarantine state was left behind');

  carry(env.transfers, answer.offer, answer.bytes);
  assert.equal(importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage),
    env.identity, answer.block.artifacts)[0].ok, true, 'the real artifact still imports cleanly afterwards');
});

/**
 * The bytes-on-disk guard, which the B2 fix left UNCOVERED without anyone noticing — including me.
 *
 * Before B2, the test above ("a claim whose digest is not the stored offer") was what exercised
 * this check. B2 added the binding comparison in front of it, so that test now stops one step
 * earlier and this guard survived its own mutant: I could delete it and the whole file stayed
 * green. That is the same shape I hit twice tonight from other people's changes — a new gate makes
 * an old state unreachable and silently takes someone's coverage with it — except here I did it to
 * my own guard, in the same commit that added the gate.
 *
 * It is NOT dead code, which is why it is covered rather than removed. C6 verifies the whole blob
 * against the offer before marking a transfer `complete` (`transfer.ts`, final-checksum), so after
 * the binding check the only way these can disagree is if the blob CHANGED ON DISK afterwards —
 * corruption, or something editing the store between C6 completing and this read. `importBundle`
 * would also refuse it, as a generic `transfer-digest-mismatch`; this one names it and refuses
 * before anything is staged.
 */
test('t-803: a stored blob that changed on disk after completion is refused, and named', () => {
  const env = setup();
  const answer = answerFromB(env);
  carry(env.transfers, answer.offer, answer.bytes);

  // Control: as completed, it imports.
  assert.equal(importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage),
    env.identity, answer.block.artifacts)[0].ok, true, 'control: the untouched blob imports');

  // Now corrupt the stored bytes underneath a transfer C6 has already marked complete. The offer,
  // and therefore the binding, still match the claim — only the bytes have moved.
  const blob = path.join(env.transferRoot, 'team', 'transfers', 'blobs', `${answer.offer.transfer_id}.blob`);
  assert.ok(fs.existsSync(blob), 'precondition: the completed blob is where C6 stores it');
  fs.writeFileSync(blob, Buffer.concat([answer.bytes, Buffer.from('tampered')]));

  const fresh = new TeamQuarantine(tmp('q2'));
  const outcome = importClaimedArtifacts(importDeps(env.transfers, fresh, env.stage),
    env.identity, answer.block.artifacts);
  assert.deepEqual(outcome, [{ transfer_id: answer.offer.transfer_id, ok: false,
    reason: 'digest-does-not-match-bytes' }], 'the bytes are checked, and the refusal says which side moved');
  assert.equal(locallyImportedArtifacts(env.identity, answer.block.artifacts, env.transfers, fresh).size, 0);
});

/**
 * t-803 S1 (first-pass). `base..HEAD` being non-empty is not the same question as "is HEAD
 * descended from base": it is non-empty for ANY head that is not the base, including an unrelated
 * branch. The probe that found this checked out an orphan branch carrying a private file.
 */
test('t-810: what HEAD is doing no longer matters — only the card\'s own branch travels', () => {
  const env = setup();
  // The card's work, on the card's branch.
  const candidate = workOnB(env.onB);

  // And now B does something else entirely: an orphan branch with a private file, checked out.
  // Under t-803 this decided the answer (it was refused as `base-not-ancestor`). Under t-810 it
  // is simply irrelevant — which is the guarantee, stated as a test rather than as a comment.
  git(env.onB, ['checkout', '-q', '--orphan', 'private']);
  fs.writeFileSync(path.join(env.onB, 'secret.txt'), 'not the card result');
  git(env.onB, ['add', '-A']); git(env.onB, ['commit', '-q', '-m', 'unrelated local work']);

  const made = bundleCandidate(bundleDeps(env.work), env.onB, env.base, BRANCH, 64 * 1024 * 1024);
  assert.equal(made.ok, true, 'the result branch is still bundleable with HEAD somewhere else');
  assert.equal(made.candidate_oid, candidate, 'and the candidate is the BRANCH tip, not HEAD');
});

test('t-810: a result branch that does not descend from the base is DIVERGED, not shipped', () => {
  const env = setup();
  // The branch exists and carries commits — it just is not built on what A agreed to.
  git(env.onB, ['checkout', '-q', '--orphan', BRANCH]);
  fs.writeFileSync(path.join(env.onB, 'secret.txt'), 'a different history');
  git(env.onB, ['add', '-A']); git(env.onB, ['commit', '-q', '-m', 'unrelated history']);

  assert.deepEqual(bundleCandidate(bundleDeps(env.work), env.onB, env.base, BRANCH, 64 * 1024 * 1024),
    { ok: false, reason: 'result-branch-diverged' });
});

test('t-810: no result branch at all is MISSING, and is not silently HEAD', () => {
  const env = setup();
  // A commit on the trunk, exactly the shape t-803 would have shipped as the card's answer.
  fs.writeFileSync(path.join(env.onB, 'elsewhere.txt'), 'work the card did not ask for');
  git(env.onB, ['add', '-A']); git(env.onB, ['commit', '-q', '-m', 'unrelated local work']);

  assert.deepEqual(bundleCandidate(bundleDeps(env.work), env.onB, env.base, BRANCH, 64 * 1024 * 1024),
    { ok: false, reason: 'result-branch-missing' });

  // Positive control: create the branch and commit on it, and the artifact appears.
  workOnB(env.onB);
  assert.equal(bundleCandidate(bundleDeps(env.work), env.onB, env.base, BRANCH, 64 * 1024 * 1024).ok, true);
});

test('t-803 NEGATIVE CONTROL: a transfer that never completed imports nothing', () => {
  const env = setup();
  const answer = answerFromB(env);
  // The offer arrives; the chunks never do.
  assert.equal(env.transfers.offer(answer.offer, GATES).accepted, true);
  assert.notEqual(env.transfers.view(answer.offer.transfer_id).status, 'complete');

  const outcome = importClaimedArtifacts(importDeps(env.transfers, env.quarantine, env.stage),
    env.identity, answer.block.artifacts);
  assert.deepEqual(outcome, [{ transfer_id: answer.offer.transfer_id, ok: false, reason: 'transfer-not-complete' }]);
  assert.deepEqual(joinConvergence(env.identity, respond(env, answer.block),
    locallyImportedArtifacts(env.identity, answer.block.artifacts, env.transfers, env.quarantine), false),
  { ok: false, reason: 'artifact-mismatch' });
});

test('t-803: the same answer sent twice imports once and still joins (a lost ACK is not two results)', () => {
  const env = setup();
  const answer = answerFromB(env);
  carry(env.transfers, answer.offer, answer.bytes);
  const deps = importDeps(env.transfers, env.quarantine, env.stage);

  assert.equal(importClaimedArtifacts(deps, env.identity, answer.block.artifacts)[0].ok, true);
  // The redelivery: same correlation, same derived transfer id, same bytes.
  const again = importClaimedArtifacts(deps, env.identity, answer.block.artifacts);
  assert.equal(again[0].ok, true, `a replay is not an error: ${JSON.stringify(again)}`);

  assert.equal(locallyImportedArtifacts(env.identity, answer.block.artifacts, env.transfers, env.quarantine).size, 1);
  assert.equal(joinConvergence(env.identity, respond(env, answer.block),
    locallyImportedArtifacts(env.identity, answer.block.artifacts, env.transfers, env.quarantine), false).ok, true);
  // The transfer id is derived from the correlation precisely so the retry is the SAME transfer.
  assert.equal(answer.offer.transfer_id, artifactTransferId(CORRELATION));
});

test('t-803: a card that committed nothing answers with no artifacts, and that is not a failure', () => {
  const env = setup();
  // t-810: B prepares the branch when it materializes the card, so "the worker committed nothing"
  // is the branch sitting exactly ON the base — NOT the branch being absent. The two are
  // different facts about B and they have different names; this is where that is worth proving,
  // because before the convention they were the same silence.
  git(env.onB, ['branch', BRANCH, env.base]);
  const made = bundleCandidate(bundleDeps(env.work), env.onB, env.base, BRANCH, 64 * 1024 * 1024);
  assert.deepEqual(made, { ok: false, reason: 'nothing-committed' });

  // The answer still goes, with the honest empty list t-797 already shipped.
  const empty = { ...env.identity, status: 'done', artifacts: [],
    verification: convergenceVerification({ self_reported: true }, []) };
  assert.equal(joinConvergence(env.identity, empty, new Map(), false).ok, true);
});
