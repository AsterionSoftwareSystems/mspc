'use strict';

/**
 * t-825 — the 0.4.655 boot crash: `Cannot read properties of undefined (reading 'trim')`.
 *
 * t-787 put `redactConfig` on `config:get`. It strips `orgTrigger.apiKey` and answers with
 * `hasApiKey` instead. `App.tsx` cast that payload back to the UNREDACTED `HarnessConfig` and
 * handed `orgTrigger` to a store field typed `OrgTriggerConfig`; `triggerHistoryVisible` then read
 * `s.orgTrigger.apiKey.trim()` during first paint. The renderer died, the team restore never ran,
 * no agent came back, and the updater rolled the machine back to 0.4.654.
 *
 * WHY THE UPDATER'S SMOKE-OPEN PASSED AND THE REAL MACHINE DID NOT — and why this file feeds the
 * REAL config shape: the smoke seeds a config with NO `orgTrigger`, so
 * `withTriggers.orgTrigger ?? DEFAULT_ORG_TRIGGER` fired and `apiKey` was `''`. Every real config
 * has an `orgTrigger`. The `??` answers "is it there?", and the field was there — and lying.
 * A fixture without the field cannot reproduce this, which is the whole lesson of the incident.
 *
 * NOTHING HERE IS A STAND-IN FOR THE STEP THE BUG LIVES IN. The redaction is the REAL
 * `redactConfig`, run over a config with the real machine's `orgTrigger` shape; the selector is
 * the REAL `triggerHistoryVisible`, lifted verbatim out of `store.ts`. A hand-written imitation of
 * either would have passed happily while the app kept crashing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const MIRROR = path.join(ROOT, 'src/renderer/src/store/orgTriggerMirror.ts');
const STORE = path.join(ROOT, 'src/renderer/src/store/store.ts');
const APP = path.join(ROOT, 'src/renderer/src/App.tsx');
const REDACT = path.join(ROOT, 'src/shared/redactConfig.ts');

/**
 * A mutation anchor that must match EXACTLY ONCE. `String.replace(string, …)` silently takes the
 * first hit, so an anchor that also matches somewhere harmless changes real text and fells
 * nothing — indistinguishable from a survived mutant. The anchor proves its own uniqueness.
 */
function replaceOnce(text, from, to) {
  const hits = text.split(from).length - 1;
  assert.equal(hits, 1, `the mutation anchor matched ${hits} places, not 1:\n${from}`);
  return text.replace(from, to);
}

function compile(file, text) {
  const out = ts.transpileModule(text, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true
    },
    fileName: file, reportDiagnostics: true
  });
  if (out.diagnostics?.length) {
    throw new Error(`does not compile:\n${ts.formatDiagnostics(out.diagnostics, {
      getCurrentDirectory: () => ROOT, getCanonicalFileName: (n) => n, getNewLine: () => '\n'
    })}`);
  }
  const m = new Module(file, null);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(out.outputText, file);
  return m.exports;
}

function loadMirror(mutate) {
  const original = fs.readFileSync(MIRROR, 'utf8');
  const text = mutate ? mutate(original) : original;
  assert.ok(!mutate || text !== original, 'the mutation matched nothing — its anchor has moved');
  return compile(MIRROR, text);
}

/** The real redaction. Its only imports are `import type`, so it loads standalone. */
const { redactConfig } = compile(REDACT, fs.readFileSync(REDACT, 'utf8'));

/**
 * The REAL `triggerHistoryVisible`, lifted out of `store.ts` by its own declaration text.
 *
 * `store.ts` pulls in zustand, i18n and a dozen siblings, so importing it whole would mean
 * stubbing the world — and every stub is a chance to model away the defect. The selector's body
 * uses nothing but its argument, so lifting it is faithful rather than convenient. The slice must
 * match exactly once, or the extraction is not pinned to anything.
 */
function realSelector() {
  const src = fs.readFileSync(STORE, 'utf8');
  const open = 'export function triggerHistoryVisible(s: State): boolean {';
  assert.equal(src.split(open).length - 1, 1, 'triggerHistoryVisible is not declared exactly once');
  const body = src.slice(src.indexOf(open) + open.length);
  const end = body.indexOf('\n}');
  assert.ok(end > 0, 'could not find the end of triggerHistoryVisible');
  const fn = compile(STORE + '.selector.ts', `export function sel(s: any): boolean {${body.slice(0, end)}\n}`);
  return fn.sel;
}
const triggerHistoryVisible = realSelector();

/**
 * The real machine's config, with the two fields this card is about kept EXACTLY as
 * `cutover/20260923T232055/config-old.tar` had them and every identifying value replaced.
 * `orgTrigger` present (that is the crash), `webhookTriggers` empty, Slack off — so the selector's
 * other two terms are false and `apiKey` is the only thing that can answer.
 */
function realConfig(apiKey = '') {
  return {
    appTheme: 'dark',
    harnessHome: '/home/example/HarnessAgents',
    orgTrigger: { apiKey, enabled: false, mode: 'strict' },
    webhookTriggers: [],
    integrations: [],
    slackEnabled: false
  };
}

/** `App.tsx`'s hydration rule, both doors, as the store now applies it. */
function hydrate(mirror, payload, current) {
  return payload.orgTrigger
    ? mirror.mirrorOrgTrigger(payload.orgTrigger, current)
    : { apiKey: '', enabled: false, mode: 'strict' };
}

const FRESH = { apiKey: '', enabled: false, mode: 'strict' };

// ─── 1. The redaction really does remove the field ───────────────────────────

test('redactConfig strips orgTrigger.apiKey and answers with hasApiKey', () => {
  const redacted = redactConfig(realConfig('sk-live-not-a-real-key'));
  assert.equal('apiKey' in redacted.orgTrigger, false,
    'the premise of this whole card: config:get does not carry the key');
  assert.equal(redacted.orgTrigger.hasApiKey, true);
  assert.equal(redacted.orgTrigger.enabled, false);
  // Omitted, not blanked — `writeConfig` merges, so a present `undefined` would erase the stored
  // secret on the renderer's next write-back.
  assert.equal(Object.prototype.hasOwnProperty.call(redacted.orgTrigger, 'apiKey'), false);
});

test('the field is PRESENT in a real config, so the ?? default never fires', () => {
  const redacted = redactConfig(realConfig());
  assert.ok(redacted.orgTrigger, 'present — which is exactly why `?? DEFAULT_ORG_TRIGGER` missed it');
});

// ─── 2. The boot crash, end to end ───────────────────────────────────────────

test('boot: real redacted config through hydration and the real selector does not throw', () => {
  const mirror = loadMirror();
  const redacted = redactConfig(realConfig('sk-live-not-a-real-key'));
  const stored = hydrate(mirror, redacted, FRESH);
  assert.equal(typeof stored.apiKey, 'string', 'the structural promise every reader assumed');
  assert.equal(triggerHistoryVisible({ ...redacted, orgTrigger: stored, webhookTriggers: [], slackEnabled: false }), false);
});

test('REMOVAL-RED: without the guard, the real selector throws the crash verbatim', () => {
  // The mutant is the code as it was before this card: whatever the payload carried, stored as-is.
  const mirror = loadMirror((s) => replaceOnce(s,
    "    apiKey: typeof carried === 'string' ? carried : current.apiKey",
    '    apiKey: carried as string'));
  const redacted = redactConfig(realConfig('sk-live-not-a-real-key'));
  const stored = hydrate(mirror, redacted, FRESH);
  assert.equal(stored.apiKey, undefined, 'the mutant reproduces the shape that shipped');
  assert.throws(
    () => triggerHistoryVisible({ ...redacted, orgTrigger: stored, webhookTriggers: [], slackEnabled: false }),
    (e) => e instanceof TypeError && /reading 'trim'/.test(e.message),
    'this is the 0.4.655 boot crash; if it stops reproducing, this test has stopped testing it'
  );
});

test('a config WITHOUT orgTrigger never crashed — which is why the smoke-open passed', () => {
  const mirror = loadMirror();
  const noOrg = realConfig();
  delete noOrg.orgTrigger;
  const stored = hydrate(mirror, redactConfig(noOrg), FRESH);
  assert.equal(stored.apiKey, '');
  assert.equal(triggerHistoryVisible({ orgTrigger: stored, webhookTriggers: [], slackEnabled: false }), false);
});

// ─── 3. `mirrorOrgTrigger` on its own ────────────────────────────────────────

test('a carried key wins — org:getTrigger still answers with the real one', () => {
  const { mirrorOrgTrigger } = loadMirror();
  const out = mirrorOrgTrigger({ apiKey: 'typed-by-the-operator', enabled: true, mode: 'strict' }, FRESH);
  assert.equal(out.apiKey, 'typed-by-the-operator');
  assert.equal(out.enabled, true);
});

test('silence keeps the current key rather than blanking the field being typed in', () => {
  const { mirrorOrgTrigger } = loadMirror();
  const current = { apiKey: 'typed-by-the-operator', enabled: false, mode: 'strict' };
  // The echo of the operator's own save: applyOrg writes config, config:changed comes back redacted.
  const out = mirrorOrgTrigger({ enabled: true, mode: 'strict', hasApiKey: true }, current);
  assert.equal(out.apiKey, 'typed-by-the-operator',
    'an omitted key is silence, not a measurement that the key is empty');
  assert.equal(out.enabled, true, 'the fields the payload DID carry still win');
});

test('REMOVAL-RED: blanking on silence wipes the key the operator just typed', () => {
  const { mirrorOrgTrigger } = loadMirror((s) => replaceOnce(s,
    "typeof carried === 'string' ? carried : current.apiKey",
    "typeof carried === 'string' ? carried : ''"));
  const current = { apiKey: 'typed-by-the-operator', enabled: false, mode: 'strict' };
  assert.equal(mirrorOrgTrigger({ enabled: true, mode: 'strict', hasApiKey: true }, current).apiKey, '');
});

test('the redacted presence marker does not ride into a value typed OrgTriggerConfig', () => {
  const { mirrorOrgTrigger } = loadMirror();
  const out = mirrorOrgTrigger({ enabled: false, mode: 'strict', hasApiKey: true }, FRESH);
  assert.equal('hasApiKey' in out, false, 'the object must be exactly what its type says');
  assert.deepEqual(Object.keys(out).sort(), ['apiKey', 'enabled', 'mode']);
});

test('REMOVAL-RED: spreading the payload wholesale carries hasApiKey through', () => {
  const { mirrorOrgTrigger } = loadMirror((s) => replaceOnce(s,
    '    ...(rest as Omit<OrgTriggerConfig, \'apiKey\'>),',
    '    ...(incoming as Omit<OrgTriggerConfig, \'apiKey\'>),'));
  const out = mirrorOrgTrigger({ enabled: false, mode: 'strict', hasApiKey: true }, FRESH);
  assert.equal('hasApiKey' in out, true);
});

test('an empty string is a MEASURED value and is kept, not mistaken for silence', () => {
  const { mirrorOrgTrigger } = loadMirror();
  const current = { apiKey: 'was-here', enabled: false, mode: 'strict' };
  assert.equal(mirrorOrgTrigger({ apiKey: '', enabled: false, mode: 'strict' }, current).apiKey, '',
    'the operator clearing the box must clear it');
});

// ─── 4. Every door goes through the one place ────────────────────────────────

/** Comments explain removed mechanisms, so a source assertion that reads them measures prose. */
function code(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('the store setter is the single choke point, and it routes through the mirror', () => {
  const store = code(STORE);
  assert.match(store, /setOrgTrigger:\s*\(cfg\)\s*=>\s*set\(\(s\)\s*=>\s*\(\{\s*orgTrigger:\s*mirrorOrgTrigger\(cfg,\s*s\.orgTrigger\)\s*\}\)\)/);
  assert.equal(store.split('set({ orgTrigger:').length - 1, 0,
    'a direct assignment would be a door that bypasses the mirror');
});

test('both App.tsx hydration doors go through setOrgTrigger', () => {
  const app = code(APP);
  const doors = app.split('setOrgTrigger(').length - 1;
  assert.equal(doors, 2, 'config:get on load, and config:changed — both, or the class is half-closed');
  assert.equal(app.split('orgTrigger =').length - 1, 0, 'nothing writes the store field directly');
});

test('the selector still reads apiKey unguarded — the boundary is what keeps it safe', () => {
  // Pinned deliberately: if someone "fixes" this with `?.` the boundary stops being load-bearing
  // and the next reader of apiKey inherits the hole. Two other files call .trim() on it today.
  assert.match(code(STORE), /s\.orgTrigger\.apiKey\.trim\(\)/);
});

// ─── 5. The FAMILY (god's widening): every other field t-787 redacts ─────────

/**
 * The audit god asked for, written so it cannot expire.
 *
 * Checking the other redacted families by hand answers "are they safe today?". The universe below
 * is DERIVED FROM `redactConfig.ts` ITSELF, so the question it answers is "is every field this
 * module redacts accounted for?" — and a fifth family added later with no entry here fails, in the
 * same breath as it is written.
 *
 * WHAT THE AUDIT FOUND, AND IT IS STRUCTURAL RATHER THAN LUCKY: `orgTrigger` was the ONLY renderer
 * mirror declared with the UNREDACTED type. `webhookTriggers` is declared `WebhookTriggerView[]` —
 * the redacted type — so tsc was watching it all along. `integrations` never spreads a record:
 * `draftFromRecord(r: IntegrationRecordView)` builds field by field with `secret: ''`, a write-only
 * buffer beside `hasSecret`. The four top-level secrets are mirrored as booleans. One mirror lied
 * about its type, and it is the one that crashed.
 */

const REDACTED_SRC = fs.readFileSync(REDACT, 'utf8');
const { REDACTED_CONFIG_KEYS } = compile(REDACT + '.keys.ts', REDACTED_SRC);

/**
 * t-832 (Jim, gating d8e759fc2) — MY MUTANT WAS SHAPED SO MY OWN DETECTOR COULD SEE IT.
 *
 * The first version of `byStrip` matched `{ x, ...rest }`: exactly ONE name before the rest. I
 * then "proved" it by adding `const { bearerToken, ...restCfg } = config` — a NEW single-key
 * statement, which is the one shape that regex could already find. It went red, and I read that as
 * the guard working.
 *
 * `redactConfig` does not strip fields that way. It strips them here:
 *
 *     const { orgTrigger, webhookTriggers, integrations, ...rest } =
 *       config as HarnessConfig & Record<string, unknown>;
 *
 * — multi-key, and split across two lines. Jim added `bearerToken` to THAT list, the way a real
 * new redaction would be written, and the suite stayed green at 19/19. The guard was blind to the
 * only destructuring in the file it was supposed to be watching.
 *
 * THE LESSON IS ABOUT THE MUTANT, NOT THE REGEX. A mutant proves the detector catches THAT mutant.
 * Mine was written to fit the detector instead of to imitate the code, so it measured nothing. A
 * mutation has to be written in the shape the real code uses — ideally by editing the construct
 * that is actually there, rather than adding a new one beside it.
 *
 * So the derivation is a named function now, exercised BOTH against the real module and against
 * synthetic sources. A parser tested only through the file it parses cannot be shown to handle a
 * form that file does not currently contain.
 */

/**
 * Every field name `redactConfig` takes away, by BOTH mechanisms.
 *
 * `Omit<…, 'x'>` is the TYPE saying a field is gone; `{ a, b, ...rest }` is the runtime doing it.
 * Either alone under-counts: `webhookTriggers[].secret` appears in no `Omit` in that module, so a
 * type-only reading would call the family complete while missing it.
 */
function redactedFieldNames(src, runtimeKeys = []) {
  const byType = [...src.matchAll(/Omit<[^;\n]*?,\s*'([A-Za-z]+)'>/g)].map((m) => m[1]);
  const byStrip = [];
  // `[^{}]` spans newlines and stops at a nested brace, so a destructuring written across lines is
  // still one match. Requiring `...rest }` at the END is what keeps object LITERALS out: those
  // spread first (`{ ...org, hasApiKey: … }`) and so never end this way.
  for (const m of src.matchAll(/\{([^{}]*?),?\s*\.\.\.[A-Za-z_$][\w$]*\s*\}/g)) {
    for (const part of m[1].split(',')) {
      // `{ a: alias, … }` renames on binding; the SOURCE key is the field being taken away.
      const name = part.trim().split(':')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) byStrip.push(name);
    }
  }
  return [...new Set([...runtimeKeys, ...byType, ...byStrip])].sort();
}

/** Each redacted-away name, with the reason it is safe — or, for `apiKey`, was not. */
const DECIDED = {
  slackSigningSecret: 'top-level: mirrored as the boolean hasSlackSigningSecret; never read by value',
  slackBotToken: 'top-level: SettingsModal holds a LOCAL useState(\'\') write-only buffer, never seeded from config',
  webhookSecret: 'top-level: mirrored as the boolean hasWebhookSecret; never read by value',
  groqApiKey: 'top-level: App.tsx mirrors presence only — setHasGroqKey(c.hasGroqApiKey === true)',
  apiKey: 'THE CRASH: store declared OrgTriggerConfig (unredacted). Now reconciled by mirrorOrgTrigger',
  secret: 'webhookTriggers: the store field is declared WebhookTriggerView[] — the REDACTED type, so tsc sees it',
  secretRef: 'integrations: draftFromRecord(r: IntegrationRecordView) builds field by field with secret: \'\'',
  // The three containers lifted off `config` by the multi-key destructuring. Each is re-emitted in
  // its redacted form below it, so the decision is the same one its inner field records.
  orgTrigger: 'container: re-emitted without apiKey; the store reconciles it through mirrorOrgTrigger',
  webhookTriggers: 'container: re-emitted as WebhookTriggerView[] by redactWebhookTriggers, its own door',
  integrations: 'container: re-emitted as IntegrationRecordView[]; asRecords drops non-object entries'
};

test('every field redactConfig removes has a decision recorded here', () => {
  const universe = redactedFieldNames(REDACTED_SRC, REDACTED_CONFIG_KEYS);
  assert.ok(universe.length >= 10, `expected the whole family, found ${universe.length}: ${universe}`);
  const undecided = universe.filter((f) => !(f in DECIDED));
  assert.deepEqual(undecided, [],
    `redactConfig takes these away and nothing here says what the renderer does instead:\n  ${undecided.join('\n  ')}`);
});

test('the detector reads the MULTI-KEY destructuring, not just single-key', () => {
  // Measured against the real module: these three are only reachable through the multi-key form.
  const universe = redactedFieldNames(REDACTED_SRC, REDACTED_CONFIG_KEYS);
  for (const name of ['orgTrigger', 'webhookTriggers', 'integrations']) {
    assert.ok(universe.includes(name),
      `${name} is stripped by the multi-key destructuring and the detector cannot see it`);
  }
});

test('the detector handles the destructuring forms the module does not happen to contain', () => {
  // A parser exercised only through one file is pinned to that file's current shape.
  assert.deepEqual(redactedFieldNames('const { a, b, c, ...rest } = x;'), ['a', 'b', 'c']);
  assert.deepEqual(redactedFieldNames('const {\n  a,\n  b,\n  ...rest\n} = x;'), ['a', 'b'],
    'a destructuring split across lines is still one strip');
  assert.deepEqual(redactedFieldNames('const { a: alias, ...rest } = x;'), ['a'],
    'a rename binds a new name; the SOURCE key is the field taken away');
  assert.deepEqual(redactedFieldNames('const x = { ...org, hasApiKey: true };'), [],
    'an object LITERAL spreads first and is not a strip — no false positives');
});

test('REMOVAL-RED: a key added to the MULTI-KEY destructuring is caught (Jim\'s mutant)', () => {
  // The mutation Jim ran, in the shape a real new redaction would be written: a name added to the
  // list that is already there, not a new statement beside it.
  const mutated = replaceOnce(REDACTED_SRC,
    'const { orgTrigger, webhookTriggers, integrations, ...rest } =',
    'const { orgTrigger, webhookTriggers, integrations, bearerToken, ...rest } =');
  const universe = redactedFieldNames(mutated, REDACTED_CONFIG_KEYS);
  assert.ok(universe.includes('bearerToken'), 'the detector must see it at all');
  assert.deepEqual(universe.filter((f) => !(f in DECIDED)), ['bearerToken'],
    'and it must land as undecided, which is what turns the guard red');
});

test('the webhook mirror is declared with the REDACTED type — why it never crashed', () => {
  const store = code(STORE);
  assert.match(store, /webhookTriggers:\s*WebhookTriggerView\[\]/);
  assert.match(store, /setWebhookTriggers:\s*\(list:\s*WebhookTriggerView\[\]\)\s*=>\s*void/);
});

test('orgTrigger was the only mirror typed as the unredacted shape', () => {
  // The store field still reads `OrgTriggerConfig`, and that is now HONEST: `mirrorOrgTrigger`
  // makes the value true to it. What must never come back is the SETTER accepting only that type,
  // because that is the signature that let a redacted payload in under a cast.
  const store = code(STORE);
  assert.match(store, /setOrgTrigger:\s*\(cfg:\s*OrgTriggerConfig\s*\|\s*RedactedOrgTrigger\)\s*=>\s*void/,
    'the setter must keep admitting BOTH real shapes; narrowing it re-opens the crash');
});

test('the integrations draft never spreads a record over its secret buffer', () => {
  const src = code(path.join(ROOT, 'src/renderer/src/components/IntegrationsRegistry.tsx'));
  assert.match(src, /function draftFromRecord\(r: IntegrationRecordView\): Draft \{[\s\S]*?secret: ''/,
    'field-by-field with an explicit empty buffer is what keeps `draft.secret.trim()` safe');
  assert.equal(/\.\.\.r[,\s}]/.test(src.slice(src.indexOf('function draftFromRecord'), src.indexOf('function draftFromRecord') + 400)), false,
    'a spread would carry the View shape into a Draft and put undefined under .secret');
});

test('no top-level redacted secret is read by value off the config mirror', () => {
  const renderer = path.join(ROOT, 'src/renderer/src');
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) files.push(p);
    }
  })(renderer);
  const offenders = [];
  for (const f of files) {
    const src = code(f);
    for (const key of REDACTED_CONFIG_KEYS) {
      // A read off the config object: `c.groqApiKey`, `config.slackBotToken`, `cfg.webhookSecret`.
      const re = new RegExp(`\\b(c|cfg|config|withTriggers)\\.${key}\\b`);
      if (re.test(src)) offenders.push(`${path.relative(ROOT, f)}: ${key}`);
    }
  }
  assert.deepEqual(offenders, [],
    `redactConfig never sends these, so reading one by value is the t-825 crash again:\n  ${offenders.join('\n  ')}`);
});
