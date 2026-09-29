'use strict';

/**
 * t-916 TIP 2b — a refusal that says why, and a plain message that has somewhere to go.
 *
 * MEASURED, and this is the whole reason the seam changed: an operator sent six messages to a peer
 * that was paired and consenting, and every one came back "discarded, no destination inbox".
 * The layer returned a bare `false`, so core could only fall through to its unknown-recipient path
 * — which says the agent DOES NOT EXIST. The agent on that machine concluded the product could not
 * message another team at all and stopped trying. A refusal nobody can read costs more than the
 * refusal itself.
 *
 * t-912 then measured why the refusal happened even with every switch on: the extension only ever
 * routed a fully-formed `task_request`, so a plain message returned `false` by construction.
 *
 * These cases pin both halves: the extension answers a plain message (or refuses with a reason),
 * and the registration keeps the hook present even when the switches say no.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { createTaskRouteExtension } = loadTs('src/main/teamlink/taskWire.ts');
const { registerTeamRoutingExtension, unregisterTeamRoutingExtension } = loadTs('src/main/teamlink/routing.ts');

const PEER = 'team-peer';
/** A body that really does parse as task metadata, so the task path is exercised for real. */
const taskMessage = () => Object.freeze({ id: 't1', from: 'oscar', to: `michael@${PEER}`,
  subject: 's', conversation: 'teams', body: JSON.stringify({ team_task: {
    workflow_id: 'wf-1', correlation_id: '11111111-2222-4333-8444-555555555555',
    project_id: 'proj', base_commit: 'abc123', priority: 'normal',
    card: { objective: 'o', output: 'out', tools: ['t'], boundaries: ['b'] },
    required_capabilities: ['c'],
    verification: { acceptance_criteria: ['a'], expected_evidence: ['e'] },
    remote_budget_ceiling: { tokens: 1, usd: 1, wall_ms: 1 }, deadline_ms: 1000
  } }) });

const plain = (body) => Object.freeze({ id: 'm1', from: 'oscar', to: `michael@${PEER}`,
  subject: 'hola', body, conversation: 'teams' });

/** An extension with the message path wired and the task path deliberately inert. */
function extension(over = {}) {
  const sent = [];
  const ext = createTaskRouteExtension({
    delivery: { nextSequence: () => 1, enqueue: () => {} },
    workflows: { reserve: () => ({ ok: true }) },
    selfTeamId: () => 'team-self',
    resolvePeer: (label) => (label === PEER ? PEER : null),
    privateKey: () => 'KEY',
    features: new Set(),
    now: () => 1_700_000_000_000,
    enabled: () => true,
    measurable: () => ({ tokens: true, usd: true }),
    sendMessage: (peerId, message) => { sent.push({ peerId, body: message.body }); return null; },
    peerRefusal: () => null,
    ...over
  });
  return { ext, sent };
}

test('t916c (1) a plain message is ROUTED — it used to be impossible', () => {
  const { ext, sent } = extension();
  assert.equal(ext({ team: PEER, message: plain('hola') }), true);
  assert.deepEqual(sent, [{ peerId: PEER, body: 'hola' }]);
});

test('t916c (2) a message to an unknown team refuses WITH the team named', () => {
  const { ext, sent } = extension();
  const out = ext({ team: 'nobody', message: plain('hola') });
  assert.equal(out.ok, false);
  assert.match(out.reason, /no paired team answers to "nobody"/);
  assert.deepEqual(sent, [], 'and nothing is sent');
});

test('t916c (3) a peer-level refusal (consent) is reported verbatim, not as "does not exist"', () => {
  const { ext, sent } = extension({ peerRefusal: () => 'this team may not be coordinated from here' });
  const out = ext({ team: PEER, message: plain('hola') });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'this team may not be coordinated from here');
  assert.deepEqual(sent, []);
});

test('t916c (4) a transport refusal comes back as the reason the transport gave', () => {
  const { ext } = extension({ sendMessage: () => 'the message is larger than the 16 KiB limit' });
  const out = ext({ team: PEER, message: plain('x') });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'the message is larger than the 16 KiB limit');
});

test('t916c (5) the refusal is never a bare false — that is what produced "no such agent"', () => {
  const { ext } = extension({ peerRefusal: () => 'peer communication is off' });
  const out = ext({ team: PEER, message: plain('hola') });
  assert.notEqual(out, false, 'a bare false sends core down the unknown-recipient path');
  assert.equal(typeof out.reason, 'string');
});

/**
 * t-916 2g (Ryan's H3b) REWROTE THIS CASE, and the rewrite is the finding.
 *
 * It used to assert that a plain message is refused whenever `deps.enabled()` is false. But that
 * flag is the TASK gate — it includes `outboundTaskAllowed`, which requires
 * `selfRole === 'orchestrator'`. So an ordinary agent sending a sentence to a paired team fell
 * through to a bare `false` and the operator was told the agent did not exist. Sending a message
 * is not the same permission as dispatching WORK, and gating the first behind the second is what
 * made the feature look absent. The machine-wide switches still apply — they are checked live in
 * the send path itself, which both the IPC and this extension go through.
 */
test('t916c (6) a plain message is NOT gated by the task gate — any role may write', () => {
  const { ext, sent } = extension({ enabled: () => false });
  assert.equal(ext({ team: PEER, message: plain('hola') }), true);
  assert.deepEqual(sent, [{ peerId: PEER, body: 'hola' }]);
});

test('t916c (6b) ...but a real TASK request still is', () => {
  // A COMPLETE team_task, because an incomplete one is by definition not a task — it parses as
  // null and is therefore a plain message, which is the distinction this pair of cases is about.
  const { ext, sent } = extension({ enabled: () => false });
  assert.equal(ext({ team: PEER, message: taskMessage() }), false,
    'dispatching work keeps every gate it had');
  assert.deepEqual(sent, [], 'and it does not sneak out through the message path');
});

test('t916c (6c) a real task with the gate OPEN does not take the message path either', () => {
  const { ext, sent } = extension();
  ext({ team: PEER, message: taskMessage() });
  assert.deepEqual(sent, [], 'the two paths stay separate in both directions');
});

test('t916c (7) without a sendMessage dep the old behaviour is exactly preserved', () => {
  // The message path is opt-in: a host that has not wired it must behave as before, so this change
  // cannot alter any caller that did not ask for it.
  const { ext } = extension({ sendMessage: undefined });
  assert.equal(ext({ team: PEER, message: plain('hola') }), false);
});

/** Registration: the hook must EXIST even when the switches refuse. */
function host() {
  let current = 'unset';
  return { setRouteExtension: (e) => { current = e; }, get: () => current };
}

test('t916c (8) switches OFF still leaves a hook installed — it just refuses', () => {
  const h = host();
  registerTeamRoutingExtension(h, false, () => true, () => 'peer communication is off on this machine');
  assert.notEqual(h.get(), null, 'unregistering is what made core say "no such agent"');
  const out = h.get()({ team: PEER, message: plain('hola') });
  assert.deepEqual(out, { ok: false, reason: 'peer communication is off on this machine' });
});

test('t916c (9) switches ON install the real extension', () => {
  // t-940: the hook is now a wrapper that asks the gate per route rather than the extension
  // itself, because the gate stopped being a one-time reading (see 9b). So the test measures what
  // it always meant — with the switches on, the real extension is what answers — instead of
  // reference equality with the function that was handed in.
  const h = host();
  const calls = [];
  const real = (args) => { calls.push(args.team); return true; };
  registerTeamRoutingExtension(h, true, real);
  assert.equal(h.get()({ team: PEER, message: plain('hola') }), true);
  assert.deepEqual(calls, [PEER], 'the real extension is what ran, with the real arguments');
});

test('t916c (9b) the gate may be a PREDICATE, asked per route, and a later flip is obeyed', () => {
  // t-940, and it is why 9 had to change shape. `enabled` used to be read once, at layer start,
  // which was only safe because every config write rebuilt the layer. Completing a pairing writes
  // one — that is `grantOnPair` — from inside the gateway's confirm handler, and the rebuild was
  // destroying the socket that still had the reply to write, so t-940 stopped rebuilding for
  // changes that move no socket. With no rebuild, a boolean read at start would leave the REFUSING
  // hook installed on a machine whose switches had just become true: t-916's own failure, brought
  // back by the fix for another one.
  const h = host();
  let on = false;
  registerTeamRoutingExtension(h, () => on, () => true, () => 'peer communication is off on this machine');
  assert.deepEqual(h.get()({ team: PEER, message: plain('x') }),
    { ok: false, reason: 'peer communication is off on this machine' });
  on = true;
  assert.equal(h.get()({ team: PEER, message: plain('x') }), true,
    'the grant a pairing just wrote takes effect without a socket moving');
});

test('t916c (10) the disabled reason is read LIVE, so a toggle flipped later is reflected', () => {
  const h = host();
  let reason = 'peer communication is off';
  registerTeamRoutingExtension(h, false, () => true, () => reason);
  assert.match(h.get()({ team: PEER, message: plain('x') }).reason, /peer communication is off/);
  reason = 'emergency stop is on';
  assert.match(h.get()({ team: PEER, message: plain('x') }).reason, /emergency stop is on/,
    'a captured sentence would send the operator to the wrong switch');
});

test('t916c (11) tearing the layer down DOES unregister — a different statement from "declines"', () => {
  const h = host();
  registerTeamRoutingExtension(h, false, () => true);
  assert.notEqual(h.get(), null);
  unregisterTeamRoutingExtension(h);
  assert.equal(h.get(), null, 'no layer at all is not the same as a layer that says no');
});

test('t916c (12) the default disabled reason is a sentence, never empty', () => {
  // Core only surfaces a refusal when the reason is a non-empty string; an empty one would silently
  // fall back to "no such agent", which is the bug.
  const h = host();
  registerTeamRoutingExtension(h, false, () => true);
  const out = h.get()({ team: PEER, message: plain('x') });
  assert.equal(typeof out.reason, 'string');
  assert.ok(out.reason.length > 0);
});
