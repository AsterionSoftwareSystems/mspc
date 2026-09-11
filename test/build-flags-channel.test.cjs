'use strict';

/**
 * ONE DECISION, ONE PLACE, READ BY BOTH SIDES.
 *
 * The build refuses updates and telemetry, and Settings showed both toggles ON
 * (t-448 forensics; Nicolás's screenshot, t-450). The flags were private consts
 * inside updater.ts and analytics.ts, so the renderer had no way to know. They now
 * live in shared/buildFlags.ts, and this file pins the one property that makes that
 * worth doing: there is exactly ONE declaration of each, and every consumer reads
 * it. A second copy — even an identical one — is how the screen and the build
 * start disagreeing again, which is the drift t-415 removed from the resume field.
 *
 * WHAT THIS DOES NOT PROVE, stated rather than implied: that the rendered toggles
 * look disabled. SettingsModal is a 2,000-line component driven by several stores,
 * so the Settings wiring is pinned as CALL SITES — weaker than a render, and said
 * so. The values themselves are imported for real.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const FLAGS = 'src/shared/buildFlags.ts';

/** Comments blanked but NEWLINES KEPT, so stripped line N is still source line N. */
const strip = (raw) => raw
  .replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) || []).length))
  .replace(/\/\/.*$/gm, '');

function sources() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push([rel, strip(fs.readFileSync(path.join(root, rel), 'utf8'))]);
    }
  })('src');
  return out;
}

const declarationsOf = (name) => sources()
  .filter(([, code]) => new RegExp(`\\b(const|let|var)\\s+${name}\\s*=`).test(code))
  .map(([rel]) => rel);

test('each flag is declared exactly once, in shared/buildFlags.ts', () => {
  for (const name of ['UPDATES_DISABLED', 'ANALYTICS_DISABLED']) {
    const where = declarationsOf(name);
    // Positive control built in: the walker must FIND the real declaration, or an
    // empty result would read as "no duplicates" while measuring nothing.
    assert.ok(where.includes(FLAGS), `${name}: the declaration in ${FLAGS} was not found — the census is blind`);
    assert.deepEqual(where, [FLAGS],
      `${name} is declared in more than one place (${where.join(', ')}) — a second copy is how the UI and the build drift apart`);
  }
});

test('the flags the UI and main share are the ones the build acts on', () => {
  const flags = loadTs(FLAGS);
  assert.equal(typeof flags.UPDATES_DISABLED, 'boolean');
  assert.equal(typeof flags.ANALYTICS_DISABLED, 'boolean');
});

test('main reads the shared flags instead of carrying its own', () => {
  const updater = strip(fs.readFileSync(path.join(root, 'src/main/updater.ts'), 'utf8'));
  const analytics = strip(fs.readFileSync(path.join(root, 'src/main/analytics.ts'), 'utf8'));
  assert.match(updater, /import\s*\{[^}]*\bUPDATES_DISABLED\b[^}]*\}\s*from\s*'\.\.\/shared\/buildFlags'/,
    'updater.ts must import UPDATES_DISABLED from shared/buildFlags');
  assert.match(analytics, /import\s*\{[^}]*\bANALYTICS_DISABLED\b[^}]*\}\s*from\s*'\.\.\/shared\/buildFlags'/,
    'analytics.ts must import ANALYTICS_DISABLED from shared/buildFlags');
});

test('Settings reads the same flags and refuses input for what the build disabled — CALL SITES', () => {
  const ui = strip(fs.readFileSync(path.join(root, 'src/renderer/src/components/SettingsModal.tsx'), 'utf8'));
  assert.match(ui, /import\s*\{[^}]*\bUPDATES_DISABLED\b[^}]*\bANALYTICS_DISABLED\b[^}]*\}\s*from\s*'@shared\/buildFlags'/,
    'Settings must read both flags from the shared module, not its own copy');
  for (const [flag, handler, effective] of [
    ['UPDATES_DISABLED', 'toggleAutoUpdate', 'autoUpdateEffective'],
    ['ANALYTICS_DISABLED', 'toggleTelemetry', 'telemetryEffective']
  ]) {
    assert.match(ui, new RegExp(`disabled=\\{${flag}\\}`), `${handler}'s button is not disabled by ${flag}`);
    assert.match(ui, new RegExp(`const ${handler} = async \\(\\) => \\{\\s*if \\(${flag}\\) return;`),
      `${handler} can still flip the stored preference while ${flag} is on`);
    assert.match(ui, new RegExp(`const ${effective} = \\w+ && !${flag};`),
      `the ${handler} label must show the EFFECTIVE state, not the stored preference`);
  }
});
