// t-590: nothing visible stays English — the source guard (Kelly + god).
//
// Keys can be translated (es-ar-completeness pins that); a string written
// straight into a component never reaches i18n at all. This test runs
// ./english-literals.cjs over src/renderer + src/shared and pins what it finds.
//
// REPORT MODE (now): BASELINE is the exact number of English literals per file.
// It is a ratchet, not a tolerance — the count must MATCH:
//   - a file that gains one fails (a new English string slipped in: route it
//     through t() instead);
//   - a file that loses one fails too, until you lower its number here — so each
//     t-590 slice records its own progress and nothing can quietly climb back.
// HARD-FAIL MODE (t-590's last step): BASELINE is empty and every literal that
// stays English on purpose is listed, with its reason, in a reviewed allowlist.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scan, SKIP_FILES } = require('./english-literals.cjs');

const ROOT = path.join(__dirname, '..');

// Per-file English-literal counts. LOWER a number when a slice translates that
// file; never raise one — translate the new string instead.
const BASELINE = {
  'src/renderer/src/components/AddAgentModal.tsx': 18,
  'src/renderer/src/components/AgentDetailPanel.tsx': 4,
  'src/renderer/src/components/AgentHoldButton.tsx': 6,
  'src/renderer/src/components/AgentNameEditor.tsx': 7,
  'src/renderer/src/components/AiEnginesSettings.tsx': 4,
  'src/renderer/src/components/AskMeTab.tsx': 5,
  'src/renderer/src/components/CodeEditor.tsx': 8,
  'src/renderer/src/components/CommandCenterPanel.tsx': 11,
  'src/renderer/src/components/CreditsSection.tsx': 5,
  'src/renderer/src/components/EditAgentModal.tsx': 1,
  'src/renderer/src/components/FullscreenTerminal.tsx': 6,
  'src/renderer/src/components/HivePicker.tsx': 18,
  'src/renderer/src/components/IntegrationsRegistry.tsx': 2,
  'src/renderer/src/components/MemoryGraphPanel.tsx': 5,
  'src/renderer/src/components/MessageQueueComposer.tsx': 8,
  'src/renderer/src/components/MichaelBooting.tsx': 1,
  'src/renderer/src/components/OfficeThemePicker.tsx': 12,
  'src/renderer/src/components/OnboardingWizard.tsx': 7,
  'src/renderer/src/components/PtyTerminalView.tsx': 5,
  'src/renderer/src/components/RecentText.tsx': 1,
  'src/renderer/src/components/RecoverAgentModal.tsx': 3,
  'src/renderer/src/components/ReleaseDrop.tsx': 1,
  'src/renderer/src/components/SettingsModal.tsx': 17,
  'src/renderer/src/components/SidebarSplitter.tsx': 1,
  'src/renderer/src/components/SkillsTab.tsx': 1,
  'src/renderer/src/components/TaskDetailOverlay.tsx': 1,
  'src/renderer/src/components/TerminalView.tsx': 1,
  'src/renderer/src/components/WorkersTab.tsx': 1,
  'src/renderer/src/components/deleteAgentFlow.ts': 3,
  'src/renderer/src/components/git/CommitGraph.tsx': 1,
  'src/renderer/src/components/memoryGraph/extractTopics.ts': 1,
  'src/renderer/src/components/newTask.ts': 4,
  'src/renderer/src/components/officeThemeSwitch.ts': 1,
  'src/renderer/src/components/recoverAgentFlow.ts': 5,
  'src/renderer/src/components/restoreArchivedAgent.ts': 3,
  'src/renderer/src/components/terminalPool.ts': 3,
  'src/renderer/src/freeflow/recorder.ts': 8,
  'src/renderer/src/hooks/usePtyParser.ts': 4,
  'src/renderer/src/hooks/useRestoreTeam.ts': 8,
  'src/renderer/src/hooks/useWorkspaceImage.ts': 1,
  'src/renderer/src/ide/IdePanel.tsx': 16,
  'src/renderer/src/ide/ImagePreview.tsx': 2,
  'src/renderer/src/ide/MonacoDiff.tsx': 1,
  'src/renderer/src/ide/MonacoEditor.tsx': 1,
  'src/renderer/src/integrations/registryClient.ts': 3,
  'src/renderer/src/main.tsx': 1,
  'src/renderer/src/realtime/CompletionToast.tsx': 2,
  'src/renderer/src/scene/office/OfficeFloor.tsx': 10,
  'src/renderer/src/scene/office/cafeteriaLines.ts': 364,
  'src/renderer/src/scene/office/cast.ts': 12,
  'src/renderer/src/scene/office/knightRiderCast.ts': 19,
  'src/renderer/src/stapler/useStaplerInbox.ts': 2,
  'src/renderer/src/store/store.ts': 2,
  'src/shared/agentProvider.ts': 25,
  'src/shared/agentRole.ts': 1,
  'src/shared/claudeConfigGuard.ts': 1,
  'src/shared/claudeProfiles.ts': 6,
  'src/shared/engineAvailability.ts': 3,
  'src/shared/floorPackage.ts': 57,
  'src/shared/fork.ts': 4,
  'src/shared/heroPayload.ts': 1,
  'src/shared/hire.ts': 23,
  'src/shared/hiveAtStartup.ts': 2,
  'src/shared/hiveNudge.ts': 2,
  'src/shared/integrations.ts': 31,
  'src/shared/mcpCatalog.ts': 13,
  'src/shared/ossModels.ts': 3,
  'src/shared/providerPlans.ts': 12,
  'src/shared/stapler.ts': 1,
  'src/shared/submitVerify.ts': 4,
  'src/shared/terminalLauncher.ts': 7,
  'src/shared/toolCatalog.ts': 22,
  'src/shared/triggers.ts': 15,
  'src/shared/updateState.ts': 26,
  'src/shared/weeklySchedule.ts': 4
};

const byFile = (hits) => hits.reduce((m, h) => ((m[h.file] ??= []).push(h), m), {});

test('English literals per file match the ratchet exactly', (t) => {
  const found = byFile(scan(ROOT));
  const grew = [];
  const shrank = [];
  for (const f of new Set([...Object.keys(found), ...Object.keys(BASELINE)])) {
    const n = (found[f] ?? []).length;
    const want = BASELINE[f] ?? 0;
    if (n > want) grew.push(`  ${f}: ${want} → ${n}\n` + found[f].map((h) => `      ${h.line} [${h.kind}] ${JSON.stringify(h.text)}`).join('\n'));
    else if (n < want) shrank.push(`  '${f}': ${want} → ${n}`);
  }
  const total = Object.values(found).reduce((s, hs) => s + hs.length, 0);
  t.diagnostic(`t-590 report: ${total} English literal(s) left in ${Object.keys(found).length} file(s)`);
  assert.deepEqual(grew, [], `New English literals (route them through t()):\n${grew.join('\n')}`);
  assert.deepEqual(shrank, [], `Translated — lower these BASELINE numbers:\n${shrank.join('\n')}`);
});

test('the scanner flags visible English and ignores everything that never reaches a screen', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't590-guard-'));
  try {
    const dir = path.join(root, 'src/renderer/src');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(root, 'src/shared'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Fixture.tsx'), `
      import { Trans } from 'react-i18next';
      type Mode = 'first value here' | 'second value here';
      // a comment that is English prose and must never count
      export function F({ t, n, x, setError }: any) {
        console.log('a debug line that users never see');
        if (x === 'a comparison against prose') setError('could not save the file');
        const failed = \`\${n} files failed to load\`;
        return (
          <div className="flex items-center gap-2" style={{ boxShadow: 'inset 0 0 0 1px red' }} title="Close this dialog">
            Save changes
            {t('some.key')}
            <Trans i18nKey="k">fallback text that never renders</Trans>
            <input placeholder="Search everything" data-x="an internal marker value" />
          </div>
        );
      }
    `);
    const texts = scan(root).map((h) => h.text).sort();
    assert.deepEqual(texts, ['Close this dialog', 'Save changes', 'Search everything', 'could not save the file', '… files failed to load'].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('every skipped-file rule still matches a real file (the skip list cannot rot)', () => {
  const all = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : all.push(path.join(d, e.name)));
  ['src/renderer/src', 'src/shared'].forEach((d) => walk(path.join(ROOT, d)));
  for (const [re, why] of SKIP_FILES) assert.ok(all.some((f) => re.test(f)), `stale skip rule ${re} (${why})`);
});
