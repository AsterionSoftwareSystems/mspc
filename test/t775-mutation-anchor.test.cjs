'use strict';

/**
 * t-775 — tools/mutate.py must say WHERE a mutation anchor landed, and refuse one
 * that landed somewhere the mutant did not mean.
 *
 * The case this is built from is real (Kelly, t-771): a mutant meant to break the UI
 * fail-open anchored on `revoked: boolean;` — the interface declaration — instead of
 * the `return ... revoked: false` it was aiming at. It applied, it appeared exactly
 * once, it changed nothing, and it reported as a survivor on a security defect. A
 * count of occurrences cannot catch that, because the count was right.
 *
 * So the fixture below deliberately contains BOTH sites, exactly as the real file
 * did, and the tests drive the tool over them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TOOL = path.join(__dirname, '..', 'tools', 'mutate.py');

/** The shape that fooled the original mutant: a declaration and a return, same words. */
const FIXTURE = [
  'export interface RevokeOutcome {',
  '  hooks: WebhookTrigger[];',
  '  note: string;',
  '  revoked: boolean;',
  '}',
  '',
  'export function revokeOutcome(shown, id, reply) {',
  '  if (!reply.ok) {',
  '    return { hooks: keepTarget(shown, id), note: reply.error, revoked: false };',
  '  }',
  '  return { hooks: shown.filter((w) => w.id !== id), note: "done", revoked: true };',
  '}',
  ''
].join('\n');

function fixtureFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t775-'));
  const file = path.join(dir, 'revokeFlow.ts');
  fs.writeFileSync(file, FIXTURE);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return file;
}

function run(file, anchor, expect) {
  const args = ['--file', file, '--anchor', anchor];
  if (expect) args.push('--expect', expect);
  const r = spawnSync('python3', [TOOL, ...args], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: JSON.parse(r.stdout || '{}'), stderr: r.stderr || '' };
}

test('t775: a located anchor is reported with its line and its surroundings', (t) => {
  const file = fixtureFile(t);
  const r = run(file, 'revoked: false };');

  assert.equal(r.code, 0);
  assert.equal(r.out.ok, true);
  assert.equal(r.out.line, 9, 'the return inside the failure branch');
  // Ryan: the docstring promised `path:line` while the JSON carried only the line.
  // The claim is now true of the output, which is the only place it counts.
  assert.equal(r.out.path, file, 'the report names the file it read');
  assert.match(r.out.matched_line, /return \{ hooks: keepTarget/);
  assert.match(r.out.context, /^> +9 \|/m, 'the matched line is marked in the context');
  assert.match(r.out.context, /8 \|.*if \(!reply\.ok\)/, 'and its surroundings are shown, so the site is readable');
});

test('t775: THE CASE FROM t-771 — an anchor that lands on the interface is refused', (t) => {
  const file = fixtureFile(t);
  // `revoked: boolean;` appears exactly once, so counting says "fine". It is still
  // the wrong site: mutating a type declaration proves nothing about the branch.
  const r = run(file, 'revoked: boolean;', 'return');

  assert.equal(r.code, 1, 'a refusal the caller cannot mistake for success');
  assert.equal(r.out.ok, false);
  assert.equal(r.out.count, 1, 'the count was never the problem');
  assert.equal(r.out.line, 4);
  assert.match(r.out.reason, /does not match the expected site/);
  assert.match(r.out.reason, /prove nothing about the site you meant/);
  assert.match(r.out.context, /revoked: boolean;/, 'and it shows where it actually landed');
});

test('t775: the same expectation ACCEPTS the site the mutant meant (positive control)', (t) => {
  const file = fixtureFile(t);
  // Without this, a tool that refused everything would pass the test above.
  const r = run(file, 'revoked: false };', 'return');
  assert.equal(r.code, 0);
  assert.equal(r.out.ok, true);
  assert.equal(r.out.line, 9);
});

test('t775: the older two shapes are still caught — missing and ambiguous', (t) => {
  const file = fixtureFile(t);

  const missing = run(file, 'revoked: undefined;');
  assert.equal(missing.code, 1);
  assert.equal(missing.out.count, 0);
  assert.match(missing.out.reason, /does not appear/);

  const ambiguous = run(file, 'revoked: ');
  assert.equal(ambiguous.code, 1);
  assert.equal(ambiguous.out.count, 3, 'declaration plus both returns');
  assert.match(ambiguous.out.reason, /ambiguous/);
});

test('t775: with no expectation it still reports the landing site rather than staying silent', (t) => {
  const file = fixtureFile(t);
  // A mutant that declares nothing is accepted — but the run is still readable as
  // "it mutated THIS", which is what makes a survivor worth believing.
  const r = run(file, 'revoked: boolean;');
  assert.equal(r.code, 0, 'no expectation means no refusal');
  assert.equal(r.out.line, 4);
  assert.match(r.out.context, /^> +4 \|/m);
});
