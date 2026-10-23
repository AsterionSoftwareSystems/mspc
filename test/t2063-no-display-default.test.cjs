'use strict';

/**
 * t-2063 (god's explicit ask): a guardian test that keeps `DISPLAY=:1` (or
 * any other hardcoded/inherited real display) from creeping back into this
 * repo's test suite. `:1` turned out to be the human's own live KDE Plasma/
 * Wayland desktop, not a floor Xvfb — every real `.electron.test.cjs` file
 * used to default to it before this card. This test is what stops that
 * regressing silently: it scans the REAL files on disk for the exact
 * dangerous shape (assigning `DISPLAY`/`WAYLAND_DISPLAY` a literal value, or
 * spreading `process.env` into a spawned Electron process's env), not a
 * memory of what was fixed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');

/** Every real file under test/ this guard should look at — not node_modules,
 *  not this file itself (it legitimately contains the pattern names as
 *  strings, in its own assertions). */
function testFiles() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(p); continue; }
      if (/\.(cjs|js|ts)$/.test(entry.name) && p !== __filename) out.push(p);
    }
  };
  walk(TEST_DIR);
  return out;
}

/** The exact shape this card fixed: `env.DISPLAY = <anything> ':<digit>'` or
 *  `env.DISPLAY = env.DISPLAY || ...` — building a LOCAL `env` object meant
 *  for a child-process spawn (every fixed file's own convention: `const env
 *  = {...}` then handed to `spawn(bin, args, { env })`) and assigning it a
 *  real DISPLAY/WAYLAND_DISPLAY. Deliberately `env.` only, NOT
 *  `process.env.` — mutating THIS process's own `process.env.
 *  WAYLAND_DISPLAY` to feed a pure, in-process, non-spawning unit test (e.g.
 *  t598b-stapler-main.test.cjs's placement-detection logic) never opens a
 *  window and is not the mistake this guards against. */
const DANGEROUS_DISPLAY_ASSIGNMENT = /(?<!process\.)\benv\.(DISPLAY|WAYLAND_DISPLAY)\s*=(?!=)/;

/** The other half of F2 (Kelly's t-2059 review, generalized here): spawning
 *  a GUI/Electron-shaped process (an AppImage, or `require('electron')`)
 *  with the caller's ENTIRE environment spread in (`{...process.env}`)
 *  carries the ambient `DISPLAY`/`WAYLAND_DISPLAY` straight through even
 *  with no explicit default — the exact mistake quit-sweep.electron.test.cjs
 *  (Windows-only, no DISPLAY concept there) happened to be safe from only by
 *  accident of platform, not by design. */
const ENV_SPREAD = /\{\s*\.\.\.(?:process\.env)\s*\}/;

function findViolations(files) {
  const violations = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split('\n');
    lines.forEach((line, i) => {
      if (DANGEROUS_DISPLAY_ASSIGNMENT.test(line)) {
        violations.push({ file: rel, line: i + 1, text: line.trim(), kind: 'DISPLAY/WAYLAND_DISPLAY assignment' });
      }
    });
    // ENV_SPREAD is only a violation in a file that ALSO spawns something
    // (a bare env spread is harmless on its own — e.g. this file's own
    // negative-control fixtures might spread env for unrelated reasons);
    // require both signals in the same file to avoid false positives on
    // ordinary non-GUI tests that happen to spread process.env for some
    // other purpose entirely. A file that is PROVABLY Windows-only (the
    // early-return guard every such file in this repo uses) never reaches
    // a DISPLAY/WAYLAND_DISPLAY concept at all, so this card's actual
    // concern does not apply there — see quit-sweep.electron.test.cjs's own
    // comment on why it keeps the plain spread rather than the Linux-shaped
    // allowlist helper.
    const windowsOnly = /process\.platform\s*!==\s*['"]win32['"]/.test(content);
    if (!windowsOnly && ENV_SPREAD.test(content) && /spawn\s*\(/.test(content) && /electron|AppImage/i.test(content)) {
      const lineNo = lines.findIndex((l) => ENV_SPREAD.test(l)) + 1;
      violations.push({ file: rel, line: lineNo, text: lines[lineNo - 1]?.trim() ?? '', kind: 'process.env spread into a spawned Electron/AppImage process' });
    }
  }
  return violations;
}

test('t-2063 guardian: no test file assigns DISPLAY/WAYLAND_DISPLAY a literal value, or spreads the whole environment into a spawned Electron/AppImage process', () => {
  const violations = findViolations(testFiles());
  assert.deepEqual(
    violations,
    [],
    `found ${violations.length} place(s) that could open a window on a real display:\n${violations.map((v) => `  ${v.file}:${v.line} (${v.kind}): ${v.text}`).join('\n')}`
  );
});

test('t-2063 guardian control: the detector actually catches the exact pattern this card removed (proves it can fail)', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 't2063-guardian-control-'));
  try {
    const bad = path.join(dir, 'fake.test.cjs');
    fs.writeFileSync(bad, "const env = { ...process.env };\nenv.DISPLAY = env.DISPLAY || ':1';\nspawn(electronBin, [], { env });\n");
    const violations = findViolations([bad]);
    assert.ok(violations.length >= 1, 'the exact historical pattern must be caught');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063 guardian control: a harmless read/comparison of DISPLAY (not an assignment) is NOT flagged', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 't2063-guardian-control-'));
  try {
    const fine = path.join(dir, 'fake.test.cjs');
    fs.writeFileSync(fine, "if (process.env.DISPLAY === ':1') { /* ... */ }\ndelete env.DISPLAY;\n");
    const violations = findViolations([fine]);
    assert.deepEqual(violations, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
