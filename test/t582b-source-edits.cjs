'use strict';
// t-582b: the exact source text this change put in CommandCenterPanel.tsx ([before, after] in application
// order), and undo(). t-582b only extends t-582's `pageFlows` set with `tasks` (and updates that comment),
// so its `before` IS t-582's own recorded text: undo() here restores t-582's text exactly, and the
// reconstructions (t517a R12, t532 strip, t582's Office check) run it FIRST — newest edit undone first —
// so t-582's own undo then finds its recorded text unchanged. Do NOT fold this into t582-source-edits.cjs.
const CCP_EDITS = [
 [
  "  // t-582 (Nicolás's 2026-09-13 screen): under Pro these pages flow without the panel's frame line, as\n  // Automatizaciones already looked (its paper background covered the inset border). terminal and tasks keep it.\n  const pageFlows = skin === 'professional' && (tab === 'triggers' || NON_AGENT_TABS.includes(tab));\n",
  "  // t-582 (Nicolás's 2026-09-13 screen): under Pro these pages flow without the panel's frame line, as\n  // Automatizaciones already looked (its paper background covered the inset border). terminal keeps it; tasks\n  // joined the flowing set in t-582b (its own t-566 header is a ProPageHeader now, cohesive with the rest).\n  const pageFlows = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab));\n"
 ]
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    if (s.split(after).length !== 2) throw new Error('t-582b text not found exactly once: ' + after.slice(0, 60));
    s = s.replace(after, () => before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
