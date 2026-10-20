'use strict';

/**
 * t-2045 (Jim's N4, gate on the quarantine UI): `confirmDeleteQuarantine`'s
 * `ctx.actor: 'human'` must come from a REAL, explicit click in a native
 * confirmation dialog — never asserted just because this one IPC channel's
 * handler happens to hardcode it. Before this card, `scm:quarantineConfirmDelete`
 * built `{ actor: 'human' }` unconditionally; ANY caller of that exact channel
 * (devtools, a future renderer path, a compromised script) would get the same
 * tag with no human ever having clicked anything.
 *
 * The fix moves the confirmation into main: `dialog.showMessageBox` (native, OS-
 * level, modal) is shown and awaited INSIDE the handler, before it ever builds
 * the human-actor ctx. These tests prove there is no way to reach that ctx
 * without the dialog resolving to the "Delete" button specifically — Cancel,
 * dismissal, or any other response all return `deleted:false` before the
 * backend is ever touched.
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

/** Execute the real handler body against mocked dependencies. `win` controls
 *  whether `BrowserWindow.fromWebContents` resolves to a window (exercises the
 *  `dialog.showMessageBox(win, opts)` branch) or null (the no-window branch).
 *  `dialogResponse` is the index `showMessageBox` resolves with — 0 is the
 *  "Delete" button, 1 is "Cancel", by the real handler's own button order. */
function runHandler({ repoPath = '/repo/a', id = 'q1', win = {}, dialogResponse }) {
  const showMessageBoxCalls = [];
  const loadQuarantineHandleCalls = [];
  const confirmDeleteQuarantineCalls = [];
  const BrowserWindow = { fromWebContents: () => win };
  const dialog = {
    showMessageBox: (...args) => {
      showMessageBoxCalls.push(args);
      return Promise.resolve({ response: dialogResponse });
    }
  };
  const mainT = (key) => key;
  const readConfig = () => ({ sourceControl: { mode: 'astral' } });
  const expandTilde = (s) => s;
  const join = (...parts) => parts.join('/');
  const app = { getPath: () => '/userData' };
  const backendStub = { id: 'astral-backend-stub' };
  const loadQuarantineHandle = async (opts) => { loadQuarantineHandleCalls.push(opts); return backendStub; };
  const confirmDeleteQuarantine = async (backend, rp, qid, ctx) => {
    confirmDeleteQuarantineCalls.push({ backend, repoPath: rp, id: qid, ctx });
    return { deleted: true, capturedAs: undefined };
  };
  const randomUUID = () => 'uuid-1';
  const evt = { sender: {} };

  const fn = new AsyncFunction(
    'evt', 'repoPath', 'id', 'BrowserWindow', 'dialog', 'mainT', 'readConfig', 'expandTilde', 'join', 'app',
    'loadQuarantineHandle', 'confirmDeleteQuarantine', 'randomUUID',
    BODY_SRC
  );
  return fn(evt, repoPath, id, BrowserWindow, dialog, mainT, readConfig, expandTilde, join, app, loadQuarantineHandle, confirmDeleteQuarantine, randomUUID)
    .then((result) => ({ result, showMessageBoxCalls, loadQuarantineHandleCalls, confirmDeleteQuarantineCalls }));
}

test('N4: a Cancel response (1) refuses the delete WITHOUT ever touching the backend — no actor:\'human\' ctx is ever built', async () => {
  const r = await runHandler({ dialogResponse: 1 });
  assert.deepEqual(r.result, { deleted: false, reason: 'cancelled by the user' });
  assert.equal(r.loadQuarantineHandleCalls.length, 0, 'the backend must never even be loaded on Cancel');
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
  const r = await runHandler({ repoPath: '/repo/x', id: 'q42', dialogResponse: 0 });
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1);
  const call = r.confirmDeleteQuarantineCalls[0];
  assert.equal(call.repoPath, '/repo/x');
  assert.equal(call.id, 'q42');
  assert.equal(call.ctx.actor, 'human');
  assert.equal(call.ctx.agentId, 'human');
  assert.deepEqual(r.result, { deleted: true, capturedAs: undefined });
});

test('N4: the dialog is shown and AWAITED before the backend is ever loaded — this is a real gate, not a race', async () => {
  let dialogResolvedBeforeLoad = null;
  const BrowserWindow = { fromWebContents: () => ({}) };
  let resolveDialog;
  const dialog = {
    showMessageBox: () => new Promise((resolve) => { resolveDialog = () => resolve({ response: 0 }); })
  };
  const mainT = (k) => k;
  const readConfig = () => ({ sourceControl: { mode: 'astral' } });
  const expandTilde = (s) => s;
  const join = (...p) => p.join('/');
  const app = { getPath: () => '/userData' };
  const loadQuarantineHandle = async () => { dialogResolvedBeforeLoad = true; return { id: 'astral' }; };
  const confirmDeleteQuarantine = async () => ({ deleted: true });
  const randomUUID = () => 'uuid';
  const evt = { sender: {} };

  const fn = new AsyncFunction(
    'evt', 'repoPath', 'id', 'BrowserWindow', 'dialog', 'mainT', 'readConfig', 'expandTilde', 'join', 'app',
    'loadQuarantineHandle', 'confirmDeleteQuarantine', 'randomUUID',
    BODY_SRC
  );
  const pending = fn(evt, '/repo', 'q1', BrowserWindow, dialog, mainT, readConfig, expandTilde, join, app, loadQuarantineHandle, confirmDeleteQuarantine, randomUUID);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(dialogResolvedBeforeLoad, null, 'loadQuarantineHandle must NOT run while the dialog is still open');
  resolveDialog();
  await pending;
  assert.equal(dialogResolvedBeforeLoad, true);
});

test('N4: works with no window to attach to (BrowserWindow.fromWebContents returns null) — the no-window dialog overload', async () => {
  const r = await runHandler({ win: null, dialogResponse: 0 });
  assert.equal(r.showMessageBoxCalls[0].length, 1, 'the no-window overload takes ONLY the options object, not (null, options)');
  assert.equal(r.confirmDeleteQuarantineCalls.length, 1);
});

test('N4: invalid args (bad repoPath/id) are refused before the dialog is ever shown', async () => {
  const r = await runHandler({ repoPath: '', id: 'q1', dialogResponse: 0 });
  assert.deepEqual(r.result, { deleted: false, reason: 'invalid args' });
  assert.equal(r.showMessageBoxCalls.length, 0);
});
