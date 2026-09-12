'use strict';

/**
 * t-524 stage 4 (stage 0 report, row 4): the Command Center's restart used to stop
 * the agent FIRST (killPty) and only then spawn it in its folder. When that folder
 * no longer exists, the spawn fails with `cwd does not exist`, so a stuck-but-alive
 * agent became a dead one. Now restartWithModel checks the folder BEFORE anything is
 * stopped; if it is gone, nothing is stopped, the error says so, and a
 * "change folder…" button opens the Recover modal for that agent (which preselects
 * "change folder" when the folder is missing).
 *
 * NOT PROVEN: a click, or a real missing folder through Electron (pinned in the
 * source; FloorTab's error state cannot be reached by a static render).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const CC = code('src/renderer/src/components/CommandCenterPanel.tsx');
const body = CC.slice(CC.indexOf('const restartWithModel = async ('), CC.indexOf('window.cth.spawnPty({', CC.indexOf('const restartWithModel = async (')));

test('restartWithModel checks the folder BEFORE it captures the terminal or stops anything', () => {
  const check = body.indexOf('await window.cth.floorCwdCheck([a.cwd])');
  assert.ok(check > 0, 'the folder is checked');
  assert.ok(check < body.indexOf('acquireTerminal(a.ptyId)'), 'before the terminal is captured');
  assert.ok(check < body.indexOf('await window.cth.killPty(a.ptyId)'), 'before the kill');
});

test('a missing folder stops the restart with "nothing was stopped", and marks the agent', () => {
  assert.match(body, /if \(found\[a\.cwd\] === false\) \{\s*setFolderGone\(\(g\) => \(\{ \.\.\.g, \[a\.id\]: a\.cwd as string \}\)\);\s*throw new Error\(t\('commandCenter\.restartFolderMissing', \{ path: a\.cwd \}\)\);/);
  assert.match(body, /setRestartErrors\(\(errors\) => \(\{ \.\.\.errors, \[a\.id\]: '' \}\)\);\s*setFolderGone\(\(g\) => \(\{ \.\.\.g, \[a\.id\]: '' \}\)\);/, 'a new restart clears the old mark');
});

test('the error offers "change folder…", which opens the Recover modal for THAT agent', () => {
  assert.match(CC, /const \[folderGone, setFolderGone\] = useState<Record<string, string>>\(\{\}\);/);
  assert.match(CC, /const \[recoverFor, setRecoverFor\] = useState<Agent \| null>\(null\);/);
  assert.match(CC, /\{folderGone\[a\.id\] && \(\s*<PixelButton variant="ghost" size="sm" onClick=\{\(\) => setRecoverFor\(a\)\}>\s*\{t\('commandCenter\.restartChangeFolder'\)\}/);
  assert.match(CC, /\{recoverFor\?\.id === a\.id && <RecoverAgentModal agent=\{a\} onClose=\{\(\) => setRecoverFor\(null\)\} \/>\}/);
});

test('the 2 strings exist in all four locales; es-AR is translated, ar and zh-CN carry English', () => {
  const L = (c) => JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${c}.json`), 'utf8')).commandCenter;
  const en = L('en'), es = L('es-AR'), ar = L('ar'), zh = L('zh-CN');
  for (const k of ['restartFolderMissing', 'restartChangeFolder']) {
    assert.ok(en[k], `en ${k}`);
    assert.ok(es[k] && es[k] !== en[k], `es-AR ${k}`);
    assert.equal(ar[k], en[k], `ar ${k}`);
    assert.equal(zh[k], en[k], `zh-CN ${k}`);
  }
  assert.match(en.restartFolderMissing, /\{\{path\}\}/);
  assert.match(en.restartFolderMissing, /Nothing was stopped/);
});
