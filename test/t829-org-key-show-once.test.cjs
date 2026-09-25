'use strict';

/**
 * t-829 — the organisation key stops being a value the renderer holds and becomes a fact it knows.
 *
 * t-787 took secrets out of `config:get`; t-827 took them out of `org:getTrigger` and
 * `org:setTrigger` as well. So no door answers with the key any more, and a renderer field typed
 * `apiKey: string` could no longer mean what it said.
 *
 * ONE FIELD WAS CARRYING TWO FACTS. `orgTrigger.apiKey` answered both "what is stored on disk" and
 * "what is the operator typing right now". That is why a redacted echo was ambiguous (Angela's O2
 * on t-825): an absent key could mean "none is stored" or "this transport does not carry keys",
 * and one slot had to serve both readings. Whichever rule you pick, the other case is wrong.
 *
 * So the two facts are two fields: `orgTrigger.hasApiKey` is the disk, `enteredOrgKey` is the
 * typing buffer. Neither can overwrite the other, no reconciler is needed, and the t-825 mirror
 * is deleted rather than kept as a no-op.
 *
 * SHOWN ONCE, for a key that is TYPED rather than generated. `mintedWebhookSecrets` is the
 * precedent: main never hands a secret back, so the renderer keeps the one it just minted, in
 * memory, so the operator can copy it. Here the operator supplies the key instead of main
 * generating it, so the session that typed it can still see it and every later session sees only
 * that a key is set — and can replace it, never read it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const STORE = path.join(ROOT, 'src/renderer/src/store/store.ts');
const ORG = path.join(ROOT, 'src/renderer/src/components/triggers/OrgSection.tsx');
const SETTINGS = path.join(ROOT, 'src/renderer/src/components/SettingsModal.tsx');
const AUTOMATIONS = path.join(ROOT, 'src/renderer/src/components/triggers/AutomationsScreen.tsx');
const MAIN = path.join(ROOT, 'src/main/index.ts');
const PRELOAD = path.join(ROOT, 'src/preload/index.ts');

/** Comments describe mechanisms that were REMOVED, so a source assertion must not read them. */
function code(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// ─── The two facts are two fields ────────────────────────────────────────────

test('the store keeps the disk fact and the typing buffer apart', () => {
  const store = code(STORE);
  assert.match(store, /orgTrigger:\s*OrgTriggerView;/, 'disk: presence, never the key');
  assert.match(store, /enteredOrgKey:\s*string;/, 'the typing buffer, this session only');
  assert.match(store, /setEnteredOrgKey:\s*\(key:\s*string\)\s*=>\s*void;/);
  assert.match(store, /enteredOrgKey:\s*''/, 'it starts empty — a reload must not look like a key');
});

test('the typing buffer is never persisted, mirrored or sent anywhere by the store', () => {
  const store = code(STORE);
  // Name the facts rather than count the hits: a count says "3" without saying which 3, and goes
  // red for a rename that changed nothing. Each assertion below is a property worth holding.
  assert.match(store, /setEnteredOrgKey:\s*\(key\)\s*=>\s*set\(\{\s*enteredOrgKey:\s*key\s*\}\)/,
    'its own setter is the only writer');
  assert.equal(/localStorage[^\n]*enteredOrgKey|enteredOrgKey[^\n]*localStorage/.test(store), false,
    'browser storage would outlive the session the key was typed in');
  assert.equal(/updateConfig[^\n]*enteredOrgKey|enteredOrgKey[^\n]*updateConfig/.test(store), false,
    'it must never ride along in a config write');
  // Every OTHER mention is a declaration or the initial value — nothing copies it elsewhere.
  const mentions = store.split('\n').filter((l) => /\benteredOrgKey\b/.test(l)).map((l) => l.trim());
  assert.deepEqual(mentions.filter((l) => !/^(enteredOrgKey: (string;|'',)|setEnteredOrgKey:)/.test(l)), [],
    `an unexpected use of the typing buffer:\n  ${mentions.join('\n  ')}`);
});

// ─── No surface reads the value where it should read the fact ────────────────

test('every surface gates on presence, not on the key', () => {
  for (const [name, file] of [['OrgSection', ORG], ['AutomationsScreen', AUTOMATIONS], ['SettingsModal', SETTINGS]]) {
    const src = code(file);
    assert.equal(/\borgTrigger\.apiKey|\bcfg\.apiKey|org\.cfg\.apiKey/.test(src), false,
      `${name} still reads the key off the mirror — the field it reads no longer exists`);
  }
  assert.match(code(ORG), /const hasKey = cfg\.hasApiKey;/);
  assert.match(code(AUTOMATIONS), /org\.cfg\.hasApiKey/);
});

test('the key input renders the typing buffer, so a reload shows an empty box and says why', () => {
  const org = code(ORG);
  assert.match(org, /value=\{entered\}/, 'not the mirror — the mirror has no key to render');
  // A saved key the operator cannot read back is a DIFFERENT state from no key at all, and gets
  // its own sentence. Neutralising the two would tell someone with a working key they have none.
  assert.match(org, /storedElsewhere \? t\('orgSection\.keySetPlaceholder'\) : t\('orgSection\.keyPlaceholder'\)/);
  assert.match(org, /const storedElsewhere = hasKey && entered === '';/);
});

// ─── Writing settings must not erase the key ─────────────────────────────────

test('main keeps the stored key when a patch omits it', () => {
  // The renderer no longer holds the key, so every settings write is a PARTIAL write. That is only
  // safe because omission is not deletion on this door — the same rule redactConfig is built on.
  assert.match(code(MAIN), /apiKey:\s*typeof p\.apiKey === 'string' \? p\.apiKey\.trim\(\) : current\.apiKey/);
});

test('the preload declares the argument as the patch it has always been', () => {
  assert.match(code(PRELOAD), /setOrgTrigger:\s*\(patch:\s*Partial<OrgTriggerConfig>\):\s*Promise<OrgTriggerView>/);
  assert.match(code(PRELOAD), /getOrgTrigger:\s*\(\):\s*Promise<OrgTriggerView>/,
    'the read door answers presence too — t-827 closed both, not just the one everybody looked at');
});

test('no settings write carries a key, and the one that does is the one the operator typed', () => {
  const org = code(ORG);
  // A toggle or a mode change sends only that field. Spreading `cfg` would put `hasApiKey` on the
  // wire and — before t-829 — an invented `apiKey: ''`, which is how a stored key gets erased.
  assert.match(org, /apply\(\{ enabled: !cfg\.enabled \}\)/);
  assert.match(org, /apply\(\{ mode \}\)/);
  assert.match(org, /const saveKey = \(apiKey: string\)/);
  assert.equal(/apply\(\{ \.\.\.cfg/.test(org), false, 'a spread would send hasApiKey back as a setting');

  const settings = code(SETTINGS);
  assert.match(settings, /applyOrg\(\{ enabled: !orgTrigger\.enabled \}\)/);
  assert.match(settings, /const saveOrgKey = async \(apiKey: string\)/);
});

test('an empty buffer never reaches the door — blur on an untouched field is not a save', () => {
  // Saving `''` would CLEAR the stored key (main trims a present string), so "the operator did not
  // type anything" must not be spelled the same way as "the operator cleared it".
  assert.match(code(ORG), /onBlur=\{\(\) => \{ if \(entered !== ''\) saveKey\(entered\); \}\}/);
  assert.match(code(SETTINGS), /if \(enteredOrgKey !== ''\) void saveOrgKey\(enteredOrgKey\)/);
});

// ─── The show-once precedent is followed, not reinvented ─────────────────────

test('the entered key lives beside mintedWebhookSecrets and under the same rule', () => {
  const raw = fs.readFileSync(STORE, 'utf8');
  const minted = raw.indexOf('mintedWebhookSecrets: Record<string, string>;');
  const entered = raw.indexOf('enteredOrgKey: string;');
  assert.ok(minted > 0 && entered > minted, 'it belongs with the other in-memory secret, not off on its own');
  const doc = raw.slice(raw.lastIndexOf('/**', entered), entered);
  assert.match(doc, /in memory only/i);
  assert.match(doc, /reload/i, 'the promise that it does not survive a reload is stated where it is declared');
});
