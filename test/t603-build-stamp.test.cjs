'use strict';

/**
 * t-603: Settings shows WHICH build is running — short git sha + build date beside the version — because
 * "v0.4.653" alone cannot tell a release from a dev build off a later commit.
 *
 * Three layers, each pinned where it can break on its own:
 *   1. src/shared/buildInfo.ts — resolving the two values at build time and formatting them (pure).
 *   2. electron.vite.config.ts — the values are injected as __BUILD_SHA__ / __BUILD_DATE__ into every
 *      target that already gets __APP_VERSION__, computed from the real repo, no runtime git.
 *   3. UpdatesSection — RENDERED for real (react-dom/server), not read: the stamp line is drawn with the
 *      values, and NOT drawn when the build knows nothing (no bundler define, or junk).
 * Controls: a mutant that drops the line, and one that draws it unconditionally, must fail the SAME
 * render check with its own message — the check is not vacuous.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const SECTION = 'src/renderer/src/components/UpdatesSection.tsx';
const { cleanBuildInfo, formatBuildStamp, resolveBuildInfo } = loadTs('src/shared/buildInfo.ts');

// ── 1. the pure half ───────────────────────────────────────────────────────────────────────────
const fixedNow = () => new Date('2026-09-20T13:30:00Z');
const noGit = () => { throw new Error('fatal: not a git repository'); };

test('t603: an env value wins; otherwise git for the sha and the clock for the date', () => {
  assert.deepEqual(
    resolveBuildInfo({ env: { BUILD_SHA: 'abcdef1', BUILD_DATE: '2025-01-02' }, gitShortSha: () => '1234567', now: fixedNow }),
    { sha: 'abcdef1', date: '2025-01-02' }
  );
  assert.deepEqual(
    resolveBuildInfo({ env: {}, gitShortSha: () => 'aa36ac9\n'.trim(), now: fixedNow }),
    { sha: 'aa36ac9', date: '2026-09-20' }
  );
});

test('t603: a build with no git (source export) resolves without throwing and shows no sha, only the date', () => {
  assert.deepEqual(resolveBuildInfo({ env: {}, gitShortSha: noGit, now: fixedNow }), { sha: '', date: '2026-09-20' });
});

test('t603: values that do not look like a sha / a date are dropped, not displayed', () => {
  for (const junk of ['', 'HEAD', 'fatal: not a git repository', 'zzzzzzz', 'abc', undefined, null, 42]) {
    assert.equal(cleanBuildInfo(junk, '').sha, '', `sha ${JSON.stringify(junk)} must not be shown`);
  }
  for (const junk of ['', 'today', '2026-9-20', '20/09/2026', undefined, null, 7]) {
    assert.equal(cleanBuildInfo('', junk).date, '', `date ${JSON.stringify(junk)} must not be shown`);
  }
  // A full 40-char hash is cut to the short form, never shown whole.
  assert.equal(cleanBuildInfo('AA36AC9A1B2C3D4E5F60718293A4B5C6D7E8F901', '').sha, 'aa36ac9a1b2c');
  // An ISO timestamp keeps its date part.
  assert.equal(cleanBuildInfo('', '2026-09-20T13:30:00Z').date, '2026-09-20');
});

test('t603: the stamp is "sha · date", one part alone when only one is known, empty when neither', () => {
  assert.equal(formatBuildStamp({ sha: 'aa36ac9', date: '2026-09-20' }), 'aa36ac9 · 2026-09-20');
  assert.equal(formatBuildStamp({ sha: 'aa36ac9', date: '' }), 'aa36ac9');
  assert.equal(formatBuildStamp({ sha: '', date: '2026-09-20' }), '2026-09-20');
  assert.equal(formatBuildStamp({ sha: '', date: '' }), '');
});

// ── 2. the build injects it, from the real repo ────────────────────────────────────────────────
test('t603: electron.vite.config.ts injects __BUILD_SHA__ and __BUILD_DATE__ into every target that gets __APP_VERSION__', () => {
  const cfg = read('electron.vite.config.ts');
  assert.match(cfg, /__BUILD_SHA__:\s*JSON\.stringify\(build\.sha\)/);
  assert.match(cfg, /__BUILD_DATE__:\s*JSON\.stringify\(build\.date\)/);
  // The three targets take the ONE `define` (main via defineMain = { ...define, ... }); a second, separate
  // object would let the renderer show a build the main process does not know.
  assert.match(cfg, /const defineMain = \{\s*\.\.\.define,/);
  assert.equal((cfg.match(/^\s*define(?:,|: defineMain,)/gm) || []).length, 3, 'main, preload and renderer each set define');
  assert.match(cfg, /resolveBuildInfo\(\{[\s\S]*?git['"], \['rev-parse', '--short=7', 'HEAD'\]/);
});

test('t603: resolved against THIS repo, git gives the real short sha of HEAD', () => {
  const head = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const got = resolveBuildInfo({
    env: {},
    gitShortSha: () => execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    now: () => new Date()
  });
  assert.equal(got.sha, head);
  assert.match(got.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('t603: every locale carries updatesSection.build and it interpolates the stamp', () => {
  for (const code of ['en', 'es-AR', 'zh-CN', 'ar']) {
    const j = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
    assert.match(j.updatesSection?.build ?? '', /\{\{stamp\}\}/, `${code}: updatesSection.build`);
  }
});

// ── 3. the section, rendered ───────────────────────────────────────────────────────────────────
const passthrough = (tag) => (props) => React.createElement(tag, null, props.children ?? null);
const STUBS = {
  'react-i18next': {
    useTranslation: () => ({ t: (key, p) => (key === 'updatesSection.build' ? `Build ${p.stamp}` : key === 'updatesSection.onVersion' ? `On v${p.v}` : key) }),
    Trans: passthrough('span')
  },
  './PixelButton': { PixelButton: passthrough('button') }
};
globalThis.window = globalThis.window || {};
globalThis.window.cth = { platform: 'linux', arch: 'x64' };

function loadSection(mutate) {
  const file = path.resolve(root, SECTION);
  let src = fs.readFileSync(file, 'utf8');
  if (mutate) src = mutate(src);
  const out = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
    if (request === '@shared/updateState') return loadTs('src/shared/updateState.ts');
    if (request === '@shared/releaseNotes') return loadTs('src/shared/releaseNotes.ts');
    if (request === '@shared/fork') return loadTs('src/shared/fork.ts');
    if (request === '@shared/buildInfo') return loadTs('src/shared/buildInfo.ts');
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.UpdatesSection;
}

function render(Section, { sha, date }) {
  globalThis.__APP_VERSION__ = '9.8.7-t603';
  if (sha === undefined) delete globalThis.__BUILD_SHA__; else globalThis.__BUILD_SHA__ = sha;
  if (date === undefined) delete globalThis.__BUILD_DATE__; else globalThis.__BUILD_DATE__ = date;
  return renderToStaticMarkup(React.createElement(Section));
}

/** The check under test: with a sha and date defined, Settings draws the stamp beside the version. */
function assertStampDrawn(html) {
  assert.ok(html.includes('On v9.8.7-t603'), 'the running version is still drawn');
  assert.match(html, /data-testid="build-stamp"[^>]*>Build aa36ac9 · 2026-09-20</, 'the build stamp line is drawn with the sha and the date');
}
/** The inverse: a build that knows nothing draws no stamp line at all. */
function assertNoStamp(html) {
  assert.ok(!html.includes('build-stamp'), 'no build stamp line is drawn when the build knows nothing');
}

const KNOWN = { sha: 'aa36ac9', date: '2026-09-20' };
const Section = loadSection();

test('t603: Settings draws "<version> … Build <sha> · <date>" for a build that knows both', () => {
  assertStampDrawn(render(Section, KNOWN));
});

test('t603: the stamp is text the person can select (a bug report quotes it)', () => {
  assert.match(render(Section, KNOWN), /data-testid="build-stamp"[^>]*user-select:text/);
});

test('t603: a build with no define (a test, a dev shell without git) draws no stamp line, and the version still shows', () => {
  const html = render(Section, {});
  assertNoStamp(html);
  assert.ok(html.includes('On v9.8.7-t603'));
});

test('t603: junk defines draw no stamp line', () => {
  assertNoStamp(render(Section, { sha: 'fatal: not a git repository', date: 'today' }));
});

test('t603: one known part is drawn alone', () => {
  assert.match(render(Section, { sha: 'aa36ac9', date: '' }), /Build aa36ac9</);
  assert.match(render(Section, { sha: '', date: '2026-09-20' }), /Build 2026-09-20</);
});

// ── controls: the render check must fail on the mutants it exists to catch ─────────────────────
function replaceOnce(src, from, to) {
  assert.equal(src.split(from).length - 1, 1, `mutation anchor must match exactly once: ${from}`);
  return src.replace(from, to);
}
function failsWith(fn, message) {
  assert.throws(fn, (e) => e instanceof assert.AssertionError && e.message.includes(message), `must fail with "${message}"`);
}

test('t603 control: a section that never draws the stamp fails the drawn check with its own message', () => {
  const Mut = loadSection((s) => replaceOnce(s, '{buildStamp && (', '{false && ('));
  failsWith(() => assertStampDrawn(render(Mut, KNOWN)), 'the build stamp line is drawn');
});

test('t603 control: a section that draws the line even with nothing known fails the no-stamp check', () => {
  const Mut = loadSection((s) => replaceOnce(s, '{buildStamp && (', '{true && ('));
  failsWith(() => assertNoStamp(render(Mut, {})), 'no build stamp line is drawn');
});

test('t603 control: a section that shows the defines unvalidated fails the junk check', () => {
  const Mut = loadSection((s) => replaceOnce(s, 'formatBuildStamp(cleanBuildInfo(', 'formatBuildStamp(((a, b) => ({ sha: a, date: b }))('));
  failsWith(() => assertNoStamp(render(Mut, { sha: 'fatal: not a git repository', date: 'today' })), 'no build stamp line is drawn');
});
