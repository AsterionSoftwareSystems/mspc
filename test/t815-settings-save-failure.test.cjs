'use strict';

/**
 * t-815 — a failed Settings save used to look exactly like a successful one.
 *
 * THE CARD'S PREMISE WAS FALSE, and measuring it first is what turned this card into a real one.
 * It asked to "mark per field which values were persisted and which are only staged" after a
 * failed save. There is no mixture to mark:
 *
 *   - `saveAll()` makes ONE `updateConfig(patch)` call; the autoCompact branch reads first but
 *     still writes once.
 *   - `writeConfig` → `persistConfig` writes temp + rename, atomic within a filesystem, and throws
 *     on every failure it knows about.
 *
 * So the save is all-or-nothing, and marking per field would represent a state that cannot occur.
 *
 * WHAT WAS ACTUALLY THERE was worse than the card described. The footer read:
 *
 *     {saveNote && (<span style={{ color: 'var(--cth-mint)' }}>{saveNote}</span>)}
 *     {dirty && !saveNote && (<span>{t('settings.unsavedChanges')}</span>)}
 *
 * so a failure's error text was painted in the SUCCESS colour, and the "unsaved changes" hint
 * disappeared because a note existed at all. Both signals said fine while nothing had committed
 * and every edit was still staged.
 *
 * The defect underneath is the one t-829 fixed one screen over: `saveNote: string` was a single
 * field carrying two facts — what to say, and whether it worked — so the footer had to GUESS the
 * second from the first. It carries its kind now and the presentation is derived.
 *
 * WHAT THIS DELIBERATELY DOES NOT CLAIM: that nothing reached disk. `config:update` runs analytics
 * and hive bootstrap AFTER `writeConfig`, so a late throw could mean the file did change. The
 * renderer states only what it knows for certain — the save did not complete and the edits are
 * still staged here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SITE = path.join(ROOT, 'src/renderer/src/components/SettingsModal.tsx');
const MAIN_CONFIG = path.join(ROOT, 'src/main/config.ts');
const LOCALES = ['en', 'es-AR', 'ar', 'zh-CN'];

/** Comments describe mechanisms that were REMOVED, so a source assertion must not read them. */
function code(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// ─── The premise, measured rather than repeated ──────────────────────────────

test('the save is all-or-nothing, so there is no per-field mixture to mark', () => {
  const site = code(SITE);
  assert.equal((site.match(/await window\.cth\.updateConfig\(/g) || []).length, 1,
    'more than one write from this form would make a partial save reachable, and the card real');
  // Atomic on the main side: a crash leaves the old file or the new one, never half of either.
  const cfg = code(MAIN_CONFIG);
  assert.match(cfg, /renameSync|rename\(/, 'persistConfig commits by rename, not by truncating in place');
});

// ─── A failure must look like a failure ──────────────────────────────────────

test('the note carries WHETHER it worked, so the footer cannot guess', () => {
  const site = code(SITE);
  assert.match(site, /useState<\{ kind: 'saved' \| 'failed'; text: string \} \| null>\(null\)/,
    'one string answering two questions is what let a failure wear the success colour');
  assert.equal(/useState\(''\)[\s\S]{0,40}saveNote|saveNote[\s\S]{0,20}useState\(''\)/.test(site), false);
});

test('a failed save is not painted in the success colour', () => {
  const site = code(SITE);
  assert.match(site, /saveNote\.kind === 'failed' \? 'var\(--cth-coral\)' : 'var\(--cth-mint\)'/,
    'coral + role=alert is the convention this codebase already uses for failures');
  assert.match(site, /role=\{saveNote\.kind === 'failed' \? 'alert' : undefined\}/,
    'announced, not merely recoloured — a colour change alone is not reachable by everyone');
  assert.match(site, /data-settings-save-note=\{saveNote\.kind\}/, 'and observable from outside');
});

test('a failed save no longer hides the unsaved-changes hint', () => {
  const site = code(SITE);
  // The WHOLE condition, up to the `&& (` that opens the hint — not a fragment of it. A substring
  // pin on `dirty && saveNote?.kind !== 'saved'` is passed by `... && !saveNote && (`, which puts
  // the old bug back while staying green.
  assert.match(site, /\{dirty && saveNote\?\.kind !== 'saved' && \(/,
    'the old `!saveNote` read "something was said" as "it went through"');
  assert.equal(/dirty && !saveNote/.test(site), false);
});

test('a success may fade; a failure must not', () => {
  const site = code(SITE);
  // The note is the only record that the click did not take. Auto-clearing it would let the one
  // state the operator must act on disappear while they were looking somewhere else.
  const clears = site.match(/setTimeout\(\(\) => setSaveNote\(null\), \d+\)/g) || [];
  assert.equal(clears.length, 1, 'exactly one auto-clear, and it belongs to the success path');
  const savedIdx = site.indexOf("setSaveNote({ kind: 'saved'");
  const failedIdx = site.indexOf("setSaveNote({ kind: 'failed'");
  const clearIdx = site.indexOf('setTimeout(() => setSaveNote(null)');
  assert.ok(savedIdx > 0 && failedIdx > savedIdx, 'both paths exist');
  assert.ok(clearIdx > savedIdx && clearIdx < failedIdx, 'the auto-clear sits on the success path');
});

test('the failure sentence names the cause without claiming what reached disk', () => {
  const site = code(SITE);
  assert.match(site, /t\('settings\.saveFailed', \{ cause \}\)/);
  for (const loc of LOCALES) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${loc}.json`), 'utf8'));
    const s = d.settings;
    assert.equal(typeof s.saveFailed, 'string', `${loc}: settings.saveFailed is missing`);
    assert.notEqual(s.saveFailed, s.saved, `${loc}: the failure sentence collapsed into the success one`);
    // t-437: the cause is a raw error string, so it goes at the END rather than inside a sentence.
    assert.ok(s.saveFailed.trim().endsWith('{{cause}}'), `${loc}: the cause must not sit mid-sentence`);
    assert.ok(!/nothing was (written|saved to disk)/i.test(s.saveFailed),
      `${loc}: this renderer cannot know that — config:update does work after writeConfig`);
  }
});

// ─── The fade must not outlive the state it was scheduled for ────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lifts the two REAL statements out of the component and runs them on real timers. Nothing here
 *  paraphrases the source: if the component stops holding the handle, or stops cancelling it, the
 *  text below stops existing and the extraction fails before any behaviour is measured. */
function liftFade(site) {
  const cancel = /const cancelSaveNoteFade = \(\): void => \{([\s\S]*?)\n  \};/.exec(site);
  assert.ok(cancel, 'the success fade is scheduled with nothing able to cancel it');
  const schedule = /saveNoteFade\.current = setTimeout\(\(\) => setSaveNote\(null\), (\d+)\);/.exec(site);
  assert.ok(schedule, 'the success fade no longer keeps its handle, so it cannot be cancelled');
  const box = { note: null, fade: { current: null } };
  const setSaveNote = (v) => { box.note = v; };
  box.cancel = new Function('saveNoteFade', 'clearTimeout', `return () => {${cancel[1]}\n};`)(box.fade, clearTimeout);
  box.schedule = new Function('saveNoteFade', 'setTimeout', 'setSaveNote',
    `return () => { ${schedule[0]} };`)(box.fade, setTimeout, setSaveNote);
  box.ms = Number(schedule[1]);
  return box;
}

test('a pending success fade cannot wipe the failure note that replaced it', async () => {
  const b = liftFade(code(SITE));

  // CONTROL, so this test is known to measure something: the same sequence without the cancel is
  // the bug itself — the failure note vanishes on the previous success's deadline.
  b.note = { kind: 'saved', text: 'Saved' };
  b.schedule();
  b.note = { kind: 'failed', text: 'ENOSPC' };
  await sleep(b.ms + 60);
  assert.equal(b.note, null, 'control: an uncancelled fade does erase whatever came after it');

  // And with the cancel `saveAll` performs, it survives its own deadline.
  b.note = { kind: 'saved', text: 'Saved' };
  b.schedule();
  b.cancel();
  b.note = { kind: 'failed', text: 'ENOSPC' };
  await sleep(b.ms + 60);
  assert.deepEqual(b.note, { kind: 'failed', text: 'ENOSPC' },
    'a save that failed 1.8s after one that worked lost its only record');
});

test('the cancel runs where it has to: before the save, and on the way out', () => {
  const site = code(SITE);
  // Before the save — the whole opening statement, so a reordering that puts the cancel after the
  // next note is set cannot pass by substring.
  assert.match(site, /setSaveBusy\(true\); setSaveNote\(null\); cancelSaveNoteFade\(\);/,
    'saveAll must drop the previous fade before it can schedule a new one');
  assert.match(site, /useEffect\(\(\) => cancelSaveNoteFade, \[\]\)/,
    'and closing Settings mid-fade must not leave a timer pointing at a dead component');
});
