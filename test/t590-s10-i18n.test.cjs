// t-590 slice 10: Settings' leftovers, the cast blurbs, and the Office floor's own words.
//
//   Settings — the nav list is derived from its key table (the ids never were
//   the labels), the Slack connect walkthrough is one key with {{app}}, and the
//   raw status notes ('saved', 'stopped', 'deleted', 'failed', 'added N
//   document(s)[, M failed]') go through t() with explicit one/many keys.
//   Cast — every blurb (Office 15, Knight Rider 9) is a key; the blurb is only
//   ever the pickers' tooltip. displayName, which IS matched, is untouched.
//   Floor — the task-board thoughts, the GPU give-up note, the init failure.
//
// Kept English on purpose: the Knight Rider display names (proper nouns, and
// matched against typed names), the image loaders' Error texts (console
// diagnostics), and every Slack screen name, scope, token prefix and command
// inside the translated walkthrough.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
const tFor = (c) => { const tree = LOC(c); return (k, v = {}) => get(tree, k).replace(/\{\{(\w+)\}\}/g, (_, n) => v[n]); };
const C = 'src/renderer/src/components/';
const O = 'src/renderer/src/scene/office/';

const OFFICE_IDS = ['michael', 'jim', 'pam', 'dwight', 'kevin', 'angela', 'oscar', 'stanley', 'phyllis', 'andy', 'kelly', 'ryan', 'toby', 'creed', 'meredith'];
const KR_IDS = ['devon', 'michaelKnight', 'bonnie', 'rc3', 'april', 'wilton', 'elliot', 'chuck', 'stevie'];
const NEW_KEYS = [
  ...OFFICE_IDS.map((i) => `office.cast.${i}`), ...KR_IDS.map((i) => `knightRider.blurbs.${i}`),
  'office.boardThought.pinNew', 'office.boardThought.take', 'office.boardThought.archive', 'office.boardThought.stuck',
  'office.gpuInitFailed', 'office.initFailed', 'settings.connections.slackSteps',
  'settingsNotes.failed', 'settingsNotes.deleted', 'settingsNotes.kgAddedOne', 'settingsNotes.kgAddedMany',
  'settingsNotes.kgFailedOne', 'settingsNotes.kgFailedMany'
];
// Reused, not duplicated: these already existed with the same English.
const REUSED = ['settingsNotes.saved', 'settings.connections.stopped'];

// What the pickers showed before this slice — the English must read exactly the same.
const OLD_BLURBS = {
  michael: "World's best boss", jim: 'Salesman, prankster', pam: 'Receptionist, artist', dwight: 'Assistant (to the) RM',
  kevin: 'Accounting', angela: 'Head of accounting', oscar: 'Accountant', stanley: 'Sales, crossword', phyllis: 'Sales',
  andy: 'Cornell, a cappella', kelly: 'Customer service', ryan: 'The temp', toby: 'Human resources', creed: 'Quality assurance',
  meredith: 'Supplier relations',
  'devon-miles': 'FLAG director — runs the mission from the console', 'michael-knight': 'Field agent, partnered with KITT',
  'bonnie-barstow': "KITT's chief technician", rc3: '"The Street Avenger" — mobile unit driver and mechanic',
  'april-curtis': "KITT's technician for a season", 'wilton-knight': "FLAG's founder — the voice behind every mission",
  'elliot-sykes': 'FLAG engineer, clumsy but brilliant',
  'chuck-wallyburton': "Federal agent, genuinely capable — thinks he's cooler than he is; KITT can't stand him",
  stevie: "Recurring ally, Michael's on-and-off flame"
};

test('every new key exists in all four locales with the same {{vars}}, reads translated, and none names the orchestrator', () => {
  assert.equal(NEW_KEYS.length, 37);
  const bad = [];
  const en = LOC('en');
  for (const k of NEW_KEYS.concat(REUSED)) {
    for (const c of CODES) {
      const v = get(LOC(c), k);
      if (typeof v !== 'string' || v.trim() === '') bad.push(`${c}: ${k} missing`);
      else if (vars(v) !== vars(get(en, k))) bad.push(`${c}: ${k} vars [${vars(v)}] ≠ en [${vars(get(en, k))}]`);
      else if (/Michael/i.test(v)) bad.push(`${c}: ${k} hardcodes Michael`);
      else if (c !== 'en' && v === get(en, k)) bad.push(`${c}: ${k} still equals English`);
    }
  }
  assert.deepEqual(bad, []);
});

test('cast: every roster entry names a blurb key, and the English reads exactly as the picker showed it before', () => {
  const office = [...read(O + 'cast.ts').matchAll(/\{ name: '(\w+)',[^}]*?blurbKey: '([\w.]+)' \}/g)];
  const kr = [...read(O + 'knightRiderCast.ts').matchAll(/name: '([\w-]+)',[\s\S]{0,120}?blurbKey: '([\w.]+)'(?:, blurbVars: (\{[^}]*\}))?/g)];
  assert.equal(office.length, 15);
  assert.equal(kr.length, 9);
  const en = tFor('en');
  for (const [, name, key, v] of office.concat(kr)) {
    const blurbVars = v ? Object.fromEntries([...v.matchAll(/(\w+): '([^']*)'/g)].map((m) => [m[1], m[2]])) : {};
    assert.equal(en(key, blurbVars), OLD_BLURBS[name], `${name} (${key})`);
  }
  for (const f of ['cast.ts', 'knightRiderCast.ts', 'themeRegistry.ts', 'pickableCast.ts']) {
    assert.doesNotMatch(read(O + f), /\bblurb: /, `${f} still carries an English blurb`);
  }
  assert.ok(read(C + 'AddAgentModal.tsx').includes('title={tr(c.blurbKey, { ...c.blurbVars })}'));
  assert.ok(read(C + 'EditAgentModal.tsx').includes('title={t(c.blurbKey, { ...c.blurbVars })}'));
  // displayName is matched against what the user types: it is data, never translated.
  assert.match(read(O + 'knightRiderCast.ts'), /name: 'devon-miles', displayName: 'Devon Miles'/);
  assert.equal(tFor('es-AR')('knightRider.blurbs.stevie', { partner: 'Michael' }), 'Aliada recurrente; con Michael, un amor de idas y vueltas');
});

test('Settings: the nav is the key table in order; the ids stay the stable Section values', () => {
  const src = read(C + 'SettingsModal.tsx');
  assert.ok(src.includes('const NAV_SECTIONS = Object.keys(NAV_SECTION_KEYS) as Section[];'));
  assert.ok(src.indexOf('const NAV_SECTION_KEYS') < src.indexOf('const NAV_SECTIONS'), 'derived after the table it reads');
  const table = src.slice(src.indexOf('const NAV_SECTION_KEYS'), src.indexOf('};', src.indexOf('const NAV_SECTION_KEYS')));
  assert.deepEqual([...table.matchAll(/^\s+'([^']+)': 'settings\.nav\./gm)].map((m) => m[1]),
    ['General', 'Prerequisites', 'Agents & Models', 'Accounts', 'Autonomy & Budgets', 'Connections', 'Voice', 'Memory & Knowledge']);
  assert.match(src, /export type Section = 'General' \| 'Prerequisites' \| 'Agents & Models' \|/);
});

test('Settings: the status notes go through t(); one/many keys, the failed tail only when something failed', () => {
  const src = read(C + 'SettingsModal.tsx');
  for (const s of ["setSlackNote(t('settingsNotes.saved'))", "setFreeflowNote(t('settingsNotes.saved'))",
    "setSlackNote(t('settings.connections.stopped'))",
    // t-771: the revoke note is no longer set inline — the key is handed to revokeOutcome,
    // which picks the success or the failure copy. Still t(), still not a hard-coded string.
    "revokeOutcome(webhookTriggers, id, reply, t('settingsNotes.deleted'), t('webhooksSection.revokeFailed'))",
    "res.error ?? t('settingsNotes.failed')", "t('settingsNotes.kgAddedOne')", "t('settingsNotes.kgAddedMany', { count: added })",
    "t('settingsNotes.kgFailedOne')", "t('settingsNotes.kgFailedMany', { count: failed })"]) assert.ok(src.includes(s), s);
  for (const s of ["Note('saved')", "Note('stopped')", "Note('deleted')", "?? 'failed')", '`added ${added} document']) {
    assert.ok(!src.includes(s), `SettingsModal still has ${s}`);
  }
  const es = tFor('es-AR');
  assert.equal(es('settingsNotes.kgAddedMany', { count: '3' }) + es('settingsNotes.kgFailedOne'), 'se agregaron 3 documentos, 1 falló');
  assert.equal(es('settingsNotes.kgAddedOne'), 'se agregó 1 documento');
  const en = tFor('en');
  assert.equal(en('settingsNotes.kgAddedMany', { count: '0' }) + en('settingsNotes.kgFailedMany', { count: '2' }), 'added 0 documents, 2 failed');
});

test('Slack walkthrough: one key; the prose translates, every Slack screen name, scope and command stays verbatim', () => {
  const src = read(C + 'SettingsModal.tsx');
  assert.ok(src.includes("}}>{t('settings.connections.slackSteps', { app: FORK_NAME })}</pre>"));
  assert.ok(!src.includes('SLACK_CONNECT_STEPS') && !src.includes('Connect ${FORK_NAME} to Slack'));
  const VERBATIM = ['api.slack.com/apps', 'Create New App', 'From scratch', 'Basic Information', 'Signing Secret',
    'OAuth & Permissions', 'Bot Token Scopes', 'chat:write', 'channels:history', 'groups:history', 'Install to workspace',
    'Bot User OAuth Token', 'xoxb-...', 'Event Subscriptions', 'Enable Events', 'Request URL', 'Verified',
    '"Subscribe to bot events"', '"Subscribe to events on behalf of users"', 'User Token Scope', 'message.channels',
    'message.groups', 'Save Changes', '/invite @MunderDifflin'];
  for (const c of CODES) {
    const steps = get(LOC(c), 'settings.connections.slackSteps');
    for (const s of VERBATIM) assert.ok(steps.includes(s), `${c}: lost ${s}`);
    assert.deepEqual(steps.match(/^\d\. /gm), ['1. ', '2. ', '3. ', '4. ', '5. ', '6. ', '7. ', '8. '], `${c}: eight steps`);
  }
  // The guide names OUR fields by the label that locale shows.
  const es = LOC('es-AR').settings.connections, ar = LOC('ar').settings.connections, zh = LOC('zh-CN').settings.connections;
  assert.ok(es.slackSteps.startsWith('Conectá {{app}} a Slack') && es.slackSteps.includes('Apretá Arrancar'));
  assert.ok(ar.slackSteps.includes(`"${ar.signingSecret}"`) && ar.slackSteps.includes(`"${ar.botToken}"`));
  assert.ok(zh.slackSteps.includes(`"${zh.signingSecret}"`) && zh.slackSteps.includes(`"${zh.botToken}"`));
});

test('floor: the task-board thoughts, the GPU give-up note and the init failure go through t()', () => {
  const src = read(O + 'OfficeFloor.tsx');
  for (const s of ["thoughtKey: 'office.boardThought.pinNew'", "thoughtKey: 'office.boardThought.take'",
    "thoughtKey: 'office.boardThought.archive'", "thoughtKey: 'office.boardThought.stuck'", 'c.showThought(t(mv.thoughtKey));',
    "floorNote(t('office.gpuInitFailed'))", "floorNote(t('office.initFailed', { error: err?.stack || err?.message || String(err) }))"]) {
    assert.ok(src.includes(s), s);
  }
  for (const s of ['pinning a new task', 'grabbing my task', 'filing it as done', 'this one is stuck', 'could not get a GPU context',
    'OfficeFloor failed to start']) assert.ok(!src.includes(s), `OfficeFloor still has ${s}`);
  assert.equal(get(LOC('en'), 'office.gpuInitFailed'), 'The office floor could not get a GPU context.\n\nThe GPU may still be restarting, '
    + 'or too many terminals are\nusing it at once. Close a few agent terminals, or restart\nthe app, to bring the floor back.');
  for (const c of CODES) {
    assert.match(get(LOC(c), 'office.initFailed'), /\n\{\{error\}\}$/, `${c}: the error goes on its own line, last`);
    assert.match(get(LOC(c), 'office.gpuInitFailed'), /\n\n/, `${c}: keeps the paragraph break`);
  }
  // The emoji ride along in every locale.
  for (const c of CODES) for (const [k, e] of [['pinNew', '📌'], ['archive', '✔'], ['stuck', '😤']]) {
    assert.ok(get(LOC(c), `office.boardThought.${k}`).endsWith(e), `${c}: ${k} keeps ${e}`);
  }
});

test('es-AR reads Rioplatense: voseo in the walkthrough, no tú forms', () => {
  const es = LOC('es-AR');
  const all = NEW_KEYS.map((k) => get(es, k)).join('\n');
  // (lookarounds, not \b: 'á' is not a \w, so /\bpega\b/ would match the voseo 'pegá')
  assert.doesNotMatch(all, /(?<![\wáéíóúñ])(pulsa|haz|tienes|puedes|elige|pega|copia)(?![\wáéíóúñ])/i);
  for (const v of ['Conectá', 'elegí', 'copialo', 'agregá', 'Apretá', 'pegá', 'esperá', 'reinstalá', 'invitá']) {
    assert.ok(es.settings.connections.slackSteps.includes(v), v);
  }
});
