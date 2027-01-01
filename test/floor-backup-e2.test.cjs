'use strict';

/**
 * FLOOR BACKUP/RESTORE, STAGE 2 (t-477; Jim §E2, D2/D5 approved by Nicolás):
 * a whitelist of settings travels, an import can REPLACE the floor — always after
 * a backup of the current one —, the first-run wizard gets an entry, and the
 * skin/theme move into config.json so they travel too.
 *
 * The five the card asks for: settings whitelist by presence AND absence · secrets
 * still rejected · replace writes the backup before any change, and the backup
 * restores · the wizard entry reuses the shared functions · skin migration
 * idempotent.
 *
 * WHAT THIS DOES NOT PROVE: any of it on screen — the merge/replace radio, the
 * wizard's table and the native dialogs have not been seen rendered; the IPC round
 * trip through a real Electron main (handlers are driven directly); that Settings'
 * own Save cannot later overwrite an imported maxTurns/costCapTokens with the stale
 * values its form was opened with (it can — reported, not fixed here); the theme's
 * legacy `cth.ptyTheme` key migrating (same code path, not driven); that an
 * imported agent actually boots through restore.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const F = loadTs('src/shared/floorPackage.ts');
const MB = loadTs('src/main/floorBackup.ts');
const { codedText } = loadTs('src/shared/codedError.ts');
// t-590 S11: a refusal is a code now; `en` renders it through en.json, as main does before it answers.
const en = (e) => codedText(loadTs('src/main/i18n.ts').mainT, F.FLOOR_ERRORS_NS, e);
const R = loadTs('src/main/roster.ts');
const { isGodEligible } = loadTs('src/shared/agentProvider.ts');

const CATS = { characters: new Set(['jim', 'pam', 'dwight', 'michael']), accents: new Set(['sky', 'mint', 'coral']) };
const LEAK = 'sk-ant-api03-LEAKLEAKLEAKLEAKLEAK';
const fullConfig = () => ({
  onboardingComplete: true, harnessHome: '/home/nico/MSPCAgents', recentHives: ['/home/nico/old-hive'],
  registeredRepos: ['/home/nico/repo-x'], autoMode: false, orchestratorMaySpawn: true,
  defaultCommand: 'claude --dangerously-run', defaultModel: 'claude-fable-5', godProvider: 'claude', godModel: 'claude-opus-5',
  semanticMemory: true, embeddingModel: 'embeddinggemma', missions: [{ id: 'm1', prompt: 'mission-text-77' }],
  costCapTokens: 5000000, defaultWorkerTokenCap: 200000, maxTurns: 40, terminalTheme: 'dark', tvShowOffices: true,
  officeTheme: 'friends', providerDefaultModels: { codex: 'gpt-5-codex' }, appSkin: 'professional', appTheme: 'dark',
  // the six secret families, integrations, the accounts, and machine-only things — none may travel
  slackSigningSecret: 'SIGN-LEAK-1', slackBotToken: 'xoxb-1234567890-LEAKSLACK', groqApiKey: 'gsk_LEAKGROQ',
  webhookSecret: 'WHSEC-LEAK', webhookTriggers: [{ id: 'w1', secret: 'TRIGSEC-LEAK' }], orgTrigger: { apiKey: LEAK },
  integrations: [{ id: 'i1', secretRef: 'ref-LEAK' }],
  claudeProfiles: [{ id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/nico/.claude-alt' }], defaultClaudeProfileId: 'cuenta-2',
  providerBaseUrls: { opencode: 'http://localhost:1234' }, slackPort: 3000, webhookPort: 4000, telemetryEnabled: true,
  strongKeepalive: true, slackEnabled: true, webhookEnabled: true, knowledgeGraph: { enabled: true, rootPath: '/home/nico/kg' }
});
const agent = (id, over = {}) => ({ id, name: id.toUpperCase(), character: 'jim', accent: 'sky', description: `job of ${id}`, goal: `goal ${id}`, cwd: '/nowhere', ...over });
const build = (agents, settings, extra = {}) => F.buildFloorPackage({ agents, archived: [], appVersion: '0.4.646', platform: 'linux', settings, now: new Date(0), ...extra });
/** `a` comes before `b` in `s` — and BOTH are there (indexOf's -1 would pass a bare `<`). */
const before = (s, a, b, why) => {
  const i = s.indexOf(a), j = s.indexOf(b);
  assert.ok(i >= 0, `missing: ${a}`); assert.ok(j >= 0, `missing: ${b}`);
  assert.ok(i < j, why);
};
const parse = (pkg) => F.parseFloorPackage(typeof pkg === 'string' ? pkg : JSON.stringify(pkg), CATS);

test('settings whitelist — presence: exactly the portable settings travel, the live look wins', () => {
  assert.deepEqual([...F.FLOOR_SETTINGS_FIELDS].sort(), ['appSkin', 'appTheme', 'audience', 'autoMode', 'costCapTokens',
    'defaultModel', 'defaultWorkerTokenCap', 'embeddingModel', 'freeflowEnabled', 'freeflowModel', 'godModel', 'godProvider',
    'maxConcurrentWorkers', 'maxTurns', 'multiWindow', 'notifications', 'officeTheme', 'orchestratorMaySpawn', 'providerDefaultModels',
    'realtimeIdleDisconnectMs', 'reflectByteTriggerPct', 'reflectEnabled', 'reflectIntervalMs', 'reflectMinBytes', 'reflectRecentKeep',
    'reflectSectionTrigger', 'semanticMemory', 'terminalTheme', 'tvShowOffices', 'workerIdleTimeoutMinutes'].sort());
  const pkg = build([], fullConfig(), { appearance: { appSkin: 'office', appTheme: 'light' } });
  assert.deepEqual(pkg.settings, {
    autoMode: false, orchestratorMaySpawn: true, defaultModel: 'claude-fable-5', godProvider: 'claude', godModel: 'claude-opus-5',
    semanticMemory: true, embeddingModel: 'embeddinggemma', costCapTokens: 5000000, defaultWorkerTokenCap: 200000, maxTurns: 40,
    terminalTheme: 'dark', tvShowOffices: true, officeTheme: 'friends', providerDefaultModels: { codex: 'gpt-5-codex' },
    appSkin: 'office', appTheme: 'light'
  });
  assert.deepEqual(pkg.manifest.sections, ['floor', 'settings']);
  const back = parse(pkg);
  assert.equal(back.ok, true, back.error);
  assert.deepEqual(back.pkg.settings, pkg.settings, 'what the export writes, the import reads back unchanged');
  assert.deepEqual(F.floorSettingsPatch(back.pkg), pkg.settings);
  // A value that fails its check stays behind — never coerced.
  const odd = build([], { maxTurns: 'lots', appSkin: 'neon', ...(isGodEligible('kimi') ? {} : { godProvider: 'kimi' }) });
  assert.equal(odd.settings, undefined, 'no settings section at all when nothing passes');
  assert.deepEqual(build([], null).manifest.sections, ['floor'], 'stage-1 packages keep their exact shape');
});

test('settings whitelist — absence: no secret, account, machine path, command or mission reaches the file', async (t) => {
  const pkg = build([agent('jim-1')], fullConfig());
  const text = JSON.stringify(pkg, null, 2);
  for (const leak of ['SIGN-LEAK-1', 'LEAKSLACK', 'gsk_LEAKGROQ', 'WHSEC-LEAK', 'TRIGSEC-LEAK', LEAK, 'ref-LEAK', 'secretRef',
    'claudeProfiles', 'defaultClaudeProfileId', 'configDir', '.claude-alt', '/home/nico/MSPCAgents', '/home/nico/old-hive',
    '/home/nico/repo-x', 'localhost:1234', '/home/nico/kg', 'claude --dangerously-run', 'mission-text-77',
    'telemetryEnabled', 'strongKeepalive', 'slackEnabled', 'webhookEnabled', 'onboardingComplete', 'slackPort'])
    assert.ok(!text.includes(leak), `the package carries ${leak}`);
  assert.deepEqual(F.findSecretShapes(pkg), [], 'what the export writes is a package the importer accepts');
  // …and through the real main save path, to a real file.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-floor-e2-save-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'floor.mdfloor.json');
  const h = {};
  MB.registerFloorBackupIpc({ ipcMain: { handle: (c, fn) => { h[c] = fn; } }, saveDialog: async () => out, openDialog: async () => out, cwdStatus: () => ({ valid: true, issue: null }) });
  assert.equal((await h['floor:saveFile']({}, text, 'floor.mdfloor.json')).ok, true);
  assert.equal(fs.readFileSync(out, 'utf8'), text);
});

test('secrets are still rejected — whole package, in settings or anywhere else; unknown or ill-typed settings too', () => {
  const base = build([agent('jim-1')], { autoMode: true });
  const withSettings = (s) => ({ ...base, settings: { ...base.settings, ...s } });
  const secretCases = [{ slackBotToken: 'x' }, { slackSigningSecret: 'x' }, { groqApiKey: 'x' }, { webhookSecret: 'x' },
    { webhookTriggers: [{ id: 'w', secret: 'x' }] }, { orgTrigger: { apiKey: 'x' } }, { claudeProfiles: [] },
    { defaultClaudeProfileId: 'cuenta-2' }, { configDir: '/x' }, { integrations: [{ secretRef: 'r' }] }, { defaultModel: LEAK }];
  for (const c of secretCases) {
    for (const pkg of [withSettings(c), { ...base, ...c }]) {
      const r = parse(pkg);
      assert.equal(r.ok, false, `accepted ${JSON.stringify(c)}`);
      assert.match(en(r.error), /REJECTED: the package contains secret-shaped data/, JSON.stringify(c));
    }
  }
  assert.match(en(parse(withSettings({ harnessHome: '/x' })).error), /settings\.harnessHome is not a setting a floor package carries/);
  assert.match(en(parse(withSettings({ defaultCommand: 'rm -rf /' })).error), /settings\.defaultCommand is not a setting/);
  assert.match(en(parse(withSettings({ autoMode: 'yes' })).error), /settings\.autoMode has a value this app does not accept/);
  assert.match(en(parse(withSettings({ providerDefaultModels: { 'not-an-engine': 'x' } })).error), /providerDefaultModels has a value/);
  assert.match(en(parse({ ...base, settings: [1] }).error), /settings is not an object/);
  // The two caps whose NAME says "token" are numbers, not credentials.
  const caps = parse(withSettings({ costCapTokens: 10, defaultWorkerTokenCap: 20 }));
  assert.equal(caps.ok, true, caps.error);
  assert.deepEqual(caps.pkg.settings, { autoMode: true, costCapTokens: 10, defaultWorkerTokenCap: 20 });
  // …and that exemption is by exact name: any other *token* key is still refused.
  assert.equal(parse(withSettings({ costCapTokensX: 1 })).ok, false);
  assert.equal(MB.checkPackageText(JSON.stringify(withSettings({ groqApiKey: 'x' }))) !== null, true, 'main refuses to write one too');
});

test('replace order: the backup is written and confirmed FIRST; no ok, no change', async () => {
  const ev = [];
  const ok = await F.runFloorReplace({ backup: async () => { ev.push('backup'); return { ok: true, path: '/b/pre.json' }; }, apply: async () => { ev.push('apply'); } });
  assert.deepEqual(ev, ['backup', 'apply']);
  assert.deepEqual(ok, { ok: true, backupPath: '/b/pre.json' });
  for (const bad of [async () => ({ ok: false, error: 'disk full' }), async () => ({ ok: true }), async () => { throw new Error('ipc gone'); }]) {
    let applied = false;
    const r = await F.runFloorReplace({ backup: bad, apply: () => { applied = true; } });
    assert.equal(applied, false, 'a failed backup must stop the replace before any change');
    assert.equal(r.ok, false);
  }
  const late = await F.runFloorReplace({ backup: async () => ({ ok: true, path: '/b/p.json' }), apply: () => { throw new Error('boom'); } });
  assert.deepEqual(late, { ok: false, error: 'boom', backupPath: '/b/p.json' }, 'a failure after the backup still hands back its path');
  assert.deepEqual(F.replaceBlockers([{ id: 'g', name: 'Michael', isGod: true }, { id: 'a', name: 'Prep', isAssistant: true }, { id: 'j', name: 'Jim' }]), ['Jim'],
    'replace never stops a running agent — it names who is still live');
});

test('replace + restore, on a real home: the pre-restore backup lands in roster-backups/ and puts the old floor back', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-floor-e2-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const roster = new R.RosterStore(() => home);
  const A = { ...agent('ana-1', { character: 'pam', accent: 'mint', note: 'n-a' }), status: 'idle', progress: 0, tmuxTarget: '' };
  const B = { ...agent('ben-2', { character: 'dwight', accent: 'coral' }), status: 'idle', progress: 0, tmuxTarget: '' };
  const OLD = { id: 'old-0', name: 'OLD', character: 'michael', accent: 'sky', description: 'x', archived: true };
  assert.equal(roster.write({ version: 1, savedAt: '', agents: [], archived: [OLD], restorable: [A, B], queues: {}, selectedId: null }).ok, true);
  const rosterBefore = fs.readFileSync(R.rosterPath(home), 'utf8');
  const settingsBefore = { autoMode: false, maxTurns: 40, appSkin: 'professional' };

  const h = {};
  MB.registerFloorBackupIpc({
    ipcMain: { handle: (c, fn) => { h[c] = fn; } }, saveDialog: async () => null, openDialog: async () => null,
    cwdStatus: () => ({ valid: false, issue: null }),
    backupDir: () => R.rosterBackupDir(home), snapshotRoster: (why) => roster.backupNow(why)
  });
  const beforePkg = build([A, B], settingsBefore, { archived: [OLD] });
  const b = await h['floor:preRestoreBackup']({}, JSON.stringify(beforePkg, null, 2));
  assert.equal(b.ok, true, b.error);
  assert.equal(path.dirname(b.path), R.rosterBackupDir(home), 'in the append-only folder the roster already uses');
  assert.match(path.basename(b.path), /^pre-restore-.*\.mdfloor\.json$/);
  // NTFS has no POSIX mode bits — a file written with mode 0600 does not come
  // back that way from fs.statSync on win32 (t-2154).
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(b.path).mode & 0o077, 0, 'written private (0600)');
  }
  assert.equal(fs.readFileSync(b.rosterCopy, 'utf8'), rosterBefore, 'and roster.json itself is copied, byte for byte');
  const again = await h['floor:preRestoreBackup']({}, JSON.stringify(beforePkg));
  assert.notEqual(again.path, b.path, 'a second backup never overwrites the first');
  assert.equal((await h['floor:preRestoreBackup']({}, JSON.stringify({ x: { password: 'p' } }))).ok, false, 'secret-shaped text is not written');

  // REPLACE with a package holding C and other settings.
  const P = build([agent('cid-3', { character: 'michael', accent: 'coral' })], { autoMode: true, maxTurns: 7, appSkin: 'office' });
  const plan = (pkg, live) => F.planFloorMerge(parse(pkg).pkg, { existingIds: live, cwdValid: () => false, engine: () => ({ state: 'installed' }), localAccountIds: new Set() });
  const toArchived = (a) => ({ ...a, archived: true, status: 'idle', ptyId: undefined });
  const cur = { archived: [OLD], restorable: [A, B] };
  const after = F.replaceRosterSlices(cur, F.applyFloorMerge(plan(P, new Set()), {}), new Set(), toArchived);
  assert.deepEqual(after.restorable.map((a) => a.id), ['cid-3']);
  assert.deepEqual(after.archived.map((a) => a.id), ['old-0', 'ana-1', 'ben-2'], 'the replaced agents are archived, not deleted');
  assert.ok(after.archived.every((a) => a.archived === true));
  assert.deepEqual(F.floorSettingsPatch(parse(P).pkg), { autoMode: true, maxTurns: 7, appSkin: 'office' });

  // RESTORE: the backup file is an ordinary package; Replace with it.
  const backupPkg = parse(fs.readFileSync(b.path, 'utf8'));
  assert.equal(backupPkg.ok, true, backupPkg.error);
  const restored = F.replaceRosterSlices(after, F.applyFloorMerge(plan(fs.readFileSync(b.path, 'utf8'), new Set()), {}), new Set(), toArchived);
  assert.deepEqual(restored.restorable.map((a) => a.id), ['ana-1', 'ben-2'], 'the old dormant floor is back');
  for (const [orig, got] of [[A, restored.restorable[0]], [B, restored.restorable[1]]])
    for (const k of ['name', 'character', 'accent', 'description', 'goal', 'note']) assert.equal(got[k], orig[k], `${orig.id}.${k}`);
  assert.deepEqual(restored.superseded, ['ana-1', 'ben-2'], 'their archived copies are superseded by the restored records');
  assert.deepEqual(restored.archived.map((a) => a.id), ['old-0', 'cid-3'], 'and what replace brought in is archived in turn — nothing lost');
  assert.deepEqual(F.floorSettingsPatch(backupPkg.pkg), settingsBefore, 'the settings come back too');
});

test('replace is wired in that order in the app: store action, section, main', () => {
  const store = read('src/renderer/src/store/store.ts');
  const action = store.slice(store.indexOf('  replaceRestorableAgents: (incoming) => {'), store.indexOf('  removeRestorableAgent: (id) =>'));
  assert.match(action, /replaceRosterSlices\(\s*\{ archived: s\.archivedAgents, restorable: s\.restorableAgents \},\s*incoming,\s*new Set\(s\.agents\.map\(\(a\) => a\.id\)\)/, 'live agents are never replaced');
  assert.match(action, /archived: true, status: 'idle' as const, ptyId: undefined/);
  assert.match(action, /persistArchived\(r\.archived\);\s*persistRestorable\(r\.restorable\);/);
  const sec = code('src/renderer/src/components/FloorBackupSection.tsx');
  assert.match(sec, /useState<'merge' \| 'replace'>\('merge'\)/, 'D2: merge is preselected');
  const cr = sec.slice(sec.indexOf('const confirmReplace'), sec.indexOf('const settingsCount'));
  before(cr, 'replaceBlockers(', 'runFloorReplace(', 'a live floor is refused before anything else');
  assert.match(cr, /runFloorReplace\(\{\s*backup: \(\) => window\.cth\.floorPreRestoreBackup\(JSON\.stringify\(before, null, 2\)\),\s*apply: async \(\) => \{[\s\S]*?updateConfig\(patch[\s\S]*?replaceRestorableAgents\(records/);
  assert.equal(sec.split('replaceRestorableAgents(').length - 1, 1, 'the only replace call is inside apply');
  assert.match(cr, /t\('floorBackup\.replaced', \{ count: records\.length, path: r\.backupPath \}\)/, 'the backup path is shown');
  assert.match(sec, /const before = await currentFloorPackage\(profiles\);/, 'the backup is the same package an export writes');
  const idx = code('src/main/index.ts');
  assert.match(idx, /backupDir: \(\) => \{ const h = readConfig\(\)\.harnessHome; return h \? rosterBackupDir\(h\) : null; \},\s*snapshotRoster: \(reason\) => roster\.backupNow\(reason\)/);
});

test('the wizard entry reuses the shared functions — and parses nothing of its own', () => {
  const sec = code('src/renderer/src/components/FloorBackupSection.tsx');
  const load = sec.slice(sec.indexOf('async function loadFloorFile'), sec.indexOf('function floorIds'));
  assert.match(load, /parseFloorPackage\(o\.text, cats\)/); assert.match(load, /planFloorMerge\(p\.pkg,/);
  const wiz = sec.slice(sec.indexOf('export function FloorWizardImport'), sec.indexOf('export function wizardFloorSettings'));
  assert.match(wiz, /await loadFloorFile\(/, 'the same loader Settings uses');
  assert.match(sec.slice(sec.indexOf('const importFloor')), /await loadFloorFile\(/, 'which Settings really does use');
  assert.match(sec, /export function wizardFloorSettings[\s\S]*?floorSettingsPatch\(v\.pkg\)/);
  assert.match(sec, /export function applyWizardFloorImport[\s\S]*?applyFloorMerge\(v\.rows, v\.remap\)[\s\S]*?importRestorableAgents\(records/);
  const w = code('src/renderer/src/components/OnboardingWizard.tsx');
  assert.match(w, /import \{ FloorWizardImport, applyWizardFloorImport, wizardFloorSettings, type WizardFloorImport \} from '\.\/FloorBackupSection';/);
  const home = w.slice(w.indexOf("{step === 'home' && ("), w.indexOf("{step === 'orchestrator' && ("));
  assert.match(home, /<FloorWizardImport value=\{floorImport\} onChange=\{onFloorImport\} \/>/, 'on the home step');
  const fin = w.slice(w.indexOf('const finish = async'), w.indexOf('return (', w.indexOf('const finish = async')));
  before(fin, 'await window.cth.updateConfig({', '...wizardFloorSettings(floorImport)', 'inside the one config write');
  before(fin, '...wizardFloorSettings(floorImport)', 'onboardingComplete: true', "the package's settings first, the wizard's answers win");
  before(fin, 'await window.cth.updateConfig(', 'applyWizardFloorImport(floorImport)', 'agents land after the home folder is written');
  assert.match(w, /setStep\(step === 'home' && typeof floorImport\?\.pkg\.settings\?\.godProvider === 'string' \? 'repos' : nextStep\(step\)\)/, 'the orchestrator step is skipped when the package names one');
  assert.doesNotMatch(w, /parseFloorPackage|planFloorMerge|JSON\.parse|findSecretShapes|floorOpenFile/, 'no parsing, planning or file reading of its own');
});

// ── D5: skin + theme in config.json ──────────────────────────────────────────

const ls = new Map([['cth.skin', 'professional']]);
globalThis.window = { localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => { ls.set(k, String(v)); } } };
globalThis.document = { documentElement: { dataset: {} } };

test('skin migration: localStorage → config ONCE, only after onboarding; config wins after; nothing removed', () => {
  const S = loadTs('src/renderer/src/design/skin.ts');
  const writes = [];
  const w = (p) => { writes.push(p); };
  assert.equal(S.appSkin(), 'professional', 'first paint still comes from localStorage');
  assert.equal(S.syncSkinWithConfig(null, w), 'none');
  assert.equal(S.syncSkinWithConfig({ onboardingComplete: false }, w), 'none', 'a first run never conjures a config.json');
  assert.equal(S.syncSkinWithConfig({ onboardingComplete: true }, w), 'migrated');
  assert.deepEqual(writes, [{ appSkin: 'professional' }]);
  assert.equal(S.syncSkinWithConfig({ onboardingComplete: true }, w), 'none', 'a stale read before the write lands does not migrate twice');
  assert.equal(S.syncSkinWithConfig({ onboardingComplete: true, appSkin: 'professional' }, w), 'none', 'nor does the echo of the write');
  assert.deepEqual(writes, [{ appSkin: 'professional' }], 'idempotent: one write, ever');
  assert.equal(ls.get('cth.skin'), 'professional', 'localStorage is kept, not removed');
  // Config says otherwise (an import, another window): adopt it, mirror it, write nothing back.
  assert.equal(S.syncSkinWithConfig({ onboardingComplete: true, appSkin: 'office' }, w), 'adopted');
  assert.equal(S.appSkin(), 'office');
  assert.equal(globalThis.document.documentElement.dataset.cthSkin, 'office');
  assert.equal(ls.get('cth.skin'), 'office');
  assert.equal(writes.length, 1);
  // The user's own switch writes both places.
  const cth = [];
  globalThis.window.cth = { updateConfig: (p) => { cth.push(p); return Promise.resolve(p); } };
  S.setAppSkin('professional');
  assert.deepEqual(cth, [{ appSkin: 'professional' }]);
  assert.equal(ls.get('cth.skin'), 'professional');
  assert.equal(S.syncSkinWithConfig({ onboardingComplete: true, appSkin: 'professional' }, w), 'none', 'its echo changes nothing');
  delete globalThis.window.cth;
});

test('theme: a default is never written; an explicit choice migrates once', () => {
  const T = loadTs('src/renderer/src/design/theme.ts');
  const writes = [];
  assert.equal(T.appTheme(), 'light');
  assert.equal(T.syncThemeWithConfig({ onboardingComplete: true }, (p) => writes.push(p)), 'none', 'no stored choice = the default, which is not written');
  assert.deepEqual(writes, []);
  assert.equal(T.syncThemeWithConfig({ onboardingComplete: true, appTheme: 'dark' }, (p) => writes.push(p)), 'adopted');
  assert.equal(T.appTheme(), 'dark');
  assert.equal(ls.get('cth.theme'), 'dark');
  assert.deepEqual(writes, []);
});

test('the app reconciles on boot AND on every config write (an import, another window)', () => {
  const app = code('src/renderer/src/App.tsx');
  assert.match(app, /setConfig\(c\);\s*syncSkinWithConfig\(c\);\s*syncThemeWithConfig\(c\);/);
  assert.match(app, /onConfigChanged\(\(c\) => \{\s*setConfig\(c\);\s*syncSkinWithConfig\(c\);\s*syncThemeWithConfig\(c\);\s*\}\)/);
  for (const f of ['src/main/config.ts', 'src/preload/index.ts', 'src/renderer/src/store/config.ts'])
    assert.match(read(f), /appSkin\?: 'office' \| 'professional';\s*appTheme\?: 'light' \| 'dark';/, f);
});
