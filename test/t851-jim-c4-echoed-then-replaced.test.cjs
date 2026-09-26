'use strict';
// Jim, delta review t-851 (C4): after C1 the "someone else's text" tests (1e, t-593f B) never echo our
// text, so they finish on the no-echo path and never consult the box-based settle check. The rule
// "EMPTY means submitted, DIFFERENT does not" is therefore unpinned once the echo has been seen.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const SV = loadTs('src/shared/submitVerify.ts');
const COMPACT = '/compact Keep the current task, recent decisions, open questions, and file paths in play. Drop resolved tangents.';

test('C4. our text WAS echoed, then a person replaced it inside the verify window -> unverified, no Enter onto their line', async () => {
  const writes = [];
  const io = {
    write(d) { writes.push(d); return { ok: true }; },
    sleep() { return Promise.resolve(); },
    screen: () => 'a plain input prompt',
    // empty before we type; OUR text until the Enter (the echo); a person's text after it
    promptBlock: () => (!writes.some((w) => w !== '\r') ? '' : (writes.includes('\r') ? 'can you check the failing build' : COMPACT))
  };
  const r = await SV.typeAndSubmit(io, COMPACT);
  assert.equal(r.outcome, 'unverified', 'a box that no longer shows our text but is NOT empty proves nothing');
  assert.equal(writes.filter((w) => w === '\r').length, 1, "no retry Enter onto the person's half-typed line");
});
