'use strict';

/**
 * t-787 — no secret crosses to a renderer, through EITHER door.
 *
 * `config:get` returned `readConfig()` whole and the `config:changed` broadcast pushed the same
 * object to every window on every save. That is the Slack signing secret and bot token, the
 * webhook secrets and the org API key, handed to the renderer for the life of the session — while
 * the product states the opposite rule in two places and already implements it for integrations.
 *
 * THE TESTS THAT MATTER HERE ARE THE ONES THAT DO NOT NAME THE FIELDS. A guard written as "assert
 * slackBotToken is gone" only ever protects the fields someone remembered on the day they wrote
 * it, and the defect being fixed IS a field nobody remembered. So the leak check plants distinctive
 * secret VALUES and then walks the whole redacted object looking for any of them, at any depth: a
 * new secret added to HarnessConfig fails this on the day it is added, not on the day it leaks.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { redactConfig, findSecretLeak, REDACTED_CONFIG_KEYS } = loadTs('src/shared/redactConfig.ts');

const SIGNING = 'SIGNING-SECRET-b7f3';
const BOT = 'xoxb-BOT-TOKEN-91ac';
const HOOK = 'GLOBAL-WEBHOOK-SECRET-3d21';
const HOOK_1 = 'PER-ENDPOINT-SECRET-aa11';
const HOOK_2 = 'PER-ENDPOINT-SECRET-bb22';
const ORG = 'ORG-API-KEY-77ff';
const REF = 'broker-handle-5e5e';

const ALL_SECRETS = [SIGNING, BOT, HOOK, HOOK_1, HOOK_2, ORG, REF];

const fullConfig = () => ({
  harnessHome: '/home/someone/hive',
  slackEnabled: true,
  slackSigningSecret: SIGNING,
  slackBotToken: BOT,
  slackChannelId: 'C123',
  slackPort: 3847,
  webhookEnabled: true,
  webhookSecret: HOOK,
  webhookPort: 3848,
  webhookTriggers: [
    { id: 'alpha', name: 'Alpha', secret: HOOK_1, enabled: true, mode: 'strict', schema: 'generic' },
    { id: 'beta', name: 'Beta', secret: HOOK_2, enabled: false, mode: 'allow-all', schema: 'generic' }
  ],
  orgTrigger: { apiKey: ORG, enabled: true, mode: 'strict' },
  integrations: [{ id: 'notion', authType: 'bearer', secretRef: REF, enabled: true }]
});

test('t-787: NOTHING secret survives redaction — found by walking, not by naming fields', () => {
  const leak = findSecretLeak(redactConfig(fullConfig()), ALL_SECRETS);
  assert.equal(leak, null, `a secret value survived at ${leak}`);
});

test('t-787: the walker is not vacuous — it finds a leak when there is one', () => {
  // Without this control the test above would pass against a walker that always returns null,
  // which is the only way a "nothing leaked" assertion can lie.
  assert.equal(findSecretLeak({ a: { b: [{ c: SIGNING }] } }, ALL_SECRETS), 'a.b.0.c');
  assert.equal(findSecretLeak({ note: `prefix ${BOT} suffix` }, ALL_SECRETS), 'note',
    'a secret EMBEDDED in a longer string still counts');
  assert.equal(findSecretLeak({ ok: 'nothing here' }, ALL_SECRETS), null);
  // A self-referencing object must not hang the walk.
  const loop = { name: 'x' }; loop.self = loop;
  assert.equal(findSecretLeak(loop, ALL_SECRETS), null);
});

test('t-787: presence is reported, so the operator can still tell configured from empty', () => {
  const redacted = redactConfig(fullConfig());
  assert.equal(redacted.hasSlackSigningSecret, true);
  assert.equal(redacted.hasSlackBotToken, true);
  assert.equal(redacted.hasWebhookSecret, true);
  assert.equal(redacted.orgTrigger.hasApiKey, true);
  assert.deepEqual(redacted.webhookTriggers.map((w) => w.hasSecret), [true, true],
    'both fixtures carry a secret; the enabled flag differs, the presence does not');
  assert.equal(redacted.integrations[0].hasSecret, true);

  // And absent is absent, not "present but empty".
  const empty = redactConfig({ slackSigningSecret: '', slackBotToken: '   ', webhookSecret: undefined,
    orgTrigger: { apiKey: '', enabled: false, mode: 'strict' },
    webhookTriggers: [{ id: 'a', name: 'A', secret: '', enabled: false, mode: 'strict', schema: 'generic' }],
    integrations: [{ id: 'i', authType: 'none', enabled: false }] });
  assert.equal(empty.hasSlackSigningSecret, false, 'an empty string is NOT a configured secret');
  assert.equal(empty.hasSlackBotToken, false, 'nor is whitespace');
  assert.equal(empty.hasWebhookSecret, false);
  assert.equal(empty.orgTrigger.hasApiKey, false);
  assert.equal(empty.webhookTriggers[0].hasSecret, false);
  assert.equal(empty.integrations[0].hasSecret, false);
});

/**
 * The property that makes the whole change safe rather than merely quiet.
 *
 * `writeConfig` merges `{...current, ...patch}`. A key PRESENT with value `undefined` overwrites
 * the stored secret; an ABSENT key leaves it alone. The Settings surfaces read their config and
 * write it back, so a redaction that merely blanked the fields would have erased every secret in
 * the file on the next save — turning a disclosure bug into a data-loss bug.
 */
test('t-787: redacted keys are OMITTED, so a renderer round-trip cannot erase a stored secret', () => {
  const redacted = redactConfig(fullConfig());
  for (const key of [...REDACTED_CONFIG_KEYS]) {
    assert.equal(key in redacted, false, `${key} must be ABSENT, not present-and-undefined`);
  }
  assert.equal('apiKey' in redacted.orgTrigger, false);
  assert.equal('secret' in redacted.webhookTriggers[0], false);
  assert.equal('secretRef' in redacted.integrations[0], false);

  // The round trip itself, against the real merge semantics.
  const stored = fullConfig();
  const merged = { ...stored, ...redacted };
  assert.equal(merged.slackSigningSecret, SIGNING, 'the stored secret survives a write-back');
  assert.equal(merged.slackBotToken, BOT);
  assert.equal(merged.webhookSecret, HOOK);
});

test('t-787: everything that is NOT a secret still reaches the renderer', () => {
  // A redaction that dropped half the settings would also pass every assertion above.
  const redacted = redactConfig(fullConfig());
  assert.equal(redacted.harnessHome, '/home/someone/hive');
  assert.equal(redacted.slackEnabled, true);
  assert.equal(redacted.slackChannelId, 'C123');
  assert.equal(redacted.slackPort, 3847);
  assert.equal(redacted.webhookPort, 3848);
  assert.equal(redacted.orgTrigger.enabled, true);
  assert.equal(redacted.orgTrigger.mode, 'strict');
  assert.deepEqual(redacted.webhookTriggers.map((w) => w.id), ['alpha', 'beta']);
  assert.equal(redacted.webhookTriggers[0].mode, 'strict');
  assert.equal(redacted.webhookTriggers[1].enabled, false);
  assert.equal(redacted.integrations[0].id, 'notion');
  assert.equal(redacted.integrations[0].enabled, true);
});

test('t-787: an absent section stays absent rather than becoming an empty one', () => {
  const bare = redactConfig({ slackEnabled: false });
  assert.equal('orgTrigger' in bare, false);
  assert.equal('webhookTriggers' in bare, false);
  assert.equal('integrations' in bare, false);
  assert.equal(bare.hasSlackSigningSecret, false);
});

/* ─────────────── the two doors, and the save that must not wipe ─────────────── */

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

test('t-787: BOTH doors redact — config:get and the config:changed broadcast', () => {
  // One door fixed and the other forgotten is the most likely way this regresses, and it would
  // leak on every save for the whole session rather than once at start-up.
  assert.match(SOURCE, /ipcMain\.handle\('config:get',[\s\S]{0,60}?redactConfig\(readConfig\(\)\)/,
    'config:get must answer with a redacted config');
  assert.match(SOURCE, /onConfigWritten\(\(config\) => \{[\s\S]{0,400}?redactConfig\(config\)[\s\S]{0,400}?send\('config:changed', safe\)/,
    'the broadcast must send the redacted object, not the raw config');
  assert.doesNotMatch(SOURCE, /send\('config:changed', config\)/,
    'the raw config must never be broadcast again');
  assert.match(SOURCE, /ipcMain\.handle\('webhooks:list',[\s\S]{0,60}?redactConfig\(readConfig\(\)\)\.webhookTriggers/,
    'webhooks:list must not hand back per-endpoint secrets');
});

test('t-787: a blank Slack field KEEPS the stored secret; clearing is explicit', () => {
  // The hazard this redaction creates. The renderer no longer knows the secret, so its input
  // starts empty — and the old handler read an empty field as "clear", which would have wiped the
  // signing secret (and stopped the Slack server) on any unrelated save.
  assert.match(SOURCE, /if \(typeof p\.signingSecret === 'string' && p\.signingSecret\.trim\(\)\) next\.slackSigningSecret = p\.signingSecret\.trim\(\);/);
  assert.match(SOURCE, /if \(typeof p\.botToken === 'string' && p\.botToken\.trim\(\)\) next\.slackBotToken = p\.botToken\.trim\(\);/);
  assert.match(SOURCE, /if \(p\.clearSigningSecret === true\) next\.slackSigningSecret = undefined;/);
  assert.match(SOURCE, /if \(p\.clearBotToken === true\) next\.slackBotToken = undefined;/);
  // The old spelling must not come back: `x.trim() || undefined` is exactly the wipe.
  assert.doesNotMatch(SOURCE, /next\.slackSigningSecret = p\.signingSecret\.trim\(\) \|\| undefined/);
  assert.doesNotMatch(SOURCE, /next\.slackBotToken = p\.botToken\.trim\(\) \|\| undefined/);
});

test('t-787: the renderer-side mirrors no longer CLAIM to hold the secrets', () => {
  // The renderer and preload each keep their own copy of the config shape, so main's redaction
  // does not propagate a type error to them. Left alone, the types would still promise
  // `slackBotToken` while runtime returned undefined — a lie that reads as a working field.
  for (const file of ['src/preload/index.ts', 'src/renderer/src/store/config.ts']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(text, /^\s*slackSigningSecret\?: string;/m, `${file} still declares slackSigningSecret`);
    assert.doesNotMatch(text, /^\s*slackBotToken\?: string;/m, `${file} still declares slackBotToken`);
    assert.doesNotMatch(text, /^\s*webhookSecret\?: string;/m, `${file} still declares webhookSecret`);
    assert.match(text, /hasSlackSigningSecret\?: boolean;/, `${file} must expose presence instead`);
    assert.match(text, /hasSlackBotToken\?: boolean;/);
  }
});
