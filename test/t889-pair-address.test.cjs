'use strict';

/**
 * t-889 (A2) — PAIRING BY ADDRESS IS THE PATH THAT SURVIVES A NETWORK THAT FILTERS MULTICAST.
 *
 * t-888 measured that main has supported `teams:pair {host, port}` all along — it handshakes over
 * TCP and needs discovery on NEITHER machine — and that the renderer only ever called it with a
 * `team_id` from a multicast announce. So the human whose router filters multicast had no way in,
 * while the code that would have unblocked them was already there and tested.
 *
 * These pin the two decisions that live in the renderer: what the operator typed, and what a
 * failed connection means. Both are pure: no socket, no screen.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { parsePairAddress, pairFailureKind, pairAddressErrorKey } = loadTs('src/renderer/src/teams/pairAddress.ts');
const EN = require('../src/renderer/src/i18n/locales/en.json');
const DEFAULT = 53318;

test('t-889 (A1) a bare address uses the port box', () => {
  assert.deepEqual(parsePairAddress('192.168.1.42', '53318', DEFAULT),
    { ok: true, host: '192.168.1.42', port: 53318 });
});

test('t-889 (A2) an empty port box falls back to the default, rather than refusing', () => {
  // The port is the field a person is least likely to know; defaulting is the difference between
  // "it paired" and "it asked me for a number I do not have".
  assert.deepEqual(parsePairAddress('192.168.1.42', '', DEFAULT),
    { ok: true, host: '192.168.1.42', port: DEFAULT });
});

test('t-889 (A3) a pasted host:port is honoured over the port box', () => {
  // People copy "192.168.1.42:61000" out of a terminal. Ignoring the pasted port would connect
  // to the wrong one and report a refusal that is the app's fault.
  assert.deepEqual(parsePairAddress('192.168.1.42:61000', '53318', DEFAULT),
    { ok: true, host: '192.168.1.42', port: 61000 });
});

test('t-889 (A4) whitespace around what was pasted is not an error', () => {
  assert.deepEqual(parsePairAddress('  machine.local  ', ' 53318 ', DEFAULT),
    { ok: true, host: 'machine.local', port: 53318 });
});

test('t-889 (A5) an IPv6 literal keeps its colons and uses the port box', () => {
  // Several colons is not a host:port hint. Splitting on the last one would send the handshake to
  // a mangled host and blame the network for it.
  assert.deepEqual(parsePairAddress('fe80::1c2b:3d4e', '53318', DEFAULT),
    { ok: true, host: 'fe80::1c2b:3d4e', port: 53318 });
});

test('t-889 (A6) an empty host is a NAMED refusal, never a silent no-op', () => {
  assert.deepEqual(parsePairAddress('   ', '53318', DEFAULT), { ok: false, reason: 'host-empty' });
  assert.deepEqual(parsePairAddress(':53318', '53318', DEFAULT), { ok: false, reason: 'host-empty' });
});

test('t-889 (A7) a port that is not a usable number is refused before any socket opens', () => {
  for (const bad of ['0', '65536', '-1', 'abc', '80.5']) {
    assert.deepEqual(parsePairAddress('192.168.1.42', bad, DEFAULT), { ok: false, reason: 'port-invalid' },
      `port ${bad} must be refused`);
  }
  assert.deepEqual(parsePairAddress('192.168.1.42:0', '', DEFAULT), { ok: false, reason: 'port-invalid' },
    'a pasted port is validated like a typed one');
});

test('t-889 (A8) a failed connection is sorted into what the person can act on', () => {
  // Each kind sends them somewhere different: refused = Teams is off or wrong port; timeout =
  // firewall or asleep; unreachable = wrong address or wrong network. Getting these backwards is
  // worse than saying nothing, which is why 'other' exists.
  assert.equal(pairFailureKind('connect ECONNREFUSED 192.168.1.42:53318'), 'refused');
  assert.equal(pairFailureKind('connect ETIMEDOUT 192.168.1.42:53318'), 'timeout');
  assert.equal(pairFailureKind('The operation was aborted'), 'timeout');
  assert.equal(pairFailureKind('connect EHOSTUNREACH 10.0.0.9:53318'), 'unreachable');
  assert.equal(pairFailureKind('getaddrinfo ENOTFOUND machine.local'), 'unreachable');
  assert.equal(pairFailureKind('handshake signature did not verify'), 'other',
    'an unmatched failure keeps its own text instead of getting a confident wrong hint');
});

test('t-889 (A9) each failure gets its OWN sentence, and every one of them exists', () => {
  // A mapping, not a ternary in JSX: pointing a refusal at the firewall copy sends someone to
  // audit a rule when the answer is that Teams is off on the other machine. And a key that does
  // not exist prints its own name on screen (t-437's whole reason), so they are resolved here.
  const seen = new Map();
  for (const kind of ['refused', 'timeout', 'unreachable', 'other']) {
    const key = pairAddressErrorKey(kind);
    assert.ok(!seen.has(key), `${kind} must not reuse the ${seen.get(key)} sentence`);
    seen.set(key, kind);
    const text = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
    assert.equal(typeof text, 'string', `${key} must exist in en.json`);
  }
  assert.match(pairAddressErrorKey('other'), /Failed$/, 'the unrecognised one carries the raw error');
});
