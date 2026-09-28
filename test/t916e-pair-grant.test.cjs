'use strict';

/**
 * t-916 — pairing IS the permission.
 *
 * MEASURED on the shipped build: two machines paired and then could not exchange anything, because
 * `peerComm` and friends default to false and nothing in the pairing flow says so. The operator got
 * "discarded, no destination inbox" six times and their agent concluded the product could not
 * message another team at all. A second, invisible gesture that silently cancels a deliberate
 * two-sided one is not a safety feature.
 *
 * These cases pin what a pairing grants, what it must NEVER touch, and that the upgrade path runs
 * once rather than re-imposing itself over a later opt-out.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { grantOnPair, grantOnUpgrade } = loadTs('src/main/teamlink/pairGrant.ts');

const OFF = { peerComm: false, remoteTaskOut: false, remoteTaskIn: false, emergencyStop: false };
const ON = { peerComm: true, remoteTaskOut: true, remoteTaskIn: true, emergencyStop: false };

test('t916e (1) pairing from the shipped defaults turns the talking switches on', () => {
  const patch = grantOnPair(OFF, false);
  assert.equal(patch.config.peerComm, true);
  assert.equal(patch.config.remoteTaskOut, true);
  assert.equal(patch.config.remoteTaskIn, true);
  assert.equal(patch.peerConsent, true, 'and this peer may be coordinated');
});

test('t916e (2) EMERGENCY STOP is never touched — a pairing is not an argument against it', () => {
  // The one switch that exists to override every other must not be undone by a routine gesture.
  for (const current of [OFF, ON, { ...OFF, emergencyStop: true }]) {
    assert.equal('emergencyStop' in grantOnPair(current, false).config, false);
  }
});

test('t916e (3) an operator who already turned everything on sees NO write at all', () => {
  const patch = grantOnPair(ON, true);
  assert.deepEqual(patch.config, {}, 'nothing to change means nothing is written');
  assert.equal(patch.peerConsent, false);
  assert.deepEqual(patch.granted, []);
});

test('t916e (4) a partially-on machine only gains what it was missing', () => {
  const patch = grantOnPair({ ...OFF, peerComm: true }, true);
  assert.deepEqual(patch.config, { remoteTaskOut: true, remoteTaskIn: true });
  assert.deepEqual(patch.granted, ['remoteTaskOut', 'remoteTaskIn'],
    'the notice must name what actually changed, not the whole list');
});

test('t916e (5) a peer that already has consent is not re-granted', () => {
  assert.equal(grantOnPair(OFF, true).peerConsent, false);
  assert.equal(grantOnPair(OFF, true).granted.includes('orchestrationConsent'), false);
});

test('t916e (6) `granted` is exactly what changed — it is what the operator will be told', () => {
  assert.deepEqual(grantOnPair(OFF, false).granted,
    ['peerComm', 'remoteTaskOut', 'remoteTaskIn', 'orchestrationConsent']);
});

test('t916e (7) an undefined config is treated as all-off, not as a crash', () => {
  const patch = grantOnPair(undefined, false);
  assert.equal(patch.config.peerComm, true);
  assert.equal(patch.peerConsent, true);
});

/** The upgrade path. */
test('t916e (8) upgrade grants for machines that already have paired peers', () => {
  const out = grantOnUpgrade({ current: OFF, pairedPeerIds: ['a'], peersWithoutConsent: ['a'], alreadyMigrated: false });
  assert.equal(out.config.peerComm, true);
  assert.deepEqual(out.peers, ['a']);
  assert.equal(out.notify, true, 'the operator is told once, not silently changed');
});

test('t916e (9) it runs ONCE — a later opt-out is never undone on the next launch', () => {
  // Without the latch, "pairing is permission" becomes "your choice does not stick", which is the
  // same disrespect as the original trap pointed the other way.
  const out = grantOnUpgrade({ current: OFF, pairedPeerIds: ['a'], peersWithoutConsent: ['a'], alreadyMigrated: true });
  assert.deepEqual(out.config, {});
  assert.deepEqual(out.peers, []);
  assert.equal(out.notify, false);
});

test('t916e (10) a machine with NO paired peers is left completely alone', () => {
  const out = grantOnUpgrade({ current: OFF, pairedPeerIds: [], peersWithoutConsent: [], alreadyMigrated: false });
  assert.deepEqual(out.config, {}, 'nobody is paired, so nothing was ever promised');
  assert.equal(out.notify, false);
});

test('t916e (11) an upgrade that changes nothing does not nag', () => {
  const out = grantOnUpgrade({ current: ON, pairedPeerIds: ['a'], peersWithoutConsent: [], alreadyMigrated: false });
  assert.deepEqual(out.config, {});
  assert.equal(out.notify, false, 'a notice about nothing trains people to ignore notices');
});

test('t916e (12) upgrade never touches emergency stop either', () => {
  const out = grantOnUpgrade({ current: { ...OFF, emergencyStop: true }, pairedPeerIds: ['a'],
    peersWithoutConsent: ['a'], alreadyMigrated: false });
  assert.equal('emergencyStop' in out.config, false);
});

test('t916e (13) every peer missing consent is named, so none is silently skipped', () => {
  const out = grantOnUpgrade({ current: ON, pairedPeerIds: ['a', 'b', 'c'],
    peersWithoutConsent: ['a', 'c'], alreadyMigrated: false });
  assert.deepEqual(out.peers, ['a', 'c']);
  assert.deepEqual(out.granted, ['orchestrationConsent']);
  assert.equal(out.notify, true);
});
