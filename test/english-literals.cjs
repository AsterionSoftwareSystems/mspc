// t-590: the scanner behind test/t590-english-literal-guard.test.cjs.
//
// Finds string literals in src/renderer + src/shared that would put ENGLISH in
// front of a user who picked another language. It parses with the TypeScript
// compiler, so comments are never read. What it reports:
//   - JSX text, and a literal inside a JSX {…} child — its ternary / && / ?? /
//     || branches included — both as TEXT (one word is enough);
//   - JSX attribute values: every attribute that is not on the NON_VISIBLE deny
//     list (className, style, key, href, variant…). Several words are English in
//     any such prop; one word only in a text-like prop (title, label, note, …);
//   - object properties with a text-like name ({ label: 'Delete' }), one word up;
//   - plain-DOM writes (S4d): `x.title = 'Close'` — also .textContent, .innerText,
//     .placeholder, .ariaLabel, .alt and any other text-like name — one word up; and
//     `x.setAttribute(name, '…')`, judged like the JSX attribute `name` (title,
//     aria-label, placeholder, alt: one word; data-*, class…: never). An assignment
//     to a NON_VISIBLE property (.className, .value, .id…) never counts;
//   - an argument of a UI call (S4d) — toast / notify / alert / confirm / prompt,
//     show / showX, setXError|Note|Msg|Message|Title|Label|Text|Hint —
//     one word up (toast('Saved!'), setError('Failed')). A setter is judged on the
//     LAST callee segment (S4e), so store.getState().setNote('Saved') counts too;
//     setXStatus does not (it writes an enum: setStatus('idle')). Title/Label/Text
//     setters are kept: a one-word enum there is rare and would show up as a new pair.
//     NOT covered: element-access writes (el['title'] = 'x'), rare in this tree;
//   - any other string / template literal that reads as prose (two words or more):
//     a bare one-word `const st = 'Saved'` stays out.
// What it skips: i18n keys and t()/log/console arguments, type unions, imports,
// comparisons, class lists, CSS values (a number counts as CSS only with a unit),
// font stacks, paths and ids, and <Trans i18nKey> fallback text at any depth.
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

// Attributes that never carry text a user reads (identifiers, enums, styling, wiring).
const NON_VISIBLE = new Set([
  'className', 'style', 'key', 'id', 'ref', 'role', 'type', 'href', 'src', 'srcSet', 'target', 'rel', 'name',
  'htmlFor', 'tabIndex', 'variant', 'size', 'tone', 'icon', 'color', 'accent', 'status', 'kind', 'mode', 'as',
  'direction', 'align', 'justify', 'width', 'height', 'viewBox', 'd', 'fill', 'stroke', 'transform', 'xmlns',
  'sandbox', 'referrerPolicy', 'loading', 'decoding', 'autoComplete', 'spellCheck', 'inputMode', 'pattern',
  'min', 'max', 'step', 'form', 'method', 'accept', 'dir', 'lang', 'i18nKey', 'ns', 'keyPrefix', 'character',
  'theme', 'skin', 'provider', 'model', 'value', 'defaultValue', 'placement', 'side', 'position', 'cursor',
  'shape', 'layout', 'section', 'tab', 'screen', 'route', 'path', 'rows', 'cols', 'wrap', 'draggable',
  'crossOrigin', 'allow', 'frameBorder', 'scrolling', 'filter', 'mask', 'clipPath', 'strokeWidth',
  'strokeLinecap', 'strokeLinejoin', 'gradientUnits', 'offset', 'stopColor', 'preserveAspectRatio',
]);
// data-* and onX are prefixes; data-tip is the exception — the app's cth-tip tooltips render it.
const nonVisibleAttr = (n) => NON_VISIBLE.has(n) || (/^data-/.test(n) && n !== 'data-tip') || /^on[A-Z]/.test(n) || /^aria-(hidden|controls|labelledby|describedby|owns|live|expanded|selected|checked|pressed|current|haspopup|modal|busy|level|posinset|setsize|orientation|sort|autocomplete|atomic|relevant|invalid|required|disabled|readonly|multiselectable|activedescendant|colcount|colindex|colspan|rowcount|rowindex|rowspan|errormessage|details|flowto|keyshortcuts|roledescription)$/.test(n);
// Props / properties whose value IS the words on screen, so one word is enough.
const TEXTY = /^(title|label|placeholder|alt|aria-label|aria-description|aria-valuetext|tooltip|hint|description|emptyText|emptyLabel|note|message|subtitle|heading|caption|text|confirmText|cancelText|confirmLabel|cancelLabel|buttonLabel|headline|detail|body|summary|tip|data-tip)$/;
// Calls whose string arguments are never shown to the user.
const DEV_CALL = /^(console\.\w+|log|logLine|debugLog|devLog|warn|assert|require|t|i18n\.t|mainT|Trans|matchMedia|querySelector(All)?|getElementById|addEventListener|removeEventListener|dispatchEvent|new CustomEvent|getPropertyValue|setProperty|localStorage\.\w+|sessionStorage\.\w+|JSON\.parse)$/;

function isNoise(v) {
  if (/\u001b\[/.test(v)) return false;                                      // ANSI lines in a terminal ARE visible
  if (/^(inset |solid |dashed |opacity |transform |linear-gradient|radial-gradient|rgba?\(|var\(--|cubic-bezier|translate)/.test(v)) return true;
  if (/^-?\d*\.?\d+(px|em|rem|%|ms|s|vh|vw|fr|deg|ch)?( -?\d*\.?\d+(px|em|rem|%|ms|s|vh|vw|fr|deg|ch)?)*$/.test(v)) return true; // bare numbers / CSS sizes
  if (/^\d*\.?\d+(px|em|rem|%|ms|s|vh|vw|fr|deg|ch)\b/.test(v) && !/[a-z]{3,} [a-z]{3,}/i.test(v.replace(/\d*\.?\d+(px|em|rem|%|ms|s|vh|vw|fr|deg|ch)\b/g, ''))) return true;
  // a CSS value: numbers with units plus CSS keywords only ('3px solid transparent', '0 0 0 1px')
  const CSS_WORDS = /^(solid|dashed|dotted|double|none|transparent|inset|auto|inherit|initial|currentColor|hidden|visible|normal|bold|italic|center|left|right|top|bottom|ease|linear|infinite|alternate|both|forwards|block|flex|grid|nowrap|pointer)$/;
  const rest = v.replace(/-?\d*\.?\d+(px|em|rem|%|ms|s|vh|vw|fr|deg|ch)?/g, ' ').replace(/[(),#]/g, ' ').split(/\s+/).filter(Boolean);
  if (/\d/.test(v) && rest.length && rest.every((w) => CSS_WORDS.test(w))) return true;
  if (/(^|, )("?[A-Z][\w ]*"?, )+.*(monospace|sans-serif|serif|system-ui)/.test(v)) return true; // font stacks
  if (/^(underline|transparent|inherit|auto)( |$)/.test(v)) return true;
  return false;
}

// Plain-DOM properties whose value is on screen (besides the TEXTY names).
const DOM_TEXT = /^(textContent|innerText|ariaLabel|ariaDescription|ariaValueText|ariaRoleDescription)$/;
// Calls that put their string arguments in front of the user (window.* stripped first).
const UI_CALL = /^(toast(\.\w+)?|notify|alert|confirm|prompt|show|show[A-Z]\w*)$/;
const UI_SETTER = /^set\w*(Error|Note|Msg|Message|Title|Label|Text|Hint)$/;   // on the last callee segment (S4e)

/** `oneWord`: a single English word is enough (JSX text, JSX {…} children, text-like props). */
function looksEnglish(raw, oneWord) {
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
  if (oneWord) return words.length >= 1;
  return words.length >= 2 && words.some((w) => /[aeiou]/i.test(w) && w.length > 2);
}

function scan(root) {
  const ts = require('typescript');
  const files = [];
  // Forward-slash (t-2154): SKIP_FILES' regexes and every caller's fixture pairs are written
  // with forward slashes; path.join/path.relative use the OS separator.
  const toSlash = (p) => p.split(path.sep).join('/');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name) && !SKIP_FILES.some(([r]) => r.test(toSlash(p)))) files.push(p);
    }
  };
  DIRS.forEach((d) => walk(path.join(root, d)));
  const hits = [];
  for (const file of files) {
    const rel = toSlash(path.relative(root, file));
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const add = (node, text, kind) => hits.push({
      file: rel, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, kind,
      text: text.replace(/\s+/g, ' ').trim(),
    });
    const inTrans = (node) => {
      for (let el = node.parent; el && !ts.isFunctionLike(el); el = el.parent) {
        if (ts.isJsxElement(el) && el.openingElement.tagName.getText() === 'Trans' &&
            el.openingElement.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText() === 'i18nKey')) return true;
      }
      return false;
    };
    // Where does a literal land? Walk up through the pass-through expressions
    // (parens, ternary branches, && / || / ??, template holes are handled apart).
    const context = (node) => {
      let n = node;
      for (let p = node.parent; p; n = p, p = p.parent) {
        if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isNonNullExpression(p)) continue;
        if (ts.isConditionalExpression(p)) { if (n === p.condition) return { kind: 'skip' }; continue; }
        if (ts.isBinaryExpression(p)) {
          const op = p.operatorToken.getText();
          if (['&&', '||', '??'].includes(op)) continue;
          if (/^(===|!==|==|!=|in|instanceof)$/.test(op)) return { kind: 'skip' };
          if (op === '+') continue;
          if ((op === '=' || op === '+=') && n === p.right && ts.isPropertyAccessExpression(p.left)) {
            const prop = p.left.name.getText();
            if (DOM_TEXT.test(prop) || TEXTY.test(prop)) return { kind: 'dom', name: prop };
            if (NON_VISIBLE.has(prop)) return { kind: 'skip' };
          }
          return { kind: 'plain' };
        }
        if (ts.isJsxExpression(p)) {
          const q = p.parent;
          if (q && ts.isJsxAttribute(q)) return { kind: 'attr', name: q.name.getText() };
          return { kind: 'jsx-child' };
        }
        if (ts.isJsxAttribute(p)) return { kind: 'attr', name: p.name.getText() };
        if (ts.isPropertyAssignment(p)) {
          if (p.name === n) return { kind: 'skip' };                                  // a property NAME
          const pn = p.name.getText().replace(/['"]/g, '');
          return { kind: TEXTY.test(pn) ? 'texty-prop' : 'plain' };
        }
        if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression) {
          const callee = (ts.isNewExpression(p) ? 'new ' : '') + p.expression.getText().replace(/\s+/g, '');
          if (DEV_CALL.test(callee) || DEV_CALL.test(p.expression.getText())) return { kind: 'skip' };
          if (ts.isNewExpression(p) && /Error$/.test(p.expression.getText())) return { kind: 'error' };
          const args = p.arguments || [];
          if (/(^|\.)setAttribute$/.test(callee) && args.length >= 2 && ts.isStringLiteralLike(args[0])) {
            if (n === args[0]) return { kind: 'skip' };                                 // the attribute NAME
            if (n === args[1]) return { kind: 'attr', name: args[0].text };
          }
          const last = callee.split('.').pop();
          if ((UI_CALL.test(callee.replace(/^(window|globalThis)\./, '')) || UI_SETTER.test(last)) && args.includes(n)) return { kind: 'ui-call' };
          return { kind: 'plain' };
        }
        if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p) ||
            ts.isElementAccessExpression(p) || ts.isCaseClause(p)) return { kind: 'skip' };
        return { kind: 'plain' };
      }
      return { kind: 'plain' };
    };
    const visit = (node) => {
      if (ts.isJsxText(node)) {
        if (!inTrans(node) && looksEnglish(node.text, true)) add(node, node.text, 'jsx-text');
      } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
        const text = ts.isTemplateExpression(node)
          ? node.head.text + node.templateSpans.map((s) => '…' + s.literal.text).join('')
          : node.text;
        const c = context(node);
        if (c.kind === 'jsx-child') { if (!inTrans(node) && looksEnglish(text, true)) add(node, text, 'jsx-child'); }
        else if (c.kind === 'attr') {
          if (!nonVisibleAttr(c.name) && looksEnglish(text, TEXTY.test(c.name))) add(node, text, `attr:${c.name}`);
        } else if (c.kind === 'texty-prop') { if (looksEnglish(text, true)) add(node, text, 'prop'); }
        else if (c.kind === 'dom') { if (looksEnglish(text, true)) add(node, text, `dom:${c.name}`); }
        else if (c.kind === 'ui-call') { if (looksEnglish(text, true)) add(node, text, 'ui-call'); }
        else if (c.kind === 'error') { if (looksEnglish(text, false)) add(node, text, 'error'); }
        else if (c.kind === 'plain') { if (looksEnglish(text, false)) add(node, text, 'string'); }
        if (ts.isTemplateExpression(node)) { node.templateSpans.forEach((s) => visit(s.expression)); return; }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
}

module.exports = { scan, SKIP_FILES, looksEnglish, NON_VISIBLE, DOM_TEXT, UI_CALL, UI_SETTER };
