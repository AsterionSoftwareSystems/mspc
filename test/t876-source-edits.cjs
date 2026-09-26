'use strict';
// t-876/W1: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532). GENERATED FROM the file against its main parent, never retyped.
//
// t-876/W1 extracts the terminal zoom (ccFontSize/ccZoomStep/ccZoomBtnStyle/ccZoom's JSX, all of
// it t-644/t-697's own additions) into a new shared component, TerminalZoomControl, so the worker
// fullscreen Header (also t-876) can mount the identical control instead of duplicating it. The
// reconstructions run this undo FIRST (newest edit undone first), so t-697 then finds its own
// recorded text exactly as it left it. Do NOT fold this into another card's module.
// No pair here sits inside the t-588 Inbox (Pro) section, so none is excisable: every one is required.
const CCP_EDITS = [
 [
  "import { osVariant } from '@/i18n/platformCopy';\n// t-644: the terminal’s zoom now lives on this page’s header row, so the panel reads and writes the\n// same font size the terminal itself does (one source of truth: composer, terminal and this control\n// all scale together). Plain .ts module, no xterm pulled in.\nimport {\n  DEFAULT_TERMINAL_FONT_SIZE,\n  MAX_TERMINAL_FONT_SIZE,\n  MIN_TERMINAL_FONT_SIZE,\n  getTerminalFontSize,\n  setTerminalFontSize,\n  useTerminalFontSize\n} from './terminalFontSize';\n",
  "import { osVariant } from '@/i18n/platformCopy';\n// t-876/W1: the control itself (and the terminalFontSize store it reads/writes) moved to\n// TerminalZoomControl so the worker fullscreen Header can mount the identical zoom without\n// duplicating it — one source of truth: composer, terminal and every zoom control scale together.\nimport { TerminalZoomControl } from './TerminalZoomControl';\n",
  false
 ],
 [
  "  // t-697 (Nicolás): fullscreen gets the same move, and R1's invariant is kept by MOVING the control,\n  // never adding one — this instance now renders the zoom here AND passes `hideToolbar` to its\n  // PtyTerminalView below, so the foot toolbar is gone and exactly one zoom exists on the screen. The\n  // toolbar's exit-fullscreen button came with it (he asked for both): it sits after the + here, in\n  // fullscreen only, because a docked page has nothing to exit.\n  const ccFontSize = useTerminalFontSize();\n  const ccZoomStep = (delta: number): void => { setTerminalFontSize(getTerminalFontSize() + delta); };\n  const ccZoomBtnStyle: React.CSSProperties = {\n    width: 18, height: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',\n    fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px', border: 'none',\n    background: 'transparent', color: 'var(--cth-ink-900)', cursor: 'pointer'\n  };\n  const ccZoom = skin === 'professional' ? (\n    <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>\n      <button\n        onClick={() => ccZoomStep(-1)}\n        disabled={ccFontSize <= MIN_TERMINAL_FONT_SIZE}\n        title={t('terminal.zoomOut')}\n        className=\"cth-hoverable\"\n        style={ccZoomBtnStyle}\n      >−</button>\n      <button\n        onClick={() => setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE)}\n        title={t('terminal.zoomReset')}\n        className=\"cth-hoverable\"\n        style={{ ...ccZoomBtnStyle, width: 'auto', padding: '0 4px', minWidth: 28 }}\n      >{ccFontSize}px</button>\n      <button\n        onClick={() => ccZoomStep(1)}\n        disabled={ccFontSize >= MAX_TERMINAL_FONT_SIZE}\n        title={t('terminal.zoomIn')}\n        className=\"cth-hoverable\"\n        style={ccZoomBtnStyle}\n      >+</button>\n      {fullscreen && (\n        <button\n          onClick={() => setFullscreen(null)}\n          title={t('fullscreenTerminal.exitFullscreen')}\n          aria-label={t('fullscreenTerminal.exitFullscreen')}\n          className=\"cth-hoverable\"\n          style={{ ...ccZoomBtnStyle, width: 22, height: 22, marginLeft: 4 }}\n        >\n          <Icon name=\"minimize\" />\n        </button>\n      )}\n    </div>\n  ) : null;\n\n",
  "  // t-697 (Nicolás): fullscreen gets the same move, and R1's invariant is kept by MOVING the control,\n  // never adding one — this instance now renders the zoom here AND passes `hideToolbar` to its\n  // PtyTerminalView below, so the foot toolbar is gone and exactly one zoom exists on the screen. The\n  // toolbar's exit-fullscreen button came with it (he asked for both): it sits after the + here, in\n  // fullscreen only, because a docked page has nothing to exit.\n  // t-876/W1: the control itself now lives in TerminalZoomControl, shared with the worker\n  // fullscreen Header — same gating as before (Pro only; the exit button only in fullscreen).\n  const ccZoom = skin === 'professional'\n    ? <TerminalZoomControl onExitFullscreen={fullscreen ? () => setFullscreen(null) : undefined} />\n    : null;\n\n",
  false
 ]
];
function undo(s) {
  for (const [before, after, excisable] of [...CCP_EDITS].reverse()) {
    const hits = s.split(after).length - 1;
    if (hits > 1) throw new Error('t-876 text found more than once: ' + after.slice(0, 60));
    if (hits === 0) {
      if (excisable) continue;
      throw new Error('t-876 text not found: ' + after.slice(0, 60));
    }
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
