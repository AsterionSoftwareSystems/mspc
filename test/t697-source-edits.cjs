'use strict';
// t-697: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532). GENERATED FROM the file against its main parent by a line diff, never retyped —
// and proved at generation time: replaying the pairs over main's file reproduces the working file,
// and undo() over the working file reproduces main's, both byte-for-byte.
//
// t-697 (Nicolás) gives the god's Pro FULLSCREEN command center what t-644 gave the docked one: its
// terminal zoom and its exit-fullscreen ride this page's header row, and its PtyTerminalView is told
// to hide its own toolbar (hideToolbar), so exactly one zoom control is on the screen.
// The reconstructions run this undo FIRST (newest edit undone first), so t-644 then finds its own
// recorded text exactly as it left it. Do NOT fold this into another card's module.
// No pair here sits inside the t-588 Inbox (Pro) section, so none is excisable: every one is required.
const CCP_EDITS = [
 [
  "  // fullscreen keeps the terminal toolbar's copy, which is what this card promised all along.\n",
  "  // fullscreen keeps the terminal toolbar's copy, which is what this card promised all along.\n  // t-697 (Nicol\u00e1s): fullscreen gets the same move, and R1's invariant is kept by MOVING the control,\n  // never adding one \u2014 this instance now renders the zoom here AND passes `hideToolbar` to its\n  // PtyTerminalView below, so the foot toolbar is gone and exactly one zoom exists on the screen. The\n  // toolbar's exit-fullscreen button came with it (he asked for both): it sits after the + here, in\n  // fullscreen only, because a docked page has nothing to exit.\n",
  false
 ],
 [
  "  const ccZoom = skin === 'professional' && !fullscreen ? (\n",
  "  const ccZoom = skin === 'professional' ? (\n",
  false
 ],
 [
  "      >+</button>\n",
  "      >+</button>\n      {fullscreen && (\n        <button\n          onClick={() => setFullscreen(null)}\n          title={t('fullscreenTerminal.exitFullscreen')}\n          aria-label={t('fullscreenTerminal.exitFullscreen')}\n          className=\"cth-hoverable\"\n          style={{ ...ccZoomBtnStyle, width: 22, height: 22, marginLeft: 4 }}\n        >\n          <Icon name=\"minimize\" />\n        </button>\n      )}\n",
  false
 ],
 [
  "                  embedded={!fullscreen}\n",
  "                  embedded={!fullscreen}\n                  hideToolbar={skin === 'professional' && fullscreen} // t-697: this page's header row hosts the zoom + exit\n",
  false
 ]
];
function undo(s) {
  for (const [before, after, excisable] of [...CCP_EDITS].reverse()) {
    const hits = s.split(after).length - 1;
    if (hits > 1) throw new Error('t-697 text found more than once: ' + after.slice(0, 60));
    if (hits === 0) {
      if (excisable) continue;
      throw new Error('t-697 text not found: ' + after.slice(0, 60));
    }
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
