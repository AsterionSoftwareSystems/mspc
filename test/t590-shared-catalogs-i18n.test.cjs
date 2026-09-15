// t-590 slice 8: the shared catalogs speak the UI language — weekly schedules, the
// trigger-mode gate and the clone-node blurb, onboarding's engine badges and dead-end
// message, the setup panel's tool lines, the MCP descriptions, the integration
// templates' secret label/help, and main's no-terminal refusal.
//
// Kept English on purpose: setupPrompt + install commands (written for the model or
// pasted into a shell), DEFAULT_WEBHOOK_SCHEMA, DEFAULT_COMPACTION_FOCUS, validators'
// errors, and product names (catalog and template labels).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
const leaves = (node, prefix) => (typeof node === 'string' ? [prefix]
  : Object.entries(node).flatMap(([k, v]) => leaves(v, `${prefix}.${k}`)));
const C = 'src/renderer/src/components/';
const FILES = ['triggers/ui.tsx', 'triggers/SchedulesSection.tsx', 'triggers/AutomationsScreen.tsx', 'triggers/WebhooksSection.tsx',
  'triggers/OrgSection.tsx', 'SettingsModal.tsx', 'OnboardingWizard.tsx', 'SetupPanel.tsx', 'McpDefaultsSettings.tsx',
  'IntegrationsRegistry.tsx'].map((f) => C + f).concat(['src/main/index.ts', 'src/shared/weeklySchedule.ts',
  'src/shared/triggers.ts', 'src/shared/engineAvailability.ts', 'src/shared/terminalLauncher.ts']);
const SECTIONS = ['weekly', 'triggerModes', 'engineStatus', 'setupTools', 'mcpDescriptions', 'integrationTemplates'];
const MAIN_KEYS = ['noTerminalWinTried', 'noTerminalWinNone', 'noTerminalTried', 'noTerminalNone', 'noTerminalUnsupported',
  'palaceInitialised', 'palaceNotBuilt'].map((k) => `mainUi.${k}`);
const NEW_KEYS = SECTIONS.flatMap((s) => leaves(LOC('en')[s], s)).concat(MAIN_KEYS, ['orgSection.cloneNodeBlurb']);
// A tiny i18next: the same {{var}} substitution, for behaviour checks without a DOM.
const tFor = (c) => { const tree = LOC(c); return (k, v = {}) => get(tree, k).replace(/\{\{(\w+)\}\}/g, (_, n) => v[n]); };

test('every new key exists in all four locales with the same {{vars}}, and none names the orchestrator', () => {
  // t-590 S11: +1 — integrationTemplates.customRest.label (the generic template's name is a key now).
  // t-615b: -2 — mcpDescriptions.db / emailCalendar went with the removed catalog entries.
  assert.equal(NEW_KEYS.length, 75);
  const locales = CODES.map((c) => [c, LOC(c)]);
  const bad = [];
  for (const k of NEW_KEYS) {
    const en = get(locales[0][1], k);
    for (const [c, tree] of locales) {
      const v = get(tree, k);
      if (typeof v !== 'string' || v === '') bad.push(`${c}: ${k} missing`);
      else if (vars(v) !== vars(en)) bad.push(`${c}: ${k} vars [${vars(v)}] ≠ en [${vars(en)}]`);
      else if (/Michael/i.test(v)) bad.push(`${c}: ${k} hardcodes Michael`);
    }
  }
  assert.deepEqual(bad, []);
  for (const c of CODES) assert.match(LOC(c).engineStatus.notInstallable, /\{\{godName\}\}/, `${c}: the dead end names god by variable`);
});

test('every key the code reaches — static t() calls, and the keys shared hands out — resolves in every locale', () => {
  const used = new Set();
  for (const f of FILES) {
    for (const m of read(f).matchAll(/\b(?:t|tr|mainT)\('((?:weekly|triggerModes|engineStatus|setupTools|mcpDescriptions|integrationTemplates|mainUi|orgSection)\.[\w.]+)'/g)) used.add(m[1]);
  }
  const { WEEKDAY_KEYS } = loadTs('src/shared/weeklySchedule.ts');
  for (const d of WEEKDAY_KEYS) used.add(`weekly.days.${d}`).add(`weekly.initials.${d}`);
  for (const m of loadTs('src/shared/triggers.ts').TRIGGER_MODES) used.add(m.labelKey).add(m.blurbKey);
  const { engineAvailabilityBadgeKey } = loadTs('src/shared/engineAvailability.ts');
  for (const state of ['installed', 'installs-on-first-run', 'not-installable']) used.add(engineAvailabilityBadgeKey({ state }));
  // Every catalog entry the UI lists has its own key: a new MCP server or template shows up here, not as English.
  const mcpSrc = read(C + 'McpDefaultsSettings.tsx');
  for (const { id } of loadTs('src/shared/mcpCatalog.ts').MCP_CATALOG) {
    const m = mcpSrc.match(new RegExp(`'?${id}'?: '(mcpDescriptions\\.\\w+)'`));
    assert.ok(m, `McpDefaultsSettings has no description key for ${id}`); used.add(m[1]);
  }
  const reg = read(C + 'IntegrationsRegistry.tsx');
  const regSrc = reg.slice(reg.indexOf('const TEMPLATE_KEYS'), reg.indexOf('};', reg.indexOf('const TEMPLATE_KEYS')));
  for (const { idSuggestion } of loadTs('src/shared/integrations.ts').INTEGRATION_TEMPLATES) {
    const m = regSrc.match(new RegExp(`'?${idSuggestion}'?: '(\\w+)'`));
    assert.ok(m, `IntegrationsRegistry has no key for template ${idSuggestion}`);
    used.add(`integrationTemplates.${m[1]}.secretLabel`).add(`integrationTemplates.${m[1]}.secretHelp`);
  }
  const missing = [];
  for (const k of used) for (const c of CODES) if (typeof get(LOC(c), k) !== 'string') missing.push(`${c}: ${k}`);
  assert.deepEqual(missing, []);
  assert.ok(used.size >= 60, `expected the slice's keys, found ${used.size}`);
});

test('the English literals are gone from the shared modules and the display sites', () => {
  const GONE = {
    'src/shared/weeklySchedule.ts': ["'no days picked'", 'every day at ${at}', 'weekdays at ${at}', 'weekends at ${at}', "'Sun', 'Mon'", "'S', 'M', 'T'"],
    'src/shared/triggers.ts': ["label: 'strict'", "'allow all'", "'communication only'", 'Ask me before anything reaches the hive.',
      'Chatter flows; directives need my approval.', 'Set an organisation key', 'CLONE_NODE_BLURB ='],
    'src/shared/engineAvailability.ts': ["'INSTALLED'", "'INSTALLS ON FIRST RUN'", "'NOT INSTALLED'", 'so Michael could not start', 'Or pick Claude Code'],
    'src/shared/terminalLauncher.ts': ['no terminal could be started', 'Set $TERMINAL to the one you use', 'is not wired up on'],
    'src/main/index.ts': ["'palace initialised'", "'installed — palace not built yet'"],
    [C + 'triggers/ui.tsx']: ['{m.label}', '{current.blurb}', 'WEEKDAY_LABELS', 'WEEKDAY_INITIALS'],
    [C + 'SettingsModal.tsx']: ['value={m.value}>{m.label}</option>', '?.blurb', 'CLONE_NODE_BLURB'],
    [C + 'triggers/WebhooksSection.tsx']: ['?.label ?? hook.mode'],
    [C + 'triggers/AutomationsScreen.tsx']: ['?.label ?? mode', 'formatWeekly(weekly)'],
    [C + 'triggers/OrgSection.tsx']: ['CLONE_NODE_BLURB'],
    [C + 'triggers/SchedulesSection.tsx']: ['formatWeekly(storedWeekly)'],
    [C + 'OnboardingWizard.tsx']: ['{badge}', 'engineAvailabilityMessage('],
    [C + 'SetupPanel.tsx']: ['{tool.why}', '<span>{tool.note}</span>'],
    [C + 'McpDefaultsSettings.tsx']: ['>\n                        {entry.description}\n'],
    [C + 'IntegrationsRegistry.tsx']: ["|| 'Secret'", "'My API'", '`e.g. ', '{tpl.secretHelp}', '{t.secretHelp'],
  };
  for (const [f, list] of Object.entries(GONE)) {
    const src = read(f);
    for (const s of list) assert.ok(!src.includes(s), `${f} still has ${JSON.stringify(s)}`);
  }
  // …and what stays English stays: the model's setup prompt, the catalog's own notes, the product labels.
  const cat = read('src/shared/toolCatalog.ts');
  assert.ok(cat.includes("note: 'Needs uv first.'") && cat.includes('Set up my missing local tooling.'));
  assert.ok(read('src/shared/triggers.ts').includes('Keep the current task, recent decisions'), 'DEFAULT_COMPACTION_FOCUS');
  assert.ok(read('src/shared/mcpCatalog.ts').includes("label: 'Sequential Thinking'"));
});

test('es-AR reads Spanish for every new key (punctuation and a shared initial excepted)', () => {
  const en = LOC('en'), es = LOC('es-AR');
  const SAME = new Set(['weekly.listSep', 'weekly.initials.sat']);
  const same = NEW_KEYS.filter((k) => !SAME.has(k) && get(es, k) === get(en, k));
  assert.deepEqual(same, []);
  assert.ok(es.engineStatus.notInstallable.includes(es.onboarding.engineCheck.checkAgain), 'the dead end quotes the real button');
  assert.ok(es.onboarding.orchestrator.cliAgent.includes(es.engineStatus.installed)
    && es.onboarding.orchestrator.cliAgent.includes(es.engineStatus.installsOnFirstRun), 'the intro names the badges as they read');
  for (const c of ['ar', 'zh-CN']) {
    const l = LOC(c);
    assert.ok(!l.onboarding.orchestrator.cliAgent.includes('INSTALLED'), `${c}: the intro no longer quotes the English badge`);
    assert.ok(l.onboarding.orchestrator.cliAgent.includes(l.engineStatus.installsOnFirstRun), `${c}: …it quotes the translated one`);
  }
});

test('vendor paths, URLs, header formats and shell names survive in every translation', () => {
  const en = LOC('en');
  const KEEP = [['integrationTemplates.github.secretHelp', 'github.com/settings/tokens'], ['integrationTemplates.jira.secretHelp', 'base64("<email>:<api-token>")'],
    ['integrationTemplates.notion.secretHelp', '"Notion-Version: 2022-06-28"'], ['integrationTemplates.stripe.secretHelp', 'sk_live_/sk_test_'],
    ['integrationTemplates.linear.secretHelp', 'Linear → Settings → Security & access → Personal API keys'],
    ['integrationTemplates.sentry.secretHelp', '/organizations/<org>/issues/'], ['mainUi.noTerminalTried', '$TERMINAL'],
    ['mainUi.noTerminalTried', 'x-terminal-emulator'], ['mainUi.noTerminalWinTried', 'cmd.exe'], ['mainUi.noTerminalWinTried', 'PATH']];
  for (const [k, s] of KEEP) {
    assert.ok(get(en, k).includes(s), `en ${k} lacks ${s}`);
    for (const c of CODES) assert.ok(get(LOC(c), k).includes(s), `${c} ${k} lost ${s}`);
  }
});

test('behaviour: formatWeekly and the no-terminal refusal answer in es-AR', () => {
  const { formatWeekly } = loadTs('src/shared/weeklySchedule.ts');
  const t = tFor('es-AR');
  assert.equal(formatWeekly({ days: [1, 4], minute: 870 }, t), 'Lun, Jue a las 14:30');
  assert.equal(formatWeekly({ days: [0, 1, 2, 3, 4, 5, 6], minute: 540 }, t), 'todos los días a las 09:00');
  assert.equal(formatWeekly({ days: [1, 2, 3, 4, 5], minute: 540 }, t), 'días hábiles a las 09:00');
  assert.equal(formatWeekly({ days: [], minute: 0 }, t), 'ningún día elegido');
  assert.equal(formatWeekly({ days: [2, 3], minute: 60 }, tFor('zh-CN')), '周二、周三 01:00');
  assert.equal(formatWeekly({ days: [1, 4], minute: 870 }, tFor('en')), 'Mon, Thu at 14:30', 'English is unchanged');

  const { noTerminalMessage } = loadTs('src/shared/terminalLauncher.ts');
  const i18n = loadTs('src/main/i18n.ts');
  try {
    i18n.setMainLanguage('es-AR');
    const msg = noTerminalMessage('linux', ['konsole', 'xterm'], i18n.mainT);
    assert.equal(msg, LOC('es-AR').mainUi.noTerminalTried.replace('{{tried}}', 'konsole, xterm'));
    assert.match(msg, /^no se pudo abrir/);
    assert.match(noTerminalMessage('freebsd', [], i18n.mainT), /freebsd/);
  } finally {
    i18n.setMainLanguage('en');
  }
  assert.match(read('src/main/index.ts'), /noTerminalMessage\(process\.platform, tried, mainT\)/);
});

test('the wizard shows the badge by key and the dead end with godName passed in', () => {
  const src = read(C + 'OnboardingWizard.tsx');
  assert.ok(src.includes('}}>{t(badgeKey)}</span>'));
  assert.match(src, /\{engineBlocked && \([\s\S]{0,400}t\('engineStatus\.notInstallable', \{ name: engineName\(providerPreset\(godProvider\), t\), godName \}\)/);
});
