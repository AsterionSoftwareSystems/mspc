'use strict';

/**
 * t-934 — the manual es-AR audit becomes a locale gate without pretending every hit is a defect.
 *
 * Each accepted false positive is named and justified in the adjacent JSON. Comparing paths in
 * BOTH directions matters: a count of four would stay green if a real regression appeared while a
 * known false positive disappeared. A new path or a missing baseline path therefore fails by name.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const baseline = require('../tools/es-ar-accents-baseline.json');
const auditorPath = require.resolve('../tools/es-ar-accents.cjs');

function requireWithCapturedOutput() {
  const output = { stdout: '', stderr: '' };
  const stdoutWrite = process.stdout.write;
  const stderrWrite = process.stderr.write;

  process.stdout.write = (chunk) => { output.stdout += chunk.toString(); return true; };
  process.stderr.write = (chunk) => { output.stderr += chunk.toString(); return true; };
  try {
    delete require.cache[auditorPath];
    return { auditor: require(auditorPath), output };
  } finally {
    process.stdout.write = stdoutWrite;
    process.stderr.write = stderrWrite;
  }
}

test('t-936: importing the accent auditor is silent', () => {
  const { auditor, output } = requireWithCapturedOutput();
  assert.equal(typeof auditor.candidatesForFile, 'function');
  assert.deepEqual(output, { stdout: '', stderr: '' });
});

test('t-934: es-AR accent candidates equal the justified per-key baseline, not merely its count', () => {
  const { candidatesForFile } = require(auditorPath);
  const actual = candidatesForFile().hits.map(({ key }) => key).sort();
  const expected = Object.keys(baseline).sort();
  const unexpected = actual.filter((key) => !expected.includes(key));
  const disappeared = expected.filter((key) => !actual.includes(key));

  assert.deepEqual(
    { unexpected, disappeared },
    { unexpected: [], disappeared: [] },
    'Every candidate must be reviewed by key. Add a baseline entry only for a real false positive, '
      + 'with a reason; restore a missing baseline hit instead of hiding it behind an unchanged count.'
  );

  for (const key of expected) {
    assert.ok(
      typeof baseline[key] === 'string' && baseline[key].trim().length >= 20,
      `${key} needs a substantive false-positive reason`
    );
  }
});
