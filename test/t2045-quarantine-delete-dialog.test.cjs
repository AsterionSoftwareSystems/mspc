'use strict';

/**
 * t-2045 (Jim's N4, gate on the quarantine UI, + his F1 re-pass): `confirmDeleteQuarantine`'s
 * `ctx.actor: 'human'` must come from a REAL, explicit click in a native
 * confirmation dialog — never asserted just because this one IPC channel's
 * handler happens to hardcode it. Before this card, `scm:quarantineConfirmDelete`
 * built `{ actor: 'human' }` unconditionally; ANY caller of that exact channel
 * (devtools, a future renderer path, a compromised script) would get the same
 * tag with no human ever having clicked anything.
 *
 * N4's fix moves the confirmation into main: `dialog.showMessageBox` (native, OS-
 * level, modal) is shown and awaited INSIDE the handler, before it ever builds
 * the human-actor ctx. Jim's F1 re-pass found the dialog's text was still FIXED
 * regardless of which entry — a non-UI caller (N4's own threat model) could
 * request id B while a human believes they're confirming A; no WORK is lost
 * either way (ASTRAL captures before deleting), but the human's intent would be
 * bound to the wrong entry. The fix: resolve `id` against the real listing FIRST
 * and name the actual entry (its original path, quarantine path, creation date)
 * in the dialog; an entry already provably un-deletable (`deletable:'no'`) never
 * reaches the dialog at all — there is nothing to honestly confirm about it.
 *
 * index.ts cannot be `require`d outside Electron, so (t-562j's pattern, reused
 * again) the handler's BODY is extracted and run via an AsyncFunction against
 * mocked free variables. Unlike the other sliceGuard tests in this repo, the
 * anchor here can't be the function's own signature line — it carries TypeScript
 * parameter/return-type annotations invalid as plain JS — so this slices from
 * the signature's own `=> {` instead, same brace-balance technique applied to
 * a different starting point.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

/** The CONTENT between the handler arrow function's own braces (not including
 *  them) — brace-balanced from the `{` right after its `=>`, since the
 *  signature itself (`async (evt, repoPath: unknown, id: unknown): Promise<...>`)
 *  is TypeScript, not valid as a plain-JS function body on its own. */
function sliceHandlerBody(src) {
  const anchor = "ipcMain.handle('scm:quarantineConfirmDelete',";
  const handlerAt = src.indexOf(anchor);
  assert.ok(handlerAt >= 0, 'the t-2045 quarantineConfirmDelete handler must exist in index.ts');
  const arrowAt = src.indexOf('=>', handlerAt);
  assert.ok(arrowAt >= 0);
  const bodyStart = src.indexOf('{', arrowAt);
  assert.ok(bodyStart >= 0);
  let depth = 0;
  for (let j = bodyStart; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(bodyStart + 1, j);
  }
  throw new Error('unbalanced t-2045 quarantineConfirmDelete handler body');
}

const BODY_SRC = sliceHandlerBody(SRC);
const DEFAULT_ENTRY = {
  id: 'q1', workspaceId: 'w1', repoPath: '/repo/a', originalPath: '/repo/a/ws',
  path: '/store/q/q1', state: 'quarantined', createdAt: '2026-10-19T00:00:00Z', deletable: 'safe'
};

/** Execute the real handler body against mocked dependencies.
 *  - `win`: what `BrowserWindow.fromWebContents` resolves to (a window object, or
 *    null for the no-window overload).
 *  - `dialogResponse`: the index `showMessageBox` resolves with — 0 is "Delete",
 *    1 is "Cancel", by the real handler's own button order. `undefined` if the
 *    dialog is never expected to be shown at all.
 *  - `entries`: what `listQuarantine(backend)` returns — defaults to one entry
 *    matching `id`/`repoPath`. Pass `[]` to simulate "no such entry".
 *  - `asyncList` (Jim's F2): when true, `listQuarantine` returns a PROMISE of
 *    `entries` instead of `entries` directly — the real committed ASTRAL shape
 *    (stanley/2045-quarantine @ b39175f is async, under its own store lock),
 *    not the synchronous one Stanley's own earlier description assumed. The
 *    handler MUST await this or `.find()` throws a TypeError and the whole
 *    delete path dies (fail-closed, but silently).
 *  - `confirmThrows` (Kelly's N-M1): when set, `confirmDeleteQuarantine` REJECTS
 *    with this instead of resolving — simulates the real adapter throwing
 *    (NOT_FOUND/ENOENT on a repoPath/id mismatch) so a test can confirm the
 *    handler converts it to `deleted:false`, never lets it reject the IPC call. */
function runHandler({ repoPath = '/repo/a', id = 'q1', win = {}, dialogResponse, entries = [DEFAULT_ENTRY], asyncList = false, confirmThrows }) {
  const showMessageBoxCalls = [];
  const loadQuarantineHandleCalls = [];
  const listQuarantineCalls = [];
  const confirmDeleteQuarantineCalls = [];
  const randomUUIDCalls = [];
  const BrowserWindow = { fromWebContents: () => win };
  const dialog = {
    showMessageBox: (...args) => {
      showMessageBoxCalls.push(args);
      return Promise.resolve({ response: dialogResponse });
    }
  };
  const mainT = (key, vars) => (vars ? `${key}(${JSON.stringify(vars)})` : key);
  const readConfig = () => ({ sourceControl: { mode: 'astral' } });
  const expandTilde = (s) => s;
  const join = (...parts) => parts.join('/');
  const app = { getPath: () => '/userData' };
  const backendStub = { id: 'astral-backend-stub' };
  const loadQuarantineHandle = async (opts) => { loadQuarantineHandleCalls.push(opts); return backendStub; };
  const listQuarantine = (backend) => {
    listQuarantineCalls.push(backend);
    return asyncList ? Promise.resolve(entries) : entries;
  };
  const confirmDeleteQuarantine = async (backend, rp, qid, ctx) => {
    confirmDeleteQuarantineCalls.push({ backend, repoPath: rp, id: qid, ctx });
    if (confirmThrows) throw confirmThrows;
    return { deleted: true, capturedAs: undefined };
  };
  // Kelly's N-M2 (optional): a DISTINCT id per call, so a test can tell a real
  // randomUUID() call from a mutant that hardcoded a fixed opId string.
  const randomUUID = () => { const v = `uuid-${randomUUIDCalls.length + 1}`; randomUUIDCalls.push(v); return v; };
  const evt = { sender: {} };

  const fn = new AsyncFunction(
    'evt', 'repoPath', 'id', 'BrowserWindow', 'dialog', 'mainT', 'readConfig', 'expandTilde', 'join', 'app',
    'loadQuarantineHandle', 'listQuarantine', 'confirmDeleteQuarantine', 'randomUUID',
    BODY_SRC
  );
  return fn(evt, repoPath, id, BrowserWindow, dialog, mainT, readConfig, expandTilde, join, app, loadQuarantineHandle, listQuarantine, confirmDeleteQuarantine, randomUUID)
    .then((result) => ({ result, showMessageBoxCalls, loadQuarantineHandleCalls, listQuarantineCalls, confirmDeleteQuarantineCalls, randomUUIDCalls }));
}

test('N4: a Cancel response (1) refuses the delete WITHOUT ever touching confirmDeleteQuarantine — no actor:\'human\' ctx is ever built', async () => {
  const r = await runHandler({ dialogResponse: 1 });
  assert.deepEqual(r.result, { deleted: false, reason: 'cancelled by the user' });
  assert.equal(r.confirmDeleteQuarantineCalls.length, 0);
});

test('N4: any non-Delete response (dismissed, a 3rd button, etc.) is treated the same as Cancel', async () => {
  for (const response of [1, 2, 99, -1]) {
    const r = await runHandler({ dialogResponse: response });
    assert.equal(r.result.deleted, false, `response ${response} must refuse`);
    assert.equal(r.confirmDeleteQuarantineCalls.length, 0);
  }
});

test('N4: ONLY response 0 ("Delete", the real button index) ever reaches confirmDeleteQuarantine, and ONLY then with ctx.actor:\'human\'', async () => {
  const entry = { ...DEFAULT_ENTRY, id: 'q42', repoPath: '/repo/x', originalPath: '/repo/x/ws' };
  const r = await runHandler({ repoPath: '/repo/x', id: 'q42', dialogResponse: 0, entries: [entry] });
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1);
  const call = r.confirmDeleteQuarantineCalls[0];
  assert.equal(call.repoPath, '/repo/x');
  assert.equal(call.id, 'q42');
  assert.equal(call.ctx.actor, 'human');
  assert.equal(call.ctx.agentId, 'human');
  assert.deepEqual(r.result, { deleted: true, capturedAs: undefined });
});

test('N4: works with no window to attach to (BrowserWindow.fromWebContents returns null) — the no-window dialog overload', async () => {
  const r = await runHandler({ win: null, dialogResponse: 0 });
  assert.equal(r.showMessageBoxCalls[0].length, 1, 'the no-window overload takes ONLY the options object, not (null, options)');
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1);
});

test('N4: invalid args (bad repoPath/id) are refused before the backend is ever touched', async () => {
  const r = await runHandler({ repoPath: '', id: 'q1', dialogResponse: 0 });
  assert.deepEqual(r.result, { deleted: false, reason: 'invalid args' });
  assert.equal(r.loadQuarantineHandleCalls.length, 0);
  assert.equal(r.showMessageBoxCalls.length, 0);
});

// ---- F1 (Jim's N4 re-pass): the dialog must name the REAL entry it's about to
// delete, resolved from the real listing — never fixed text regardless of id. ----

test("F1: the dialog's detail names the resolved entry's originalPath, quarantine path and creation date", async () => {
  const entry = { ...DEFAULT_ENTRY, originalPath: '/repo/a/original-ws', path: '/store/q/the-real-path', createdAt: '2026-10-18T12:00:00Z' };
  const r = await runHandler({ dialogResponse: 1, entries: [entry] }); // Cancel is enough to inspect the shown dialog
  assert.equal(r.showMessageBoxCalls.length, 1);
  const opts = r.showMessageBoxCalls[0][r.showMessageBoxCalls[0].length - 1];
  assert.match(opts.detail, /\/repo\/a\/original-ws/, 'originalPath must be in the dialog');
  assert.match(opts.detail, /\/store\/q\/the-real-path/, 'the quarantine path must be in the dialog');
  assert.match(opts.detail, /2026-10-18T12:00:00Z/, 'the creation date must be in the dialog');
});

test("F1: the dialog's detail includes a 'needs-capture' entry's `why`, shown AS-IS (Stanley's note)", async () => {
  const entry = { ...DEFAULT_ENTRY, deletable: 'needs-capture', why: 'changed while in quarantine' };
  const r = await runHandler({ dialogResponse: 1, entries: [entry] });
  const opts = r.showMessageBoxCalls[0][r.showMessageBoxCalls[0].length - 1];
  assert.match(opts.detail, /changed while in quarantine/, 'the raw why must appear verbatim, not re-worded');
});

test("F1: an entry that doesn't exist is refused WITHOUT ever showing a dialog or touching confirmDeleteQuarantine", async () => {
  const r = await runHandler({ id: 'does-not-exist', dialogResponse: 0, entries: [] });
  assert.deepEqual(r.result, { deleted: false, reason: 'no such quarantine entry' });
  assert.equal(r.showMessageBoxCalls.length, 0);
  assert.equal(r.confirmDeleteQuarantineCalls.length, 0);
});

test("F1: deletable:'no' is refused with the entry's own `why`, WITHOUT ever showing a dialog — asking \"are you sure\" about a refusal is dishonest", async () => {
  const entry = { ...DEFAULT_ENTRY, deletable: 'no', why: 'in use by a process' };
  const r = await runHandler({ dialogResponse: 0, entries: [entry] });
  assert.deepEqual(r.result, { deleted: false, reason: 'in use by a process' });
  assert.equal(r.showMessageBoxCalls.length, 0);
  assert.equal(r.confirmDeleteQuarantineCalls.length, 0);
});

test("F1: deletable:'no' with no `why` at all still refuses, with a sane fallback reason — never a crash on a missing field", async () => {
  const entry = { ...DEFAULT_ENTRY, deletable: 'no', why: undefined };
  const r = await runHandler({ dialogResponse: 0, entries: [entry] });
  assert.equal(r.result.deleted, false);
  assert.ok(r.result.reason, 'some reason must still be given');
  assert.equal(r.showMessageBoxCalls.length, 0);
});

test('F1: the backend is loaded, and the entry resolved, BEFORE the dialog is shown — this is a real gate, not a race', async () => {
  let listedBeforeDialog = null;
  const BrowserWindow = { fromWebContents: () => ({}) };
  let resolveDialog;
  const dialog = {
    showMessageBox: () => { listedBeforeDialog = true; return new Promise((resolve) => { resolveDialog = () => resolve({ response: 0 }); }); }
  };
  const mainT = (k) => k;
  const readConfig = () => ({ sourceControl: { mode: 'astral' } });
  const expandTilde = (s) => s;
  const join = (...p) => p.join('/');
  const app = { getPath: () => '/userData' };
  const loadQuarantineHandle = async () => ({ id: 'astral' });
  const listQuarantine = () => { assert.equal(listedBeforeDialog, null, 'the entry must be resolved BEFORE the dialog opens'); return [DEFAULT_ENTRY]; };
  const confirmDeleteQuarantine = async () => ({ deleted: true });
  const randomUUID = () => 'uuid';
  const evt = { sender: {} };

  const fn = new AsyncFunction(
    'evt', 'repoPath', 'id', 'BrowserWindow', 'dialog', 'mainT', 'readConfig', 'expandTilde', 'join', 'app',
    'loadQuarantineHandle', 'listQuarantine', 'confirmDeleteQuarantine', 'randomUUID',
    BODY_SRC
  );
  const pending = fn(evt, '/repo/a', 'q1', BrowserWindow, dialog, mainT, readConfig, expandTilde, join, app, loadQuarantineHandle, listQuarantine, confirmDeleteQuarantine, randomUUID);
  await new Promise((r) => setTimeout(r, 10));
  resolveDialog();
  const result = await pending;
  assert.equal(result.deleted, true);
});

// ---- F2 (Jim's re-pass of F1): the REAL committed ASTRAL build returns a
// PROMISE from listQuarantine(), under its own store lock — not the plain array
// Stanley's earlier description assumed. The handler must await it; `.find()`
// on a bare Promise throws, and the whole delete path dies silently (fail-
// closed, but dead) otherwise. ----

test('F2: works identically when listQuarantine(backend) returns a Promise of the entries, not the entries directly', async () => {
  const entry = { ...DEFAULT_ENTRY, originalPath: '/repo/a/async-ws' };
  const r = await runHandler({ dialogResponse: 0, entries: [entry], asyncList: true });
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1, 'the real entry must still resolve and reach the backend, not throw on an un-awaited Promise');
  assert.deepEqual(r.result, { deleted: true, capturedAs: undefined });
});

test("F2: the dialog still names the real entry's originalPath even when listQuarantine is async", async () => {
  const entry = { ...DEFAULT_ENTRY, originalPath: '/repo/a/async-named-ws' };
  const r = await runHandler({ dialogResponse: 1, entries: [entry], asyncList: true });
  const opts = r.showMessageBoxCalls[0][r.showMessageBoxCalls[0].length - 1];
  assert.match(opts.detail, /\/repo\/a\/async-named-ws/);
});

// ---- Kelly's gate on 661a9c0ad: K-M1 (must-fix, a real gap in F1's OWN coverage),
// N-M1 (recommended, a real correctness bug), N-M2 (optional). ----

test("K-M1 (D3 survived): with a TWO-entry list, the dialog names the SECOND entry (the one actually requested), never entries[0] by position", async () => {
  const first = { ...DEFAULT_ENTRY, id: 'q1', originalPath: '/repo/a/first-ws', path: '/store/q/first', createdAt: '2020-01-01T00:00:00Z' };
  const second = { ...DEFAULT_ENTRY, id: 'q2', originalPath: '/repo/a/second-ws', path: '/store/q/second', createdAt: '2021-02-02T00:00:00Z' };
  const r = await runHandler({ id: 'q2', dialogResponse: 1, entries: [first, second] });
  assert.equal(r.showMessageBoxCalls.length, 1);
  const opts = r.showMessageBoxCalls[0][r.showMessageBoxCalls[0].length - 1];
  assert.match(opts.detail, /\/repo\/a\/second-ws/, 'must name the REQUESTED entry (q2), not the first one in the list');
  assert.doesNotMatch(opts.detail, /\/repo\/a\/first-ws/, 'must NOT name the unrelated first entry');
});

test('K-M1: with a two-entry list, confirming actually deletes the SECOND entry (q2) — its id AND its repoPath, never the first (q1) by position', async () => {
  const first = { ...DEFAULT_ENTRY, id: 'q1', repoPath: '/repo/a' };
  const second = { ...DEFAULT_ENTRY, id: 'q2', repoPath: '/repo/b' };
  const r = await runHandler({ id: 'q2', dialogResponse: 0, entries: [first, second] });
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1);
  assert.equal(r.confirmDeleteQuarantineCalls[0].id, 'q2');
  assert.equal(r.confirmDeleteQuarantineCalls[0].repoPath, '/repo/b', "entries[0]'s repoPath ('/repo/a') must never leak into q2's delete call");
});

test("N-M1: the real delete call uses the RESOLVED entry's own repoPath, never the renderer-supplied argument — they can legitimately differ", async () => {
  const entry = { ...DEFAULT_ENTRY, id: 'q1', repoPath: '/repo/authoritative' };
  const r = await runHandler({ repoPath: '/repo/stale-or-wrong', id: 'q1', dialogResponse: 0, entries: [entry] });
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1);
  assert.equal(r.confirmDeleteQuarantineCalls[0].repoPath, '/repo/authoritative', "must use entry.repoPath, not the renderer's repoPath argument");
});

test('N-M1: a real adapter throw (e.g. NOT_FOUND/ENOENT on a mismatch) is caught and converted to deleted:false — it must never reject this IPC handler', async () => {
  const r = await runHandler({ dialogResponse: 0, confirmThrows: new Error('ENOENT: no such file or directory') });
  assert.equal(r.result.deleted, false);
  assert.match(r.result.reason, /ENOENT/, 'the real failure reason must still be visible, not swallowed into something generic');
});

test('N-M1: a thrown non-Error value is still converted to a string reason, never left to reject', async () => {
  const r = await runHandler({ dialogResponse: 0, confirmThrows: 'a plain string rejection' });
  assert.deepEqual(r.result, { deleted: false, reason: 'a plain string rejection' });
});

test('N-M2 (optional): a fresh randomUUID() is actually called for ctx.opId on every confirm — never a fixed, hardcoded opId', async () => {
  // Two calls through the SAME mock scope (a shared randomUUID counter), unlike
  // runHandler() above — each of ITS calls gets its own fresh counter, so two
  // separate runHandler() calls can never tell "always uuid-1" apart from a
  // genuinely incrementing one. This needs one shared environment, called twice.
  const randomUUIDCalls = [];
  const confirmDeleteQuarantineCalls = [];
  const BrowserWindow = { fromWebContents: () => ({}) };
  const dialog = { showMessageBox: () => Promise.resolve({ response: 0 }) };
  const mainT = (k) => k;
  const readConfig = () => ({ sourceControl: { mode: 'astral' } });
  const expandTilde = (s) => s;
  const join = (...p) => p.join('/');
  const app = { getPath: () => '/userData' };
  const loadQuarantineHandle = async () => ({ id: 'astral-backend-stub' });
  const listQuarantine = () => [DEFAULT_ENTRY];
  const confirmDeleteQuarantine = async (backend, rp, qid, ctx) => { confirmDeleteQuarantineCalls.push({ ctx }); return { deleted: true }; };
  const randomUUID = () => { const v = `uuid-${randomUUIDCalls.length + 1}`; randomUUIDCalls.push(v); return v; };
  const fn = new AsyncFunction(
    'evt', 'repoPath', 'id', 'BrowserWindow', 'dialog', 'mainT', 'readConfig', 'expandTilde', 'join', 'app',
    'loadQuarantineHandle', 'listQuarantine', 'confirmDeleteQuarantine', 'randomUUID',
    BODY_SRC
  );
  await fn({ sender: {} }, '/repo/a', 'q1', BrowserWindow, dialog, mainT, readConfig, expandTilde, join, app, loadQuarantineHandle, listQuarantine, confirmDeleteQuarantine, randomUUID);
  await fn({ sender: {} }, '/repo/a', 'q1', BrowserWindow, dialog, mainT, readConfig, expandTilde, join, app, loadQuarantineHandle, listQuarantine, confirmDeleteQuarantine, randomUUID);

  assert.equal(randomUUIDCalls.length, 2, 'randomUUID must be called exactly once per confirm, twice for two confirms');
  assert.equal(confirmDeleteQuarantineCalls.length, 2);
  assert.notEqual(confirmDeleteQuarantineCalls[0].ctx.opId, confirmDeleteQuarantineCalls[1].ctx.opId, 'two separate confirms must get two DIFFERENT opIds — a fixed opId would let per-opId idempotency hand back a stale result');
  assert.equal(confirmDeleteQuarantineCalls[0].ctx.opId, randomUUIDCalls[0], 'ctx.opId must actually BE what randomUUID() returned, not a different literal');
  assert.equal(confirmDeleteQuarantineCalls[1].ctx.opId, randomUUIDCalls[1]);
});
