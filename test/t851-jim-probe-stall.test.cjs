'use strict';
// Jim's probe (review t-851): what does typeAndSubmit report when the TUI has NOT yet echoed our
// text at the moment of the first poll after the Enter? The renderer's promptBlock reads the
// xterm buffer, which only pty OUTPUT updates; in raw mode the TUI is the only echo. A stalled
// TUI (the t-591b coalesced read: text and '\r' read as ONE chunk) has drawn nothing yet, so the
// box still reads as the EMPTY prompt it was before we typed.
const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const SV = loadTs('src/shared/submitVerify.ts');
const COMPACT = '/compact Keep the current task, recent decisions, open questions, and file paths in play. Drop resolved tangents.';

// A TUI that is BUSY until `stallMs` on the fake clock: input written meanwhile is queued and
// nothing is drawn. When it wakes it reads the whole queue as one chunk: text goes in the box,
// and a '\r' inside the same chunk becomes a newline IN the box (t-591b). A '\r' read on its own
// while the box has text submits it.
function stalledTui(stallMs) {
  const t = { now: 0, box: '', queue: [], sent: [], writes: [] };
  const drain = () => {
    if (t.now < stallMs || t.queue.length === 0) return;
    const chunk = t.queue.splice(0);
    const lone = chunk.length === 1 && chunk[0] === '\r';
    for (const d of chunk) {
      if (d !== '\r') t.box += d;
      else if (lone && t.box.replace(/\s+/g, '')) { t.sent.push(t.box); t.box = ''; }
      else t.box += '\n';
    }
  };
  t.io = {
    write(d) { t.writes.push(d); t.queue.push(d); drain(); return { ok: true }; },
    sleep(ms) { t.now += ms; drain(); return Promise.resolve(); },
    screen: () => 'a plain input prompt',
    promptBlock: () => t.box.replace(/\s+/g, ' ').trim()
  };
  t.wake = () => { t.now = Math.max(t.now, stallMs); drain(); };
  return t;
}

test('premise: a stall SHORTER than the Enter gap is harmless — the text is drawn before the Enter', async () => {
  const t = stalledTui(100);            // wakes during the 140 ms gap
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'submitted');
  assert.deepEqual(t.sent, [COMPACT]);
});

test('PROBE: a stall LONGER than the Enter gap -> reported submitted after ONE Enter while the command never went in', async () => {
  const t = stalledTui(300);            // still busy when the Enter arrives (the measured 20-30 % case)
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  t.wake();                             // the TUI wakes after we already reported
  // What the caller does with `r`: 'submitted' -> acknowledge, drop from the queue, write the latch.
  assert.equal(t.sent.length, 1, `outcome=${r.outcome} enters=${r.enters}; sent=${JSON.stringify(t.sent)}; box=${JSON.stringify(t.box)}`);
});
