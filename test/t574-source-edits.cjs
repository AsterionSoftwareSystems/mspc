'use strict';
// t-574 (+ t-574b): the exact source text the change added to CommandCenterPanel.tsx, shared by the tests that
// reconstruct the pre-t-574 source (t574-no-agent-strip's Office check, t532, t517a).
const u = { NEW_TABS: "/** t-574 (Nicolás): the Pro pages that are not an agent (t-574b: historial too). They draw no agent strip (the page title stays). */\n"
  + "const NON_AGENT_TABS: CCTab[] = ['human', 'memory', 'graph', 'floor', 'activity', 'skills', 'workers', 'trigger-history'];\n",
  NEW_CONST: "  // t-574 (Nicolás's 2026-09-13 screenshots): the agent strip (the chip, auto, IDE, recover…) belongs to an\n"
  + "  // agent's own view. Under Pro, the pages that are not an agent (NON_AGENT_TABS) don't draw it; their title row\n"
  + "  // stays. terminal (Michael's own view: auto / IDE / recover… stay reachable there) keeps it.\n"
  + "  const noAgentStrip = automationsView || (skin === 'professional' && NON_AGENT_TABS.includes(tab));\n" };
module.exports = u;
