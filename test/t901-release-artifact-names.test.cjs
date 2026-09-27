'use strict';

/**
 * t-901: tools/check-release-links.cjs takes the artifact names from
 * electron-builder.yml instead of from its own memory of them.
 *
 * The rule it replaced said real builds were MSPC-<version>-<hash>-<target>,
 * accepted either prefix on any platform, and called Munder-Difflin- "legacy" —
 * which is the REAL Windows prefix (nsis/portable artifactName). So it passed a
 * hash nobody builds and rejected true prose about the Windows name. Found by
 * Stanley at the 0.4.658 cut; the stale comment by Jim.
 *
 * t-909 renamed the Windows (and unbuilt mac) artifactName to MSPC-, so every
 * platform now shares one prefix and the old Munder-Difflin- names are pinned as
 * REJECTED below — the gate follows the yml, not the history.
 *
 * Each case runs the REAL tool in a throwaway tree (it reads paths relative to
 * its own location), with the REAL electron-builder.yml unless the case is about
 * the yml itself.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const V = '9.9.9';

function runGate({ releaseMd, yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8') }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't901-gate-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tools'));
    fs.copyFileSync(path.join(ROOT, 'tools', 'check-release-links.cjs'), path.join(tmp, 'tools', 'check-release-links.cjs'));
    fs.writeFileSync(path.join(tmp, 'electron-builder.yml'), yml);
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: V }));
    fs.writeFileSync(path.join(tmp, 'RELEASE.md'), releaseMd);
    try {
      execFileSync(process.execPath, [path.join(tmp, 'tools', 'check-release-links.cjs')], {
        cwd: tmp, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8',
      });
      return { code: 0, stderr: '' };
    } catch (e) {
      return { code: e.status, stderr: (e.stderr ?? '').toString() };
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const row = (name) => `| x | \`${name}\` |`;
const WIN_SETUP = `MSPC-${V}-win-x64-setup.exe`;
const WIN_PORTABLE = `MSPC-${V}-win-x64-portable.exe`;
const LINUX = `MSPC-${V}-linux-x86_64.AppImage`;
const TABLE = [WIN_SETUP, WIN_PORTABLE, LINUX].map(row).join('\n');

test('(premise) the real yml names every platform MSPC-, with no hash (t-909)', () => {
  // If the build renames, the pins below are about a build that no longer exists — rewrite them
  // from the new artifactName lines, do not just flip the expectations.
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  const names = [...yml.matchAll(/^\s*artifactName:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(names.includes('MSPC-${version}-win-x64-setup.exe'), names.join('\n'));
  assert.ok(names.includes('MSPC-${version}-win-x64-portable.exe'), names.join('\n'));
  assert.ok(!names.some((n) => n.startsWith('Munder-Difflin-')), `an artifactName still uses the pre-t-909 prefix:\n${names.join('\n')}`);
  assert.ok(names.includes('MSPC-${version}-linux-x86_64.AppImage'), names.join('\n'));
  assert.ok(!names.some((n) => /hash|commit/i.test(n)), names.join('\n'));
});

test('accepts the real names: MSPC-<ver>-win-x64-{setup,portable}.exe and MSPC-<ver>-linux-x86_64.AppImage', () => {
  const r = runGate({ releaseMd: `## Downloads\n\n${TABLE}\n` });
  assert.equal(r.code, 0, r.stderr);
});

test('accepts true prose with placeholders, wildcards and the bare prefix', () => {
  const r = runGate({
    releaseMd: `${TABLE}\n\nWindows is \`MSPC-<version>-win-x64-…\`, Linux is \`MSPC-<version>-…\`: `
      + 'every name starts with `MSPC-`. Run `chmod +x MSPC-*.AppImage`, or `MSPC-*.exe` on Windows.\n',
  });
  assert.equal(r.code, 0, r.stderr);
});

test('rejects MSPC-<ver>-<hash>- and a literal commit hash: no build carries one', () => {
  for (const bad of [`MSPC-${V}-<hash>-linux-x86_64.AppImage`, `MSPC-${V}-abc1234-linux-x86_64.AppImage`]) {
    const r = runGate({ releaseMd: `${TABLE}\n${row(bad)}\n` });
    assert.equal(r.code, 1, `${bad} passed the gate`);
    assert.ok(r.stderr.includes(`advertises ${bad}, which is not a name electron-builder.yml builds`), r.stderr);
  }
});

test('rejects Munder-Difflin- for Linux, versioned or wildcard, and an MSPC- name no target builds', () => {
  for (const bad of [`Munder-Difflin-${V}-linux-x86_64.AppImage`, `MSPC-${V}-win-arm64-setup.exe`]) {
    const r = runGate({ releaseMd: `${TABLE}\n${row(bad)}\n` });
    assert.equal(r.code, 1, `${bad} passed the gate`);
    assert.ok(r.stderr.includes(`advertises ${bad}, which is not a name`), r.stderr);
  }
  for (const bad of ['Munder-Difflin-*.AppImage', 'MSPC-*.deb']) {
    const r = runGate({ releaseMd: `${TABLE}\n\nRun \`${bad}\`.\n` });
    assert.equal(r.code, 1, `${bad} passed the gate`);
    assert.ok(r.stderr.includes(`names '${bad}', which matches no name`), r.stderr);
  }
});

test('t-909: the pre-rename Windows and mac names are now REJECTED, versioned or in prose', () => {
  for (const bad of [`Munder-Difflin-${V}-win-x64-setup.exe`, `Munder-Difflin-${V}-win-x64-portable.exe`, `Munder-Difflin-${V}-mac-universal.dmg`]) {
    const r = runGate({ releaseMd: `${TABLE}\n${row(bad)}\n` });
    assert.equal(r.code, 1, `${bad} passed the gate — no artifactName produces it since t-909`);
    assert.ok(r.stderr.includes(`advertises ${bad}, which is not a name`), r.stderr);
  }
  for (const bad of ['Munder-Difflin-<version>-…', 'Munder-Difflin-']) {
    const r = runGate({ releaseMd: `${TABLE}\n\nWindows is \`${bad}\`.\n` });
    assert.equal(r.code, 1, `${bad} passed the gate`);
    assert.ok(r.stderr.includes(`names '${bad}', which matches no name`), r.stderr);
  }
});

test('CONTROL: the names come FROM the yml — rename the Linux artifact there and the gate follows', () => {
  // Proves derivation, not a second hardcoded list: the same RELEASE.md flips with the yml alone.
  const real = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  const renamed = real.replace('MSPC-${version}-linux-x86_64.AppImage', 'Munder-Difflin-${version}-linux-x86_64.AppImage');
  assert.notEqual(renamed, real, 'the Linux artifactName moved — this control no longer edits it');
  const linuxUnderOld = `${TABLE.replace(LINUX, `Munder-Difflin-${V}-linux-x86_64.AppImage`)}\n`;
  assert.equal(runGate({ releaseMd: linuxUnderOld }).code, 1, 'premise: rejected under the real yml');
  const r = runGate({ releaseMd: linuxUnderOld, yml: renamed });
  assert.equal(r.code, 0, `the renamed yml did not change the verdict — the names are not read from it:\n${r.stderr}`);
});

test('a missing electron-builder.yml fails the gate and names it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't901-noyml-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tools'));
    fs.copyFileSync(path.join(ROOT, 'tools', 'check-release-links.cjs'), path.join(tmp, 'tools', 'check-release-links.cjs'));
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: V }));
    fs.writeFileSync(path.join(tmp, 'RELEASE.md'), `${TABLE}\n`);
    let code = 0; let err = '';
    try {
      execFileSync(process.execPath, [path.join(tmp, 'tools', 'check-release-links.cjs')], { cwd: tmp, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    } catch (e) { code = e.status; err = String(e.stderr ?? ''); }
    assert.equal(code, 1);
    assert.match(err, /electron-builder\.yml is missing/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
