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
 * The contract (R2, Ryan): no SHA -> NO line at all. A date alone is not a stamp — the clock always
 * answers, so a date-only line would show on every build that cannot read git. A valid BUILD_SHA override
 * still draws (a source export with no .git). The resolver never throws, dead clock included.
 * Controls: mutants of the section AND of buildInfo must fail the SAME checks with their own messages —
 * the checks are not vacuous.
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

test('t603: the stamp is "sha · date", or the sha alone; a date alone is NOT a stamp; nothing known is empty', () => {
  assert.equal(formatBuildStamp({ sha: 'aa36ac9', date: '2026-09-20' }), 'aa36ac9 · 2026-09-20');
  assert.equal(formatBuildStamp({ sha: 'aa36ac9', date: '' }), 'aa36ac9');
  assert.equal(formatBuildStamp({ sha: '', date: '2026-09-20' }), '');
  assert.equal(formatBuildStamp({ sha: '', date: '' }), '');
});

test('t603: a dead clock never throws out of the resolver, and the sha survives it', () => {
  for (const [name, now] of [['invalid Date', () => new Date(NaN)], ['throwing clock', () => { throw new Error('no clock'); }]]) {
    assert.deepEqual(resolveBuildInfo({ env: {}, gitShortSha: () => 'aa36ac9', now }), { sha: 'aa36ac9', date: '' }, name);
  }
  // Positive control: a valid BUILD_DATE never asks the clock, so a dead one cannot touch it.
  assert.deepEqual(
    resolveBuildInfo({ env: { BUILD_DATE: '2025-01-02' }, gitShortSha: () => 'aa36ac9', now: () => { throw new Error('unused'); } }),
    { sha: 'aa36ac9', date: '2025-01-02' }
  );
  // Everything dead at once still resolves, to nothing.
  assert.deepEqual(resolveBuildInfo({ env: {}, gitShortSha: noGit, now: () => new Date(NaN) }), { sha: '', date: '' });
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

/** buildInfo.ts transpiled from (optionally mutated) source, for the controls that break the shared half. */
function loadBuildInfo(mutate) {
  const file = path.resolve(root, 'src/shared/buildInfo.ts');
  const src = mutate ? mutate(fs.readFileSync(file, 'utf8')) : fs.readFileSync(file, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: file
  });
  const mod = { exports: {} };
  new Function('module', 'exports', out.outputText)(mod, mod.exports);
  return mod.exports;
}

function loadSection(mutate, mutateBuildInfo) {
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
    if (request === '@shared/buildInfo') return mutateBuildInfo ? loadBuildInfo(mutateBuildInfo) : loadTs('src/shared/buildInfo.ts');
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

test('t603: a sha alone is drawn alone; a date alone draws NOTHING', () => {
  assert.match(render(Section, { sha: 'aa36ac9', date: '' }), /Build aa36ac9</);
  assertNoStamp(render(Section, { sha: '', date: '2026-09-20' }));
});

// The composed path Ryan asked for: the REAL resolver's output is what the bundler would define, fed to the
// REAL component. (Tests of the halves passed while the whole drew a date-only line.)
const resolvedRender = (sources, Sec = Section) => render(Sec, resolveBuildInfo(sources));
const NO_GIT = { env: {}, gitShortSha: noGit, now: fixedNow };

/** No SHA from any source -> no line, whatever the clock says. */
function assertNoGitDrawsNothing(html) {
  assert.ok(!html.includes('build-stamp'), 'a build with no sha draws no stamp line, not a date-only one');
}

test('t603: no git and no BUILD_SHA -> NO line at all (resolver -> component), the version still shows', () => {
  const html = resolvedRender(NO_GIT);
  assertNoGitDrawsNothing(html);
  assert.ok(html.includes('On v9.8.7-t603'));
});

test('t603: no git but a valid BUILD_SHA override (a source export) -> the line IS drawn', () => {
  assert.match(
    resolvedRender({ ...NO_GIT, env: { BUILD_SHA: 'abcdef1' } }),
    /data-testid="build-stamp"[^>]*>Build abcdef1 · 2026-09-20</
  );
});

test('t603: a valid sha with a dead clock still draws, sha alone', () => {
  assert.match(resolvedRender({ env: {}, gitShortSha: () => 'aa36ac9', now: () => new Date(NaN) }), /Build aa36ac9</);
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

test('t603 control: a formatter that accepts a date alone fails the no-git check with its own message', () => {
  const Mut = loadSection(null, (b) => replaceOnce(b, "  if (!info.sha) return '';\n", ''));
  failsWith(() => assertNoGitDrawsNothing(resolvedRender(NO_GIT, Mut)), 'draws no stamp line, not a date-only one');
});

test('t603 control: a resolver whose clock is unguarded fails the dead-clock check with its own message', () => {
  const guarded = "try { return now().toISOString().slice(0, 10); } catch { return ''; }";
  const Mut = loadBuildInfo((b) => replaceOnce(b, guarded, 'return now().toISOString().slice(0, 10);'));
  const deadClock = () => {
    try { Mut.resolveBuildInfo({ env: {}, gitShortSha: () => 'aa36ac9', now: () => new Date(NaN) }); }
    catch { assert.fail('the resolver must not throw when the clock fails'); }
  };
  failsWith(deadClock, 'the resolver must not throw when the clock fails');
  // and the real one passes the very same probe
  const RealDead = () => resolveBuildInfo({ env: {}, gitShortSha: () => 'aa36ac9', now: () => new Date(NaN) });
  assert.doesNotThrow(RealDead);
});
