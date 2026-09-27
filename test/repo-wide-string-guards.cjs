// t-750 — which tests are REPO-WIDE STRING GUARDS, decided structurally.
//
// The floor rule (t-687) says a card that touches a visible string enters with these
// guards already inside its universe, because no chain of adjacency computed FROM a
// feature can ever reach them. This module answers "which tests are those" by reading
// the AST, never by matching a file name: a name is a promise, and a guard renamed or
// a guard landed under a new name would walk straight past a name-based check.
//
// Two structural bases make a test unreachable from a feature's neighbourhood:
//
//   tree-scan   The test hands a SHARED ROOT to something that enumerates directories:
//               the repo itself, `src`, `src/main`, `src/renderer`, `src/renderer/src`,
//               `src/shared` or `test`. Everything anyone adds lands under one of those,
//               so the scan's subject includes files that do not exist yet and no file
//               points back at it. A scan of a folder strictly deeper than all of them —
//               `<root>/src/renderer/src/assets/cast/knight-rider` — is a feature's own
//               test and IS reachable from that feature.
//
//               Membership is the SCOPE a scan covers, never how its seed was spelled.
//               t-750 R1 (Oscar): the first cut asked whether the seed reduced to a
//               literal, and `t580-usage-tokens` (`path.join(root, dir)`, dir a loop
//               variable) and `t590-dwight-r3-i18n` (`path.join(ROOT, 'src')`) scan the
//               SAME `<root>/src` and got opposite verdicts. Deciding by spelling is the
//               same mistake as deciding by file name, which this module's own header
//               disclaims. A seed that cannot be reduced at all still counts AS a tree
//               scan — an unreadable seed fails towards being listed, never to silence.
//
//   locale-tree The test ENUMERATES a locale bundle: it applies a recursive walker to
//               a parsed `i18n/locales/*.json`. Its subject is every key that exists,
//               so a key added anywhere trips it. This is not "the test reads en.json"
//               — a test that asserts one named key is adjacent to the feature that
//               owns the key, and belongs to that feature. A walk over a NAMED SECTION
//               (`locale('en').updates`) is that feature's own test and does not count.
//
//               t-750 R2 (Oscar): the seed alternation listed `Object.entries` and
//               `Object.keys` and not `Object.values`, so `chill-mode`'s whole-bundle
//               walk was silently dropped. Same class as R1 — how the walk is written
//               deciding what it covers — so the alternation is pinned by a control
//               that requires the same verdict for all three spellings.
//
//   locale-set  The test enumerates the locale DIRECTORY (readdirSync), so a locale
//               added or removed anywhere is its subject.
//
// Helper functions are indexed by name and resolved to a FIXED POINT (t-747's lesson):
// whether a walker is seen must not depend on the order its helpers were declared, nor
// on whether it was written as a declaration, an arrow or a function expression.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const MANIFEST = 'test/fixtures/repo-wide-string-guards.json';
const LOCALES = 'i18n/locales';
const BASES = ['tree-scan', 'locale-set', 'locale-tree'];

const reEscape = (id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parse = (file) =>
  ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

// `forEachChild` STOPS at the first callback that returns a truthy value, so the
// callback must return nothing: `out.push(c)` returns the array length, which is
// truthy from the first child on, and a walk written that way visits exactly one.
const every = (node, fn) => {
  fn(node);
  node.forEachChild((c) => { every(c, fn); });
};

/** `path.join(__dirname, '..')` and nothing else: the repo root itself. */
const isRepoRoot = (e) => {
  if (!ts.isCallExpression(e)) return false;
  const c = e.expression;
  if (!ts.isPropertyAccessExpression(c) || !/^(join|resolve)$/.test(c.name.text)) return false;
  const [first, ...rest] = e.arguments;
  if (!first || !ts.isIdentifier(first) || first.text !== '__dirname') return false;
  return rest.every((a) => ts.isStringLiteral(a) && a.text === '..');
};

const textOf = (n) => n.getText();

/** A module (a local `require('./x.cjs')`) that enumerates directories anywhere in it. */
const moduleScansDirs = (() => {
  const seen = new Map();
  return (file) => {
    if (seen.has(file)) return seen.get(file);
    let scans = false;
    try {
      every(parse(file), (n) => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === 'readdirSync'
        ) scans = true;
      });
    } catch { scans = true; }                  // unreadable helper: fail towards listing, like every
                                               // other unknown here. The first cut answered `false`,
                                               // the one place the code inverted its own invariant.
    seen.set(file, scans);
    return scans;
  };
})();

const resolveLocal = (fromFile, spec) => {
  if (!spec.startsWith('.')) return null;
  const p = path.resolve(path.dirname(fromFile), spec);
  return [p, `${p}.cjs`, `${p}.js`].find((c) => fs.existsSync(c) && fs.statSync(c).isFile()) || null;
};

/**
 * What this file knows, by name:
 *   roots      identifiers bound to the repo root
 *   consts     identifiers bound to a string literal (so a seed can be reduced)
 *   fns        every named callable, however it was written
 *   dirScanners  names that enumerate directories (local or imported from a local helper)
 *   localeReaders names whose result is a parsed locale bundle
 */
function index(file) {
  const sf = parse(file);
  const roots = new Set();
  const consts = new Map();
  const fns = new Map();
  const dirScanners = new Set();
  const localeReaders = new Set();
  const localeValues = new Set();

  every(sf, (n) => {
    if (ts.isFunctionDeclaration(n) && n.name) fns.set(n.name.text, n);
    if (!ts.isVariableDeclaration(n) || !n.initializer) return;
    const init = n.initializer;
    if (ts.isIdentifier(n.name)) {
      if (isRepoRoot(init)) roots.add(n.name.text);
      if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) consts.set(n.name.text, init.text);
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) fns.set(n.name.text, init);
    }
    if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'require') {
      const spec = init.arguments[0];
      if (spec && ts.isStringLiteral(spec)) {
        const target = resolveLocal(file, spec.text);
        if (target && moduleScansDirs(target)) {
          if (ts.isObjectBindingPattern(n.name)) {
            for (const el of n.name.elements) if (ts.isIdentifier(el.name)) dirScanners.add(el.name.text);
          } else if (ts.isIdentifier(n.name)) dirScanners.add(n.name.text);
        }
      }
    }
  });

  // Identifiers that name the locale bundle: `const DIR = path.join(__dirname, '..',
  // 'src/renderer/src/i18n/locales')`. Resolved to a fixed point, because one such
  // name is routinely built out of another and declaration order must not decide.
  const localePaths = new Set();
  const pathBindings = new Map();
  const pathNodes = new Map();
  every(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return;
    const init = n.initializer;
    const isPathish = ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) ||
      ts.isTemplateExpression(init) ||
      (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) &&
        /^(join|resolve)$/.test(init.expression.name.text));
    if (isPathish) { pathBindings.set(n.name.text, textOf(init)); pathNodes.set(n.name.text, init); }
    // t-816: an initialiser that is just ANOTHER NAME — `const dir = __dirname;` — was not
    // "pathish", so the binding never entered pathNodes and scopeOf answered `rooted: false` for
    // every use of it. That is how t805-panel-stub-coverage came to enumerate test/ with
    // `require('node:fs').readdirSync(dir)` and appear in no guard listing at all: the callee name
    // matched fine, the ARGUMENT was what the detector could not follow. scopeOf already knows how
    // to resolve `__dirname` and any other path binding, so handing it the node is enough; a name
    // it cannot resolve still answers `rooted: false`, exactly as before.
    // Only pathNodes, deliberately: pathBindings feeds the locale fixed point below, which compares
    // TEXT, and adding bare names there would change locale detection while fixing scope
    // resolution. Two effects in one edit is how a guard's red stops attributing.
    else if (ts.isIdentifier(init)) pathNodes.set(n.name.text, init);
  });
  for (;;) {
    let grew = false;
    for (const [name, text] of pathBindings) {
      if (localePaths.has(name)) continue;
      if (text.includes(LOCALES) || [...localePaths].some((p) => new RegExp(`\\b${reEscape(p)}\\b`).test(text))) {
        localePaths.add(name); grew = true;
      }
    }
    if (!grew) break;
  }
  const namesLocales = (node) => {
    const t = textOf(node);
    return t.includes(LOCALES) || [...localePaths].some((p) => new RegExp(`\\b${reEscape(p)}\\b`).test(t));
  };

  // Local functions: do they enumerate directories? do they parse a locale bundle?
  for (const [name, node] of fns) {
    const body = textOf(node);
    if (/readdirSync\(/.test(body)) dirScanners.add(name);
    if (namesLocales(node) && /JSON\.parse\(/.test(body)) localeReaders.add(name);
  }

  // Values that hold a parsed locale bundle: `const en = locale('en')`, or the parse inline.
  every(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return;
    const init = n.initializer;
    if (!ts.isCallExpression(init)) return;
    const callee = init.expression;
    if (ts.isIdentifier(callee) && localeReaders.has(callee.text)) localeValues.add(n.name.text);
    if (
      ts.isPropertyAccessExpression(callee) && callee.name.text === 'parse' &&
      ts.isIdentifier(callee.expression) && callee.expression.text === 'JSON' &&
      namesLocales(init)
    ) localeValues.add(n.name.text);
  });

  return { sf, roots, consts, fns, pathNodes, dirScanners, localeReaders, localeValues, namesLocales };
}

/**
 * Recursive enumerators, to a fixed point: a function that walks a tree of values, or
 * one that calls such a function. Order of declaration must not decide the answer.
 */
function enumerators(fns) {
  const names = [...fns.keys()];
  const calleesOf = new Map();
  const seed = new Set();
  for (const [name, node] of fns) {
    const params = (node.parameters || []).filter((p) => ts.isIdentifier(p.name)).map((p) => p.name.text);
    const body = textOf(node);
    const called = new Set();
    every(node, (n) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) called.add(n.expression.text);
    });
    calleesOf.set(name, called);
    // Walks a tree of VALUES: recurses into itself, and reads the shape of its argument.
    const walksValues = params.some((p) =>
      new RegExp(`Object\\.(entries|keys|values)\\(\\s*${p}\\b|Array\\.isArray\\(\\s*${p}\\b`).test(body));
    if (called.has(name) && walksValues) seed.add(name);
  }
  const out = new Set(seed);
  for (;;) {                                  // fixed point: wrappers of an enumerator count too
    let grew = false;
    for (const name of names) {
      if (out.has(name)) continue;
      for (const c of calleesOf.get(name) || []) if (out.has(c)) { out.add(name); grew = true; break; }
    }
    if (!grew) break;
  }
  return out;
}

// Everything anyone adds lands under one of these, so a scan seeded at or above one of
// them has files that do not exist yet inside its subject.
const SHARED_ROOTS = [
  '', 'src', 'src/main', 'src/preload', 'src/renderer', 'src/renderer/src',
  'src/renderer/src/components', 'src/shared', 'test',
];

/** `a/b/../c` -> `a/c`; the repo root is the empty string. */
function normalize(segments) {
  const out = [];
  for (const seg of segments.join('/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}

/**
 * Where does this seed point, as a repo-relative path?
 *   { rooted: false }            not a path under this repo at all (a tmpdir, a fixture)
 *   { rooted: true, scope: null } under the repo, but built from something unreducible
 *   { rooted: true, scope: 'src/renderer' }
 * `__dirname` is the test directory, which is how a sweep over every test file is seeded.
 */
function scopeOf(node, ctx, seen = new Set()) {
  if (ts.isIdentifier(node)) {
    if (node.text === '__dirname') return { rooted: true, scope: 'test' };
    if (ctx.roots.has(node.text)) return { rooted: true, scope: '' };
    if (ctx.consts.has(node.text)) return { rooted: false };
    if (ctx.pathNodes.has(node.text) && !seen.has(node.text)) {
      return scopeOf(ctx.pathNodes.get(node.text), ctx, new Set([...seen, node.text]));
    }
    return { rooted: false };
  }
  if (!ts.isCallExpression(node)) return { rooted: false };
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !/^(join|resolve)$/.test(callee.name.text)) return { rooted: false };
  const [first, ...rest] = node.arguments;
  if (!first) return { rooted: false };
  const base = scopeOf(first, ctx, seen);
  if (!base.rooted) return { rooted: false };
  if (base.scope === null) return { rooted: true, scope: null };
  const segs = [base.scope];
  for (const r of rest) {
    if (ts.isStringLiteral(r) || ts.isNoSubstitutionTemplateLiteral(r)) segs.push(r.text);
    else if (ts.isIdentifier(r) && ctx.consts.has(r.text)) segs.push(ctx.consts.get(r.text));
    else return { rooted: true, scope: null };            // unreducible: counts as a tree scan
  }
  return { rooted: true, scope: normalize(segs) };
}

/** A scope is shared when it IS one of the shared roots, or contains one. */
const isSharedScope = (scope) =>
  scope === null || SHARED_ROOTS.some((r) => r === scope || r.startsWith(scope ? `${scope}/` : ''));

function basesFor(file) {
  const ctx = index(file);
  const enums = enumerators(ctx.fns);
  const bases = new Set();
  const why = {};
  const add = (basis, reason) => {
    bases.add(basis);
    (why[basis] ||= []).includes(reason) || why[basis].push(reason);
  };

  every(ctx.sf, (n) => {
    if (!ts.isCallExpression(n)) return;
    const callee = n.expression;
    const name = ts.isIdentifier(callee) ? callee.text
      : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    if (!name) return;

    // tree-scan: a directory enumerator handed a seed derived from the repo root
    if (ctx.dirScanners.has(name) || name === 'readdirSync') {
      for (const a of n.arguments) {
        const { rooted, scope } = scopeOf(a, ctx);
        if (!rooted || !isSharedScope(scope)) continue;   // a tmpdir, or a feature's own folder
        const where = scope === null ? 'unreducible seed' : scope ? `<root>/${scope}` : '<root>';
        add('tree-scan', `${name}(${textOf(a).replace(/\s+/g, ' ')}) → ${where}`);
      }
    }

    // locale-set: the locale DIRECTORY enumerated
    if (name === 'readdirSync' && n.arguments.some((a) => ctx.namesLocales(a))) {
      add('locale-set', `readdirSync(${textOf(n.arguments[0]).replace(/\s+/g, ' ')})`);
    }

    // locale-tree: an enumerator applied to a parsed locale bundle
    if (enums.has(name)) {
      for (const a of n.arguments) {
        // The bundle reaches the walker by name (`pathsOf(en)`) or straight from the
        // read that produced it (`flat(read('es-AR'))`). Both are the same fact.
        const isBundle =
          (ts.isIdentifier(a) && ctx.localeValues.has(a.text)) ||
          (ts.isCallExpression(a) && ts.isIdentifier(a.expression) && ctx.localeReaders.has(a.expression.text)) ||
          ctx.namesLocales(a);
        if (isBundle) add('locale-tree', `${name}(${textOf(a).replace(/\s+/g, ' ')})`);
      }
    }
  });

  return { bases: BASES.filter((b) => bases.has(b)), why };
}

/** Every repo-wide string guard in `<repoRoot>/test`, with the basis that makes it one. */
function detect(repoRoot) {
  const dir = path.join(repoRoot, 'test');
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.test.cjs'))
    .sort()
    .map((f) => ({ file: `test/${f}`, ...basesFor(path.join(dir, f)) }))
    .filter((r) => r.bases.length > 0);
}

/** The manifest as it is on disk, unrepaired: a broken one must fail, not be healed. */
function readManifest(repoRoot) {
  const file = path.join(repoRoot, MANIFEST);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(doc.guards) ? doc.guards : [];
}

/**
 * The manifest against the source, BOTH ways. Reading one direction only would let a
 * guard rot into silence (listed, no longer indexed against anything) without a word.
 */
function compare(repoRoot, detected, manifest) {
  const listed = new Map(manifest.map((g) => [g.file, g]));
  const measured = new Map(detected.map((g) => [g.file, g]));
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  return {
    empty: manifest.length === 0,
    unlisted: detected.filter((g) => !listed.has(g.file))
      .map((g) => `${g.file} [${g.bases.join('+')}] — ${Object.values(g.why).flat().join(', ')}`),
    gone: manifest.filter((g) => !fs.existsSync(path.join(repoRoot, g.file))).map((g) => g.file),
    vanished: manifest.filter((g) => fs.existsSync(path.join(repoRoot, g.file)) && !measured.has(g.file))
      .map((g) => `${g.file} (listed as ${(g.bases || []).join('+')}, now indexed against nothing)`),
    drifted: manifest.filter((g) => measured.has(g.file) && !same(g.bases || [], measured.get(g.file).bases))
      .map((g) => `${g.file}: manifest says ${(g.bases || []).join('+')}, source says ${measured.get(g.file).bases.join('+')}`),
  };
}

module.exports = { detect, basesFor, compare, readManifest, scopeOf, SHARED_ROOTS, BASES, MANIFEST };
