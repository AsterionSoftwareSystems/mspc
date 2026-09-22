'use strict';

/**
 * t-773 phase 1 — the helper's own surface.
 *
 * `missionsSave` and `contextTriggerSave` already drive `persistThenApply` through every
 * failure it has, and t774-schedule-fail-closed pins that with real EACCES. This file
 * covers only what those two CANNOT reach, which is the surface the refactor ADDED:
 *
 *   - `apply` is optional, because later phases migrate writes that have no post-write
 *     work. Both current callers always pass one, so without the cases below the optional
 *     branch would be code no test can fail for — exactly the shape that lets a guard rot
 *     unnoticed until a phase-3 call site trips over it.
 *   - `prepare` receives what is STORED. Missions depends on this and would notice, but
 *     only through a merge; the contract deserves to be stated where it is read.
 *   - a refusal structurally carries its discriminant and its cause. The union makes the
 *     alternative uncompilable, and this asserts the runtime shape callers actually index
 *     `SAY[...]` with.
 *
 * Nothing here re-tests the three outcomes themselves; that is the other file's job, and
 * duplicating it would only make a future change look twice as expensive to make.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { persistThenApply } = loadTs('src/main/persistThenApply.ts');

/** A store whose write can be told to fail, standing in for config.json. */
function store(initial) {
  let value = initial;
  let failWith = null;
  return {
    read: () => value,
    write(next) { if (failWith) throw failWith; value = next; },
    breakWrites(e) { failWith = e; },
    get stored() { return value; }
  };
}

test('t773: a write with NO post-write work still reports the truth', () => {
  // The branch neither caller can reach today. `apply` is absent, so `deps.apply?.()`
  // must simply do nothing — not throw, and not turn a good write into a refusal.
  const s = store({ n: 1 });
  const reply = persistThenApply({ read: s.read, write: s.write, whenUnreadable: { n: 0 } }, () => ({ n: 2 }));

  assert.equal(reply.ok, true);
  assert.equal(reply.value.n, 2);
  assert.equal(s.stored.n, 2, 'and it really landed');
  assert.equal(reply.failure, undefined, 'a success names no failure');
});

test('t773: a FAILED write with no post-write work still returns the refusal', () => {
  // NOTE ON WHAT THIS DOES AND DOES NOT PIN. The write-fail branch reads
  // `try { deps.apply?.(); } catch {}`, and the `?.` there is NOT load-bearing: removing
  // it makes the call raise a TypeError that the very same `catch` swallows, so the
  // outcome is identical either way. That mutant SURVIVES, deliberately and knowably.
  //
  // It is left in the source because `deps.apply?.()` states the intent — apply is
  // optional — where relying on a bare catch to absorb a TypeError merely happens to
  // work. What this test actually holds is the branch's OUTCOME: a caller with no
  // post-write work gets the refusal, with its cause and the stored value, rather than an
  // exception out of the module. That is the part a future edit could really break.
  const s = store({ n: 1 });
  s.breakWrites(new Error('disk full'));
  const reply = persistThenApply({ read: s.read, write: s.write, whenUnreadable: { n: 0 } }, () => ({ n: 2 }));

  assert.equal(reply.ok, false);
  assert.equal(reply.failure, 'not-saved');
  assert.match(reply.cause, /disk full/);
  assert.equal(reply.value.n, 1, 'and the value handed back is what is still stored');
});

test('t773: `prepare` is handed what is STORED, not what was last asked for', () => {
  // The reason `prepare` is a function at all: missions must merge scheduler-owned stamps
  // out of the persisted list. If it were called with anything else the merge would be
  // silently merging against nothing.
  const s = store({ keep: 'from disk' });
  let seen = null;
  persistThenApply({ read: s.read, write: s.write, apply: () => {}, whenUnreadable: {} }, (stored) => {
    seen = stored;
    return { ...stored, added: true };
  });

  assert.deepEqual(seen, { keep: 'from disk' });
  assert.equal(s.stored.keep, 'from disk', 'and what it built from that is what was written');
  assert.equal(s.stored.added, true);
});

test('t773: when the first read throws, `prepare` is handed whenUnreadable', () => {
  // `whenUnreadable` is each caller's answer to "what does 'I cannot tell you' look like
  // for my type" — [] for missions, the requested cadence for context. If the helper
  // passed undefined instead, a merge would throw inside a path that is already failing.
  let seen = 'not called';
  const reply = persistThenApply({
    read: () => { throw new Error('config unreadable'); },
    write: () => {},
    apply: () => {},
    whenUnreadable: { sentinel: true }
  }, (stored) => { seen = stored; return stored; });

  assert.deepEqual(seen, { sentinel: true }, 'the fallback stands in for the read');
  assert.equal(reply.ok, true, 'and an unreadable BEFORE does not by itself fail the save');
});

test('t773: every refusal carries both its discriminant and its cause', () => {
  // Callers index their copy table with `failure` and interpolate `cause`. A refusal
  // missing either renders `undefined` at the user, which is how a silent failure comes
  // back in a new costume.
  const notSaved = persistThenApply({
    read: () => ({}), write: () => { throw new Error('EACCES'); }, apply: () => {}, whenUnreadable: {}
  }, () => ({}));
  const notApplied = persistThenApply({
    read: () => ({}), write: () => {}, apply: () => { throw new Error('timer teardown'); }, whenUnreadable: {}
  }, () => ({}));

  for (const [name, reply] of [['not-saved', notSaved], ['not-applied', notApplied]]) {
    assert.equal(reply.ok, false);
    assert.equal(reply.failure, name);
    assert.equal(typeof reply.cause, 'string');
    assert.ok(reply.cause.length > 0, 'a cause that renders as an empty string is no cause');
  }
  assert.notEqual(notSaved.failure, notApplied.failure,
    'the two are distinguishable — collapsing them loses the difference between "nothing was written" and "it is written but not live"');
});

test('t773: a cause that is not an Error still renders as something readable', () => {
  // `throw 'a string'` happens in the wild, and `${undefined}` at the user is a bug report
  // nobody can act on.
  const reply = persistThenApply({
    read: () => ({}), write: () => { throw 'plain string failure'; }, whenUnreadable: {}
  }, () => ({}));

  assert.equal(reply.ok, false);
  assert.equal(reply.cause, 'plain string failure');
});
