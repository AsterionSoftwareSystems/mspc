'use strict';

/**
 * t-850 — THE PRODUCER'S `bundle list-heads` GUARD: more than one advertised head is a refusal,
 * and a `list-heads` that throws is a refusal too — never a success.
 *
 * These are Kelly's P3 and P4 from the t-819 gate (t819-gate-kelly.md), the two mutants that
 * survived there and that t-841 did NOT close: t-841 hardened the CONSUMER side (`quarantine.ts`),
 * and P3/P4 live in the PRODUCER, in `bundleCandidate`. That mix-up is the reason this card exists
 * as its own card, and the reason its title names the file.
 *
 * Measured before writing a line of it (and this is the whole justification for the card being a
 * test pin rather than a code change): with the guard's line-count check deleted, and again with
 * its try/catch deleted, the focused set of every test that touches `bundleCandidate` stays
 * 52/52 green. Both guards were correct and both were unpinned.
 *
 * WHAT EACH CASE COSTS TO BELIEVE, said plainly:
 *
 *   - The repo, the commits, the bundle and its bytes are REAL git throughout. Only the ONE
 *     `bundle list-heads` call is intercepted, and only in the two cases that need an output real
 *     git will not produce.
 *   - That "will not produce" is not a claim I inherited — case (3) MEASURES it against the git on
 *     the machine running the test, so a future git that starts printing two lines for a
 *     fully-qualified ref turns that case red instead of quietly making case (1) hypothetical.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { bundleCandidate } = loadTs('src/main/teamlink/remoteArtifact.ts');

const CORR = '11111111-2222-4333-8444-555555555555';
const BRANCH = `team/remote-${CORR}`;
const REF = `refs/heads/${BRANCH}`;

const git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '' };
};
const gitOrThrow = (dir, args) => {
  const r = git(dir, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return r.stdout.trim();
};

/** A real repo: an agreed base, the card's work on the result branch, and one unrelated trunk
 *  commit that nobody asked to send — the commit a smuggled second head would carry. */
function repo(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t850-${label}-`));
  gitOrThrow(dir, ['init', '-q', '-b', 'main']);
  gitOrThrow(dir, ['config', 'user.email', 't850@example.invalid']);
  gitOrThrow(dir, ['config', 'user.name', 't850']);
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'base']);
  const base = gitOrThrow(dir, ['rev-parse', 'HEAD']);

  gitOrThrow(dir, ['checkout', '-q', '-b', BRANCH]);
  fs.writeFileSync(path.join(dir, 'card.txt'), 'the card result');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'card work']);
  const candidate = gitOrThrow(dir, ['rev-parse', 'HEAD']);

  gitOrThrow(dir, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(dir, 'private.txt'), 'local work nobody asked to send');
  gitOrThrow(dir, ['add', '-A']); gitOrThrow(dir, ['commit', '-q', '-m', 'unrelated local work']);
  return { dir, base, candidate, unrelated: gitOrThrow(dir, ['rev-parse', 'HEAD']) };
}

/** Real deps. `onListHeads` intercepts ONLY `bundle list-heads`; everything else is real git. */
function deps(root, onListHeads) {
  let n = 0;
  return {
    git: (repoPath, args) => {
      const isListHeads = args[0] === 'bundle' && args[1] === 'list-heads';
      if (isListHeads && onListHeads) return onListHeads(() => git(repoPath, args));
      return git(repoPath, args);
    },
    bundlePath: () => path.join(root, `out-${n++}.bundle`),
    readBundle: (p) => fs.readFileSync(p),
    removeBundle: (p) => { try { fs.unlinkSync(p); } catch { /* best effort */ } }
  };
}
const tmp = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `t850-${label}-`));

/* ─────── (1) P3: a second advertised head is a refusal ─────── */

test('t-850 (P3) REMOVAL-RED: a bundle advertising a SECOND head is refused, not sent', () => {
  const r = repo('p3');
  let seen = null;

  // The real `list-heads` output, plus one more head naming the unrelated trunk commit. This is
  // the shape that matters: the promised tip stays FIRST, so the oid comparison downstream still
  // passes and the line count is the only thing standing between a smuggled head and a send.
  const made = bundleCandidate(deps(tmp('p3'), (real) => {
    const out = real();
    seen = `${out.stdout.trim()}\n${r.unrelated} refs/heads/smuggled\n`;
    return { status: out.status, stdout: seen };
  }), r.dir, r.base, BRANCH, 64 * 1024 * 1024);

  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' },
    'an extra advertised head must be refused');

  // WHY it was refused, pinned so a later edit cannot make this case pass for the wrong reason:
  // the fixture deliberately satisfies BOTH other halves of the guard. Without these, a test that
  // broke the oid prefix would look like a line-count pin while measuring something else.
  assert.ok(seen.trim().toLowerCase().startsWith(r.candidate),
    'the fixture keeps the promised tip first — so the oid check PASSES and only the count refuses');
  assert.equal(seen.trim().split('\n').length, 2, 'and it really is two lines');
  assert.notEqual(r.unrelated, r.candidate, 'the second head is a different commit — real smuggling');
});

/* ─────── (2) P4: a throwing `list-heads` is a refusal, not a success ─────── */

test('t-850 (P4) REMOVAL-RED: `list-heads` throwing is bundle-failed — it never escapes or succeeds', () => {
  const r = repo('p4');
  let called = 0;

  const made = bundleCandidate(deps(tmp('p4'), () => {
    called += 1;
    // What a real failure looks like here: the bundle file vanished, the spawn failed, the process
    // was killed. `deps.git` is free to throw and the producer has to answer for it.
    throw new Error('git spawn failed');
  }), r.dir, r.base, BRANCH, 64 * 1024 * 1024);

  assert.equal(called, 1, 'the guard really reached list-heads');
  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' },
    'a throw must become a named refusal, not an exception the caller has to guess about');
});

/* ─────── (3) the boundary the two cases above rest on, MEASURED not assumed ─────── */

test('t-850: real git prints 0 or 1 lines for a fully-qualified ref — which is why P3 needs injection', () => {
  const r = repo('real');
  const dir = tmp('real');
  const bundle = path.join(dir, 'real.bundle');

  // A bundle that advertises three heads, one of them a TAG sharing the branch's short name —
  // the nearest thing to a real two-line answer.
  gitOrThrow(r.dir, ['tag', BRANCH.replace('team/', 'tag-'), r.unrelated]);
  gitOrThrow(r.dir, ['bundle', 'create', bundle, REF, 'refs/heads/main',
    `refs/tags/${BRANCH.replace('team/', 'tag-')}`]);

  assert.equal(gitOrThrow(r.dir, ['bundle', 'list-heads', bundle]).split('\n').length, 3,
    'the bundle really does advertise three heads');
  assert.equal(gitOrThrow(r.dir, ['bundle', 'list-heads', bundle, REF]).split('\n').length, 1,
    'but filtering by the fully-qualified ref prints exactly one');
  assert.equal(git(r.dir, ['bundle', 'list-heads', bundle, BRANCH]).stdout.trim(), '',
    'and an UNQUALIFIED name matches nothing — there is no suffix matching here');

  // So two lines cannot come out of the producer's own call today. Case (1) injects it on purpose,
  // and if a future git changes this, THIS case goes red and says so.
});

/* ─────── (4) what `!== 1` does and does not reject ─────── */

test('t-850: EMPTY list-heads output passes the line count and is caught by the oid check instead', () => {
  const r = repo('empty');

  // `''.split('\n')` is `['']` — length 1. So the count check reads like "exactly one line" and
  // in fact admits the empty string; the refusal comes from the oid prefix. Both halves are
  // pinned here because a future simplification that keeps only one of them must not look safe.
  const made = bundleCandidate(deps(tmp('empty'), (real) => ({ status: real().status, stdout: '' })),
    r.dir, r.base, BRANCH, 64 * 1024 * 1024);

  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' }, 'empty output is a refusal');
  assert.equal(''.trim().split('\n').length, 1,
    'and it is NOT the line count that refuses it — that check admits the empty string');
});

/* ─────── (5) the half of the same guard NOBODY named, found by applying the rule to the guard ─────── */

/**
 * Not one of the card's two items, and called out rather than slipped in.
 *
 * P3 and P4 came out of a mutant run, so I ran the same idea across the WHOLE guard instead of just
 * the two halves I was sent: the condition has three halves (exit status, line count, oid prefix)
 * plus the try/catch. With the new cases above in place, deleting the oid prefix goes red (t-819's
 * TOCTOU case and case (4) here), but deleting `advertised.status !== 0` stayed green at 56/56 — a
 * fourth unpinned half, sibling to the two I was asked for, at the same cost.
 *
 * The rule it comes from is the one Angela pushed back on me with on t-782: for each half of a
 * compound guard, some case must trip THAT half alone. A guard is not covered because some mutant
 * of it dies.
 */
test('t-850: a NON-ZERO list-heads exit is refused even when its stdout looks perfect', () => {
  const r = repo('status');
  let printed = null;

  // The hard version on purpose: stdout is the real, correct, single line naming the promised tip.
  // Every other half of the guard passes. Only the exit status says something went wrong — which is
  // the case where trusting stdout would send a bundle whose advertisement git never stood behind.
  const made = bundleCandidate(deps(tmp('status'), (real) => {
    const out = real();
    printed = out.stdout;
    return { status: 1, stdout: out.stdout };
  }), r.dir, r.base, BRANCH, 64 * 1024 * 1024);

  assert.deepEqual(made, { ok: false, reason: 'bundle-failed' },
    'a non-zero exit is a refusal even when the output would have passed');

  assert.ok(printed.trim().toLowerCase().startsWith(r.candidate),
    'the stdout really was the promised tip — so the oid half PASSED');
  assert.equal(printed.trim().split('\n').length, 1,
    'and really was one line — so the count half PASSED too; only the status refuses here');
});
