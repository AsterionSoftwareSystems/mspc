'use strict';

/**
 * t-853: A MENU REFUSAL THAT CAN BE ATTRIBUTED.
 *
 * Measured (research/munder-difflin/t853-menu-blocker-stanley.md): of 176 logged
 * `deliver-blocked` events whose reason is "an interactive menu is open", NOT ONE can be
 * attributed, because the event carried the reason and nothing else. Two very different
 * situations write that identical record:
 *   - a menu really is open, and refusing is correct (an Enter would pick an option);
 *   - a menu already CLOSED, but on the watchdog's append-only tail its footer is still the last
 *     thing in the stream, and an idle agent emits nothing more to push an input box after it.
 * The same file also found the population is 82 % pre-fix (pam's 144 events end 09-19; the
 * backoff landed 09-16 and the ASK ME on 09-23), and that post-fix the backoff is visibly
 * working — so what is missing is not recovery, it is EVIDENCE.
 *
 * So the refusal now carries the footer that matched and whether an input box followed it, the
 * way t-851's `verb` carries WHICH slash command was in the way. These pins cover the two facts,
 * that the refactor did not move the verdict, and that both writers log them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SV = loadTs('src/shared/submitVerify.ts');

const FOOTER = 'Enter to select · Esc to cancel';
const OPEN_MENU = ['? Pick a session', '  1. alpha', '  2. beta', FOOTER].join('\n');
// The append-only shape: the menu closed and Claude Code redrew its input box BELOW the footer.
const CLOSED_THEN_BOX = [OPEN_MENU, '', '❯ ', '? for shortcuts'].join('\n');

test('t853 (a) the scan reports the footer and whether a box followed it', () => {
  assert.equal(SV.scanInteractiveMenu('just output\nnothing menu-ish here'), null,
    'no footer must scan to null, so an ordinary screen attaches no evidence at all');

  const open = SV.scanInteractiveMenu(OPEN_MENU);
  assert.ok(open, 'the footer shape the blocker matches must also scan');
  assert.match(open.footer, /Enter to select/);
  assert.equal(open.inputBoxAfter, false, 'nothing follows the footer on an open menu');

  const stale = SV.scanInteractiveMenu(CLOSED_THEN_BOX);
  assert.ok(stale, 'a stale footer is still a match — that is the whole ambiguity');
  assert.equal(stale.inputBoxAfter, true, 'the redrawn input box follows it');
});

test('t853 (b) the blocker is now DERIVED from the scan, and its verdict did not move', () => {
  // The refactor's whole risk: the verdict is behaviour, and 153 watchdog refusals depend on it.
  assert.equal(SV.INTERACTIVE_MENU_BLOCKER('plain output'), null);
  assert.match(String(SV.INTERACTIVE_MENU_BLOCKER(OPEN_MENU)), /an interactive menu is open/);
  assert.equal(SV.INTERACTIVE_MENU_BLOCKER(CLOSED_THEN_BOX), null,
    'a footer with an input box after it must still NOT block: an idle agent would be held forever');
  // and the verdict is exactly the scan's two facts, for every shape — no second opinion.
  for (const screen of ['plain output', OPEN_MENU, CLOSED_THEN_BOX]) {
    const scan = SV.scanInteractiveMenu(screen);
    const blocked = SV.INTERACTIVE_MENU_BLOCKER(screen) !== null;
    assert.equal(blocked, Boolean(scan) && !scan.inputBoxAfter,
      `the blocker and the scan disagree on ${JSON.stringify(screen.slice(0, 30))}; they must not be `
      + 'two implementations of one question');
  }
});

test('t853 (c) a blocked result carries the evidence, and a NON-menu block carries none', async () => {
  const io = (screen) => ({
    write: () => ({ ok: true }),
    sleep: async () => {},
    screen: async () => screen,
    promptBlock: () => ''
  });
  const onMenu = await SV.typeAndSubmit(io(OPEN_MENU), 'hello');
  assert.equal(onMenu.outcome, 'blocked');
  assert.equal(onMenu.enters, 0, 'no Enter may be sent at a menu');
  assert.match(String(onMenu.menuFooter), /Enter to select/,
    'the refusal must name WHICH menu; without it 176 events were unattributable');
  assert.equal(onMenu.inputBoxAfter, false);

  // A different blocker firing must not dress its refusal in menu evidence.
  const other = await SV.typeAndSubmit({
    ...io('irrelevant screen'),
    blockers: [() => 'a config error dialog is open']
  }, 'hello');
  assert.equal(other.outcome, 'blocked');
  assert.equal(other.menuFooter, undefined, 'a config-error refusal has no footer to report');
  assert.equal(other.inputBoxAfter, undefined);
});

test('t853 (d) the log event validates both fields the way it validates reason and verb', () => {
  const base = { kind: 'deliver-blocked', agentId: 'pam-mthquy9g' };
  const ok = SV.sanitizeDeliveryLog({ ...base, menuFooter: `x\u0007${FOOTER}\t\n`, inputBoxAfter: false }, 'watchdog');
  assert.equal(ok.inputBoxAfter, false, 'false is the BLOCKING case and must survive validation');
  assert.doesNotMatch(ok.menuFooter, /[\x00-\x1f\x7f]/, 'control characters must be stripped');
  assert.match(ok.menuFooter, /Enter to select/);

  const long = SV.sanitizeDeliveryLog({ ...base, menuFooter: 'E'.repeat(400) }, 'watchdog');
  assert.ok(long.menuFooter.length <= 120, `footer bounded, got ${long.menuFooter.length}`);

  const junk = SV.sanitizeDeliveryLog({ ...base, menuFooter: 42, inputBoxAfter: 'yes' }, 'watchdog');
  assert.equal(junk.menuFooter, undefined, 'a non-string footer is dropped, not coerced');
  assert.equal(junk.inputBoxAfter, undefined, 'a non-boolean is dropped: it arrives over IPC');

  const blank = SV.sanitizeDeliveryLog({ ...base, menuFooter: '   ' }, 'watchdog');
  assert.equal(blank.menuFooter, undefined, 'a footer that sanitizes to nothing is not a fact');
});

test('t853 (e) BOTH writers log the evidence — the comparison between paths needs both', () => {
  // The finding is a per-path split (153 watchdog / 23 renderer), so evidence on one path only
  // would leave the interesting half unattributable.
  const watchdog = src('src/main/index.ts');
  const renderer = src('src/renderer/src/hooks/useHive.ts');
  for (const [name, text] of [['index.ts (watchdog)', watchdog], ['useHive.ts (renderer)', renderer]]) {
    assert.match(text, /menuFooter/, `${name} does not log menuFooter, so its refusals stay unattributable`);
    assert.match(text, /inputBoxAfter/, `${name} does not log inputBoxAfter`);
  }
  // t-851's verb had the same gap on the watchdog path and it is closed here too: a slash refusal
  // from the watchdog could not be attributed either.
  assert.match(watchdog, /verb: r\.boxVerb/,
    'the watchdog path must log t-851 verb as well; it is the same unattributable-refusal defect');
});

test('t853 (f) the evidence describes the refusal being REPORTED, not an earlier screen', async () => {
  // What this pins: a refusal raised AFTER the text was typed (the second of three blocked exits)
  // still carries evidence, and it is that screen's. Screen 1 allows, screen 2 refuses.
  //
  // What it does NOT pin, because the code makes it unreachable: stale evidence. The scan is stored
  // only when a blocker FIRES, and every caller returns on the first refusal, so at most one
  // refusal is seen per call and there is never an earlier scan to win. An earlier version of this
  // comment claimed to pin exactly that, and the mutant settled it: keeping only the FIRST scan
  // leaves the whole suite green, because a second write cannot happen. Kept as written rather
  // than dressed up — a test whose comment claims more than it checks is how folklore starts.
  const ALLOWED = 'Enter to confirm \u00b7 Esc to go back';
  const REFUSING = 'Enter to choose a branch \u00b7 Esc to cancel';
  const screens = [
    ['? An old menu', '  a', ALLOWED, '', '\u276f ', '? for shortcuts'].join('\n'),
    ['? Pick a branch', '  main', REFUSING].join('\n')
  ];
  let i = 0;
  const r = await SV.typeAndSubmit({
    write: () => ({ ok: true }),
    sleep: async () => {},
    screen: async () => screens[Math.min(i++, screens.length - 1)],
    promptBlock: () => ''
  }, 'hello');

  assert.equal(r.outcome, 'blocked', 'screen 2 refuses, so this run must end blocked');
  assert.equal(r.typed, true, 'the text went in before that menu appeared');
  assert.match(String(r.menuFooter), /choose a branch/,
    `the evidence must come from the screen that refused, got ${JSON.stringify(r.menuFooter)}`);
  assert.doesNotMatch(String(r.menuFooter), /go back/,
    "screen 1's footer must not appear here — not because a stale scan is possible (it is not), but "
    + 'because this is what it would look like if the storing rule ever changed');
  assert.equal(r.inputBoxAfter, false, 'and its verdict input, from that same screen');
});

test('t853 (g) the 12-line window is the whole reach of the reasoning, and is pinned', () => {
  // slice(-12) is the entire basis of every verdict here and had no pin: a footer older than the
  // window is invisible, which is DELIBERATE (an append-only tail keeps ancient footers forever)
  // but silently load-bearing. Widening or narrowing it changes which refusals happen at all.
  const footer = 'Enter to select · Esc to cancel';
  const within = [...Array(10).fill('noise'), footer].join('\n');
  assert.ok(SV.scanInteractiveMenu(within), 'a footer inside the window is seen');

  const outside = [footer, ...Array(12).fill('noise')].join('\n');
  assert.equal(SV.scanInteractiveMenu(outside), null,
    'a footer pushed out of the last 12 lines is NOT seen — that is what keeps an old footer in a '
    + 'long tail from blocking forever');

  // The boundary itself, so a one-line change to the window is a red rather than a silent shift.
  const edge = [footer, ...Array(11).fill('noise')].join('\n');
  assert.ok(SV.scanInteractiveMenu(edge),
    'with exactly 11 lines after it the footer is still the 12th-from-last and must still count');
});
