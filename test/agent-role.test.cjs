'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  isDurableRole,
  preferredAgentRole,
  roleForHiveSpawn
} = loadTs('src/shared/agentRole.ts');

test('status captions are not durable roles', () => {
  for (const text of ['on standby', 'standby', 'idle', 'awaiting', 'a fresh harness', 'reconnecting…', '']) {
    assert.equal(isDurableRole(text), false, text);
  }
  assert.equal(isDurableRole('Head of Marketing — owns marketing-control-room'), true);
});

test('preferredAgentRole keeps a hire role over standby', () => {
  const hire = 'Head of Marketing — owns marketing-control-room and coordinates structured marketing work across the portfolio.';
  assert.equal(preferredAgentRole('on standby', hire), hire);
  assert.equal(preferredAgentRole(hire, 'on standby'), hire);
  // t-620 S3: when NEITHER side is durable, a status caption (however live) is
  // never persisted as the role — that is exactly the bug class this task
  // fixes ("a fresh harness" surviving forever). Falls to the generic fallback
  // instead of letting 'on standby' through just because it was non-empty.
  assert.equal(preferredAgentRole('on standby', 'idle', true), 'orchestrator (god)');
  assert.equal(preferredAgentRole(undefined, undefined, true), 'orchestrator (god)');
  assert.equal(preferredAgentRole('on standby', 'idle'), '');
});

test('roleForHiveSpawn omits a transient roster caption', () => {
  assert.equal(roleForHiveSpawn({ description: 'on standby' }), undefined);
  assert.equal(
    roleForHiveSpawn({ description: 'SRT product steward — owns marketing execution' }),
    'SRT product steward — owns marketing execution'
  );
  assert.equal(
    roleForHiveSpawn({ description: 'on standby', isGod: true }),
    'orchestrator (god)'
  );
});
