'use strict';

/**
 * t-771 — two fail-open security actions, from Jim's census (t-770).
 *
 *  1. REVOKING A WEBHOOK. The handler wrote the config and then re-pointed the live
 *     server. A write that threw left the endpoint answering, and every UI path
 *     removed the row anyway, so the operator's evidence that a leaked URL was dead
 *     was a row that had simply vanished from a list.
 *  2. CLEARING A PROVIDER KEY. `clearKey` discarded the reply, set `hasKey` false
 *     unconditionally and swallowed rejections — ten lines under a `saveKey` that
 *     checks `r.ok`. The screen said "cleared" over a credential still on disk.
 *
 * WHY THESE TESTS LOOK LIKE THIS: t-769 escaped because its test asserted on the
 * SOURCE. A source-level assertion cannot fail for a path that is open — it reads
 * text, and text keeps matching while the behaviour rots. So every case here drives
 * the real failure: a writer that really throws, a reconcile that really throws, a
 * bridge that really answers `{ ok: false }` or really rejects. The only regex here
 * pins the one-line IPC wiring, which is the codebase's convention (delete-agent).
 *
 * Each failure case is paired with its positive control, because a guard that
 * refuses everything would pass the failure half on its own.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { revokeWebhook } = loadTs('src/main/webhookRevoke.ts');
const { revokeOutcome } = loadTs('src/renderer/src/components/triggers/revokeFlow.ts');
const { clearProviderKey } = loadTs('src/renderer/src/components/providerKeyFlow.ts');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const hook = (id) => ({ id, name: id, secret: 's'.repeat(8), enabled: true, mode: 'ask', schema: {} });

/** A stand-in for the persisted endpoints plus the live server, so "still answering"
 *  is a thing the test can observe rather than infer. */
function floor({ writeThrows = null, reconcileThrows = null } = {}) {
  const state = { persisted: [hook('alpha'), hook('beta')], served: ['alpha', 'beta'], reconciles: 0 };
  const deps = {
    readTriggers: () => state.persisted.map((h) => ({ ...h })),
    writeTriggers: (list) => {
      if (writeThrows) throw writeThrows;
      state.persisted = list.map((h) => ({ ...h }));
    },
    reconcile: () => {
      state.reconciles += 1;
      if (reconcileThrows) throw reconcileThrows;
      state.served = state.persisted.map((h) => h.id);
    }
  };
  return { state, deps };
}

/* ─────────────────── 1. main: the revoke decision ─────────────────── */

test('t771: the happy revoke forgets the endpoint AND stops serving it (positive control)', () => {
  const { state, deps } = floor();
  const res = revokeWebhook(deps, 'alpha');

  assert.equal(res.ok, true);
  assert.deepEqual(res.list.map((h) => h.id), ['beta']);
  assert.deepEqual(state.persisted.map((h) => h.id), ['beta'], 'it really left the config');
  assert.deepEqual(state.served, ['beta'], 'and the live server stopped answering for it');
});

test('t771: a write that throws reports failure and says the endpoint is still live', () => {
  const { state, deps } = floor({ writeThrows: new Error('ENOSPC: no space left on device') });
  const res = revokeWebhook(deps, 'alpha');

  assert.equal(res.ok, false, 'a revoke that did not happen may never answer ok');
  assert.match(res.error, /still live/);
  assert.match(res.error, /ENOSPC/, 'the operator gets the real reason, not a generic one');
  assert.deepEqual(res.list.map((h) => h.id), ['alpha', 'beta'], 'the answer is what is REALLY persisted');
  assert.deepEqual(state.served, ['alpha', 'beta'], 'and the endpoint is indeed still answering');
});

test('t771: persisted but still served is a failure too — the most dangerous shape', () => {
  const { state, deps } = floor({ reconcileThrows: new Error('server handle is gone') });
  const res = revokeWebhook(deps, 'alpha');

  assert.equal(res.ok, false, 'the config agreeing it is gone is not the endpoint being gone');
  assert.match(res.error, /did not shut down cleanly/);
  assert.match(res.error, /no longer accepts its secret/, 'and it does not overstate: the secret IS already refused');
  assert.deepEqual(state.persisted.map((h) => h.id), ['beta'], 'the write did land');
  assert.ok(state.served.includes('alpha'), 'but the process is still answering for it');
});

test('t771: a failed write still re-points the server at what is really on disk', () => {
  const { state, deps } = floor({ writeThrows: new Error('EACCES') });
  revokeWebhook(deps, 'alpha');
  assert.equal(state.reconciles, 1, 'the live server is never left pointing at a list nobody saved');
});

test('t771: an unknown id is a no-op that still answers honestly', () => {
  const { state, deps } = floor();
  const res = revokeWebhook(deps, 'not-an-endpoint');
  assert.equal(res.ok, true);
  assert.deepEqual(state.persisted.map((h) => h.id), ['alpha', 'beta']);
});

// NOTE, so nobody reads more into this than it proves: this pins the BEHAVIOUR (a
// non-string revokes nothing), not the `typeof` normalisation above it. That guard
// is a documented non-mutation — the id is only ever used in a strict `!==` against
// string ids, so an object or a number fails to match with or without it. It stays
// for the type's honesty; deleting it would leave this test green, which is why this
// test does not claim to be its pin.
test('t771: a non-string id revokes nothing', () => {
  const { state, deps } = floor();
  for (const bad of [{ id: 'alpha' }, 42, null, undefined]) {
    const res = revokeWebhook(deps, bad);
    assert.equal(res.ok, true);
    assert.deepEqual(state.persisted.map((h) => h.id), ['alpha', 'beta'], `nothing was revoked by ${String(bad)}`);
  }
});

/* ─────────────────── 2. renderer: what the row does ─────────────────── */

const SHOWN = [hook('alpha'), hook('beta')];

test('t771: a confirmed revoke takes the row away (positive control)', () => {
  const out = revokeOutcome(SHOWN, 'alpha', { ok: true, list: [hook('beta')] }, 'Deleted', 'Failed');
  assert.deepEqual(out.hooks.map((h) => h.id), ['beta']);
  assert.equal(out.revoked, true);
  assert.equal(out.note, 'Deleted');
});

test('t771: a refused revoke KEEPS the row and shows the reason', () => {
  const reply = { ok: false, list: [hook('alpha'), hook('beta')], error: 'the endpoint is still live: ENOSPC' };
  const out = revokeOutcome(SHOWN, 'alpha', reply, 'Deleted', 'Failed');

  assert.deepEqual(out.hooks.map((h) => h.id), ['alpha', 'beta'], 'a live endpoint stays visible');
  assert.equal(out.revoked, false);
  assert.match(out.note, /ENOSPC/);
});

test('t771: a lost call is a failure, not a silent success', () => {
  const out = revokeOutcome(SHOWN, 'alpha', null, 'Deleted', 'Failed');
  assert.deepEqual(out.hooks.map((h) => h.id), ['alpha', 'beta']);
  assert.equal(out.revoked, false);
  assert.equal(out.note, 'Failed');
});

test('t771: a refusal that carries no message still warns', () => {
  const out = revokeOutcome(SHOWN, 'alpha', { ok: false }, 'Deleted', 'Failed');
  assert.deepEqual(out.hooks.map((h) => h.id), ['alpha', 'beta']);
  assert.equal(out.note, 'Failed');
});

test('t771: main is the authority on what remains, not the optimistic guess', () => {
  // Another surface revoked `beta` while this one was open: adopting main's list is
  // what keeps the two screens honest, and it is the same list either way.
  const out = revokeOutcome(SHOWN, 'alpha', { ok: true, list: [] }, 'Deleted', 'Failed');
  assert.deepEqual(out.hooks, []);
});

/* ─────────────────── 3. renderer: clearing a stored key ─────────────────── */

test('t771: a confirmed clear turns the key off (positive control)', async () => {
  const out = await clearProviderKey(async () => ({ ok: true }), 'cleared', 'failed');
  assert.deepEqual(out, { hasKey: false, note: 'cleared', cleared: true });
});

test('t771: {ok:false} leaves the key ON and shows the reason', async () => {
  const out = await clearProviderKey(async () => ({ ok: false, error: 'keychain is locked' }), 'cleared', 'failed');
  assert.equal(out.hasKey, true, 'a credential we could not delete is still stored');
  assert.equal(out.cleared, false);
  assert.equal(out.note, 'keychain is locked');
});

test('t771: a rejected clear leaves the key ON (the old catch was a noop)', async () => {
  const out = await clearProviderKey(async () => { throw new Error('IPC went away'); }, 'cleared', 'failed');
  assert.equal(out.hasKey, true);
  assert.equal(out.cleared, false);
  assert.match(out.note, /IPC went away/);
});

test('t771: an empty reply is not a yes', async () => {
  const out = await clearProviderKey(async () => undefined, 'cleared', 'failed');
  assert.equal(out.hasKey, true, 'answering nothing says nothing about the credential');
  assert.equal(out.cleared, false);
  assert.equal(out.note, 'failed');
});

/* ─────────────────── 4. the wiring (and only the wiring) ─────────────────── */

test('t771: the three surfaces are wired to the checked paths', () => {
  const main = read('src/main/index.ts');
  // t-787 R2c: the handler grew a body so the reply's trigger list can be redacted on the way
  // out. What this pin is about is unchanged — the decision still comes from revokeWebhook.
  assert.match(main, /ipcMain\.handle\('webhooks:delete', \(_evt, arg: unknown\) => \{\n  const reply = revokeWebhook\(\{/);

  const section = read('src/renderer/src/components/triggers/WebhooksSection.tsx');
  assert.match(section, /revokeOutcome\(hooks, id, reply,/);
  assert.doesNotMatch(section, /setHooks\(hooks\.filter\(\(w\) => w\.id !== id\)\);/,
    'the optimistic removal is gone, not merely followed by a correction');

  const modal = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(modal, /revokeOutcome\(webhookTriggers, id, reply,/);
  assert.doesNotMatch(modal, /Mirror the removal either way/,
    'the comment that rationalised removing a row on failure is gone with the code');

  const engines = read('src/renderer/src/components/AiEnginesSettings.tsx');
  assert.match(engines, /clearProviderKey\(/);
  assert.doesNotMatch(engines, /catch \{ \/\* noop \*\/ \}\s*\};\s*\n\s*const saveBaseUrl/,
    'clearKey no longer swallows its rejection');
});

/* ───────── 5. Ryan's first pass: what the real transport does ───────── */

const { WebhookServer } = loadTs('src/main/webhook.ts');

/** A server with a socket whose close() fails, the way a wedged handle behaves. */
function serverWithFailingClose(endpoints) {
  const srv = new WebhookServer({
    port: 0, endpoints,
    onMessage: () => ({ token: 't' }),
    lookupStatus: () => null
  });
  srv.server = { close: () => { throw new Error('EBUSY: handle is wedged'); } };
  return srv;
}

test('t771 RYAN H1: a close that fails is reported, and the handle is kept', () => {
  const srv = serverWithFailingClose([{ id: 'alpha', secret: 'x'.repeat(8) }]);
  assert.throws(() => srv.stop(), /may still be listening/);
  assert.ok(srv.server, 'the only way back to that socket is not thrown away');
});

test('t771 RYAN H1: revoking stops the id resolving even when the socket will not close', () => {
  // The order that matters: authorization is withdrawn BEFORE the best-effort stop,
  // so a close that fails cannot leave the old secret dispatching.
  const srv = serverWithFailingClose([{ id: 'alpha', secret: 'x'.repeat(8) }]);
  srv.setEndpoints([]);
  try { srv.stop(); } catch { /* the socket stayed up — that is the case under test */ }
  assert.equal(srv.endpoints.size, 0, 'the revoked id resolves to nothing on the next request');
});

test('t771 RYAN H1: a failed stop makes the revoke answer ok:false, not ok:true', () => {
  // Driven through the decision with a reconcile that behaves like the real one:
  // last endpoint out → stop → the stop throws.
  const { state, deps } = floor({ reconcileThrows: new Error('the webhook socket did not close') });
  const res = revokeWebhook(deps, 'alpha');
  assert.equal(res.ok, false, 'a socket that may still be listening is not a completed revoke');
});

test('t771 RYAN H2: when the reconcile fails, the LIVE endpoint stays on the list', () => {
  // The write landed, so the persisted list has already forgotten alpha — but alpha
  // has not been confirmed gone. Handing back the persisted list would hide it.
  const { deps } = floor({ reconcileThrows: new Error('server handle is gone') });
  const res = revokeWebhook(deps, 'alpha');

  assert.equal(res.ok, false);
  assert.ok(res.list.some((h) => h.id === 'alpha'), 'the endpoint that still answers is still listed');
  assert.deepEqual(res.list.map((h) => h.id), ['alpha', 'beta'], 'and it keeps its place in the list');
});

test('t771 RYAN H2: and the UI therefore KEEPS the row for that live endpoint', () => {
  // End to end through the real pair: the failure the operator must not miss is the
  // one where the config says gone and the endpoint answers anyway.
  const { deps } = floor({ reconcileThrows: new Error('server handle is gone') });
  const res = revokeWebhook(deps, 'alpha');
  const out = revokeOutcome(SHOWN, 'alpha', res, 'Deleted', 'Failed');

  assert.deepEqual(out.hooks.map((h) => h.id), ['alpha', 'beta'], 'the live row survives the revoke that did not land');
  assert.equal(out.revoked, false);
  assert.match(out.note, /did not shut down cleanly/);
});

/* ───────── 6. the reconcile decision itself (Ryan H1, at its own seam) ───────── */

const RC = loadTs('src/main/webhookReconcile.ts');

/** Records the order of effects, so "first" is a thing the test can check. */
function transport({ endpoints = [], stopThrows = null, running = true } = {}) {
  const order = [];
  let live = running ? { setEndpoints: (l) => { order.push(`setEndpoints:${l.length}`); live.serving = l.map((e) => e.id); }, serving: endpoints.map((e) => e.id) } : null;
  const deps = {
    endpoints: () => endpoints,
    server: () => live,
    stop: () => { order.push('stop'); if (stopThrows) throw stopThrows; live = null; },
    start: () => { order.push('start'); }
  };
  return { deps, order, live: () => live };
}

test('t771 RYAN H1: authorization is withdrawn BEFORE the teardown, not after', () => {
  const t = transport({ endpoints: [], stopThrows: null });
  RC.reconcileWebhooks(t.deps);
  assert.deepEqual(t.order, ['setEndpoints:0', 'stop'], 'the id map is emptied first, then the socket goes');
});

test('t771 RYAN H1: the revoked id is already unserved when the stop throws', () => {
  const t = transport({ endpoints: [], stopThrows: new Error('EBUSY') });
  assert.throws(() => RC.reconcileWebhooks(t.deps), /EBUSY/, 'and the failure is not swallowed');
  assert.deepEqual(t.order, ['setEndpoints:0', 'stop']);
  assert.deepEqual(t.live().serving, [], 'the socket may still be up, but it serves nothing');
});

test('t771 RYAN H1: a still-populated list re-points the running server and starts nothing', () => {
  const t = transport({ endpoints: [{ id: 'beta', secret: 'y'.repeat(8) }] });
  RC.reconcileWebhooks(t.deps);
  assert.deepEqual(t.order, ['setEndpoints:1'], 'no restart: every other caller keeps its URL');
});

test('t771 RYAN H1: with no server running, a non-empty list starts one (positive control)', () => {
  const t = transport({ endpoints: [{ id: 'beta', secret: 'y'.repeat(8) }], running: false });
  RC.reconcileWebhooks(t.deps);
  assert.deepEqual(t.order, ['start']);
});

test('t771 RYAN H1: a failed stop KEEPS the handle and reports; a real one clears it', () => {
  const boom = new Error('the webhook socket did not close');
  const kept = RC.stopServing({ name: 'live' }, () => { throw boom; });
  assert.deepEqual(kept.handle, { name: 'live' }, 'the only way back to that socket is kept');
  assert.equal(kept.error, boom);

  const gone = RC.stopServing({ name: 'live' }, () => {});
  assert.equal(gone.handle, null, 'a socket that really closed is forgotten');
  assert.equal(gone.error, undefined);

  assert.deepEqual(RC.stopServing(null, () => { throw boom; }), { handle: null }, 'stopping nothing is not a failure');
});

/* ───── 7. Ryan R2 (MED): the SECOND consecutive failure must not lose the row ───── */

test('t771 RYAN R2: two failed retries in a row, and the pending row survives both', () => {
  // First attempt: the write lands, the teardown does not. Main can still rebuild the
  // target from the state before THIS attempt, so its reply carries it.
  const { state, deps } = floor({ reconcileThrows: new Error('EBUSY') });
  const first = revokeWebhook(deps, 'alpha');
  let shown = revokeOutcome(SHOWN, 'alpha', first, 'Deleted', 'Failed').hooks;
  assert.deepEqual(shown.map((h) => h.id), ['alpha', 'beta'], 'first failure keeps the row');
  assert.deepEqual(state.persisted.map((h) => h.id), ['beta'], 'and alpha really did leave the disk');

  // Second attempt on the same endpoint: alpha is already off disk, so main's own
  // "before" no longer contains it and its reply CANNOT carry it. This is the case
  // Ryan found: adopting that verbatim deleted the one row needed to retry.
  const second = revokeWebhook(deps, 'alpha');
  assert.ok(!second.list.some((h) => h.id === 'alpha'), 'main legitimately cannot name it any more');

  const out = revokeOutcome(shown, 'alpha', second, 'Deleted', 'Failed');
  assert.deepEqual(out.hooks.map((h) => h.id), ['alpha', 'beta'], 'the screen keeps it anyway: only success removes it');
  assert.equal(out.revoked, false);
  shown = out.hooks;

  // Third attempt, this time the teardown works: NOW the row goes.
  const { deps: healthy } = floor();
  const third = revokeWebhook(healthy, 'alpha');
  const done = revokeOutcome(shown, 'alpha', third, 'Deleted', 'Failed');
  assert.deepEqual(done.hooks.map((h) => h.id), ['beta'], 'a confirmed revoke is what finally takes the row');
  assert.equal(done.revoked, true);
});

test('t771 RYAN R2: a failed retry still adopts the canonical siblings around it', () => {
  // Another surface deleted `beta` meanwhile. The pending target is preserved, but it
  // must not drag a stale view of everything else back onto the screen.
  const reply = { ok: false, list: [], error: 'cleanup did not finish' };
  const out = revokeOutcome(SHOWN, 'alpha', reply, 'Deleted', 'Failed');
  assert.deepEqual(out.hooks.map((h) => h.id), ['alpha'], 'beta is gone, alpha is held');
});

test('t771 RYAN R2: the failure does not claim the secret is still accepted', () => {
  const { deps } = floor({ reconcileThrows: new Error('EBUSY') });
  const res = revokeWebhook(deps, 'alpha');
  assert.match(res.error, /no longer accepts its secret/, 'authorization IS withdrawn — say so');
  assert.match(res.error, /did not shut down cleanly/, 'what is unknown is the cleanup');
  assert.doesNotMatch(res.error, /still being served/, 'and that overstatement is gone');
});
