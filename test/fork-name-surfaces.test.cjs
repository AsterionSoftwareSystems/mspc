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
  assert.ok(main.includes("title: isFloor ? `${FORK_NAME} — Floor` : FORK_NAME,"),
    'the BrowserWindow title must come from FORK_NAME');
  assert.doesNotMatch(main, /title:\s*[^,\n]*Munder Difflin/, 'a BrowserWindow still titles itself Munder Difflin');
});

test('the focus-mode and IDE title bars are built from FORK_NAME, not a literal', () => {
  for (const [file, label] of [
    ['src/renderer/src/components/FullscreenTerminal.tsx', 'FOCUS MODE'],
    ['src/renderer/src/ide/IdePanel.tsx', 'IDE']
  ]) {
    const src = code(file);
    assert.ok(!UPSTREAM.test(src), `${file} still renders the upstream name`);
    assert.match(src, /import \{ FORK_NAME \} from '@shared\/fork';/, `${file} must import FORK_NAME`);
    assert.ok(src.includes(`{FORK_NAME.toUpperCase()} · ${label}`), `${file}: title bar must read {FORK_NAME.toUpperCase()} · ${label}`);
  }
});
