'use strict';

/**
 * MEASURING A SUSPICION, NOT CONFIRMING ONE. t-433 came from a suspicion Jim
 * declared as a suspicion: that SchedulesSection:259-264 puts CSS words into a
 * tooltip — an HTML `title` attribute receiving styles instead of text.
 *
 * IT DOES NOT REPRODUCE, and this file is the measurement rather than a reading
 * of the source. `SubHeader`'s `title` is a COMPONENT PROP typed ReactNode and
 * rendered as children inside a <span>; it is not the HTML `title` attribute, so
 * there is no tooltip on that element at all and nothing to fill with CSS.
 *
 * WHY THE SUSPICION WAS REASONABLE, which is worth keeping: a prop named `title`
 * that takes JSX sits two lines above `style={{…}}` objects, and at a glance it
 * reads exactly like an attribute being handed a style. The thing that settles it
 * is what comes out of a render, so that is what this asserts.
 *
 * THE CENSUS BEHIND IT, and the defect it had first: 184 `title=` sites in the
 * renderer. A first pass matched `title=\{([^}]*)\}` and reported 172 with zero
 * suspicious — it required the closing brace on the SAME LINE, so it silently
 * skipped every multi-line block INCLUDING the one under investigation. Counting
 * the multi-line form as well gives 17 blocks, of which exactly one hands JSX to
 * a `title`, and that one is this component prop. The rest pair a string `title`
 * with a sibling `style` attribute on the same element.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');

const passthrough = (tag) => (props) =>
  React.createElement(tag, null, props.children ?? props.label ?? null);

const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/store/store': { useStore: (s) => (typeof s === 'function' ? s({ agents: [] }) : { agents: [] }) },
  './PixelButton': { PixelButton: passthrough('button') },
  '../PixelButton': { PixelButton: passthrough('button') },
  './Icon': { Icon: () => null },
  '../Icon': { Icon: () => null }
};

function loadTsx(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const loadTs = require('./load-ts.cjs');
  const localRequire = (request) => {
    if (STUBS[request]) return STUBS[request];
    // ui.tsx pulls real shared modules for its trigger types and mode table; load
    // them rather than stub them — a stubbed TRIGGER_MODES would make the render
    // prove less, and they are plain TypeScript with no electron in sight.
    if (request.startsWith('@shared/')) return loadTs(`src/shared/${request.slice('@shared/'.length)}.ts`);
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { SubHeader } = loadTsx('src/renderer/src/components/triggers/ui.tsx');

/** The exact shape SchedulesSection hands to SubHeader: JSX carrying style objects. */
const scheduleTitle = React.createElement(
  'span',
  { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
  React.createElement('span', null, 'every 15m'),
  React.createElement(
    'span',
    { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
    'Nightly sweep'
  )
);

const html = renderToStaticMarkup(React.createElement(SubHeader, {
  open: false, onToggle: () => {}, title: scheduleTitle, sub: '→ god · fired 3×'
}));

test('the schedule row renders NO title attribute at all — so there is no tooltip to poison', () => {
  assert.ok(html.length > 0, 'the header rendered nothing — every check below would be vacuous');
  assert.ok(!/\stitle=/.test(html),
    `SubHeader emitted a title attribute: ${(html.match(/\stitle="[^"]*"/) ?? [''])[0]}`);
});

test('no CSS reaches the markup as TEXT — styles stay in the style attribute', () => {
  // The suspicion in its own terms: could a reader see "display:flex" as words?
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  for (const css of ['display', 'flex', 'minWidth', 'textOverflow', 'ellipsis', 'whiteSpace', 'nowrap']) {
    assert.ok(!text.includes(css), `"${css}" is rendered as visible text, not as style`);
  }
  assert.ok(text.includes('Nightly sweep'), 'and the label a user came to read must still be there');
});

test('the control: this renderer WOULD show a title attribute if one were passed', () => {
  // Without this, "no title attribute" could just mean the markup is empty or the
  // stub swallowed everything, and the test above would be measuring nothing.
  const withTooltip = renderToStaticMarkup(
    React.createElement('span', { title: 'a real tooltip' }, 'x')
  );
  assert.match(withTooltip, /title="a real tooltip"/, 'the renderer cannot emit a title at all — bad instrument');
});

test('the title prop is typed as content, which is why it renders as children', () => {
  // The one thing worth pinning in the source: if this ever became a string type
  // fed to a DOM attribute, the suspicion would become real.
  const src = fs.readFileSync(path.join(root, 'src/renderer/src/components/triggers/ui.tsx'), 'utf8');
  const sig = src.slice(src.indexOf('export function SubHeader'));
  assert.match(sig.slice(0, 300), /title: ReactNode/,
    'SubHeader.title stopped being content — check every caller before it reaches a DOM attribute');
});
