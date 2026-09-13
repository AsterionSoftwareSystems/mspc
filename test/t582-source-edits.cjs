'use strict';
// t-582: the exact source text the change put in CommandCenterPanel.tsx ([before, after] in application order),
// and undo(), for the tests that reconstruct an older panel byte-for-byte (t517a, t532, and t582's Office check).
const CCP_EDITS = [
 [
  "import { AgentChip } from './AgentChip';\n",
  "import { AgentChip } from './AgentChip';\nimport { ProPageHeader } from './ProPageHeader';\n"
 ],
 [
  "  const noAgentStrip = automationsView || (skin === 'professional' && NON_AGENT_TABS.includes(tab));\n",
  "  const noAgentStrip = automationsView || (skin === 'professional' && NON_AGENT_TABS.includes(tab));\n  // t-582 (Nicolás's 2026-09-13 screen): under Pro these pages flow without the panel's frame line, as\n  // Automatizaciones already looked (its paper background covered the inset border). terminal and tasks keep it.\n  const pageFlows = skin === 'professional' && (tab === 'triggers' || NON_AGENT_TABS.includes(tab));\n"
 ],
 [
  "      style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 0, overflow: 'hidden' }}\n    >\n      {/* Header */}\n",
  "      style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 0, overflow: 'hidden', ...(pageFlows ? { boxShadow: 'none' } : {}) }}\n    >\n      {/* Header */}\n"
 ],
 [
  "        <div style={{ padding: '10px 8px 2px', flexShrink: 0 }}>\n          <div style={{\n            fontFamily: 'var(--cth-font-display)', fontSize: 14, lineHeight: '20px',\n            color: 'var(--cth-ink-900)', textTransform: 'capitalize'\n          }}>\n            {t(TABS.find((tb) => tb.key === tab)?.labelKey ?? '')}\n          </div>\n          <div style={{\n            fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px',\n            color: 'var(--cth-ink-500)', marginTop: 2\n          }}>\n            {screenSubtitle()}\n          </div>\n        </div>\n",
  "        // t-582 (Nicolás): Automatizaciones' page header, shared (ProPageHeader): the bold title, the subtitle beside it.\n        <ProPageHeader pad capitalize title={t(TABS.find((tb) => tb.key === tab)?.labelKey ?? '')} subtitle={screenSubtitle()} />\n"
 ],
 [
  "    <div data-agents-header style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '10px 8px 2px', flexShrink: 0 }}>\n      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flex: '1 1 auto', minWidth: 0 }}>\n        <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 14, lineHeight: '20px', color: 'var(--cth-ink-900)', flexShrink: 0 }}>\n          {t('commandCenter.agentsPage.title')}\n        </div>\n        <div style={{\n          fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)',\n          minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'\n        }}>\n          {subtitle}\n        </div>\n      </div>\n",
  "    // t-582: the shared Pro page header (Automatizaciones' bold title), with the search and add agent inline.\n    <ProPageHeader pad data-agents-header title={t('commandCenter.agentsPage.title')} subtitle={subtitle}>\n      <span style={{ flex: 1 }} />\n"
 ],
 [
  "      </PixelButton>\n    </div>\n  );\n}\n\n// ─── t-559 S4: the Pro agent card grid",
  "      </PixelButton>\n    </ProPageHeader>\n  );\n}\n\n// ─── t-559 S4: the Pro agent card grid"
 ]
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    if (s.split(after).length !== 2) throw new Error('t-582 text not found exactly once: ' + after.slice(0, 60));
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
