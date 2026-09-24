'use strict';

/**
 * t-821 — `config:get` must not be the thing that discovers a config field is the wrong shape.
 *
 * WHAT ACTUALLY HAPPENED, because the card and the diagnosis differ and the difference matters.
 * The 0.4.655 deploy aborted on `TypeError: integrations2.map is not a function at redactConfig`,
 * raised inside `config:get`, so the renderer never reached `renderer-ready` and the smoke timed
 * out. The reported cause was "first boot is broken". It is not: `DEFAULTS.integrations` is `[]`
 * (main/config.ts), `readConfig()` returns those defaults verbatim when no file exists, and the
 * real config on a floor machine holds `[]`. The only producer of the crashing shape was the
 * smoke's own fixture, which seeds `'integrations': {}` while every sibling list in the same
 * literal is `[]`. So a genuine first boot never hit this, and a real install never hit it.
 *
 * THAT IS NOT A REASON TO LEAVE THE CRASH IN. `config.json` is a file on disk — a hand edit, an
 * older writer, or any harness seeding a fixture can put an object where the type promises an
 * array, and a TypeScript type is not a runtime check. The blast radius is what makes it worth
 * fixing: `config:get` is awaited before the renderer can paint, so ONE malformed optional field
 * is the difference between an app that starts and an app that never appears. Coercing costs
 * nothing and removes a whole failure class; the wrong bytes stay on disk for whoever wrote them.
 *
 * These tests are REMOVAL-RED by construction: each one fails if the coercion at its site is
 * taken back out, because each asserts on a shape that a bare `.map` throws on.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { redactConfig, redactWebhookTriggers, REDACTED_CONFIG_KEYS } = loadTs('src/shared/redactConfig.ts');

const SECRETS = {
  slackSigningSecret: 'SIGNING-t821',
  slackBotToken: 'xoxb-t821',
  webhookSecret: 'HOOK-t821',
  groqApiKey: 'gsk_t821',
};

/** The exact fixture the smoke writes, reduced to the field that crashed. */
const SMOKE_SHAPE = { integrations: {} };

test('t-821: the exact shape that aborted the 0.4.655 deploy is survived, not thrown on', () => {
  // `{}` is truthy, so the `if (integrations)` guard admitted it and `.map` did not exist.
  const redacted = redactConfig({ ...SECRETS, ...SMOKE_SHAPE });
  assert.ok(Array.isArray(redacted.integrations), 'a non-array integrations must redact to an array');
  assert.equal(redacted.integrations.length, 0);
});

test('t-821: a non-array webhookTriggers is survived too — the same defect, one field over', () => {
  const redacted = redactConfig({ ...SECRETS, webhookTriggers: {} });
  assert.ok(Array.isArray(redacted.webhookTriggers));
  assert.equal(redacted.webhookTriggers.length, 0);
});

test('t-821: redactWebhookTriggers is its own door — webhooks:save/delete reach it directly', () => {
  // Hardening only `redactConfig` would leave this one throwing, and it is called from two
  // handlers that never go through `redactConfig` at all.
  assert.deepEqual(redactWebhookTriggers({}), []);
  assert.deepEqual(redactWebhookTriggers(undefined), []);
});

test('t-821: a truthy non-object orgTrigger is omitted rather than spread into junk', () => {
  // A string does not throw on spread — it becomes {0:'s',1:'t',...}, a shape no consumer expects
  // and one that would reach the renderer looking like a configured trigger.
  const redacted = redactConfig({ ...SECRETS, orgTrigger: 'not-an-object' });
  assert.equal('orgTrigger' in redacted, false);
});

test('t-821: the emptiest possible config redacts without throwing', () => {
  const redacted = redactConfig({});
  assert.equal('integrations' in redacted, false, 'absent must stay absent, not become []');
  assert.equal('webhookTriggers' in redacted, false);
  assert.equal(redacted.hasSlackBotToken, false);
});

test("t-821: the product's REAL first-boot config redacts cleanly — first boot was never the bug", () => {
  // Reads the genuine DEFAULTS through readConfig() rather than a hand-written copy of them, so
  // this keeps telling the truth if someone changes what a fresh install is born with.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't821-fresh-'));
  const prior = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try {
    const { readConfig } = loadTs('src/main/config.ts');
    const fresh = readConfig();
    assert.ok(Array.isArray(fresh.integrations), 'a fresh config is born with integrations as an ARRAY');
    const redacted = redactConfig(fresh);
    assert.ok(Array.isArray(redacted.integrations));
  } finally {
    if (prior === undefined) delete process.env.CTH_TEST_CONFIG_DIR;
    else process.env.CTH_TEST_CONFIG_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-821: a config.json on disk holding the malformed shape survives the whole read+redact path', () => {
  // End-to-end over the real reader, because the crash happened after readConfig(), not inside it:
  // `{...DEFAULTS, ...parsed}` lets a stored `{}` win over the default `[]`.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't821-ondisk-'));
  const prior = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ integrations: {}, ...SECRETS }));
    const { readConfig } = loadTs('src/main/config.ts');
    const stored = readConfig();
    // Before t-821 this read back as the stored `{}` — `{...DEFAULTS, ...parsed}` lets a stored
    // value win over the default `[]`, and nothing normalized it. The reader now does.
    assert.ok(Array.isArray(stored.integrations), 'the reader normalizes what the file got wrong');
    const redacted = redactConfig(stored);
    assert.ok(Array.isArray(redacted.integrations));
  } finally {
    if (prior === undefined) delete process.env.CTH_TEST_CONFIG_DIR;
    else process.env.CTH_TEST_CONFIG_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-821: the hardening did not weaken the redaction — every secret key is still OMITTED', () => {
  // The risk of a "make it not throw" change is that it quietly becomes a "make it not redact"
  // change. Asserted on the malformed shape, because that is the path the new code takes.
  const redacted = redactConfig({
    ...SECRETS,
    ...SMOKE_SHAPE,
    orgTrigger: { url: 'https://x', apiKey: 'ORG-t821' },
  });
  for (const key of REDACTED_CONFIG_KEYS) {
    assert.equal(key in redacted, false, `${key} must be omitted, not present`);
    const has = `has${key[0].toUpperCase()}${key.slice(1)}`;
    assert.equal(redacted[has], true, `${has} must report presence`);
  }
  assert.equal('apiKey' in redacted.orgTrigger, false);
  assert.equal(redacted.orgTrigger.hasApiKey, true);
});

/**
 * god/Jim's follow-up: the reader is the source of truth, so `readConfig` normalizes
 * `integrations` the way it already normalized `webhookTriggers` and `missions`, and the shapes
 * are exercised through the COMPOSITION `config:get` actually is.
 *
 * WHAT THIS CANNOT DO, said rather than implied: nothing in this suite boots `main/index.ts` —
 * it would start the app. So "via the real config:get" is done in two halves: the composition
 * `redactConfig(readConfig())` is exercised below over every shape, and the test after it PINS
 * that the handler is still exactly that composition. Either half alone could drift; together
 * they cannot, because changing the handler breaks the pin and changing the behaviour breaks
 * these.
 */
const SHAPES = {
  'an object (the smoke fixture)': {},
  'null': null,
  'a string': 'x',
  'a number': 7,
};

for (const [label, value] of Object.entries(SHAPES)) {
  test(`t-821: config:get survives integrations = ${label}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't821-shape-'));
    const prior = process.env.CTH_TEST_CONFIG_DIR;
    process.env.CTH_TEST_CONFIG_DIR = dir;
    try {
      fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ integrations: value, ...SECRETS }));
      const { readConfig } = loadTs('src/main/config.ts');
      const stored = readConfig();
      assert.ok(Array.isArray(stored.integrations), 'readConfig must hand every consumer an ARRAY');
      const redacted = redactConfig(stored); // exactly what `config:get` computes
      assert.ok(Array.isArray(redacted.integrations));
      assert.equal('slackBotToken' in redacted, false, 'and it still redacts');
    } finally {
      if (prior === undefined) delete process.env.CTH_TEST_CONFIG_DIR;
      else process.env.CTH_TEST_CONFIG_DIR = prior;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('t-821: an ABSENT integrations still reads as an array, and config:get is still that composition', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't821-absent-'));
  const prior = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ slackBotToken: SECRETS.slackBotToken }));
    const { readConfig } = loadTs('src/main/config.ts');
    assert.ok(Array.isArray(readConfig().integrations));
  } finally {
    if (prior === undefined) delete process.env.CTH_TEST_CONFIG_DIR;
    else process.env.CTH_TEST_CONFIG_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The pin: if `config:get` stops being redactConfig(readConfig()), the composition tested
  // above stops standing for the handler and this says so.
  const main = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(main, /ipcMain\.handle\('config:get',[\s\S]{0,80}?redactConfig\(readConfig\(\)\)/,
    "config:get must still be redactConfig(readConfig()) — the composition these tests exercise");
});

test('t-821: the reader guard and the redaction guard are INDEPENDENT, so neither is dead weight', () => {
  // Jim asked for a removal-red per guard. They defend different callers: `readConfig` protects
  // every consumer of the config (integrations.ts listRecords, the broker, the renderer), while
  // `redactConfig` lives in shared/ and is also handed objects that never passed through
  // readConfig at all — the `config:changed` broadcast builds one. Proving independence is what
  // stops a later reader from deleting one as "already handled over there".
  assert.ok(Array.isArray(redactConfig({ integrations: {} }).integrations),
    'redactConfig must stand alone: it is handed configs readConfig never saw');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/config.ts'), 'utf8');
  assert.match(src, /integrations: Array\.isArray\(cfg\.integrations\)/,
    'readConfig must normalize integrations like webhookTriggers and missions');
});

/**
 * t-821 R2 — Angela's review: the container was coerced and the ELEMENTS were not.
 *
 * `asArray` turned `integrations: {}` into `[]` and left `integrations: [null]` throwing, because
 * the destructuring `({ secretRef, ...record })` cannot take null. Same TypeError, same blast
 * radius — `config:get` throws, the renderer never paints — one field deeper. `[42, 'junk']` does
 * NOT throw: only null/undefined elements do, which is why an array that "looks fine" proves
 * nothing and why this needed its own measurement rather than an eyeball.
 */
const JUNK_ELEMENTS = [null, undefined];

for (const junk of JUNK_ELEMENTS) {
  test(`t-821 R2: integrations containing ${String(junk)} does not throw, and drops the junk`, () => {
    const out = redactConfig({ ...SECRETS, integrations: [junk, { id: 'real', secretRef: 'ref-1' }] });
    assert.equal(out.integrations.length, 1, 'the junk entry is dropped, not mapped to a phantom row');
    assert.equal(out.integrations[0].id, 'real');
    assert.equal(out.integrations[0].hasSecret, true);
    assert.equal('secretRef' in out.integrations[0], false, 'and the real record is still redacted');
  });

  test(`t-821 R2: webhookTriggers containing ${String(junk)} does not throw, through BOTH doors`, () => {
    // Through redactConfig...
    const out = redactConfig({ ...SECRETS, webhookTriggers: [junk, { id: 'w1', secret: 's' }] });
    assert.equal(out.webhookTriggers.length, 1);
    assert.equal(out.webhookTriggers[0].hasSecret, true);
    assert.equal('secret' in out.webhookTriggers[0], false);
    // ...and through the door webhooks:save / webhooks:delete actually call.
    const direct = redactWebhookTriggers([junk, { id: 'w2', secret: 's' }]);
    assert.equal(direct.length, 1);
    assert.equal('secret' in direct[0], false);
  });
}

test('t-821 R2: a non-object that is NOT null was never the bug — pinned so the filter is not over-read', () => {
  // `[42, 'junk']` never threw. Keeping this explicit stops a later reader from concluding the
  // filter exists to sanitise arbitrary junk and then "simplifying" it into something else.
  const out = redactConfig({ ...SECRETS, integrations: [42, 'junk', { id: 'real' }] });
  assert.equal(out.integrations.length, 1, 'non-objects are dropped too, for one consistent rule');
  assert.equal(out.integrations[0].id, 'real');
});

test('t-821 R2: the SAME junk element reaches readers that are not redaction doors at all', () => {
  // A 4th site, beyond the three map calls this round was scoped to, found by asking "who else
  // reads this array?" rather than "who else redacts it". `enabledIds()` reads `.enabled` off each
  // entry to decide a worker's capability scope — no redaction involved — and died on the same
  // null. The defect is a property of the STORED ARRAY, so it reaches every reader of it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't821-readers-'));
  const prior = process.env.CTH_TEST_CONFIG_DIR;
  process.env.CTH_TEST_CONFIG_DIR = dir;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      integrations: [null, { id: 'real', enabled: true, authType: 'none' }],
    }));
    const integrations = loadTs('src/main/integrations.ts');
    assert.deepEqual(integrations.enabledIds(), ['real'], 'the junk entry is skipped, the real one survives');
    const listed = integrations.listRecordsRedacted();
    assert.equal(listed.length, 1);
    assert.equal('secretRef' in listed[0], false, 'and it is still redacted');
  } finally {
    if (prior === undefined) delete process.env.CTH_TEST_CONFIG_DIR;
    else process.env.CTH_TEST_CONFIG_DIR = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
