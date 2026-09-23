'use strict';
// t-772: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532, and t582's Office check). Same shape and same contract as t709b-source-edits.cjs.
//
// WHY THIS FILE EXISTS: t-709 S2 recorded the WHOLE TeamsPage function as one `after` blob, and
// t-772 edits the inside of that function. Without a strip step of its own, t709b's anchor can no
// longer be found and every byte-reconstruction test dies on "text not found exactly once" — which
// is exactly what Kelly's gate measured. Each card owns its own edits, so t-709's recorded text
// stays the diff t-709 actually made and this file carries t-772's.
//
// This card's undo runs FIRST in every chain (newest undone first), BEFORE t709b's: it edits text
// that lives inside the blob t709b recorded, so undoing t709b first would look for a TeamsPage that
// no longer exists byte-for-byte.
const CCP_EDITS = [
 [
  "import { useTranslation } from 'react-i18next';\n",
  "import { useTranslation } from 'react-i18next';\nimport { applyTeamsAction } from '@/teams/applyChange';\n"
 ],
 [
  "function TeamsPage() {\n",
  "/** Exported for t-772 R1/M4: the switch that turns Teams off is a surface the card names, and\n *  Ryan's first pass showed no committed test could fail when its error handling was removed.\n *  Pinning that needs the real component, so it has a name outside this file. */\nexport function TeamsPage() {\n"
 ],
 [
  "  const hint = { fontSize: 12, color: 'var(--cth-ink-500)', marginTop: 2 } as const;\n  return (\n    <div data-teams-page style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px' }}>\n      <p style={hint}>{t('teams.intro')}</p>\n",
  "  const hint = { fontSize: 12, color: 'var(--cth-ink-500)', marginTop: 2 } as const;\n  // t-772 R1/M4 (Ryan): this switch — the one on the Equipo page, which the card names — still\n  // dropped its answer. Turning Teams off here could fail and leave the machine announcing, with\n  // an unhandled rejection and nothing on screen. Same treatment as Settings: await, and say so.\n  const [failure, setFailure] = useState('');\n  const toggleTeamsEnabled = async (next: boolean) => {\n    const outcome = await applyTeamsAction(\n      () => window.cth.updateConfig({ teams: { enabled: next } } as Parameters<typeof window.cth.updateConfig>[0]),\n      t('teams.changeFailed'));\n    setFailure(outcome.ok ? '' : outcome.error);\n  };\n  return (\n    <div data-teams-page style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px' }}>\n      <p style={hint}>{t('teams.intro')}</p>\n      {(failure || snapshot?.stopFailure) && (\n        <p data-teams-page-error style={{ fontSize: 12, color: 'var(--cth-coral)' }} role=\"alert\">{failure || snapshot?.stopFailure}</p>\n      )}\n"
 ],
 [
  "          onChange={(e) => { void window.cth.updateConfig({ teams: { enabled: e.target.checked } } as Parameters<typeof window.cth.updateConfig>[0]); }}\n",
  "          onChange={(e) => { void toggleTeamsEnabled(e.target.checked); }}\n"
 ],
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    if (s.split(after).length !== 2) throw new Error('t-772 text not found exactly once: ' + after.slice(0, 60));
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
