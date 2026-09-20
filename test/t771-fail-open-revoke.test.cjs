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
  assert.match(res.error, /still being served/);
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
  assert.match(main, /ipcMain\.handle\('webhooks:delete', \(_evt, arg: unknown\) => revokeWebhook\(\{/);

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
