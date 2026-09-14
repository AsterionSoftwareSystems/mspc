'use strict';
/**
 * t-518 (Jim's t-512 backlog, items 3 + 16).
 *
 * Item 3 — the keyboard focus ring. A GLOBAL :focus-visible ring (Office and chill included: an a11y fix
 * moves toward truth, so it is not Pro-only), drawn with its own token --cth-focus-ring, and the five
 * `outline: 'none'` that hid it with no substitute of their own are gone.
 * Two premises of the backlog were measured before building, not assumed:
 *  - the accent alone is under WCAG 1.4.11's 3:1 on every LIGHT background, so light blocks draw the ring
 *    in a dark ink and dark blocks in the accent — the contrast test below recomputes it from tokens.css;
 *  - :focus-visible DOES match on a mouse click in a text field (Selectors-4's heuristic), so those five
 *    fields now show the ring on click too. Buttons/links: still keyboard only.
 *
 * Item 16 — the version pill: the Pro strip covers the app title bar, so it mounts the SAME UpdateBadge
 * (the running __APP_VERSION__, never a typed literal), and no invented "connected" dot.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const TOKENS = read('src/renderer/src/design/tokens.css');
const GLOBAL = read('src/renderer/src/design/global.css');

// ── a tiny cascade over tokens.css's five :root blocks ─────────────────────
// Each variant lists the blocks that MATCH it; later in this list wins (specificity, then source order —
// the order below IS that order for these selectors). Values are resolved through var() in the SAME variant.
const BLOCKS = [
  [':root {', { specificity: 1 }],
  [":root[data-cth-theme='dark'] {", {}],
  [":root[data-cth-skin='professional'] {", {}],
  [":root[data-cth-skin='professional']:not([data-cth-theme='dark']) {", {}],
  [":root[data-cth-skin='professional'][data-cth-theme='dark'] {", {}]
].map(([head]) => {
  const at = TOKENS.indexOf('\n' + head) + 1;
  assert.ok(at > 0, `tokens.css block not found: ${head}`);
  const body = TOKENS.slice(at + head.length, TOKENS.indexOf('\n}', at));
  const vars = {};
  for (const m of body.matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  return { head, vars };
});
const VARIANTS = {
  'office-light': [0],
  'office-dark': [0, 1],
  'pro-light': [0, 2, 3],
  'pro-dark': [0, 1, 2, 4]
};
function resolve(variant, name, depth = 0) {
  assert.ok(depth < 10, `var() cycle at ${name}`);
  let v;
  for (const i of VARIANTS[variant]) if (name in BLOCKS[i].vars) v = BLOCKS[i].vars[name];
  assert.ok(v !== undefined, `${name} undefined in ${variant}`);
  const m = v.match(/^var\((--cth-[a-z0-9-]+)\)$/);
  return m ? resolve(variant, m[1], depth + 1) : v;
}
function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('t518: every block resolves --cth-focus-ring to a colour at ≥3:1 on each of its surfaces (WCAG 1.4.11)', () => {
  for (const variant of Object.keys(VARIANTS)) {
    const ring = resolve(variant, '--cth-focus-ring');
    assert.match(ring, /^#[0-9A-Fa-f]{6}$/, `${variant}: ring must resolve to a hex, got ${ring}`);
    for (const bg of ['--cth-cream-100', '--cth-cream-200', '--cth-paper-100']) {
      const c = contrast(ring, resolve(variant, bg));
      assert.ok(c >= 3, `${variant}: ring ${ring} on ${bg} is ${c.toFixed(2)}:1, under 3:1`);
    }
  }
});

test('t518 NEGATIVE CONTROL: the contrast check bites — the bare accent on a light block measures under 3:1', () => {
  // The exact ring the backlog asked for (the accent) on Office-light and Pro-light: if the checker above
  // ever stopped computing, these would stop failing its bar.
  for (const variant of ['office-light', 'pro-light']) {
    const accent = resolve(variant, '--cth-accent-primary');
    const worst = Math.min(...['--cth-cream-100', '--cth-cream-200', '--cth-paper-100']
      .map((bg) => contrast(accent, resolve(variant, bg))));
    assert.ok(worst < 3, `${variant}: the accent was expected to fail (got ${worst.toFixed(2)}:1)`);
  }
});

test('t518: the ring is set explicitly in all four mode blocks (no block inherits it by accident — t-505 B1)', () => {
  for (const i of [0, 1, 3, 4]) assert.ok('--cth-focus-ring' in BLOCKS[i].vars, `missing in ${BLOCKS[i].head}`);
});

test('t518: ONE global :focus-visible rule draws it — no skin selector (global by decision), no bare :focus', () => {
  const rule = GLOBAL.match(/(^|\n):focus-visible\s*\{([^}]*)\}/);
  assert.ok(rule, 'the bare :focus-visible rule must exist');
  assert.match(rule[2], /outline:\s*2px solid var\(--cth-focus-ring\)/);
  assert.doesNotMatch(GLOBAL, /data-cth-skin[^{]*:focus-visible/, 'the ring is global, not skin-scoped');
  assert.doesNotMatch(GLOBAL, /(^|\n)\s*:focus\s*\{/, 'a bare :focus rule would change the mouse look everywhere');
});

// The count of outline:'none' LEFT after t-518 (set from the base when committing).
const OTHER_OUTLINE_NONE = 15;
const SITES = [
  ['AddAgentModal.tsx', "fontSize: 16,\n  color: 'var(--cth-ink-900)'"],
  ['AskMeTab.tsx', "placeholder={translate('askMe.answerPlaceholder')}"],
  ['CommandBar.tsx', "fontSize: 18,\n              lineHeight: '20px',"],
  ['AgentNameEditor.tsx', "width: '100%', minWidth: 0, height: 20, padding: '1px 4px'"],
  ['AgentStrip.tsx', "aria-label={t('agentCard.noteAria', { name: a.name })}"]
];
// The style object that encloses `at`: walk back to its unmatched '{', then forward to the matching '}'.
function enclosingObject(src, at) {
  let depth = 0, start = -1;
  for (let i = at; i >= 0; i--) {
    if (src[i] === '}') depth++;
    else if (src[i] === '{') { if (depth === 0) { start = i; break; } depth--; }
  }
  assert.ok(start !== -1, 'no enclosing object');
  depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  assert.fail('unterminated object');
}
test('t518: the five text fields no longer carry outline:none in the style object that styles them', () => {
  for (const [file, anchor] of SITES) {
    const src = read('src/renderer/src/components/' + file);
    const at = src.indexOf(anchor);
    assert.ok(at !== -1, `${file}: anchor not found — the site moved, re-anchor it`);
    assert.doesNotMatch(enclosingObject(src, at), /outline:\s*'none'/, `${file}: outline:'none' is back on its field`);
  }
});

test('t518: outside the five fields nothing else lost its outline:none — each of those has its own substitute', () => {
  // Pinned as a count across the renderer so the mouse look of every OTHER control stays exactly as it was.
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []);
  const n = walk(path.join(__dirname, '..', 'src/renderer'))
    .reduce((acc, f) => acc + (fs.readFileSync(f, 'utf8').match(/outline: *'none'/g) || []).length, 0);
  assert.equal(n, OTHER_OUTLINE_NONE, `expected ${OTHER_OUTLINE_NONE} remaining outline:'none', found ${n}`);
});

test('t518: the Pro strip mounts the SAME UpdateBadge (running version), no typed version, no "connected" dot', () => {
  const ft = read('src/renderer/src/components/FullscreenTerminal.tsx');
  assert.match(ft, /import \{ UpdateBadge \} from '\.\/UpdateBadge';/);
  const strip = ft.slice(ft.indexOf("· {t('fullscreenTerminal.proModeTag')}</span>") /* t-590 S9 */, ft.indexOf('marginLeft: \'auto\''));
  // Checks run on the CODE of the strip: its own comment is allowed to say what it does not do.
  const code = strip.replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  assert.match(code, /<UpdateBadge \/>/, 'the badge sits in the strip, between the label and the right-hand controls');
  assert.match(code, /\{skin === 'professional' && \(\s*<span[^>]*><UpdateBadge \/><\/span>/, 'Pro only — Office renders this component byte-identical');
  assert.doesNotMatch(code, /v\d+\.\d+/, 'never a typed version');
  assert.doesNotMatch(code, /connected/i, 'no invented connected state');
  assert.match(read('src/renderer/src/components/UpdateBadge.tsx'), /v\{__APP_VERSION__\}/, 'the badge prints the running build');
});
