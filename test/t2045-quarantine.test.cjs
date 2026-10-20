'use strict';

/**
 * t-2045 (angela's K2 follow-up to t-2041): MSPC's side of ASTRAL's workspace
 * quarantine — showing what's piling up, and a human-confirmed one-off delete.
 * Agreed with Stanley (2026-10-19) as astral-specific plumbing living on
 * `AstralBackend`/`Astral`, NOT the shared `SourceControlBackend` v1 contract.
 *
 * Reached by duck-typing, because the real `astral-scm` build installed on this
 * machine does not carry these methods yet (Stanley's half is still in flight,
 * timing pending with god) — every assertion here about "not supported yet" is
 * the REAL, current behavior against the genuine package, not a guess.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { listQuarantine, confirmDeleteQuarantine, loadQuarantineHandle } = loadTs('src/main/scm/astralQuarantine.ts');

const NOT_SUPPORTED = 'this ASTRAL build does not support quarantine management yet';

function ctx(actor) {
  return { opId: 'op-1', agentId: 'agent-1', actor };
}

// ---- listQuarantine: never throws, duck-types, global (no repoPath needed) ----

test('listQuarantine(null) is empty — no backend at all', () => {
  assert.deepEqual(listQuarantine(null), []);
});

test("listQuarantine: a git backend is always empty — git has no quarantine concept", () => {
  assert.deepEqual(listQuarantine({ id: 'git' }), []);
});

test('listQuarantine: an astral backend with no `.astral` field is empty (older/incompatible shape)', () => {
  assert.deepEqual(listQuarantine({ id: 'astral' }), []);
});

test("listQuarantine: an astral backend whose `.astral` doesn't carry listQuarantine yet is empty — today's REAL state, not a guess", () => {
  assert.deepEqual(listQuarantine({ id: 'astral', astral: {} }), []);
  assert.deepEqual(listQuarantine({ id: 'astral', astral: { listQuarantine: 'not a function' } }), []);
});

test('listQuarantine: once astral.listQuarantine exists, its result is returned verbatim — no transform, no repoPath filtering here', () => {
  const entries = [
    { id: 'q1', workspaceId: 'w1', repoPath: '/repo/a', originalPath: '/repo/a/ws', path: '/store/q/q1', state: 'quarantined', createdAt: '2026-10-19T00:00:00Z', deletable: 'safe' },
    { id: 'q2', workspaceId: 'w2', repoPath: '/repo/b', originalPath: '/repo/b/ws', path: '/store/q/q2', state: 'preserved', createdAt: '2026-10-18T00:00:00Z', deletable: 'needs-capture', why: 'changed in quarantine' }
  ];
  const backend = { id: 'astral', astral: { listQuarantine: () => entries } };
  assert.equal(listQuarantine(backend), entries);
});

// ---- confirmDeleteQuarantine: the ctx.actor==='human' gate ----

test("confirmDeleteQuarantine: ctx.actor !== 'human' THROWS — never a silent no-op, this is MSPC's own defense-in-depth, independent of ASTRAL's", async () => {
  const backend = { id: 'astral', confirmDeleteQuarantine: async () => ({ deleted: true }) };
  await assert.rejects(() => confirmDeleteQuarantine(backend, '/repo', 'q1', ctx('agent')), /ctx\.actor must be "human"/);
  await assert.rejects(() => confirmDeleteQuarantine(backend, '/repo', 'q1', ctx('system')), /ctx\.actor must be "human"/);
});

test('confirmDeleteQuarantine: a null backend reports "not supported yet", never throws', async () => {
  assert.deepEqual(await confirmDeleteQuarantine(null, '/repo', 'q1', ctx('human')), { deleted: false, reason: NOT_SUPPORTED });
});

test('confirmDeleteQuarantine: a git backend reports "not supported yet" — git never has this method', async () => {
  assert.deepEqual(await confirmDeleteQuarantine({ id: 'git' }, '/repo', 'q1', ctx('human')), { deleted: false, reason: NOT_SUPPORTED });
});

test("confirmDeleteQuarantine: an astral backend that doesn't carry the method yet reports 'not supported yet' — today's REAL state", async () => {
  assert.deepEqual(await confirmDeleteQuarantine({ id: 'astral' }, '/repo', 'q1', ctx('human')), { deleted: false, reason: NOT_SUPPORTED });
});

test('confirmDeleteQuarantine: once present, is called with EXACTLY (repoPath, id, ctx) and its result is returned verbatim', async () => {
  const calls = [];
  const backend = {
    id: 'astral',
    confirmDeleteQuarantine: async (repoPath, id, c) => { calls.push([repoPath, id, c]); return { deleted: true, capturedAs: 'cp-9' }; }
  };
  const theCtx = ctx('human');
  const result = await confirmDeleteQuarantine(backend, '/repo/a', 'q1', theCtx);
  assert.deepEqual(result, { deleted: true, capturedAs: 'cp-9' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['/repo/a', 'q1', theCtx]);
});

test('confirmDeleteQuarantine: a real per-entry refusal (deleted:false + reason) from ASTRAL is passed through untouched, not swallowed', async () => {
  const backend = { id: 'astral', confirmDeleteQuarantine: async () => ({ deleted: false, reason: 'in use by a process' }) };
  assert.deepEqual(await confirmDeleteQuarantine(backend, '/repo', 'q1', ctx('human')), { deleted: false, reason: 'in use by a process' });
});

// ---- loadQuarantineHandle: against THIS machine's real environment — astral-scm
// is not linked into msp-company's node_modules, so the default module name
// genuinely doesn't resolve. Same real-unavailability this repo's other scm
// tests rely on (t2033-scm-adapter.test.cjs). ----

test('loadQuarantineHandle: astral-scm not installed in THIS repo -> null, never throws', async () => {
  const backend = await loadQuarantineHandle();
  assert.equal(backend, null);
});

// ---- Against the REAL local ASTRAL package (skipped if not built) — proves the
// exact "not supported yet" behavior holds against the genuine current build,
// not just a hand-built fake. Once Stanley's half of t-2045 lands, THIS test
// needs updating to expect real data — that's the point of it. ----

const ASTRAL_DIST = path.join(os.homedir(), 'Escritorio', 'ASTRAL', 'dist', 'index.js');
const HAS_ASTRAL = fs.existsSync(ASTRAL_DIST);
const SKIP_REASON = HAS_ASTRAL ? false : '~/Escritorio/ASTRAL/dist/index.js not found — build it first (cd ~/Escritorio/ASTRAL && npm run build)';

test('t-2045: against the REAL local astral-scm build, listQuarantine/confirmDeleteQuarantine both gracefully report "not supported yet" (today\'s real state)', { skip: SKIP_REASON }, async () => {
  const { loadAsEsm } = require('./load-ts-esm.cjs');
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-astral-store-'));
  const esm = loadAsEsm('src/main/scm/astralQuarantine.ts');
  try {
    const real = await import(esm.path);
    const backend = await real.loadQuarantineHandle({ astralModule: ASTRAL_DIST, astralStoreDir: storeDir });
    assert.ok(backend, 'the real package must still load and construct fine');
    assert.equal(backend.id, 'astral');
    assert.deepEqual(real.listQuarantine(backend), [], 'the real build does not carry listQuarantine yet');
    const result = await real.confirmDeleteQuarantine(backend, '/some/repo', 'whatever-id', ctx('human'));
    assert.deepEqual(result, { deleted: false, reason: NOT_SUPPORTED });
  } finally {
    esm.cleanup();
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});
