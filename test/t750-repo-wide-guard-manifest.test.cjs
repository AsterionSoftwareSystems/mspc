// t-750 — the manifest of repo-wide string guards is checked against the source.
//
// Floor rule t-687: a card that touches a visible string enters with the repo-wide
// guards already inside its universe, and that set is READ from a fixed list rather
// than remembered. A list of this size that only grows goes stale exactly the way the
// adjacency it replaces does — so the list is not trusted here, it is MEASURED against
// the tree on every run (test/repo-wide-string-guards.cjs, AST, never a name match).
//
// Both directions are checked. A guard that lands unlisted is the failure the rule
// exists for; a guard that is listed but no longer indexed against anything is the
// same failure wearing the opposite sign, and it is the quieter of the two.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { detect, compare, readManifest, SHARED_ROOTS, MANIFEST } = require('./repo-wide-string-guards.cjs');

const ROOT = path.join(__dirname, '..');
const fix = (name, body) => `${name}\n${body}`;

// One pass over the tree, shared by the two checks that read it: the scan parses every
// test file, and running it twice would buy nothing but seconds off every suite.
const MEASURED = detect(ROOT);

test('every repo-wide string guard in the tree is in the manifest', (t) => {
  const manifest = readManifest(ROOT);
  const detected = MEASURED;
  const r = compare(ROOT, detected, manifest);
  t.diagnostic(`${detected.length} repo-wide guard(s) measured, ${manifest.length} listed in ${MANIFEST}`);
  assert.deepEqual(r.unlisted, [],
    `Repo-wide guard(s) not in ${MANIFEST}. They are indexed against the whole tree or the whole locale bundle, so no card can reach them by adjacency — add them to the manifest with the basis measured here:`);
});

test('every manifest entry is still a guard of that class, and its file is still there', () => {
  const manifest = readManifest(ROOT);
  const r = compare(ROOT, MEASURED, manifest);
  assert.deepEqual(r.gone, [], `${MANIFEST} points at file(s) that no longer exist:`);
  assert.deepEqual(r.vanished, [],
    'Listed guard(s) that no longer scan the tree or enumerate a bundle. Either the guard was weakened — the quiet way this class dies — or it moved, and the entry is stale:');
  assert.deepEqual(r.drifted, [], 'Listed basis disagrees with the source:');
});

test('the manifest is not empty', () => {
  const manifest = readManifest(ROOT);
  assert.ok(manifest.length > 0, `${MANIFEST} is empty — an empty list passes every comparison and guards nothing`);
  for (const g of manifest) {
    assert.ok(typeof g.file === 'string' && g.file.startsWith('test/'), `entry without a test file: ${JSON.stringify(g)}`);
    assert.ok(Array.isArray(g.bases) && g.bases.length > 0, `entry without a basis: ${g.file}`);
    assert.ok(typeof g.note === 'string' && g.note.length > 20, `entry without a note saying what puts it here: ${g.file}`);
  }
});

// --- controls: the checks above can go red, and go red for the right reason --------
//
// A check nobody has seen fail is a claim, not a guard. Each control builds a small
// tree, runs the REAL detector and the REAL comparison over it, and pins both signs:
// the failure it must produce, and the pass it must produce once the cause is removed.

/** A throwaway repo: `test/` plus a locale bundle, so the detector has something to read. */
function scratchRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't750-'));
  const locales = path.join(root, 'src/renderer/src/i18n/locales');
  fs.mkdirSync(locales, { recursive: true });
  fs.mkdirSync(path.join(root, 'test'), { recursive: true });
  fs.writeFileSync(path.join(locales, 'en.json'), JSON.stringify({ app: { title: 'Munder Difflin' } }, null, 2));
  fs.writeFileSync(path.join(locales, 'ar.json'), JSON.stringify({ app: { title: 'ماندر ديفلين' } }, null, 2));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, 'test', name), body);
  return root;
}

const A_GUARD = fix('// enumerates the whole bundle: a key added anywhere is its subject', `
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const locale = (code) => JSON.parse(fs.readFileSync(path.join(root, \`src/renderer/src/i18n/locales/\${code}.json\`), 'utf8'));
function leaves(node, prefix = '') {
  if (node && typeof node === 'object') return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? \`\${prefix}.\${k}\` : k));
  return [[prefix, node]];
}
const pathsOf = (o) => new Map(leaves(o));
const en = locale('en');
const ar = locale('ar');
module.exports = { en, ar, pathsOf: pathsOf(en), other: pathsOf(ar) };
`);

const A_FEATURE_TEST = fix('// reads ONE named key: adjacent to the feature that owns it', `
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
module.exports = en.app.title;
`);

const A_FEATURE_SCAN = fix('// scans ONE fixed subtree of its own feature', `
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const CAST = 'src/renderer/src/assets/cast/knight-rider';
const walk = (d) => fs.readdirSync(d).flatMap((e) => (e.includes('.') ? [e] : walk(path.join(d, e))));
module.exports = walk(path.join(ROOT, CAST));
`);

test('a repo-wide guard that lands unlisted turns the check RED — and the same harness is GREEN once it is listed', () => {
  const root = scratchRepo({ 'new-guard.test.cjs': A_GUARD });
  const detected = detect(root);
  // positive control first: if the detector cannot see the guard at all, a red below
  // would prove nothing, and a green would be the vacuous kind.
  assert.deepEqual(detected.map((g) => g.file), ['test/new-guard.test.cjs'], 'the detector must see the planted guard');
  assert.deepEqual(detected[0].bases, ['locale-tree']);

  const red = compare(root, detected, [{ file: 'test/somewhere-else.test.cjs', bases: ['tree-scan'], note: 'x'.repeat(30) }]);
  assert.equal(red.unlisted.length, 1, 'an unlisted guard must be reported');
  assert.match(red.unlisted[0], /new-guard\.test\.cjs \[locale-tree\]/);

  const green = compare(root, detected, [{ file: 'test/new-guard.test.cjs', bases: ['locale-tree'], note: 'x'.repeat(30) }]);
  assert.deepEqual([green.unlisted, green.drifted, green.vanished, green.gone], [[], [], [], []],
    'listing it is the whole fix: nothing else may still be red');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a manifest entry pointing at a file that is gone turns the check RED', () => {
  const root = scratchRepo({ 'new-guard.test.cjs': A_GUARD });
  const r = compare(root, detect(root), [
    { file: 'test/new-guard.test.cjs', bases: ['locale-tree'], note: 'x'.repeat(30) },
    { file: 'test/deleted-guard.test.cjs', bases: ['tree-scan'], note: 'x'.repeat(30) },
  ]);
  assert.deepEqual(r.gone, ['test/deleted-guard.test.cjs']);
  assert.deepEqual(r.unlisted, [], 'and it must not be confused with the other direction');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a guard weakened until it is indexed against nothing turns the check RED', () => {
  const root = scratchRepo({ 'new-guard.test.cjs': A_FEATURE_TEST });   // same name, gutted body
  const r = compare(root, detect(root), [{ file: 'test/new-guard.test.cjs', bases: ['locale-tree'], note: 'x'.repeat(30) }]);
  assert.equal(r.vanished.length, 1, 'a listed guard that stopped enumerating must be reported');
  assert.match(r.vanished[0], /new-guard\.test\.cjs \(listed as locale-tree/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('an empty manifest turns the check RED instead of passing every comparison', () => {
  const root = scratchRepo({ 'new-guard.test.cjs': A_GUARD });
  const r = compare(root, detect(root), []);
  assert.equal(r.empty, true);
  assert.equal(r.unlisted.length, 1, 'an empty manifest must also leave the real guard unlisted, not silent');
  fs.rmSync(root, { recursive: true, force: true });
});

test('the detector does NOT flag a test that reads one named key, nor one that scans its own feature folder', () => {
  const root = scratchRepo({ 'feature-key.test.cjs': A_FEATURE_TEST, 'feature-scan.test.cjs': A_FEATURE_SCAN });
  // Vacuity guard: these two must really be doing what makes them tempting, or their
  // absence below says nothing at all.
  const key = fs.readFileSync(path.join(root, 'test/feature-key.test.cjs'), 'utf8');
  const scan = fs.readFileSync(path.join(root, 'test/feature-scan.test.cjs'), 'utf8');
  assert.match(key, /i18n\/locales\/en\.json/, 'the control must really read a locale file');
  assert.match(scan, /readdirSync\(/, 'the control must really enumerate a directory');
  assert.match(scan, /walk\(path\.join\(ROOT, CAST\)\)/, 'seeded at a subtree that reduces to a literal');

  assert.deepEqual(detect(root), [], 'neither is indexed against the whole tree or the whole bundle');
  fs.rmSync(root, { recursive: true, force: true });
});

// t-750 R1 (Oscar): the first cut decided membership by whether the seed reduced to a
// literal, so two real files scanning the SAME `<root>/src` — one through a loop
// variable, one through a string — got opposite verdicts. Deciding by spelling is the
// mistake the header disclaims for file names. Same scope must mean same verdict.
test('the same scope spelled two ways gets the same verdict', () => {
  const sweep = (seed) => fix('// walks whatever it is handed', `
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const DIRS = ['src'];
const walk = (d) => fs.readdirSync(d).flatMap((e) => (e.includes('.') ? [e] : walk(path.join(d, e))));
module.exports = ${seed};
`);
  const root = scratchRepo({
    'by-literal.test.cjs': sweep("walk(path.join(root, 'src'))"),
    'by-variable.test.cjs': sweep('DIRS.flatMap((dir) => walk(path.join(root, dir)))'),
  });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  const verdicts = Object.fromEntries(detect(root).map((g) => [g.file, g.bases.join('+')]));
  assert.deepEqual(verdicts, {
    'test/by-literal.test.cjs': 'tree-scan',
    'test/by-variable.test.cjs': 'tree-scan',
  }, 'both scan <root>/src; only the spelling differs');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a sweep over every test file counts, however its seed is written', () => {
  const root = scratchRepo({
    'sweep-tests.test.cjs': fix('// every test file in the repo is its subject', `
const fs = require('node:fs');
const path = require('node:path');
module.exports = fs.readdirSync(__dirname).filter((n) => n.endsWith('.test.cjs'));
`),
  });
  assert.deepEqual(detect(root).map((g) => [g.file, g.bases]), [['test/sweep-tests.test.cjs', ['tree-scan']]],
    '`__dirname` IS the test directory: a shared root, not a feature folder');
  fs.rmSync(root, { recursive: true, force: true });
});

test('the shared roots are the ones everything new lands under, and nothing deeper', () => {
  assert.deepEqual(SHARED_ROOTS, [
    '', 'src', 'src/main', 'src/preload', 'src/renderer', 'src/renderer/src',
    'src/renderer/src/components', 'src/shared', 'test',
  ], 'widening this list widens the manifest: it is a decision, not a detail');
  // This pins the list against DRIFT. It cannot tell that the list is INCOMPLETE —
  // no assertion here can, which is why a root missing from it is the quiet failure
  // (t-750 R2: `src/preload` was absent while `src/main` and `src/shared` were there).
});

// t-750 R2 (Oscar), the locale-side twin of the spelling control above: the seed
// alternation held `entries` and `keys` but not `values`, so a whole-bundle walk
// written with `Object.values` was not an enumerator and `chill-mode` was silenced.
// How a walk is written must not decide what it covers.
test('a whole-bundle walk gets the same verdict however the walk is written', () => {
  const walker = (how) => fix('// walks the whole bundle', `
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const locale = (code) => JSON.parse(fs.readFileSync(path.join(root, \`src/renderer/src/i18n/locales/\${code}.json\`), 'utf8'));
${how}
module.exports = flat(locale('en'));
`);
  const spellings = {
    'by-values.test.cjs': "const flat = (o) => Object.values(o).flatMap((v) => (typeof v === 'object' ? flat(v) : [v]));",
    'by-entries.test.cjs': "const flat = (o) => Object.entries(o).flatMap(([, v]) => (typeof v === 'object' ? flat(v) : [v]));",
    'by-keys.test.cjs': "const flat = (o) => Object.keys(o).flatMap((k) => (typeof o[k] === 'object' ? flat(o[k]) : [o[k]]));",
  };
  const root = scratchRepo(Object.fromEntries(Object.entries(spellings).map(([f, how]) => [f, walker(how)])));
  assert.deepEqual(Object.fromEntries(detect(root).map((g) => [g.file, g.bases.join('+')])), {
    'test/by-values.test.cjs': 'locale-tree',
    'test/by-entries.test.cjs': 'locale-tree',
    'test/by-keys.test.cjs': 'locale-tree',
  }, 'three spellings of one walk over the whole bundle');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a seed the detector cannot reduce to a literal subtree counts AS a tree scan (fails towards being listed)', () => {
  const unreducible = fix('// the scanned dirs come from a list: unreadable seed, listed anyway', `
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const DIRS = ['src', 'test'];
const walk = (d) => fs.readdirSync(d).flatMap((e) => (e.includes('.') ? [e] : walk(path.join(d, e))));
module.exports = DIRS.flatMap((dir) => walk(path.join(root, dir)));
`);
  const root = scratchRepo({ 'sweep.test.cjs': unreducible });
  assert.deepEqual(detect(root).map((g) => [g.file, g.bases]), [['test/sweep.test.cjs', ['tree-scan']]]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('t-816: a directory seed held in a plain ALIAS is followed (`const dir = __dirname`)', () => {
  // The detector followed `const DIR = path.join(__dirname, 'x')` and every string/template form,
  // but an initialiser that is just ANOTHER NAME was not "pathish", so the binding never entered
  // pathNodes and scopeOf answered `rooted: false` for every use of it. The callee name matched
  // perfectly; the ARGUMENT was what could not be followed. Two real guards were invisible because
  // of it — t805-panel-stub-coverage and t874-no-self-satisfying-test, both enumerating test/ — and
  // being invisible here means being absent from the manifest, which is the one place a human looks
  // to know whether a guard covers a file they just added. (Dwight's finding, Jim verified it in
  // t814-gate-jim.md; the second file was found by this fix rather than by the report.)
  const aliased = fix('// enumerates test/ through an alias of __dirname', `
const dir = __dirname;
module.exports = require('node:fs').readdirSync(dir).filter((f) => f.endsWith('.test.cjs'));
`);
  const root = scratchRepo({ 'aliased.test.cjs': aliased });
  assert.deepEqual(detect(root).map((g) => [g.file, g.bases]), [['test/aliased.test.cjs', ['tree-scan']]],
    'an alias of __dirname must resolve, and the inline require() form must not hide the call');
  // The reason it is written with `require('node:fs').readdirSync` inline: that is the exact
  // spelling of the file that went missing, and a fixture that imports fs at the top would pass
  // even with the bug present — the alias is the cause, but the inline form is what made the
  // original report look like it was about require().
  assert.deepEqual(detect(root)[0].why['tree-scan'], ['readdirSync(dir) → <root>/test'],
    'and the reason names the seed it resolved, so a human can check the reduction');
  fs.rmSync(root, { recursive: true, force: true });
});

test('t-816 control: an alias that does NOT reach the repo root is still not a tree scan', () => {
  // The fix must not turn every alias into a listing. A seed under the OS temp dir is a feature's
  // own scratch space, not a shared root, and it stayed out before this change and must stay out.
  const scratch = fix('// enumerates a temp dir through an alias: not a shared root', `
const fs = require('node:fs');
const os = require('node:os');
const dir = os.tmpdir();
module.exports = fs.readdirSync(dir);
`);
  const root = scratchRepo({ 'tmpscan.test.cjs': scratch });
  assert.deepEqual(detect(root), [], 'an alias of a non-root seed must not become a repo-wide guard');
  fs.rmSync(root, { recursive: true, force: true });
});
