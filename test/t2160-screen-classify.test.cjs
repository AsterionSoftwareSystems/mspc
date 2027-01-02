'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  classifyScreen,
  ScreenCaptureBook,
  screenAvailabilityField,
  SCREEN_WAKE_JITTER_MS,
  SCREEN_ERROR_BACKOFF_MS
} = loadTs('src/shared/screenClassify.ts');

// Real samples, grepped from this codebase's own transcripts/comments rather than invented:
// - Codex, measured on 0.4.676 (src/main/engineTurns.ts:5-6): "You've hit your usage limit …
//   try again at Oct 9th".
// - Kimi, same measurement: "403 You've reached your weekly (7-day) usage limit".
// - Claude's own login-required strings (src/main/loginRequired.ts:21-22): "Not logged in ·
//   Please run /login", "Invalid API key · Please run /login".
// - Kimi's login-required string (same file, line 20): "No model configured. Run kimi and
//   use /login".
// - Claude's 5-hour window line, as the breaker itself writes it (src/main/breaker.ts:315):
//   "usage window: the account's 5-hour window is 92% used (brake at 85%), resets 14:30 UTC".

const NOW = Date.UTC(2026, 9, 5, 10, 0, 0); // 2026-10-05T10:00:00Z

test('classifyScreen: Codex usage-limit with a full try-again-at timestamp parses resetAt', () => {
  const text = "You've hit your usage limit. Upgrade to Pro or try again at Oct 9th, 2026 7:43 PM.";
  const c = classifyScreen(text, NOW);
  assert.equal(c.reason, 'usage-limit');
  assert.equal(c.resetAt, new Date(2026, 9, 9, 19, 43).getTime());
});

test('classifyScreen: Kimi weekly (7-day) usage limit classifies as weekly-limit, not usage-limit', () => {
  const text = '403 You\'ve reached your weekly (7-day) usage limit.';
  const c = classifyScreen(text, NOW);
  assert.equal(c.reason, 'weekly-limit');
});

test("classifyScreen: Claude's breaker-generated 5-hour window line parses a bare-clock resetAt", () => {
  const text = "usage window: the account's 5-hour window is 92% used (brake at 85%), resets 14:30 UTC";
  const c = classifyScreen(text, NOW);
  assert.equal(c.reason, 'usage-limit');
  assert.equal(c.resetAt, Date.UTC(2026, 9, 5, 14, 30, 0));
});

test('classifyScreen: a bare-clock reset time already past `now` rolls to tomorrow', () => {
  const text = 'You have hit your usage limit. resets 03:00 UTC';
  const c = classifyScreen(text, NOW); // NOW is 10:00 UTC, so 03:00 UTC has already passed today
  assert.equal(c.reason, 'usage-limit');
  assert.equal(c.resetAt, Date.UTC(2026, 9, 6, 3, 0, 0));
});

test('classifyScreen: usage-limit with no parseable reset phrase omits resetAt entirely', () => {
  const c = classifyScreen('You have hit your usage limit for this session.', NOW);
  assert.equal(c.reason, 'usage-limit');
  assert.equal('resetAt' in c, false);
});

for (const text of [
  'Not logged in · Please run /login',
  'Invalid API key · Please run /login',
  'No model configured. Run kimi and use /login'
]) {
  test(`classifyScreen: real login-required sample "${text}"`, () => {
    assert.equal(classifyScreen(text, NOW).reason, 'login-required');
  });
}

for (const text of ['ECONNREFUSED 127.0.0.1:443', 'fetch failed', 'getaddrinfo ENOTFOUND api.anthropic.com']) {
  test(`classifyScreen: real connection-lost sample "${text}"`, () => {
    assert.equal(classifyScreen(text, NOW).reason, 'connection-lost');
  });
}

for (const text of ['503 Service Unavailable', 'the server is overloaded, please retry', 'server_overloaded: at capacity']) {
  test(`classifyScreen: real api-error sample "${text}"`, () => {
    assert.equal(classifyScreen(text, NOW).reason, 'api-error');
  });
}

test('classifyScreen: crash and menu-prompt and unknown fallback', () => {
  assert.equal(classifyScreen('Segmentation fault (core dumped)', NOW).reason, 'crash');
  assert.equal(classifyScreen('Enter to continue · Esc to cancel', NOW).reason, 'menu-prompt');
  assert.equal(classifyScreen('$ ls -la\nfoo.txt bar.txt', NOW).reason, 'unknown');
});

test('ScreenCaptureBook: usage-limit blocks until resetAt plus the wake jitter', () => {
  const book = new ScreenCaptureBook();
  const resetAt = NOW + 3_600_000;
  const a = book.record('a-1', { reason: 'usage-limit', resetAt }, NOW);
  assert.equal(a.state, 'blocked');
  assert.equal(a.availableAt, resetAt + SCREEN_WAKE_JITTER_MS);
  assert.equal(book.isBlocked('a-1', NOW), true);
  assert.equal(book.isBlocked('a-1', a.availableAt - 1), true);
  assert.equal(book.isBlocked('a-1', a.availableAt), false, 'available the instant availableAt is reached');
});

test('ScreenCaptureBook: login-required blocks with no availableAt -- a human, not a clock', () => {
  const book = new ScreenCaptureBook();
  const a = book.record('a-1', { reason: 'login-required' }, NOW);
  assert.equal(a.state, 'blocked');
  assert.equal(a.availableAt, undefined);
  assert.equal(book.isBlocked('a-1', NOW + 999_999_999), true, 'never clears on its own');
});

test('ScreenCaptureBook: api-error backs off exponentially, 1/2/4 min on repeats, capped at the ladder max', () => {
  const book = new ScreenCaptureBook();
  const a1 = book.record('a-1', { reason: 'api-error' }, NOW);
  assert.equal(a1.availableAt, NOW + SCREEN_ERROR_BACKOFF_MS[0]);
  const a2 = book.record('a-1', { reason: 'api-error' }, NOW + 1000);
  assert.equal(a2.availableAt, NOW + 1000 + SCREEN_ERROR_BACKOFF_MS[1]);
  const a3 = book.record('a-1', { reason: 'api-error' }, NOW + 2000);
  assert.equal(a3.availableAt, NOW + 2000 + SCREEN_ERROR_BACKOFF_MS[2]);
  // Past the ladder's end, stays at the cap rather than growing further or throwing.
  for (let i = 0; i < 10; i++) book.record('a-1', { reason: 'api-error' }, NOW);
  const capped = book.record('a-1', { reason: 'api-error' }, NOW);
  assert.equal(capped.availableAt, NOW + SCREEN_ERROR_BACKOFF_MS[SCREEN_ERROR_BACKOFF_MS.length - 1]);
});

test('ScreenCaptureBook: connection-lost shares the same strike ladder as api-error', () => {
  const book = new ScreenCaptureBook();
  book.record('a-1', { reason: 'api-error' }, NOW);
  const a = book.record('a-1', { reason: 'connection-lost' }, NOW);
  assert.equal(a.availableAt, NOW + SCREEN_ERROR_BACKOFF_MS[1], 'the second strike regardless of which of the two reasons caused it');
});

test('ScreenCaptureBook: menu-prompt/crash/unknown clear any existing screen-sourced block', () => {
  const book = new ScreenCaptureBook();
  book.record('a-1', { reason: 'usage-limit', resetAt: NOW + 1000 }, NOW);
  assert.equal(book.isBlocked('a-1', NOW), true);
  const cleared = book.record('a-1', { reason: 'unknown' }, NOW);
  assert.equal(cleared, null);
  assert.equal(book.isBlocked('a-1', NOW), false);
  assert.equal(book.availabilityFor('a-1', NOW), null);
});

test('ScreenCaptureBook: since is stable across re-captures of the SAME reason, reset on a different one', () => {
  const book = new ScreenCaptureBook();
  const a1 = book.record('a-1', { reason: 'usage-limit', resetAt: NOW + 1000 }, NOW);
  const a2 = book.record('a-1', { reason: 'usage-limit', resetAt: NOW + 2000 }, NOW + 500);
  assert.equal(a2.since, a1.since);
  const a3 = book.record('a-1', { reason: 'login-required' }, NOW + 900);
  assert.equal(a3.since, NOW + 900, 'a different reason starts a fresh since');
});

test('ScreenCaptureBook: forget clears both the availability and the error-strike counter', () => {
  const book = new ScreenCaptureBook();
  book.record('a-1', { reason: 'api-error' }, NOW);
  book.forget('a-1');
  assert.equal(book.availabilityFor('a-1', NOW), null);
  const fresh = book.record('a-1', { reason: 'api-error' }, NOW);
  assert.equal(fresh.availableAt, NOW + SCREEN_ERROR_BACKOFF_MS[0], 'strike count reset, not carried over');
});

test('screenAvailabilityField: {} for null, {availability} for a real one', () => {
  assert.deepEqual(screenAvailabilityField(null), {});
  const a = { state: 'blocked', reason: 'api-error', since: NOW, source: 'screen' };
  assert.deepEqual(screenAvailabilityField(a), { availability: a });
});
