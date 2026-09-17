'use strict';

/*
 * Unit tests for the voice read-layer's MESSAGE-CONTENT + RECENT-ACTIVITY path
 * (card enable-voice-agent-acces-cnzlfs).
 *
 * t-680: this used to carry CHARACTER-IDENTICAL hand-forks of redactSecrets(),
 * voiceMessages()'s selection core, and logTail()'s "recent activity" pairing
 * — because hive.ts is TypeScript and none of it was importable from a plain
 * .cjs test. That stopped being true once load-ts.cjs landed (already used by
 * 40+ tests): redactSecrets was already exported; the selection core is now
 * its own exported pure function, selectVoiceMessages() (hive.ts, right before
 * the HiveManager class); and the two array-op "activity" tests below now
 * exercise the REAL logTail() against a small fixture log.jsonl instead of a
 * fork, with the newest-first reversal inlined (a bare `.reverse()` has no
 * production owner to import — see t-680's own review thread on why that one
 * is NOT extracted into a fabricated export).
 *
 * The third activity test ("no message body") never asserted anything about
 * hive.ts — it checked a property of this file's OWN hardcoded LOG fixture,
 * which passes by construction regardless of what hive.ts does. Renamed
 * (below) to say exactly that: a fixture-shape check, not a coverage claim.
 *
 * Run: node test/voice-messages.test.cjs   (exit 0 = all pass)
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const loadTs = require('./load-ts.cjs');
const { redactSecrets, selectVoiceMessages, HiveManager } = loadTs('src/main/hive.ts');

// ── harness (mirrors test/realtime-findcard.test.cjs) ────────────────────────
let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.log(`  ✗ ${name}\n     ${err.message}`);
  }
}

// ── fixtures ─────────────────────────────────────────────────────────────────
const mk = (over) => ({
  id: 'm1', conversation: 'c1', in_reply_to: null, from: 'kevin', to: 'god',
  act: 'inform', subject: 'status', body: 'all green', hops: 0,
  requires_reply: false, needs_human: false, created_at: '2026-06-27T09:00:00.000Z',
  ...over
});

console.log('voice read-layer: recent-activity + message-content + redaction');

// ===== RECENT ACTIVITY =======================================================
// Real logTail() against a small fixture log.jsonl — the two array-op tests
// below used to run against a hand-forked slice/reverse; now they exercise the
// actual method (t-680). The newest-first reversal stays a bare `.reverse()`
// inline: there is no production function for it to import (tools.ts's
// consumer inlines the same expression), and manufacturing one just to have
// something to import would be a fork in the other direction.
const LOG = [
  { ts: 1, kind: 'spawn', agentId: 'meredith' },
  { ts: 2, kind: 'message', from: 'kevin', agentId: 'kevin' },
  { ts: 3, kind: 'tasks', count: 12 },
  { ts: 4, kind: 'archive', agentId: 'creed' },
  { ts: 5, kind: 'voice_action', actor: 'michael-voice' }
];

function withRealLogTail(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-voice-messages-'));
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'hive', 'log.jsonl'),
    LOG.map((e) => JSON.stringify(e)).join('\n') + '\n'
  );
  const hive = new HiveManager(() => home);
  try {
    fn(hive);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('activity: real logTail() returns the N most recent, oldest-of-the-N first', () => {
  withRealLogTail((hive) => {
    const sel = hive.logTail(3);
    assert.strictEqual(sel.length, 3);
    assert.deepStrictEqual(sel.map((e) => e.kind), ['tasks', 'archive', 'voice_action']);
  });
});
test('activity: newest-first ordering (bare .reverse() over real logTail() output)', () => {
  withRealLogTail((hive) => {
    const sel = hive.logTail(3).reverse();
    assert.deepStrictEqual(sel.map((e) => e.kind), ['voice_action', 'archive', 'tasks']);
  });
});
// t-680: this asserts a property of THIS FILE's OWN fixture, not of hive.ts —
// there is no code path that strips a message body from a log line, because
// nothing ever puts one there. Renamed from "activity: log entries carry NO
// message body (metadata-only source)" so the runner's own output doesn't
// claim coverage this test never had.
test('fixture shape: the LOG sample above has no message-body key (documents real appendLog() shape, asserts nothing about hive.ts)', () => {
  for (const e of LOG) assert.ok(!('body' in e), 'this fixture is meant to model a body-less activity entry');
});

// ===== MESSAGE RETRIEVAL =====================================================
const A = mk({ id: 'a', from: 'kevin', to: 'god', subject: 'done', body: 'shipped', created_at: '2026-06-27T08:00:00.000Z' });
const B = mk({ id: 'b', from: 'god', to: 'kevin', subject: 'next', body: 'pick up card x', created_at: '2026-06-27T09:30:00.000Z' });
const C = mk({ id: 'c', from: 'pam', to: 'god', subject: 'review', body: 'looks good', created_at: '2026-06-27T07:00:00.000Z' });

// A delivered message lives in BOTH the sender's outbox/.sent AND the recipient's
// inbox/.done — the traversal sees it twice. Dedup must collapse to one.
const TAGGED = [
  { msg: B, owner: 'kevin', direction: 'inbox', archived: false },
  { msg: A, owner: 'kevin', direction: 'outbox', archived: true },
  { msg: A, owner: 'god', direction: 'inbox', archived: true },   // duplicate of A
  { msg: C, owner: 'god', direction: 'inbox', archived: true }
];

test('retrieval: by id returns exactly that one message', () => {
  const r = selectVoiceMessages(TAGGED, { id: 'a' });
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].id, 'a');
  assert.strictEqual(r[0].body, 'shipped');
});
test('retrieval: missing id returns empty', () => {
  assert.strictEqual(selectVoiceMessages(TAGGED, { id: 'zzz' }).length, 0);
});
test('recent: dedups a message seen in two mailboxes', () => {
  const r = selectVoiceMessages(TAGGED, {});
  assert.strictEqual(r.length, 3, 'A appears once despite two copies');
  assert.strictEqual(new Set(r.map((m) => m.id)).size, 3);
});
test('recent: sorted newest-first by created_at', () => {
  const r = selectVoiceMessages(TAGGED, {});
  assert.deepStrictEqual(r.map((m) => m.id), ['b', 'a', 'c']);
});
test('recent: limit caps the list', () => {
  const r = selectVoiceMessages(TAGGED, { limit: 2 });
  assert.strictEqual(r.length, 2);
  assert.deepStrictEqual(r.map((m) => m.id), ['b', 'a']);
});
test('shape: carries direction + owner + archived for briefing context', () => {
  const r = selectVoiceMessages(TAGGED, { id: 'a' });
  assert.strictEqual(r[0].owner, 'kevin');
  assert.strictEqual(r[0].direction, 'outbox');
  assert.strictEqual(r[0].archived, true);
});

// ===== THE REAL WRAPPER (angela's follow-up on the first-pass review) =======
// Everything above exercises selectVoiceMessages() directly against an
// in-memory `tagged` array — real production logic, but not the I/O half.
// voiceMessages() itself (the folder walk + tag, hive.ts) had NO test before
// this card and still had none after the extraction, even though it's the
// card's only production behavior touch besides the pure functions. This is
// that test: a fixture hive on disk, two agents, an archived folder, and an
// id delivered to both a sender's outbox/.sent and a recipient's inbox/.done
// — the real dedup-across-mailboxes case voiceMessages()'s own doc comment
// describes. Same withRealLogTail-style fixture pattern as the activity tests
// above.
function withRealVoiceMessages(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-voice-wrapper-'));
  const write = (agentId, sub, name, body) => {
    const dir = path.join(home, 'hive', 'agents', agentId, sub);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(body));
  };
  // 'a' delivered kevin(outbox/.sent) -> god(inbox/.done): same message, two
  // mailboxes, must dedup to one. 'b' live in kevin's inbox. 'c' archived in
  // god's inbox, no counterpart.
  write('kevin', 'outbox/.sent', 'a', A);
  write('kevin', 'inbox', 'b', B);
  write('god', 'inbox/.done', 'a', A);
  write('god', 'inbox/.done', 'c', C);
  const hive = new HiveManager(() => home);
  try {
    fn(hive);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('wrapper: real voiceMessages() dedups across a sender outbox and a recipient inbox on disk', () => {
  withRealVoiceMessages((hive) => {
    const r = hive.voiceMessages({});
    assert.strictEqual(r.length, 3, 'a/b/c, with a deduped despite two files on disk');
    assert.strictEqual(new Set(r.map((m) => m.id)).size, 3);
  });
});
test('wrapper: real voiceMessages() sorts newest-first across agents', () => {
  withRealVoiceMessages((hive) => {
    assert.deepStrictEqual(hive.voiceMessages({}).map((m) => m.id), ['b', 'a', 'c']);
  });
});
test('wrapper: real voiceMessages() tags owner/direction/archived from the real folder walk', () => {
  withRealVoiceMessages((hive) => {
    const a = hive.voiceMessages({ id: 'a' })[0];
    // Two files exist for 'a' (kevin's outbox/.sent, god's inbox/.done) — the
    // survivor is whichever the folder walk (owners readdir, then this
    // agent's own folder order) reaches first; asserting it's ONE of the two
    // real tagged shapes, not a value selectVoiceMessages invented.
    assert.ok(
      (a.owner === 'kevin' && a.direction === 'outbox') || (a.owner === 'god' && a.direction === 'inbox'),
      `unexpected tagging: owner=${a.owner} direction=${a.direction}`
    );
    assert.strictEqual(a.archived, true, 'both copies on disk are archived (.sent / .done)');
  });
});
test('wrapper: real voiceMessages() respects agentId scoping (onlyAgent)', () => {
  withRealVoiceMessages((hive) => {
    const r = hive.voiceMessages({ agentId: 'kevin' });
    assert.deepStrictEqual(r.map((m) => m.id).sort(), ['a', 'b']);
  });
});

// ===== TAGGING CANNOT FAIL (t-680, point (3)'s (b) pin) ======================
// voiceMessages() used to skip a non-matching message BEFORE constructing
// anything; the extraction above tags every message first, then filters. That
// widens what reaches selectVoiceMessages() — so this pins the claim that
// tagging (a bare `{ msg, owner, direction, archived }` object literal) cannot
// throw for any `msg` shape that can survive listMessages()'s own
// JSON.parse+catch, including a primitive or a wrongly-shaped object. This
// replaces a scratchpad probe run during design (not committed, so not cited
// here — see hive/research history for the design thread) with an executable
// version of the same eight shapes.
const WEIRD_SHAPES = [
  ['bare number', 42],
  ['bare string', 'just a string'],
  ['bare array', [1, 2, 3]],
  ['object missing id', { subject: 'hi' }],
  ['id wrong type', { id: 123, subject: 'hi' }],
  ['subject is an object', { id: 'x1', subject: { nested: true }, body: ['a', 'b'] }],
  ['subject is a huge string', { id: 'x2', subject: 'a'.repeat(200000), body: 'b' }],
  ['well-formed control', { id: 'x3', subject: 'fine', body: 'fine', created_at: '2026-01-01T00:00:00.000Z' }]
];

for (const [label, msg] of WEIRD_SHAPES) {
  test(`tagging cannot fail: ${label}`, () => {
    const tagged = [{ msg, owner: 'kevin', direction: 'inbox', archived: false }];
    assert.doesNotThrow(() => selectVoiceMessages(tagged, { id: 'zzz-does-not-exist' }));
    assert.doesNotThrow(() => selectVoiceMessages(tagged, {}));
  });
}
test('tagging cannot fail: the well-formed control is still selected when its id IS the wantId', () => {
  const tagged = WEIRD_SHAPES.map(([, msg]) => ({ msg, owner: 'kevin', direction: 'inbox', archived: false }));
  const r = selectVoiceMessages(tagged, { id: 'x3' });
  assert.strictEqual(r.length, 1, 'the garbage entries must not swallow or crowd out a real match');
  assert.strictEqual(r[0].id, 'x3');
});

// ===== REDACTION (the security crux) =========================================
const SECRETS = [
  ['OpenAI key', 'key is sk-proj-abc123DEF456ghi789JKL012mno345 ok', 'sk-proj-abc123DEF456ghi789JKL012mno345'],
  ['Anthropic key', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx done', 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx'],
  // NB: this fake Slack-token fixture is split ('xoxb-' + '…') so GitHub push protection
  // doesn't flag it as a real secret — the runtime value is byte-identical, the redaction
  // assertion is unchanged. Do NOT rejoin into one literal (it re-trips the public-push block).
  ['Slack bot token', 'token xoxb-' + '1234567890-ABCDEFghijklmnop here', 'xoxb-' + '1234567890-ABCDEFghijklmnop'],
  ['Slack app token', 'xapp-1-A0123456-789012345-abcdef0123 end', 'xapp-1-A0123456-789012345-abcdef0123'],
  ['GitHub PAT', 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 x', 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'],
  ['GitHub fine-grained', 'github_pat_11ABCDEFG0aBcDeFgHiJkLmNoPqRsTuVwXyZ z', 'github_pat_11ABCDEFG0aBcDeFgHiJkLmNoPqRsTuVwXyZ'],
  ['AWS access key', 'AKIAIOSFODNN7EXAMPLE is the id', 'AKIAIOSFODNN7EXAMPLE'],
  ['Google API key', 'AIzaSyA1234567890_abcdefghijklmnopqrst go', 'AIzaSyA1234567890_abcdefghijklmnopqrst'],
  ['JWT', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJ here', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJ'],
  ['api_key assignment', 'config api_key=sk_live_thisIsASecretValue123 stored', 'sk_live_thisIsASecretValue123'],
  ['password assignment', 'login password: hunter2password now', 'hunter2password'],
  ['signing_secret assignment', 'slack signing_secret = 8f9a0b1c2d3e4f5a6b7c done', '8f9a0b1c2d3e4f5a6b7c'],
  ['bot_token assignment', 'env bot_token="xoxb-keepme-but-strip" set', 'xoxb-keepme-but-strip'],
  // Pam hardening: a LABELED aws secret access key — the AKIA id half is caught
  // by rule 3, but the 40-char SECRET value has no prefix shape and sits behind a
  // namespace prefix (aws_), so it must be caught by the rule-5 key=value path.
  ['aws_secret_access_key (namespaced label)', 'creds aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY here', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
  ['private_key assignment', 'config private_key=abc123DEF456ghi789jkl012mno here', 'abc123DEF456ghi789jkl012mno']
];

for (const [label, input, secret] of SECRETS) {
  test(`redact: strips ${label}`, () => {
    const out = redactSecrets(input);
    assert.ok(!out.includes(secret), `secret leaked: ${out}`);
    assert.ok(out.includes('[redacted]'), `nothing redacted: ${out}`);
  });
}

test('redact: PEM private key block is stripped', () => {
  const pem = 'before -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc123\n-----END RSA PRIVATE KEY----- after';
  const out = redactSecrets(pem);
  assert.ok(!out.includes('MIIEowIBAAKCAQEA'));
  assert.ok(out.includes('[redacted]'));
  assert.ok(out.includes('before') && out.includes('after'), 'surrounding prose preserved');
});

test('redact: bearer keeps the label, drops the credential', () => {
  const out = redactSecrets('Authorization: Bearer abcDEF0123456789xyzqrst');
  assert.ok(!out.includes('abcDEF0123456789xyzqrst'));
  assert.ok(/bearer \[redacted\]/i.test(out));
});

// ===== BENIGN CONTENT MUST SURVIVE ===========================================
const BENIGN = [
  'integrated feat/voice-key-ux at commit db61b12 off main 4585902',
  'kevin-mqpbq43v parked, awaiting assignment',
  '/Users/chaitanya/Documents/Personal/cth-voice-msg-access is the worktree',
  'The token cap is 1.2 million tokens this session.',
  'Tasks: 3 todo, 1 doing, 0 blocked, 12 done.',
  'Pam approved 8 of 8 dimensions, no must-fix.'
];
for (const b of BENIGN) {
  test(`benign preserved: "${b.slice(0, 40)}..."`, () => {
    assert.strictEqual(redactSecrets(b), b, 'redaction must not alter benign content');
  });
}

test('redact: tolerates non-string input', () => {
  assert.strictEqual(redactSecrets(undefined), '');
  assert.strictEqual(redactSecrets(null), '');
  assert.strictEqual(redactSecrets(42), '');
  assert.strictEqual(redactSecrets(''), '');
});

console.log(`\n${failures ? failures + ' FAILED' : 'all passed'}.`);
process.exit(failures ? 1 : 0);
