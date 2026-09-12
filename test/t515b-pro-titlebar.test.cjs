'use strict';

/**
 * t-515b (Jim's ruling on t-515's question 1): the Pro titlebar sits on the
 * measured floor instead of the cream-100 -> cream-200 gradient, which in Pro
 * dark read #1A171D -> #232326 (cold into grey) and never the measured #131016.
 * Wired to --cth-paper, the token t-505 stage 1 defined for "content bg +
 * titlebar": it resolves to #131016 in Pro dark (Office's alias to cream-50,
 * which t-515 made cold) and to the measured #F3F1EB in Pro light.
 * Office keeps its gradient byte-identical, and cream-200 does NOT move — it
 * feeds every other consumer of that token.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const OFFICE_GRADIENT = "'linear-gradient(180deg, var(--cth-cream-100) 0%, var(--cth-cream-200) 100%)'";
const BRANCH = `background: skin === 'professional' ? 'var(--cth-paper)' : ${OFFICE_GRADIENT},`;
const SITES = ['src/renderer/src/App.tsx', 'src/renderer/src/components/FullscreenTerminal.tsx'];

const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
function block(selector) {
  const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const OFFICE = block(':root');
const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
const PRO_DARK = block(":root[data-cth-skin='professional'][data-cth-theme='dark']");

test('both titlebars branch on skin: Pro on --cth-paper, Office on its gradient, byte for byte', () => {
  for (const f of SITES) {
    const src = read(f);
    const bar = src.slice(src.indexOf('className="cth-titlebar-drag"'), src.indexOf('className="cth-titlebar-drag"') + 700);
    assert.ok(bar.includes(BRANCH), `${f}: the titlebar background is the skin branch`);
    assert.equal(src.split(BRANCH).length - 1, 1, `${f}: exactly one titlebar branch`);
    assert.ok(/const skin = useAppSkin\(\);/.test(src), `${f}: skin is in scope`);
  }
});

test('--cth-paper resolves to the measured floor in both Pro themes', () => {
  assert.equal(PRO_DARK['--cth-paper'], undefined, 'Pro dark does not override it...');
  assert.equal(OFFICE['--cth-paper'], 'var(--cth-cream-50)', '...so it takes the base alias to cream-50...');
  assert.equal(PRO_DARK['--cth-cream-50'], '#131016', '...which is key-004\'s titlebar in Pro dark (t-515)');
  assert.equal(PRO_LIGHT['--cth-paper'], '#F3F1EB', 'Pro light: sec-01 (700,17), the measured titlebar');
});

test('cream-200 does not move (Jim: it feeds every consumer of that token)', () => {
  assert.equal(PRO_DARK['--cth-cream-200'], '#232326');
  assert.equal(PRO_LIGHT['--cth-cream-200'], '#ECEAE3');
});
