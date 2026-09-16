'use strict';
// t-641 #3: the exact source text this change put in CommandCenterPanel.tsx ([before, after] in application
// order), and undo(), for the tests that reconstruct an older panel byte-for-byte (t517a, t532).
// t-641 only ADDS the Inbox/Terminal pair to the header row that already existed, immediately before the
// v0.3.4 auto-delivery cluster — so its `before` is that cluster's own opening comment, untouched. The
// reconstructions run this undo FIRST (newest edit undone first), so every earlier card then finds its own
// recorded text exactly as it left it. Do NOT fold this into another card's source-edits module.
// Regenerated after Kelly's gate on aae63b5: the buttons no longer carry the shared hover class (t-471's
// audit excludes accent-filled tabs), so the recorded block no longer contains it either.
const CCP_EDITS = [
 [
  "        {/* v0.3.4: floor-wide auto-delivery lives HERE",
  "        {/* t-641 #3 (Nicol\u00e1s): Inbox and Terminal ride the header row that ALREADY exists.\n            He drew them on the bar under the terminal, but that bar keeps the zoom (its move is\n            t-644), and a second row under the header would ADD vertical space \u2014 the opposite of\n            what he asked for. Same tab ids the rail uses: 'human' (the rail has called it Inbox\n            since t-588) and 'terminal'; the active one is filled in the agent's accent, the way\n            the Office tab strip marks its selected tab. The sidebar rail is untouched and stays\n            the way back \u2014 on the Inbox tab this header row is not rendered at all (automationsView\n            \u2192 noAgentStrip), so the pair shows on Michael's terminal view.\n            NO shared hover class on these two, deliberately: t-471's audit excludes accent-filled\n            tabs, because its hover rule beats inline background with !important and would blank the\n            agent's accent on whichever of the pair is active. The inactive one is transparent, where\n            the feedback would actually read \u2014 that per-element refinement belongs to t-644, which\n            already owns this strip. */}\n        {skin === 'professional' && tab === 'terminal' && (\n          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>\n            {([\n              { key: 'human', labelKey: 'inboxScreen.title', icon: 'floor' },\n              { key: 'terminal', labelKey: 'commandCenter.tabs.terminal', icon: 'terminal' }\n            ] as { key: CCTab; labelKey: string; icon: Parameters<typeof Icon>[0]['name'] }[]).map((b) => (\n              <button\n                key={b.key}\n                onClick={() => setTab(b.key)}\n                aria-current={tab === b.key ? 'page' : undefined}\n                style={{\n                  display: 'inline-flex', alignItems: 'center', gap: 4,\n                  padding: '2px 8px 1px', border: 'none', cursor: 'pointer',\n                  background: tab === b.key ? `var(--cth-${agent.accent})` : 'transparent',\n                  color: tab === b.key ? 'var(--cth-on-accent)' : 'var(--cth-ink-900)',\n                  boxShadow: tab === b.key ? 'inset 0 0 0 1px var(--cth-ink-300)' : 'none',\n                  fontFamily: 'var(--cth-font-ui)', fontSize: 12\n                }}\n              >\n                <Icon name={b.icon} /> {t(b.labelKey)}\n              </button>\n            ))}\n          </div>\n        )}\n        {/* v0.3.4: floor-wide auto-delivery lives HERE"
 ]
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    if (s.split(after).length !== 2) throw new Error('t-641 text not found exactly once: ' + after.slice(0, 60));
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
