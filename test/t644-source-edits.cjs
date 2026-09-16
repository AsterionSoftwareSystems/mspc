'use strict';
// t-644: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532). GENERATED FROM the file against its t-641 parent, never retyped.
//
// t-644 lifts the Inbox/Terminal pair into ONE ccNav element mounted twice (the terminal view
// header row and, through ProPageHeader's children slot, the Inbox page header), moves the
// terminal's zoom onto that header row, and gives the pair a CONDITIONAL hover class.
// The reconstructions run this undo FIRST (newest edit undone first), so t-641 then finds its
// own recorded text exactly as it left it. Do NOT fold this into another card's module.
const CCP_EDITS = [
 [
  "import { osVariant } from '@/i18n/platformCopy';\n",
  "import { osVariant } from '@/i18n/platformCopy';\n// t-644: the terminal\u2019s zoom now lives on this page\u2019s header row, so the panel reads and writes the\n// same font size the terminal itself does (one source of truth: composer, terminal and this control\n// all scale together). Plain .ts module, no xterm pulled in.\nimport {\n  DEFAULT_TERMINAL_FONT_SIZE,\n  MAX_TERMINAL_FONT_SIZE,\n  MIN_TERMINAL_FONT_SIZE,\n  getTerminalFontSize,\n  setTerminalFontSize,\n  useTerminalFontSize\n} from './terminalFontSize';\n",
  false
 ],
 [
  "  const pageFlows = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab));\n\n  return (\n    <PixelPanel",
  "  const pageFlows = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab));\n\n  // t-644 (Nicol\u00e1s): the Inbox/Terminal pair is defined ONCE here and mounted TWICE - on the terminal\n  // view's header row (where t-641 put it) and, through ProPageHeader's own children slot, on the Inbox\n  // screen's existing header. The Inbox tab sets noAgentStrip, so the header row below is not rendered\n  // there at all; without this the sidebar rail was the only way back from Inbox, which was half of what\n  // he asked for. NEITHER mount adds a row: both ride a row that already exists, and ProPageHeader puts\n  // its children inline beside the title, so t-582/t-582b's pinned padding is untouched.\n  // THE HOVER, done the way t-471 asks: only the INACTIVE tab carries the shared hover class. That audit\n  // excludes accent-filled tabs because its rule beats inline background with !important and would blank\n  // the agent's accent on whichever of the pair is active; the inactive one is transparent, which is\n  // exactly where the feedback reads. t-471's counter was taught to see this expression in the same card\n  // (its static-attribute regex could not), so this strip is COUNTED, never slipped past the audit.\n  // t-644 (Nicol\u00e1s): the terminal\u2019s \u2212 {px} + moves OFF the bar under the terminal and onto this\n  // header row. Under Pro that bar carried nothing else (its live\u00b7pty label is Office/Chill only), so\n  // PtyTerminalView now hides it on this page entirely and Michael\u2019s view LOSES a row instead of\n  // gaining one. Pro fullscreen and Office keep their own toolbar copy, so no context loses the\n  // control and none shows it twice.\n  // R1 (angela, first pass on 228addf): `&& !fullscreen` is load-bearing, not decoration. The god's\n  // Pro fullscreen OVERLAY mounts a SECOND CommandCenterPanel (FullscreenTerminal.tsx), which\n  // defaults to tab='terminal' so this header row renders - and that instance's PtyTerminalView gets\n  // embedded={!fullscreen}=false, so the hide above does NOT fire and the foot toolbar keeps its own\n  // zoom. Gating on skin alone put TWO live zoom controls for one pty on one screen. Docked only:\n  // fullscreen keeps the terminal toolbar's copy, which is what this card promised all along.\n  const ccFontSize = useTerminalFontSize();\n  const ccZoomStep = (delta: number): void => { setTerminalFontSize(getTerminalFontSize() + delta); };\n  const ccZoomBtnStyle: React.CSSProperties = {\n    width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',\n    fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px', border: 'none',\n    background: 'transparent', color: 'var(--cth-ink-900)', cursor: 'pointer'\n  };\n  const ccZoom = skin === 'professional' && !fullscreen ? (\n    <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>\n      <button\n        onClick={() => ccZoomStep(-1)}\n        disabled={ccFontSize <= MIN_TERMINAL_FONT_SIZE}\n        title={t('terminal.zoomOut')}\n        className=\"cth-hoverable\"\n        style={ccZoomBtnStyle}\n      >\u2212</button>\n      <button\n        onClick={() => setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)}\n        title={t('terminal.zoomReset')}\n        className=\"cth-hoverable\"\n        style={{ ...ccZoomBtnStyle, width: 'auto', padding: '0 4px', minWidth: 28 }}\n      >{ccFontSize}px</button>\n      <button\n        onClick={() => ccZoomStep(1)}\n        disabled={ccFontSize >= MAX_TERMINAL_FONT_SIZE}\n        title={t('terminal.zoomIn')}\n        className=\"cth-hoverable\"\n        style={ccZoomBtnStyle}\n      >+</button>\n    </div>\n  ) : null;\n\n  const ccNav = skin === 'professional' ? (\n    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>\n      {([\n        { key: 'human', labelKey: 'inboxScreen.title', icon: 'floor' },\n        { key: 'terminal', labelKey: 'commandCenter.tabs.terminal', icon: 'terminal' }\n      ] as { key: CCTab; labelKey: string; icon: Parameters<typeof Icon>[0]['name'] }[]).map((b) => (\n        <button\n          key={b.key}\n          onClick={() => setTab(b.key)}\n          aria-current={tab === b.key ? 'page' : undefined}\n          className={tab === b.key ? undefined : 'cth-hoverable'}\n          style={{\n            display: 'inline-flex', alignItems: 'center', gap: 4,\n            padding: '2px 8px 1px', border: 'none', cursor: 'pointer',\n            background: tab === b.key ? `var(--cth-${agent.accent})` : 'transparent',\n            color: tab === b.key ? 'var(--cth-on-accent)' : 'var(--cth-ink-900)',\n            boxShadow: tab === b.key ? 'inset 0 0 0 1px var(--cth-ink-300)' : 'none',\n            fontFamily: 'var(--cth-font-ui)', fontSize: 12\n          }}\n        >\n          <Icon name={b.icon} /> {t(b.labelKey)}\n        </button>\n      ))}\n    </div>\n  ) : null;\n\n  return (\n    <PixelPanel",
  false
 ],
 [
  "        )}\n        {/* t-641 #3 (Nicol\u00e1s): Inbox and Terminal ride the header row that ALREADY exists.\n            He drew them on the bar under the terminal, but that bar keeps the zoom (its move is\n            t-644), and a second row under the header would ADD vertical space \u2014 the opposite of\n            what he asked for. Same tab ids the rail uses: 'human' (the rail has called it Inbox\n            since t-588) and 'terminal'; the active one is filled in the agent's accent, the way\n            the Office tab strip marks its selected tab. The sidebar rail is untouched and stays\n            the way back \u2014 on the Inbox tab this header row is not rendered at all (automationsView\n            \u2192 noAgentStrip), so the pair shows on Michael's terminal view.\n            NO shared hover class on these two, deliberately: t-471's audit excludes accent-filled\n            tabs, because its hover rule beats inline background with !important and would blank the\n            agent's accent on whichever of the pair is active. The inactive one is transparent, where\n            the feedback would actually read \u2014 that per-element refinement belongs to t-644, which\n            already owns this strip. */}\n        {skin === 'professional' && tab === 'terminal' && (\n          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>\n            {([\n              { key: 'human', labelKey: 'inboxScreen.title', icon: 'floor' },\n              { key: 'terminal', labelKey: 'commandCenter.tabs.terminal', icon: 'terminal' }\n            ] as { key: CCTab; labelKey: string; icon: Parameters<typeof Icon>[0]['name'] }[]).map((b) => (\n              <button\n                key={b.key}\n                onClick={() => setTab(b.key)}\n                aria-current={tab === b.key ? 'page' : undefined}\n                style={{\n                  display: 'inline-flex', alignItems: 'center', gap: 4,\n                  padding: '2px 8px 1px', border: 'none', cursor: 'pointer',\n                  background: tab === b.key ? `var(--cth-${agent.accent})` : 'transparent',\n                  color: tab === b.key ? 'var(--cth-on-accent)' : 'var(--cth-ink-900)',\n                  boxShadow: tab === b.key ? 'inset 0 0 0 1px var(--cth-ink-300)' : 'none',\n                  fontFamily: 'var(--cth-font-ui)', fontSize: 12\n                }}\n              >\n                <Icon name={b.icon} /> {t(b.labelKey)}\n              </button>\n            ))}\n          </div>\n        )}\n        {/* v0.3.4: floor-wide auto-delivery lives HERE (one switch for every",
  "        )}\n        {/* t-644: the pair is defined ONCE above (ccNav) and mounted twice; here it rides the\n            header row that already exists on Michael's terminal view, exactly as t-641 left it. */}\n        {tab === 'terminal' && ccNav}\n        {tab === 'terminal' && ccZoom}\n        {/* v0.3.4: floor-wide auto-delivery lives HERE (one switch for every",
  false
 ],
 [
  "            askMeWaitingCount={headerWaitingCount}\n          />",
  "            askMeWaitingCount={headerWaitingCount}\n            nav={ccNav}\n          />",
  false
 ],
 [
  "\nfunction InboxScreen({ subtitle, godName, askMeWaitingCount }: { subtitle: string; godName: string; askMeWaitingCount: number }) {\n  const { t } = useTranslation();",
  "\nfunction InboxScreen({ subtitle, godName, askMeWaitingCount, nav }: { subtitle: string; godName: string; askMeWaitingCount: number; nav?: React.ReactNode }) {\n  const { t } = useTranslation();",
  true
 ],
 [
  "          the segmented tab bar that used to live here is now the left queue list below. */}\n      <ProPageHeader pad data-inbox-header title={t('inboxScreen.title')} subtitle={subtitle} />\n      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>",
  "          the segmented tab bar that used to live here is now the left queue list below. */}\n      {/* t-644: the Inbox/Terminal pair rides this header's own children slot - the row already\n          exists, so the Inbox screen gains the way back to the terminal without gaining a row. */}\n      <ProPageHeader pad data-inbox-header title={t('inboxScreen.title')} subtitle={subtitle}>{nav}</ProPageHeader>\n      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>",
  true
 ]
];
// The third element marks a pair INSIDE the t-588 Inbox (Pro) section. t532 reconstructs a panel
// older than that section and EXCISES it wholesale before running this chain, so those pairs are
// legitimately absent there (t-588 itself never recorded a module for that region for the same
// reason). They are applied when present and skipped when the section is gone. Finding one MORE
// THAN ONCE is always an error, and a pair outside that section is always required: the guard is
// relaxed exactly where the harness removes the text, and nowhere else.
function undo(s) {
  for (const [before, after, excisable] of [...CCP_EDITS].reverse()) {
    const hits = s.split(after).length - 1;
    if (hits > 1) throw new Error('t-644 text found more than once: ' + after.slice(0, 60));
    if (hits === 0) {
      if (excisable) continue;
      throw new Error('t-644 text not found: ' + after.slice(0, 60));
    }
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
