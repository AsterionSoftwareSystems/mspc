'use strict';

/**
 * t-907 — A MALFORMED ADDRESS IS ITS OWN REFUSAL, and it says so in four languages.
 *
 * Two findings, one card, and both are about a sentence that was false rather than a parse that was
 * wrong:
 *
 *  - Jim's A17 on t-899, declared there and closed here: an UNCLOSED bracket (`[fe80::1`) parsed as
 *    OK with the bracket inside the host, went to the resolver, and came back as "that address
 *    cannot be reached from here" with `[fe80::1:53318` on screen. Both reasons that existed would
 *    have lied — the host is not empty and the port is fine — so naming it needed a third reason and
 *    its own copy, which is a copy decision and is why t-899 refused to smuggle it in.
 *  - Kelly's R3 on the same gate: the choice of which refusal sentence to show lived as a ternary in
 *    the click handler, so swapping `host-empty` and `port-invalid` reddened nothing. It is a tested
 *    mapping now, and C11-C13 in t899-pair-address-click pin that the mapping reaches the screen.
 *
 * WHAT IS DELIBERATELY NOT MALFORMED, because a refusal that fires on a valid address is worse than
 * the lie it replaces: a bare IPv6 literal (t-889 leaves it alone on purpose), `[]` (that is a
 * missing host and keeps saying so), and a plain `host:port`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { parsePairAddress, pairAddressParseErrorKey } = loadTs('src/renderer/src/teams/pairAddress.ts');
const LOCALES = ['en.json', 'es-AR.json', 'ar.json', 'zh-CN.json'];

test('t-907 (P1) THE FIX: an unclosed bracket is a malformed address, not a host name', () => {
  // The measured defect. `{ ok: true, host: '[fe80::1' }` is what shipped, and the socket then
  // failed with the bracket visible in the target — a typo wearing a network error's clothes.
  assert.deepEqual(parsePairAddress('[fe80::1', '', 53318), { ok: false, reason: 'address-malformed' });
  assert.deepEqual(parsePairAddress('[fe80::1%eth0', '', 53318), { ok: false, reason: 'address-malformed' });
});

test('t-907 (P2) and so is the same typo mirrored: a closing bracket with nothing opening it', () => {
  // `fe80::1]` reached the resolver exactly as `[fe80::1` did, for the same reason: several colons,
  // so the host:port split leaves it alone, and nothing else looked at the brackets at all.
  assert.deepEqual(parsePairAddress('fe80::1]', '', 53318), { ok: false, reason: 'address-malformed' });
  assert.deepEqual(parsePairAddress('fe80::1]:53318', '', 53318), { ok: false, reason: 'address-malformed' });
});

test('t-907 (P3) RECLASSIFIED: a stray tail after ] is a shape typo, and stops claiming a port problem', () => {
  // t-899 pinned this as `port-invalid` (A15) and I changed it on purpose: "the port has to be a
  // whole number between 1 and 65535" is a false sentence about `[fe80::1]x`. The old case now pins
  // the new reason, with the reason for the change written next to it.
  assert.deepEqual(parsePairAddress('[fe80::1]x', '', 53318), { ok: false, reason: 'address-malformed' });
  assert.deepEqual(parsePairAddress('[fe80::1] 53318', '', 53318), { ok: false, reason: 'address-malformed' });
});

test('t-907 (P4) CONTROLS: every address that was valid before still is, and `[]` still means no host', () => {
  // The half that matters most. A new refusal that fires on a good address would be a worse bug than
  // the one it fixes, and `[]` is a MISSING HOST — reclassifying it as malformed would have made the
  // sentence less useful, not more.
  assert.deepEqual(parsePairAddress('[fe80::1]:53319', '', 53318), { ok: true, host: 'fe80::1', port: 53319 });
  assert.deepEqual(parsePairAddress('[fe80::1%eth0]', '', 53318), { ok: true, host: 'fe80::1%eth0', port: 53318 });
  assert.deepEqual(parsePairAddress('fe80::1', '', 53318), { ok: true, host: 'fe80::1', port: 53318 });
  assert.deepEqual(parsePairAddress('192.168.1.42:53319', '', 53318), { ok: true, host: '192.168.1.42', port: 53319 });
  assert.deepEqual(parsePairAddress('machine.local', '53319', 53318), { ok: true, host: 'machine.local', port: 53319 });
  assert.deepEqual(parsePairAddress('[]', '', 53318), { ok: false, reason: 'host-empty' });
  assert.deepEqual(parsePairAddress('', '', 53318), { ok: false, reason: 'host-empty' });
  assert.deepEqual(parsePairAddress(':53318', '', 53318), { ok: false, reason: 'host-empty' });
  assert.deepEqual(parsePairAddress('machine.local', 'abc', 53318), { ok: false, reason: 'port-invalid' });
});

test('t-907 R1 (P5) Ryan M1: a nested or embedded bracket is malformed too', () => {
  // The hole in my first guard, and it was the same defect escaping through the check written to
  // catch it. I compared two BOOLEANS — "starts with [" against "has a ]" — when the question is
  // whether the brackets are one matching pair: `[[fe80::1]` makes both true, `fe80::[1` makes both
  // false, and Ryan measured each of them reaching the bridge once and showing the network-error
  // sentence with the stray bracket inside the target.
  for (const typed of ['[[fe80::1]', 'fe80::[1', '[fe80::1]]', '[[]]', '[fe80::1][', 'a[b]c']) {
    assert.deepEqual(parsePairAddress(typed, '', 53318), { ok: false, reason: 'address-malformed' },
      `${typed} is not one matching pair`);
  }
});

test('t-907 R1 (L2) Ryan M2: the sentence does not claim brackets are REQUIRED', () => {
  // The copy said "an IPv6 address needs both brackets" while this very parser accepts a bare
  // `fe80::1` on purpose (P4 pins that), so the instruction was false — and it also told someone who
  // typed `[fe80::1]x`, which already HAS both brackets, that they needed both brackets. The fix is
  // to point at the format instead of inventing a requirement.
  //
  // The reach of this guard, stated rather than implied (the t-926 lesson): the wording assertion is
  // ENGLISH ONLY, because "needs" has no stable token across four languages. What holds for all four
  // is L1's example check, and what holds here is the contradiction itself — the parser's answer.
  assert.deepEqual(parsePairAddress('fe80::1', '', 53318), { ok: true, host: 'fe80::1', port: 53318 },
    'a bare IPv6 address is accepted, which is what the copy must not contradict');
  const english = require('../src/renderer/src/i18n/locales/en.json').teams.pairAddressMalformed;
  for (const claim of ['needs both', 'requires', 'must have']) {
    assert.ok(!english.toLowerCase().includes(claim), `the sentence must not claim "${claim}"`);
  }
});

test('t-907 (M1) Kelly R3: each refusal maps to its OWN sentence, and the three are distinct', () => {
  // As a ternary in the click handler this could only name two of the three, and swapping the two it
  // did name changed nothing measurable. Distinctness is asserted as well as identity: a mapping that
  // returned one key for everything would satisfy the identities of a lazier version of this case.
  assert.equal(pairAddressParseErrorKey('host-empty'), 'teams.pairAddressHostRequired');
  assert.equal(pairAddressParseErrorKey('port-invalid'), 'teams.pairAddressPortInvalid');
  assert.equal(pairAddressParseErrorKey('address-malformed'), 'teams.pairAddressMalformed');
  const keys = ['host-empty', 'port-invalid', 'address-malformed'].map(pairAddressParseErrorKey);
  assert.equal(new Set(keys).size, 3, 'three refusals, three sentences');
});

test('t-907 (L1) the sentence exists in all four locales and keeps the example that makes it useful', () => {
  // The copy is the deliverable here, so the guard is on the copy. The bracketed example is the
  // actionable half — "not written correctly" alone tells someone they are wrong without telling them
  // what right looks like — so a translation that drops it fails this rather than passing parity.
  for (const file of LOCALES) {
    const teams = require(path.join('..', 'src/renderer/src/i18n/locales', file)).teams;
    const text = teams.pairAddressMalformed;
    assert.equal(typeof text, 'string', `${file} carries the key`);
    assert.ok(text.trim().length > 0, `${file} is not empty`);
    assert.ok(text.includes('[fe80::1]'), `${file} keeps the bracketed example`);
    assert.notEqual(text, teams.pairAddressPortInvalid, `${file} is not a copy of the port sentence`);
  }
});
