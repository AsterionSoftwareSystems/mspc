'use strict';
// t-609: the curated BYOK Claude picks were refreshed to the current family
// (Sonnet 5 / Opus 5). Only the VERIFIABLE Claude ids changed (god-authoritative,
// in each tool's anthropic/ prefix format); the unverifiable OpenAI/Gemini/OpenRouter/
// Copilot picks were deliberately left as-is. This pins the refresh so a revert is caught.
const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../src/shared/modelCatalog.json');

const ids = (p) => catalog.providers[p].map((m) => m.id);

for (const p of ['opencode', 'crush', 'pi']) {
  test(`t-609: ${p} lists Sonnet 5, not stale Sonnet 4.5 (anthropic/)`, () => {
    assert.ok(ids(p).includes('anthropic/claude-sonnet-5'), `${p} missing anthropic/claude-sonnet-5`);
    assert.ok(!ids(p).includes('anthropic/claude-sonnet-4-5'), `${p} still lists stale anthropic/claude-sonnet-4-5`);
  });
}
for (const p of ['crush', 'pi']) {
  test(`t-609: ${p} lists Opus 5, not stale Opus 4.1 (anthropic/)`, () => {
    assert.ok(ids(p).includes('anthropic/claude-opus-5'), `${p} missing anthropic/claude-opus-5`);
    assert.ok(!ids(p).includes('anthropic/claude-opus-4-1'), `${p} still lists stale anthropic/claude-opus-4-1`);
  });
}
// Unverifiable picks intentionally UNCHANGED (leave-as-is guard): confirm we did not
// silently touch them, so a future refresh is a conscious edit with its own primary source.
test('t-609: unverifiable picks left as-is (no accidental change)', () => {
  assert.ok(ids('opencode').includes('openai/gpt-5'), 'opencode openai/gpt-5 should be untouched (unverifiable)');
  assert.ok(ids('crush').includes('openai/o3'), 'crush openai/o3 should be untouched (unverifiable)');
  assert.ok(ids('copilot').includes('auto'), 'copilot Auto kept');
});
