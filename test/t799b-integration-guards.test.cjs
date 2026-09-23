'use strict';

/**
 * t-764/t-799 rebase — the two survivors Kelly found at the gate.
 *
 * Both are decisions I made while replaying t-764/t-799 over t-772/t-776/t-797, and both were
 * explained in a COMMENT next to the code and pinned by nothing. On this floor a comment is not a
 * guard: a later reader who "tidies" either one would take the whole suite green with them. Kelly
 * measured exactly that — two mutants nobody's test could see (64/64 still passing).
 *
 * They are small, and that is the point: the survivors that matter are usually the ones that look
 * like style.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const INDEX = path.join(ROOT, 'src/main/index.ts');
const SOURCE = fs.readFileSync(INDEX, 'utf8');
const transpile = (src) => ts.transpileModule(src, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None
} }).outputText;

/** The named function declaration, straight from the real AST. */
function fnText(name, source = SOURCE) {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.name.text === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(found, `${name} not found by AST — moved or renamed?`);
  return found.getText(sf);
}

// ── SURVIVOR 1: the response leg must NOT sign with the gateway's feature set ──────────────────
//
// t-799 announces STATUS_FEATURE on the gateway, because "this peer can serve status" is a
// CAPABILITY. t-797's response leg signs with `teamEnvelopeFeatures`, which is a claim about the
// bytes. Unify the two — the tidy-looking change — and every task answer this machine signs starts
// asserting a status capability it was never asked to vouch for. Nothing failed when Kelly tried it.

test('t-799/t-797: the gateway announces STATUS_FEATURE, and the signing set does NOT carry it', () => {
  const start = fnText('startTeamLink');
  // Drive the REAL assignment: run the slice far enough to see both sets exist, then compare them.
  const context = vm.createContext({
    STATUS_FEATURE: 'status-v1',
    captured: {},
    Set, Date, console
  });
  // The two declarations as production writes them, lifted verbatim from startTeamLink so a rename
  // or a merge that collapses them is what this test sees.
  const envelopeLine = start.match(/const envelopeFeatures = new Set\(\[[^\]]*\]\);/);
  const gatewayLine = start.match(/const gatewayFeatures = new Set\(\[[^\]]*\]\);/);
  assert.ok(envelopeLine, 'startTeamLink must still build the envelope signing set');
  assert.ok(gatewayLine, 'startTeamLink must still build the gateway announcement set');
  vm.runInContext(transpile(`${envelopeLine[0]}\n${gatewayLine[0]}\n`
    + 'captured.envelope = [...envelopeFeatures]; captured.gateway = [...gatewayFeatures];'), context);

  const { envelope, gateway } = context.captured;
  assert.ok(gateway.includes('status-v1'), 'the gateway announces the status capability (t-799)');
  assert.equal(envelope.includes('status-v1'), false,
    'the set the response leg SIGNS with must not claim a capability: unify these two and every '
    + 'signed task answer starts vouching for status support it was never asked about');
  assert.ok(envelope.includes('envelope-v1'), 'and it still carries the envelope version it always did');
});

test('t-799/t-797: the response leg signs with the envelope set, not the gateway set', () => {
  const poll = fnText('pollRemoteTaskResponsesOnce');
  // Behavioural in the only sense available here: the signing call is the one place the choice is
  // made, so the guard is which SET reaches it. `teamEnvelopeFeatures` is the module-level handle
  // assigned from `envelopeFeatures` above; `gatewayFeatures` is local to startTeamLink and must
  // never appear here.
  // The call nests `loadOrCreateTeamKey(...)`, so match lazily across it rather than to the first
  // closing paren — a `[^)]*` here silently matches nothing and the guard would pass by accident.
  assert.match(poll, /signTeamEnvelope\([\s\S]*?teamEnvelopeFeatures\)/,
    'the answer is signed with the envelope set');
  assert.doesNotMatch(poll, /gatewayFeatures/,
    'the gateway announcement set must not reach the signing leg');
});

// ── SURVIVOR 2: an artifact_request reply is not a bounce ──────────────────────────────────────
//
// t-799 widened `requestEnvelope`'s reply union with `artifact_request`, which carries no `reason`.
// The pre-existing branch read `reply.reason` (a type error) and called everything not-ack
// "bounced". Reporting an artifact_request as a bounce tells the operator the peer REFUSED the
// answer when it did nothing of the kind. Kelly's mutant put "bounced" back and no test noticed.

/** The real logging branch, run against a reply of each kind. */
function reasonLoggedFor(reply, source = SOURCE) {
  const poll = fnText('pollRemoteTaskResponsesOnce', source);
  const branch = poll.match(/\} else \{\s*(?:\/\/[^\n]*\n\s*)*hive\.appendLog\(\{ kind: 'team-task-answer-bounced'[\s\S]*?\}\);\s*\}/);
  assert.ok(branch, 'the not-acked logging branch must still be findable');
  const logged = [];
  const context = vm.createContext({
    reply,
    origin: { originTeam: 'team-alpha', correlationId: 'c-1' },
    hive: { appendLog: (e) => logged.push(e) }
  });
  // `} else {` … `}` is not a statement on its own; wrap it in the `if` it belongs to.
  vm.runInContext(transpile('if (false) { } ' + branch[0].replace(/^\} else \{/, '} else {')), context);
  assert.equal(logged.length, 1, 'exactly one line is logged');
  return logged[0].reason;
}

test('t-799: a real bounce is still reported as the peer\'s own reason', () => {
  assert.equal(reasonLoggedFor({ kind: 'bounce', reason: 'peer communication is not authorized' }),
    'peer communication is not authorized');
});

test('t-799: a bounce with no words still says something', () => {
  assert.equal(reasonLoggedFor({ kind: 'bounce' }), 'bounced');
});

test('t-799: an artifact_request reply is NOT reported as a bounce', () => {
  const reason = reasonLoggedFor({ kind: 'artifact_request', transfer_id: 't-1' });
  assert.notEqual(reason, 'bounced',
    'the peer did not refuse anything — calling this a bounce misreports what happened');
  assert.match(reason, /artifact_request/,
    'and the line names the reply that actually arrived, so the log can be read later');
});

test('t-799 control: putting "bounced" back for every non-ack reply is CAUGHT (removal-red)', () => {
  const mutated = SOURCE.replace(
    "reason: reply.kind === 'bounce' ? (reply.reason ?? 'bounced') : `unexpected reply to a task answer: ${reply.kind}`",
    "reason: reply.reason ?? 'bounced'");
  assert.notEqual(mutated, SOURCE, 'the mutation anchor must match the production line');
  assert.throws(
    () => {
      const reason = reasonLoggedFor({ kind: 'artifact_request', transfer_id: 't-1' }, mutated);
      assert.match(reason, /artifact_request/);
    },
    (e) => e instanceof assert.AssertionError,
    'with the narrowing gone, an artifact_request is logged as a bounce and the check must fail');
});
