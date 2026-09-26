'use strict';

/**
 * t-562t: the app-start marker is logged ONCE PER LAUNCH, not once per bootstrap.
 *
 * bootstrapHiveServices() takes the hive lock first, then starts everything else. A throw
 * part-way through KEEPS the lock (openHiveGuarded in hiveOpen.ts, as of this same card), so the
 * locked screen's "Try again" RESUMES under it and re-runs the WHOLE body — appending a second
 * `app-start` event inside a single launch. It re-ran under the old release-and-re-acquire path
 * too, so this guard is needed either way; the point of saying which is that a comment naming the
 * released lock in the present tense would describe the world this card deleted.
 *
 * That event is not decoration. It is how every agent reading log.jsonl detects a restart, and
 * above all a switch between a packaged build and a local one — the distinction that cost a
 * multi-hour investigation whose answer was that a local build inherits the launching shell's
 * umask while a packaged app does not. A spurious app-start therefore asserts a restart that
 * never happened, and any env/umask difference an agent reasons about gets attributed to the
 * wrong process.
 *
 * WHY THIS FILE IS NOT JUST A REGEX (Angela, t-692 R1): a source assertion matching concrete
 * text can hold while the defect walks in beside it. So the guarded block is LIFTED from
 * src/main/index.ts and RUN twice against fakes — the same technique t838 uses on the
 * config:update post-write block. Test 3 is the control: with the guard stripped, the very
 * same harness must see two events. Without it, "passes" and "cannot fail" read identically.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');

/** The `if (!hiveAppStartLogged) { ... }` block, by brace counting from its own opening line.
 *  Not a `[^}]+` capture: the body contains nested braces (the appendLog object literal), which
 *  is exactly the shape that let a multi-line assignment slip past a t-773 capture of mine. */
function liftGuardedBlock(src) {
  const marker = 'if (!hiveAppStartLogged) {';
  const at = src.indexOf(marker);
  assert.ok(at > 0, 'the app-start guard is gone from src/main/index.ts');
  assert.equal(src.split(marker).length - 1, 1, 'the guard must appear exactly once');
  let depth = 0;
  let i = src.indexOf('{', at);
  const from = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  assert.ok(i < src.length, 'unbalanced braces while lifting the guard');
  return { block: src.slice(at, i + 1), body: src.slice(from + 1, i) };
}

/** Run a lifted body N times over one shared flag, with fakes for everything it touches. */
function runTimes(bodySrc, times, { declareFlag = true } = {}) {
  const events = [];
  const hive = { appendLog: (e) => events.push(e) };
  const app = { getVersion: () => '0.4.657', isPackaged: true, getAppPath: () => '/app' };
  // eslint-disable-next-line no-new-func
  const fn = new Function(
    'hive', 'app', 'times',
    `${declareFlag ? 'let hiveAppStartLogged = false;' : ''}\n` +
      `for (let n = 0; n < times; n++) { ${bodySrc} }`
  );
  fn(hive, app, times);
  return events;
}

test('(premise) the lifted block really is the app-start appendLog, and the flag is module scope', () => {
  const { block } = liftGuardedBlock(INDEX);
  assert.match(block, /hiveAppStartLogged = true;/, 'the guard never sets its own flag — it would fire forever');
  assert.match(block, /kind: 'app-start'/, 'the lifted block is not the app-start marker');
  assert.match(block, /platform: process\.platform/, 'the lifted block is truncated');
  // Module scope, not function scope: a flag declared inside bootstrapHiveServices resets on
  // every call, which is precisely the bug. Assert the declaration sits OUTSIDE the function.
  const decl = INDEX.indexOf('let hiveAppStartLogged = false;');
  const fnAt = INDEX.indexOf('function bootstrapHiveServices(): HiveOpenGate {');
  assert.ok(decl > 0, 'the flag is not declared');
  assert.ok(decl < fnAt, 'the flag is declared INSIDE bootstrapHiveServices — it would reset on every call');
});

test('(a) a resumed bootstrap logs app-start once, not once per attempt', () => {
  // The WHOLE `if` statement, guard included -- not its body. Running the body alone would be a
  // harness that omits the very condition under test; it is how the first draft of this file
  // "passed" its control while pinning nothing (see (b)).
  const { block } = liftGuardedBlock(INDEX);
  const once = runTimes(block, 1);
  assert.equal(once.length, 1, 'the first bootstrap must log app-start');
  assert.equal(once[0].kind, 'app-start');

  const thrice = runTimes(block, 3);
  assert.equal(
    thrice.length,
    1,
    `three bootstrap attempts in one launch logged ${thrice.length} app-start events; every one after the ` +
      'first asserts a restart that never happened'
  );
});

test('(b) CONTROL: with the guard stripped, the same harness sees one event per attempt', () => {
  // The mutant is the guard's own body run WITHOUT its `if` -- i.e. exactly main's code before
  // this card. Both halves come from the same lift, so (a) and (b) differ only by the guard.
  //
  // This control earned its keep the hard way: the first draft of (a) ran `body` instead of
  // `block`, so BOTH tests were unguarded and (b) passed vacuously. A control that shares a
  // harness defect with the test it controls proves nothing, and reads exactly like one that
  // works. (a) failing is the only reason it surfaced -- so (a) and (b) must stay asymmetric in
  // the guard and in nothing else.
  const { block, body } = liftGuardedBlock(INDEX);
  assert.ok(block.includes(body) && block.length > body.length, 'block/body lift is inconsistent');
  const bare = body.replace(/hiveAppStartLogged = true;/, '');
  assert.equal(/hiveAppStartLogged/.test(bare), false, 'the mutant still consults the flag — it is not unguarded');
  const events = runTimes(bare, 3, { declareFlag: false });
  assert.equal(
    events.length,
    3,
    'the control failed: with the guard removed this harness still saw ' + events.length +
      ' event(s), so test (a) passing proves nothing'
  );
});

test('(c) the two neighbouring once-steps are left to their OWN guards, not given a per-launch flag', () => {
  // t-562t's card asked for once-guards on the closing-time settle and on missions as well.
  // Both are ALREADY idempotent, and the settle must NOT get a per-launch flag: t-624a (G2/G5)
  // deliberately REMOVED the global short-circuit in favour of a per-recipient `notified` set,
  // so a launch-scoped guard here would silently undo that card. This test pins the decision so
  // nobody "completes" the trio later by reintroducing the short-circuit.
  assert.match(
    INDEX,
    /try \{ const told = closingTime\.settleAfterRestart\(\);/,
    'the closing-time settle call changed shape — re-check t-624a before guarding it'
  );
  const settleLine = INDEX.split('\n').find((l) => l.includes('closingTime.settleAfterRestart()'));
  assert.equal(
    /hiveAppStartLogged|settledThisLaunch|alreadySettled/.test(settleLine),
    false,
    'the closing-time settle is behind a per-launch flag: that reintroduces the global short-circuit t-624a removed'
  );
  const missionsLine = INDEX.split('\n').find((l) => l.includes('ensureDefaultMissions();'));
  assert.ok(missionsLine, 'ensureDefaultMissions() call not found');
  assert.equal(
    /seededThisLaunch|alreadySeeded/.test(missionsLine),
    false,
    'ensureDefaultMissions is behind a per-launch flag: it is already idempotent via persisted opsStandupSeeded/heartbeatSeeded'
  );
});

test('(d) the services are marked ready as the LAST statement of the success path', () => {
  // Found by a mutant that SURVIVED the first draft of this file: deleting `hiveServicesReady =
  // true;` left everything green. Its consequence is not subtle — bootstrapPlan would answer
  // 'resume' forever, so every hive:lockStatus IPC (the renderer's first check, and every Try
  // again) would re-run the whole bootstrap: the router restarted underneath a live floor.
  //
  // This is a source assertion, because bootstrapHiveServices() cannot be loaded outside
  // electron. So it is written the way t-757 taught this repo to write them: pinned as a
  // STATEMENT at a known position in the body, not as text inside a character window that
  // silently admits anything.
  const from = INDEX.indexOf('function bootstrapHiveServices(): HiveOpenGate {');
  assert.ok(from > 0, 'bootstrapHiveServices is gone');
  let depth = 0;
  let i = INDEX.indexOf('{', from);
  for (; i < INDEX.length; i++) {
    if (INDEX[i] === '{') depth++;
    else if (INDEX[i] === '}' && --depth === 0) break;
  }
  const body = INDEX.slice(from, i);
  assert.equal(
    (body.match(/hiveServicesReady = true;/g) || []).length,
    1,
    'hiveServicesReady must be set exactly once inside bootstrapHiveServices'
  );
  // Last, not merely present: set early, a throw in a later step would leave the flag true and
  // the next call would skip the steps that never ran — the very conflation this card removes.
  const tail = body.slice(body.lastIndexOf('hiveServicesReady = true;'));
  assert.match(
    tail,
    /^hiveServicesReady = true;\s*return \{ ok: true \};\s*$/,
    'hiveServicesReady = true must be the last statement before the success return, with nothing that can throw after it'
  );
  // And it must be module scope, like the app-start flag: declared inside, it would reset per call.
  const decl = INDEX.indexOf('let hiveServicesReady = false;');
  assert.ok(decl > 0 && decl < from, 'hiveServicesReady must be declared at module scope, above the function');
});
