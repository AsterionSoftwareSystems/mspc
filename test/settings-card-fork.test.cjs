'use strict';

/**
 * SETTINGS → GENERAL: THE CARD NAMES THE FORK AND SHOWS NONE OF UPSTREAM'S ADS. (t-463)
 *
 * Nicolás marked up the card: the header read "MUNDER DIFFLIN v0.4.646 LOCAL", and
 * the whole middle — the v0.5.0 Pro announcement, the Founders' Wall 50% OFF strip
 * and the row of upstream actions (novedades, star on GitHub, Discord, report a
 * problem, full changelog) — he labelled "Anuncios de terceros". In this build the
 * header says FORK_NAME and that block does not render.
 *
 * "No quitar nada" is the client rule, so the block is HIDDEN behind
 * UPSTREAM_PROMO_HIDDEN, not deleted. The second test renders the same component
 * with the flag off and finds every piece again: that proves nothing was removed,
 * and it is also what makes the absence check in the first test mean something —
 * the probes demonstrably find the block when it is there.
 *
 * WHAT THIS DOES NOT PROVE: effects do not run under react-dom/server, so the
 * version number and a pending update are not rendered here (the header is
 * checked for the name and the plan chip, which render without them). How it
 * looks on screen is for Nicolás. The credits line lives in SettingsModal's
 * CreditsSection and is untouched by this change; it is not rendered here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const buildFlags = loadTs('src/shared/buildFlags.ts');
const { FORK_NAME } = loadTs('src/shared/fork.ts');

function loadCard(flags) {
  const STUBS = {
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    './PixelButton': { PixelButton: ({ children }) => React.createElement('button', null, children) },
    './Icon': { Icon: () => null },
    '@shared/heroPayload': loadTs('src/shared/heroPayload.ts'),
    '@shared/updateState': loadTs('src/shared/updateState.ts'),
    '@shared/buildFlags': flags,
    '@shared/fork': loadTs('src/shared/fork.ts')
  };
  const file = path.resolve(__dirname, '..', 'src/renderer/src/components/SettingsHeroCard.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
    if (r in STUBS) return STUBS[r];
    if (r.startsWith('@shared/') || r.startsWith('./')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  });
  return renderToStaticMarkup(React.createElement(mod.exports.SettingsHeroCard));
}

// Every piece of the block Nicolás marked, by the key or literal it renders.
const PROMO = [
  'settingsHero.announcement', 'settingsHero.proLaunch', 'settingsHero.proCommunityFree',
  'settingsHero.proParagraph', 'settingsHero.foundersWallTitle', 'settingsHero.foundersWallBody',
  'settingsHero.seeTheWall', '% OFF',
  'settingsHero.whatsNew', 'settingsHero.starOnGitHub', 'settingsHero.joinDiscord',
  'settingsHero.reportProblem', 'settingsHero.fullChangelog'
];

test('the fork build hides the promotion by build flag', () => {
  assert.equal(buildFlags.UPSTREAM_PROMO_HIDDEN, true);
  assert.equal(buildFlags.UPDATES_DISABLED, true, 'it sits next to the other fork decisions');
});

test('fork build: our name in the header, the plan chip and tagline kept, no ad block', () => {
  const out = loadCard(buildFlags);
  assert.equal(FORK_NAME, 'Michael Scott Paper Company');
  assert.ok(out.includes('>Michael Scott Paper Company</span>'), 'the header names the fork');
  assert.ok(!/MUNDER DIFFLIN/i.test(out), 'no upstream name left anywhere in the card');
  // Kept exactly as they were. (t-590: the baked plan chip + tagline render through
  // i18n while the remote payload is the default; this stub's t() returns the key, and
  // t590-release-drop-i18n pins en.settingsHero.localLabel/localBlurb to DEFAULT_HERO.)
  assert.ok(out.includes('>settingsHero.localLabel</span>'), 'the plan chip stays');
  assert.ok(out.includes('settingsHero.localBlurb'), 'the tagline stays');
  for (const p of PROMO) assert.ok(!out.includes(p), `still renders: ${p}`);
  assert.ok(!out.includes('<button'), 'no upstream button survives in the card');
});

test('the block was hidden, not deleted: with the flag off every piece renders again', () => {
  const out = loadCard({ ...buildFlags, UPSTREAM_PROMO_HIDDEN: false });
  for (const p of PROMO) assert.ok(out.includes(p), `missing with the flag off: ${p}`);
  assert.ok(out.includes('>Michael Scott Paper Company</span>'), 'the name does not depend on the flag');
});

test('no locale key was removed', () => {
  const keys = PROMO.filter((k) => k.startsWith('settingsHero.')).map((k) => k.split('.')[1]);
  for (const loc of ['en', 'es-AR']) {
    const json = JSON.parse(fs.readFileSync(path.join(__dirname, '..', `src/renderer/src/i18n/locales/${loc}.json`), 'utf8'));
    for (const k of keys) assert.equal(typeof json.settingsHero?.[k], 'string', `${loc}: settingsHero.${k} is gone`);
  }
});
