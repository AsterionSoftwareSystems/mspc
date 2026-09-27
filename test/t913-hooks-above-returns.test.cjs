'use strict';

/**
 * t-913 (repo-wide) — no hook may sit below a body-level `return` in any component.
 *
 * t-913 was one instance: a `useState` that drifted below `if (!snapshot?.enabled) return null;`,
 * and the cost was the whole app going black on Windows when Teams was toggled. The class is cheap
 * to close permanently, so this walks every renderer component and fails on the shape.
 *
 * WHY AN AST AND NOT A REGEX, which is the point god's own grep made for me: a regex has to
 * anticipate the call's spelling, and his attempt missed `useState<Record<string, string>>({})`
 * because of the generics. The parser does not care about spelling — `useState<T>(x)` and
 * `useState(x)` are the same CallExpression with the same identifier — so the guard cannot be
 * defeated by a type argument, a line break inside the parentheses, or a comment in the middle.
 *
 * WHAT COUNTS. A hook is an identifier matching /^use[A-Z]/ called in a component body, including
 * through `React.useState`. "Below a return" means a `return` at the TOP level of that function
 * body (or a single-statement `if (...) return ...`, the exact t-913 shape) with a hook call after
 * it in source order. A `return` inside a nested arrow or callback is not an early return of the
 * component, so nested functions are not descended into.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['src/renderer/src'];

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.tsx$/.test(entry.name)) out.push(full);
  }
  return out;
}

const isHookName = (name) => /^use[A-Z]/.test(name);

/** The hook identifier a call expression names, or null. Handles `useX` and `React.useX`. */
function hookNameOf(node) {
  if (!ts.isCallExpression(node)) return null;
  const e = node.expression;
  if (ts.isIdentifier(e) && isHookName(e.text)) return e.text;
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name) && isHookName(e.name.text)) return e.name.text;
  return null;
}

/** True when this top-level statement can return out of the component body. */
function isEarlyReturn(statement) {
  if (ts.isReturnStatement(statement)) return true;
  if (!ts.isIfStatement(statement) || !statement.thenStatement) return false;
  const then = statement.thenStatement;
  if (ts.isReturnStatement(then)) return true;
  return ts.isBlock(then) && then.statements.some(ts.isReturnStatement);
}

/** Every hook call inside a statement, skipping nested function bodies. */
function hooksIn(statement, sf, out) {
  const scan = (node) => {
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) return;
    const hook = hookNameOf(node);
    if (hook) out.push({ hook, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    ts.forEachChild(node, scan);
  };
  ts.forEachChild(statement, scan);
}

function findings() {
  const bad = [];
  for (const dir of DIRS) {
    for (const file of walkFiles(path.join(ROOT, dir))) {
      const source = fs.readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const visitFn = (fn) => {
        if (!fn.body || !ts.isBlock(fn.body)) return;
        let returnedAt = null;
        for (const statement of fn.body.statements) {
          if (returnedAt === null) {
            if (isEarlyReturn(statement)) {
              returnedAt = sf.getLineAndCharacterOfPosition(statement.getStart(sf)).line + 1;
            }
            continue;
          }
          const found = [];
          hooksIn(statement, sf, found);
          for (const f of found) bad.push({ file: path.relative(ROOT, file), ...f, returnedAt });
        }
      };
      const visit = (node) => {
        if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) visitFn(node);
        ts.forEachChild(node, visit);
      };
      ts.forEachChild(sf, visit);
    }
  }
  return bad;
}

test('t-913 (G1) no renderer component calls a hook below a body-level return', () => {
  const bad = findings();
  const report = bad.map((b) => `  ${b.file}:${b.line} — ${b.hook}() after the return at line ${b.returnedAt}`);
  assert.deepEqual(bad, [],
    `a hook below an early return is React error #300 and blanks the window (t-913):\n${report.join('\n')}`);
});

test('t-913 (G2) the guard is not vacuously green — it sees the generics that defeated a grep', () => {
  // The exact t-913 shape, INCLUDING the generic type argument whose spelling made a grep miss the
  // real one. If this stops being detected, G1 proves nothing.
  const sample = [
    'export function Bad({ on }: { on: boolean }) {',
    "  const [a, setA] = useState<string>('');",
    '  if (!on) return null;',
    '  const [b, setB] = useState<Record<string, string>>({});',
    '  return null;',
    '}'
  ].join('\n');
  const sf = ts.createSourceFile('sample.tsx', sample, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.body) {
      let returned = false;
      for (const st of node.body.statements) {
        if (!returned) { if (isEarlyReturn(st)) returned = true; continue; }
        hooksIn(st, sf, found);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  assert.deepEqual(found.map((f) => f.hook), ['useState'],
    'the generic call below the return must be seen');
});
