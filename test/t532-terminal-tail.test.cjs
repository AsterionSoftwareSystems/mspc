'use strict';

/**
 * t-532 stage 1 — the data path of the Pro monitor's live terminal tail.
 * The tail is read from the xterm buffer terminalPool already keeps per pty:
 * plain text, no IPC, no new terminal, polled only while visible.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { tailFromBuffer, TAIL_LINES, TAIL_MAX_SCAN, TAIL_MAX_CHARS } = loadTs('src/renderer/src/components/terminalTail.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const poolSrc = read('src/renderer/src/components/terminalPool.ts');
const hookSrc = read('src/renderer/src/hooks/useTerminalTails.ts');
const tailSrc = read('src/renderer/src/components/terminalTail.ts');

/** A stand-in for xterm's IBuffer: rows as strings, trailing spaces trimmed on
 *  request like translateToString(true), and every getLine counted. */
function fakeBuffer(rows) {
  const buf = {
    reads: 0,
    length: rows.length,
    getLine(y) {
      buf.reads++;
      if (y < 0 || y >= rows.length) return undefined;
      const r = rows[y];
      return r === null ? undefined : { translateToString: (trim) => (trim ? r.replace(/\s+$/, '') : r) };
    }
  };
  return buf;
}

test('t532: the frames show 3 lines, so the default tail is 3', () => {
  assert.equal(TAIL_LINES, 3);
});

test('t532: the last rows with content come back top to bottom, trailing blanks skipped', () => {
  const buf = fakeBuffer(['old', 'one', 'two', 'three', '', '   ']);
  assert.deepEqual(tailFromBuffer(buf, 3), ['one', 'two', 'three']);
});

test('t532: the box a TUI draws around its input is not content; text inside it is', () => {
  const buf = fakeBuffer([
    '● Bash npm test',
    '╭──────────────────╮',
    '│ > hello there    │',
    '╰──────────────────╯',
    '  ⏵⏵ bypass permissions on',
    '│                  │'
  ]);
  assert.deepEqual(tailFromBuffer(buf, 3), ['● Bash npm test', '│ > hello there    │', '  ⏵⏵ bypass permissions on']);
});

test('t532: a screen of blank rows over a huge scrollback is a bounded scan, not a walk of the history', () => {
  const rows = new Array(100000).fill('');
  rows[0] = 'ancient line far up the scrollback';
  const buf = fakeBuffer(rows);
  assert.deepEqual(tailFromBuffer(buf, 3), []);
  assert.ok(buf.reads <= TAIL_MAX_SCAN, `read ${buf.reads} rows`);
});

test('t532: a long line is cut before it reaches React', () => {
  const buf = fakeBuffer(['x'.repeat(5000)]);
  assert.equal(tailFromBuffer(buf, 1)[0].length, TAIL_MAX_CHARS);
});

test('t532: n <= 0, an empty buffer and a missing row are all safe', () => {
  assert.deepEqual(tailFromBuffer(fakeBuffer(['a']), 0), []);
  assert.deepEqual(tailFromBuffer(fakeBuffer([]), 3), []);
  assert.deepEqual(tailFromBuffer(fakeBuffer(['a', null, 'b']), 3), ['a', 'b']);
});

test('t532: each pty\'s tail comes only from its own buffer (no output in the wrong card)', () => {
  const a = fakeBuffer(['alpha-1', 'alpha-2']);
  const b = fakeBuffer(['beta-1', 'beta-2']);
  const ta = tailFromBuffer(a, 3), tb = tailFromBuffer(b, 3);
  assert.ok(ta.every((l) => l.startsWith('alpha')) && tb.every((l) => l.startsWith('beta')));
});

test('t532 NEGATIVE CONTROL: the naive "last 3 rows" would show the input box and blanks instead of the work', () => {
  const rows = ['● Edit src/a.ts', '╭────╮', '│    │', '╰────╯', ''];
  const naive = rows.slice(-3).map((r) => r.replace(/\s+$/, ''));
  assert.notDeepEqual(naive, tailFromBuffer(fakeBuffer(rows), 3));
  assert.deepEqual(tailFromBuffer(fakeBuffer(rows), 3), ['● Edit src/a.ts']);
});

// ── the pool accessor and the poll ───────────────────────────────────────────

function fnBody(src, sig) {
  const start = src.indexOf(sig);
  assert.ok(start >= 0, `missing: ${sig}`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('unbalanced');
}

test('t532: peekTerminalTail reads the pooled buffer and never creates a terminal', () => {
  const body = fnBody(poolSrc, 'export function peekTerminalTail(');
  assert.match(body, /pool\.get\(ptyId\)/);
  assert.match(body, /tailFromBuffer\(entry\.term\.buffer\.active, n\)/);
  assert.doesNotMatch(body, /acquireTerminal|new Terminal|pool\.set/);
  assert.match(body, /catch/);
});

test('t532: the poll runs through whenVisible, is cleared on unmount, and only while enabled', () => {
  assert.match(hookSrc, /setInterval\(whenVisible\(tick\), TAIL_POLL_MS\)/);
  assert.match(hookSrc, /return \(\) => clearInterval\(timer\)/);
  assert.match(hookSrc, /if \(!enabled\) return;/);
});

test('t532: no IPC anywhere in the tail path (the buffer is already in the renderer)', () => {
  for (const src of [hookSrc, tailSrc, fnBody(poolSrc, 'export function peekTerminalTail(')]) {
    assert.doesNotMatch(src, /window\.cth|ipcRenderer|invoke\(/);
  }
});

test('t532: a quiet floor re-renders nothing (state is returned unchanged when no tail moved)', () => {
  assert.match(hookSrc, /return changed \? next : prev;/);
});
