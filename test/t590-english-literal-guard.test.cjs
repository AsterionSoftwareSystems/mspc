// t-590: nothing visible stays English — the source guard (Kelly + god).
//
// Keys can be checked (es-ar-completeness); a string written straight into a
// component never reaches i18n at all. This runs ./english-literals.cjs over
// src/renderer + src/shared and pins EXACTLY what it finds.
//
// REPORT MODE (until t-590's last step): test/fixtures/t590-english-literals.json listed every English
// literal still in the source as a "file | text" pair. A ratchet on the TEXT, not
// a count (Kelly, S4 review):
//   - a pair the scan finds that the fixture lacks fails: a new English string
//     slipped in — route it through t();
//   - a pair in the fixture the scan no longer finds fails too, until it is
//     removed from the fixture — so every slice records exactly what it fixed,
//     and a file can never trade one English string for another.
// Regenerate the fixture only after LOOKING at the diff (scratchpad rebaseline).
// The scanner's rules — what counts as visible English — are in its header; the
// self-test below pins one case per rule, positive and negative.
// HARD-FAIL MODE (now, t-590 S13): the fixture holds only what stays English on
// purpose, as {pair, class, reason}: data (ids, names, protocol tokens), fallback
// (English source the UI translates by id, with a test that every id has a key),
// model (agent/model-facing text, logs, diagnostics) or kept (a reviewed exception).
// A new visible string fails: route it through t(). Adding an entry is a reviewed act.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scan, SKIP_FILES } = require('./english-literals.cjs');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(__dirname, 'fixtures', 't590-english-literals.json');
const pair = (h) => `${h.file} | ${h.text}`;

test('English literals match the reviewed fixture exactly (file | text pairs)', (t) => {
  const baseline = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const found = scan(ROOT);
  const foundPairs = new Map();
  for (const h of found) if (!foundPairs.has(pair(h))) foundPairs.set(pair(h), h);
  const entries = baseline.pairs;                                      // [{pair, class, reason}] (S13)
  const base = new Set(entries.map((e) => e.pair));
  const added = [...foundPairs.keys()].filter((p) => !base.has(p));
  const gone = entries.map((e) => e.pair).filter((p) => !foundPairs.has(p));
  t.diagnostic(`t-590 report: ${foundPairs.size} English literal(s) left in ${new Set(found.map((h) => h.file)).size} file(s)`);
  assert.deepEqual(added.map((p) => `${p}   (line ${foundPairs.get(p).line}, ${foundPairs.get(p).kind})`), [],
    'New English literals — route them through t() (hard fail: only a string that never reaches a screen may be added to the fixture, with its class and reason):');
  assert.deepEqual(gone, [], 'Translated or removed — drop these pairs from test/fixtures/t590-english-literals.json:');
});

test('every English literal kept is kept on purpose: a known class, a real reason, no duplicates (S13)', () => {
  const { pairs } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const CLASSES = ['data', 'fallback', 'model', 'kept'];
  assert.deepEqual(pairs.filter((e) => typeof e !== 'object' || !CLASSES.includes(e.class)).map((e) => e.pair ?? e), [],
    'entries without a known class (data | fallback | model | kept)');
  assert.deepEqual(pairs.filter((e) => typeof e.reason !== 'string' || e.reason.trim().length < 15).map((e) => e.pair), [],
    'entries without a real reason (say where the string goes)');
  const seen = new Set(); const dup = pairs.filter((e) => seen.has(e.pair) || !seen.add(e.pair)).map((e) => e.pair);
  assert.deepEqual(dup, [], 'duplicate entries');
});

test('the scanner flags visible English and ignores everything that never reaches a screen', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't590-guard-'));
  try {
    const dir = path.join(root, 'src/renderer/src');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(root, 'src/shared'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Fixture.tsx'), `
      import { Trans } from 'react-i18next';
      type Mode = 'first value here' | 'second value here';
      // a comment that is English prose and must never count
      export function F({ t, n, x, busy, setError }: any) {
        console.log('a debug line that users never see');
        if (x === 'a comparison against prose') setError('could not save the file');
        const failed = \`\${n} files failed to load\`;
        const items = [{ id: 'row-1', label: 'Delete' }];
        return (
          <div className="flex items-center gap-2" style={{ boxShadow: 'inset 0 0 0 1px red', width: '12px' }} title="Close this dialog">
            Save changes
            {t('some.key')}
            {busy ? 'Running' : 'Stopped'}
            {x && 'current'}
            <Panel subtitle="Every message routed by the hive" note="loading" variant="primary" size="sm" data-x="an internal marker value" />
            <Schedule banner="Nothing is scheduled yet" tone="quiet" />
            <Trans i18nKey="k">fallback text that never renders</Trans>
            <Trans i18nKey="k2">nested text <strong>inside bold</strong> never renders either</Trans>
            <div title="HIVE LOCKED">CURRENT</div>
            <span>IDE</span><span>DIFF</span>
            <span>{'3 agents waiting'}</span>
            <input placeholder="Search everything" />
          </div>
        );
      }
      // S4d: plain DOM (the puck's way of writing UI) and one-word UI calls.
      export function wire(el: HTMLElement, box: HTMLInputElement, { toast, notify, setNote, setMode, useState, shows, store, setStatus, setGodStatus }: any) {
        el.title = 'Close';
        el.textContent = 'Saved';
        el.innerText = 'Loading';
        box.placeholder = 'Search';
        el.ariaLabel = 'Dismiss';
        (el as any).alt = 'Avatar';
        el.setAttribute('title', 'Pin');
        el.setAttribute('aria-label', 'Unpin');
        el.setAttribute('placeholder', 'Filter');
        el.setAttribute('alt', 'Logo');
        toast('Done!');
        toast.error('Oops');
        notify('Ready');
        setNote('synced');
        window.alert('Careful');
        confirm('Proceed?');
        store.getState().setNote('queued');          // S4e: a qualified setter is a UI call too
        setNote?.('pending'); store?.getState?.().setNote?.('parked');   // S4f: optional calls too (TS keeps '?.' out of the callee text)
        // never counted: a class list, a data-* attribute, a form value, a bare one-word
        // const, one-word args of calls that are not UI, and the attribute NAME itself
        el.className = 'foo bar';
        el.setAttribute('data-x', 'some words');
        box.value = 'Hello';
        const st = 'Pending';
        setMode('compact'); useState('idle'); shows('scheduled');
        setStatus('stopping'); store.getState().setGodStatus('booting');   // S4e: status setters write enums
        return st;
      }
    `);
    const texts = scan(root).map((h) => h.text).sort();
    assert.deepEqual(texts, [
      '3 agents waiting', 'CURRENT', 'Close this dialog', 'Delete', 'Every message routed by the hive', 'HIVE LOCKED', 'Nothing is scheduled yet',
      'Running', 'Save changes', 'Search everything', 'Stopped', 'could not save the file', 'current', 'loading',
      '… files failed to load',
      // S4d
      'Avatar', 'Careful', 'Close', 'Dismiss', 'Done!', 'Filter', 'Loading', 'Logo', 'Oops', 'Pin', 'Proceed?', 'Ready',
      'Saved', 'Search', 'Unpin', 'synced',
      // S4e, S4f
      'queued', 'pending', 'parked',
    ].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('every skipped-file rule still matches a real file (the skip list cannot rot)', () => {
  const all = [];
  // Forward-slash (t-2154): SKIP_FILES' regexes are written with forward slashes.
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : all.push(path.join(d, e.name).split(path.sep).join('/')));
  ['src/renderer/src', 'src/shared'].forEach((d) => walk(path.join(ROOT, d)));
  for (const [re, why] of SKIP_FILES) assert.ok(all.some((f) => re.test(f)), `stale skip rule ${re} (${why})`);
});
