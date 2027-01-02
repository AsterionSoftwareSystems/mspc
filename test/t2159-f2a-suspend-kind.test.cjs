'use strict';

// t-2159 F2a (Jim's review on PR #7): two real bugs in the first cut of onSystemResume —
// (1) lastSuspendAt was never cleared, so a resume+unlock-screen pair fired for the SAME
//     sleep episode (waking a laptop also unlocks its screen) recomputed the SAME non-null
//     awayMs twice and could notify god twice for one sleep;
// (2) lock-screen set the same clock as suspend, so a mere 20-minute screen lock (which
//     freezes nothing — no timer, no PTY, no turn is affected) could be reported to god as
//     "the machine slept", a false alarm.
// onSystemResume pulls in electron transitively (it calls hive.startRouter, armAlwaysOnBeats,
// etc., all defined in the same module as `import ... from 'electron'`), so it cannot be
// lifted and run standalone without reimplementing most of index.ts's startup wiring. Pinned
// against the literal source instead, the same way t2138-engine-turns.test.cjs and
// t562r-main-stall.test.cjs already pin untestable index.ts internals.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

test('t2159 F2a: lastAway is read into a local and cleared BEFORE awayMs is computed', () => {
  assert.match(src, /const away = lastAway;\n\s*lastAway = null;\n\s*const awayMs = away != null \? Date\.now\(\) - away\.at : null;/,
    'a second resume/unlock-screen for the SAME episode must read null, not the same stale instant again');
});

test('t2159 F2a: god is notified only when the away episode was a real suspend', () => {
  assert.match(src, /if \(away != null && awayMs != null && away\.kind === 'suspend' && awayMs >= SYSTEM_RESUME_NOTIFY_MS\) \{/,
    'a lock-screen episode must never read as "the machine slept" to god');
});

test('t2159 F2a: suspend and lock-screen each stamp their OWN kind on lastAway', () => {
  assert.match(src, /powerMonitor\.on\('suspend', \(\) => \{\n\s*lastAway = \{ at: Date\.now\(\), kind: 'suspend' \};/);
  assert.match(src, /powerMonitor\.on\('lock-screen', \(\) => \{\n\s*lastAway = \{ at: Date\.now\(\), kind: 'lock-screen' \};/);
});

test('t2159 F2a: both system-suspend log events still fire regardless of kind (keep both log events)', () => {
  const suspendBlock = src.slice(src.indexOf("powerMonitor.on('suspend'"), src.indexOf("powerMonitor.on('lock-screen'"));
  assert.match(suspendBlock, /hive\.appendLog\(\{ kind: 'system-suspend', reason: 'suspend' \}\)/);
  const lockBlock = src.slice(src.indexOf("powerMonitor.on('lock-screen'"), src.indexOf("powerMonitor.on('lock-screen'") + 400);
  assert.match(lockBlock, /hive\.appendLog\(\{ kind: 'system-suspend', reason: 'lock-screen' \}\)/);
});
