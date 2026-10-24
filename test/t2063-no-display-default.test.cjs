'use strict';

/**
 * t-2063 (god's explicit ask): a guardian test that keeps `DISPLAY=:1` (or
 * any other hardcoded/inherited real display) from creeping back into this
 * repo's test suite. `:1` turned out to be the human's own live KDE Plasma/
 * Wayland desktop, not a floor Xvfb — every real `.electron.test.cjs` file
 * used to default to it before this card.
 *
 * Kelly's review (research/munder-difflin/review-t-2063-kelly.md, G3,
 * blocking): the first version of this file was a text-pattern guardian
 * (one regex for a literal `DISPLAY=`/`WAYLAND_DISPLAY=` assignment, one for
 * `{...process.env}`). She planted 6 real regression shapes and it caught
 * exactly 1 — `spawn(electronBin, [...])` with NO `env` option at all
 * (silently inherits the WHOLE ambient environment, including DISPLAY — the
 * most dangerous shape, since it needs no suspicious-looking code at all),
 * `{ env: process.env }`, a literal `{ env: { DISPLAY: ':1' } }`,
 * `Object.assign({}, process.env)` and `env['DISPLAY'] = ':1'` all slipped
 * through. Text patterns cannot enumerate every JS shape for "the ambient
 * env reached a spawned process" — so the real fix (t2063-headless-
 * preflight.cjs's `spawnHeadless`) is structural: it is the ONE place in
 * this repo's tests allowed to build an env for, and launch, a real
 * Electron binary or AppImage, and it throws at runtime if a display
 * variable is present anywhere in what it is given. This file's job
 * changes to match: fail any OTHER file that launches Electron/AppImage via
 * a raw spawn-family call, whatever its env looks like — plus keep the
 * original literal-assignment text check as a second, independent layer
 * (cheap, and catches a mistake even in a file this card does not expect to
 * ever spawn anything).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');

/** The ONE file allowed to build this env and launch Electron/an AppImage directly — t2063-headless-preflight.
 *  cjs's own `spawnHeadless`. Every other file in test/ must call that instead of spawning either one raw. */
const AUTHORIZED_SPAWN_FILE = path.join(TEST_DIR, 'fixtures', 't2063-headless-preflight.cjs');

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
 *  window and is not the mistake this guards against. A SECOND, independent
 *  layer from the structural check below — cheap, and catches a literal
 *  mistake even outside a spawn call. */
const DANGEROUS_DISPLAY_ASSIGNMENT = /(?<!process\.)\benv(?:\.(DISPLAY|WAYLAND_DISPLAY)|\[['"](DISPLAY|WAYLAND_DISPLAY)['"]\])\s*=(?!=)/;

/** G3 (Kelly): does this FILE launch Electron or an AppImage at all? A file-level signal, used only by the
 *  (looser, textual) ENV_SPREAD check below — the structural check doesn't need it, see SPAWN_ELECTRON_OR_APPIMAGE. */
const LAUNCHES_ELECTRON_OR_APPIMAGE = /require\(['"]electron['"]\)|AppImage/;

/** A spawn-family call: `spawn(`, `spawnSync(`, `execFile(`, `execFileSync(`, `exec(` — every way node:child_process
 *  can launch a real binary. Does NOT match `spawnHeadless(` (after "spawn" comes "Headless", never whitespace
 *  then "("), so the one authorized helper is never mistaken for a raw call. Excludes a METHOD call on some
 *  other object (`ptyManager.spawn(...)`, a real false positive hit while writing this: an in-process PTY
 *  manager's own `.spawn` has nothing to do with node:child_process) via the leading `(?<!\.)`. */
const SPAWN_FAMILY_CALL = /(?<!\.)\b(?:spawn|spawnSync|execFile|execFileSync|exec)\s*\(/;

/** G3 (Kelly, blocking) — the real structural check: a spawn-family call whose OWN first argument names
 *  Electron or an AppImage (the `electronBin` variable every one of these test files uses, an inline
 *  `require('electron')`, or a path containing "AppImage"). Checking the call's own argument, not just "this
 *  call and that string both appear somewhere in the file", is what keeps this from false-positiving on
 *  `execFileSync(process.execPath, ...)` (spawns plain node, in a file that separately checks release artifact
 *  NAMES containing the word "AppImage") or `execFileSync('powershell.exe', ...)` in the same situation. */
const SPAWN_ELECTRON_OR_APPIMAGE_CALL = /(?:(?<!\.)\b(?:spawn|spawnSync|execFile|execFileSync|exec)|require\(\s*['"](?:node:)?child_process['"]\s*\)\s*\.\s*(?:spawn|spawnSync|execFile|execFileSync|exec))\s*\(/;

/** N2 (Kelly, non-blocking -> closed here): two narrow gaps survived G3's structural check, both confirmed
 *  live by this card's own earlier "tried, reverted" note (review-t-2063-kelly.md): WIDENING the check to
 *  "any spawn-family call in a file that merely mentions electron/AppImage somewhere" produced real false
 *  positives (`ptyManager.spawn` in Electron-flavored fixtures; `execFileSync` of plain node/shell/
 *  powershell in files that check release-artifact NAMES containing the word "AppImage"). So each gap is
 *  closed by widening the ANCHOR — what counts as "the call names Electron/AppImage" — never the scope of
 *  files or calls examined:
 *   1. `require('child_process').spawnSync(electronBin, ...)` — inline-required, so the leading `(?<!\.)`
 *      (there only to exclude an unrelated method call like `ptyManager.spawn`) excluded this shape too:
 *      syntactically both are "something.spawn(". SPAWN_ELECTRON_OR_APPIMAGE_CALL above allows exactly ONE
 *      specific prefix before the dot — a `require('(node:)child_process')` call, nothing else — so an
 *      unrelated object's `.spawn` is still excluded.
 *   2. `const bin = electronBin; spawn(bin, ...)` — a same-file, direct `= electronBin` alias. Closed by
 *      collecting those alias names per file (electronAliasesIn, below) and accepting them anywhere the
 *      first-argument check accepts `electronBin` itself. Deliberately ONE hop only — no alias-of-an-alias,
 *      no reassignment tracking — a regex is not a dataflow analysis, and one hop is what the real shape is. */
function electronAliasesIn(content) {
  const names = new Set();
  const re = /\b(?:const|let|var)\s+(\w+)\s*=\s*electronBin\b/g;
  let m;
  while ((m = re.exec(content))) names.add(m[1]);
  return names;
}

function spawnElectronOrAppImage(content) {
  const aliases = electronAliasesIn(content);
  const aliasAlt = aliases.size ? `|${[...aliases].map((a) => `${a}\\b`).join('|')}` : '';
  return new RegExp(
    SPAWN_ELECTRON_OR_APPIMAGE_CALL.source +
      String.raw`\s*(?:electronBin\b${aliasAlt}|require\(\s*['"]electron['"]\s*\)|[^,)]*AppImage)`
  );
}

/** The other half of F2 (Kelly's t-2059 review, generalized here): spawning
 *  a GUI/Electron-shaped process (an AppImage, or `require('electron')`)
 *  with the caller's ENTIRE environment spread in (`{...process.env}`)
 *  carries the ambient `DISPLAY`/`WAYLAND_DISPLAY` straight through even
 *  with no explicit default — the exact mistake quit-sweep.electron.test.cjs
 *  (Windows-only, no DISPLAY concept there) happened to be safe from only by
 *  accident of platform, not by design. Kept as a second-layer textual
 *  catch; the structural check below is the real gate now. */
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
    // A file PROVABLY Windows-only (the early-return guard every such file in this repo uses) never reaches a
    // DISPLAY/WAYLAND_DISPLAY/Electron-launch concern at all on THIS platform — see quit-sweep.electron.test.cjs's
    // own comment on why it keeps a raw spawn() rather than spawnHeadless (a generic Linux allowlist helper could
    // easily be missing a Windows-specific env var this agent cannot verify on a machine that cannot run Windows).
    const windowsOnly = /process\.platform\s*!==\s*['"]win32['"]/.test(content);
    if (windowsOnly) continue;
    if (ENV_SPREAD.test(content) && SPAWN_FAMILY_CALL.test(content) && LAUNCHES_ELECTRON_OR_APPIMAGE.test(content)) {
      const lineNo = lines.findIndex((l) => ENV_SPREAD.test(l)) + 1;
      violations.push({ file: rel, line: lineNo, text: lines[lineNo - 1]?.trim() ?? '', kind: 'process.env spread into a spawned Electron/AppImage process' });
    }
    // G3 (Kelly, blocking) + N2 (closed): the structural check. A file that launches Electron/an AppImage via
    // ANY raw spawn-family call — directly, via an inline require('child_process').spawnSync chain, or via a
    // same-file `electronBin` alias — whatever its env construction looks like, is a violation — except the
    // one helper authorized to do exactly that.
    const spawnCheck = spawnElectronOrAppImage(content);
    if (file !== AUTHORIZED_SPAWN_FILE && spawnCheck.test(content)) {
      const lineNo = lines.findIndex((l) => spawnCheck.test(l)) + 1;
      violations.push({ file: rel, line: lineNo, text: lines[lineNo - 1]?.trim() ?? '', kind: 'raw spawn of Electron/AppImage, not through spawnHeadless' });
    }
  }
  return violations;
}

test('t-2063 guardian: no test file assigns DISPLAY/WAYLAND_DISPLAY a literal value, spreads the whole environment into a spawned Electron/AppImage process, or launches Electron/AppImage any way but spawnHeadless', () => {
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

test('t-2063 guardian control: the one authorized file (spawnHeadless itself) is never flagged for its own spawn call', () => {
  const violations = findViolations([AUTHORIZED_SPAWN_FILE]);
  assert.deepEqual(violations, [], `the authorized helper itself must never be flagged:\n${violations.map((v) => `  ${v.file}:${v.line}: ${v.text}`).join('\n')}`);
});

// G3 (Kelly): her six real regression shapes, verbatim from the review table. The OLD text-pattern guardian
// caught exactly one of these (#4); the structural check must catch all six, since every one of them is a raw
// spawn-family call to Electron that bypasses spawnHeadless, however its env was built.
const KELLY_SHAPES = {
  'spawn(electronBin, [...]) with no env option at all (silently inherits DISPLAY)':
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nspawn(electronBin, ['fixture.js']);\n",
  '{ env: process.env }':
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nspawn(electronBin, ['fixture.js'], { env: process.env });\n",
  "a literal { env: { PATH, DISPLAY: ':1' } }":
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nspawn(electronBin, ['fixture.js'], { env: { PATH: process.env.PATH, DISPLAY: ':1' } });\n",
  'const env = { ...process.env } (the original fix target)':
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nconst env = { ...process.env };\nspawn(electronBin, ['fixture.js'], { env });\n",
  'Object.assign({}, process.env)':
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nconst env = Object.assign({}, process.env);\nspawn(electronBin, ['fixture.js'], { env });\n",
  "env['DISPLAY'] = ':1' (bracket assignment)":
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nconst env = {};\nenv['DISPLAY'] = ':1';\nspawn(electronBin, ['fixture.js'], { env });\n",
};

for (const [name, body] of Object.entries(KELLY_SHAPES)) {
  test(`t-2063 guardian control (Kelly G3): catches "${name}"`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-guardian-g3-'));
    try {
      const bad = path.join(dir, 'zz-g3-shape.test.cjs');
      fs.writeFileSync(bad, body);
      const violations = findViolations([bad]);
      assert.ok(violations.length >= 1, `must be caught:\n${body}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('t-2063 guardian control (Kelly G3): a file that launches Electron through spawnHeadless alone is NOT flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-guardian-g3-'));
  try {
    const fine = path.join(dir, 'zz-g3-fine.test.cjs');
    fs.writeFileSync(fine, "const electronBin = require('electron');\nconst { spawnHeadless } = require('./fixtures/t2063-headless-preflight.cjs');\nspawnHeadless(electronBin, ['fixture.js']);\n");
    const violations = findViolations([fine]);
    assert.deepEqual(violations, [], `spawnHeadless alone must never trip the guardian:\n${violations.map((v) => `  ${v.file}:${v.line}: ${v.text}`).join('\n')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// N2 (Kelly's two named gaps, closed above): both must now be caught.
const N2_SHAPES = {
  "require('child_process').spawnSync(electronBin, ...) (inline-required, bypassing a bare spawn/spawnSync name)":
    "const electronBin = require('electron');\nrequire('node:child_process').spawnSync(electronBin, ['fixture.js']);\n",
  'const bin = electronBin; spawn(bin, ...) (a same-file alias)':
    "const { spawn } = require('node:child_process');\nconst electronBin = require('electron');\nconst bin = electronBin;\nspawn(bin, ['fixture.js']);\n",
};
for (const [name, body] of Object.entries(N2_SHAPES)) {
  test(`t-2063 guardian control (N2): catches "${name}"`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-guardian-n2-'));
    try {
      const bad = path.join(dir, 'zz-n2-shape.test.cjs');
      fs.writeFileSync(bad, body);
      const violations = findViolations([bad]);
      assert.ok(violations.length >= 1, `must be caught:\n${body}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// N2 regression guard: the WIDER heuristic tried and reverted before (any spawn-family call in a file that
// merely mentions electron/AppImage anywhere) false-positived on exactly these two real shapes — pin them as
// negative controls so nobody re-widens the check back to that version by accident.
test('t-2063 guardian control (N2 regression): an unrelated method-call .spawn in an Electron-flavored file is NOT flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-guardian-n2-'));
  try {
    const fine = path.join(dir, 'zz-n2-fine.test.cjs');
    fs.writeFileSync(fine, "const electronBin = require('electron');\nptyManager.spawn('bash', []);\n");
    const violations = findViolations([fine]);
    assert.deepEqual(violations, [], `an unrelated object's .spawn must never trip the guardian:\n${violations.map((v) => `  ${v.file}:${v.line}: ${v.text}`).join('\n')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063 guardian control (N2 regression): execFileSync of plain node in a file that only checks an "AppImage" NAME is NOT flagged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-guardian-n2-'));
  try {
    const fine = path.join(dir, 'zz-n2-fine2.test.cjs');
    fs.writeFileSync(fine, "// checks the built artifact is named *.AppImage\nconst { execFileSync } = require('node:child_process');\nexecFileSync(process.execPath, ['-e', '1']);\n");
    const violations = findViolations([fine]);
    assert.deepEqual(violations, [], `a plain-node spawn in a file that only mentions "AppImage" as a string must never trip the guardian:\n${violations.map((v) => `  ${v.file}:${v.line}: ${v.text}`).join('\n')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
