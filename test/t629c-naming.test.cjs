// t-629c Phase 1 (hive/research/munder-difflin/t631-lan-teams-architecture.md, Addendum: naming).
// D13 tier 1: codename deterministic from team_id; wordlist integrity (lengths, frozen seed
// prefixes); duplicate codenames get a fingerprint suffix; the derived default is never
// persisted (effectiveCodename's "derive at read time" contract).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const N = loadTs('src/main/teamlink/naming.ts');

test('deriveCodename is deterministic: same team_id -> same name, every call', () => {
  const id = randomUUID();
  const a = N.deriveCodename(id);
  const b = N.deriveCodename(id);
  assert.equal(a, b);
  assert.match(a, /^[A-Za-z]+ [A-Za-z]+$/);
});

test('deriveCodename varies with team_id (not a constant)', () => {
  const names = new Set([N.deriveCodename(randomUUID()), N.deriveCodename(randomUUID()), N.deriveCodename(randomUUID())]);
  assert.ok(names.size > 1, 'three random team_ids produced the same name every time — derivation is not using the id');
});

test('effectiveCodename: absent stored value derives; a stored value (even future-generator-changed) always wins', () => {
  const id = randomUUID();
  const derived = N.deriveCodename(id);
  assert.equal(N.effectiveCodename(id, undefined), derived);
  assert.equal(N.effectiveCodename(id, null), derived);
  assert.equal(N.effectiveCodename(id, ''), derived); // empty string reads as "nothing stored"
  assert.equal(N.effectiveCodename(id, 'Operator Chosen'), 'Operator Chosen');
});

test('wordlist integrity: exactly 50 adjectives, 50 nouns (Addendum §4/§5)', () => {
  assert.equal(N.ADJECTIVES.length, 50);
  assert.equal(N.NOUNS.length, 50);
  assert.equal(new Set(N.ADJECTIVES).size, 50, 'adjectives must be unique');
  assert.equal(new Set(N.NOUNS).size, 50, 'nouns must be unique');
});

test('wordlist integrity: frozen seed prefixes match the recorded order exactly (Addendum §5)', () => {
  assert.deepEqual(N.ADJECTIVE_SEED_PREFIX, [
    'Determined', 'Curious', 'Steady', 'Reliable', 'Patient', 'Clever', 'Quiet', 'Swift', 'Polite',
    'Diligent', 'Brave', 'Calm', 'Friendly', 'Mighty', 'Focused'
  ]);
  assert.deepEqual(N.NOUN_OFFICE_SEED_PREFIX, [
    'Stapler', 'Printer', 'Copier', 'Folder', 'Binder', 'Desk', 'Fax', 'Scanner', 'Shredder',
    'Clipboard', 'Envelope', 'Notepad', 'Paperclip', 'Whiteboard', 'Mug', 'Calculator'
  ]);
  assert.deepEqual(N.NOUN_PAPER_SEED_PREFIX, ['Dunder', 'Ledger', 'Memo', 'Manila', 'Cardstock', 'Letterhead', 'Legalpad']);
  assert.deepEqual(N.NOUN_RIDICULOUS_SEED_PREFIX, ['Pretzel', 'Chili', 'Beet', 'Dundie', 'Teapot']);
});

test('WORDLIST_VERSION starts at 1', () => {
  assert.equal(N.WORDLIST_VERSION, 1);
});

test('fingerprintSuffix: last 8 hex chars, lowercased, non-hex separators stripped', () => {
  assert.equal(N.fingerprintSuffix('9F3A21C7DEADBEEF'), 'deadbeef');
  assert.equal(N.fingerprintSuffix('ab:cd:9f:3a:21:c7'), '9f3a21c7');
});

test('displayCodenames: unique codenames render bare; duplicates within the SAME list get a fingerprint suffix', () => {
  const rows = [
    { id: 'a', codename: 'Determined Stapler', fingerprint: 'aaaa1111bbbb2222' },
    { id: 'b', codename: 'Determined Stapler', fingerprint: 'cccc3333dddd4444' },
    { id: 'c', codename: 'Steady Copier', fingerprint: 'eeee5555ffff6666' }
  ];
  const out = N.displayCodenames(rows);
  assert.equal(out.find((r) => r.id === 'a').display, 'Determined Stapler · fp bbbb2222');
  assert.equal(out.find((r) => r.id === 'b').display, 'Determined Stapler · fp dddd4444');
  assert.equal(out.find((r) => r.id === 'c').display, 'Steady Copier'); // unique, no suffix
});

test('displayCodenames never merges rows by name (D3) — every input row survives, just re-labeled', () => {
  const rows = [
    { id: 'a', codename: 'Determined Stapler', fingerprint: '1111' },
    { id: 'b', codename: 'Determined Stapler', fingerprint: '2222' }
  ];
  const out = N.displayCodenames(rows);
  assert.equal(out.length, 2);
});
