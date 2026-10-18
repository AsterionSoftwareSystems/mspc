'use strict';

/**
 * t-2036 — a REAL ESM loader for a handful of `src/main/*.ts` files, for the one
 * class of test `test/load-ts.cjs` cannot do: exercising code that dynamically
 * `import()`s a genuinely pure-ESM package.
 *
 * `load-ts.cjs` transpiles every file with `module: CommonJS`, and TypeScript's
 * `transpileModule` downgrades ANY `import()` call under that target to
 * `Promise.resolve(...).then(s => require(s))` — confirmed by direct probe. That
 * downgrade is invisible for a CJS fixture (`require()` loads it fine), but the
 * real `astral-scm` package (Stanley's t-2032) is `"type": "module"`, and
 * `require()` of a real ESM package throws `ERR_REQUIRE_ESM` (confirmed empirically
 * against `~/Escritorio/ASTRAL/dist/index.js`) where native `import()` succeeds.
 *
 * So `select.ts`'s own dynamic `import(astralModule)` call needs to reach Node's
 * REAL loader, unmodified. This file transpiles with `module: ESNext` instead
 * (which leaves `import()` completely untouched — verified: `transpileModule`
 * does not rewrite it under this target at all), walks and rewrites only the
 * STATIC relative imports (`import … from '../fs'` → `'../fs.mjs'`, textually, by
 * AST position — Node's ESM resolver requires an explicit extension for a
 * relative specifier), and writes the result to real `.mjs` files in a scratch
 * dir mirroring the source tree, so each file's relative imports keep resolving
 * to its siblings. A CJS test file (this whole suite is CJS) can still `import()`
 * the result natively — that is the one loophole `require()` does not have.
 *
 * Deliberately narrow: only follows RELATIVE imports (so node_modules/node: ones
 * are untouched and resolve normally), and only exists to serve this one test's
 * need — it is not a general bundler.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Rewrites every relative `import`/`export … from` specifier to end in `.mjs`,
 *  by exact AST string-literal position (so a specifier used as DATA elsewhere in
 *  the file, e.g. inside a string the code builds itself, is never touched).
 *  Dynamic `import(expr)` calls are left completely alone — they are exactly what
 *  this loader exists to preserve. Returns the resolved absolute path of every
 *  relative dependency found, so the caller can recurse. */
function rewriteRelativeImports(absPath, source) {
  const sf = ts.createSourceFile(absPath, source, ts.ScriptTarget.Latest, true);
  const deps = [];
  const edits = [];
  for (const stmt of sf.statements) {
    const hasSpecifier = ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt);
    if (!hasSpecifier || !stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    if (!spec.startsWith('.')) continue; // node_modules / node: — untouched, resolves normally
    const resolved = resolveRelative(absPath, spec);
    if (!resolved) throw new Error(`load-ts-esm: cannot resolve relative import "${spec}" from ${absPath}`);
    deps.push(resolved);
    // +1/-1: skip the literal's own quote characters, replace only the text between them.
    edits.push({ start: stmt.moduleSpecifier.getStart(sf) + 1, end: stmt.moduleSpecifier.getEnd() - 1, newText: `${spec}.mjs` });
  }
  let out = source;
  for (const e of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, e.start) + e.newText + out.slice(e.end);
  }
  return { rewritten: out, deps };
}

/**
 * Transpiles `entryRelPath` (relative to the repo root) and every local file it
 * statically imports, to real `.mjs` files under a fresh scratch directory that
 * mirrors the source tree (so sibling relative imports keep resolving). Returns
 * the entry file's path — `await import(result.path)` loads it with Node's real
 * ESM loader, so a dynamic `import()` inside it reaches the real module system.
 * Caller must call `result.cleanup()` when done.
 */
function loadAsEsm(entryRelPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-ts-esm-'));
  const written = new Map(); // absPath (source) -> absPath (written .mjs)

  // Named `processFile`, deliberately NOT `process` — that would shadow the
  // global Node `process` object, which the diagnostics formatter below needs.
  function processFile(absPath) {
    const existing = written.get(absPath);
    if (existing) return existing;
    const rel = path.relative(ROOT, absPath).replace(/\.ts$/, '.mjs');
    const outAbs = path.join(tmpDir, rel);
    written.set(absPath, outAbs); // reserved before recursing — safe even if a cycle existed
    const source = fs.readFileSync(absPath, 'utf8');
    const { rewritten, deps } = rewriteRelativeImports(absPath, source);
    for (const dep of deps) processFile(dep);
    const { outputText, diagnostics } = ts.transpileModule(rewritten, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
      },
      fileName: absPath,
      reportDiagnostics: true
    });
    if (diagnostics && diagnostics.length) {
      throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => process.cwd(), getCanonicalFileName: (n) => n, getNewLine: () => '\n'
      }));
    }
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, outputText, 'utf8');
    return outAbs;
  }

  const entryAbs = path.resolve(ROOT, entryRelPath);
  const outPath = processFile(entryAbs);
  return { path: outPath, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

module.exports = { loadAsEsm };
