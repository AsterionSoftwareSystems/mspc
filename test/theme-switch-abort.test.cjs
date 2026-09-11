'use strict';

/**
 * t-494: the office-theme switch aborts when a terminal will not close, as its
 * own comment always promised, and its copy says what it really does to the
 * agents (archives them) instead of "deleted".
 *
 * The bug: window.cth.killPty RESOLVES { ok: false } and never throws, and the
 * loop never looked at the answer. So a PTY that refused to die was archived with
 * the others and the new theme was written anyway.
 *
 * The copy promises no restore button, because there is none: the Command
 * Center's Archived list keeps an archived agent's history, and the only way
 * back is the voice "unarchive" plus a respawn. So "This can't be undone." stays.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const locale = (code) => JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
const { switchOfficeTheme, alreadyGone } = loadTs('src/renderer/src/components/officeThemeSwitch.ts');

function harness(answers) {
  const log = [];
  const deps = {
    killPty: async (p) => { log.push(`kill ${p}`); return answers[p] ?? { ok: true }; },
    disposeTerminal: (p) => log.push(`dispose ${p}`),
    archiveAgent: (id) => log.push(`archive ${id}`),
    writeTheme: async (id) => { log.push(`theme ${id}`); }
  };
  return { log, deps };
}
const FLOOR = [
  { id: 'jim', name: 'Jim', ptyId: 'pty-jim' },
  { id: 'pam', name: 'Pam', ptyId: 'pty-pam' },
  { id: 'kevin', name: 'Kevin', ptyId: 'pty-kevin' }
];

test('a kill that fails leaves the theme and the roster untouched, and names the agent', async () => {
  const { log, deps } = harness({ 'pty-pam': { ok: false, error: 'EPERM' } });
  const r = await switchOfficeTheme('friends', FLOOR, deps);
  assert.deepEqual(r, { ok: false, name: 'Pam', error: 'EPERM' });
  assert.ok(!log.some((l) => l.startsWith('archive ')), 'nobody may be archived');
  assert.ok(!log.some((l) => l.startsWith('theme ')), 'the new theme may not be written');
  assert.deepEqual(log, ['kill pty-jim', 'dispose pty-jim', 'kill pty-pam'], 'it stops at the refusal: Kevin is never touched');
});

test('when every kill succeeds, the switch proceeds as it always did', async () => {
  const { log, deps } = harness({});
  assert.deepEqual(await switchOfficeTheme('friends', FLOOR, deps), { ok: true });
  assert.deepEqual(log, [
    'kill pty-jim', 'dispose pty-jim', 'kill pty-pam', 'dispose pty-pam', 'kill pty-kevin', 'dispose pty-kevin',
    'archive jim', 'archive pam', 'archive kevin',
    'theme friends'
  ]);
});

test('a PTY that is already gone is not a refusal, and an agent with no PTY is only archived', async () => {
  const { log, deps } = harness({ 'pty-jim': { ok: false, error: 'no pty: pty-jim' } });
  const floor = [FLOOR[0], { id: 'ryan', name: 'Ryan' }];
  assert.deepEqual(await switchOfficeTheme('got', floor, deps), { ok: true });
  assert.deepEqual(log, ['kill pty-jim', 'dispose pty-jim', 'archive jim', 'archive ryan', 'theme got']);
  assert.equal(alreadyGone('EPERM'), false);
  assert.equal(alreadyGone(undefined), false);
  assert.match(read('src/main/pty.ts'), /return \{ ok: false, error: `no pty: \$\{id\}` \};/,
    'main must still answer "no pty: <id>" for a process that is already gone');
});

test('OfficeThemePicker switches through the helper and stops on a refusal', () => {
  const src = read('src/renderer/src/components/OfficeThemePicker.tsx');
  assert.match(src, /const r = await switchOfficeTheme\(id, nonGodAgents\(\), \{/);
  const stop = src.indexOf("if (!r.ok) {\n        setNote(t('officeTheme.switchAbortedAgent', { name: r.name, error: r.error }));\n        return;\n      }");
  assert.ok(stop > 0, 'a refusal must set the note naming the agent and return');
  assert.ok(stop < src.indexOf('setCurrent(id);'), 'and it must return before the theme changes');
  assert.ok(!src.includes('await window.cth.killPty(a.ptyId);'), 'the unchecked kill loop is gone');
});

test('the copy says archived, not deleted, and promises no restore button', () => {
  const KEYS = ['deleteCount', 'deleteCountPlural', 'deleteSwitch'];
  const en = locale('en').officeTheme;
  const es = locale('es-AR').officeTheme;
  for (const [k, v] of Object.entries(en)) {
    assert.doesNotMatch(v, /delet/i, `en officeTheme.${k} still says deleted`);
    assert.doesNotMatch(v, /restor/i, `en officeTheme.${k} promises a restore the UI does not have`);
  }
  for (const k of KEYS) {
    assert.match(en[k], /archiv/i, `en officeTheme.${k} must say archived`);
    assert.match(es[k], /archiv/i, `es-AR officeTheme.${k} must say archivar`);
    assert.doesNotMatch(es[k], /borr/i, `es-AR officeTheme.${k} still says borrar`);
  }
  assert.match(en.switchAbortedAgent, /\{\{name\}\}/);
  assert.match(en.switchAbortedAgent, /\{\{error\}\}/);
  for (const code of ['es-AR', 'ar', 'zh-CN']) {
    const s = locale(code).officeTheme.switchAbortedAgent;
    assert.ok(s && s.includes('{{name}}') && s.includes('{{error}}'), `${code} switchAbortedAgent must name the agent and the error`);
  }
  assert.notEqual(es.switchAbortedAgent, en.switchAbortedAgent, 'es-AR is translated');
});
