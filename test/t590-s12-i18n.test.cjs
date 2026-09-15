// t-590 slice 12: the last visible English outside S11's files (floor package, hire, integrations).
//
//   Renderer  AddAgentModal's template descriptions (seeded in the UI language), the agent panel's edit
//             control and open-terminal fallback, the Command Center's restart/resume errors, the engine
//             switch caption, the issues errors and the model list's "default", the integrations auth
//             picker, the commit tooltip's "ago", the memory graph's two pseudo nodes, the weekly
//             interval, the voice recorder's errors, the blocked banner's reason/buttons, the image
//             preview's "no file".
//   Shared    no i18next (S8's rule): the engine presets carry a `labelKey` (Qwen's note, "Custom"),
//             the MCP / setup-panel labels are looked up by id at the display site, the next Claude
//             account hands out its NUMBER and main words the label (mainUi.accountN), the puck's OS
//             window title is set in main from the puck's own word (stapler.face).
//
// Kept English on purpose (Oscar's calls): the template GOALS and every dispatch seed (agent prompts),
// toolCatalog's setupPrompt, the webhook default-schema descriptions (an API contract), the registry
// mock client's errors (browser preview only), OfficeFloor's 'failed to load' (S10).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const i18next = require('i18next');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
const C = 'src/renderer/src/components/';
const R = 'src/renderer/src/';

// file → the keys it must name (each one must exist in all four locales).
const USES = {
  [C + 'AddAgentModal.tsx']: ['repoJanitor', 'docsWriter', 'bugTriager', 'researchAssistant', 'releaseManager']
    .map((k) => `addAgent.templatesHint.${k}.description`),
  [C + 'AgentDetailPanel.tsx']: ['agentDetail.editTip', 'agentDetail.editAria', 'agentDetail.edit', 'agentDetail.unknownError'],
  [C + 'CommandCenterPanel.tsx']: ['commandCenter.resumeOtherProvider', 'commandCenter.noSessionId', 'commandCenter.transcriptNotFound',
    'commandCenter.couldNotStop', 'commandCenter.resumeRefused', 'commandCenter.switchingTo', 'commandCenter.fetchIssuesFailed',
    'commandCenter.harnessDefault', 'commandCenter.restartFailed', 'commandCenter.noRepoSelected'],
  [C + 'IntegrationsRegistry.tsx']: ['integrations.authNone', 'integrations.authBearer', 'integrations.authHeader'],
  [C + 'git/CommitGraph.tsx']: ['gitPanes.commitAgo'],
  [C + 'MemoryGraphPanel.tsx']: ['memoryGraph.humanLabel', 'memoryGraph.broadcastLabel'],
  [C + 'triggers/ui.tsx']: ['triggersUi.weekly'],
  [R + 'freeflow/recorder.ts']: ['queueComposer.voiceNoAgent', 'queueComposer.voiceNoMic', 'queueComposer.voiceMicDenied',
    'queueComposer.voiceMicFailed', 'queueComposer.voiceUnsupported', 'queueComposer.voiceNothing', 'queueComposer.voiceTranscribeFailed'],
  [R + 'hooks/usePtyParser.ts']: ['blockedBanner.waitingSummary', 'blockedBanner.waitingDetail', 'blockedBanner.approve', 'blockedBanner.deny'],
  [R + 'hooks/useWorkspaceImage.ts']: ['imagePreview.noFile'],
  // t-615b: labelDb / labelEmailCalendar went with the removed db / email-calendar catalog entries.
  [C + 'McpDefaultsSettings.tsx']: ['mcpDefaults.labelWebSearch'],
  [C + 'SetupPanel.tsx']: ['setupPanel.mempalaceLabel'],
  'src/shared/agentProvider.ts': ['addAgent.engineLabels.qwen', 'addAgent.engineLabels.custom'],
  'src/main/claudeProfiles.ts': ['mainUi.accountN'],
  'src/main/stapler.ts': ['stapler.face']
};
const REUSED = ['commandCenter.restartFailed', 'commandCenter.noRepoSelected', 'stapler.face'];
const NEW_KEYS = [...new Set(Object.values(USES).flat())].filter((k) => !REUSED.includes(k));

// The renderer's i18next on the real locale files (Node 22's navigator.language is es-AR as well).
const i18n = i18next.createInstance();
i18n.init({
  lng: 'es-AR', fallbackLng: false, initImmediate: false,
  resources: Object.fromEntries(CODES.map((c) => [c, { translation: LOC(c) }]))
});

test('every key a touched file names exists in all four locales with the same {{vars}}, and none names the orchestrator', () => {
  assert.equal(NEW_KEYS.length, 41);   // t-615b: 43 - labelDb - labelEmailCalendar
  const bad = [];
  for (const [file, keys] of Object.entries(USES)) {
    const src = read(file);
    for (const k of keys) {
      if (!src.includes(`'${k}'`)) bad.push(`${file} does not name ${k}`);
      const en = get(LOC('en'), k);
      for (const c of CODES) {
        const v = get(LOC(c), k);
        if (typeof v !== 'string' || !v) { bad.push(`${c}: ${k} missing`); continue; }
        if (vars(v) !== vars(en)) bad.push(`${c}: ${k} vars {${vars(v)}} vs en {${vars(en)}}`);
        if (/Michael/.test(v)) bad.push(`${c}: ${k} names the orchestrator`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('es-AR, ar and zh-CN are real translations of every new key', () => {
  const same = [];
  for (const k of NEW_KEYS) for (const c of ['es-AR', 'ar', 'zh-CN']) if (get(LOC(c), k) === get(LOC('en'), k)) same.push(`${c}: ${k}`);
  assert.deepEqual(same, []);
});

test('behaviour: the new strings render in es-AR through i18next', () => {
  assert.equal(i18n.t('commandCenter.switchingTo', { engine: 'Codex · GPT' }), 'cambiando a Codex · GPT…');
  assert.equal(i18n.t('blockedBanner.waitingSummary'), 'Esperando tu respuesta');
  assert.equal(i18n.t('blockedBanner.approve'), 'Aprobar');
  assert.equal(i18n.t('mainUi.accountN', { n: 2 }), 'Cuenta 2');
  assert.equal(i18n.t('stapler.face'), 'Abrochadora');
  assert.equal(i18n.t('gitPanes.commitAgo', { time: '3d' }), 'hace 3d');
  assert.equal(i18n.t('triggersUi.weekly'), 'semanal');
  assert.match(i18n.t('agentDetail.editTip', { name: 'Pam' }), /^Editá a Pam: /);
  assert.equal(i18n.t('addAgent.engineLabels.custom'), 'Personalizado');
  assert.equal(i18n.t('queueComposer.voiceMicDenied'), 'se denegó el permiso del micrófono');
});

test('shape: shared code hands out keys and numbers, never i18next; the display sites translate', () => {
  for (const f of ['src/shared/agentProvider.ts', 'src/shared/claudeProfiles.ts', 'src/shared/stapler.ts', 'src/shared/toolCatalog.ts', 'src/shared/mcpCatalog.ts']) {
    assert.doesNotMatch(read(f), /from ['"](react-)?i18next['"]/, `${f} imports i18next`);
  }
  assert.doesNotMatch(read('src/shared/claudeProfiles.ts'), /`Cuenta \$\{/, 'the default account label is main\'s, in the UI language');
  assert.match(read('src/shared/claudeProfiles.ts'), /return \{ id: `cuenta-\$\{n\}`, n \};/, 'the id stays stable (config data)');
  assert.doesNotMatch(read('src/shared/stapler.ts'), /title: 'Stapler'/);
  assert.match(read('src/main/stapler.ts'), /win\.setTitle\(mainT\('stapler\.face'\)\);/);
  assert.match(read('src/main/stapler.ts'), /win\.on\('page-title-updated', \(e\) => \{ e\.preventDefault\(\); win\.setTitle\(mainT\('stapler\.face'\)\); \}\);/,
    'puck.html\'s static <title> must not win, and every load (a language change reloads the puck) re-words it');
  // Every engine-name display site honours a preset's labelKey.
  for (const f of ['EditAgentModal.tsx', 'AddAgentModal.tsx', 'OnboardingWizard.tsx', 'CommandCenterPanel.tsx']) {
    assert.match(read(C + f), /labelKey \? t\w*\(\w+\.labelKey\) : \w+\.label/, `${f} shows the preset label raw`);
  }
  for (const [file, gone] of [
    [C + 'CommandCenterPanel.tsx', ['Cannot resume a session', 'No recorded session ID', 'Session transcript not found', 'Could not stop the current process',
      "'Restart failed.'", 'Resume was refused', 'switching to ${', "'No repo selected.'", 'Failed to fetch issues', "' · default'"]],
    [R + 'freeflow/recorder.ts', ['no agent selected', 'microphone not available', 'microphone permission denied', 'could not open microphone',
      'recording not supported', 'nothing recorded', "'transcription failed'"]],
    [R + 'hooks/usePtyParser.ts', ['Waiting for your reply', 'Check the terminal for the exact prompt', "label: 'Approve'", "label: 'Deny'"]],
    [C + 'AgentDetailPanel.tsx', ['Edit this agent', "'unknown error'", 'the briefing that tells them']],
    [C + 'IntegrationsRegistry.tsx', ["'Bearer token'", "'Custom header'"]],
    [C + 'memoryGraph/buildGraph.ts', ["label: 'broadcast'", "label: 'human'"]]
  ]) for (const s of gone) assert.ok(!read(file).includes(s), `${file} still says ${s}`);
});

test('kept English on purpose: agent prompts and contracts', () => {
  assert.match(read(C + 'AddAgentModal.tsx'), /goal: 'Continuously hunt for dead code/);
  assert.match(read(C + 'CommandCenterPanel.tsx'), /GitHub Issue #/);
  assert.match(read('src/shared/toolCatalog.ts'), /Set up my missing local tooling\./);
  assert.match(read('src/shared/triggers.ts'), /What you want the orchestrator to know or do\./);
});
