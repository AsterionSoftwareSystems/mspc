'use strict';

/**
 * The Settings hero card must not be fetched from upstream in this fork.
 *
 * hero.ts pulls `docs/hero.json` from raw.githubusercontent.com/chaitanyagiri/
 * munder-difflin — upstream's repository — whenever the card mounts and its
 * cache is older than six hours. The payload exists so that it "can change
 * without a release", which in a fork means upstream choosing the plan copy, the
 * sponsor and the notice shown in the fork's own Settings dialog. The first
 * launch of the fork fetched it (hero.json, fetchedAt 10:09), alongside the
 * release-drop fetch closed by layer 4 of updates-disabled-layers.
 *
 * A sweep of every upstream URL in src/main and src/shared found this to be the
 * only other AUTOMATIC request to upstream. The rest are links opened on a
 * click (credits, release page) or third-party / user-chosen sources (the
 * skills catalog, the GitHub integration).
 *
 * The card is kept: it renders DEFAULT_HERO, the copy compiled into the app.
 *
 * Every outbound HTTPS request is recorded, and each one FAILS FAST — the fake
 * request emits 'error' on the next tick — so a regression turns red instead of
 * leaving the test waiting on getText's own 8-second timeout, or longer.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const calls = [];
const https = require('node:https');
const realRequest = https.request;
https.request = (url) => {
  calls.push(String(url && url.href ? url.href : url));
  const handlers = {};
  const req = {
    on(ev, fn) { handlers[ev] = fn; return req; },
    setTimeout() { return req; },
    destroy() {},
    end() { setImmediate(() => handlers.error && handlers.error(new Error('offline in test'))); }
  };
  return req;
};

const loadTs = require('./load-ts.cjs');
const { loadHero } = loadTs('src/main/hero.ts');
const { DEFAULT_HERO } = loadTs('src/shared/heroPayload.ts');

function tmpCache(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hero-no-upstream-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'hero.json');
}

test.after(() => { https.request = realRequest; });

test('opening Settings on a fresh install asks upstream for nothing', async (t) => {
  calls.length = 0;
  const out = await loadHero(tmpCache(t));
  assert.deepEqual(calls, [],
    'the hero card must not fetch from upstream in the fork — that request lets upstream '
    + 'decide what the fork\'s own Settings dialog says, without a release');
  // Paired PRESENCE check, the lesson of t-447: an absence assertion alone cannot
  // tell "the request was avoided" from "the code never ran". This proves the
  // call ran to completion and produced the card.
  assert.deepEqual(out.hero, DEFAULT_HERO, 'and the card still renders, from the compiled defaults');
});

test('the refresh path (force) does not reach upstream either', async (t) => {
  calls.length = 0;
  const out = await loadHero(tmpCache(t), { force: true });
  assert.deepEqual(calls, [], 'a forced refresh is still a request to upstream');
  assert.deepEqual(out.hero, DEFAULT_HERO);
});

test('a hero.json ALREADY on disk from upstream is not served either', async (t) => {
  // Anyone who launched the fork before this change has upstream's payload in
  // their cache. Serving it would still be upstream's words in the fork's dialog
  // — including a sponsor or notice upstream added later.
  calls.length = 0;
  const cache = tmpCache(t);
  fs.writeFileSync(cache, JSON.stringify({
    hero: {
      plan: { label: 'Upstream Pro', blurb: 'set by upstream' },
      sponsor: { name: 'Someone Else', url: 'https://example.com' },
      notice: 'a notice upstream chose to publish'
    },
    fetchedAt: Date.now()
  }));
  const out = await loadHero(cache);
  assert.deepEqual(out.hero, DEFAULT_HERO, 'the cached upstream payload must not reach the card');
  assert.equal(out.hero.sponsor, null, 'no sponsor the fork did not choose');
  assert.equal(out.hero.notice, null, 'no notice the fork did not write');
  assert.deepEqual(calls, []);
});

test('the fork\'s answer is final, not a degraded fallback', async (t) => {
  const out = await loadHero(tmpCache(t));
  assert.equal(out.stale, false, 'defaults are what the fork intends to show, not a failure state');
});
