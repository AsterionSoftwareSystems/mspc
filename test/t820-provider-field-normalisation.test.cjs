'use strict';

/**
 * t-820 — the two findings the t-773 phase-3 gate left behind.
 *
 * N3 (KELLY): `normalised()` trims every entry of a provider map, and NO TEST EVER EXECUTED ITS
 * BODY. The only thing holding it was a source assertion counting `...normalised(` occurrences,
 * which measures spelling. Kelly removed the `.trim()` and the suite stayed green.
 *
 * Measured again on main 7aa29dced before touching anything, because a finding is a claim about a
 * tree and this one was a day old: with the trim removed, 101/101 green across EVERY suite that
 * reads `AiEnginesSettings` (settings-one-save, t773-provider, t590-dwight-r3-i18n,
 * t771-fail-open-revoke, t471-hover-feedback). The premise held.
 *
 * The fix is not "add a test". A decision a mutation test cannot reach is a decision nothing is
 * defending, and this one sat in a component closure where only a regex could see it — which is
 * the exact reason this pilot moved decisions into pure modules. It was simply missed. So
 * `normalised` moves to `providerSettingMirror.ts` and gets tested through its behaviour, and
 * removing the trim now fells named tests.
 *
 * MINE (from the same gate): `applyOutcome` RETURNED ON SUCCESS and applied nothing. The inputs
 * are controlled, so the state holds what was TYPED while the save writes `value.trim()`. Typing
 * "  x  " and blurring stored `x` and left `  x  ` on screen — permanently, with no warning. The
 * happy path was the one that lied, which is the defect this whole pilot exists to remove, only
 * pointing the other way.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const MODULE = path.join(ROOT, 'src/renderer/src/design/providerSettingMirror.ts');
const SITE = path.join(ROOT, 'src/renderer/src/components/AiEnginesSettings.tsx');

/** A mutation anchor that must match EXACTLY ONCE — `String.replace` silently takes the first. */
function replaceOnce(text, from, to) {
  const hits = text.split(from).length - 1;
  assert.equal(hits, 1, `the mutation anchor matched ${hits} places, not 1:\n${from}`);
  return text.replace(from, to);
}

function load(mutate) {
  const original = fs.readFileSync(MODULE, 'utf8');
  const text = mutate ? mutate(original) : original;
  assert.ok(!mutate || text !== original, 'the mutation matched nothing — its anchor has moved');
  const out = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
    },
    fileName: MODULE, reportDiagnostics: true
  });
  if (out.diagnostics?.length) {
    throw new Error(`the mutant does not compile:\n${ts.formatDiagnostics(out.diagnostics, {
      getCurrentDirectory: () => ROOT, getCanonicalFileName: (n) => n, getNewLine: () => '\n'
    })}`);
  }
  const m = new Module(MODULE, null);
  m.filename = MODULE;
  m.paths = Module._nodeModulePaths(path.dirname(MODULE));
  m._compile(out.outputText, MODULE);
  return m.exports;
}

// ─── N3: the body runs now ───────────────────────────────────────────────────

test('normalised trims every entry, not just the one being saved', () => {
  const { normalised } = load();
  assert.deepEqual(normalised({ a: '  x  ', b: 'y ', c: ' z' }), { a: 'x', b: 'y', c: 'z' });
});

test('REMOVAL-RED: without the trim, stored values keep the spaces around them', () => {
  const { normalised } = load((s) => replaceOnce(s,
    'out[k] = v?.trim() || undefined;', 'out[k] = v || undefined;'));
  assert.deepEqual(normalised({ a: '  x  ' }), { a: '  x  ' },
    'this is precisely what shipped: Kelly removed the trim and nothing went red');
});

test('whitespace-only and empty both collapse to undefined, the map\'s absent spelling', () => {
  const { normalised } = load();
  // `persistedIn` reads a missing key as "no override stored", so a field the operator blanked and
  // one they filled with spaces must arrive at the SAME answer. `''` would be a third state every
  // reader would then have to know about.
  assert.deepEqual(normalised({ a: '   ', b: '', c: undefined }), { a: undefined, b: undefined, c: undefined });
});

test('REMOVAL-RED: collapsing to empty string instead invents a third state', () => {
  const { normalised } = load((s) => replaceOnce(s,
    'out[k] = v?.trim() || undefined;', "out[k] = v?.trim() ?? undefined;"));
  assert.deepEqual(normalised({ a: '   ' }), { a: '' },
    "'' is not the absent spelling — a reader asking `=== undefined` would miss it");
});

test('an undefined entry does not throw — the map is Partial by type and in fact', () => {
  const { normalised } = load();
  assert.doesNotThrow(() => normalised({ a: undefined }));
});

test('REMOVAL-RED: dropping the optional chain throws on an absent entry', () => {
  const { normalised } = load((s) => replaceOnce(s,
    'out[k] = v?.trim() || undefined;', 'out[k] = v.trim() || undefined;'));
  assert.throws(() => normalised({ a: undefined }), TypeError);
});

// ─── The site uses the shared one, not a copy ────────────────────────────────

/** Comments describe removed mechanisms, so a source assertion must not read them. */
function code(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('the component imports normalised rather than keeping its own closure', () => {
  const src = code(SITE);
  assert.match(src, /import \{[^}]*\bnormalised\b[^}]*\} from '@\/design\/providerSettingMirror'/);
  assert.equal(/const normalised = \(/.test(src), false,
    'a local copy would put the decision back where no mutation test can reach it');
  assert.equal((src.match(/\.\.\.normalised\(/g) || []).length, 2,
    'both saves still normalise the whole map — the R4 ordering assumption stays removed');
});

// ─── The happy path applies what was stored ──────────────────────────────────

/**
 * t-820 S3 (Kelly, re-measuring MY fix) — the decision was pinned by SPELLING, so it did not hold.
 *
 * The component decided with `if (outcome.state === 'unknown') return; apply(outcome.persisted);`
 * and the only guard was a regex looking for that text. She inserted
 * `if (outcome.state == 'mirrored') return;` ABOVE it — the shipped bug, restored — and 111/111
 * stayed green: the regex still found its line further down. **My own N3 diagnosis, turned on my
 * own fix.** A regex cannot see a `return` inserted above the line it matches.
 *
 * The decision is `valueToApply` now, and these tests EXECUTE it in all three states.
 */

test('valueToApply: a success applies the value that was stored', () => {
  const { valueToApply } = load();
  assert.deepEqual(valueToApply({ state: 'mirrored', persisted: 'x' }), { value: 'x' });
});

test('valueToApply: a refusal applies the value that IS stored', () => {
  const { valueToApply } = load();
  assert.deepEqual(valueToApply({ state: 'refused', persisted: 'old', cause: 'EACCES' }), { value: 'old' });
});

test('valueToApply: a refusal with nothing stored applies that — a MEASURED absence', () => {
  // `{ value: undefined }`, not `undefined`. "No override is stored, the built-in default applies"
  // is a measurement and must reach the field; collapsing it into "apply nothing" would leave the
  // rejected text on screen, which is the defect this whole pilot exists to remove.
  const { valueToApply } = load();
  assert.deepEqual(valueToApply({ state: 'refused', persisted: undefined, cause: 'EACCES' }), { value: undefined });
});

test('valueToApply: an unknown applies NOTHING, and is distinguishable from the above', () => {
  const { valueToApply } = load();
  assert.equal(valueToApply({ state: 'unknown', cause: 'read failed' }), undefined);
  // The two must not share a spelling — that is the card's founding invariant.
  assert.notDeepEqual(
    valueToApply({ state: 'unknown', cause: 'x' }),
    valueToApply({ state: 'refused', persisted: undefined, cause: 'x' }));
});

test('REMOVAL-RED: deciding by state name instead of shape re-opens the success path', () => {
  const { valueToApply } = load((s) => replaceOnce(s,
    "return 'persisted' in outcome ? { value: outcome.persisted } : undefined;",
    "return outcome.state === 'refused' ? { value: outcome.persisted } : undefined;"));
  assert.equal(valueToApply({ state: 'mirrored', persisted: 'x' }), undefined,
    'this is the bug that shipped: the happy path applying nothing');
});

test('REMOVAL-RED: unwrapping the box makes a measured absence indistinguishable from unknown', () => {
  const { valueToApply } = load((s) => replaceOnce(s,
    "return 'persisted' in outcome ? { value: outcome.persisted } : undefined;",
    "return 'persisted' in outcome ? outcome.persisted : undefined;"));
  assert.equal(valueToApply({ state: 'refused', persisted: undefined, cause: 'x' }),
    valueToApply({ state: 'unknown', cause: 'x' }),
    'both become `undefined`, and the caller can no longer tell them apart');
});

test('the component names NO outcome state — so a return cannot be slipped in above one', () => {
  // The structural half of S3. A pure-function test cannot see an early `return` added to the
  // COMPONENT, so the component must hold no state logic at all to hide one behind: any mention
  // of the outcome's state here is itself the defect.
  //
  // THIS PIN WAS ITSELF EVADED THREE WAYS, which is why it forbids the WORD and not a form:
  //   - `const res = outcome; if (res.state == 'mirrored') return;`  (Angela, O1) — survived a
  //     count of the literal `outcome.state` with 42/42 green;
  //   - `outcome['state']`                                           (Kelly, S3b) — survived the
  //     tightened `/\b\w+\.state\b/` too;
  //   - `const { state } = outcome;`                                 (Kelly) — likewise.
  // Enumerating evasions loses: the fourth spelling is the one nobody listed. Every way of reading
  // that field has to write the identifier, so the identifier is what is forbidden. The declared
  // limit is a computed key (`outcome['st' + 'ate']`), which is not a shape refactoring drifts into.
  //
  // If a legitimate `state` ever needs to live in this file, that is NOT a reason to loosen this
  // line: move the decision into providerSettingMirror where a test can execute it, or narrow the
  // pin deliberately and say so here. A false positive is a red build somebody reads; a false
  // negative is Kelly's bug back, in green.
  const src = code(SITE);
  const named = src.match(/\bstate\b/g) || [];
  assert.deepEqual(named, [],
    'every state decision belongs in providerSettingMirror, where a test can execute it');
  assert.match(src, /const toApply = valueToApply\(outcome\);\s*\n\s*if \(toApply\) apply\(toApply\.value\);/);
});

test('mirrored carries the value that was actually written, so applying it is truthful', () => {
  // The claim the fix rests on. If `mirrored.persisted` were the TYPED value rather than the
  // written one, applying it would change nothing and the fix would be theatre.
  const { mirrorProviderSetting } = load();
  const writes = [];
  return mirrorProviderSetting({ opencode: 'x' }, {
    write: (patch) => { writes.push(patch); return Promise.resolve(patch); },
    read: () => { throw new Error('a success must not re-read'); },
    configKey: 'providerBaseUrls',
    field: 'opencode'
  }).then((outcome) => {
    assert.equal(outcome.state, 'mirrored');
    assert.equal(outcome.persisted, 'x', 'the trimmed value that went to disk, not what was typed');
    assert.deepEqual(writes, [{ opencode: 'x' }]);
  });
});

test('an unknown still claims neither value — the rule did not widen into it', () => {
  const { mirrorProviderSetting } = load();
  return mirrorProviderSetting({ opencode: 'x' }, {
    write: () => Promise.reject(new Error('refused')),
    read: () => { throw new Error('cannot read'); },
    configKey: 'providerBaseUrls',
    field: 'opencode'
  }).then((outcome) => {
    assert.equal(outcome.state, 'unknown');
    assert.equal('persisted' in outcome, false,
      'no value field at all — which is what makes `apply(outcome.persisted)` unreachable for it');
  });
});
