'use strict';

/**
 * t-787 — no secret crosses to a renderer, through EITHER door.
 *
 * `config:get` returned `readConfig()` whole and the `config:changed` broadcast pushed the same
 * object to every window on every save. That is the Slack signing secret and bot token, the
 * webhook secrets and the org API key, handed to the renderer for the life of the session — while
 * the product states the opposite rule in two places and already implements it for integrations.
 *
 * R2 (Jim's review): the FIELD guard below was field-blind and held; the DOOR guard was not. It
 * asserted on "both doors", i.e. on the list of handlers in my own head, and three more handlers
 * returned the whole config: `config:update` (on every settings save), `config:setAgentTokenCap`
 * and `app:setNotifications`. A guard that enumerates is only as good as its enumeration, so the
 * door check now ENUMERATES MECHANICALLY — every return-position config producer in main/index.ts
 * — and a new one is a failure until somebody classifies it.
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

const { redactConfig, redactWebhookTriggers, findSecretLeak, REDACTED_CONFIG_KEYS } = loadTs('src/shared/redactConfig.ts');

const SIGNING = 'SIGNING-SECRET-b7f3';
const BOT = 'xoxb-BOT-TOKEN-91ac';
const HOOK = 'GLOBAL-WEBHOOK-SECRET-3d21';
const HOOK_1 = 'PER-ENDPOINT-SECRET-aa11';
const HOOK_2 = 'PER-ENDPOINT-SECRET-bb22';
const ORG = 'ORG-API-KEY-77ff';
const REF = 'broker-handle-5e5e';
// R2/F2: `config.ts` and `floorPackage.ts` both already called this a secret that never crosses
// IPC. The R1 fixture had no Groq key at all, which is why the field-blind walker could not have
// caught it — a walker only finds what the fixture plants.
const GROQ = 'gsk_GROQ-API-KEY-4c8e';

const ALL_SECRETS = [SIGNING, BOT, HOOK, HOOK_1, HOOK_2, ORG, REF, GROQ];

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
  freeflowEnabled: true,
  groqApiKey: GROQ,
  freeflowModel: 'whisper-large-v3-turbo',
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
  assert.equal(redacted.hasGroqApiKey, true);
  assert.equal(redacted.orgTrigger.hasApiKey, true);
  assert.deepEqual(redacted.webhookTriggers.map((w) => w.hasSecret), [true, true],
    'both fixtures carry a secret; the enabled flag differs, the presence does not');
  assert.equal(redacted.integrations[0].hasSecret, true);

  // And absent is absent, not "present but empty".
  const empty = redactConfig({ slackSigningSecret: '', slackBotToken: '   ', webhookSecret: undefined,
    groqApiKey: '  ',
    orgTrigger: { apiKey: '', enabled: false, mode: 'strict' },
    webhookTriggers: [{ id: 'a', name: 'A', secret: '', enabled: false, mode: 'strict', schema: 'generic' }],
    integrations: [{ id: 'i', authType: 'none', enabled: false }] });
  assert.equal(empty.hasSlackSigningSecret, false, 'an empty string is NOT a configured secret');
  assert.equal(empty.hasSlackBotToken, false, 'nor is whitespace');
  assert.equal(empty.hasWebhookSecret, false);
  assert.equal(empty.hasGroqApiKey, false);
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
  assert.equal(merged.groqApiKey, GROQ);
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
  assert.equal(redacted.freeflowEnabled, true, 'the FLAG is not the key');
  assert.equal(redacted.freeflowModel, 'whisper-large-v3-turbo');
});

test('t-787: an absent section stays absent rather than becoming an empty one', () => {
  const bare = redactConfig({ slackEnabled: false });
  assert.equal('orgTrigger' in bare, false);
  assert.equal('webhookTriggers' in bare, false);
  assert.equal('integrations' in bare, false);
  assert.equal(bare.hasSlackSigningSecret, false);
});

/* ───────────── the doors: enumerated mechanically, not from memory ───────────── */

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

/**
 * R2. The enumerator, and the reason this file changed shape.
 *
 * R1 asserted "BOTH doors redact" — a sentence about a list I had written myself. Three more
 * handlers returned the whole `HarnessConfig` and the assertion could not see them, because it was
 * shaped by the same enumeration it was meant to check. So: find every place in main/index.ts
 * where a config PRODUCER (`readConfig`, `writeConfig`, `setAgentTokenCap` — all three return the
 * whole file) sits in RETURN POSITION of an `ipcMain.handle`, and require it to be wrapped in
 * `redactConfig`. Adding a fourth door without redacting it fails this on the day it is written.
 *
 * Three shapes count as handing a config back: the expression form (`=> producer(...)`), the
 * named form (`const next = writeConfig(p); ... return next;`) — F1 was the named one, exactly
 * the shape a regex for `=> writeConfig` would have missed — and the SYNCHRONOUS form,
 * `ipcMain.on(ch, (evt) => { evt.returnValue = … })`, which is a door of its own and was still
 * invisible to the first version of this enumerator. Nothing leaks through it today
 * (`config:homeSync` hands back a path), but "there is no leak in this shape right now" and
 * "this shape is checked" are different claims, and only the second one survives the next commit.
 */
const PRODUCERS = ['readConfig', 'writeConfig', 'setAgentTokenCap'];

const ts = require('typescript');

const calleeName = (call) =>
  ts.isIdentifier(call.expression) ? call.expression.text
    : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : '';

/**
 * 'whole' | 'slice' | null for one expression.
 *
 * Regex was tried first and was WRONG in a way worth recording: `triggers:setContext` and
 * `missions:save` both pass `write: (cfg) => writeConfig(...)` as a CALLBACK to a helper, and a
 * pattern for "=> writeConfig(" cannot tell that from a handler's own return. A guard that
 * over-reports gets an allowlist entry per false alarm, and an allowlist is where a real leak
 * eventually hides. The AST knows which function a `return` belongs to; the regex never can.
 */
function classify(node, bound) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
                  ts.isAwaitExpression(node) || ts.isNonNullExpression(node))) node = node.expression;
  if (!node) return null;
  if (ts.isBinaryExpression(node)) return classify(node.left, bound) || classify(node.right, bound);
  if (ts.isConditionalExpression(node)) return classify(node.whenTrue, bound) || classify(node.whenFalse, bound);
  if (ts.isIdentifier(node)) return bound.get(node.text) ?? null;
  // t-827: AN OBJECT REASSEMBLED FROM A CONFIG SLICE WAS INVISIBLE, and that is how `org:setTrigger`
  // stayed off this list while its twin `org:getTrigger` sat on it. It answers with `next`, an
  // object literal built field-by-field from `readConfig().orgTrigger` — so nothing in it is a call
  // to a producer, and every earlier rule here looked only at calls and property accesses. A
  // handler that rebuilds a config section by hand hands out exactly the same bytes as one that
  // returns it directly; the enumerator has to read it that way too. Assembled objects are always
  // a SLICE, never 'whole': you cannot rebuild the entire config in a literal by accident.
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop) && classify(prop.initializer, bound)) return 'slice';
      if (ts.isShorthandPropertyAssignment(prop) && bound.get(prop.name.text)) return 'slice';
      if (ts.isSpreadAssignment(prop) && classify(prop.expression, bound)) return 'slice';
    }
    return null;
  }
  if (ts.isCallExpression(node)) {
    const name = calleeName(node);
    if (name === 'redactConfig') return null;         // the wrap is the whole point
    return PRODUCERS.includes(name) ? 'whole' : null;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    return classify(node.expression, bound) ? 'slice' : null;
  }
  return null;
}

/** The right-hand side of `evt.returnValue = X`, or null for anything else. */
function returnValueSource(node) {
  const expr = node && ts.isExpressionStatement(node) ? node.expression : node;
  if (!expr || !ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  const target = expr.left;
  return ts.isPropertyAccessExpression(target) && target.name.text === 'returnValue' ? expr.right : null;
}

/** Visit a function's OWN statements — never descending into a nested function. */
function walkOwn(node, visit) {
  node.forEachChild((child) => {
    if (ts.isArrowFunction(child) || ts.isFunctionExpression(child) || ts.isFunctionDeclaration(child)) return;
    visit(child);
    walkOwn(child, visit);
  });
}

/**
 * Every `ipcMain.handle` in `source` that hands a renderer a whole config, or a slice of one.
 *
 * @returns {{whole: string[], slices: string[]}}
 */
function configReturns(source) {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const whole = [], slices = [];
  const visit = (node) => {
    const kind = ts.isCallExpression(node) ? calleeName(node) : '';
    if ((kind === 'handle' || kind === 'on') &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText() === 'ipcMain' &&
        node.arguments.length >= 2 && ts.isStringLiteral(node.arguments[0])) {
      const isHandle = kind === 'handle';
      const channel = node.arguments[0].text;
      const fn = node.arguments[1];
      if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
        const seen = [];
        if (ts.isArrowFunction(fn) && fn.body && !ts.isBlock(fn.body)) {
          seen.push(isHandle ? classify(fn.body, new Map()) : classify(returnValueSource(fn.body), new Map()));
        } else if (fn.body) {
          // Locals bound to a WHOLE config, then the returns that hand one back (F1's shape:
          // `const next = writeConfig(patch); … return next;`).
          // t-827: locals bound to a SLICE are tracked too, not only to a whole config. Tracking
          // only 'whole' meant `const current = readConfig().orgTrigger` taught the walker nothing,
          // so everything built out of `current` downstream read as unrelated to the config.
          const bound = new Map();
          walkOwn(fn.body, (n) => {
            if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name)) {
              const what = classify(n.initializer, bound);
              if (what) bound.set(n.name.text, what);
            }
          });
          walkOwn(fn.body, (n) => {
            // `ipcMain.handle` answers with a `return`; `ipcMain.on` answers by assigning
            // `evt.returnValue`. A `return` inside an `on` handler goes nowhere, so the two
            // are read separately rather than pooled.
            if (isHandle && ts.isReturnStatement(n) && n.expression) seen.push(classify(n.expression, bound));
            if (!isHandle) seen.push(classify(returnValueSource(n), bound));
          });
        }
        if (seen.includes('whole')) whole.push(channel);
        else if (seen.includes('slice')) slices.push(channel);
      }
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return { whole: [...new Set(whole)], slices: [...new Set(slices)] };
}

/**
 * The slices, classified ONCE, by reading the type each one returns. An unlisted slice fails the
 * test below: this is the line where a future author is forced to look rather than assume.
 *
 * `org:getTrigger` is the honest awkward one. `OrgTriggerConfig.apiKey` IS a secret and IS
 * redacted out of `config:get` — but Settings shows that key deliberately, because the operator
 * copies it to a teammate, and you cannot copy a key you cannot see. Narrowing it is a UI
 * redesign (a show-once reveal, like `webhooks:generateSecret`), not a bug fix, so it is recorded
 * here as a KNOWN exposure with its reason and raised to the card, not quietly "fixed".
 */
const KNOWN_CONFIG_SLICES = {
  'missions:list': 'ScheduledMission[] — no secret field in the type',
  'triggers:getContext': 'ContextTriggerConfig = { compact, clear } — thresholds and a message',
  // t-829: `org:getTrigger` and `org:setTrigger` USED TO BE ENTRIES HERE, both marked KNOWN
  // EXPOSURE — they answered with the raw `orgTrigger`, `apiKey` and all, so the operator could
  // copy their key back out of Settings. Both now answer through `redactOrgTrigger`, so neither
  // returns a config slice any more and the enumerator no longer finds them.
  //
  // They are DELETED rather than left with a softened description, because that entry's own
  // comment said what to do: "if it stops being an exposure, this test fails and somebody has to
  // say so." It failed, and this is saying so. Leaving a stale KNOWN-EXPOSURE line for a door that
  // no longer leaks would put the guard back into the business of describing the past — the exact
  // failure t-827 recorded when the same fact lived in a comment nothing executed.
  'config:homeSync': 'the harness home PATH (sendSync, read before the first async IPC can resolve)'
};

test('t-787 R2: no handler returns an un-redacted config — enumerated, not remembered', () => {
  const { whole, slices } = configReturns(SOURCE);
  assert.deepEqual(whole, [], `these handlers return the whole config un-redacted: ${whole.join(', ')}`);
  // The allowlist check below is only meaningful if the enumerator actually REACHES these. An
  // enumerator that quietly returned nothing would satisfy every assertion in this test.
  assert.deepEqual(slices.sort(), Object.keys(KNOWN_CONFIG_SLICES).sort(),
    'the enumerator must still find the known config slices — if this shrank, it went blind');
  const unclassified = slices.filter((c) => !(c in KNOWN_CONFIG_SLICES));
  assert.deepEqual(unclassified, [],
    `a handler returns a slice of the config that nobody has classified: ${unclassified.join(', ')}. ` +
    'Read the type it returns and add it to KNOWN_CONFIG_SLICES, or redact it.');
});

test('t-827: an object REBUILT from a config slice is a slice — the shape that hid org:setTrigger', () => {
  // The defect this closes: `org:setTrigger` reads `readConfig().orgTrigger` into a local, builds a
  // new object out of it field by field, and returns that. Nothing in the returned expression is a
  // call to a producer and nothing is a property access on one, so every rule the enumerator had
  // said "not config" — while the bytes handed to the renderer were the same ones `org:getTrigger`
  // was allowlisted for. Each half of the fix gets its own case, because a set-only control would
  // pass with either half missing.
  const viaLocal =
    "ipcMain.handle('org:setTrigger', (_e, a) => {\n" +
    "  const current = readConfig().orgTrigger ?? DEFAULT_ORG_TRIGGER;\n" +
    "  const next = { apiKey: current.apiKey, enabled: true, mode: current.mode };\n" +
    "  return next;\n});";
  assert.deepEqual(configReturns(viaLocal), { whole: [], slices: ['org:setTrigger'] },
    'a local bound to a SLICE, reassembled into a literal, must still read as a slice');

  // The literal returned DIRECTLY, with no local in between — the same shape one refactor away.
  const direct = "ipcMain.handle('org:x', () => ({ apiKey: readConfig().orgTrigger.apiKey, enabled: true }));";
  assert.deepEqual(configReturns(direct).slices, ['org:x'], 'and without the local hop');

  // Spread, which is how this gets written the second time.
  const spread = "ipcMain.handle('org:y', () => {\n  const c = readConfig().orgTrigger;\n  return { ...c, enabled: false };\n});";
  assert.deepEqual(configReturns(spread).slices, ['org:y'], 'including the spread spelling');

  // Shorthand — `{ current }` rather than `{ current: current }`, which is how it gets written the
  // third time. Angela's first-pass caught that the shorthand rule shipped with NO TEST: removing
  // the rule left the suite fully green, so the rule proved nothing and was on its way to being
  // read as decorative. That is the same standard t-824 applied to its own redundant guards — a
  // rule the belt already covers either gets pinned or gets deleted — and it had to be applied to
  // MY rule by somebody else, which is the honest record of how it went.
  const shorthand = "ipcMain.handle('org:z', () => {\n  const c = readConfig().orgTrigger;\n  return { c };\n});";
  assert.deepEqual(configReturns(shorthand).slices, ['org:z'], 'including the shorthand spelling');

  // THE PASS CASE, without which this guard could simply always report a slice. A guard that only
  // shows its successful probes is not showing its error rate.
  const redacted =
    "ipcMain.handle('org:setTrigger', (_e, a) => {\n" +
    "  const current = readConfig().orgTrigger ?? DEFAULT_ORG_TRIGGER;\n" +
    "  const next = { apiKey: current.apiKey, enabled: true, mode: current.mode };\n" +
    "  return redactOrgTrigger(next);\n});";
  // Stated precisely, because an over-claiming comment is the same sin this card is about: the
  // walker reports nothing once the return is wrapped in ANY non-producer call, not because it
  // recognises `redactOrgTrigger` as a redactor. That looseness predates t-827 (`redactConfig`
  // gets an explicit case, everything else is clean by default) and is left alone here rather
  // than widened silently — raised to the card instead.
  //
  // TWO MORE SHAPES THE WALKER DOES NOT SEE, measured by Angela on this commit by injecting each
  // into the real `index.ts` (the suite stayed green with both present): a handler returning a
  // TEMPLATE LITERAL with the key interpolated, and one returning an ARRAY with the slice inside.
  // Both predate this commit and NEITHER occurs anywhere today. They are recorded rather than
  // fixed on purpose: a rule with no caller has no way to earn a test, and an unpinned rule is
  // exactly what this round had to correct. If a handler ever answers with arrays of slices, that
  // is the moment for the rule AND its teeth, together.
  assert.deepEqual(configReturns(redacted), { whole: [], slices: [] },
    'a wrapped return reports nothing, which is what keeps the guard from always firing');

  // An object with NOTHING from the config must not be dragged in by the new rule.
  const unrelated = "ipcMain.handle('app:ping', () => ({ ok: true, at: Date.now() }));";
  assert.deepEqual(configReturns(unrelated), { whole: [], slices: [] },
    'an ordinary literal is not a config slice');
});

test('t-787 R2: the enumerator fires on EACH leak shape ALONE, and passes a clean file', () => {
  // A set-only control ("all three at once are caught") would pass even if two of the three
  // shapes were invisible. Each shape gets its own file, and the shapes are the three real
  // defects Jim's review turned up: expression-form, argument-taking, and named-form.
  const shapes = {
    'F4 expression form': "ipcMain.handle('app:setNotifications', (_e, v) => writeConfig({ notifications: v === true }));",
    'F3 argument-taking': "ipcMain.handle('config:setAgentTokenCap', (_e, a, c) =>\n  setAgentTokenCap(a, c)\n);",
    'F1 named form': "ipcMain.handle('config:update', (_e, p) => {\n  const next = writeConfig(p);\n  return next;\n});"
  };
  for (const [name, src] of Object.entries(shapes)) {
    assert.equal(configReturns(src).whole.length, 1, `${name} must be caught on its own`);
  }
  // …and the PASS case, without which this guard could simply always report a leak.
  const clean = Object.values(shapes).join('\n')
    .replace('=> writeConfig({ notifications: v === true })', '=> redactConfig(writeConfig({ notifications: v === true }))')
    .replace('  setAgentTokenCap(a, c)', '  redactConfig(setAgentTokenCap(a, c))')
    .replace('return next;', 'return redactConfig(next);');
  assert.deepEqual(configReturns(clean).whole, [], 'a redacted file must report nothing');
  // A slice is reported as a slice, not as a whole config.
  const sliced = configReturns("ipcMain.handle('missions:list', () => readConfig().missions ?? []);");
  assert.deepEqual(sliced, { whole: [], slices: ['missions:list'] });

  // The SYNCHRONOUS door, both spellings. `ipcMain.on` answers by assigning `evt.returnValue`,
  // so a guard that only reads `return` statements cannot see it at all — and a sendSync door is
  // the easy one to add without thinking, because it does not look like the others.
  assert.deepEqual(configReturns("ipcMain.on('config:getSync', (e) => { e.returnValue = readConfig(); });").whole,
    ['config:getSync'], 'a sendSync door must be caught on its own');
  assert.deepEqual(configReturns("ipcMain.on('config:getSync', (e) => e.returnValue = readConfig());").whole,
    ['config:getSync'], 'including the concise-arrow spelling');
  assert.deepEqual(configReturns("ipcMain.on('config:getSync', (e) => { e.returnValue = redactConfig(readConfig()); });").whole,
    [], 'and a redacted one passes');
  // A `return` inside an `on` handler answers nobody, so it must NOT be reported.
  assert.deepEqual(configReturns("ipcMain.on('x:noop', () => { return readConfig(); });").whole, [],
    'an ipcMain.on handler does not answer with its return value');
});

test('t-787: the named doors still redact — config:get, the broadcast, webhooks:list', () => {
  // Kept alongside the enumerator: these name the exact regressions already seen, and the
  // broadcast is not an `ipcMain.handle` at all, so the enumerator above cannot reach it.
  assert.match(SOURCE, /ipcMain\.handle\('config:get',[\s\S]{0,60}?redactConfig\(readConfig\(\)\)/,
    'config:get must answer with a redacted config');
  assert.match(SOURCE, /onConfigWritten\(\(config\) => \{[\s\S]{0,400}?redactConfig\(config\)[\s\S]{0,400}?send\('config:changed', safe\)/,
    'the broadcast must send the redacted object, not the raw config');
  assert.doesNotMatch(SOURCE, /send\('config:changed', config\)/,
    'the raw config must never be broadcast again');
  assert.match(SOURCE, /ipcMain\.handle\('webhooks:list',[\s\S]{0,60}?redactConfig\(readConfig\(\)\)\.webhookTriggers/,
    'webhooks:list must not hand back per-endpoint secrets');
});

/* ─────────────── the saves that must not wipe ─────────────── */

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

test('t-787 R2: a blank Groq field KEEPS the stored key — and the toggle is why', () => {
  // F2's twin, and the reason F2 is not a one-line list edit. `saveFreeflow` sends `apiKey` on
  // EVERY save, and `toggleFreeflow` calls it — so with the box empty by redaction, the old
  // `p.apiKey.trim() || undefined` would have deleted the stored key merely by switching Free
  // Flow off. Same contract as Slack: blank keeps, removal is an explicit flag.
  assert.match(SOURCE, /if \(typeof p\.apiKey === 'string' && p\.apiKey\.trim\(\)\) next\.groqApiKey = p\.apiKey\.trim\(\);/);
  assert.match(SOURCE, /if \(p\.clearApiKey === true\) next\.groqApiKey = undefined;/);
  assert.doesNotMatch(SOURCE, /next\.groqApiKey = p\.apiKey\.trim\(\) \|\| undefined/,
    'the wipe spelling must not come back');

  // And the renderer must not re-derive presence from a box that is empty by design: doing so
  // would switch the composer mic off after any unrelated Free Flow save.
  const modal = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/SettingsModal.tsx'), 'utf8');
  assert.doesNotMatch(modal, /setHasGroqKeyStore\(!!groqKey\.trim\(\)\);/,
    'presence must not be recomputed from the (empty) input');
  assert.match(modal, /const nowHasKey = hasStoredGroqKey \|\| !!groqKey\.trim\(\);/);
  assert.doesNotMatch(modal, /useState\(config\.groqApiKey/, 'the input must not be seeded from the key');
});

/* ─────────────── the webhook family: three doors, one answer ─────────────── */

test('t-787 R2c: every webhook door answers with hasSecret, never the secret', () => {
  // R1 redacted `webhooks:list` and left its two siblings alone. `webhooks:save` returns the
  // sanitised list — and sanitizeWebhookTrigger FILLS IN the stored secret for every field the
  // renderer did not send — so renaming an endpoint handed back every endpoint's secret.
  // `webhooks:delete` answers with `readTriggers()`, raw. Same shape as config:get versus
  // config:update, one file over, which is why all three now answer through one function.
  assert.match(SOURCE, /ipcMain\.handle\('webhooks:list',[\s\S]{0,80}?redactConfig\(readConfig\(\)\)\.webhookTriggers/);
  assert.match(SOURCE, /\n  return redactWebhookTriggers\(list\);\n\}\);/,
    'webhooks:save must not hand back the secrets it just filled in from disk');
  assert.match(SOURCE, /return \{ \.\.\.reply, list: redactWebhookTriggers\(reply\.list\) \};/,
    'webhooks:delete answers with the list main believes in — redacted');
  assert.doesNotMatch(SOURCE, /reconcileWebhookServer\(\);\n  return list;\n\}\);/,
    'the raw spelling must not come back');
});

test('t-787 R2c: redactWebhookTriggers drops the secret and keeps everything else', () => {
  const view = redactWebhookTriggers([
    { id: 'alpha', name: 'Alpha', secret: HOOK_1, enabled: true, mode: 'strict', schema: 'generic', createdAt: 7 },
    { id: 'beta', name: 'Beta', secret: '', enabled: false, mode: 'allow-all', schema: 'generic', createdAt: 8 }
  ]);
  assert.equal(findSecretLeak(view, ALL_SECRETS), null);
  assert.equal('secret' in view[0], false, 'omitted, not blanked — main merges by id, not by key');
  assert.deepEqual(view.map((w) => w.hasSecret), [true, false]);
  assert.deepEqual(view.map((w) => w.id), ['alpha', 'beta']);
  assert.equal(view[0].mode, 'strict');
  assert.equal(view[1].createdAt, 8, 'the non-secret fields are what the UI renders');
});

test('t-787 R2c: neither webhook surface reads a secret off a row any more', () => {
  // The redaction creates this hazard: an input bound to an absent value, next to a live Copy
  // button, reads as "this endpoint has no secret" — a different and alarming fact. Both
  // surfaces now show a secret only when THIS session minted it, and say so otherwise.
  for (const file of ['src/renderer/src/components/triggers/WebhooksSection.tsx',
                      'src/renderer/src/components/SettingsModal.tsx']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(text, /value=\{(hook|w)\.secret\}/, `${file} still binds an input to a stored secret`);
    assert.doesNotMatch(text, /copyToClipboard\((hook|w)\.secret\)|copy\('secret', hook\.secret\)/,
      `${file} still offers to copy a value it does not have`);
    assert.match(text, /secretStored/, `${file} must say the secret is stored and not shown`);
    assert.match(text, /rememberMintedSecret|mintedWebhookSecrets|mintedSecrets/,
      `${file} must show a freshly minted secret from the session store`);
  }

  // A POSITIVE pin, because the two `doesNotMatch` lines above only forbid the spellings I
  // happened to think of: a mutant that reached for the stored secret through a cast slipped
  // straight past them. This says what the field MAY show — the minted value, nothing else —
  // so any other expression in that slot fails, however it is spelled.
  const section = fs.readFileSync(
    path.join(__dirname, '..', 'src/renderer/src/components/triggers/WebhooksSection.tsx'), 'utf8');
  assert.match(section, /\{minted \? \(/, 'the row shows a secret ONLY when this session minted one');
  assert.match(section, /<SecretField\n\s+value=\{minted\}/, 'and shows exactly that value');
  assert.match(section, /onCopy=\{\(\) => copy\('secret', minted\)\}/, 'and copies exactly that value');
});

test('t-787 R2d: the integrations family answers in ONE shape, from every door', () => {
  // THE THIRD INSTANCE OF THE SAME PATTERN ON THIS CARD, which is why it is worth a name:
  // the READ door is redacted and its WRITE sibling is forgotten. config:get / config:update.
  // webhooks:list / webhooks:save + delete. And here: `integrations:list` answers through
  // listRecordsRedacted while `integrations:upsert` returned the raw record.
  //
  // HONEST SEVERITY, because it would be easy to dress this one up: `secretRef` is a HANDLE,
  // not a value, and it is `secretRefFor(id)` = `int:<id>` — computable by the renderer from
  // the id it just sent, out of a shared module it already imports. NOTHING was disclosed.
  // What was wrong is that one family answered in two shapes, and that the preload states the
  // rule — "a secret value is NEVER returned over IPC" — a few lines above a type that broke it.
  const integrations = fs.readFileSync(path.join(__dirname, '..', 'src/main/integrations.ts'), 'utf8');
  assert.match(integrations, /return \{ ok: true, record: redactRecord\(record\) \};/,
    'upsert must answer in the same shape list answers in');
  assert.doesNotMatch(integrations, /return \{ ok: true, record \};/, 'the raw spelling must not come back');
  // t-821: this pinned the function's WHOLE BODY verbatim, so adding a null-element filter to it
  // broke a guard whose invariant the filter never touched. A pin that spells out an
  // implementation fails on every edit to it, which trains the next person to loosen it in a
  // hurry — the opposite of what a guard is for. It now asserts the INVARIANT: whatever else
  // this function does, it projects through `redactRecord`. Verified still removal-red: replacing
  // that projection with a hand-rolled one fails this.
  assert.match(integrations, /export function listRecordsRedacted\(\): IntegrationRecordView\[\] \{[\s\S]{0,400}?\.map\(redactRecord\)/,
    'both doors must go through ONE projection, or they drift again');

  const preload = fs.readFileSync(path.join(__dirname, '..', 'src/preload/index.ts'), 'utf8');
  assert.doesNotMatch(preload, /Promise<\{ ok: true; record: IntegrationRecord \}/,
    'the preload must not promise the raw record it no longer receives');
  assert.match(preload, /import type \{ IntegrationRecordView \} from '\.\.\/shared\/integrations';/,
    'one declaration of the shape, shared — a second copy is how the two doors drifted');
});

test('t-787: the renderer-side mirrors no longer CLAIM to hold the secrets', () => {
  // The renderer and preload each keep their own copy of the config shape, so main's redaction
  // does not propagate a type error to them. Left alone, the types would still promise
  // `slackBotToken` while runtime returned undefined — a lie that reads as a working field.
  //
  // R2: driven off REDACTED_CONFIG_KEYS rather than a hand-written list, so adding a secret to
  // the redaction and forgetting the mirrors fails here instead of shipping a fourth lie.
  for (const file of ['src/preload/index.ts', 'src/renderer/src/store/config.ts']) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const key of [...REDACTED_CONFIG_KEYS]) {
      const has = `has${key[0].toUpperCase()}${key.slice(1)}`;
      assert.doesNotMatch(text, new RegExp(String.raw`^\s*${key}\?: string;`, 'm'), `${file} still declares ${key}`);
      assert.match(text, new RegExp(String.raw`${has}\?: boolean;`), `${file} must expose ${has} instead`);
    }
  }
});

/**
 * t-821 (god's item 2): the guard above seeds a config where EVERY secret family is populated,
 * which is the right fixture for "does anything leak" and the wrong one for "does this survive an
 * install that has configured nothing". The 0.4.655 deploy died on the second question: the field
 * shapes a fresh or externally-written config actually carries. So the same assertions run again
 * over a config that has never been through Settings.
 */
test('t-787 + t-821: the redaction holds on a FRESH config, not only on the seeded one', () => {
  const fresh = redactConfig({});
  assert.equal(findSecretLeak(fresh, ALL_SECRETS), null);
  for (const key of REDACTED_CONFIG_KEYS) {
    assert.equal(key in fresh, false, `${key} must be omitted even when nothing is configured`);
    assert.equal(fresh[`has${key[0].toUpperCase()}${key.slice(1)}`], false);
  }
  // An install that configured NOTHING must not be handed empty sections that look configured.
  assert.equal('orgTrigger' in fresh, false);
  assert.equal('integrations' in fresh, false);
  assert.equal('webhookTriggers' in fresh, false);
});

test('t-787 + t-821: a config whose optional lists are the WRONG SHAPE still redacts every secret', () => {
  // The hardening in t-821 takes a different branch through this function. If that branch skipped
  // the redaction instead of the crash, every assertion in the seeded test above would still pass.
  const malformed = { ...fullConfig(), integrations: {}, webhookTriggers: {} };
  assert.equal(findSecretLeak(redactConfig(malformed), ALL_SECRETS), null);
});
