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
    // git says: HEAD is known, the repo's root IS the project, the base is present and an ancestor
    realGit: (_p, args) => args[0] === 'rev-parse' ? { status: 0, stdout: `${'c'.repeat(40)}\n` }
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
  provenance: { workflow_id: 'wf-1', budget: { tokens: 10_000, usd: 10, wall_ms: 60_000, bytes: 10 } },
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
  w.realGit = (_p, args) => args[0] === 'rev-parse' ? { status: 0, stdout: `${'c'.repeat(40)}\n` }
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

function productionOnEnvelope(w) {
  const js = ts.transpileModule(`(${extractOnEnvelope(SOURCE)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None }
  }).outputText;
  const names = ['layerIsCurrent', 'teamPipeline', 'teamWorkflows', 'receiveTaskEnvelope', 'teamOffload',
    'teamTransfers', 'teamQuarantine', 'locallyImportedArtifacts', 'joinConvergence', 'teamConvergence',
    'remoteTaskFactsFrom', 'buildRemoteTaskCard', 'hive'];
  const make = new Function(...names, `return ${js};`);
  return make(() => true, {}, {}, w.receiveTaskEnvelope, null, null, null,
    () => new Map(), () => ({ ok: false }), null, remoteTaskFactsFrom, buildRemoteTaskCard, w.hive);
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

test('t776-H3: THE CASE — a ledger write that fails is BOUNCED, never acknowledged', (t) => {
  // Ryan H3. The first version created the card only on `accepted` and acked `duplicate`
  // unconditionally. So an EIO after acceptance lost the card, and the peer's identical retry came
  // back `duplicate`, skipped the card branch, and was ACKED: a receipt for work that no longer
  // existed anywhere, with the requester unable to discover it.
  const l = ledger();
  // The REAL pipeline persists acceptance durably, so the FIRST delivery is `accepted` and every
  // identical retry afterwards is `duplicate`. Modelling that is the whole point: `duplicate` is
  // the branch Ryan's bug lived in, and a stub that answered `accepted` forever would exercise the
  // recovery path that was never broken. (A mutant caught exactly that in my first version.)
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive,
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate' }, settlement: null })
  });

  l.breakNow(Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' }));
  const first = onEnvelope(taskRequest());
  assert.equal(first.kind, 'bounce', 'acking here is the promise that must not be made');
  assert.equal(l.cards.length, 0);

  // The peer retries. The pipeline now calls it a DUPLICATE — the branch that used to skip
  // materialization entirely — and storage has healed.
  l.heal();
  const retry = onEnvelope(taskRequest());
  assert.equal(retry.kind, 'ack');
  assert.equal(l.cards.length, 1, 'the retry is what recovers the card, so it must be allowed to');
});

test('t776-H3: a healthy duplicate produces exactly ONE card', () => {
  // Materializing on duplicate must not mean materializing twice: addTask is idempotent by id and
  // the card id comes from the correlation.
  const l = ledger();
  let seen = 0;
  const onEnvelope = productionOnEnvelope({
    hive: l.hive,
    receiveTaskEnvelope: () => ({ decision: { outcome: seen++ === 0 ? 'accepted' : 'duplicate' }, settlement: null })
  });
  assert.equal(onEnvelope(taskRequest()).kind, 'ack');
  assert.equal(onEnvelope(taskRequest()).kind, 'ack', 'the replay is a duplicate, and still fine');
  assert.equal(l.cards.length, 1);
});

test('t776-H3: a REJECTED envelope is bounced and materializes nothing', () => {
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive,
    receiveTaskEnvelope: () => ({ decision: { outcome: 'rejected', reason: 'not authorized' }, settlement: null })
  });
  const out = onEnvelope(taskRequest());
  assert.equal(out.kind, 'bounce');
  assert.equal(l.cards.length, 0, 'a refused task must never become work on this floor');
});

test('t776-H3: an accepted payload that cannot become a card is ACKED, not retried forever', () => {
  // Nothing an agent could act on. Bouncing would make the peer retransmit a payload that will
  // never become a card; the log is where an operator finds out.
  const l = ledger();
  const onEnvelope = productionOnEnvelope({
    hive: l.hive,
    receiveTaskEnvelope: () => ({ decision: { outcome: 'accepted' }, settlement: null })
  });
  const out = onEnvelope({ ...taskRequest(), payload: { project_id: PROJECT } });
  assert.equal(out.kind, 'ack');
  assert.equal(l.cards.length, 0);
});
