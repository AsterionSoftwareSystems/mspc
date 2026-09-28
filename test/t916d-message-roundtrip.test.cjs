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
const loadTs = require('./load-ts.cjs');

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

function handler({ peers = { [ORIGIN]: peerRecord() }, peerComm = true, emergencyStop = false, outboundRate,
  inboxes = { 'god-1': [], oscar: [] }, seenStore, archiveOnWrite = false, seenWriteOk = true } = {}) {
  const sent = [];
  const logged = [];
  let msgSeq = 0;
  const context = createIndexContext({
    layerIsCurrent: () => true,
    teamPipeline: {}, teamWorkflows: {}, teamStatus: {},
    readConfig: () => ({ teams: { peerComm, emergencyStop } }),
    hive: {
      // t-916 2i (Ryan's R1): the receiver now VERIFIES the file landed, by counting the inbox
      // before and after. So the stub has to behave like an inbox: a recipient with no inbox
      // directory is one whose count never grows, which is exactly the case he found.
      sendReporting: (partial, from) => {
        const msg = { ...partial, from, id: `m-${++msgSeq}` };
        sent.push(msg);
        if (inboxes[partial.to] !== undefined) inboxes[partial.to].push(msg);
        // The router reports what it DELIVERED; a later archive does not unsay that.
        const delivered = inboxes[partial.to] !== undefined ? [partial.to] : [];
        if (archiveOnWrite) inboxes[partial.to] = (inboxes[partial.to] ?? []).filter((m) => m.id !== msg.id);
        return { message: msg, delivered };
      },
      send: (partial, from) => {
        // t-916 2j: the real hive stamps an id; acceptance is decided by finding THAT message.
        const msg = { ...partial, from, id: `m-${++msgSeq}` };
        sent.push(msg);
        if (inboxes[partial.to] !== undefined) inboxes[partial.to].push(msg);
        if (archiveOnWrite) inboxes[partial.to] = (inboxes[partial.to] ?? []).filter((m) => m.id !== msg.id);
        return msg;
      },
      inbox: (id) => inboxes[id] ?? [],
      appendLog: (row) => logged.push(row),
      // t-916 2g: the receiver resolves the address token against the real floor now, because
      // `michael` is an alias and not an id (Ryan's H2).
      registry: () => ({ godId: 'god-1', agents: { 'god-1': { name: 'Michael' }, oscar: {} } })
    },
    link: { listPeers: () => peers },
    // t-778: imports are the harness's job. The handler CONSTRUCTS this one, so a null seed is not
    // enough — it needs the real class. Fifth time this class has surfaced; the rule is the same.
    MessageRate: loadTs('src/main/teamlink/messageWire.ts').MessageRate,
    RecentEnvelopes: loadTs('src/main/teamlink/messageWire.ts').RecentEnvelopes,
    // t-916 2i: the receiver seeds and persists the seen-ids; the harness keeps them in memory.
    // A real round-trip when the caller supplies a store: writing here and seeding a NEW handler
    // from it is exactly what a layer restart does.
    readSeenEnvelopes: () => (seenStore ? [...seenStore.ids] : []),
    // t-916 2k: `seenWriteOk` may be a function, so a test can heal the disk mid-layer.
    writeSeenEnvelopes: (ids) => {
      if (!(typeof seenWriteOk === 'function' ? seenWriteOk() : seenWriteOk)) return false;
      if (seenStore) seenStore.ids = [...ids];
      return true;
    },
    resolveLocalRecipient: loadTs('src/main/teamlink/localRecipient.ts').resolveLocalRecipient,
    resolveGodName: loadTs('src/shared/godIdentity.ts').resolveGodName,
    teamMessageRate: outboundRate ?? null,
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
  assert.match(reply.reason, /no agent before the @/);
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

/**
 * t-916 2f — Kelly's two findings on the receive path, both correct.
 *
 * (A) Emergency stop was honoured by the `status` branch right below this one and NOT by `message`,
 * so a paired peer could still drop mail into local inboxes with the stop on. A stop that only
 * holds in one direction is not a stop.
 *
 * (B) The ceiling existed only on OUR sender. I wrote it as "a cheap ceiling on a runaway sender"
 * and then applied it to the wrong sender: a runaway PEER was bounded by nothing but the 64 KB
 * envelope cap, and every accepted envelope becomes one local hive.send.
 */
test('t916d (11) EMERGENCY STOP refuses an inbound message — the stop holds both ways', () => {
  const h = handler({ emergencyStop: true });
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'bounce');
  assert.equal(reply.reason, 'emergency_stop');
  assert.equal(h.sent.length, 0, 'nothing reaches a local inbox while the stop is on');
});

test('t916d (12) the stop is checked BEFORE the rate ceiling, so it cannot be starved', () => {
  const h = handler({ emergencyStop: true });
  for (let i = 0; i < 40; i += 1) h.fn(envelope(PAYLOAD, { message_id: `s${i}` }));
  assert.equal(h.sent.length, 0);
  assert.equal(h.logged.some((r) => r.kind === 'team-message-rate-limited'), false,
    'a stopped floor does not even spend the counter');
});

test('t916d (13) a runaway PEER is capped inbound, and the cap bounces with a reason', () => {
  // DISTINCT message ids: after 2i the dedupe runs first, so resending ONE envelope is a duplicate
  // (correctly acked), not a flood. A runaway sender sends different messages — modelling it with
  // one repeated envelope was measuring the wrong thing.
  const h = handler();
  const replies = [];
  for (let i = 0; i < 40; i += 1) replies.push(h.fn(envelope(PAYLOAD, { message_id: `m${i}` })));
  const limited = replies.filter((r) => r.kind === 'bounce' && r.reason === 'rate_limited');
  assert.ok(limited.length > 0, 'the flood is stopped');
  assert.ok(h.sent.length <= 30, `at most the per-window budget reached inboxes, got ${h.sent.length}`);
});

test('t916d (14) the rate-limit log carries NO body — a flood must not become a log flood of content', () => {
  const h = handler();
  for (let i = 0; i < 40; i += 1) h.fn(envelope(PAYLOAD, { message_id: `n${i}` }));
  const rows = h.logged.filter((r) => r.kind === 'team-message-rate-limited');
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal('body' in row, false);
    assert.equal('subject' in row, false);
    assert.equal(row.team_id, ORIGIN, 'it names who, not what');
  }
});

test('t916d (15) the inbound cap is PER SENDING TEAM — one noisy peer cannot mute another', () => {
  const OTHER = 'origin-team-id-9999';
  const h = handler({ peers: { [ORIGIN]: peerRecord(), [OTHER]: peerRecord({ team_id: OTHER, codename: 'Quiet One' }) } });
  for (let i = 0; i < 40; i += 1) h.fn(envelope(PAYLOAD));
  const quiet = h.fn(envelope({ ...PAYLOAD, from: `michael@${OTHER}` }, { origin_team: OTHER }));
  assert.equal(quiet.kind, 'ack', 'the quiet peer still gets through');
});

test('t916d (16) god IS addressable, deliberately, and still carries trust-store provenance', () => {
  // Confirmed with god: Michael-to-Michael is the human's own case, and the provenance tag is what
  // makes allowing it safe — the reader always sees which paired team it came from.
  const h = handler();
  h.fn(envelope({ ...PAYLOAD, to: 'god@self-team' }));
  assert.equal(h.sent[0].to, 'god-1',
    'and it resolves to the REAL id, not the literal token — that is Ryan H2');
  assert.match(h.sent[0].subject, /^\[Graceful Chili \(/, 'provenance is still stamped, not optional');
});

/**
 * Added because a mutant survived: pointing the inbound check at the OUTBOUND counter changed
 * nothing any case could see. The module comment claims the two are separate "so our own sending
 * cannot eat the budget a peer is allowed to use on us" — a claim in prose that no test enforced,
 * which is the same shape as t-890's unpinned precedence. Now it is measured.
 */
test('t916d (17) the inbound ceiling is SEPARATE from the outbound one', () => {
  const { MessageRate } = loadTs('src/main/teamlink/messageWire.ts');
  const spent = new MessageRate();
  for (let i = 0; i < 30; i += 1) spent.take(ORIGIN, Date.now());   // our own sending, exhausted
  const h = handler({ outboundRate: spent });
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'ack',
    'a peer writing to us must not be refused because WE were busy sending');
  assert.equal(h.sent.length, 1);
});

/**
 * t-916 2g — Ryan's H2 and H4, both measured by him against a real floor and a real signer.
 */
test('t916d (18) H2: `michael` resolves to the real orchestrator id, not the literal token', () => {
  const h = handler();
  h.fn(envelope({ ...PAYLOAD, to: `michael@self-team` }));
  assert.equal(h.sent[0].to, 'god-1',
    'delivering to the literal "michael" ACKed while nobody received it');
});

test('t916d (19) H2: an unknown local agent BOUNCES with a reason naming it', () => {
  const h = handler();
  const reply = h.fn(envelope({ ...PAYLOAD, to: 'nobody@self-team' }));
  assert.equal(reply.kind, 'bounce');
  assert.match(reply.reason, /no agent "nobody"/);
  assert.equal(h.sent.length, 0, 'and nothing is delivered anywhere');
});

test('t916d (20) H4: the SAME envelope twice delivers ONCE', () => {
  const h = handler();
  const first = h.fn(envelope(PAYLOAD));
  const again = h.fn(envelope(PAYLOAD));
  assert.equal(first.kind, 'ack');
  assert.equal(again.kind, 'ack', 'a retry is answered ack — the peer succeeded, it just repeats');
  assert.equal(h.sent.length, 1, 'a resend after a lost ack must not duplicate the inbox file');
});

test('t916d (21) H4: the duplicate is logged, so a retry storm is visible', () => {
  const h = handler();
  h.fn(envelope(PAYLOAD));
  h.fn(envelope(PAYLOAD));
  assert.equal(h.logged.filter((r) => r.kind === 'team-message-duplicate').length, 1);
});

test('t916d (22) H4: a DIFFERENT message from the same peer is still delivered', () => {
  const h = handler();
  h.fn(envelope(PAYLOAD));
  h.fn(envelope(PAYLOAD, { message_id: 'msg-2' }));
  assert.equal(h.sent.length, 2, 'dedupe is per envelope id, not per peer');
});

test('t916d (23) H4: the same message_id from ANOTHER team is not treated as a duplicate', () => {
  const OTHER = 'origin-team-id-9999';
  const h = handler({ peers: { [ORIGIN]: peerRecord(), [OTHER]: peerRecord({ team_id: OTHER }) } });
  h.fn(envelope(PAYLOAD));
  h.fn(envelope(PAYLOAD, { origin_team: OTHER }));
  assert.equal(h.sent.length, 2, 'the key is (origin_team, message_id) — ids are only unique per sender');
});


/**
 * t-916 2i — Ryan's three residuals from the real end-to-end run.
 */
test('t916d (24) R1: a recipient with NO inbox directory BOUNCES and is not marked seen', () => {
  // He measured the trap: it ACKed with `delivered: []` and recorded the envelope as handled, so
  // restoring the inbox and retrying delivered nothing. Suppressing a retry for a delivery that
  // never happened is the one thing a dedupe must never do.
  const h = handler({ inboxes: { 'god-1': [] } });        // no inbox for `oscar`
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'bounce');
  assert.match(reply.reason, /no inbox for "oscar"/);
  assert.ok(h.logged.some((r) => r.kind === 'team-message-undelivered'));
});

test('t916d (25) R1: and the RETRY succeeds once the inbox exists again', () => {
  const inboxes = { 'god-1': [] };
  const h = handler({ inboxes });
  assert.equal(h.fn(envelope(PAYLOAD)).kind, 'bounce');
  inboxes.oscar = [];                                      // the inbox is restored
  const again = h.fn(envelope(PAYLOAD));
  assert.equal(again.kind, 'ack', 'the same envelope must now be accepted, not suppressed');
  assert.equal(inboxes.oscar.length, 1);
});

test('t916d (26) R3: a retry of an ALREADY DELIVERED envelope is not refused for quota', () => {
  // With the ceiling ahead of the dedupe, a peer retrying something we already have was bounced on
  // quota — so it kept retrying, spending its budget on work we would never do.
  const h = handler();
  h.fn(envelope(PAYLOAD));
  for (let i = 0; i < 40; i += 1) {
    const reply = h.fn(envelope(PAYLOAD));
    assert.equal(reply.kind, 'ack', `retry ${i + 1} must be acknowledged, never rate-limited`);
  }
  assert.equal(h.sent.length, 1, 'and still delivered exactly once');
});


test('t916d (27) R3: a layer RESTART does not re-deliver an envelope already delivered', () => {
  // Ryan measured the second file. The store here is the disk: the first handler writes to it, the
  // second is seeded from it, which is precisely the restart.
  const seenStore = { ids: [] };
  const first = handler({ seenStore });
  assert.equal(first.fn(envelope(PAYLOAD)).kind, 'ack');
  assert.equal(first.sent.length, 1);
  assert.ok(seenStore.ids.length > 0, 'the id was persisted, not only remembered');

  const afterRestart = handler({ seenStore });
  const retry = afterRestart.fn(envelope(PAYLOAD));
  assert.equal(retry.kind, 'ack');
  assert.equal(afterRestart.sent.length, 0, 'the retry must not write a second file');
});

test('t916d (28) R3: a restart with an EMPTY store still accepts new envelopes', () => {
  const seenStore = { ids: [] };
  const h = handler({ seenStore });
  assert.equal(h.fn(envelope(PAYLOAD, { message_id: 'fresh-1' })).kind, 'ack');
  assert.equal(h.sent.length, 1, 'persistence must not become a blanket refusal');
});


/**
 * t-916 2j — Ryan's two durability residuals, both the same mistake: measuring what LOOKS like
 * it happened rather than what did.
 */
test('t916d (29) R-2j-1: a message ARCHIVED at the write moment is still ACCEPTED', () => {
  // He measured it: a real delivery that archives at the routed-observer scheduling point leaves
  // the inbox COUNT unchanged, so counting bounced although the message had landed — and the
  // peer's retry then wrote a second file because nothing was marked seen.
  const h = handler({ archiveOnWrite: true });
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'ack', 'delivered-then-archived is delivered');
  assert.equal(h.sent.length, 1);
});

test('t916d (30) R-2j-1: ...and the retry of that same envelope does NOT write a second file', () => {
  const h = handler({ archiveOnWrite: true });
  h.fn(envelope(PAYLOAD));
  h.fn(envelope(PAYLOAD));
  assert.equal(h.sent.length, 1, 'it was marked seen, because it really was delivered');
});

test('t916d (31) R-2j-2: a seen key that will not persist is NOT acked', () => {
  // Acking would tell the peer "delivered, stop retrying" about a key that exists only in memory,
  // and a healthy restart plus its next send would then write a second file.
  const h = handler({ seenWriteOk: false });
  const reply = h.fn(envelope(PAYLOAD));
  assert.equal(reply.kind, 'bounce');
  assert.match(reply.reason, /not durable/);
  assert.ok(h.logged.some((r) => r.kind === 'team-message-seen-not-durable'));
});

test('t916d (32) R-2j-2 / 2k: a retry while the disk is STILL broken is not acked, and not re-delivered', () => {
  // Ryan's 2j residual: the duplicate fast path ACKed on the strength of the in-memory key alone,
  // while the key was still absent from disk — the very promise (31) refuses to make. The message
  // DID land locally, so the retry must not deliver it again either.
  const seenStore = { ids: [] };
  const h = handler({ seenStore, seenWriteOk: false });
  h.fn(envelope(PAYLOAD));
  const again = h.fn(envelope(PAYLOAD));
  assert.equal(again.kind, 'bounce', 'memory alone is not durable, so it is not an ACK');
  assert.match(again.reason, /not durable/);
  assert.equal(h.sent.length, 1, 'and no second file is written meanwhile');
  assert.deepEqual(seenStore.ids, []);
});

test('t916d (33) 2k: once the disk heals, the retry PERSISTS the key, ACKs, and still delivers once', () => {
  const seenStore = { ids: [] };
  const disk = { ok: false };
  const h = handler({ seenStore, seenWriteOk: () => disk.ok });
  assert.equal(h.fn(envelope(PAYLOAD)).kind, 'bounce');
  disk.ok = true;
  const healed = h.fn(envelope(PAYLOAD));
  assert.equal(healed.kind, 'ack');
  assert.ok(seenStore.ids.includes(`${ORIGIN}:${envelope(PAYLOAD).message_id}`), 'the ACK is backed by disk');
  assert.equal(h.sent.length, 1, 're-persisted, not re-delivered');
  assert.ok(h.logged.some((r) => r.kind === 'team-message-duplicate'));
});

test('t916d (33b) 2k: once re-persisted, the key is DURABLE — the next duplicate costs no write', () => {
  const disk = { ok: false, writes: 0 };
  const h = handler({ seenWriteOk: () => { disk.writes++; return disk.ok; } });
  h.fn(envelope(PAYLOAD));
  disk.ok = true;
  h.fn(envelope(PAYLOAD));
  const before = disk.writes;
  assert.equal(h.fn(envelope(PAYLOAD)).kind, 'ack');
  assert.equal(disk.writes, before, 'pending is cleared once the key is on disk');
});

test('t916d (34) 2k: ...and a RESTART after that heal does not deliver a second file', () => {
  // Ryan's full sequence: failed rename -> same-layer retry with the failure active -> heal ->
  // restart -> the same envelope again. One file end to end.
  const seenStore = { ids: [] };
  const disk = { ok: false };
  const inboxes = { 'god-1': [], oscar: [] };
  const first = handler({ seenStore, inboxes, seenWriteOk: () => disk.ok });
  first.fn(envelope(PAYLOAD));
  assert.equal(first.fn(envelope(PAYLOAD)).kind, 'bounce');
  disk.ok = true;
  assert.equal(first.fn(envelope(PAYLOAD)).kind, 'ack');
  const restarted = handler({ seenStore, inboxes });
  assert.equal(restarted.fn(envelope(PAYLOAD)).kind, 'ack');
  assert.equal(first.sent.length + restarted.sent.length, 1);
});

test('t916d (35) 2k: a durable key keeps the plain fast path — no write per duplicate', () => {
  let writes = 0;
  const h = handler({ seenWriteOk: () => { writes++; return true; } });
  h.fn(envelope(PAYLOAD));
  const before = writes;
  assert.equal(h.fn(envelope(PAYLOAD)).kind, 'ack');
  assert.equal(writes, before, 'an already-durable duplicate costs no disk write');
});

test('t916d (36) 2k: a later successful write also makes an EARLIER pending key durable', () => {
  // One write carries the whole list, so a new envelope's success clears every pending key; a
  // retry of the earlier one then takes the fast path without another write.
  const seenStore = { ids: [] };
  const disk = { ok: false, writes: 0 };
  const h = handler({ seenStore, seenWriteOk: () => { disk.writes++; return disk.ok; } });
  h.fn(envelope(PAYLOAD, { message_id: 'early' }));
  disk.ok = true;
  assert.equal(h.fn(envelope(PAYLOAD, { message_id: 'later' })).kind, 'ack');
  assert.ok(seenStore.ids.includes(`${ORIGIN}:early`));
  const before = disk.writes;
  assert.equal(h.fn(envelope(PAYLOAD, { message_id: 'early' })).kind, 'ack');
  assert.equal(disk.writes, before, 'the earlier key is no longer pending');
  assert.equal(h.sent.length, 2);
});
