// t-590: the scanner behind test/t590-english-literal-guard.test.cjs.
//
// Finds string literals in src/renderer + src/shared that would put ENGLISH in
// front of a user who picked another language: JSX text, the visible JSX
// attributes (title, aria-label, placeholder, alt, label…), and plain / template
// string literals that read as prose. It parses with the TypeScript compiler, so
// comments are never read, and it skips what never reaches a screen: i18n keys
// and t()/log/console arguments, type unions, imports, comparisons, class lists,
// CSS values, font stacks, paths and ids, and <Trans i18nKey> fallback children.
//
// scan(root) -> [{ file, line, kind, text }], `text` whitespace-collapsed with
// every template hole written as '…' (so an entry is stable across line moves).
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DIRS = ['src/renderer/src', 'src/shared'];

// Whole files that never render their literals to the user, by reason.
const SKIP_FILES = [
  [/\/i18n\/locales\//, 'the locale JSONs themselves'],
  [/\.d\.ts$/, 'type declarations'],
  [/\/hooks\/useHive\.ts$/, 'the boot prompt is written for the model'],
  [/\/realtime\/(session|tools|actions)\.ts$/, 'realtime voice: model instructions + tool schemas'],
  [/\/shared\/(claude|kimi|codex|grok)Commands\.ts$/, 'CLI command catalogs stay English (god, t-590 decision)'],
  [/\/store\/mockEvents\.ts$/, 'dev-only mock data'],
  [/\/puck\/copy\.ts$/, "the puck's pre-hello fallback: en.json's `stapler` section, pinned equal by t589-stapler"],
];

const VISIBLE_ATTRS = new Set(['title', 'aria-label', 'placeholder', 'alt', 'label', 'aria-description', 'tooltip', 'hint', 'description', 'emptyText']);
// Calls whose string arguments are never shown to the user.
const DEV_CALL = /^(console\.\w+|log|logLine|debugLog|devLog|warn|assert|require|t|i18n\.t|mainT|Trans|matchMedia|querySelector(All)?|getElementById|addEventListener|removeEventListener|dispatchEvent|new CustomEvent|getPropertyValue|setProperty|localStorage\.\w+|sessionStorage\.\w+|JSON\.parse)$/;

function isNoise(v) {
  if (/\[/.test(v)) return false;                                      // ANSI lines in a terminal ARE visible
  if (/^(inset |\d|solid |dashed |opacity |transform |linear-gradient|radial-gradient|rgba?\(|var\(--|cubic-bezier|translate)/.test(v)) return true;
  if (/(^|, )("?[A-Z][\w ]*"?, )+.*(monospace|sans-serif|serif|system-ui)/.test(v)) return true; // font stacks
  if (/\b\d+(px|ms|s|%|em|rem|vh|vw)\b/.test(v) && !/[a-z]{4,} [a-z]{4,} [a-z]{4,}/.test(v.replace(/\d+(px|ms|%|em|rem)/g, ''))) return true;
  if (/^(underline|none|auto|inherit|transparent)( |$)/.test(v)) return true;
  return false;
}

function looksEnglish(raw, jsx) {
  const v = raw.replace(/\s+/g, ' ').trim();
  if (v.length < 2 || !/[A-Za-z]{2}/.test(v) || isNoise(v)) return false;
  if (/^(https?:|\.{0,2}\/|@|#|data:|[\w.-]+\.(tsx?|json|png|svg|md|cjs|js)$)/.test(v)) return false;
  if (/^[a-z0-9]+([._:\/-][a-z0-9]+)+$/i.test(v) && !/ /.test(v)) return false;     // keys, ids, paths
  const toks = v.split(' ');
  if (toks.every((w) => /^[a-z0-9!:\-\[\]\/.%#()_,=>&*+]+$/.test(w)) && toks.some((w) => /-|:/.test(w))) return false; // class lists
  if (/[;{}]/.test(v) && /:\s*[\w#-]/.test(v)) return false;                                   // css
  const words = toks.filter((w) => /^[A-Za-z][A-Za-z'’]*[.,!?…:]?$/.test(w));
  // A SHOUTING label is English too: several caps words, or one of 5+ letters. Short
  // all-caps tokens (IDE, DIFF, PR, USD) are acronyms and pass.
  const caps = !/[a-z]/.test(v);
  if (caps) return words.length >= 2 ? words.some((w) => w.length > 2) : words.some((w) => w.replace(/[^A-Z]/g, '').length >= 5);
  if (jsx) return words.length >= 1;
  return words.length >= 2 && words.some((w) => /[aeiou]/i.test(w) && w.length > 2);
}

function scan(root) {
  const ts = require('typescript');
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name) && !SKIP_FILES.some(([r]) => r.test(p))) files.push(p);
    }
  };
  DIRS.forEach((d) => walk(path.join(root, d)));
  const hits = [];
  for (const file of files) {
    const rel = path.relative(root, file);
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const add = (node, text, kind) => hits.push({
      file: rel, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, kind,
      text: text.replace(/\s+/g, ' ').trim(),
    });
    const devContext = (node) => {
      for (let p = node.parent; p; p = p.parent) {
        if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression) {
          const callee = (ts.isNewExpression(p) ? 'new ' : '') + p.expression.getText().replace(/\s+/g, '');
          if (DEV_CALL.test(callee) || DEV_CALL.test(p.expression.getText())) return 'dev';
          if (ts.isNewExpression(p) && /Error$/.test(p.expression.getText())) return 'error';
        }
        if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p)) return 'dev';
        if (ts.isCallExpression(p) || ts.isJsxAttribute(p) || ts.isVariableDeclaration(p) ||
            ts.isPropertyAssignment(p) || ts.isReturnStatement(p) || ts.isArrayLiteralExpression(p)) break;
      }
      return null;
    };
    const visit = (node) => {
      if (ts.isJsxText(node)) {
        // <Trans i18nKey="…">fallback</Trans>: the key renders, the children never do.
        let inTrans = false;
        for (let el = node.parent; el && !ts.isFunctionLike(el); el = el.parent) {
          if (ts.isJsxElement(el) && el.openingElement.tagName.getText() === 'Trans' &&
              el.openingElement.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText() === 'i18nKey')) { inTrans = true; break; }
        }
        if (!inTrans && looksEnglish(node.text, true)) add(node, node.text, 'jsx-text');
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
        const p = node.parent;
        const text = ts.isTemplateExpression(node)
          ? node.head.text + node.templateSpans.map((s) => '…' + s.literal.text).join('')
          : node.text;
        const skip = (ts.isPropertyAssignment(p) && p.name === node) || ts.isElementAccessExpression(p) || ts.isCaseClause(p) ||
          (ts.isBinaryExpression(p) && /^(===|!==|==|!=|in)$/.test(p.operatorToken.getText())) ||
          ts.isJsxAttribute(p) && !VISIBLE_ATTRS.has(p.name.getText());
        if (!skip) {
          const ctx = devContext(node);
          const jsxAttr = ts.isJsxAttribute(p) || (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent));
          const attr = jsxAttr ? (ts.isJsxAttribute(p) ? p : p.parent).name.getText() : '';
          if (jsxAttr && !VISIBLE_ATTRS.has(attr)) { /* className, style, data-* … */ }
          else if (ctx === 'error') { if (looksEnglish(text, false)) add(node, text, 'error'); }
          else if (!ctx && looksEnglish(text, jsxAttr)) add(node, text, jsxAttr ? `attr:${attr}` : 'string');
        }
        if (ts.isTemplateExpression(node)) { node.templateSpans.forEach((s) => visit(s.expression)); return; }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
}

module.exports = { scan, SKIP_FILES, looksEnglish };
