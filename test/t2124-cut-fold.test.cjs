'use strict';

/**
 * t-2124 (Stanley's fold-test proposal, review-t2027-cut677-jim.md): a durable test of tools/cut/cut.sh's
 * [Unreleased] fold. In 0.4.677 it was only checked by a one-off script against that release's CHANGELOG.
 *
 * The REAL cut.sh runs, end to end, in a throwaway git repo that holds just the nine files it rewrites
 * (with an old version 0.0.1) and a kit at tools/cut002/. The CHANGELOG it writes is compared with the exact
 * expected text, and every refusal is checked to leave the tree exactly as it was (every assert runs before
 * the first write).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const CUT = path.join(__dirname, '..', 'tools', 'cut', 'cut.sh');

const UNRELEASED = `## [Unreleased]

**Español.** Lo que ya entró con sus tarjetas.

- **Uno.** Arreglo uno (t-9001).
- **Dos.** Arreglo dos,
  que sigue en otra línea (t-9002).

**English.** What already landed with its cards.

- **One.** Fix one (t-9001).
- **Two.** Fix two,
  continued on another line (t-9002).
`;

const OLDER = `## [0.0.1] — 2026-01-01

**Español.** Versión vieja.

**English.** Old version.
`;

const SECTION = `## [0.0.2] — @@DATE@@

**Español.** Versión nueva.

- **Base.** Algo del kit (t-9003).
<!-- UNRELEASED-ES -->

**English.** New version.

- **Base.** Something from the kit (t-9003).
<!-- UNRELEASED-EN -->
`;

function git(args, cwd) {
  return execFileSync('git', ['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

/** A git repo with everything cut.sh 0.0.1 -> 0.0.2 asserts, the cited cards landed (a non-kit commit each). */
function makeRepo({ unreleased = UNRELEASED, section = SECTION } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2124-cut-')));
  git(['init', '-q', '-b', 'main'], root);
  write(root, 'package.json', JSON.stringify({ name: 'fake-mspc', version: '0.0.1' }, null, 2) + '\n');
  write(root, 'package-lock.json', JSON.stringify({ name: 'fake-mspc', version: '0.0.1', lockfileVersion: 3, packages: { '': { name: 'fake-mspc', version: '0.0.1' } } }, null, 2) + '\n');
  write(root, 'RELEASE.md', 'MSPC-0.0.1-a\nMSPC-0.0.1-b\nMSPC-0.0.1-c\n');
  write(root, 'docs/index.html', "<script>var REL = '0.0.1';</script>\n");
  write(root, 'docs/llms.txt', 'Current version: 0.0.1\n');
  write(root, 'docs/UPDATING.md', '# Cómo actualizar a 0.0.2 desde 0.0.1\n');
  write(root, 'src/shared/releaseDrop.ts', "export const DROP_VERSION = '0.0.1';\n");
  write(root, 'test/t590-release-drop-i18n.test.cjs', "const SAME = new Set(['0.0.1']);\n// (cover number 0.0.1, t-9000 —\n// it was 0.0.0 for t-8999)\n");
  write(root, 'build/.keep', '');
  write(root, 'tools/check-release-links.cjs', '// stub: the real link checker reads the real docs\n');
  write(root, 'CHANGELOG.md', `# Changelog\n\n${unreleased}\n${OLDER}`);
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'base'], root);
  for (const c of ['t-9001', 't-9002', 't-9003']) {
    write(root, `src/${c}.txt`, `${c}\n`);
    git(['add', '-A'], root);
    git(['commit', '-q', '-m', `fix(${c}): landed`], root);
  }
  write(root, 'tools/cut002/changelog-section.md', section);
  write(root, 'tools/cut002/release-notes.md', '- notes\n');
  git(['add', '-A'], root);
  git(['commit', '-q', '-m', 'cut kit 0.0.2'], root);
  return root;
}

function runCut(root, env = {}) {
  const head = git(['rev-parse', 'HEAD'], root).trim();
  const r = spawnSync('bash', [CUT], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NEW: '0.0.2', KIT: 'tools/cut002', CARD: 't-9009', EXPECT: head, DATE: '2026-11-06', DROP: '', SKIP_TESTS: '1', ...env } // the gate tests read the real repo
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function withRepo(opts, fn) {
  const root = makeRepo(opts);
  try { fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('t-2124: the fold puts each language\'s [Unreleased] bullets at its marker and empties [Unreleased] (exact text)', () => {
  withRepo({}, (root) => {
    const r = runCut(root);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /folded \[Unreleased\] into the new section/);
    assert.equal(read(root, 'CHANGELOG.md'), `# Changelog

## [Unreleased]

## [0.0.2] — 2026-11-06

**Español.** Versión nueva.

- **Base.** Algo del kit (t-9003).
- **Uno.** Arreglo uno (t-9001).
- **Dos.** Arreglo dos,
  que sigue en otra línea (t-9002).

**English.** New version.

- **Base.** Something from the kit (t-9003).
- **One.** Fix one (t-9001).
- **Two.** Fix two,
  continued on another line (t-9002).

${OLDER}`);
    assert.equal(JSON.parse(read(root, 'package.json')).version, '0.0.2', 'the rest of the cut ran too');
  });
});

test('t-2124: DROP removes a folded bullet (with its continuation line) in both languages', () => {
  withRepo({}, (root) => {
    const r = runCut(root, { DROP: 't-9002' });
    assert.equal(r.code, 0, r.out);
    const cl = read(root, 'CHANGELOG.md');
    assert.doesNotMatch(cl, /t-9002|Arreglo dos|Fix two|continued on another line|que sigue/);
    assert.match(cl, /- \*\*Uno\.\*\* Arreglo uno \(t-9001\)\.\n\n\*\*English\.\*\*/);
    assert.match(cl, /- \*\*One\.\*\* Fix one \(t-9001\)\.\n\n## \[0\.0\.1\]/);
  });
});

function assertRefused(root, r, re) {
  assert.notEqual(r.code, 0, `refused:\n${r.out}`);
  assert.match(r.out, re);
  assert.equal(git(['status', '--porcelain'], root), '', 'nothing was written');
}

test('t-2124: a non-empty [Unreleased] and a kit with no markers is refused (it used to be glued under the new heading)', () => {
  const noMarkers = SECTION.replace('<!-- UNRELEASED-ES -->\n', '').replace('<!-- UNRELEASED-EN -->\n', '');
  withRepo({ section: noMarkers }, (root) => assertRefused(root, runCut(root), /\[Unreleased\] is not empty and the section has no UNRELEASED markers/));
});

test('t-2124 control: an empty [Unreleased] and a kit with no markers cuts, and [Unreleased] stays empty', () => {
  const noMarkers = SECTION.replace('- **Base.** Algo del kit (t-9003).\n<!-- UNRELEASED-ES -->\n', '- **Base.** Algo del kit (t-9003).\n').replace('<!-- UNRELEASED-EN -->\n', '');
  withRepo({ unreleased: '## [Unreleased]\n', section: noMarkers }, (root) => {
    const r = runCut(root);
    assert.equal(r.code, 0, r.out);
    assert.match(read(root, 'CHANGELOG.md'), /^# Changelog\n\n## \[Unreleased\]\n\n## \[0\.0\.2\] — 2026-11-06\n/);
  });
});

test('t-2124: [Unreleased] with English before Español is refused', () => {
  const [es, en] = UNRELEASED.replace('## [Unreleased]\n\n', '').split('\n**English.**');
  const swapped = `## [Unreleased]\n\n**English.**${en.trimEnd()}\n\n${es.trimEnd()}\n`;
  withRepo({ unreleased: swapped }, (root) => assertRefused(root, runCut(root), /Español BEFORE English/));
});

test('t-2124: a bullet right under the [Unreleased] lead line is refused (it would be dropped with the lead)', () => {
  const glued = UNRELEASED.replace('con sus tarjetas.\n\n', 'con sus tarjetas.\n- **Cero.** Pegada al encabezado (t-9001).\n\n');
  withRepo({ unreleased: glued }, (root) => assertRefused(root, runCut(root), /bullet right under the lead line/));
});

test('t-2124: a marker given twice, or @@DATE@@ without DATE, is refused', () => {
  withRepo({ section: SECTION.replace('<!-- UNRELEASED-EN -->', '<!-- UNRELEASED-ES -->') }, (root) => assertRefused(root, runCut(root), /each UNRELEASED marker exactly once/));
  withRepo({}, (root) => assertRefused(root, runCut(root, { DATE: '' }), /set DATE=YYYY-MM-DD/));
});

test('t-2124 (Kelly CN2): a stray HTML comment in the kit section is refused (only the two UNRELEASED markers may be comments)', () => {
  const stray = SECTION.replace('**English.** New version.', '<!-- note: check the wording -->\n**English.** New version.');
  withRepo({ section: stray }, (root) => assertRefused(root, runCut(root), /HTML comment/));
});
