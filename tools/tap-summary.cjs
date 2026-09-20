'use strict';

/**
 * t-775 — read a child process's TAP output and say whether anything was MEASURED.
 *
 * Pulled out of the test that uses it for one reason: as an inline helper, its two
 * most important branches could not be reached. A guard against "the child never
 * started" and a guard against "a contributor was skipped away" only fire when the
 * environment misbehaves, and a healthy checkout cannot produce either — so mutating
 * those guards left every test green. That is the exact flaw this card was opened to
 * fix, one level up, so the logic lives here where synthetic TAP can drive it.
 *
 * The distinction it exists to keep: an empty failure list means "nothing failed"
 * ONLY if something ran. Otherwise it means "nothing was read", and the two look
 * identical to a caller that just counts `not ok` lines.
 */

/** Was this line reported as actually executed, rather than skipped or deferred? */
const executedLine = (line, re) => re.test(line) && !/#\s*(SKIP|TODO)\b/i.test(line);

/**
 * @param {{stdout?: string, error?: Error & {code?: string}, signal?: string, status?: number}} result
 *        what `spawnSync` gave back
 * @param {Record<string, RegExp>} contributors  name → pattern that one file's tests match
 */
function summarise(result, contributors = {}) {
  const stdout = result.stdout || '';
  const lines = stdout.split('\n');

  const num = (label) => {
    const m = stdout.match(new RegExp(`^# ${label} (\\d+)$`, 'm'));
    return m ? Number(m[1]) : null;
  };

  const failures = lines.filter((l) => l.startsWith('not ok'))
    .map((l) => l.split('- ').slice(1).join('- ').trim());

  const reported = {};
  for (const [name, re] of Object.entries(contributors)) {
    reported[name] = lines.some((l) => executedLine(l, re));
  }

  const counted = num('tests');
  const skipped = num('skipped');
  // A spawn that could not run at all can still come back with status 0 and no
  // output (EPERM under a restricted sandbox), which would otherwise be reported as
  // "printed no summary" — true, but it buries the reason.
  const spawnError = result.error
    ? `${result.error.code || ''} ${result.error.message}`.trim()
    : (result.signal ? `killed by ${result.signal}` : '');

  const ran = spawnError === ''
    && counted !== null && counted > 0
    && Object.values(reported).every(Boolean);

  return { code: result.status, failures, ran, counted, skipped, reported, spawnError, stdout };
}

module.exports = { summarise, executedLine };
