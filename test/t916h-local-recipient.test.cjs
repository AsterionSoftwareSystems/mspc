'use strict';

/**
 * t-916 2g (Ryan's H2) — the alias that made every delivered message vanish.
 *
 * Measured by Ryan on a real floor: `michael@<team>` was delivered to the literal id `michael`,
 * which is not an agent anywhere — the orchestrator seat's id is the god id and "Michael" is only
 * its display name. The send ACKed, `delivered` came back empty, and two undeliverable notices were
 * produced. The sender was told it worked and nobody received it, which is the worse of the two
 * failure modes because nothing looks wrong.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { resolveLocalRecipient } = loadTs('src/main/teamlink/localRecipient.ts');

const FLOOR = {
  agents: { 'god-1': {}, 'oscar-mtwysxdo': {}, 'kelly-mtyi68ku': {}, 'oscar-old': { archived: true } },
  godId: 'god-1',
  godName: 'Michael'
};

test('t916h (1) THE BUG: the reserved `michael` resolves to the real orchestrator id', () => {
  assert.deepEqual(resolveLocalRecipient('michael', FLOOR), { ok: true, id: 'god-1' });
});

test('t916h (2) it is case-insensitive — people type what they see', () => {
  assert.deepEqual(resolveLocalRecipient('Michael', FLOOR), { ok: true, id: 'god-1' });
  assert.deepEqual(resolveLocalRecipient('MICHAEL', FLOOR), { ok: true, id: 'god-1' });
});

test('t916h (3) a RENAMED orchestrator answers to its new name too', () => {
  const renamed = { ...FLOOR, godName: 'Dwight' };
  assert.deepEqual(resolveLocalRecipient('dwight', renamed), { ok: true, id: 'god-1' });
});

test('t916h (4) ...and still answers to the reserved `michael`, because the ADDRESS FORM uses it', () => {
  // The peer card prints `michael@<team_id>` and the core regex recognises that namespace, so the
  // reserved word must keep working however the seat was renamed.
  const renamed = { ...FLOOR, godName: 'Dwight' };
  assert.deepEqual(resolveLocalRecipient('michael', renamed), { ok: true, id: 'god-1' });
});

test('t916h (5) an exact live id wins and is never redirected', () => {
  assert.deepEqual(resolveLocalRecipient('oscar-mtwysxdo', FLOOR), { ok: true, id: 'oscar-mtwysxdo' });
});

test('t916h (6) a bare name resolves when exactly one LIVE agent answers to it', () => {
  assert.deepEqual(resolveLocalRecipient('kelly', FLOOR), { ok: true, id: 'kelly-mtyi68ku' });
});

test('t916h (7) an ARCHIVED agent is never the answer — that loses the message silently', () => {
  const onlyArchived = { ...FLOOR, agents: { 'god-1': {}, 'ryan-old': { archived: true } } };
  const out = resolveLocalRecipient('ryan', onlyArchived);
  assert.equal(out.ok, false);
  assert.match(out.reason, /no agent "ryan"/);
});

test('t916h (8) an ambiguous bare name is REFUSED, not guessed', () => {
  // No human is watching this path, so a guess that lands on the wrong seat is unrecoverable.
  const twins = { ...FLOOR, agents: { 'god-1': {}, 'oscar-aaa': {}, 'oscar-bbb': {} } };
  const out = resolveLocalRecipient('oscar', twins);
  assert.equal(out.ok, false);
  assert.match(out.reason, /more than one agent/);
});

test('t916h (9) an unknown agent refuses with a reason that names it', () => {
  const out = resolveLocalRecipient('nobody', FLOOR);
  assert.equal(out.ok, false);
  assert.match(out.reason, /no agent "nobody" on that floor/);
});

test('t916h (10) an empty token refuses rather than resolving to anything', () => {
  assert.equal(resolveLocalRecipient('', FLOOR).ok, false);
  assert.equal(resolveLocalRecipient('   ', FLOOR).ok, false);
});

test('t916h (11) a floor with no orchestrator says so instead of inventing one', () => {
  const headless = { agents: { 'oscar-x': {} }, godId: '', godName: 'Michael' };
  const out = resolveLocalRecipient('michael', headless);
  assert.equal(out.ok, false);
  assert.match(out.reason, /no orchestrator/);
});

test('t916h (12) an archived EXACT id is not delivered to either', () => {
  const out = resolveLocalRecipient('oscar-old', FLOOR);
  assert.equal(out.ok, false, 'an archived inbox is one nobody is reading');
});
