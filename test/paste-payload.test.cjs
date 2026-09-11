'use strict';

/**
 * `pastePayloadFor` is the single place that decides the BYTES of one automated
 * submission, and it has two callers that must not drift: the renderer's
 * submitToPty and the main process's nudgeWorker watchdog. Fixing only the
 * renderer would leave the watchdog broken for Kimi exactly when the window is
 * backgrounded — which is when the watchdog is the only path left.
 *
 * WHAT THIS TEST DOES NOT DO, DELIBERATELY: the original Enter bug was a race
 * between two clocks with ~20 ms of margin. A unit test cannot observe that race
 * and pretending otherwise would be a test that cannot fail. What is testable —
 * and what actually regressed — is the DECISION: which text comes back wrapped
 * in the bracketed-paste markers and which comes back raw.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { pastePayloadFor } = loadTs('src/shared/providerAutomation.ts');
const { AGENT_PROVIDER_PRESETS } = loadTs('src/shared/agentProvider.ts');

const START = '\x1b[200~';
const END = '\x1b[201~';

const bracketed = (s) => s.startsWith(START) && s.endsWith(END);
const unwrap = (s) => s.slice(START.length, -END.length);

test('any text containing a newline is bracketed, for every provider and for none', () => {
  const text = 'first line\nsecond line';
  for (const preset of AGENT_PROVIDER_PRESETS) {
    const out = pastePayloadFor(preset.id, text);
    assert.ok(bracketed(out), `${preset.id}: multi-line must be bracketed`);
    assert.equal(unwrap(out), text, `${preset.id}: the text between the markers must be untouched`);
  }
  const noProvider = pastePayloadFor(undefined, text);
  assert.ok(bracketed(noProvider), 'an unknown provider still brackets multi-line text');
  assert.equal(unwrap(noProvider), text);
});

test('a trailing newline alone is enough — that is the case the Enter bug was about', () => {
  assert.ok(bracketed(pastePayloadFor('claude', 'one line\n')));
  assert.ok(bracketed(pastePayloadFor(undefined, '\n')));
});

test('single-line text is RAW by default: bracketing single lines is a whitelist', () => {
  const text = 'a short single-line nudge';
  const bracketing = AGENT_PROVIDER_PRESETS
    .filter((p) => bracketed(pastePayloadFor(p.id, text)))
    .map((p) => p.id);
  // kimi-code 0.41.0 requests bracketed paste in TUI.start() and parses both
  // markers. It is the only entry established by a live check; every other
  // provider is `false` meaning NOT ESTABLISHED, not "checked and harmless".
  assert.deepEqual(bracketing, ['kimi'], 'exactly one provider brackets single lines today');
});

test('the two entries the whitelist exists for behave as documented', () => {
  const text = 'submit me';
  assert.equal(pastePayloadFor('kimi', text), `${START}${text}${END}`, 'kimi: markers, byte for byte');
  // agy prints the markers as literal text and never submits. A wrong `true`
  // here costs that provider EVERY submission — this is why the table is a
  // whitelist rather than `provider === 'kimi'`.
  assert.equal(pastePayloadFor('antigravity', text), text, 'antigravity: raw, no markers');
});

test('an unknown or missing provider falls through to raw, never to bracketed', () => {
  const text = 'no newline here';
  assert.equal(pastePayloadFor(undefined, text), text);
  assert.equal(pastePayloadFor('a-provider-that-does-not-exist', text), text);
});

test('empty text is passed through untouched', () => {
  assert.equal(pastePayloadFor('claude', ''), '');
  assert.equal(pastePayloadFor('kimi', ''), `${START}${END}`, 'kimi brackets even nothing — the whitelist is about the provider, not the content');
});
