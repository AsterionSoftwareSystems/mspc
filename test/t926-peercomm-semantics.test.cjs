'use strict';

/**
 * t-926 — ONE semantics for `peerComm`, and a guard that keeps it.
 *
 * Kelly's advisory, found while gating t-921: `teamDialingAllowed()` read `peerComm !== false`
 * (absent = DIAL) while every other reader in main reads `=== true` (absent = off) — the send path,
 * the inbound guard, the routing extension, the artifact and status paths, and the `gates` object the
 * snapshot publishes to the sidebar. t-629c had already written the rule down when it made
 * `readConfig` merge `DEFAULT_TEAMS_CONFIG`: every capability gate needs a real boolean to compare
 * against.
 *
 * WHY IT MATTERS EVEN THOUGH PRODUCTION MERGES THE DEFAULT (said plainly, because the honest size of
 * a finding is part of it): `readConfig` returns `{...DEFAULT_TEAMS_CONFIG, ...cfg.teams}` and the
 * default is `false`, so a config.json MISSING the key reaches both readers as `false` and they
 * agree. Ryan's correction, and it matters: the merge fills a missing key, it does not VALIDATE a
 * present one. A persisted `"peerComm": null` — or the string `"false"` — survives the spread
 * untouched, and `null !== false` is TRUE, so the old gate really did dial on a config that the
 * snapshot was already publishing as off. "Never in production" holds for a valid boolean or a
 * missing key, not for a malformed one; A5 is that case. What the asymmetry actually bought was worse than a wrong answer: the two readers gave
 * DIFFERENT answers about the same config, so the sidebar could be told "peer communication is off
 * and blocking" while the beat was handshaking peers — and every harness that built a `teams` object
 * by hand got the loose gate, which is how the beat came to be tested with consent it never stated.
 *
 * So this file pins three things: the fixed truth table, the AGREEMENT between the two production
 * readers on the same config, and a parser-based guard that no reader in `src/main` may compare this
 * key against `false` again.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const INDEX_REL = 'src/main/index.ts';
const SOURCE = fs.readFileSync(path.join(ROOT, INDEX_REL), 'utf8');

function sliceFunctions(source, names, fileName = 'index.ts') {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) found.set(node.name.text, node.getText(sf));
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  for (const name of names) assert.ok(found.has(name), `${name} must still be a top-level function in ${fileName}`);
  return names.map((n) => found.get(n)).join('\n\n');
}

const GATE_SOURCE = sliceFunctions(SOURCE, ['teamDialingAllowed', 'teamsSnapshot']);

/**
 * Mount the two REAL readers over one config object, so "they agree" is a measurement and not a
 * reading of two source lines side by side.
 */
function readers(teams) {
  const context = createIndexContext({
    readConfig: () => ({ teams }),
    currentTeamPort: 53318,
    listTeamLanInterfaces: () => [],
    teamPairing: { listCandidates: () => [], listPending: () => [] },
    teamLink: {
      ensureSelf: () => ({ team_id: 'self', fingerprint: 'FP', host_name: 'fixture' }),
      currentCodename: () => 'Self', listPeers: () => ({}), peerHasValidRoleConfirmation: () => false
    }
  });
  vm.runInContext(ts.transpileModule(GATE_SOURCE, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  return {
    dialing: vm.runInContext('teamDialingAllowed()', context),
    published: vm.runInContext('teamsSnapshot().gates.peerComm', context)
  };
}

test('t-926 (A1) THE FIX: an absent peerComm does not authorise dialling', () => {
  // The whole finding in one assertion. A machine whose config never mentioned the switch was
  // handshaking peers and sweeping a /24 because "not false" was read as "yes".
  assert.equal(readers({}).dialing, false, 'absent consent is not consent');
  assert.equal(readers({ discovery: true }).dialing, false, 'and no neighbouring toggle grants it');
  assert.equal(readers(undefined).dialing, false, 'nor does a missing teams object');
});

test('t-926 (A2) CONTROL: explicit consent still dials, and false still stops', () => {
  // The other half: a fail-closed gate that never opens would take presence away from every paired
  // machine, which is the feature t-921 was opened for.
  assert.equal(readers({ peerComm: true }).dialing, true);
  assert.equal(readers({ peerComm: false }).dialing, false);
});

test('t-926 (A3) the emergency stop still wins over explicit consent', () => {
  assert.equal(readers({ peerComm: true, emergencyStop: true }).dialing, false);
  assert.equal(readers({ peerComm: true, emergencyStop: false }).dialing, true);
});

test('t-926 (A5) a persisted null — or any non-boolean — is not consent either', () => {
  // Ryan's probe on real on-disk configs. Each of these survives the default merge as itself, and the
  // old gate read every one of them as permission because none of them is literally `false`.
  for (const value of [null, 'false', 'true', 0, 1, '']) {
    const { dialing, published } = readers({ peerComm: value });
    assert.equal(dialing, false, `${JSON.stringify(value)} is not a boolean true and must not dial`);
    assert.equal(published, false, 'and both readers still say the same thing about it');
  }
});

test('t-926 (A4) THE COHERENCE: what the sidebar is TOLD and what the beat DOES agree', () => {
  // This is the defect stated as a person would meet it. `gates.peerComm` is what the snapshot
  // publishes, and the sidebar turns a false into "peer communication is off on this machine"
  // (t-890's comm-off diagnosis). With the old gate, an absent value published `false` — the screen
  // said it was off and blocking — while `teamDialingAllowed()` returned true and the beat kept
  // handshaking. One key, two answers, and the screen was the one that was wrong.
  for (const teams of [{}, { peerComm: true }, { peerComm: false }, { discovery: true }, undefined]) {
    const { dialing, published } = readers(teams);
    assert.equal(dialing, published,
      `the beat and the sidebar must read ${JSON.stringify(teams)} the same way`);
  }
});

// ── the guard: no reader in src/main may treat an absent peerComm as permission ──────────────────

/**
 * Every `<something>.peerComm` compared against a boolean literal, by AST.
 *
 * WHAT THIS SEES, stated because Ryan measured the edges rather than assuming them: a DIRECT
 * comparison of a `peerComm` property (or `['peerComm']`) against a literal, on either side, through
 * any number of parentheses. What it does NOT see: a value bound to a local first
 * (`const pc = cfg.peerComm; if (pc !== false)`), a destructured `{ peerComm }`, or a key reached
 * through a computed constant — it reads AST operands and resolves no bindings. G3 pins those as
 * measured blind spots instead of leaving the claim sounding total; the behavioural cases above are
 * what actually pin the production readers.
 */
function peerCommComparisons(source, fileName) {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const hits = [];
  const OPS = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && OPS.has(node.operatorToken.kind)) {
      // Either side may hold the property access; `false === x.peerComm` is the same claim written
      // backwards, and a guard that only looked left would be one refactor away from blind.
      // `(cfg.peerComm) !== false` is the same claim wearing brackets; a guard that stopped at the
      // parenthesis would be one formatter away from blind (Ryan's minimal control).
      const unwrap = (n) => (ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n);
      for (const [subject, other] of [[unwrap(node.left), unwrap(node.right)],
        [unwrap(node.right), unwrap(node.left)]]) {
        const reads = (ts.isPropertyAccessExpression(subject) && subject.name.text === 'peerComm')
          || (ts.isElementAccessExpression(subject) && ts.isStringLiteral(subject.argumentExpression)
            && subject.argumentExpression.text === 'peerComm');
        if (!reads) continue;
        hits.push({
          file: fileName,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          against: other.kind === ts.SyntaxKind.TrueKeyword ? 'true'
            : other.kind === ts.SyntaxKind.FalseKeyword ? 'false' : 'other',
          text: node.getText(sf).trim()
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return hits;
}

/** Every .ts file under src/main, so a new teamlink module is covered without an edit here. */
function mainSources(dir = path.join(ROOT, 'src/main'), out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) mainSources(abs, out);
    else if (entry.name.endsWith('.ts')) out.push(abs);
  }
  return out;
}

test('t-926 (G1) no reader in src/main compares peerComm against false', () => {
  // Forward-slash (t-2154): INDEX_REL is a forward-slash literal; path.relative uses the OS separator.
  const hits = mainSources().flatMap((abs) =>
    peerCommComparisons(fs.readFileSync(abs, 'utf8'), path.relative(ROOT, abs).split(path.sep).join('/')));
  // t-750's rule: a guard that finds nothing measures nothing. It has to prove it SAW the readers —
  // and specifically the one this card is about, whose line is the whole reason the guard exists.
  assert.ok(hits.length >= 8, `the guard has to actually find the readers (found ${hits.length})`);
  // And specifically INSIDE `teamDialingAllowed`, by source range rather than by text: the card is
  // about that function, and a guard that proved only "somewhere in index.ts" would stay green if the
  // gate's own read were moved out of reach of the walker.
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  let gateSpan = null;
  const findGate = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'teamDialingAllowed') {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      gateSpan = { start, end: sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1 };
    }
    ts.forEachChild(node, findGate);
  };
  ts.forEachChild(sf, findGate);
  assert.ok(gateSpan, 'teamDialingAllowed must still be a top-level function');
  const inGate = hits.filter((h) => h.file === INDEX_REL && h.line >= gateSpan.start && h.line <= gateSpan.end);
  assert.equal(inGate.length, 1, 'the gate reads the key exactly once, and the walker sees that read');
  assert.equal(inGate[0].against, 'true', 'and it compares it to true');
  const loose = hits.filter((h) => h.against !== 'true');
  assert.deepEqual(loose, [],
    'a peerComm read compared against anything but `true` treats an absent value as permission');
});

test('t-926 (G2) the guard is not vacuous: it names the shape this card removed', () => {
  // The executable witness — the guard detects the exact line that shipped, so a green G1 means the
  // shape is gone rather than that the walker cannot see it.
  const witness = 'function f(teams) { return teams?.emergencyStop !== true && teams?.peerComm !== false; }';
  const hits = peerCommComparisons(witness, 'witness.ts');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].against, 'false');
  // And the other direction, plus the reversed and indexed spellings, so the ban is on the claim and
  // not on one way of typing it.
  for (const source of ['const a = c.peerComm === false;', 'const b = false === c.peerComm;',
    "const d = c['peerComm'] !== false;"]) {
    assert.equal(peerCommComparisons(source, 'w.ts').filter((h) => h.against === 'false').length, 1, source);
  }
  assert.deepEqual(peerCommComparisons('const ok = c.peerComm === true;', 'w.ts').map((h) => h.against), ['true']);
});

test('t-926 (G3) the guard\'s reach is measured, not claimed: aliases and destructuring are blind spots', () => {
  // Ryan's second correction. Each of these is a real way to write the defect and the walker reports
  // nothing for it, so the guard's promise is "no direct comparison against false", not "no reader can
  // ever treat absent as permission". Pinned rather than papered over: if someone later adds binding
  // resolution, these assertions are the ones that have to change, and they say what to change them to.
  const blind = [
    'function f(c) { const pc = c.peerComm; return pc !== false; }',
    'function f({ peerComm }) { return peerComm !== false; }',
    'const KEY = "peerComm"; function f(c) { return c[KEY] !== false; }'
  ];
  for (const source of blind) {
    assert.deepEqual(peerCommComparisons(source, 'blind.ts'), [], `still blind to: ${source}`);
  }
  // Parentheses, by contrast, are NOT a blind spot any more — that is the fix in this delta.
  assert.equal(peerCommComparisons('function f(c) { return (c.peerComm) !== false; }', 'p.ts')
    .filter((h) => h.against === 'false').length, 1);
  assert.equal(peerCommComparisons('function f(c) { return ((c.teams?.peerComm)) === ((true)); }', 'p.ts')
    .filter((h) => h.against === 'true').length, 1);
  // An object alias that still ends in `.peerComm` IS seen, which is the common refactor.
  assert.equal(peerCommComparisons('function f(c) { const t = c.teams; return t.peerComm !== false; }', 'a.ts')
    .filter((h) => h.against === 'false').length, 1);
});
