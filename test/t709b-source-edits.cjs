'use strict';
// t-709 S2: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532, and t582's Office check). Same shape and same contract as t582-source-edits.cjs.
// Derived from the real diff against 9e82921 and verified there: undo(current) === that file,
// byte for byte. This card's undo runs FIRST in every chain (newest undone first), because its
// title edit sits INSIDE the line t-582 owns — undo it in the other order and t-582's own undo
// cannot find its text.
const CCP_EDITS = [
 [
  "import { StuckBanner } from './StuckBanner';\nimport { useFleetTelemetry, isBreakerArmed, fleetTokenTotal, totalTokens } from '@/hooks/useTelemetry';\n",
  "import { StuckBanner } from './StuckBanner';\n// t-709 S2: the Equipo page shows the Teams UI that already exists, rather than a second\n// implementation of it. This is a NEW local import into this file, so every harness that\n// transpiles CommandCenterPanel.tsx needs the stub \u2014 the same move t-704 made in\n// FullscreenTerminal.tsx, and the reason its four harnesses gained a line that day.\nimport { TeamsSidebarSection } from './TeamsSidebarSection';\nimport { useFleetTelemetry, isBreakerArmed, fleetTokenTotal, totalTokens } from '@/hooks/useTelemetry';\n"
 ],
 [
  "        <ProPageHeader pad capitalize title={t(TABS.find((tb) => tb.key === tab)?.labelKey ?? '')} subtitle={screenSubtitle()} />\n",
  "        // t-709 S2: the 'workers' tab id now opens the EQUIPO page (its content changed; the id\n        // did not, so nothing downstream had to be renamed). Its header reads the same name the\n        // rail says \u2014 S1 made that a rail-only override, and now the page it opens carries it too.\n        // commandCenter.tabs.workers still names Office's own tab, which is untouched.\n        <ProPageHeader pad capitalize title={t(tab === 'workers' ? 'fullscreenTerminal.navTeam' : TABS.find((tb) => tb.key === tab)?.labelKey ?? '')} subtitle={screenSubtitle()} />\n"
 ],
 [
  "        {tab === 'workers' && <WorkersTab />}\n",
  "        {/* t-709 S2: PRO ONLY, like every other page move in this file. Under Pro the item is named\n            Equipo and opens the Teams page, and the workers console moved to the Inbox screen above.\n            Office has no Inbox screen, so ITS tab keeps the console exactly where it was \u2014 this skin\n            gate is what keeps Office byte-identical, which its own render pins already measure. */}\n        {tab === 'workers' && (skin === 'professional' ? <TeamsPage /> : <WorkersTab />)}\n"
 ],
 [
  "type InboxSection = 'forYou' | 'team' | 'everyone' | 'outside';\n",
  "type InboxSection = 'forYou' | 'team' | 'everyone' | 'outside' | 'workers';\n"
 ],
 [
  "  { key: 'outside', labelKey: 'inboxScreen.sectionOutside' }\n",
  "  { key: 'outside', labelKey: 'inboxScreen.sectionOutside' },\n  /* t-709 S2 (Nicol\u00e1s): the Slack ephemeral-worker console moved here from its own page.\n     APPENDED LAST on purpose \u2014 FOR YOU/YOUR TEAM/EVERYONE/OUTSIDE is 0.5.2's own order, cited\n     by t-588, and this must not reshuffle it. Unlike OUTSIDE it is NOT conditional: the STOP\n     button for a running Slack worker is the only one there is, so its row is always reachable. */\n  { key: 'workers', labelKey: 'inboxScreen.sectionWorkers' }\n"
 ],
 [
  "type InboxSubTab = 'ask-me' | 'everyone' | 'outside';\n",
  "type InboxSubTab = 'ask-me' | 'everyone' | 'outside' | 'workers';\n"
 ],
 [
  "  { key: 'everyone', labelKey: 'inboxScreen.everyone', section: 'everyone', icon: 'ledger' }\n",
  "  { key: 'everyone', labelKey: 'inboxScreen.everyone', section: 'everyone', icon: 'ledger' },\n  // t-709 S2: the workers console's row. It reuses the SAME 'workers' Icon the old page's rail\n  // item used, so the thing keeps its face while it changes address.\n  { key: 'workers', labelKey: 'inboxScreen.tabs.workers', section: 'workers', icon: 'workers' }\n"
 ],
 [
  "  { key: 'outside', labelKey: 'inboxScreen.outside', section: 'outside', icon: 'web' };\n\n",
  "  { key: 'outside', labelKey: 'inboxScreen.outside', section: 'outside', icon: 'web' };\n\n/** t-709 S2 (Nicol\u00e1s) \u2014 the EQUIPO page. The rail item was renamed in S1; this is the page it\n *  opens now. It shows the Teams management UI that ALREADY EXISTS (TeamsSidebarSection:\n *  discovered candidates with trust/ignore, pairings in flight with cancel, trusted peers with\n *  role, online/last-seen and unpair) rather than a second implementation of the same rows that\n *  could drift from it \u2014 t-704 and t-706 hardened that component, and this page inherits both.\n *\n *  WHAT IT DELIBERATELY DOES NOT SHOW: the per-team organigrama of who-is-who, and cross-team\n *  work. Measured in research/munder-difflin/t709-s2-que-puede-mostrar-la-pagina-oscar.md: the\n *  only shape the renderer can read is TeamsSnapshot, whose post-trust TeamPeerView carries\n *  team_id/team_name/codename/host_name/fingerprint/role/pairedAt/last_seen \u2014 which team and what\n *  role, never WHICH AGENTS are on it. The per-agent inventory lives only as an allowlist in C1's\n *  envelope.ts, which nothing imports yet. god's ruling (2026-09-18): that half waits for C5, and\n *  no invented data or lying placeholder stands in for it meanwhile. The one line at the bottom\n *  states the absence; it does not draw an empty organigram pretending to be one. */\nfunction TeamsPage() {\n  const { t } = useTranslation();\n  const snapshot = useStore((s) => s.teamsSnapshot);\n  const enabled = !!snapshot?.enabled;\n  const hint = { fontSize: 12, color: 'var(--cth-ink-500)', marginTop: 2 } as const;\n  return (\n    <div data-teams-page style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px' }}>\n      <p style={hint}>{t('teams.intro')}</p>\n      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0' }}>\n        {/* A ONE-KEY patch is safe here and does not need the whole config object: writeConfig\n            (src/main/config.ts, t-629c) merges `teams` as {...DEFAULT_TEAMS_CONFIG, ...current.teams,\n            ...patch.teams}, precisely so flipping one toggle cannot drop its siblings. The cast says\n            that out loud \u2014 the IPC type wants a whole TeamsConfig, the writer accepts a patch. */}\n        <input\n          type=\"checkbox\"\n          data-teams-page-enable\n          checked={enabled}\n          onChange={(e) => { void window.cth.updateConfig({ teams: { enabled: e.target.checked } } as Parameters<typeof window.cth.updateConfig>[0]); }}\n        />\n        <div>\n          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{t('teams.enableLabel')}</div>\n          <div style={hint}>{t('teams.enableHint')}</div>\n        </div>\n      </label>\n      {/* Renders nothing at all while the layer is off (its own `snapshot?.enabled` gate), which is\n          why the toggle above is outside it: a page whose whole body vanished would look broken. */}\n      <TeamsSidebarSection />\n      <p style={{ ...hint, marginTop: 14 }}>{t('teams.pageInventoryPending')}</p>\n    </div>\n  );\n}\n\n"
 ],
 [
  "    key === 'everyone' ? everyoneSubtitle : key === 'outside' ? t('inboxScreen.outsideSubtitle') : subtitle;\n",
  "    key === 'everyone' ? everyoneSubtitle\n      : key === 'outside' ? t('inboxScreen.outsideSubtitle')\n      : key === 'workers' ? t('inboxScreen.workersSubtitle')\n      : subtitle;\n"
 ],
 [
  "          {!teamAgent && sub === 'outside' && <TriggerHistoryTab />}\n        </div>\n",
  "          {!teamAgent && sub === 'outside' && <TriggerHistoryTab />}\n          {/* t-709 S2: the SAME WorkersTab component, whole and live \u2014 the per-worker STOP, base\n              branch, uptime, idle, tokens/cap and the worktrees preserved at teardown. It is the\n              existing import, already in this file, so no harness gains a stub for this move. */}\n          {!teamAgent && sub === 'workers' && <WorkersTab />}\n        </div>\n"
 ],
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    if (s.split(after).length !== 2) throw new Error('t-709 S2 text not found exactly once: ' + after.slice(0, 60));
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
