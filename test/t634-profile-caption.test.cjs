// t-634: the disk-derived agent profile caption (fleet.json `profile`, t-620b)
// is RENDERED in the UI — on the floor agent card's idle context line, in
// italic, so a user can tell a written role apart from a derived one. The
// data flow: writeFleetSnapshot (main) → fleet.json → the new `hive:fleet`
// IPC → useHive's slow poll → store.syncProfilesFromFleet → Agent.profile →
// AgentCard's props, where captions.ts's isDerivedProfileCaption decides the
// italic. A WRITTEN role keeps its non-italic look; the profile string is
// server-generated English and passes through displayCaption untranslated.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const PROFILE = 'no written role — 312-line memory, has a worktree, last handled message 2h ago';

const { displayCaption, isDerivedProfileCaption } = loadTs('src/renderer/src/i18n/captions.ts');
const agentRole = loadTs('src/shared/agentRole.ts');
// A t function that only translates the one key this file asserts on.
const tFor = () => (k, o = {}) => (k === 'captions.freshHarness' ? 'un arnés nuevo' : String(k).replace(/\{\{(\w+)\}\}/g, (_, v) => String(o[v] ?? k)));

// ── captions.ts: the derived-profile seam ────────────────────────────────────

test('isDerivedProfileCaption: true only when the shown caption IS the profile string', () => {
  assert.equal(isDerivedProfileCaption(PROFILE, PROFILE), true);
  assert.equal(isDerivedProfileCaption('growth hacker', PROFILE), false, 'a written role is not the profile');
  assert.equal(isDerivedProfileCaption(PROFILE, undefined), false);
  assert.equal(isDerivedProfileCaption('', PROFILE), false, 'nothing shown — nothing derived');
  assert.equal(isDerivedProfileCaption(undefined, PROFILE), false);
});

test('the profile string is server-generated English: displayCaption passes it through untranslated', () => {
  assert.equal(displayCaption(PROFILE, tFor()), PROFILE);
  // and the transient placeholder still translates (the t-590 seam is untouched)
  assert.equal(displayCaption('a fresh harness', tFor()), 'un arnés nuevo');
});

// ── the data-flow seam (main → IPC → preload → poll → store → card) ─────────

test('main serves the snapshot profiles over a read-only hive:fleet IPC', () => {
  const idx = read('src/main/index.ts');
  assert.match(idx, /ipcMain\.handle\('hive:fleet',/);
  assert.match(idx, /readFileSync\(join\(root, 'fleet\.json'\), 'utf8'\)/, 'the handler reads the live snapshot t-620b writes');
  assert.match(idx, /typeof a\.profile === 'string'/, 'only rows carrying a profile are served');
  const block = idx.slice(idx.indexOf("ipcMain.handle('hive:fleet'"), idx.indexOf("ipcMain.handle('hive:renameAgent'"));
  assert.match(block, /catch \{\s*\n\s*return \[\];/, 'never throws — the file may not exist before the first snapshot write');
});

test('preload exposes hiveFleet invoking hive:fleet', () => {
  const pre = read('src/preload/index.ts');
  assert.match(pre, /hiveFleet: \(\): Promise<Array<\{ id: string; profile\?: string \}>>/);
  assert.match(pre, /ipcRenderer\.invoke\('hive:fleet'\)/);
});

test('useHive polls hiveFleet on a slow cadence and folds rows into the store', () => {
  const hive = read('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /window\.cth\.hiveFleet\?\.\(\)/, 'optional-chained: a main without the IPC is not an error');
  assert.match(hive, /useStore\.getState\(\)\.syncProfilesFromFleet\(rows\)/);
  assert.match(hive, /setInterval\(sync, 60_000\)/);
});

test('AgentStrip threads description + profile onto the card', () => {
  const strip = read('src/renderer/src/components/AgentStrip.tsx');
  assert.match(strip, /description=\{a\.description\}/);
  assert.match(strip, /profile=\{a\.profile\}/);
});

test('the store carries profile on Agent, never persisted', () => {
  const store = read('src/renderer/src/store/store.ts');
  assert.match(store, /profile\?: string;/, 'the renderer-side agent type has the field');
  assert.match(store, /type PersistedAgent = Omit<Agent, 'profile' \|/, 'a live field, never persisted');
  assert.match(store, /void profile;/, 'slimAgents strips it before localStorage');
});

// ── the store action, on the REAL store ─────────────────────────────────────

const { useStore } = loadTs('src/renderer/src/store/store.ts');

test('syncProfilesFromFleet folds profiles onto live agents, clears stale ones, and no-ops when unchanged', () => {
  useStore.setState({
    agents: [
      { id: 'w1', description: '' },
      { id: 'w2', description: 'growth hacker' }
    ]
  });
  useStore.getState().syncProfilesFromFleet([{ id: 'w1', profile: PROFILE }]);
  let agents = useStore.getState().agents;
  assert.equal(agents.find((a) => a.id === 'w1').profile, PROFILE, 'the roleless agent gets its derived caption');
  assert.equal(agents.find((a) => a.id === 'w2').profile, undefined, 'a written-role agent carries no profile');

  // The agent got a written role → it leaves the fleet rows → its profile clears.
  useStore.getState().syncProfilesFromFleet([]);
  agents = useStore.getState().agents;
  assert.equal(agents.find((a) => a.id === 'w1').profile, undefined, 'absent from the rows ⇒ profile cleared');

  // A repeat sync with nothing new must not mint a new agents array (no re-render churn).
  const before = useStore.getState().agents;
  useStore.getState().syncProfilesFromFleet([]);
  assert.equal(useStore.getState().agents, before);
});

// ── AgentCard itself: derived profile italic, written role not ──────────────

const CARD = path.join(ROOT, 'src/renderer/src/components/AgentCard.tsx');
const nothing = () => null;
const passthrough = (tag) => (props) => React.createElement(tag, { title: props.title }, props.children ?? null);
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: tFor() }) },
  './PixelPanel': { PixelPanel: passthrough('div') },
  './PixelBadge': { PixelBadge: (p) => React.createElement('span', { 'data-badge': p.status }) },
  './terminalPool': { useHasTerminalDraft: () => false },
  './SpritePortrait': { SpritePortrait: nothing },
  './RealtimeMichaelToggle': { RealtimeMichaelToggle: nothing },
  '@/realtime/CostHud': { CostHud: nothing },
  './AgentNameEditor': { AgentNameEditor: nothing },
  '@/design/skin': { useAppSkin: () => 'office' }
};
function loadCard() {
  const out = ts.transpileModule(read('src/renderer/src/components/AgentCard.tsx'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: CARD
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out)(mod, mod.exports, (r) => {
    if (r === '@/i18n/captions') return { displayCaption, isDerivedProfileCaption };
    if (r === '@shared/agentRole') return agentRole;
    if (STUBS[r]) return STUBS[r];
    if (r === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (r === 'react') return React;
    throw new Error(`unstubbed import ${r}`);
  });
  return mod.exports.AgentCard;
}
const AgentCard = loadCard();
const BASE = {
  name: 'Pam', character: 'pam', accent: 'mint', status: 'idle',
  project: 'hive', progress: 0
};
const cardHtml = (props) => renderToStaticMarkup(React.createElement(AgentCard, { ...BASE, ...props }));
// The card's only italic text without a note comes from the derived-profile span.
const ITALIC_SPAN = /<span style="font-style:italic">/;

test('AgentCard: an idle agent with no written role shows the profile in italic', () => {
  const html = cardHtml({ description: '', profile: PROFILE });
  assert.match(html, new RegExp(`<span style="font-style:italic">${PROFILE.replace(/[—,]/g, (c) => `\\${c}`)}</span>`),
    'the derived caption is the italic span on the context line');
});

test('AgentCard: an idle agent with a written role keeps the non-italic look', () => {
  const html = cardHtml({ description: 'growth hacker', profile: PROFILE });
  assert.ok(html.includes('growth hacker'), 'the written role is the idle caption');
  assert.doesNotMatch(html, ITALIC_SPAN, 'a written role never renders italic');
  assert.ok(!html.includes(PROFILE), 'the derived caption stays out of the way');
});

test('AgentCard: the transient placeholder is not a written role — the profile still shows, italic', () => {
  const html = cardHtml({ description: 'a fresh harness', profile: PROFILE });
  assert.match(html, ITALIC_SPAN);
  assert.ok(!html.includes('a fresh harness'), 'the placeholder never renders as the role');
});

test('AgentCard: no role and no profile falls back to the repo, exactly as before t-634', () => {
  const html = cardHtml({ description: '' });
  assert.ok(html.includes('hive'), 'the project basename is the idle caption');
  assert.doesNotMatch(html, ITALIC_SPAN);
});

test('AgentCard: while working the line shows the action, never the profile', () => {
  const html = cardHtml({ description: '', profile: PROFILE, status: 'working', action: 'edit App.tsx' });
  assert.ok(html.includes('edit App.tsx'));
  assert.doesNotMatch(html, ITALIC_SPAN);
  assert.ok(!html.includes(PROFILE));
});
