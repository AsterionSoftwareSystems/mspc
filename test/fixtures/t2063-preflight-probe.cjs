'use strict';
/** t-2063: a trivial probe target for t2063-headless-preflight.test.cjs.
 *  headlessWorks() always appends --ozone-platform=headless, which plain
 *  `node` (unlike the real Electron binary it is meant for) rejects as a
 *  fatal "bad option" rather than ignoring — this script's own argv
 *  handling only looks at `process.argv[2]`, same as Electron tolerates
 *  trailing flags it doesn't recognize as its own switches. */
const behavior = process.argv[2];
if (behavior === 'exit0') process.exit(0);
if (behavior === 'exit1') process.exit(1);
if (behavior === 'hang') setInterval(() => {}, 1000);
if (behavior === 'hang-and-print') { console.log('PROBE-READY'); setInterval(() => {}, 1000); }
// t-2122: READY only after the preflight's first 400ms window, so the probe reaches its probeMs race (as a real
// Electron launch does) before the landmark appears.
if (behavior === 'late-print') { setTimeout(() => console.log('PROBE-READY'), 1500); setInterval(() => {}, 1000); }
