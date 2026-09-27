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
const { createIndexContext } = require('./indexTeamModuleVars.cjs');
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

/**
 * The contents of the two sets AT THE MOMENT the signing set is handed to the module.
 *
 * Kelly's gate mutant on the t-764/t-799 rebase is why this reads the whole prelude and not the two
 * declaration lines: she widened the set on the line BEFORE the hand-off, and a guard that lifts only
 * `const envelopeFeatures = new Set([...])` and evaluates it in isolation cannot see that. What the
 * response leg signs with is not what the declaration said — it is what the set HOLDS when
 * `teamEnvelopeFeatures` starts pointing at it. So take every statement from the declaration through
 * the hand-off and run them.
 */
function signingSetAtHandOff(source = SOURCE) {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let fn = null;
  const find = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.name.text === 'startTeamLink') fn = n;
    ts.forEachChild(n, find);
  };
  find(sf);
  assert.ok(fn && fn.body, 'startTeamLink not found by AST — moved or renamed?');

  const stmts = fn.body.statements;
  const declAt = stmts.findIndex((st) => ts.isVariableStatement(st) && /\benvelopeFeatures\b/.test(st.getText(sf)));
  const aliasAt = stmts.findIndex((st) => ts.isExpressionStatement(st) && /^\s*teamEnvelopeFeatures\s*=/.test(st.getText(sf)));
  const gatewayAt = stmts.findIndex((st) => ts.isVariableStatement(st) && /\bgatewayFeatures\b/.test(st.getText(sf)));
  assert.ok(declAt >= 0, 'startTeamLink must still build the envelope signing set');
  assert.ok(aliasAt >= 0, 'startTeamLink must still hand the signing set to the module handle');
  assert.ok(gatewayAt >= 0, 'startTeamLink must still build the gateway announcement set');
  assert.ok(aliasAt > declAt, 'the hand-off has to come after the set it hands off');

  const slice = stmts.slice(declAt, Math.max(aliasAt, gatewayAt) + 1).map((st) => st.getText(sf)).join('\n');
  const tail = '\ncaptured.signing = [...teamEnvelopeFeatures];\ncaptured.gateway = [...gatewayFeatures];';
  // t-778: seeded from index.ts's derived module handles; the named values below still win.
  const context = createIndexContext({ STATUS_FEATURE: 'status-v1', teamEnvelopeFeatures: null, captured: {}, Set, Date, console });
  vm.runInContext(transpile(slice + tail), context);
  return context.captured;
}

test('t-799/t-797: the gateway announces STATUS_FEATURE, and the set handed to the signing leg does NOT carry it', () => {
  const { signing, gateway } = signingSetAtHandOff();
  assert.ok(gateway.includes('status-v1'), 'the gateway announces the status capability (t-799)');
  assert.equal(signing.includes('status-v1'), false,
    'the set the response leg SIGNS with must not claim a capability: widen it — by unifying the two '
    + 'declarations OR by an .add() anywhere before the hand-off — and every signed task answer starts '
    + 'vouching for status support it was never asked about');
  assert.ok(signing.includes('envelope-v1'), 'and it still carries the envelope version it always did');
});

// The hand-off is an ALIAS, not a copy: `teamEnvelopeFeatures = envelopeFeatures` leaves one Set with
// two names, so a widening AFTER the hand-off reaches the signing leg just as surely as one before it.
// Nothing in production needs to mutate either handle, so the honest invariant is that the signing set
// is built once and never grows.
//
// WHERE THE PRELUDE ABOVE ACTUALLY STOPS, corrected by Kelly's gate measurements: not at the hand-off,
// but at the END of the slice it evaluates — which runs through the `gatewayFeatures` declaration, and
// that sits AFTER the hand-off. So anything in that stretch is covered whatever shape it takes: a
// third-variable alias or a callback immediately after the hand-off both go red there (her R1 and R3),
// though an earlier version of this comment claimed they would survive.
//
// The residual is narrower than that, and real: a mutation laundered through a third variable FAR past
// the slice — at the signing site itself — is outside both guards. Measured, not guessed.
// One trap for whoever tries it: that mutant also turns ~14 t797 tests red, but those are COLLATERAL,
// not detection — the t797 vm slice has no STATUS_FEATURE, so its poll throws. An unrelated test
// exploding is not a guard catching anything, and must not be counted as one.
test('t-799/t-797: nothing widens the signing set after it is built', () => {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  const MUTATORS = new Set(['add', 'delete', 'clear']);
  const HANDLES = new Set(['envelopeFeatures', 'teamEnvelopeFeatures']);
  const found = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const receiver = n.expression.expression;
      if (ts.isIdentifier(receiver) && HANDLES.has(receiver.text) && MUTATORS.has(n.expression.name.text)) {
        found.push(receiver.text + '.' + n.expression.name.text + '()');
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.deepEqual(found, [],
    'the signing set is built once at its declaration and never mutated: it and teamEnvelopeFeatures '
    + 'are the SAME Set, so any add()/delete() on either one rewrites what this machine signs with');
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
  // t-778: same seeding for the second context in this file.
  const context = createIndexContext({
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
