// t-651: pure display formatting for the Teams UI (no React, no electron — load-ts.cjs runs it
// directly). Confirms it stays independent of naming.ts's node:crypto import (see the file's own
// header) while producing byte-identical suffix/short-fingerprint conventions.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const F = loadTs('src/renderer/src/teams/teamsFormat.ts');

test('fingerprintSuffix: last 8 hex chars, lowercased, non-hex characters stripped', () => {
  assert.equal(F.fingerprintSuffix('9f3a21c7abcdef0123456789'), '23456789');
  assert.equal(F.fingerprintSuffix('AABBCCDD11223344'), 'aabbccdd11223344'.slice(-8));
  assert.equal(F.fingerprintSuffix('AA:BB:CC:DD:11:22:33:44'), 'aabbccdd11223344'.slice(-8), 'non-hex separators must be stripped before taking the last 8');
});

test('shortFingerprint: the same 8 hex chars, uppercased, grouped XXXX-XXXX', () => {
  assert.equal(F.shortFingerprint('9f3a21c7'), '9F3A-21C7');
  assert.equal(F.shortFingerprint('deadbeef'), 'DEAD-BEEF');
});

test('withDuplicateSuffix: a unique codename in its list renders bare', () => {
  const rows = [{ team_id: 'a', codename: 'Brave Calculator', fingerprint: 'aaaaaaaa' }];
  const out = F.withDuplicateSuffix(rows);
  assert.equal(out[0].display, 'Brave Calculator');
});

test('withDuplicateSuffix: a shared codename within the SAME list gets the fingerprint suffix on every row that shares it', () => {
  const rows = [
    { team_id: 'a', codename: 'Brave Calculator', fingerprint: 'aaaaaaaaaaaaaaaa' },
    { team_id: 'b', codename: 'Brave Calculator', fingerprint: 'bbbbbbbbbbbbbbbb' },
    { team_id: 'c', codename: 'Quiet Printer', fingerprint: 'cccccccccccccccc' }
  ];
  const out = F.withDuplicateSuffix(rows);
  assert.equal(out[0].display, 'Brave Calculator · fp aaaaaaaa');
  assert.equal(out[1].display, 'Brave Calculator · fp bbbbbbbb');
  assert.equal(out[2].display, 'Quiet Printer', 'a codename unique in this list must stay bare even though another row in the list is duplicated');
});
