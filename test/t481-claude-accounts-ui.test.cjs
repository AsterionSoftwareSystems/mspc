'use strict';

/**
 * t-481 — the multi-account UI on top of Stanley's t-480 backend (design t-478
 * by Jim; scope confirmed by god: Settings list+add+login+login-state, the
 * Add/Edit account picker, and the card badge all ship together, not split
 * into a later stage).
 *
 * Source-text-regex tests, not module loading: AddAgentModal/EditAgentModal/
 * SettingsModal transitively pull in pixi.js (via scene/office imports
 * elsewhere in the render tree) which throws ERR_REQUIRE_ESM under plain
 * `node --test` — the same pre-existing harness gap every other test on these
 * files works around the same way (see test/settings-one-save.test.cjs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const ADD = 'src/renderer/src/components/AddAgentModal.tsx';
const EDIT = 'src/renderer/src/components/EditAgentModal.tsx';
const CARD = 'src/renderer/src/components/AgentCard.tsx';
const STRIP = 'src/renderer/src/components/AgentStrip.tsx';
const SETTINGS_CMP = 'src/renderer/src/components/ClaudeAccountsSettings.tsx';
const SETTINGS_MODAL = 'src/renderer/src/components/SettingsModal.tsx';

// ── AddAgentModal: the picker exists, claude-only, disabled with one account ──

test('AddAgentModal: the account picker is gated on isClaudeProvider(provider)', () => {
  const src = read(ADD);
  const i = src.indexOf("t-480) — claude-only");
  assert.ok(i >= 0, 'the account picker block must exist with its own comment');
  const block = src.slice(i, src.indexOf('</Row>', i));
  assert.match(block, /isClaudeProvider\(provider\)/);
  assert.match(block, /tr\('addAgent\.account'\)/);
});

test('AddAgentModal: a single (zero-profile) account list disables the chips', () => {
  const src = read(ADD);
  const i = src.indexOf("t-480) — claude-only");
  const block = src.slice(i, src.indexOf('</Row>', i));
  assert.match(block, /disabled=\{claudeProfiles\.length === 0\}/,
    'with no registered profiles there is nothing to pick between — the row must render disabled, not hidden');
});

test('control: the picker really does check claudeProfiles.length, not some other always-false/always-true guard', () => {
  const src = read(ADD);
  const i = src.indexOf("t-480) — claude-only");
  const block = src.slice(i, src.indexOf('</Row>', i));
  // Non-vacuous: claudeProfiles must be DERIVED from config, not a stray local.
  assert.match(src.slice(0, i), /const claudeProfiles = config\.claudeProfiles \?\? \[\];/);
});

// ── AddAgentModal: pickModel/pickProvider never touch the account state ──────
// (the regression this card exists to prevent: t-478 §1.3.1, the model/provider
// picker silently rebuilding `command` used to drop a hand-typed account.)

test('AddAgentModal: pickModel does not call setAccount — the account survives a model change', () => {
  const src = read(ADD);
  const i = src.indexOf('const pickModel = (id?: string) => {');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('};', i));
  assert.doesNotMatch(body, /setAccount/, 'pickModel must leave `account` state alone — only setModel/setCommand');
  assert.match(body, /setModel\(id\)/);
});

test('AddAgentModal: pickProvider does not call setAccount — the account survives a provider change', () => {
  const src = read(ADD);
  const i = src.indexOf('const pickProvider = (id: AgentProvider) => {');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('\n  };', i));
  assert.doesNotMatch(body, /setAccount/, 'pickProvider must leave `account` state alone');
});

test('control: pickModel/pickProvider bodies are non-empty and really do exist (the assertions above are not vacuous)', () => {
  const src = read(ADD);
  const m = src.match(/const pickModel = \(id\?: string\) => \{([\s\S]*?)\n  \};/);
  assert.ok(m && m[1].trim().length > 20);
  const p = src.match(/const pickProvider = \(id: AgentProvider\) => \{([\s\S]*?)\n  \};/);
  assert.ok(p && p[1].trim().length > 20);
});

test('AddAgentModal: the account travels to spawnPty and the new Agent record', () => {
  const src = read(ADD);
  assert.match(src, /account: account \?\? null,/, 'spawnPty must receive the picked account (null = explicit default)');
  assert.match(src, /account: spawnRes\.account \?\? account,/, "the persisted agent must prefer main's resolved account (claude-alt migration) over the raw pick");
});

// ── EditAgentModal: the picker exists, and save() warns before an account change ──

test('EditAgentModal: the account picker exists, claude-only, mirrors Add\'s shape', () => {
  const src = read(EDIT);
  assert.match(src, /isClaudeProvider\(provider\) &&/);
  assert.match(src, /t\('addAgent\.account'\)/, 'reuses the SAME shared label as Add, not a separate editAgent.account key');
});

test('EditAgentModal: save() warns via accountChangeStartsNewSession before persisting an account change', () => {
  const src = read(EDIT);
  const i = src.indexOf('const save = () => {');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('\n  };', i));
  assert.match(body, /accountChangeStartsNewSession\(config, agent\.account, account\)/);
  assert.match(body, /window\.confirm\(t\('editAgent\.confirmAccountChange'/);
  assert.match(body, /if \(!window\.confirm\(t\('editAgent\.confirmAccountChange'[\s\S]*?\)\)\) return;/,
    'cancelling the confirm must abort save() before updateAgent runs');
});

test('control: the confirm guard runs BEFORE updateAgent, not after (order matters — a fired update can\'t be un-fired)', () => {
  const src = read(EDIT);
  const i = src.indexOf('const save = () => {');
  const body = src.slice(i, src.indexOf('\n  };', i));
  const confirmAt = body.indexOf('accountChangeStartsNewSession');
  const updateAt = body.indexOf('updateAgent(agent.id');
  assert.ok(confirmAt >= 0 && updateAt >= 0 && confirmAt < updateAt);
});

test('EditAgentModal: account is persisted in updateAgent', () => {
  const src = read(EDIT);
  const i = src.indexOf('updateAgent(agent.id, {');
  const block = src.slice(i, src.indexOf('});', i));
  assert.match(block, /^\s*account,\s*$/m);
});

test('EditAgentModal: account state resyncs when the selected agent changes', () => {
  const src = read(EDIT);
  const i = src.indexOf('}, [agent.id]);');
  assert.ok(i >= 0);
  const before = src.slice(Math.max(0, i - 400), i);
  assert.match(before, /setAccount\(agent\.account\)/);
});

// ── The card badge: subtle, only for a non-default account ─────────────────

test('AgentCard: accountLabel rides the existing context line, not a new row', () => {
  const src = read(CARD);
  assert.match(src, /const infoLine = .*accountLabel.*` · \$\{accountLabel\}`/);
});

test('AgentStrip: the label comes from the shared agentAccountLabel helper, not a re-inlined lookup', () => {
  const src = read(STRIP);
  // t-590 S16: the shared lookup, wrapped at the renderer so a default label speaks the UI language
  assert.match(src, /import \{ shownAgentAccountLabel \} from '@\/i18n\/shownAccountLabel';/);
  assert.match(src, /accountLabel=\{shownAgentAccountLabel\(a, config, t\)\}/);
});

// ── t-481 follow-up (god, 2026-09-11T19-22Z): the same subtle label on focus
//    mode's roster (FullscreenTerminal's SidebarRow, a SEPARATE component from
//    AgentCard) — reusing the SAME helper, per "extract it if duplicated". ──

const FST = 'src/renderer/src/components/FullscreenTerminal.tsx';

test('FullscreenTerminal: SidebarRow also uses the shared agentAccountLabel helper', () => {
  const src = read(FST);
  // t-590 S16: the shared lookup, wrapped at the renderer so a default label speaks the UI language
  assert.match(src, /import \{ shownAgentAccountLabel \} from '@\/i18n\/shownAccountLabel';/);
  const calls = src.match(/accountLabel=\{shownAgentAccountLabel\(a, config, t\)\}/g) ?? [];
  assert.equal(calls.length, 2, 'both SidebarRow call sites (gods + repo groups) must pass it');
});

test('SidebarRow: accountLabel rides the existing model·project line, no new row', () => {
  const src = read(FST);
  const i = src.indexOf('function SidebarRow({');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('\nfunction ', i + 1));
  assert.match(body, /accountLabel\?: string;/, 'the prop must exist on SidebarRow');
  assert.match(body, /\{basename\(agent\.worktreePath \|\| agent\.cwd\) \|\| agent\.project\}\{accountLabel \? ` · \$\{accountLabel\}` : ''\}/,
    'appended to the SAME span as the project text, not a sibling element');
});

test('control: accountLabel is genuinely absent from SidebarRow before this follow-up would have been a no-op check — the prop and its render are BOTH present, not just one', () => {
  const src = read(FST);
  const hasProp = /accountLabel\?: string;/.test(src);
  const hasRender = /agent\.project\}\{accountLabel \? ` · \$\{accountLabel\}` : ''\}/.test(src);
  assert.ok(hasProp && hasRender);
});

// ── the shared helper itself: undefined on every "nothing to show" case ────

test('shared/claudeProfiles.ts: agentAccountLabel exists and is used by BOTH callers (no more duplicated lookup)', () => {
  const src = read('src/shared/claudeProfiles.ts');
  const i = src.indexOf('export function agentAccountLabel(');
  assert.ok(i >= 0);
  const body = src.slice(i, src.indexOf('\n}', i));
  assert.match(body, /if \(!agent\.account \|\| !cfg\) return undefined;/,
    'must short-circuit to undefined for an unset account or a missing config — never throw, never a stray label');
  assert.match(body, /profileById\(cfg, agent\.account\)\?\.label/);
});

// ── Settings: the section is registered, and the component covers list+add+login+state ──

test('SettingsModal: Accounts is a registered nav section, wired to AccountsSettings (t-484 rename — ClaudeAccountsSettings now mounts inside it, see t481-and-484-accounts-ui.test.cjs)', () => {
  const src = read(SETTINGS_MODAL);
  assert.match(src, /'Accounts'/);
  assert.match(src, /import \{ AccountsSettings \} from '\.\/AccountsSettings';/);
  assert.match(src, /activeSection === 'Accounts' && <AccountsSettings config=\{config\} \/>/);
  assert.doesNotMatch(src, /'Claude Accounts'/, 'the old Claude-only nav label must be gone, not just superseded');
});

test('ClaudeAccountsSettings: lists profiles with login state, and can add + start login', () => {
  const src = read(SETTINGS_CMP);
  assert.match(src, /window\.cth\.claudeProfilesList\(\)/);
  assert.match(src, /window\.cth\.claudeProfilesAdd\(\{\}\)/);
  assert.match(src, /window\.cth\.claudeProfilesLogin\(id\)/);
  assert.match(src, /loginBadgeStyle/, 'each row must render a login-state badge, not just a name');
});

test('ClaudeAccountsSettings: addAccount starts login on the NEWLY created profile, not the old list', () => {
  const src = read(SETTINGS_CMP);
  const i = src.indexOf('const addAccount = async () => {');
  const body = src.slice(i, src.indexOf('\n  };', i));
  // t-590 S14: the label is the add response's own, worded in the UI language (shownAccountLabel, S16)
  assert.match(body, /startLogin\(res\.profile\.id, shownAccountLabel\(res\.profile, t\)\)/,
    "must use res.profile (the add response), not something stale from before the add");
});

test('ClaudeAccountsSettings: the ephemeral login PTY is torn down (killPty + disposeTerminal), never left running', () => {
  const src = read(SETTINGS_CMP);
  const closeIdx = src.indexOf('const closeLogin = async () => {');
  const closeBody = src.slice(closeIdx, src.indexOf('\n  };', closeIdx));
  assert.match(closeBody, /window\.cth\.killPty\(loginFor\.ptyId\)/);
  assert.match(closeBody, /disposeTerminal\(loginFor\.ptyId\)/);
});

test('ClaudeAccountsSettings: offers to register ~/.claude-alt only when legacy is unregistered', () => {
  const src = read(SETTINGS_CMP);
  assert.match(src, /listing\.legacy && !listing\.legacy\.registered/);
  assert.match(src, /window\.cth\.claudeProfilesRegisterLegacy\(\)/);
});

// ── Renderer-side HarnessConfig mirror carries the new fields (or nothing above typechecks) ──

test('renderer store/config.ts HarnessConfig mirrors claudeProfiles + defaultClaudeProfileId', () => {
  const src = read('src/renderer/src/store/config.ts');
  assert.match(src, /claudeProfiles\?: ClaudeProfile\[\];/);
  assert.match(src, /defaultClaudeProfileId\?: string;/);
});
