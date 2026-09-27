'use strict';

/**
 * t-916 TIP 2 — the receiving half: a `message` envelope becomes a real inbox message.
 *
 * t-912 measured that nothing of this shape could ever arrive: the only accepted inbound type was a
 * fully-formed `task_request`, so "send them something" had no path in either direction. The sender
 * half is pinned in t916c; this pins what happens when one lands.
 *
 * The provenance rule is the part worth guarding: the sender's own `from` is NOT trusted. The
 * codename and team shown to the reader come from OUR trust store, keyed by the `origin_team` the
 * envelope signature already established — so a peer cannot claim to be someone else by writing it
 * into the payload.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'origin-team-id-1234';
const SELF = 'self-team';

/** The `onEnvelope` arrow handed to startPairingServer/gateway, sliced out of index.ts. */
function onEnvelopeSource() {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'onEnvelope'
        && ts.isArrowFunction(node.initializer)) {
      found = node.initializer.getText(sf);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  assert.ok(found, 'onEnvelope must still be an arrow property');
  return found;
}
const ARROW = onEnvelopeSource();

const peerRecord = (over = {}) => ({ team_id: ORIGIN, codename: 'Graceful Chili', host_name: 'winbox',
  os: 'win', fingerprint: 'FP1', role: 'normal', pubkey: 'PK', pairedAt: 1, last_seen: 1,
  addresses: [{ host: '192.168.10.196', port: 53318, learned: 'discovery', ts: 1 }],
  orchestrationConsent: true, ...over });

function handler({ peers = { [ORIGIN]: peerRecord() }, peerComm = true } = {}) {
  const sent = [];
  const logged = [];
  const context = createIndexContext({
    layerIsCurrent: () => true,
    teamPipeline: {}, teamWorkflows: {}, teamStatus: {},
    readConfig: () => ({ teams: { peerComm, emergencyStop: false } }),
    hive: {
      send: (partial, from) => { sent.push({ ...partial, from }); return partial; },
      appendLog: (row) => logged.push(row)
    },
    link: { listPeers: () => peers },
    self: { team_id: SELF },
    broadcastTeamsChanged: () => {}
  });
  vm.runInContext(`globalThis.__onEnvelope = ${ts.transpileModule(ARROW, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }}).outputText.replace(/;\s*$/, '')};`, context);
  return { fn: vm.runInContext('globalThis.__onEnvelope', context), sent, logged };
}

const envelope = (payload, over = {}) => ({
  team_protocol: 1, message_id: 'msg-1', seq: 7, type: 'message',
  origin_team: ORIGIN, destination_team: SELF, project: '', timestamp: 1,
  payload, ...over
});

const PAYLOAD = { from: `michael@${ORIGIN}`, to: 'oscar@self-team', subject: 'hola',
  body: 'esto cruza el cable', conversation: 'deploy' };

test('t916d (1) a message envelope is ACKed and lands in the local inbox', () => {
  const h = handler();
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'ack');
  assert.equal(reply.message_id, 'msg-1');
  assert.equal(h.sent.length, 1, 'exactly one local message');
  assert.equal(h.sent[0].body, 'esto cruza el cable');
});

test('t916d (2) it is addressed to the LOCAL agent, not to the full team address', () => {
  const h = handler();
  h.fn(envelope(PAYLOAD));
  assert.equal(h.sent[0].to, 'oscar', 'the @team half is for routing, not for the local inbox');
});

test('t916d (3) provenance comes from OUR trust store, never from the payload', () => {
  // The sender could write anything into `from`. What the reader sees is derived from the verified
  // origin_team against our own peer record.
  const h = handler();
  h.fn(envelope({ ...PAYLOAD, from: 'god@some-other-team' }));
  assert.match(h.sent[0].subject, /^\[Graceful Chili \(origin-t\)\]/);
  assert.equal(h.sent[0].from, `michael@${ORIGIN}`, 'the sender id is the VERIFIED origin team');
});

test('t916d (4) a peer that renamed itself cannot impersonate another peer in the subject', () => {
  const h = handler({ peers: { [ORIGIN]: peerRecord({ codename: 'Honest Name' }) } });
  h.fn(envelope({ ...PAYLOAD, from: 'michael@Graceful Chili' }));
  assert.match(h.sent[0].subject, /^\[Honest Name \(/);
});

test('t916d (5) the conversation is carried, so a reply threads where the human expects', () => {
  const h = handler();
  h.fn(envelope(PAYLOAD));
  assert.equal(h.sent[0].conversation, 'deploy');
});

test('t916d (6) an empty subject still yields a usable one — the provenance tag alone', () => {
  const h = handler();
  h.fn(envelope({ ...PAYLOAD, subject: '' }));
  assert.equal(h.sent[0].subject, '[Graceful Chili (origin-t)]');
});

test('t916d (7) an address with no local agent BOUNCES instead of guessing a recipient', () => {
  const h = handler();
  const reply = h.fn(envelope({ ...PAYLOAD, to: '@self-team' }));
  assert.equal(reply.kind, 'bounce');
  assert.match(reply.reason, /no local recipient/);
  assert.equal(h.sent.length, 0);
});

test('t916d (8) an UNPAIRED origin is refused before any of this — the existing guard still rules', () => {
  const h = handler({ peers: {} });
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'bounce');
  assert.match(reply.reason, /not authorized/);
  assert.equal(h.sent.length, 0, 'a stranger cannot put anything in this floor\'s inbox');
});

test('t916d (9) peerComm off on the RECEIVER still refuses — the local switch is honoured', () => {
  const h = handler({ peerComm: false });
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'bounce');
  assert.equal(h.sent.length, 0);
});

test('t916d (10) the arrival is logged with the team and the local recipient', () => {
  const h = handler();
  h.fn(envelope(PAYLOAD));
  assert.deepEqual(h.logged.filter((r) => r.kind === 'team-message-received')
    .map(({ team_id, to }) => ({ team_id, to })), [{ team_id: ORIGIN, to: 'oscar' }]);
});
