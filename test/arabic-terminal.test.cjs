'use strict';

// The terminal half of PR #213. It landed on ONE condition: that it is inert
// for everybody who has not switched it on. These tests are that condition.
// Arabic rendering CORRECTNESS is not tested here and is not claimed — it needs
// a reviewer who reads Arabic, which this one is not.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { arabicJoinRanges, isArabicCp } = loadTs('src/renderer/src/terminal/arabicJoiner.ts');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const HELLO_AR = 'مرحبا'; // 5 Arabic letters, U+0645 U+0631 U+062D U+0628 U+0627

// --- inertness: the whole basis for landing this half ----------------------

test('a row with no Arabic produces no join ranges at all', () => {
  for (const row of [
    '', 'hello world', '$ npm run build', 'const x = 42;',
    '┌───┐│ box │└───┘', // TUI box drawing
    '\x1b[31mred\x1b[0m',                 // an escape sequence that reached the row
    '你好世界',                            // CJK is not RTL and must not join
    'café — naïve « quotes »'             // latin-1 plus the punctuation used as glue
  ]) {
    assert.deepEqual(arabicJoinRanges(row), [], `joined something in: ${JSON.stringify(row)}`);
  }
});

test('glue characters alone never create a range', () => {
  // PHRASE_GLUE only extends a run that already started on an Arabic letter.
  // Its ASCII/Latin half is tested here; the rest of the list (، ؛ ؟ and the
  // tatweel ـ) sits INSIDE the Arabic block, so those are Arabic first and glue
  // second, and they are covered by the phrase tests below.
  assert.deepEqual(arabicJoinRanges(' ,.:;()«»!-—'), []);
});

test('a lone Arabic character is left alone', () => {
  // Nothing to shape across, so there is no reason to make it a span.
  assert.deepEqual(arabicJoinRanges(`a ${HELLO_AR[0]} b`), []);
});

// --- it does do its job ----------------------------------------------------

test('an Arabic word becomes one range', () => {
  assert.deepEqual(arabicJoinRanges(HELLO_AR), [[0, 5]]);
});

test('a range stops at the last Arabic character, not the trailing space', () => {
  const row = `hi ${HELLO_AR} bye`;
  assert.deepEqual(arabicJoinRanges(row), [[3, 8]]);
  assert.equal(row.slice(3, 8), HELLO_AR);
});

test('a phrase flows across the punctuation between its words', () => {
  const two = `${HELLO_AR} ${HELLO_AR}`;
  assert.deepEqual(arabicJoinRanges(two), [[0, two.length]]);
});

test('isArabicCp covers the script blocks and nothing else', () => {
  for (const cp of [0x0600, 0x06ff, 0x0750, 0x077f, 0xfb50, 0xfdff, 0xfe70, 0xfeff]) {
    assert.equal(isArabicCp(cp), true, `0x${cp.toString(16)} should be Arabic`);
  }
  for (const cp of [0x0041, 0x05ff, 0x0700, 0x4e00, 0xfb4f, 0xfe6f]) {
    assert.equal(isArabicCp(cp), false, `0x${cp.toString(16)} should not be Arabic`);
  }
});

// --- the gates -------------------------------------------------------------

test('the default follows the app language, and still never sniffs the OS locale', () => {
  // The founder amended this after the terminal half landed: picking Arabic as
  // the UI language should turn terminal RTL on by itself, because a user who
  // picked Arabic has already answered the question the toggle asks. So the
  // default is no longer a hardcoded false — it is the app language. What did
  // NOT change is where the language comes from: a choice made in this app,
  // never `navigator.languages`.
  const src = read('src/renderer/src/terminal/arabicSetting.ts');
  // Comments stripped: the file explains at length WHY it refuses to read the
  // OS locale, and naming the API it refuses to call must not read as a use.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /navigator/,
    'arabicSetting reads the OS locale again — the founder ruled that out');
  assert.match(code, /isRtlLanguage\(i18n\.language\)/,
    'the default must come from the SELECTED app language');
  assert.match(code, /override \?\? languageDefault\(\)/,
    'an explicit choice must still win over the language default');
});

test('the override is three-valued, so a deliberate choice survives a language switch', () => {
  // Two-valued would make this a derived flag with no escape hatch: an English
  // user who needs Arabic terminals for their colleagues' logs could not keep
  // it on, and an Arabic user could not get the GPU renderer's speed back.
  const src = read('src/renderer/src/terminal/arabicSetting.ts');
  assert.match(src, /type Override = boolean \| null/,
    'unset must be distinguishable from an explicit false');
  assert.match(src, /removeItem\(KEY\)/,
    'there must be a way back to following the language');
  // setArabicTerminalEnabled always WRITES, including when the new value
  // happens to equal today's language default — otherwise the choice would
  // evaporate the moment the language moved.
  const setter = src.slice(src.indexOf('export function setArabicTerminalEnabled'));
  assert.match(setter.slice(0, 300), /setItem\(KEY/,
    'an explicit choice must be persisted unconditionally');
});

test('the way back to following the language is REACHED, not merely defined', () => {
  // This is the assertion above grown a spine. `removeItem(KEY)` pins that the
  // way back EXISTS in arabicSetting.ts, and that pin was green for the whole
  // time clearArabicTerminalOverride had ZERO callers in the tree: 224 source
  // files, one word-boundary mention, its own definition. The third state was
  // unreachable — one touch of the toggle and the user was locked into on/off
  // forever — and a definition pin cannot see that, because nothing was deleted.
  // A function that exists and is never called is not a feature. So this pins
  // the CALL SITE instead, and goes red when nobody calls it.
  const DEF = 'src/renderer/src/terminal/arabicSetting.ts';
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx|js|jsx)$/.test(e.name)) files.push(rel);
    }
  })('src');

  // Comments stripped for the same reason the OS-locale test strips them: this
  // file's own prose names the function, and naming it must not read as a call.
  const callers = files.filter((f) => {
    if (f === DEF) return false;
    const code = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    return /\bclearArabicTerminalOverride\s*\(/.test(code);
  });

  assert.ok(callers.length > 0,
    'clearArabicTerminalOverride is never CALLED, so "follow the app language" is a '
    + 'state the user can leave and never return to');
  // An import is not a use, and a caller buried in code the user cannot reach is
  // not a way back either: the settings surface that owns this toggle has to be
  // the one that clears it.
  assert.ok(callers.includes('src/renderer/src/components/SettingsModal.tsx'),
    `the way back is not wired into the settings UI (callers: ${callers.join(', ') || 'none'})`);

  // And all three states have to stay reachable from the control. The cycle is
  // written against the two booleans the component holds, so it is checkable:
  // the branch that follows the language must FORCE a value, and the branch with
  // a forced value must be able to reach the clear.
  const ui = read('src/renderer/src/components/SettingsModal.tsx');
  const click = ui.slice(ui.indexOf('if (arabicFollowsLanguage) {'));
  const body = click.slice(0, click.indexOf('notifyArabicTerminalChangeAll()'));
  assert.match(body, /setArabicTerminalEnabled\(true\)/, 'forced on is unreachable');
  assert.match(body, /setArabicTerminalEnabled\(false\)/, 'forced off is unreachable');
  assert.match(body, /clearArabicTerminalOverride\(\)/, 'following the language is unreachable');
});

test('nothing Arabic is wired into a terminal unless the setting says so', () => {
  const src = read('src/renderer/src/components/terminalPool.ts');
  // All three now live in enableArabicRendering(), which exists so the first
  // attach and the live language switch cannot drift apart. The guarantee is
  // unchanged: nothing reaches a terminal except through that one function, and
  // every call to it is behind isArabicTerminalEnabled().
  const fn = src.slice(src.indexOf('function enableArabicRendering'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  for (const call of ['registerCharacterJoiner(', 'attachArabicSpacingFix(entry.host)', "classList.add('cth-bidi')"]) {
    assert.ok(body.includes(call), `${call} is not in enableArabicRendering`);
    const occurrences = src.split(call).length - 1
      - (call === 'registerCharacterJoiner(' ? src.split('deregisterCharacterJoiner(').length - 1 : 0);
    assert.equal(occurrences, 1,
      `${call} appears more than once — a second path around the gate`);
  }
  // CALL SITES, and the empty set is a FAILURE rather than a pass. This loop used
  // to stand alone, and t-409 measured what that cost: deleting BOTH calls to
  // enableArabicRendering — the feature wired to no terminal at all — left this
  // whole file 14/14 GREEN. A `for` over search results is a universal
  // quantifier, and a universal quantifier over an empty set is vacuously true,
  // so the count has to be asserted BEFORE the loop that walks it. The
  // body.includes() checks above cannot catch it either: the function stays
  // there in full, it is simply never called.
  const calls = [...src.matchAll(/enableArabicRendering\(entry\)/g)].map((m) => m.index);
  assert.ok(calls.length > 0,
    'enableArabicRendering is never CALLED — Arabic rendering reaches no terminal at all, '
    + 'and the function existing is not the same as the feature being wired');
  for (const i of calls) {
    const guard = src.lastIndexOf('isArabicTerminalEnabled()', i);
    assert.ok(guard > 0 && i - guard < 900,
      'a call to enableArabicRendering is not behind the enabled check');
  }
  // And the call has to be on the path a NEW terminal takes. Without this, the
  // live switch alone would satisfy the loop above while a terminal opened with
  // the setting already on came up unshaped.
  const attach = src.slice(src.indexOf('export function attachTerminal'));
  assert.match(attach.slice(0, attach.indexOf('\n}\n')), /enableArabicRendering\(entry\)/,
    'a terminal opened with the setting already on never gets Arabic rendering');
});

test('turning it off is a real undo, not a terminal rebuild', () => {
  // A terminal's scrollback lives only in xterm's buffer and the pty will not
  // resend it, so recreating one to apply a setting would silently eat the
  // user's history. Every step of enableArabicRendering has to be reversible.
  const src = read('src/renderer/src/components/terminalPool.ts');
  const off = src.slice(src.indexOf('function disableArabicRendering'));
  const body = off.slice(0, off.indexOf('\n}\n'));
  assert.match(body, /deregisterCharacterJoiner/, 'the joiner is never removed');
  assert.match(body, /classList\.remove\('cth-bidi'\)/, 'the bidi class is never removed');
  assert.match(body, /detachSpacing\(\)/, 'the spacing observer is never detached');
  const sweep = src.slice(src.indexOf('export function notifyArabicTerminalChangeAll'));
  const sweepBody = sweep.slice(0, sweep.indexOf('\n}\n'));
  assert.doesNotMatch(sweepBody, /\bterm\.dispose\b|acquireTerminal/,
    'the live switch must not dispose or recreate a terminal');
  // The three assertions above read the BODY of disableArabicRendering, and t-409
  // measured that blind spot: deleting the one call to it — so that turning the
  // setting off stopped undoing anything on an open terminal, which is exactly
  // what this test is named after — left the file 14/14 GREEN. Nothing had been
  // removed, so a pin on the text saw nothing. What makes the undo real is that
  // the live switch CALLS it, so that is what is pinned.
  assert.match(sweepBody, /disableArabicRendering\(/,
    'the live switch never calls disableArabicRendering — turning the setting off '
    + 'leaves every open terminal shaped, and the undo exists only as dead code');
  assert.match(sweepBody, /enableArabicRendering\(/,
    'and the same switch must still turn it ON for terminals already open');
});

test('the bidi CSS is scoped, so it cannot reach a terminal that never opted in', () => {
  const css = read('src/renderer/src/design/global.css');
  // Only the terminal-row bidi rules. global.css also has a pre-existing
  // .xterm-rows rule for ligature suppression, and a deliberately global
  // `unicode-bidi: isolate` on markdown code spans; neither is this feature.
  const rules = css.split('\n').filter((l) => l.includes('.xterm-rows > div'));
  assert.ok(rules.length > 0, 'the bidi rules vanished');
  for (const r of rules) {
    assert.ok(r.includes('.cth-bidi'),
      `an unscoped .xterm-rows rule reshapes every DOM-renderer terminal: ${r.trim()}`);
  }
});

test('the markdown direction rules use logical properties, a no-op in LTR', () => {
  // Only the .cth-md-preview rules. The separate .cth-md-card surface still
  // uses physical properties; it belongs to the RTL UI half, which is held.
  const md = read('src/renderer/src/design/global.css')
    .split('\n').filter((l) => l.trim().startsWith('.cth-md-preview') || l.includes('inline-start'))
    .join('\n');
  assert.doesNotMatch(md, /padding-left:|border-left:|margin-right:/,
    'a physical property here renders differently once dir=rtl');
  assert.match(md, /padding-inline-start|border-inline-start|margin-inline-end/);
});
