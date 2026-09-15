'use strict';

/**
 * t-524 stage 2 (god, on Stanley's residual against Kelly's 85fa5f1): agent:forceStop
 * marks the session as "the app is stopping it" (markStopping) BEFORE any signal, so
 * its exit is never labelled 'killed: out of memory'. When the stop FAILS (survivors:
 * ok:false, no teardown), the agent lives on, and the mark must go: otherwise a real
 * OOM kill afterwards would never be labelled. PtyManager.clearStopping(id) drops it,
 * first thing on the survivors path.
 *
 * NOT PROVEN: a real OOM after a failed stop, through a live pty (the label itself is
 * t531-oom-scope's, which reads !!session.appStopping).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('behaviour (Kelly): on a real PtyManager the mark decides the OOM label, and clearStopping gives it back', () => {
  const { PtyManager } = loadTs('src/main/pty.ts');
  const O = loadTs('src/main/oomScope.ts');
  const mgr = new PtyManager();
  const session = { appStopping: false };
  mgr['sessions'].set('a', session);
  const recent = { killedRecently: () => true };
  mgr.markStopping('a');
  assert.equal(session.appStopping, true);
  assert.equal(O.isOomExit(9, !!session.appStopping, recent), false, 'the app stopping it is never out of memory');
  mgr.clearStopping('a');
  assert.equal(session.appStopping, false);
  assert.equal(O.isOomExit(9, !!session.appStopping, recent), true, 'a real OOM after a failed stop is labelled again');
  assert.doesNotThrow(() => mgr.clearStopping('nobody'));
});

test('PtyManager.clearStopping drops the mark that markStopping set', () => {
  const pty = code('src/main/pty.ts');
  assert.match(pty, /clearStopping\(id: string\): void \{\s*const s = this\.sessions\.get\(id\);\s*if \(s\) s\.appStopping = false;\s*\}/);
});

test('a FAILED forced stop clears the mark first thing on its survivors path; a verified one never does', () => {
  const idx = code('src/main/index.ts');
  // t-624b: the stop moved verbatim into forceStopPty (god's UNSTICK restart calls it too); the IPC handler is a wrapper after it.
  const i = idx.indexOf('async function forceStopPty(');
  const body = idx.slice(i, idx.indexOf('function agentStuckSignals(', i));
  assert.match(body, /if \(res\.survivors\.length\) \{\s*ptyManager\.clearStopping\(id\);\s*return \{ ok: false,/);
  assert.equal(body.split('clearStopping(').length - 1, 1, 'only on the survivors path');
  assert.ok(body.indexOf('markStopping(id)') < body.indexOf('clearStopping(id)'), 'marked before, cleared after');
});
