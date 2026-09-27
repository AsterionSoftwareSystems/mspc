'use strict';

/**
 * t-806 — two C6 follow-ups from the t-799 delta.
 *
 * (1) A replayed chunk. `receiveChunk` ACKs an exact replay of an already-committed chunk (the ACK
 *     was lost, the bytes are durable) and treats a replay that DIFFERS as corruption. Production
 *     already said so; nothing measured it, and a mutant that ACKs every duplicate survived. These
 *     cases make each conjunct of that decision load-bearing: same bytes, same offset, honest digest.
 *
 * (2) The manual-transfer secret scanner looked at NAMES only. A private key pasted into
 *     `notes.txt` has an innocent name. The sender now refuses by CONTENT too — and the wiring test
 *     below runs the REAL sender closure out of index.ts, because a scanner that exists and is not
 *     called is not a scanner.
 *
 * Fixture credentials are assembled at runtime and never appear literally in this file: a literal
 * would trip repository push protection, and this very scanner if anyone sent this file.
 */

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const T = loadTs('src/main/teamlink/transfer.ts');
const { secretContentKind } = loadTs('src/main/teamlink/secretScan.ts');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const origin = randomUUID(), destination = randomUUID();
const open = { artifactTransfer: true, codeTransfer: true, codeConsent: true, emergencyStop: false };

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't806-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function offer(bytes) {
  return T.makeTransferOffer({ transfer_id: randomUUID(), origin, destination, content_type: 'artifact',
    project: 'msp-company', correlation_id: randomUUID(), files: ['artifacts/result.bin'] }, bytes, () => true);
}
function chunk(transfer_id, index, offset, bytes, digest = sha(bytes)) {
  return { transfer_id, index, offset, data: bytes.toString('base64'), sha256: digest };
}
/** A store with chunk 0 (`a`) already durably committed, waiting for chunk 1 (`b`). */
function midTransfer(t) {
  const store = new T.ArtifactTransferStore(tempRoot(t), () => 10);
  const a = Buffer.from('FIRST-HALF'), b = Buffer.from('SECOND-HALF'), all = Buffer.concat([a, b]);
  const declared = offer(all);
  assert.equal(store.offer(declared, open).accepted, true);
  assert.deepEqual(store.request(declared.transfer_id, open), { accepted: true });
  assert.deepEqual(store.receiveChunk(chunk(declared.transfer_id, 0, 0, a), open), { accepted: true, complete: false, retry: false });
  return { store, id: declared.transfer_id, a, b, all };
}

// ── (1) replayed chunks ─────────────────────────────────────────────────────────────────────────

test('t-806: an EXACT replay of a committed chunk is ACKed and changes nothing', (t) => {
  const { store, id, a, b, all } = midTransfer(t);
  assert.deepEqual(store.receiveChunk(chunk(id, 0, 0, a), open), { accepted: true, complete: false, retry: false },
    'the ACK was lost, the bytes are durable: re-sending them must be idempotent');
  // Idempotent means the counters did not move and the valid prefix was kept: the NEXT chunk still
  // lands exactly where it would have, and the transfer completes with the original bytes.
  assert.deepEqual(store.receiveChunk(chunk(id, 1, a.length, b), open), { accepted: true, complete: true, retry: false });
  assert.deepEqual(store.readCompleted(id), all);
});

test('t-806: same index, DIFFERENT bytes is corruption — not ACKed, attempt reset, bad bytes never land', (t) => {
  const { store, id, a, b, all } = midTransfer(t);
  const forged = Buffer.from('FORGED-HAL'); // same length as `a`, honest digest of its OWN bytes
  assert.equal(forged.length, a.length);
  assert.deepEqual(store.receiveChunk(chunk(id, 0, 0, forged), open),
    { accepted: false, complete: false, retry: true, reason: 'chunk-duplicate-mismatch' },
    'a replay whose bytes differ from what was committed must not be ACKed');
  assert.equal(store.view(id).failure, 'chunk-duplicate-mismatch');
  // The attempt restarts from zero, and a clean resend completes with the ORIGINAL bytes: the
  // forged chunk never became part of the blob.
  assert.equal(store.receiveChunk(chunk(id, 0, 0, a), open).accepted, true);
  assert.equal(store.receiveChunk(chunk(id, 1, a.length, b), open).complete, true);
  assert.deepEqual(store.readCompleted(id), all);
});

test('t-806: same bytes at the WRONG offset is corruption, not a replay', (t) => {
  const { store, id, a } = midTransfer(t);
  assert.equal(store.receiveChunk(chunk(id, 0, 3, a), open).reason, 'chunk-duplicate-mismatch');
});

test('t-806: same bytes with a LYING digest is corruption, not a replay', (t) => {
  const { store, id, a } = midTransfer(t);
  assert.equal(store.receiveChunk(chunk(id, 0, 0, a, '0'.repeat(64)), open).reason, 'chunk-duplicate-mismatch');
});

// ── (2) the secret scanner, by content ──────────────────────────────────────────────────────────

// Assembled, never literal (see header).
const PEM = ['-----BEGIN ', 'RSA PRIVATE KEY-----\nMIIEow', 'IBAAKCAQEAx\n-----END RSA PRIVATE KEY-----\n'].join('');
const OPENSSH = ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE\n'].join('');
const AWS = 'AK' + 'IA' + 'IOSFODNN7EXAMPLE';
const GITHUB = 'gh' + 'p_' + 'A'.repeat(36);
const ANTHROPIC = 'sk-' + 'ant-' + 'api03-' + 'x'.repeat(40);
const SLACK = 'xo' + 'xb-' + '1234567890-abcdefghij';

test('t-806: each credential format is recognised by CONTENT, and only its KIND is reported', () => {
  for (const [kind, secret] of [['private-key', PEM], ['private-key', OPENSSH], ['aws-access-key', AWS],
    ['github-token', GITHUB], ['anthropic-key', ANTHROPIC], ['slack-token', SLACK]]) {
    const found = secretContentKind(Buffer.from(`meeting notes\n\nsee below:\n${secret}\nthanks\n`));
    assert.equal(found, kind, `${kind} inside ordinary text must be caught`);
    assert.equal(found.includes(secret.slice(0, 12)), false, 'the refusal names the kind, never the secret');
  }
});

test('t-806: a key inside a BINARY file is still seen', () => {
  const binary = Buffer.concat([Buffer.from([0, 255, 17, 3, 0]), Buffer.from(AWS), Buffer.from([0, 0, 200])]);
  assert.equal(secretContentKind(binary), 'aws-access-key');
});

test('t-806 NEGATIVE CONTROL: prose ABOUT secrets passes — the scanner matches formats, not words', () => {
  const prose = 'Rotate the API token and the private key; the secret lives in the vault. '
    + 'Never commit credentials. The AKIA prefix marks AWS keys. BEGIN PRIVATE KEY blocks are PEM.';
  assert.equal(secretContentKind(Buffer.from(prose)), null,
    'a report that DISCUSSES credentials must still be sendable, or operators learn to route around the scanner');
  assert.equal(secretContentKind(Buffer.from('AK' + 'IA' + 'SHORT')), null, 'a truncated key id is not a key');
  assert.equal(secretContentKind(Buffer.alloc(0)), null);
});

// ── (2) wiring: the REAL sender closure out of index.ts ─────────────────────────────────────────

const INDEX = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const transpile = (src) => ts.transpileModule(src, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

function realSender() {
  const sf = ts.createSourceFile('index.ts', INDEX, ts.ScriptTarget.Latest, true);
  let arrow = null;
  const decls = [];
  const visit = (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isIdentifier(n.left) && n.left.text === 'teamArtifactSender' && ts.isArrowFunction(n.right)) arrow = n.right;
    if (ts.isFunctionDeclaration(n) && n.name
      && ['manualTransferFileAllowed', 'manualTransferContentType'].includes(n.name.text)) decls.push(n.getText(sf));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(arrow, 'the manual sender (teamArtifactSender = async (...) => ...) not found by AST — moved or renamed?');
  assert.equal(decls.length, 2, 'the name check and content-type helpers must still be top-level in index.ts');

  const sent = [];
  const state = { keyLoads: 0 };
  // t-778: seeded from index.ts's derived module handles; the values below win.
  const context = createIndexContext({
    layerIsCurrent: () => true,
    currentPeer: () => ({ fingerprint: 'fp', pubkey: 'pk', team_id: 'peer', addresses: [{ host: 'h', port: 1 }] }),
    lstatSync: fs.lstatSync, readFileSync: fs.readFileSync, basename: path.basename,
    MAX_TRANSFER_BYTES: T.MAX_TRANSFER_BYTES,
    secretContentKind,
    loadOrCreateTeamKey: () => { state.keyLoads += 1; return { privateKeyPem: 'NOT-A-KEY' }; },
    app: { getPath: () => '/NOT-ACCESSED' },
    sendOutboundArtifact: async (args) => { sent.push(args); return { transfer_id: 'sent-id' }; },
    self: { team_id: 'self' },
    randomUUID, readConfig: () => ({ teams: {} }), delivery: { nextSequence: () => 1 },
    abort: new AbortController(), Error, Buffer, sender: null
  });
  vm.runInContext(transpile(`${decls.join('\n')}\nsender = ${arrow.getText(sf)};`), context);
  return { send: context.sender, sent, state, isNameAllowed: context.manualTransferFileAllowed };
}

test('t-806 wiring CONTROL: a clean file goes out through the real sender — the harness lets a send through', async (t) => {
  const dir = tempRoot(t), file = path.join(dir, 'report.md');
  fs.writeFileSync(file, 'Quarterly results. Rotate the API token next week.\n');
  const { send, sent, state } = realSender();
  assert.equal(await send('peer', file), 'sent-id');
  assert.equal(sent.length, 1, 'without this control the refusal below could be passing by dying at an unrelated gate');
  assert.deepEqual(Buffer.from(sent[0].bytes), fs.readFileSync(file));
  assert.equal(state.keyLoads, 1);
});

test('t-806 wiring: an innocently NAMED file carrying a key is refused by the REAL sender before key or wire', async (t) => {
  const dir = tempRoot(t), file = path.join(dir, 'notes.txt');
  fs.writeFileSync(file, `todo list\n${PEM}`);
  const { send, sent, state, isNameAllowed } = realSender();
  assert.equal(isNameAllowed('notes.txt'), true, 'the NAME check alone lets this file through — that is the hole');
  await assert.rejects(send('peer', file), (error) => {
    // Refused for the RIGHT reason: the content scanner, not some other gate the stubs tripped.
    assert.match(error.message, /refused by the secret scanner \(private-key\)/);
    assert.equal(error.message.includes('MIIE'), false, 'the refusal must not echo the key material');
    return true;
  });
  assert.equal(sent.length, 0, 'nothing reached the wire');
  assert.equal(state.keyLoads, 0, 'the signing key was not even loaded for a refused file');
});
