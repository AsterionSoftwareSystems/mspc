'use strict';

/**
 * t-465: the three surfaces that still showed the upstream brand now show the
 * fork's (Nicolás approved all three; found in t-463):
 *   1. the welcome persona title — `onboarding.titles.persona`, all 4 locales;
 *   2. the focus-mode title bar — FullscreenTerminal.tsx;
 *   3. the IDE title bar — IdePanel.tsx.
 * Each takes the name from FORK_NAME (src/shared/fork.ts), upper-cased because
 * all three are upper-case labels. None hardcodes a new literal, so the next
 * rename is still one constant.
 *
 * NOT in scope, on purpose: credits and every line that names Munder Difflin AS
 * UPSTREAM (attribution, MIT, the LimeZu credit — art-credit-invariant pins
 * those), identifiers, package names and app ids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
/** Source with comments removed, so a comment can neither satisfy nor trip a check. */
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const { FORK_NAME } = require('./load-ts.cjs')('src/shared/fork.ts');
const UPSTREAM = /MUNDER\s+DIFFLIN/i;

test('the welcome persona title names the fork, in every locale', () => {
  for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const title = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`)).onboarding.titles.persona;
    assert.ok(!UPSTREAM.test(title), `${code}: persona title still says the upstream name: ${title}`);
    assert.ok(title.includes('{{forkName}}'), `${code}: persona title must interpolate {{forkName}}: ${title}`);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).onboarding.titles.persona;
  assert.equal(en.replace('{{forkName}}', FORK_NAME.toUpperCase()), 'WELCOME TO MICHAEL SCOTT PAPER COMPANY');
});

test('the wizard hands the title the upper-cased FORK_NAME', () => {
  const src = code('src/renderer/src/components/OnboardingWizard.tsx');
  assert.match(src, /import \{ FORK_NAME \} from '@shared\/fork';/);
  assert.match(src, /t\('onboarding\.titles\.persona', \{ forkName: FORK_NAME\.toUpperCase\(\) \}\)/);
});

// t-467: the welcome BODY (same wizard step, sentence case — not upper-cased)
// and the window title. Only the brand token moved; every locale keeps its words.
test('the welcome persona body names the fork, in every locale', () => {
  for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const body = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`)).onboarding.persona.body;
    assert.ok(!UPSTREAM.test(body), `${code}: persona body still says the upstream name: ${body}`);
    assert.ok(body.includes('{{forkName}}'), `${code}: persona body must interpolate {{forkName}}: ${body}`);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).onboarding.persona.body;
  assert.ok(en.replace('{{forkName}}', FORK_NAME).startsWith('Michael Scott Paper Company turns the CLI agent'));
  assert.match(code('src/renderer/src/components/OnboardingWizard.tsx'),
    /t\('onboarding\.persona\.body', \{ forkName: FORK_NAME \}\)/);
});

test('the window title is the fork name — the HTML <title> and the BrowserWindow', () => {
  // Static HTML cannot import FORK_NAME, so it carries the literal, pinned equal.
  const title = read('src/renderer/index.html').match(/<title>([^<]*)<\/title>/);
  assert.ok(title, 'index.html has no <title>');
  assert.equal(title[1], FORK_NAME);
  // Electron shows the BrowserWindow title until the page's <title> replaces it.
  const main = code('src/main/index.ts');
  assert.match(main, /import \{ FORK_NAME \} from '\.\.\/shared\/fork';/);
  // t-2085 (#4): the title now also names the hive this window is showing, so the one line moved
  // into hiveWindowTitle. The pin follows it rather than being dropped: what it guards is that the
  // title is BUILT from FORK_NAME, not typed out.
  assert.ok(main.includes("title: hiveWindowTitle(isFloor),"),
    'the BrowserWindow title must come from the one builder');
  assert.ok(main.includes("const base = isFloor ? `${FORK_NAME} — Floor` : FORK_NAME;"),
    'and that builder must start from FORK_NAME');
  assert.doesNotMatch(main, /title:\s*[^,\n]*Munder Difflin/, 'a BrowserWindow still titles itself Munder Difflin');
});

// t-469: the rest of the user-visible upstream brand. The boot splash is static
// HTML (no import), so its literals are pinned to FORK_NAME here; every other
// surface imports it. NOT here, on purpose: the Slack connect steps (they name
// the user's own Slack app) and agent-facing prompts (they change behaviour).
test('the boot splash shows the fork name and initials', () => {
  const html = read('src/renderer/index.html').replace(/<!--[\s\S]*?-->/g, '');
  const initials = FORK_NAME.split(/\s+/).map((w) => w[0]).join('').toUpperCase();
  assert.match(html, new RegExp(`<div class="mk">${initials}</div>`), `splash mark must be ${initials}`);
  assert.match(html, new RegExp(`<div class="title">${FORK_NAME.toUpperCase()}</div>`));
  assert.doesNotMatch(html, UPSTREAM, 'index.html still shows the upstream name');
  assert.doesNotMatch(html, /class="mk">MD</, 'the splash mark still reads MD');
});

test('the logo alts, the update toast and the release drop name the fork via FORK_NAME', () => {
  for (const [file, imp, needles] of [
    ['src/renderer/src/main.tsx', "'@shared/fork'", ['img.alt = FORK_NAME;']],
    ['src/renderer/src/App.tsx', "'@shared/fork'", ['alt={FORK_NAME}']],
    // t-472 moved the line into i18n; the name still comes from FORK_NAME.
    ['src/renderer/src/components/UpdateToast.tsx', "'@shared/fork'",
      ["t('updates.toast.restartHint', { forkName: FORK_NAME })"]],
    // t-590 moved the dialog label into i18n; the name still comes from FORK_NAME.
    ['src/renderer/src/components/ReleaseDrop.tsx', "'../../../shared/fork'",
      ["aria-label={t('releaseDrop.dialogAria', { forkName: FORK_NAME, version })}", '{FORK_NAME} <span style={{ color: YELLOW }}>']]
  ]) {
    const src = code(file);
    assert.ok(src.includes(`import { FORK_NAME } from ${imp};`), `${file} must import FORK_NAME`);
    for (const n of needles) assert.ok(src.includes(n), `${file}: missing ${n}`);
    assert.ok(!UPSTREAM.test(src), `${file} still renders the upstream name`);
  }
});

// t-472 addendum: the Slack walkthrough tells a NEW user what to name their Slack
// app. Nothing depends on that name (slack.ts matches the bot by bot_id), so it
// follows the fork. Read raw, not comment-stripped: stripping `//` could cut the
// template short. Upstream's blog under docs/blog is upstream's article: untouched.
test('the Slack connect steps name the app after the fork', () => {
  const src = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(src, /import \{ FORK_NAME \} from '@shared\/fork';/);
  // t-590 S10: the walkthrough is the key settings.connections.slackSteps; the fork's name is its {{app}} var.
  assert.ok(src.includes("t('settings.connections.slackSteps', { app: FORK_NAME })"), 'the steps must get the name from FORK_NAME');
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const steps = JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).settings.connections.slackSteps;
    assert.equal(steps.split('{{app}}').length - 1, 2, `${c}: the heading and the "Name it" step both name {{app}}`);
    assert.doesNotMatch(steps, UPSTREAM, `${c}: the Slack steps still name the upstream app`);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).settings.connections.slackSteps;
  assert.ok(en.startsWith('Connect {{app}} to Slack'), 'the heading must come from FORK_NAME');
  assert.ok(en.includes('Name it\n   "{{app}}" and pick your workspace.'), 'the "Name it" step must come from FORK_NAME');
});

// t-472 follow-up: Settings > Updates' "restart to finish updating" line — the
// same sentence t-469 renamed in the toast. The name comes from FORK_NAME.
test('the Settings update card names the fork in its restart line', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).updatesSection.downloadedDetail;
    assert.ok(d.includes('{{forkName}}'), `${c}: downloadedDetail must interpolate {{forkName}}`);
    assert.doesNotMatch(d, UPSTREAM, `${c}: downloadedDetail still names the upstream app`);
  }
  const src = code('src/renderer/src/components/UpdatesSection.tsx');
  assert.match(src, /import \{ FORK_NAME \} from '@shared\/fork';/);
  assert.ok(src.includes("t('updatesSection.downloadedDetail', { v, forkName: FORK_NAME })"),
    'the restart line must get the name from FORK_NAME');
});

test('the focus-mode and IDE title bars are built from FORK_NAME, not a literal', () => {
  for (const [file, label] of [
    // t-498: the view is named PRO MODE now (it was FOCUS MODE); the rule here — the name comes from FORK_NAME — is unchanged.
    // t-590 S9: the words after the name are the key fullscreenTerminal.proModeTag ('PRO MODE' in en).
    ['src/renderer/src/components/FullscreenTerminal.tsx', "{t('fullscreenTerminal.proModeTag')}"],
    ['src/renderer/src/ide/IdePanel.tsx', 'IDE']
  ]) {
    const src = code(file);
    assert.ok(!UPSTREAM.test(src), `${file} still renders the upstream name`);
    assert.match(src, /import \{ FORK_NAME \} from '@shared\/fork';/, `${file} must import FORK_NAME`);
    assert.ok(src.includes(`{FORK_NAME.toUpperCase()} · ${label}`), `${file}: title bar must read {FORK_NAME.toUpperCase()} · ${label}`);
  }
});
