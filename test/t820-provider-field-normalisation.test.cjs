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

test('the apply rule is structural: only an unknown applies nothing', () => {
  const src = code(SITE);
  // An outcome that CARRIES a measured value applies it; `unknown` has no `persisted` field at
  // all, so it cannot. Pinning the rule rather than a list of states means a fourth state cannot
  // be added without answering this question — and it is the same invariant the module is built
  // on, reused as the apply rule.
  assert.match(src, /if \(outcome\.state === 'unknown'\) return;\s*\n\s*apply\(outcome\.persisted\);/);
  assert.equal(/outcome\.state === 'mirrored'\) return/.test(src), false,
    'returning on success is the bug: it left the typed value on screen and the trimmed one on disk');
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
