'use strict';

/**
 * t-838 — once the bytes are on disk, `config:update` must not reject.
 *
 * THE CARD ASKED FOR SOMETHING ELSE, AND MEASURING ITS PREMISE IS WHY THIS IS SMALLER.
 * It asked the renderer to RE-READ the config after a failed save and report what was actually
 * persisted. That premise was mine, declared in t-815: "config:update runs analytics and hive
 * bootstrap AFTER writeConfig, so a late throw could mean the file DID change."
 *
 * Measured at 7aa29dced, none of the four can throw:
 *
 *   analytics.setEnabled          `this.enabled = on` — a field assignment
 *   analytics.track               its only risky call (`client.capture`) is already wrapped
 *   hive.setOrchestratorMaySpawn  `this._maySpawn = on` — a field assignment
 *   openHiveServices              → `openHiveGuarded`, total by construction (try/catch, and a
 *                                   nested try/catch on its log; t-562t removed the releaseLock
 *                                   argument, so the log is the only nested guard left)
 *
 * So the ambiguity the card exists to resolve cannot arise today. But "cannot today" is a property
 * of four call sites, not a guarantee, and the next line added there would quietly restore it —
 * silently, because the failure only shows up as Settings claiming a save did not happen while the
 * file on disk says it did.
 *
 * A renderer that re-reads after every failure would be paying, forever and on every save, to
 * discover something main is in a position to simply not do. So the guarantee is made where it
 * stays true: the post-write block cannot reject. That makes the re-read unnecessary rather than
 * cheap.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MAIN = path.join(ROOT, 'src/main/index.ts');

/**
 * The REAL post-write block, lifted out of `config:update` by its own marker.
 *
 * Running the actual text is the point: a hand-written imitation of a try/catch would prove that
 * try/catch works, which nobody doubts. This proves that THIS block, as written in the file,
 * swallows a throw from the side effects it wraps.
 */
function liftPostWriteBlock(src) {
  const marker = '  // t-838 — ONCE THE BYTES ARE ON DISK, THIS HANDLER MUST NOT REJECT.';
  assert.equal(src.split(marker).length - 1, 1, 'the t-838 marker must appear exactly once');
  const from = src.indexOf('  try {', src.indexOf(marker));
  assert.ok(from > 0, 'no `try {` after the marker — the block is not wrapped');
  const end = src.indexOf('\n  }\n', src.indexOf('} catch (e) {', from));
  assert.ok(end > from, 'could not find the end of the catch');
  const lifted = src.slice(from, end + 4);
  // The cut is textual: it ends at the first `} catch (e) {` after the opening `try`. Nest another
  // try/catch inside the guarded block and that lands on the INNER one, so the lift silently
  // returns a truncated block — and the tests below would then execute a fragment while reporting
  // on the whole. They do go red today (the span and REMOVAL-RED tests catch it), but red in a
  // place that does not name the cause is a bad way to learn this. Balanced braces say it here.
  assert.equal((lifted.match(/catch\s*\(/g) || []).length, 1,
    'a second catch inside the guarded block makes every `} catch (e) {` anchor in this file ' +
    'ambiguous — the lift and the span test would both point at the wrong one. Give the nested ' +
    'one its own helper outside this block, or re-anchor both deliberately.');
  const open = (lifted.match(/\{/g) || []).length;
  const close = (lifted.match(/\}/g) || []).length;
  assert.equal(open, close,
    `the lifted block does not close (${open} { vs ${close} }): the cut landed somewhere other ` +
    'than the end of the guard, so everything below would be measuring a fragment. Declared ' +
    'limit: braces are counted textually, so a template literal with a placeholder in this block ' +
    'would skew it — then fix the cut, do not delete this check.');
  return lifted;
}

/** Run the lifted block with every collaborator stubbed; `boom` picks which one throws. */
function runBlock(blockText, boom) {
  const logged = [];
  const fail = (name) => () => { if (boom === name) throw new Error(`${name} exploded`); };
  const scope = {
    patch: { telemetryEnabled: true, orchestratorMaySpawn: true },
    next: { onboardingComplete: true, godProvider: 'claude' },
    wasOnboarded: false,
    hiveWasEnabled: false,
    analytics: { setEnabled: fail('setEnabled'), track: fail('track') },
    hive: { setOrchestratorMaySpawn: fail('spawn'), enabled: () => true },
    openHiveServices: () => { if (boom === 'bootstrap') throw new Error('bootstrap exploded'); return { ok: true }; },
    console: { log: (...a) => logged.push(a), error: (...a) => logged.push(a) }
  };
  const body = blockText.replace(/^\s*\/\/.*$/gm, '');
  const fn = new Function(...Object.keys(scope), body);
  fn(...Object.values(scope));
  return logged;
}

const SRC = fs.readFileSync(MAIN, 'utf8');

/**
 * Lifted lazily, and that is not a style choice.
 *
 * At module scope, a missing marker threw while the file was still loading, so the whole suite
 * reported as ONE failure and said nothing about which properties had gone. A broken-tree control
 * (running this file against the pre-fix tree, Angela's practice on t-815) is exactly the case
 * that hits it: every property should go red separately and name itself. A test file that cannot
 * fail informatively on the tree it is meant to fail on is measuring less than it looks.
 */
let cachedBlock;
function block() {
  if (cachedBlock === undefined) cachedBlock = liftPostWriteBlock(SRC);
  return cachedBlock;
}

// ─── The guarantee, executed ─────────────────────────────────────────────────

test('the block runs its side effects when nothing goes wrong', () => {
  let logged;
  assert.doesNotThrow(() => { logged = runBlock(block(), null); });
  // NOT just "it did not throw". The block catches everything by design, so a ReferenceError from
  // a collaborator this file forgot to stub is swallowed and logged exactly like a real failure —
  // and then every test below goes green while the collaborator it names is never reached. The
  // happy path is the only place that can detect it: here, nothing at all should have gone wrong.
  const failures = logged.filter((a) => String(a[0]).includes('post-write side effect failed'));
  assert.deepEqual(failures, [],
    'the stubs are incomplete: the block hit something this test does not provide');
});

for (const which of ['setEnabled', 'track', 'spawn', 'bootstrap']) {
  test(`a throw from ${which} does not escape the post-write block`, () => {
    // Every one of these runs AFTER persistConfig has renamed the new file into place. Letting it
    // escape would reject the IPC call, and the renderer would tell the operator their save did
    // not happen while the file on disk says it did.
    let logged;
    assert.doesNotThrow(() => { logged = runBlock(block(), which); });
    // The cause has to be THE ONE THIS TEST ARMED. Matching only the headline would accept any
    // throw at all, including a ReferenceError from an unstubbed name, which is how all four of
    // these passed while measuring nothing (see the happy-path test above).
    assert.ok(logged.some((a) => String(a[0]).includes('post-write side effect failed')
      && String(a[1]).includes(`${which} exploded`)),
      'swallowed, but not in silence — the operator is told the truth, the log keeps the cause');
  });
}

test('REMOVAL-RED: without the guard a side-effect throw rejects the save', () => {
  // The mutant is the code as it was: the same statements, no try/catch around them.
  const bare = block()
    .replace(/^\s*try \{\n/, '')
    .replace(/\n\s*\} catch \(e\) \{[\s\S]*$/, '\n');
  assert.equal(/try \{/.test(bare), false, 'the mutant must really be unwrapped');
  assert.throws(() => runBlock(bare, 'track'), /track exploded/,
    'this is the ambiguity t-815 had to leave open: a rejection that does not mean "not saved"');
});

// ─── Nothing escaped the block by being written above it ─────────────────────

/**
 * I TRIED TO EVADE MY OWN PINS BEFORE A REVIEWER HAD TO, and both of these were open.
 *
 * Three times in a row a source assertion of mine matched concrete TEXT while the defect could be
 * written another way: a spelling pin walked around by a `return` inserted above it (Kelly, S3),
 * an anchor matching two sites so deleting one left the other matching (Angela, t-829 R2), and a
 * pin counting a literal `outcome.state` that an alias slipped past (Angela, t-820 O1).
 *
 * So the check is a habit now: after writing a source assertion, try to break the thing it guards
 * WHILE KEEPING THE MATCHED TEXT ALIVE. Here that found two more:
 *
 *   A. the catch rejecting WITHOUT the word `throw` — `return Promise.reject(e)`. All eight named
 *      tests passed; it surfaced only as an unhandled-rejection artifact, which is luck, not a
 *      guard.
 *   B. a side effect added AFTER the catch closes but BEFORE the return. Undetected outright:
 *      8 pass, 0 fail. It rejects the handler after a successful write — the exact defect.
 *
 * Both are pinned by FORM now rather than by keyword.
 */

test('the guard covers the WHOLE span between the write and the return', () => {
  const from = SRC.indexOf('const next = writeConfig(patch);');
  const to = SRC.indexOf('return redactConfig(next);', from);
  const between = SRC.slice(from, to).replace(/^\s*\/\/.*$/gm, '');
  const tryAt = between.indexOf('try {');
  assert.ok(tryAt > 0, 'the guard must exist between the write and the return');

  // NOTHING BEFORE the guard: a statement there rejects before the guard can catch it.
  assert.equal(between.slice(0, tryAt).replace(/\s/g, ''), 'constnext=writeConfig(patch);',
    'a statement sits between the write and the guard, so it can still reject');

  // NOTHING AFTER it either — the half that was missing. A side effect appended once the catch has
  // closed is outside the guard just as surely as one written above it, and reads as though it
  // were covered because it sits inside the same handler.
  // Measured, not assumed: with a nested try/catch in the block, the anchor below lands on the
  // INNER catch and this test fails claiming "a statement sits between the guard and the return",
  // which is not what went wrong. A test that fails for the wrong reason sends the next person
  // looking in the wrong place, so the ambiguity is named here before it can be inherited.
  assert.equal((between.match(/catch\s*\(/g) || []).length, 1,
    'more than one catch in this span makes the anchor below ambiguous');
  const catchAt = between.indexOf('} catch (e) {');
  assert.ok(catchAt > tryAt, 'the catch must follow the try');
  const afterGuard = between.slice(between.indexOf('\n  }', catchAt) + 4).replace(/\s/g, '');
  assert.equal(afterGuard, '',
    `a statement sits between the guard and the return, where nothing catches it: ${afterGuard}`);
});

test('the catch cannot leave except by falling out of the bottom', () => {
  const b = block();
  const tail = b.slice(b.indexOf('} catch (e) {')).replace(/^\s*\/\/.*$/gm, '');
  assert.match(tail, /console\.error\(/, 'the cause must survive somewhere');
  // `throw` was the only spelling pinned before, and `return Promise.reject(e)` walked past it with
  // every named test green. Rejecting is rejecting however it is spelled, so what is pinned is the
  // FORM: nothing that transfers control out of the catch.
  for (const escape of [/\bthrow\b/, /\breturn\b/, /\breject\b/]) {
    assert.equal(escape.test(tail), false,
      `the catch can leave via ${escape} — the handler would reject after a successful write`);
  }
});
