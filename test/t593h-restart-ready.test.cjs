'use strict';

/**
 * t-593h (option B of t-593f): after a config-error restart, fork #58's god had
 * '/remote-control' typed but unsubmitted: the restarted claude absorbed its Enter.
 * The renderer called a terminal ready at the new process's first frame (plus a
 * 400 ms settle), and a restarted claude, a resumed god loading its session, prints
 * that frame long before it takes keystrokes. Now pty.ts counts each process
 * `generation` (0 at the first spawn, +1 per restart), and a RESTARTED claude is
 * typed into only once its input box is readable on screen. The wait is bounded and
 * never outlives the caller's deadline.
 *
 * providerAutomation's gate is tested for real; the wiring is pinned against the
 * source. What this does NOT prove: fork #58's own event log, which isn't on disk
 * anywhere this suite can read. The root cause is Jim's t-593f diagnosis (43bc077).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { restartedPromptGate, RESTARTED_PROMPT_WAIT_MS } = loadTs('src/shared/providerAutomation.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const base = { provider: 'claude', generation: 1, boxReadable: false, frameReadyAt: 1000, now: 1500, deadline: 31_000 };

test('t593h: a FIRST spawn, and every other provider, go exactly as before (no new wait)', () => {
  assert.equal(restartedPromptGate({ ...base, generation: 0 }), 'go', 'first spawn');
  assert.equal(restartedPromptGate({ ...base, generation: undefined }), 'go', 'an older main without generation');
  for (const provider of ['codex', 'kimi', 'gemini', 'antigravity']) assert.equal(restartedPromptGate({ ...base, provider }), 'go', provider);
});

test('t593h: a RESTARTED claude whose input box is not readable yet waits; a readable box goes', () => {
  assert.equal(restartedPromptGate(base), 'wait');
  assert.equal(restartedPromptGate({ ...base, generation: 3 }), 'wait');
  assert.equal(restartedPromptGate({ ...base, boxReadable: true }), 'go');
});

test('t593h: bounded — past RESTARTED_PROMPT_WAIT_MS after the first frame it goes ahead as before', () => {
  assert.equal(RESTARTED_PROMPT_WAIT_MS, 20_000);
  assert.equal(restartedPromptGate({ ...base, now: base.frameReadyAt + RESTARTED_PROMPT_WAIT_MS - 1 }), 'wait');
  assert.equal(restartedPromptGate({ ...base, now: base.frameReadyAt + RESTARTED_PROMPT_WAIT_MS }), 'go');
});

test("t593h: never runs into the caller's deadline (a ready-timeout throw would drop god's one-shot boot prompts)", () => {
  // A first frame 6 s before the deadline: inside the 20 s bound, so only the deadline guard decides.
  const late = { ...base, frameReadyAt: base.deadline - 6_000 };
  assert.equal(restartedPromptGate({ ...late, now: base.deadline - 251 }), 'wait');
  assert.equal(restartedPromptGate({ ...late, now: base.deadline - 250 }), 'go');
});

test('t593h: pty.ts counts generations — 0 at spawn, +1 per restart — and list() exposes it; the preload types it', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /\n  generation: number;\n/);
  assert.match(pty, /lastOutputAt: Date\.now\(\),\n\s+hasOutput: false,\n\s+generation: 0,/);
  const a = pty.indexOf('restart: () => {');
  assert.ok(a !== -1);
  assert.match(pty.slice(a, pty.indexOf('\n      },', a)), /session\.hasOutput = false;[\s\S]*session\.generation\+\+;/);
  // t-2109 appended `shellScript` to the same row and the same literal; generation keeps its place.
  assert.match(pty, /hasOutput: boolean; generation: number; shellScript: boolean \}> \{/);
  assert.match(pty, /hasOutput: s\.hasOutput,\n\s+generation: s\.generation,\n\s+shellScript: s\.shellScript/);
  // t-2109 added `shellScript?: boolean` after it, so generation is no longer the LAST field —
  // it is still typed, still optional, still inside the listPtys signature, which is what this pins.
  assert.match(src('src/preload/index.ts'), /hasOutput: boolean;\n[^\n]*\n\s+generation\?: number;\n[\s\S]{0,400}?\}>> =>\n\s+ipcRenderer\.invoke\('pty:list'\)/);
});

test("t593h: waitForTerminalReady consults the gate with the screen's input box, after the first-frame rule", () => {
  const u = src('src/renderer/src/hooks/useHive.ts');
  assert.match(u, /\n  restartedPromptGate,\n/);
  const a = u.indexOf('async function waitForTerminalReady(');
  const body = u.slice(a, u.indexOf('\n}\n', a));
  // t-2109 added the 4th argument (pty.shellScript); the first-frame rule still gates the gate.
  assert.match(body, /if \(terminalReadyToReceive\(pty\.hasOutput, Date\.now\(\) - started, provider, pty\.shellScript\)\) \{[\s\S]*restartedPromptGate\(\{/);
  assert.match(body, /provider, generation: pty\.generation, boxReadable: terminalPromptBlock\(ptyId\) !== null,\n\s+frameReadyAt, now, deadline: started \+ timeoutMs/);
  assert.match(body, /if \(gate === 'go'\) \{\n\s+readyPids\.set\(ptyId, pty\.pid\);\n\s+return;/);
});
