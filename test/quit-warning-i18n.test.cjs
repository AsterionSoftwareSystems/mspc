'use strict';

/**
 * t-472 (audit t-468 #3): QuitWarningModal was the one dialog every user sees on
 * the way out, and all of it was hard-coded English. It now reads `quitWarning.*`.
 *
 * What this pins:
 *   - no English prose left in the component (comments stripped first);
 *   - every key the component asks for exists, and every key in the section is
 *     used — no dead copy, no missing copy;
 *   - the two grammatical compositions (N AGENT/AGENTS, kill it/all & quit) are
 *     WHOLE sentences per count, interpolated, never an English plural glued on;
 *   - es-AR is translated (voseo, docs/ES-AR-VOICE.md). ar and zh-CN carry the
 *     English on purpose, declared on their PENDING_HUMAN lists.
 *
 * Behaviour is not in scope and did not change: same branches, same props.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const locale = (code) => JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
const SRC = read('src/renderer/src/components/QuitWarningModal.tsx')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const leaves = (o, p = '') => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === 'object' ? leaves(v, `${p}${k}.`) : [[`${p}${k}`, v]]);
const EN = new Map(leaves(locale('en').quitWarning));

test('no hard-coded English prose is left in QuitWarningModal', () => {
  for (const phrase of [
    'QUITTING NOW', 'CLOSING TIME', 'SEE YOU TOMORROW', 'WRAPPING UP', 'WORKERS CONFIRMED',
    'WAITING FOR THE ORCHESTRATOR', 'STILL RUNNING', 'saved its memory', 'This is taking a while',
    // 'killing...' with its dots: the bare word is also the key `quitWarning.killing`.
    'back to work', 'force quit', 'killing...', 'keep them running', '& quit', 'Closing the harness',
    'safe way out', 'could not start'
  ]) {
    assert.ok(!SRC.includes(phrase), `QuitWarningModal still hard-codes "${phrase}"`);
  }
  assert.doesNotMatch(SRC, /'AGENTS?'/, 'the English plural is still composed by hand');
});

test('every quitWarning key is used, and every key used exists', () => {
  const used = new Set([...SRC.matchAll(/'quitWarning\.([\w.]+)'|i18nKey="quitWarning\.([\w.]+)"/g)]
    .map((m) => m[1] ?? m[2]));
  const missing = [...used].filter((k) => !EN.has(k));
  const dead = [...EN.keys()].filter((k) => !used.has(k));
  assert.deepEqual(missing, [], 'keys the modal asks for that en.json lacks');
  assert.deepEqual(dead, [], 'quitWarning keys nothing renders');
  assert.match(SRC, /import \{ Trans, useTranslation \} from 'react-i18next';/);
});

test('the count-dependent lines are whole sentences per count, interpolated', () => {
  for (const code of ['en', 'es-AR']) {
    const w = locale(code).quitWarning.warn;
    for (const k of ['headlineOne', 'headlineMany', 'bodyMany']) {
      assert.ok(w[k].includes('{{n}}'), `${code} warn.${k} must interpolate {{n}}`);
    }
    assert.notEqual(w.killOne, w.killAll, `${code}: one agent and many need different buttons`);
  }
  assert.match(SRC, /t\(one \? 'quitWarning\.warn\.headlineOne' : 'quitWarning\.warn\.headlineMany', \{ n: ptyCount \}\)/);
  assert.match(SRC, /t\(one \? 'quitWarning\.warn\.killOne' : 'quitWarning\.warn\.killAll'\)/);
  const q = locale('en').quitWarning;
  assert.equal(q.warn.headlineMany.replace('{{n}}', '3'), '3 AGENTS STILL RUNNING');
  assert.equal(q.closing.progressWaiting.replace('{{acked}}', '2').replace('{{total}}', '2'),
    '2 / 2 WORKERS CONFIRMED — WAITING FOR THE ORCHESTRATOR');
});

// ar and zh-CN are NOT checked here: they carry the English on purpose, and
// arabic-ui / zh-cn-ui PENDING_HUMAN already pin that (and demand the entry
// leave the list the day a human translates it). Checking twice would make a
// real translation fight two tests instead of one.
test('es-AR translates every quitWarning string', () => {
  const es = new Map(leaves(locale('es-AR').quitWarning));
  const same = [...EN].filter(([k, v]) => es.get(k) === v).map(([k]) => k);
  assert.deepEqual(same, [], 'es-AR quitWarning strings still in English');
  assert.ok(es.get('warn.tip').includes('<strong>') && es.get('warn.tip').includes('</strong>'),
    'es-AR tip must keep the <strong> tag the <Trans> component fills');
});

// t-472 follow-up (god): the copy is engine-neutral and the one-session body is
// singular. An agent may run claude, codex, gemini…, so "claude session" was
// wrong for most of them; and "they were holding" was wrong for ONE session.
test('the quit copy names no engine, and one session is singular', () => {
  const q = locale('en').quitWarning;
  for (const [k, v] of leaves(q)) assert.doesNotMatch(v, /claude|codex|gemini/i, `quitWarning.${k} names an engine`);
  assert.doesNotMatch(q.warn.bodyOne, /\bthey\b|\beach session\b/i, 'the one-session body must be singular');
  assert.match(q.warn.bodyMany, /all \{\{n\}\} running agent sessions/);
  const es = locale('es-AR').quitWarning.warn;
  assert.doesNotMatch(`${es.bodyOne} ${es.bodyMany}`, /claude/i, 'es-AR still names claude');
});
