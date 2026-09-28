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

/**
 * t-899 (Jim's third finding on t-889, and he was right that it is a hole and not a nit): the
 * BRACKETED IPv6 forms. t-889's header claimed to "leave IPv6 alone" but only the bare form was
 * handled — `[fe80::1]:53318`, which is the standard notation and the shape a person copies out of
 * a terminal, fell into the several-colons branch, went to the resolver whole, and came back as an
 * unreachable. A parse error wearing a network error's clothes is the worst kind: it sends the
 * operator to check their cabling.
 */
test('t-899 A10: [host]:port peels the brackets and takes the port', () => {
  assert.deepEqual(parsePairAddress('[fe80::1]:53319', '', 53318), { ok: true, host: 'fe80::1', port: 53319 });
});

test('t-899 A11: [host] alone peels and falls back to the announced port', () => {
  assert.deepEqual(parsePairAddress('[::1]', '', 53318), { ok: true, host: '::1', port: 53318 });
});

test('t-899 A12: the zone index survives — a link-local address is unusable without it', () => {
  assert.deepEqual(parsePairAddress('[fe80::1%eth0]:5', '', 53318),
    { ok: true, host: 'fe80::1%eth0', port: 5 });
});

test('t-899 A13: the port BOX still applies to a bracketed host that carries none', () => {
  assert.deepEqual(parsePairAddress('[::1]', '9999', 53318), { ok: true, host: '::1', port: 9999 });
});

test('t-899 A14: empty brackets are a missing host, said so rather than resolved', () => {
  assert.deepEqual(parsePairAddress('[]:53318', '', 53318), { ok: false, reason: 'host-empty' });
});

test('t-899 A15 (reclassified by t-907): a stray tail after ] is a typo, and now SAYS typo', () => {
  // t-907 changed this reason on purpose. The tail is a shape problem, and "the port has to be a
  // whole number between 1 and 65535" was a false sentence about it — which is exactly the lie the
  // `address-malformed` reason was added to stop telling.
  assert.deepEqual(parsePairAddress('[fe80::1]x', '', 53318), { ok: false, reason: 'address-malformed' });
});

test('t-899 A16: the bare IPv6 form is still left alone — brackets are optional, not required', () => {
  assert.deepEqual(parsePairAddress('fe80::1', '', 53318), { ok: true, host: 'fe80::1', port: 53318 });
});

/**
 * CLOSED BY t-907, and the note stays because the shape of the decision is the useful part: an
 * UNCLOSED bracket (`[fe80::1`) used to be passed through as a host and fail at the socket like any
 * typo'd hostname. Naming it properly needed a new refusal reason and its own sentence in four
 * locales — a copy decision rather than a parse one, so t-899 declared it and t-907 made it, instead
 * of smuggling copy into a parser card. The two cases below now pin the fixed behaviour.
 */
test('t-899 A17 (CLOSED by t-907): an unclosed bracket is named, not sent to the socket', () => {
  // The declared limit of t-899, now fixed: it used to parse as OK with `[fe80::1` as the host, reach
  // the resolver, and come back as "that address cannot be reached" with the bracket on screen.
  assert.deepEqual(parsePairAddress('[fe80::1', '', 53318), { ok: false, reason: 'address-malformed' });
});
