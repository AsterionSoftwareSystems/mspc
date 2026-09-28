'use strict';

/**
 * t-916 2g — END TO END, with the REAL signer and the REAL validator.
 *
 * WHY THIS FILE EXISTS, and it is the most useful thing Ryan told me: every other test I wrote for
 * this card stubs the signing step, so all of them passed while `sendOneMessage` returned
 * "could not sign the message: invalid team envelope" on every single call. The message never left
 * the machine, and 526 green cases said nothing about it. A test that stubs the signer cannot prove
 * a message signs.
 *
 * So this one builds the payload with the real `buildMessagePayload`, assembles the envelope
 * exactly as `sendOneMessage` does, signs it with a real generated key, and verifies it with the
 * real `verifyEnvelope` — then feeds the result through the real receive path and asserts it lands
 * in an inbox. If the three fields Ryan found empty go back to empty, this file goes red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const envelopeMod = loadTs('src/main/teamlink/envelope.ts');
const { buildMessagePayload, TEAM_MESSAGE_PROJECT, MessageRate } = loadTs('src/main/teamlink/messageWire.ts');
const { resolveLocalRecipient } = loadTs('src/main/teamlink/localRecipient.ts');
const { resolveGodName } = loadTs('src/shared/godIdentity.ts');

const ROOT = path.resolve(__dirname, '..');
const FEATURES = new Set(['envelope-v1']);
const SELF = randomUUID();
const PEER = randomUUID();

/** A real keypair, so signing and verification are the production ones. */
function keys() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString()
  };
}

/**
 * Assemble exactly what `sendOneMessage` assembles. Kept in step with production by the source
 * assertion at the end of this file rather than by hope.
 */
function buildEnvelope(body, over = {}) {
  const built = buildMessagePayload({ fromAgent: 'michael', selfTeam: SELF,
    to: `michael@${PEER}`, subject: 'hola', body, conversation: 'teams' });
  assert.equal(built.ok, true, 'the payload itself must build');
  const messageId = randomUUID();
  return {
    team_protocol: 1, message_id: messageId, seq: 1, type: 'message',
    origin_team: SELF, destination_team: PEER, project: TEAM_MESSAGE_PROJECT,
    timestamp: Date.now(), correlation_id: messageId, parent_task_id: null,
    features: [...FEATURES],
    provenance: { workflow_id: messageId, hop_count: 0, generation: 0, created_at: Date.now(),
      budget: { tokens: 0, usd: 0, wall_ms: 0, bytes: Buffer.byteLength(built.payload.body, 'utf8') },
      operator_policy: { routed_hive_message_id: 'local-1' } },
    payload: { ...built.payload },
    ...over
  };
}

test('t916i (1) THE BLOCKER: a real message envelope passes the real validator', () => {
  // This is the exact assertion that was false for every message the feature ever tried to send.
  assert.equal(envelopeMod.validateUnsignedEnvelope(buildEnvelope('hola'), FEATURES), true);
});

test('t916i (2) ...and the real signer accepts it', () => {
  const { privateKeyPem } = keys();
  const signed = envelopeMod.signEnvelope(buildEnvelope('hola'), privateKeyPem, FEATURES);
  assert.ok(signed.sig, 'signing produced a signature instead of throwing');
});

test('t916i (3) ...and the real verifier accepts what the real signer produced', () => {
  const { privateKeyPem, publicKeyPem } = keys();
  const signed = envelopeMod.signEnvelope(buildEnvelope('hola'), privateKeyPem, FEATURES);
  // The peer verifies against the key it pinned for us at pairing time.
  const verified = envelopeMod.verifyEnvelope(signed, new Map([[SELF, publicKeyPem]]), FEATURES);
  assert.ok(verified, 'the peer must be able to verify what we signed');
  assert.equal(verified.message_id, signed.message_id);
});

test('t916i (4) each of the three fields Ryan found empty BREAKS signing on its own', () => {
  // One case per field, so a future "simplification" that blanks any one of them is named.
  for (const [field, broken] of [
    ['correlation_id', { correlation_id: '' }],
    ['project', { project: '' }],
    ['provenance.workflow_id', { provenance: { ...buildEnvelope('x').provenance, workflow_id: '' } }]
  ]) {
    assert.equal(envelopeMod.validateUnsignedEnvelope(buildEnvelope('hola', broken), FEATURES), false,
      `${field} empty must be rejected — this is exactly what shipped`);
  }
});

test('t916i (5) a body at the limit still signs; the size guard is not decorative', () => {
  const { privateKeyPem } = keys();
  const big = 'x'.repeat(16 * 1024);
  const built = buildMessagePayload({ fromAgent: 'michael', selfTeam: SELF, to: `michael@${PEER}`,
    subject: '', body: big, conversation: 'teams' });
  assert.equal(built.ok, true, 'exactly at the ceiling is allowed');
  assert.ok(envelopeMod.signEnvelope(buildEnvelope(big), privateKeyPem, FEATURES).sig);
});

/** The receiving half, driven with the real envelope the real signer produced. */
function receiver() {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let arrow = null;
  const visit = (node) => {
    if (arrow) return;
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'onEnvelope'
        && ts.isArrowFunction(node.initializer)) { arrow = node.initializer.getText(sf); return; }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  assert.ok(arrow);
  const sent = [];
  const inbox = [];
  let seenIds = [];
  const context = createIndexContext({
    layerIsCurrent: () => true, teamPipeline: {}, teamWorkflows: {}, teamStatus: {},
    readConfig: () => ({ teams: { peerComm: true, emergencyStop: false } }),
    hive: {
      sendReporting: (partial, from) => {
        const msg = { ...partial, from, id: `e-${sent.length + 1}` };
        sent.push(msg); inbox.push(msg);
        return { message: msg, delivered: [partial.to] };
      },
      send: (partial, from) => { sent.push({ ...partial, from }); inbox.push(partial); return partial; },
      inbox: () => inbox,
      appendLog: () => {},
      registry: () => ({ godId: 'god-1', agents: { 'god-1': { name: 'Michael' } } })
    },
    link: { listPeers: () => ({ [SELF]: { team_id: SELF, codename: 'Sender', orchestrationConsent: true } }) },
    self: { team_id: PEER },
    broadcastTeamsChanged: () => {},
    MessageRate, resolveLocalRecipient, resolveGodName,
    readSeenEnvelopes: () => seenIds, writeSeenEnvelopes: (ids) => { seenIds = [...ids]; return true; },
    RecentEnvelopes: loadTs('src/main/teamlink/messageWire.ts').RecentEnvelopes
  });
  vm.runInContext(`globalThis.__on = ${ts.transpileModule(arrow, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText.replace(/;\s*$/, '')};`, context);
  return { fn: vm.runInContext('globalThis.__on', context), sent };
}

test('t916i (6) THE ROUND TRIP: a really-signed message lands in a real local inbox', () => {
  const { privateKeyPem } = keys();
  const signed = envelopeMod.signEnvelope(buildEnvelope('esto cruza el cable'), privateKeyPem, FEATURES);
  const r = receiver();
  const reply = r.fn(signed);
  assert.equal(reply.kind, 'ack', `expected an ack, got ${JSON.stringify(reply)}`);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0].body, 'esto cruza el cable');
  assert.equal(r.sent[0].to, 'god-1', 'the michael alias resolved to the real seat');
  assert.match(r.sent[0].subject, /^\[Sender \(/, 'and provenance came from the trust store');
});

test('t916i (7) the same signed envelope twice still delivers once', () => {
  const { privateKeyPem } = keys();
  const signed = envelopeMod.signEnvelope(buildEnvelope('una sola vez'), privateKeyPem, FEATURES);
  const r = receiver();
  r.fn(signed);
  r.fn(signed);
  assert.equal(r.sent.length, 1);
});

/**
 * This file assembles the envelope the way production does. That is a copy, and a copy can drift —
 * so the copy is pinned against the source instead of trusted: if `sendOneMessage` stops using the
 * project constant or stops reusing the message id, this fails and says which.
 */
test('t916i (8) production still builds the envelope the way this file assumes', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const start = source.indexOf('const sendOneMessage');
  assert.ok(start > 0, 'sendOneMessage must still exist');
  // Anchored on the envelope literal rather than a byte count: the first version sliced a fixed
  // 3000 characters and a comment added later pushed the construction out of the window, so the
  // pin failed for a reason that had nothing to do with what it guards.
  const end = source.indexOf('payload: { ...built.payload }', start);
  assert.ok(end > start, 'the envelope literal must still be inside sendOneMessage');
  const block = source.slice(start, end);
  assert.match(block, /project: TEAM_MESSAGE_PROJECT/, 'a real PROJECT_ID, never an empty string');
  assert.match(block, /correlation_id: messageId/, 'the message is its own correlation');
  assert.match(block, /workflow_id: messageId/, 'and its own unit of work');
});
