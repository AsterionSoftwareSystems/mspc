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
  assert.match(code(ORG), /onBlur=\{\(\) => \{ if \(entered\.trim\(\) !== ''\) saveKey\(entered\); \}\}/);
  // ANCHORED TO ITS OWN SITE. The previous spelling matched a bare `if (enteredOrgKey !== '')`,
  // and SettingsModal has TWO of them — the blur and the Save button. Deleting the guard from the
  // blur left the button's copy matching, so the assertion stayed green while the defect was
  // back. That is the `replaceOnce` hazard in a source assertion: an anchor that matches more
  // than one place controls none of them. Each site is pinned separately now.
  assert.match(code(SETTINGS), /onBlur=\{\(\) => \{ if \(enteredOrgKey\.trim\(\) !== ''\) void saveOrgKey\(enteredOrgKey\); \}\}/,
    'the blur guard');
  assert.match(code(SETTINGS), /onClick=\{\(\) => \{ if \(enteredOrgKey\.trim\(\) !== ''\) void saveOrgKey\(enteredOrgKey\); \}\} disabled=\{orgBusy \|\| enteredOrgKey\.trim\(\) === ''\}/,
    'and the Save button, which is a second door to the same write');
});

test('a key of only spaces is TYPED NOTHING, not a delete (god\'s O2 ruling)', () => {
  // `''` reaches main as a PRESENT string and main trims it, so saving whitespace would CLEAR the
  // stored key. Walking away from a field the operator fumbled a space into must not destroy
  // their key; deleting stays an explicit act. `!== ''` let exactly that through.
  const org = code(ORG);
  const settings = code(SETTINGS);
  assert.match(org, /if \(entered\.trim\(\) !== ''\) saveKey/);
  assert.equal(/if \(entered !== ''\) saveKey/.test(org), false, 'the untrimmed test saved "   " and cleared the key');
  assert.match(settings, /if \(enteredOrgKey\.trim\(\) !== ''\) void saveOrgKey/);
  assert.equal(/if \(enteredOrgKey !== ''\) void saveOrgKey/.test(settings), false);
  // And the Save button cannot be the way round it.
  assert.match(settings, /disabled=\{orgBusy \|\| enteredOrgKey\.trim\(\) === ''\}/);
});

// ─── Removing the key: the capability O2 would otherwise have taken away ─────

/**
 * O2 made a whitespace-only buffer a no-op and an empty buffer never reach the door. That closed
 * the ACCIDENTAL route to deletion — and it was the only route there was, because before this card
 * the way to clear the key was to empty the box. Without an explicit act the card would have
 * REMOVED a capability while claiming only to make the screen truthful.
 *
 * `{ apiKey: '' }` is the one thing that deletes: a PRESENT empty string, which main trims to
 * nothing and stores. An omitted `apiKey` means "leave the stored one alone" — the same
 * omission-is-not-deletion rule everything else here rests on — so a button that sent `undefined`
 * or omitted the field would look identical and do nothing at all.
 */

test('removing the key sends a PRESENT empty string, the only thing that deletes', () => {
  assert.match(code(ORG), /const removeKey = \(\) => \{ setEnteredDraft\(''\); saveKey\(''\); \};/,
    'and it clears the buffer too, so the field does not keep a draft for a key that is gone');
  assert.match(code(SETTINGS), /onClick=\{\(\) => \{ setEnteredOrgKey\(''\); void saveOrgKey\(''\); \}\}/);
});

test('REMOVAL-RED: a remove button that omits apiKey deletes nothing', () => {
  // The mutant that looks right and does nothing: main keeps the stored key for every omitted
  // field, so the operator clicks Remove, sees no error, and the key is still there.
  //
  // This test asserts that the pin above DISCRIMINATES, and a discrimination claim needs both
  // sides. Without the first half it was vacuous in the worst way available to a meta-test: on a
  // tree with no Remove button at all there is nothing to replace, the regex fails to match the
  // untouched source, and `false === false` passes — a test whose whole job is to prove another
  // test cannot pass vacuously, passing vacuously.
  const PIN = /const removeKey = \(\) => \{ setEnteredDraft\(''\); saveKey\(''\); \};/;
  const real = code(ORG);
  assert.equal(PIN.test(real), true,
    'the premise: the pin matches the button that is actually there');
  const org = real.replace("saveKey('')", 'saveKey(undefined as unknown as string)');
  assert.notEqual(org, real, 'the mutation must actually change something to be a mutation');
  assert.equal(PIN.test(org), false,
    'the pin above must be what fails when the button stops sending a present empty string');
  // And the rule it would violate, stated where the test can see it.
  assert.match(code(MAIN), /apiKey:\s*typeof p\.apiKey === 'string' \? p\.apiKey\.trim\(\) : current\.apiKey/);
});

test('the button exists only when there IS a key to remove', () => {
  // Offering to delete nothing is a lie about state, on the one surface this card exists to make
  // truthful. Both surfaces gate on the disk fact, not on the buffer.
  assert.match(code(ORG), /\{hasKey && \(\s*\n\s*<MiniButton onClick=\{removeKey\}>/);
  assert.match(code(SETTINGS), /\{orgTrigger\.hasApiKey && \(/);
  assert.match(code(SETTINGS), /data-org-remove-key/, 'observable from outside');
});

test('removing is not behind a confirm — it is reversible by typing another key', () => {
  const org = code(ORG);
  const settings = code(SETTINGS);
  assert.equal(/removeKey[\s\S]{0,120}window\.confirm/.test(org), false);
  assert.equal(/saveOrgKey\(''\)[\s\S]{0,120}window\.confirm/.test(settings), false);
});

test('the remove label is a real key in every locale', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${loc}.json`), 'utf8'));
    assert.equal(typeof d.orgSection.removeKey, 'string', `${loc}: orgSection.removeKey is missing`);
    assert.ok(d.orgSection.removeKey.trim().length > 0, `${loc}: orgSection.removeKey is empty`);
  }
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

// ─── The reload case, named in full ──────────────────────────────────────────

/**
 * AFTER A RELOAD, THREE THINGS MUST BE TRUE AT ONCE, and they are easy to collapse into one.
 *
 * A key IS saved; this screen cannot show or copy it; it CAN be replaced. Collapsing the first two
 * gives "no key" — which tells an operator with a working key to go set one. Collapsing the last
 * gives a dead end — a key they can neither read nor change. Each is asserted separately here.
 */
test('reload: a key is saved, cannot be read back, and can still be replaced', () => {
  const org = code(ORG);
  const store = code(STORE);

  // 1. A KEY IS SAVED. The buffer starts empty on every load, so presence cannot come from it —
  //    it comes from main, and `hasApiKey` survives the reload that `enteredOrgKey` does not.
  assert.match(store, /enteredOrgKey:\s*''/);
  assert.match(org, /const hasKey = cfg\.hasApiKey;/);
  assert.match(org, /const storedElsewhere = hasKey && entered === '';/,
    'saved-but-unreadable is its own state: a key on disk with nothing in this session buffer');

  // 2. IT CANNOT BE READ OR COPIED HERE. The field renders the buffer, which is empty, and
  //    `SecretField`'s copy button only exists when an `onCopy` is passed — this call passes none,
  //    so there is no affordance to copy a value the renderer does not have.
  assert.match(org, /value=\{entered\}/);
  assert.equal(/onCopy=/.test(org), false, 'there is nothing to copy — offering it would be a lie');
  assert.match(org, /t\('orgSection\.keySetHint'\)/, 'and the screen says why, rather than looking broken');

  // 3. IT CAN BE REPLACED. Typing writes the buffer and blur saves it as a new key.
  assert.match(org, /onChange=\{setEntered\}/);
  assert.match(org, /if \(entered\.trim\(\) !== ''\) saveKey\(entered\)/);
});

test('the reload sentences are real keys in every locale, and distinct from the empty-field ones', () => {
  const LOCALES = ['en', 'es-AR', 'ar', 'zh-CN'];
  for (const loc of LOCALES) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${loc}.json`), 'utf8'));
    const s = d.orgSection;
    for (const k of ['keySetPlaceholder', 'keySetHint', 'keyPlaceholder', 'noKey']) {
      assert.equal(typeof s[k], 'string', `${loc}: orgSection.${k} is missing`);
      assert.ok(s[k].trim().length > 0, `${loc}: orgSection.${k} is empty`);
    }
    // t-437: the saved-but-unreadable field and the empty field are different states. If one
    // string served both, an operator WITH a key would read the sentence written for someone
    // without one.
    assert.notEqual(s.keySetPlaceholder, s.keyPlaceholder, `${loc}: the two placeholders collapsed into one`);
    assert.notEqual(s.keySetHint, s.cloneNodeBlurb, `${loc}: the saved-key hint collapsed into the generic blurb`);
  }
});
