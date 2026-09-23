'use strict';

/**
 * t-776 R2 (Ryan M5) — the guard that holds the whole 0.4.654 posture had no removal-red.
 *
 * My committed tests proved the PREDICATE (`inboundTaskAllowed` refuses when the switches are off)
 * and that production *mentions* it (a source-level regex). Neither proves production USES it.
 * Ryan removed one conjunct from the real source —
 *
 *     if (peer && cfg?.peerComm === true && taskAllowed)   →   if (peer && cfg?.peerComm === true)
 *
 * — which opens inbound with every operator switch OFF, and all 60 of my assertions stayed green.
 *
 * That is precisely the lesson I wrote into my own design about the 6th control, one level lower
 * down, and I still missed it: a test that a guard EXISTS is not a test that it is WIRED. So this
 * file executes the actual `authorize` callback lifted out of index.ts, with stub collaborators,
 * and asserts the OUTCOME. Delete the conjunct and this goes red.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');

/**
 * Lift the production `authorize` callback out of index.ts by brace matching.
 *
 * Deliberately NOT a copy of the logic: a reimplementation would pass forever while production
 * rotted, which is the failure this file exists to catch.
 */
/** Generic brace-matched lift of a named member, for the probes below. */
function extract(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `${marker} must be findable — if this throws the shape moved and the probe needs updating, not deleting`);
  let depth = 0;
  for (let j = source.indexOf('{', start + marker.length - 1); j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') { depth--; if (depth === 0) return source.slice(start, j + 1); }
  }
  throw new Error('unbalanced braces');
}

function extractAuthorize(source) {
  const marker = 'authorize: (envelope) => {';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'the production authorize callback must be findable — if this throws, the shape moved and this probe needs updating, not deleting');
  let depth = 0, i = source.indexOf('{', start + marker.length - 1);
  for (let j = i; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') { depth--; if (depth === 0) return source.slice(start + 'authorize: '.length, j + 1); }
  }
  throw new Error('unbalanced braces while extracting authorize');
}

const { inboundTaskAllowed, inboundTaskBudgetAllowed } = loadTs('src/main/teamlink/taskWire.ts');
const { baseFactsFor } = loadTs('src/main/teamlink/baseVerify.ts');

/** Compile the lifted callback with its collaborators injected. */
function productionAuthorize(world) {
  const js = ts.transpileModule(`(${extractAuthorize(SOURCE)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None }
  }).outputText;
  const make = new Function('currentPeer', 'readConfig', 'baseFactsFor', 'realGit',
    'inboundTaskAllowed', 'inboundTaskBudgetAllowed', 'link', 'hive', `return ${js};`);
  return make(world.currentPeer, world.readConfig, baseFactsFor, world.realGit,
    inboundTaskAllowed, inboundTaskBudgetAllowed, world.link, world.hive);
}

const OID = 'a'.repeat(40);
const PROJECT = 'f'.repeat(40);

/** A world where everything except the operator switches says yes. */
function world(over = {}) {
  const teams = { enabled: true, peerComm: true, remoteTaskIn: true, emergencyStop: false, ...(over.teams ?? {}) };
  return {
    currentPeer: () => over.peer === null ? undefined : { orchestrationConsent: true, role: 'orchestrator', pubkey: 'k', addresses: [], ...(over.peer ?? {}) },
    readConfig: () => ({ teams, registeredRepos: ['/dev/munder'] }),
    // git says: the history is COMPLETE, HEAD is known, the repo's root IS the project, and the
    // base is present and an ancestor. The shallow answer matters since R4 — a truncated history
    // cannot know its own root, so it is undeterminable and the gate closes.
    realGit: (_p, args) => args[0] === 'rev-parse' && args[1] === '--is-shallow-repository'
      ? { status: 0, stdout: 'false\n' }
      : args[0] === 'rev-parse' ? { status: 0, stdout: `${'c'.repeat(40)}\n` }
        : args[0] === 'rev-list' ? { status: 0, stdout: `${PROJECT}\n` }
          : { status: 0, stdout: '' },
    link: { ensureSelf: () => ({ role: 'normal', team_id: 'self' }),
      peerRoleAuthority: () => over.peerRoleAuthority ?? 'orchestrator' },
    hive: { appendLog: () => {} }
  };
}

const taskRequest = () => ({
  type: 'task_request', origin_team: 'team-alpha', message_id: 'm-1', seq: 1,
  destination_team: 'self', correlation_id: 'c-1',
  // A realistic provenance: the REAL pipeline reads operator_policy.delegation_depth, which a
  // thinner fixture would never have surfaced — the same class of gap as stubbing the pipeline
  // itself. If the envelope is not shaped like a real one, neither is the test.
  provenance: { workflow_id: 'wf-1', hop_count: 0, generation: 0, created_at: 1,
    budget: { tokens: 10_000, usd: 10, wall_ms: 60_000, bytes: 10 },
    operator_policy: { delegation_depth: 0 } },
  payload: { project_id: PROJECT, base_commit: OID,
    remote_budget_ceiling: { tokens: 100, usd: 1, wall_ms: 1000 },
    // Enough for remoteTaskFactsFrom to build a card — the H3 probes need the materialization
    // path to actually be reached, not the "unusable payload" shortcut.
    deadline_ms: 3_600_000,
    card: { objective: 'Port the parser', output: 'a branch', tools: ['git'], boundaries: ['not main'] },
    verification: { acceptance_criteria: ['tests pass'], expected_evidence: ['suite output'] } }
});

/* ──────────────────────── THE CONTROL RYAN'S MUTATION BREAKS ──────────────────────── */

test('t776-M5: production REFUSES a task_request when remoteTaskIn is OFF', () => {
  // The exact scenario Ryan's mutation opens: a paired peer, peerComm ON, everything else fine,
  // and the operator has simply not turned on "accept work from paired teams". Drop `taskAllowed`
  // from the production conjunction and this returns allowed:true.
  const authorize = productionAuthorize(world({ teams: { remoteTaskIn: false } }));
  const verdict = authorize(taskRequest());
  assert.equal(verdict.allowed, false, 'inbound must stay shut on the operator default');
});

test('t776-M5: production refuses when the emergency stop is on', () => {
  const authorize = productionAuthorize(world({ teams: { emergencyStop: true } }));
  assert.equal(authorize(taskRequest()).allowed, false);
});

test('t776-M5: production refuses without per-peer orchestration consent', () => {
  const authorize = productionAuthorize(world({ peer: { orchestrationConsent: false } }));
  assert.equal(authorize(taskRequest()).allowed, false);
});

test('t776-M5: production refuses when the peer holds no live role grant (H2)', () => {
  // Authority is derived from a grant we issued and can watch lapse. 'normal' is what an expired
  // or never-issued grant reads as.
  const authorize = productionAuthorize(world({ peerRoleAuthority: 'normal' }));
  assert.equal(authorize(taskRequest()).allowed, false);
});

test('t776-M5: production refuses when the base cannot be verified', () => {
  const w = world();
  w.realGit = (_p, args) => args[0] === 'rev-parse' && args[1] === '--is-shallow-repository'
    ? { status: 0, stdout: 'false\n' }
    : args[0] === 'rev-parse' ? { status: 0, stdout: `${'c'.repeat(40)}\n` }
      : args[0] === 'rev-list' ? { status: 0, stdout: `${PROJECT}\n` }
        : { status: null, stdout: '' }; // git cannot answer about the base
  const verdict = productionAuthorize(w)(taskRequest());
  assert.equal(verdict.allowed, false);
  assert.match(verdict.reason, /git/, 'and it says which of the several things went wrong');
});

test('t776-M5: production refuses an unpaired peer, and says so', () => {
  const verdict = productionAuthorize(world({ peer: null }))(taskRequest());
  assert.equal(verdict.allowed, false);
  assert.match(verdict.reason, /not authorized/);
});

/* ───────────────────── the positive control, or this proves nothing ───────────────────── */

test('t776-M5 (positive control): with every switch deliberately ON, production ALLOWS', () => {
  // Without this, an authorize that refused everything would satisfy every assertion above — and
  // the mutation Ryan found would still go unnoticed, just from the other direction.
  const verdict = productionAuthorize(world())(taskRequest());
  assert.equal(verdict.allowed, true, verdict.reason ?? '');
});

test('t776-M5: a non-task envelope is not subject to the task gate', () => {
  // task_response has no base to verify and no remoteTaskIn to honour; gating it there would stop
  // the return leg of work this machine itself sent out.
  const authorize = productionAuthorize(world({ teams: { remoteTaskIn: false } }));
  assert.equal(authorize({ ...taskRequest(), type: 'task_response' }).allowed, true);
});

/* ─────────── H3: the card lost with a receipt, against the real callback ─────────── */

/** Lift `onEnvelope` the same way — same reason: a reimplementation would pass while production rotted. */
function extractOnEnvelope(source) {
  const marker = 'onEnvelope: (envelope) => {';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'the production onEnvelope callback must be findable');
  let depth = 0;
  for (let j = source.indexOf('{', start + marker.length - 1); j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') { depth--; if (depth === 0) return source.slice(start + 'onEnvelope: '.length, j + 1); }
  }
  throw new Error('unbalanced braces while extracting onEnvelope');
}

const { remoteTaskFactsFrom, buildRemoteTaskCard } = loadTs('src/main/teamlink/remoteTaskCard.ts');
const { AcceptedRequestStore, acceptedRequestsPath, materializationDecision, payloadDigest } = loadTs('src/main/teamlink/acceptedRequests.ts');
const fsx = require('node:fs'), osx = require('node:os');

function productionOnEnvelope(w) {
  const js = ts.transpileModule(`(${extractOnEnvelope(SOURCE)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None }
  }).outputText;
  // t-797 added the acceptance record to this callback. `teamTaskMeter?.x` still throws on an
  // UNDECLARED identifier — optional chaining guards null, not absence — so the probe has to
  // inject it. A stub that counts what production recorded, since t-797's poller depends on it.
  // t-799 put an AUTHORIZATION gate and three transport branches (status / artifact_offer /
  // artifact_chunk) in front of the task path this file is about, so the probe has to inject what
  // they read. `x?.y` still throws on an UNDECLARED identifier — optional chaining guards null, not
  // absence — which is why every one of these has to be named rather than left out.
  //
  // The gate is deliberately SATISFIED by these stubs (the peer exists, peerComm is on, and the
  // destination is this team): a fixture that failed it would bounce every envelope before the
  // t-776 logic ran, and each test below would pass while measuring nothing.
  const names = ['layerIsCurrent', 'teamPipeline', 'teamWorkflows', 'receiveTaskEnvelope', 'teamOffload',
    'teamTransfers', 'teamQuarantine', 'locallyImportedArtifacts', 'joinConvergence', 'teamConvergence',
    'remoteTaskFactsFrom', 'buildRemoteTaskCard', 'hive', 'teamAccepted', 'materializationDecision',
    'payloadDigest', 'materializeOwedCard',
    'link', 'self', 'readConfig', 'teamStatus', 'acceptInboundStatus', 'broadcastTeamsChanged',
    'transferOfferFromEnvelope', 'transferChunkFromEnvelope',
    // t-803 (A side): the callback now imports a claimed bundle into quarantine before asking
    // whether it is locally held, so it names these too. Inert here — every case in this file
    // drives a task_request, never an artifact one.
    'app', 'join', 'writeFileSync', 'rmSync', 'importClaimedArtifacts'];
  const make = new Function(...names, `return ${js};`);
  return make(() => true, {}, {}, w.receiveTaskEnvelope, null, null, null,
    () => new Map(), () => ({ ok: false }), null, remoteTaskFactsFrom, buildRemoteTaskCard, w.hive,
    w.accepted, materializationDecision, payloadDigest, w.materialize,
    { listPeers: () => ({ 'team-alpha': { codeTransferConsent: false } }) },
    { team_id: 'self' },
    () => ({ teams: { peerComm: true } }),
    null, () => ({ accepted: false, reason: 'not a status probe' }), () => {},
    () => null, () => null,
    { getPath: () => '/tmp' }, (...parts) => parts.join('/'), () => {}, () => {}, () => []);
}

/** A hive whose ledger write can be told to fail, counting the cards that actually landed. */
function ledger() {
  const cards = [];
  let fail = null;
  return {
    cards, breakNow: (e) => { fail = e; }, heal: () => { fail = null; },
    hive: {
      appendLog: () => {},
      addTask(card) {
        if (fail) throw fail;
        if (cards.some((c) => c.id === card.id)) return false;
        cards.push(card); return true;
      }
    }
  };
}

test('t776-H3: THE CASE — a ledger write that fails leaves a DEBT, and the debt is paid', (t) => {
  // R2 bounced here so the sender would retransmit. Ryan checked the real sending
  // TeamDeliveryStore: a bounce is TERMINAL there — heal the disk, restart, and it is one send and
  // zero cards. My recovery depended on someone else's retry policy I had never verified.
  //
  // Now acceptance is durable FIRST and the card is a debt this machine pays on its own beat.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-acc-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => {
      try { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); accepted.markMaterialized(corr); return true; }
      catch { return false; }
    },
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate' }, settlement: null })
  });

  l.breakNow(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }));
  const first = onEnvelope(taskRequest());
  assert.equal(first.kind, 'ack', 'the acceptance IS durable, so acknowledging it is honest');
  assert.equal(l.cards.length, 0);
  assert.equal(accepted.owing().length, 1, 'and the card is recorded as a debt, not lost');

  // The debt is paid locally — no retransmission, which is the point.
  l.heal();
  const owed = accepted.owing()[0];
  assert.equal(l.hive.addTask(buildRemoteTaskCard(owed.entry.facts, new Date())), true);
  accepted.markMaterialized(owed.correlationId);
  assert.equal(accepted.owing().length, 0);

  // And it survives a restart: the debt is on disk, not in memory.
  assert.equal(new AcceptedRequestStore(acceptedRequestsPath(dir)).get('c-1').materialized, true);
});

test('t776-H3a: THE NEW HOLE — a REJECTED request does not become work by being resent', (t) => {
  // Ryan H3a. `authorize` refuses a signed request (remoteTaskIn off). The peer resends it, the
  // pipeline calls the message id a duplicate, and my R2 branch materialized it and ACKED. A
  // refusal turned into work simply by being retransmitted. The message id was never authority.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-rej-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted, materialize: () => true,
    receiveTaskEnvelope: () => ({ decision: { outcome: 'duplicate' }, settlement: null })
  });

  const out = onEnvelope(taskRequest());
  assert.equal(out.kind, 'bounce');
  assert.match(out.reason, /never accepted/);
  assert.equal(l.cards.length, 0, 'a refusal stays a refusal however many times it is sent');
});

test('t776-H3a: ALTERED bytes under the same id are refused', (t) => {
  // The other half. After an accepted-but-write-failed delivery, a payload edited under the same
  // message id materialized bytes this machine never accepted.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-alt-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); accepted.markMaterialized(corr); return true; },
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate' }, settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  const altered = taskRequest();
  altered.payload.card.objective = 'rm -rf everything instead';
  const out = onEnvelope(altered);
  assert.equal(out.kind, 'bounce');
  assert.match(out.reason, /differs from the one that was accepted/);
  assert.equal(l.cards.length, 1, 'the altered version never became a card');
});

test('t776-H3a: a FAITHFUL replay of accepted work is acked and creates nothing new', (t) => {
  // The control. If refusing duplicates were the whole rule, an ordinary retransmission after a
  // lost ACK would be refused forever and the requester would never settle.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-dup-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); accepted.markMaterialized(corr); return true; },
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate' }, settlement: null })
  });
  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  assert.equal(l.cards.length, 1);
});

test('t776-H3: an acceptance that cannot be PERSISTED is not acknowledged', (t) => {
  // The one case where the peer resending is genuinely all we have: if we could not write the
  // acceptance, we know nothing, so we must not say we have it.
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, materialize: () => true,
    accepted: { get: () => null, record: () => false, markMaterialized: () => {}, owing: () => [] },
    receiveTaskEnvelope: () => ({ decision: { outcome: 'accepted' }, settlement: null })
  });
  assert.equal(onEnvelope(taskRequest()).kind, 'bounce');
});

test('t776-H3: a REJECTED envelope is bounced and materializes nothing', () => {
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, materialize: () => true,
    accepted: { get: () => null, record: () => true, markMaterialized: () => {}, owing: () => [] },
    receiveTaskEnvelope: () => ({ decision: { outcome: 'rejected', reason: 'not authorized' }, settlement: null })
  });
  assert.equal(onEnvelope(taskRequest()).kind, 'bounce');
  assert.equal(l.cards.length, 0);
});

/* ───────────────── the decision rule on its own ───────────────── */

test('t776-H3a: the rule, stated directly', () => {
  const rec = (over = {}) => ({ originTeam: 'team-alpha', digest: 'd1', ceiling: null, acceptedAt: 1, materialized: false, facts: {}, ...over });
  const d = (args) => materializationDecision({ originTeam: 'team-alpha', ...args });

  assert.deepEqual(d({ outcome: 'accepted', record: null, digest: 'd1' }), { act: 'materialize' });
  assert.equal(d({ outcome: 'duplicate', record: null, digest: 'd1' }).act, 'refuse');
  assert.equal(d({ outcome: 'duplicate', record: rec(), digest: 'd2' }).act, 'refuse');
  assert.equal(d({ outcome: 'duplicate', record: rec({ originTeam: 'team-mallory' }), digest: 'd1' }).act, 'refuse');
  assert.deepEqual(d({ outcome: 'duplicate', record: rec(), digest: 'd1' }), { act: 'materialize' });
  assert.deepEqual(d({ outcome: 'duplicate', record: rec({ materialized: true }), digest: 'd1' }), { act: 'already' });
  assert.equal(d({ outcome: 'rejected', record: rec(), digest: 'd1' }).act, 'refuse');
});

test('t776-H3a: the digest ignores key ORDER but not values', () => {
  // A faithful retransmission that serialized differently must not read as altered bytes and be
  // refused forever.
  assert.equal(payloadDigest({ a: 1, b: { c: 2, d: 3 } }), payloadDigest({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(payloadDigest({ a: 1 }), payloadDigest({ a: 2 }));
});

/* ───────── the three guards a mutant found I had written but never tested ───────── */

test('t776-H3b: record() reports FALSE when the disk refused, and keeps nothing in memory', (t) => {
  // The debt has to be on disk or it dies with the process — and an in-memory record that claims
  // to be durable is worse than none, because the ack it authorizes is a promise about storage.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-ro-'));
  t.after(() => { try { fsx.chmodSync(dir, 0o700); } catch { /* best effort */ } fsx.rmSync(dir, { recursive: true, force: true }); });
  const store = new AcceptedRequestStore(acceptedRequestsPath(dir));
  fsx.chmodSync(dir, 0o500);

  try { fsx.writeFileSync(require('node:path').join(dir, 'probe'), 'x'); return t.skip('this filesystem let the sealed write through'); }
  catch { /* good: the seal holds */ }

  const ok = store.record('c-1', { originTeam: 'team-alpha', digest: 'd', ceiling: null, acceptedAt: 1, materialized: false, facts: {} });
  assert.equal(ok, false, 'a refusal is reported, not swallowed');
  assert.equal(store.get('c-1'), null, 'and memory does not claim what disk did not keep');
});

test('t776-M4: a SHALLOW history is undeterminable — it cannot know its own root', () => {
  // god's ruling, ending the back-and-forth. A truncated clone's oldest commit is a GRAFT
  // BOUNDARY, not an origin, so it is not the project's identity at all. And the shallow boolean
  // is not the boundary either: `git fetch --deepen 1` moves the root while HEAD and
  // shallow=true both stay exactly where they were, which is what defeated my (path, HEAD,
  // shallow) key. There is no key that makes this cacheable, so it fails closed instead.
  const RP = loadTs('src/main/teamlink/projectId.ts');
  RP.clearRootCommitCache();
  const HEAD = 'c'.repeat(40);
  let depth = 1;
  const deps = { git: (_p, args) => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'true\n' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${HEAD}\n` };
    // --deepen moves the visible root while HEAD and shallow-ness do not change at all.
    return { status: 0, stdout: `${String(depth).repeat(40)}\n` };
  } };

  assert.deepEqual(RP.rootCommitOf(deps, '/dev/x'), { ok: false, reason: 'undeterminable' });
  depth = 2; // git fetch --deepen 1
  assert.deepEqual(RP.rootCommitOf(deps, '/dev/x'), { ok: false, reason: 'undeterminable' },
    'still undeterminable — and never cached, so the deepened repo is not served a stale answer');
});

test('t776-M4: a git too old to answer --is-shallow-repository is also undeterminable', () => {
  // Not knowing whether the history is complete is not knowing the root. Guessing "probably
  // complete" here would be the same optimism the whole card has been removing.
  const RP = loadTs('src/main/teamlink/projectId.ts');
  RP.clearRootCommitCache();
  const deps = { git: (_p, args) => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 129, stdout: '' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${'c'.repeat(40)}\n` };
    return { status: 0, stdout: `${'a'.repeat(40)}\n` };
  } };
  assert.deepEqual(RP.rootCommitOf(deps, '/dev/x'), { ok: false, reason: 'undeterminable' });
});

test('t776-M4 (control): a COMPLETE history still resolves, and still caches', () => {
  const RP = loadTs('src/main/teamlink/projectId.ts');
  RP.clearRootCommitCache();
  let walks = 0;
  const deps = { git: (_p, args) => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'false\n' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${'c'.repeat(40)}\n` };
    walks += 1;
    return { status: 0, stdout: `${'a'.repeat(40)}\n` };
  } };
  assert.deepEqual(RP.rootCommitOf(deps, '/dev/x'), { ok: true, oid: 'a'.repeat(40) });
  RP.rootCommitOf(deps, '/dev/x');
  assert.equal(walks, 1, 'the history walk is still paid for only once');
});

test('t776-M6: a role grant that could not be RECORDED is not ISSUED', () => {
  // Issuing a cryptographically valid proof while our own authority record says 'normal' is the
  // H2 defect re-entering through the failure path: the peer holds something that verifies and we
  // have no memory of granting it, so nothing local can ever expire it.
  const fn = extract(SOURCE, 'onRoleRequest: (request) => {');
  const js = ts.transpileModule(`(${fn.slice('onRoleRequest: '.length)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None }
  }).outputText;
  const build = (recordOk) => new Function('layerIsCurrent', 'link', 'self', 'loadOrCreateTeamKey',
    'signCanonical', 'signRoleConfirmation', 'app', 'hive', `return ${js};`)(
    () => true,
    { listPeers: () => ({ req: { orchestrationConsent: true } }), recordIssuedRoleGrant: () => recordOk },
    { team_id: 'self' },
    () => ({ privateKeyPem: 'k' }), () => 'sig',
    () => ({ kind: 'role_confirmation', issuer_team_id: 'self', target_team_id: 'req',
      role: 'orchestrator', nonce: 'n', issued_at: 1, expires_at: 2, sig: 's' }),
    { getPath: () => '/tmp' }, { appendLog: () => {} });

  const request = { requester_team_id: 'req', approver_team_id: 'self', role: 'orchestrator' };
  assert.equal(build(false)(request), null, 'not recorded, so not issued');
  assert.ok(build(true)(request), 'and the control: a recorded grant IS issued');
});

/* ═════════════════════ R4 (Ryan): identity, and real recovery ═════════════════════ */

test('t776-R4 H3a: the same payload under a DIFFERENT WORKFLOW is not the same work', () => {
  // The workflow lives in provenance, not the payload, so a digest over the payload alone read two
  // different pieces of work as one faithful duplicate.
  assert.notEqual(payloadDigest({ a: 1 }, 'wf-1'), payloadDigest({ a: 1 }, 'wf-2'));
  assert.equal(payloadDigest({ a: 1 }, 'wf-1'), payloadDigest({ a: 1 }, 'wf-1'));
});

test('t776-R4 H3a: an EDITED objective under the same correlation cannot pay the original debt', (t) => {
  // The identity was checked and then the CURRENT envelope's facts were used anyway, so a replay
  // could pay an existing debt with a changed card. The debt is paid from the FIRST record.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-ident-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); accepted.markMaterialized(corr); return true; },
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate', frame: {} }, settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  const edited = taskRequest();
  edited.message_id = 'm-2';                                   // a NEW message id…
  edited.payload.card.objective = 'do something else entirely'; // …with the objective changed
  const out = onEnvelope(edited);

  assert.equal(out.kind, 'bounce', 'same correlation, different work — not a duplicate');
  assert.equal(l.cards.length, 1);
  assert.match(l.cards[0].description, /Port the parser/, 'and the card still describes what was accepted');
});

test('t776-R4 H3b: a FAILED journal write is repaired by a later replay, not stranded forever', (t) => {
  // The pipeline accepted durably; our journal write failed, so we bounced — and the sender's
  // bounce is terminal. Every later replay was then refused as "never accepted", because the only
  // place we looked was the journal that had failed. The pipeline's own accepted frame is the
  // machine's real record; the journal beside it is an index.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-journal-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const real = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();
  let journalWorks = false;
  const accepted = {
    get: (c) => real.get(c),
    record: (c, e) => (journalWorks ? real.record(c, e) : false),
    markMaterialized: (c) => real.markMaterialized(c),
    owing: () => real.owing()
  };
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); real.markMaterialized(corr); return true; },
    // The pipeline ACCEPTED it and keeps the frame; the replay comes back as a duplicate WITH one.
    // A REAL frame carries the digest of what was accepted — an earlier version of this stub did
    // not, and once a missing digest started failing closed (R6) that unrealistic fake was the
    // only thing failing. A fake that is missing what the real one always has tests a situation
    // that does not occur.
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate',
      frame: { kind: 'untrusted-remote-content', digest: payloadDigest(taskRequest().payload, 'wf-1') } }, settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'bounce', 'nothing was journalled, so nothing is claimed');
  assert.equal(l.cards.length, 0);

  journalWorks = true; // the disk heals
  assert.equal(onEnvelope(taskRequest()).kind, 'ack', 'the replay repairs the journal instead of being refused');
  assert.equal(l.cards.length, 1);
});

test('t776-R4 H3b: a duplicate the pipeline NEVER accepted is still refused', () => {
  // The control that keeps H3a closed: recovery must not become a way in for a rejected replay.
  // The difference is whether the PIPELINE holds an accepted frame, not whether we were asked twice.
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, materialize: () => true,
    accepted: { get: () => null, record: () => true, markMaterialized: () => {}, owing: () => [] },
    receiveTaskEnvelope: () => ({ decision: { outcome: 'duplicate' }, settlement: null }) // no frame
  });
  const out = onEnvelope(taskRequest());
  assert.equal(out.kind, 'bounce');
  assert.match(out.reason, /never accepted/);
  assert.equal(l.cards.length, 0);
});

test('t776-R4: the PRODUCTION recovery loop pays a debt — a no-op payOwedCards fails this', (t) => {
  // Ryan: replacing the real payOwedCards with a no-op left 19/19 green, because every test repaid
  // the debt by hand and stubbed the materializer. A recovery loop has to be tested by RUNNING it.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-loop-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const store = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const l = ledger();

  const facts = remoteTaskFactsFrom(taskRequest());
  assert.ok(store.record('c-1', { originTeam: 'team-alpha', digest: 'd', ceiling: null,
    acceptedAt: 1, materialized: false, facts }));

  // The real function, lifted from index.ts, with only its collaborators stubbed.
  const js = ts.transpileModule(`(function () { ${extract(SOURCE, 'function payOwedCards(')}\n return payOwedCards; })()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } }).outputText;
  const paid = [];
  const payOwedCards = new Function('teamAccepted', 'hive', 'materializeOwedCard', `return ${js};`)(
    store, { enabled: () => true, appendLog: () => {} },
    (corr, origin, f) => { paid.push({ corr, origin, f }); store.markMaterialized(corr); return true; });

  payOwedCards();
  assert.equal(paid.length, 1, 'the loop actually paid the debt');
  assert.equal(paid[0].corr, 'c-1');
  assert.equal(store.owing().length, 0, 'and the debt is settled');

  payOwedCards();
  assert.equal(paid.length, 1, 'and a second run pays nothing, because nothing is owed');
});

/* ═════ R5 (Jim): through the REAL pipeline, because a stub let me declare a false equivalence ═════ */

/**
 * These drive the actual TeamInboundPipeline + TeamDeliveryStore instead of a stubbed
 * receiveTaskEnvelope.
 *
 * That distinction is the whole reason this section exists. I declared the "pay with current
 * facts" mutant EQUIVALENT and reasoned it out carefully — but the reasoning rested on my stub
 * answering `duplicate` for a NEW message id, which the real pipeline never does: delivery dedupes
 * on (origin, message_id), so a new id under an existing correlation arrives as ACCEPTED. The
 * mutant was live on a path my tests could not reach.
 *
 * A stub that answers what the system never answers makes a path look safe that the case does not
 * take. Before declaring a mutant equivalent, run the case through the real thing.
 */

const { TeamInboundPipeline } = loadTs('src/main/teamlink/pipeline.ts');
const { TeamDeliveryStore } = loadTs('src/main/teamlink/delivery.ts');

function realPipeline(t, allow = true) {
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-pipe-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const delivery = new TeamDeliveryStore(dir);
  const ok = { allowed: true };
  const no = { allowed: false, reason: 'refused', action: 'reject' };
  return new TeamInboundPipeline(dir, delivery, {
    authorize: () => (allow ? ok : no), policy: () => ok, budget: () => ok
  });
}

test('t776-R5 (Jim R4-1): a NEW message id with an EDITED objective is REFUSED, via the real pipeline', (t) => {
  // The exact case my stub could not produce. Delivery dedupes on (origin, message_id), so this
  // arrives as ACCEPTED — not `duplicate` — and the accepted branch returned `materialize` without
  // ever looking at the existing record. The peer was ACKed for work different from the one it sent.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-r5-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const pipeline = realPipeline(t);
  const l = ledger();

  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); accepted.markMaterialized(corr); return true; },
    // production calls receiveTaskEnvelope(pipeline, workflows, envelope) — take the third.
    receiveTaskEnvelope: (_p, _w, envelope) => ({ decision: pipeline.receive(envelope), settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  assert.equal(l.cards.length, 1);

  const edited = taskRequest();
  edited.message_id = 'm-BRAND-NEW';                            // never seen -> ACCEPTED, not duplicate
  edited.payload.card.objective = 'do something else entirely'; // same correlation, different work
  const out = onEnvelope(edited);

  assert.equal(out.kind, 'bounce', 'same correlation, different work — never an ack');
  assert.match(out.reason, /differs from the one that was accepted/);
  assert.equal(l.cards.length, 1);
  assert.match(l.cards[0].description, /Port the parser/, 'the card still describes what was accepted');
});

test('t776-R5 (Jim R4-1): a faithful NEW message id for the same work is acked, creating nothing new', (t) => {
  // The control. Refusing every new id under a known correlation would break ordinary
  // retransmission-with-a-fresh-id and strand the requester.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-r5b-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const pipeline = realPipeline(t);
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); accepted.markMaterialized(corr); return true; },
    // production calls receiveTaskEnvelope(pipeline, workflows, envelope) — take the third.
    receiveTaskEnvelope: (_p, _w, envelope) => ({ decision: pipeline.receive(envelope), settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  const again = taskRequest();
  again.message_id = 'm-SECOND';
  assert.equal(onEnvelope(again).kind, 'ack', 'same work, new id — still fine');
  assert.equal(l.cards.length, 1, 'and exactly one card');
});

test('t776-R5 (Jim R4-2): the SAME id with an altered payload cannot be repaired into a card', (t) => {
  // The frame proves an ID was accepted. Only its digest proves which BYTES were. Delivery never
  // compares payloads, so an altered payload under the same id came back as a duplicate holding
  // the ORIGINAL frame, and the repair built from whatever had just arrived.
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-r5c-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const real = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const pipeline = realPipeline(t);
  const l = ledger();
  let journalWorks = false;
  const accepted = {
    get: (c) => real.get(c), record: (c, e) => (journalWorks ? real.record(c, e) : false),
    markMaterialized: (c) => real.markMaterialized(c), owing: () => real.owing()
  };
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); real.markMaterialized(corr); return true; },
    // production calls receiveTaskEnvelope(pipeline, workflows, envelope) — take the third.
    receiveTaskEnvelope: (_p, _w, envelope) => ({ decision: pipeline.receive(envelope), settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'bounce', 'journal failed, so nothing is claimed');
  assert.equal(l.cards.length, 0);

  journalWorks = true;                                          // the disk heals
  const altered = taskRequest();                                // SAME message id…
  altered.payload.card.objective = 'do something else entirely'; // …different bytes
  const out = onEnvelope(altered);

  assert.equal(out.kind, 'bounce');
  assert.match(out.reason, /differs from the one that was accepted/);
  assert.equal(l.cards.length, 0, 'the repair path is not a way in for altered work');
});

test('t776-R5 (Jim R4-2 control): the same id with the SAME payload still repairs', (t) => {
  const dir = fsx.mkdtempSync(require('node:path').join(osx.tmpdir(), 't776-r5d-'));
  t.after(() => fsx.rmSync(dir, { recursive: true, force: true }));
  const real = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const pipeline = realPipeline(t);
  const l = ledger();
  let journalWorks = false;
  const accepted = {
    get: (c) => real.get(c), record: (c, e) => (journalWorks ? real.record(c, e) : false),
    markMaterialized: (c) => real.markMaterialized(c), owing: () => real.owing()
  };
  const onEnvelope = productionOnEnvelope({
    hive: l.hive, accepted,
    materialize: (corr, origin, facts) => { l.hive.addTask(buildRemoteTaskCard(facts, new Date())); real.markMaterialized(corr); return true; },
    // production calls receiveTaskEnvelope(pipeline, workflows, envelope) — take the third.
    receiveTaskEnvelope: (_p, _w, envelope) => ({ decision: pipeline.receive(envelope), settlement: null })
  });

  assert.equal(onEnvelope(taskRequest()).kind, 'bounce');
  journalWorks = true;
  assert.equal(onEnvelope(taskRequest()).kind, 'ack', 'faithful replay repairs the journal');
  assert.equal(l.cards.length, 1);
});

test('t776-R6: a frame with NO digest (an older build) fails closed rather than open', () => {
  // `if (digest && digest !== ours)` let a frame written before digests existed skip the
  // comparison entirely, so an upgrade left a window where a changed payload could still be
  // repaired into a card. Absent evidence was being read as favourable evidence.
  const d = (pipelineDigest) => materializationDecision({
    outcome: 'duplicate', record: null, digest: 'd1', originTeam: 'team-alpha',
    pipelineAccepted: true, pipelineDigest });

  assert.equal(d('d1').act, 'materialize', 'a matching digest repairs, as before');
  assert.equal(d('d2').act, 'refuse', 'a differing one is refused, as before');
  for (const missing of [undefined, null, '']) {
    const out = d(missing);
    assert.equal(out.act, 'refuse', `${JSON.stringify(missing)} is not a passing digest`);
    assert.match(out.reason, /cannot be verified/,
      'and it says WHY — an operator needs to know this is an old acceptance, not a hostile one');
  }
});
