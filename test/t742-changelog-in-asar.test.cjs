'use strict';

/**
 * t-742: CHANGELOG.md must actually ship inside the asar.
 *
 * `electron-builder.yml` listed it — and then excluded it one line later with
 * the `md` exclusion that follows it. The LAST pattern that matches a file wins, so the
 * explicit include sat there looking deliberate while the packaged app shipped
 * without its changelog. Nothing broke loudly: `app:info` falls back to
 * `process.cwd()/CHANGELOG.md`, which in a packaged app is wherever the user
 * happened to launch from, so the handler simply answered with an empty string
 * — indistinguishable from a release that has no notes. A config file that
 * states an intention the packager then reverses is worse than one that never
 * mentioned it, because it reads as already handled.
 *
 * MEASURED, NOT READ OFF THE DOCS. This asserts with electron-builder's OWN
 * matcher (`app-builder-lib`'s FileMatcher, the code that decides what goes
 * into the package), against the real `electron-builder.yml`. Re-implementing
 * the precedence rule here would only prove that two copies of my belief agree.
 * The control below puts the patterns back in their old order and requires that
 * order to FAIL, so this suite is pinning the ordering, not merely the presence
 * of a line.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { FileMatcher } = require('app-builder-lib/out/fileMatcher');

const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'electron-builder.yml');
const FILE_STAT = { isDirectory: () => false, isFile: () => true };

function filterFor(patterns) {
  return new FileMatcher('/app', '/out', (s) => s, patterns).createFilter();
}

function shipped(patterns, rel) {
  return filterFor(patterns)(`/app/${rel}`, FILE_STAT);
}

function config() {
  return yaml.load(fs.readFileSync(CONFIG, 'utf8'));
}

function configPatterns() {
  return config().files;
}

/**
 * Every `files` list in the config, named. A platform list REPLACES the
 * top-level one for app content (t-573 measured what happens when it does not:
 * electron-builder falls back to a match-everything default and packs the whole repo), so each one
 * decides on its own whether the changelog ships on that platform. Fixing only
 * the top-level list fixes only the platforms that do not have their own —
 * here, mac alone.
 */
function allFileLists() {
  const c = config();
  const lists = [['top-level', c.files]];
  for (const os of ['mac', 'win', 'linux']) {
    if (Array.isArray(c[os]?.files)) lists.push([os, c[os].files]);
  }
  return lists;
}

test('t742: the real matcher puts CHANGELOG.md in the package', () => {
  assert.equal(
    shipped(configPatterns(), 'CHANGELOG.md'),
    true,
    'electron-builder would leave CHANGELOG.md out — app:info then answers with an empty changelog'
  );
});

test('t742: an include that points at nothing ships nothing', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'CHANGELOG.md')), 'CHANGELOG.md is missing from the repo root');
});

test('t742: the .md exclusion still does its job — this is a re-include, not a blanket allow', () => {
  const p = configPatterns();
  for (const rel of ['README.md', 'docs/ES-AR-VOICE.md', 'src/main/index.ts', 'out/main/index.js.map']) {
    assert.equal(shipped(p, rel), false, `${rel} must stay out of the package`);
  }
  assert.equal(shipped(p, 'out/main/index.js'), true, 'the build output must still ship');

  // WHERE THE EXCLUSION ACTUALLY BITES. Files at the repo root are already out
  // simply by matching no inclusive pattern, so asserting on README.md alone
  // passes even with `md` deleted from the exclusion list — measured: dropping
  // it changed nothing for any root file or anything under node_modules, which
  // electron-builder matches separately. What it does change is markdown that
  // `out/**` would otherwise sweep in. That is the case worth pinning, and
  // without it this test is green for a config that ships every .md in the
  // build output.
  for (const rel of ['out/renderer/notes.md', 'out/main/README.md']) {
    assert.equal(shipped(p, rel), false, `${rel}: markdown under out/ must not be swept into the package`);
  }
  assert.equal(shipped(p, 'CHANGELOG.md'), true, 'while the one re-included file still ships');
});

test('t742 CONTROL: the pre-t-742 ORDER really does drop the file', () => {
  // The exact shape of the bug: listed first, excluded afterwards. If this
  // passed, the test above would be pinning nothing but the presence of a line.
  const broken = ['out/**', 'package.json', 'CHANGELOG.md', '!**/*.{md,map,ts,tsx}'];
  assert.equal(shipped(broken, 'CHANGELOG.md'), false, 'the old order must fail, or this suite proves nothing');

  const fixed = ['out/**', 'package.json', '!**/*.{md,map,ts,tsx}', 'CHANGELOG.md'];
  assert.equal(shipped(fixed, 'CHANGELOG.md'), true, 'and moving it after the exclusion must be what fixes it');
});

test('t742: the ordering is pinned in the config itself, not just in its effect', () => {
  const p = configPatterns();
  const include = p.lastIndexOf('CHANGELOG.md');
  assert.notEqual(include, -1, 'electron-builder.yml no longer lists CHANGELOG.md at all');
  const lastMdExclusion = p.reduce((acc, pat, i) => (pat.startsWith('!') && /\bmd\b/.test(pat) ? i : acc), -1);
  assert.ok(
    include > lastMdExclusion,
    `CHANGELOG.md is listed at ${include}, before the .md exclusion at ${lastMdExclusion} — the exclusion wins`
  );
});

test('t742: the reader looks inside the app, not only next to the cwd', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const handler = src.slice(src.indexOf("ipcMain.handle('app:info'"));
  assert.ok(handler.length > 0, "the app:info handler is gone");
  const body = handler.slice(0, handler.indexOf('});'));
  assert.match(body, /app\.getAppPath\(\)/, 'app:info must read the copy shipped inside the app');
  assert.match(body, /CHANGELOG\.md/, 'app:info must still name the changelog it reads');
});


test('t742: CHANGELOG.md ships on EVERY platform, not just the ones without their own list', () => {
  const lists = allFileLists();
  assert.ok(lists.length >= 2, 'expected at least one platform-specific files list to exist');
  for (const [name, patterns] of lists) {
    assert.equal(
      shipped(patterns, 'CHANGELOG.md'),
      true,
      `${name}: a platform files list replaces the top-level one, so this build ships without its changelog`
    );
    assert.equal(shipped(patterns, 'README.md'), false, `${name}: the .md exclusion must still hold`);
  }
});

test('t742: every platform list still starts with the top-level one, so the orders cannot drift apart', () => {
  // t-573 and t-605 already assert this for linux and win; repeated here because
  // THIS suite is the one that moves the top-level order, and moving it without
  // moving the copies is exactly how the fix ends up applying to mac only.
  const c = config();
  for (const os of ['win', 'linux']) {
    if (!Array.isArray(c[os]?.files)) continue;
    assert.deepEqual(
      c[os].files.slice(0, c.files.length),
      c.files,
      `${os}.files must begin with the top-level list, verbatim and in order`
    );
  }
});
