'use strict';

/**
 * t-517a (B1, hive/research/munder-difflin/t512-backlog-jim.md item 4) — the
 * sec-15 orchestrator stat-cards (BUDGET, CIRCUIT BREAKER, TASKS, WAITING ON
 * YOU), as CONTENT cards at the TOP of the monitor/floor tab body, not the
 * header (that's t-511's own subtitle — a different surface). Pro only;
 * chill/Office renders nothing new. Every number is the SAME variable or the
 * SAME exported function this tab already uses elsewhere in its own render:
 * sumTokens/floorCap (the fleet-summary band, B3-fixed separately — t-511
 * stage 3 — and untouched by this stage), isBreakerArmed (each agent row's
 * own breaker badge), taskCounts/waitsOnHuman (t-511 stage 3's exports, fed
 * the SAME `headerTasks` array the header's own live subtitle reads — one
 * poll, not a second one, per t-516's C1 caution about not re-quadrupling
 * the hiveTasks poller).
 *
 * TESTS MUST NEVER SHELL OUT TO GIT (stanley-t511s1-god-001) — the baseline
 * below is a sha256 computed once from the real 242834d commit, hardcoded.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

const CC_PANEL = 'src/renderer/src/components/CommandCenterPanel.tsx';
const src = read(CC_PANEL);

// ── the stat-cards JSX is Pro-gated, sits above the existing dispatch section ──

const jsxStart = src.indexOf('{/* t-517a (Pro only):');
const dispatchMarker = "<Section title={t('commandCenter.dispatchViaMichael'";
const jsxEnd = src.indexOf(dispatchMarker, jsxStart);

test('t517a: the stat-cards block exists, sits directly above the pre-existing dispatch section', () => {
  assert.ok(jsxStart !== -1 && jsxEnd !== -1 && jsxStart < jsxEnd);
});

const jsxBlock = src.slice(jsxStart, jsxEnd);

test('t517a: gated on skin===professional only (Pro only, no fullscreen dependency)', () => {
  assert.match(jsxBlock, /\{skin === 'professional' && \(/);
  assert.doesNotMatch(jsxBlock, /fullscreen/, 'must not condition on fullscreen — docked Pro shows these too');
});

test('t517a: all 4 cards are present, each reading the number named in its own comment', () => {
  assert.match(jsxBlock, /statCards\.budget/);
  assert.match(jsxBlock, /statCards\.budgetValue', \{ used: fmtTokens\(sumTokens\), cap: fmtTokens\(floorCap\) \}/);
  assert.match(jsxBlock, /statCards\.breaker/);
  assert.match(jsxBlock, /statCards\.breakerArmed', \{ count: armedCount \}/);
  assert.match(jsxBlock, /statCards\.breakerOk/);
  assert.match(jsxBlock, /statCards\.tasks/);
  assert.match(jsxBlock, /statCards\.tasksValue', \{ doing: floorTaskCounts\.doing, blocked: floorTaskCounts\.blocked \}/);
  assert.match(jsxBlock, /statCards\.waiting/);
  assert.match(jsxBlock, /statCards\.waitingValue', \{ count: floorWaitingCount \}/);
  assert.match(jsxBlock, /statCards\.waitingValuePlural', \{ count: floorWaitingCount \}/);
});

// ── every derived number traces to the SAME source the rest of the tab uses ──

test('t517a: BUDGET reuses sumTokens/floorCap — the SAME variables the fleet-summary band below already renders, untouched by t-511 stage 3 B3', () => {
  assert.match(src, /const sumTokens = fleetTokenTotal\(agents, samples\);/, 'sanity: sumTokens is the B3-fixed roster-scoped total, not a re-derived number');
  assert.match(jsxBlock, /budgetValue', \{ used: fmtTokens\(sumTokens\), cap: fmtTokens\(floorCap\) \}/);
});

test('t517a: CIRCUIT BREAKER reuses isBreakerArmed — the SAME function each agent row already calls for its own badge', () => {
  assert.match(src, /const armed = isBreakerArmed\(breaker\);/, 'sanity: the per-row badge really does call isBreakerArmed');
  assert.match(src, /const anyBreakerArmed = agents\.some\(\(a\) => isBreakerArmed\(breakers\[a\.id\]\)\);/);
  assert.match(src, /const armedCount = agents\.filter\(\(a\) => isBreakerArmed\(breakers\[a\.id\]\)\)\.length;/);
});

test('t517a: TASKS/WAITING reuse taskCounts/waitsOnHuman — the SAME exports t-511 stage 3 uses', () => {
  assert.match(src, /const floorTaskCounts = taskCounts\(tasks\);/);
  assert.match(src, /const floorWaitingCount = tasks\.filter\(waitsOnHuman\)\.length;/);
});

test('t517a: FloorTab receives the SAME tasks array the header polls — no second poller added', () => {
  // t-559 S1 added its own `agentQuery` param/prop after `tasks`; the tasks array is still the header's.
  assert.match(src, /function FloorTab\(\{ seed, tasks, agentQuery = '' \}: \{ seed: \{ text: string; seq: number \}; tasks: HiveTask\[\]; agentQuery\?: string \}\) \{/);
  assert.match(src, /\{tab === 'floor' && <FloorTab seed=\{dispatchSeed\} tasks=\{headerTasks\} agentQuery=\{agentQuery\} \/>\}/);
  // FloorTab itself must not start its OWN hiveTasks poll (that's exactly the
  // "5th poller" t-516's C1 note warns against re-adding).
  const floorTabStart = src.indexOf('function FloorTab(');
  const floorTabReturnIdx = src.indexOf('\n  return (\n    <Scroll>', floorTabStart);
  const floorTabBody = src.slice(floorTabStart, floorTabReturnIdx);
  assert.doesNotMatch(floorTabBody, /window\.cth\.hiveTasks\(\)/,
    'FloorTab must not poll hiveTasks itself — it reads the `tasks` prop from the single header poll');
});

// ── Office / chill untouched: reconstruct the pre-t517a file and hash it ──

// t-520 stage 1 re-pinned deliberately, as the failure message asks: the Pro
// Memory screen changed CommandCenterPanel OUTSIDE every t-517a region. Checked:
// reconstructPreT517a(this file) differs from 242834d ONLY by t-520's hunks (the
// useCallback + MessageLogEntry imports, the two office gates, the one Pro slot,
// FusedMemoryScreen and its styles).
// t-520 stage 2 re-pinned deliberately: reconstructPreT517a(HEAD file) vs
// reconstructPreT517a(this file) differ ONLY by t-520 stage-2 hunks (the
// topicTotalOf import, the one-time memory load, the header count span, memories={...}).
// t-524 stage 2 fix: re-pinned for god's "recover…" in CommandCenterPanel (9 lines;
// the reconstruction differs from fac2fc7's only by them, checked with a line diff).
// t-520 stage 3 (the Pro Memory screen's Results view): re-pinned. The reconstruction of
// 12eb11b's file and of this one differ ONLY by stage 3's hunks (MemoryTab's two searches
// moved into useTextSearch/useSemanticSearch/TextSearchResults; FusedMemoryScreen's box and view).
// t-520 stage 4 (the WHOSE MEMORY chips): re-pinned. The reconstructions of 44671d5's
// file and of this one differ ONLY by stage 4's hunks (onWho widened to string | null,
// highlightId handed to the graph, the WhoseMemoryChips panel).
// t-520 stage 5 (the TOPICS panel): re-pinned. The reconstructions of b5b5639's file
// and of this one differ ONLY by stage 5's hunks (topicsOf imported, the topic highlight,
// setWho clearing it, the TopicsPanel and its card style).
// t-524 banner: god's StuckBanner in CommandCenterPanel: re-pinned (the value differs from HEAD's only by 3
// lines this unit inserts; checked at build time by repinCC).
// t-524 stage 4: the restart checks the folder first: re-pinned (the value differs from HEAD's only by 21
// lines this unit inserts; checked at build time by repinCC).
// t-541 (Nicolás's markup #2): re-pinned. The reconstructions of 0650744's file and of this
// one differ ONLY by t-541's hunks: t-528's two roster props and the ⧉ copy removed, and
// toolbarAtFoot handed to the terminal (the two reconstruction diffs are identical).
// t-549: the ARCHIVED list restores through ensureAgent: re-pinned (the value differs from HEAD's only by 22
// lines this unit inserts; checked at build time by repinCC).
// t-551 (the Pro Automations view drops the agent strip and the legacy title): re-pinned. The
// reconstructions of 5f1025c's file and of this one differ ONLY by t-551's 9 lines (the
// automationsView const and its comment, the header wrap, the title guard's added clause).
// t-559 S1 (the Pro Agents page header + search): re-pinned. R1/R5 now also carry t-559's
// agentQuery param/prop (stripping only t-517a's `tasks`), and the reconstructions of
// 04f8a98's file and of this one differ ONLY by t-559 S1's hunks: the agentQuery state +
// setAddAgentOpen, the floor branch in the Pro title block, FloorTab's agentQuery, shownAgents
// and the no-match line, agentMatchesQuery + AgentsPageHeader (checked with a line diff).
// t-559 S2 (the Pro orchestrator card): re-pinned. The card itself sits inside t-517a's own R4 region
// (it now wraps the stat-cards), so R4 strips it; the reconstructions of 5c781ab's file and of this one
// differ ONLY by t-559 S2's other hunks: FloorTab exported, the Edit state, the card's consts and
// renderGodEngine (god's engine row, moved out of his roster row and gated), Office's dispatch section
// wrapped `skin !== 'professional'` without the note that rendered nothing there, Select's optional
// label, and the card's style consts (checked with a line diff).
// t-559 S3 (pure refactor): re-pinned. The reconstructions of 6cb0a54's file and of this one differ
// by exactly two hunks: the row's controls block (153 lines) replaced by one <AgentFloorControls …/>
// call, and that component inserted before ArchivedSection with the SAME block inside (dedented
// 6 spaces, lastTool[a.id] passed in as lastToolName; checked verbatim). Both skins render
// byte-identically (t559-s3-agent-controls.test.cjs pins six renders).
// t-559 S4 (the Pro agent card grid): re-pinned. The reconstructions of 3e5c598's file and of this one
// differ ONLY by t-559 S4's hunks: the card state + setFullscreen; the viewOf/renderControls/renderAgentMeta
// helpers (viewOf holds the row's former number locals, unchanged); god filtered out of the Pro grid; the row
// element's card attribute/style ternary, Pro spacer and subline, Office-gated tool calls/limit/cwd; the Pro
// card foot (Context bar, restarting, restart-failed, Edit, Prompt, Edit panel) around the S3 controls; the
// AgentGrid wrapper; AgentContextBar/AgentGrid and the card styles (checked with a line diff). The t-532
// block is untouched, in place.
// t-559 S5 (Prompt opens the agent with its composer focused): re-pinned. The reconstructions of
// cc284e0's file and of this one differ by exactly two hunks: FloorTab's setFullscreen selector replaced
// by openAgentFromAgentsPage (+ a comment), and the card's Prompt onClick calling it (checked with a line diff).
const T1048 = require('./t1048-source-edits.cjs'); // t-1048 (NEWEST, undone first): god's own Claude account picker
const T937 = require('./t937-source-edits.cjs'); // t-937 (NEWEST, undone first): older models in their own <optgroup>
const T387 = require('./t387-source-edits.cjs'); // t-387 (NEWEST, undone first): the engine Select's ctx% comment
const T876 = require('./t876-source-edits.cjs'); // t-876/W1 (NEWEST, undone first): the terminal zoom moved out to TerminalZoomControl
const T772 = require('./t772-source-edits.cjs'); // t-772: its edits live INSIDE the TeamsPage blob t709b recorded
const T709B = require('./t709b-source-edits.cjs'); // t-709 S2: the Equipo page + the workers console's move into the Inbox
const T669 = require('./t669-source-edits.cjs'); // t-669: the RoutedMessagesFeed scroll-anchor it added
const T574 = require('./t574-source-edits.cjs'); // t-574: the CommandCenterPanel text it added
const T582 = require('./t582-source-edits.cjs'); // t-582: the CommandCenterPanel text it put in
const T582B = require('./t582b-source-edits.cjs'); // t-582b: extended pageFlows with `tasks`
const T580 = require('./t580-source-edits.cjs'); // t-580: the bar's two lines it changed
const T697 = require('./t697-source-edits.cjs'); // t-697: the fullscreen command center's zoom + exit moved to its header row
const T644 = require('./t644-source-edits.cjs'); // t-644: the pair became ONE ccNav mounted twice, plus the header-row zoom
const T641 = require('./t641-source-edits.cjs'); // t-641: the Inbox/Terminal pair added to the header row
const { makeReplaceOnce } = require('./replace-once.cjs'); // t-660: the shared reconstruction guard
const PRE_T517A_SHA256 = '7c47ae10bd1f633eaf8a30edeb1667c887671d9d6756861543f1f1a3d271e62d'; // sha256 of reconstructPreT517a(CommandCenterPanel.tsx): 242834d plus the later units' own lines, re-pinned by repinCC

// t-660: the guard lives in ONE place (test/replace-once.cjs), not a copy per harness. These files
// reconstruct THE SAME source, so they share the literals themselves - one edit to
// CommandCenterPanel.tsx can invalidate a literal in both at once. angela asked for the shared
// module on the t-656 pass; this is it. t-661: t532 now consumes it too, so the `where` argument
// below is the ONLY thing that keeps the two callers distinguishable - pinned by the teeth test at
// the bottom of this file and by its mirror image in t532-card-tail.
const replaceOnce = makeReplaceOnce('t-517a reconstructPreT517a()');

function reconstructPreT517a(source) {
  let s = source;
  // t-669 (newest edit to this file as of this card): its own module's header explains why its
  // undo runs first, ahead of every literal replacement below (its own new lines, not present
  // when any of these older literals were written).
  // t-718 is the NEWEST edit to this file, so its undo runs before every literal below. Same one
  // comment line, same reason, as t532-card-tail's copy of this step: t-718 re-anchored a citation
  // from its old line-number anchor to the code it points at. This harness also pins the WHOLE
  // reconstructed file by sha, so any byte in the file breaks it, comment included. Exact reverse
  // replacement to rebuild the historical bytes - never a skip, which would blind the harness to
  // this line permanently. replaceOnce THROWS on 0 or 2 matches, so it cannot drift in silence.
  // t-387 is the newest edit to this file, so its undo runs FIRST, ahead of every literal below.
  // One comment in the engine Select: it described the ctx% signal as something the god filter
  // required, which reads as enforcement; it never was. Same module t532 uses, which is where
  // the pair and the reason live. Registering an edit does not weaken this pin, it makes the
  // reconstruction true again.
  s = T1048.undo(s); // t-1048 is now the newest edit to this file: its undo runs before t-937's
  s = T937.undo(s); // t-937's undo runs before t-387's
  s = T387.undo(s);
  s = replaceOnce(s,
    '          (usePtyParser.ts, `if (isGod)`), and AgentDetailPanel returns\n',
    '          (usePtyParser.ts:155, `if (isGod)`), and AgentDetailPanel returns\n'
  );
  s = T772.undo(s); // t-772 FIRST of all: it edits the inside of the TeamsPage function t-709 S2 recorded whole
  s = T709B.undo(s); // t-709 S2 next: its title edit sits inside the line t-582 owns, so it has to go before t-582's undo
  s = T669.undo(s);
  // t-590 S12 (newest of all): the restart/resume/issues errors, the engine-switch caption and the model list's
  // "default" go back to their English literals, and the engineName helper goes.
  s = replaceOnce(s, "<optgroup key={preset.id} label={engineName(preset, t)}>", "<optgroup key={preset.id} label={preset.label}>");
  s = replaceOnce(s, "[engineName(providerPreset(godProvider), t), godModelLabel]", "[providerPreset(godProvider).label, godModelLabel]");
  s = replaceOnce(s, "{model.label}{isHarnessDefault ? ` \u00b7 ${t('commandCenter.harnessDefault')}` : ''}", "{model.label}{isHarnessDefault ? ' \u00b7 default' : ''}");
  s = replaceOnce(s, "setIssuesError(res.error ?? t('commandCenter.fetchIssuesFailed'));", "setIssuesError(res.error ?? 'Failed to fetch issues.');");
  s = replaceOnce(s, "if (!repo) { setIssuesError(t('commandCenter.noRepoSelected')); return; }", "if (!repo) { setIssuesError('No repo selected.'); return; }");
  s = replaceOnce(s, "action: provider === previousProvider ? t('common.restarting') : t('commandCenter.switchingTo', { engine: engineName(providerPreset(provider), t) })", "action: provider === previousProvider ? 'restarting\u2026' : `switching to ${providerPreset(provider).label}\u2026`");
  s = replaceOnce(s, "throw new Error(t('commandCenter.resumeRefused'));", "throw new Error('Resume was refused; no replacement session was accepted.');");
  s = replaceOnce(s, "if (!res.ok) throw new Error(res.error ?? t('commandCenter.restartFailed'));", "if (!res.ok) throw new Error(res.error ?? 'Restart failed.');");
  s = replaceOnce(s, "throw new Error(killed.error ?? t('commandCenter.couldNotStop'));", "throw new Error(killed.error ?? 'Could not stop the current process.');");
  s = replaceOnce(s, "giveUpOnResume(t('commandCenter.transcriptNotFound'));", "giveUpOnResume('Session transcript not found; current process was left running.');");
  s = replaceOnce(s, "giveUpOnResume(t('commandCenter.noSessionId'));", "giveUpOnResume('No recorded session ID; current process was left running.');");
  s = replaceOnce(s, "throw new Error(t('commandCenter.resumeOtherProvider'));", "throw new Error('Cannot resume a session through a different provider.');");
  s = replaceOnce(s, "/** An engine preset's name on screen (t-590 S12): a preset with a `labelKey` (Qwen's \"local available\" note,\n *  the generic \"Custom\") reads in the UI language; product names show as written. */\nfunction engineName(p: { label: string; labelKey?: string }, t: TFunction): string {\n  return p.labelKey ? t(p.labelKey) : p.label;\n}\n\nexport function FloorTab(", "export function FloorTab(");
  // R16 (Kelly's review on 3603317, t-588w, newest of all): FloorTab's dispatch()
  // goes back to its flat, try/catch-less shape (a rejected hive:send used to be
  // an unhandled rejection; now caught and surfaced via dispatchMsg).
  s = replaceOnce(s, 
    "    try {\n" +
    "      const res = await window.cth.hiveSend(\n" +
    "        { to: 'god', act: 'request', subject: t('commandCenter.taskFromHuman'), body: full },\n" +
    "        'human'\n" +
    "      );\n" +
    "      setDispatchText('');\n" +
    "      setDispatchMsg(res.ok\n" +
    "        ? suggested\n" +
    "          ? t('commandCenter.sentToWithSuggestion', { godName, name: suggested.name })\n" +
    "          : t('commandCenter.sentToMichael', { godName })\n" +
    "        : t('commandCenter.dispatchFailed', { error: res.error ?? '?' }));\n" +
    "    } catch (e) {\n" +
    "      // hive:send's own handler can REJECT the message (see hive.ts) — an invoke\n" +
    "      // rejection here must still surface, not vanish as an unhandled rejection\n" +
    "      // (Kelly's review on 3603317, same shape as the Inbox composer's own fix).\n" +
    "      setDispatchMsg(t('commandCenter.dispatchFailed', { error: String(e) }));\n" +
    "    }\n" +
    "    setTimeout(() => setDispatchMsg(null), 4000);\n" +
    "  };",
    "    const res = await window.cth.hiveSend(\n" +
    "      { to: 'god', act: 'request', subject: t('commandCenter.taskFromHuman'), body: full },\n" +
    "      'human'\n" +
    "    );\n" +
    "    setDispatchText('');\n" +
    "    setDispatchMsg(res.ok\n" +
    "      ? suggested\n" +
    "        ? t('commandCenter.sentToWithSuggestion', { godName, name: suggested.name })\n" +
    "        : t('commandCenter.sentToMichael', { godName })\n" +
    "      : t('commandCenter.dispatchFailed', { error: res.error ?? '?' }));\n" +
    "    setTimeout(() => setDispatchMsg(null), 4000);\n" +
    "  };"
  );
  // R15 (t-590 review note on this file, newest of all): the model-select fallback
  // word goes back to its old hardcoded English literal (Oscar's t-590 review found
  // it; this file isn't one t-590 itself touches, so it waited for this commit).
  s = replaceOnce(s, "a.model ?? t('commandCenter.current')", "a.model ?? 'current'");
  // t-392c: the degraded badge on the floor cards goes back out.
  s = replaceOnce(s, "              {a.degraded && <span data-degraded title={a.degraded.message} style={{ fontFamily: 'var(--cth-font-display)', fontSize: 7, lineHeight: '11px', background: 'var(--cth-coral)', color: 'var(--cth-ink-900)', padding: '1px 4px 0', flexShrink: 0 }}>{t('agentCard.degraded')}</span>}\n", '');
  // R14 (t-588, Dwight's QA B4/B5/B7/B12, newest of all): the two new top-of-file
  // type-only imports (TFunction for relativeTime/inboxWho, AgentCharacterName for
  // the avatar) go back out — they didn't exist before this round of fixes.
  s = replaceOnce(replaceOnce(s, "import type { TFunction } from 'i18next';\n", ''), "import type { AgentCharacterName } from '@/scene/office/characterNames';\n", '');
  // R13 (t-588 stage 2a, Kelly's QA note, newest of all): FloorTab's godName fallback
  // goes back to its old hardcoded English literal (t-590 slice 1 translated the other
  // 9 sites; this one, in a file t-590 doesn't own, waited for t-588's own next commit).
  s = replaceOnce(s, "agents.find((a) => a.isGod)?.name ?? t('common.orchestrator');", "agents.find((a) => a.isGod)?.name ?? 'the orchestrator';");
  // R12 (t-582b, newest first): tasks leaves the pageFlows set (and its comment reverts to t-582's).
  s = T876.undo(s); // t-876/W1 FIRST (newest): the header-row zoom returns to its own inline ccZoom block
  s = T697.undo(s); // then t-697: the fullscreen zoom + exit leave the header row, the toolbar returns
  s = T644.undo(s); // then t-644: the header-row zoom goes, and the pair returns to its t-641 shape
  s = T641.undo(s); // then t-641: the Inbox/Terminal pair leaves the header row
  s = T582B.undo(s);
  // R11 (t-582): the shared Pro page header and the frame line go back out.
  s = T582.undo(s);
  // R10 (t-580, newest first): the bar's token count goes back to its inline sum.
  s = T580.revert(s);
  // R9 (t-574): the non-agent strip gate goes back out.
  s = replaceOnce(replaceOnce(replaceOnce(s, '\n' + T574.NEW_TABS, ''), T574.NEW_CONST, ''), '{!noAgentStrip && (', '{!automationsView && (');

  // R1: FloorTab's signature gained a `tasks` param. (t-559 S1 later added its own
  // `agentQuery` param after it; only t-517a's `tasks` is stripped here, so the
  // reconstruction keeps t-559's addition and the pin below covers it.)
  s = replaceOnce(s, 
    "function FloorTab({ seed, tasks, agentQuery = '' }: { seed: { text: string; seq: number }; tasks: HiveTask[]; agentQuery?: string }) {",
    "function FloorTab({ seed, agentQuery = '' }: { seed: { text: string; seq: number }; agentQuery?: string }) {"
  );

  // R2: FloorTab gained its own `const skin = useAppSkin();`.
  s = replaceOnce(s, 
    "const rtl = useRtl();\n  const skin = useAppSkin();\n  const agents = useStore((s) => s.agents);\n  const godName",
    "const rtl = useRtl();\n  const agents = useStore((s) => s.agents);\n  const godName"
  );

  // R3: the derived stat-card numbers, a pure contiguous addition right
  // before FloorTab's `return (`.
  {
    const start = s.indexOf('  // t-517a (B1, t512-backlog-jim.md item 4):');
    const end = s.indexOf('  return (\n', start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R3 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R4: the stat-cards JSX itself, a pure contiguous addition right before
  // the pre-existing dispatch Section. The end marker keeps its own leading
  // indentation (6 spaces) so the slice doesn't eat the ORIGINAL indent of
  // the Section line along with the inserted block.
  {
    const start = s.indexOf('      {/* t-517a (Pro only):');
    const end = s.indexOf('      ' + dispatchMarker, start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R4 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R5: the FloorTab call site gained the `tasks` prop, plus an explanatory
  // comment above it. (t-559 S1's `agentQuery` prop after it is kept, as in R1.)
  s = replaceOnce(s, 
    "        {/* t-517a: the same tasks array the header's own live subtitles read\n" +
    "            from (one poll, not a second one inside FloorTab — see t-516's\n" +
    "            C1 note about not re-quadrupling the hiveTasks poller). FloorTab\n" +
    "            derives its own stat-card numbers from it via the SAME exported\n" +
    "            taskCounts/waitsOnHuman, never a re-typed filter. */}\n" +
    "        {tab === 'floor' && <FloorTab seed={dispatchSeed} tasks={headerTasks} agentQuery={agentQuery} />}",
    "        {tab === 'floor' && <FloorTab seed={dispatchSeed} agentQuery={agentQuery} />}"
  );

  // R6: the new StatCard component, a pure contiguous addition right before
  // the pre-existing `Section` helper.
  {
    const start = s.indexOf('/** t-517a: one of the 4 sec-15 orchestrator stat-cards');
    const end = s.indexOf('function Section({ title, children }');
    assert.ok(start !== -1 && end !== -1 && start < end, 'R6 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R7 (t-532): the Pro card tails, three pure additions OUTSIDE every t-517a
  // region: the hook's import, its one call in FloorTab, and the Pro-only card
  // block after each agent's cwd line. Stripped here (same markers as
  // t532-card-tail.test.cjs) rather than re-pinning, so this pin still proves
  // that nothing else in the file moved.
  s = replaceOnce(s, "import { useTerminalTails } from '@/hooks/useTerminalTails';\n", '');
  {
    const start = s.indexOf('  // t-532: the live terminal tail of every agent card, Pro only (see\n');
    const endMark = "skin === 'professional');\n";
    const end = s.indexOf(endMark, start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R7 hook markers must be found');
    s = s.slice(0, start) + s.slice(end + endMark.length);
  }
  {
    const start = s.indexOf("            {/* t-532 (Pro only): the agent's ticket in mono");
    const endMark = '            })()}\n';
    const end = s.indexOf(endMark, start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R7 block markers must be found');
    s = s.slice(0, start) + s.slice(end + endMark.length);
  }

  // R8 (t-566 S1, t-588): the panel's own-header set goes back to t-551's line (Automations only).
  s = replaceOnce(s, 
    "  // t-566 S1: the Pro Tasks page is the same kind of screen: TasksKanban's own row is its header.\n" +
    "  // t-588: 'human' joins them — under Pro it is the Inbox screen (InboxScreen, own header + ASK ME\n" +
    "  // as its first inner tab), not the generic non-agent header below. Office keeps the plain 'ask me' tab.\n" +
    "  const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || tab === 'human');\n",
    "  const automationsView = skin === 'professional' && tab === 'triggers';\n"
  );

  // R9 (t-588, extended by stage 2a's perf fix + B11): the body switch for 'human'
  // goes back to its one unconditional line (Office's own AskMeTab, no InboxScreen yet).
  s = replaceOnce(s, 
    "        {/* t-588: under Pro, ASK ME lives inside the Inbox screen (its own header + inner-tab\n" +
    "            switcher); Office keeps the plain tab, unchanged. */}\n" +
    "        {tab === 'human' && skin !== 'professional' && <AskMeTab />}\n" +
    "        {/* t-588 (Dwight's QA B11): two CommandCenterPanel instances are mounted at once under\n" +
    "            Pro whenever a god's fullscreen overlay is open (this docked one, covered behind it,\n" +
    "            per AgentDetailPanel.tsx + FullscreenTerminal.tsx's own pre-existing design) — the\n" +
    "            SAME isFullscreenedHere flag the terminal tab already uses to skip its own live\n" +
    "            resource (PtyTerminalView) on the covered instance. InboxScreen's own poll needed\n" +
    "            the same gate: nothing visible is lost (the docked body is genuinely covered by the\n" +
    "            overlay's z-index), and the covered instance stops polling entirely. */}\n" +
    "        {tab === 'human' && skin === 'professional' && !isFullscreenedHere && (\n" +
    "          <InboxScreen\n" +
    "            subtitle={screenSubtitle()}\n" +
    "            godName={headerAgents.find((a) => a.isGod)?.name ?? t('common.orchestrator')}\n" +
    "            askMeWaitingCount={headerWaitingCount}\n" +
    "          />\n" +
    "        )}\n",
    "        {tab === 'human' && <AskMeTab />}\n"
  );

  // R10 (t-588): the Inbox screen itself, a pure contiguous addition beside FusedMemoryScreen.
  {
    const start = s.indexOf('// ─── Inbox (Pro) ───');
    const end = s.indexOf('/** t-520 stage 4 (§D.4, sec-05\'s WHOSE MEMORY panel)');
    assert.ok(start !== -1 && end !== -1 && start < end, 'R10 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  return s;
}

test('t-660/t-661: reconstructPreT517a() cannot drift silently - a literal that stops matching THROWS, and the throw names THIS harness', () => {
  // t-661, the mirror of t532-card-tail's half: now that both harnesses share ONE implementation,
  // the `where` argument is all that distinguishes them, and a label that is wrong (or absent) makes
  // every mutation proof in these files unreadable - the failure would name the wrong harness and
  // still look like a result of the right shape. That is not hypothetical: it is precisely how a
  // t-660 mutation produced a textbook 11/11 -> 9/11 while the throw came from t-582's undo().
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /t-517a reconstructPreT517a\(\)/,
    'the shared guard says WHICH harness drifted - this one');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), (e) => !/t-532 strip/.test(e.message),
    "and never attributes this file's drift to the other consumer");
  // Same guard, same reason as t-656 put on t532: String.replace with a non-matching literal returns
  // the input unchanged and says nothing, so the reconstruction drifts and only the sha complains,
  // about nothing in particular. Pinned both ways so it cannot rot into a decoration.
  assert.equal(replaceOnce('abc', 'b', 'B'), 'aBc', 'the normal case still replaces');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /matched 0 times/, 'a literal that stopped matching is LOUD');
  assert.throws(() => replaceOnce('aa', 'a', 'x'), /matched 2 times/, 'an ambiguous literal is LOUD too');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /newest undo must come first/, 'and it says what usually caused it');
  assert.equal(replaceOnce('a-b', '-', '\$&'), 'a\$&b', 'the replacement is literal, not a $-pattern (function form)');
});

test('t517a: stripping every t-517a edit reconstructs 242834d byte-for-byte (Office/chill untouched)', () => {
  const reconstructed = reconstructPreT517a(src);
  assert.equal(sha256(reconstructed), PRE_T517A_SHA256,
    'if this fails because of a LATER, legitimate change to the same region, update the pin deliberately (see t-511 stage1->stage3 precedent) rather than treat it as a false alarm');
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('t517a NEGATIVE CONTROL: without the skin gate, the cards would also show under Office', () => {
  const guardIdx = jsxBlock.indexOf("{skin === 'professional' && (");
  assert.ok(guardIdx !== -1, 'the real guard must be present');
  const tampered = jsxBlock.slice(0, guardIdx) + jsxBlock.slice(guardIdx + "{skin === 'professional' && (".length);
  assert.doesNotMatch(tampered, /skin === 'professional'/,
    'sanity: the tampered copy really has no skin gate left');
});

test('t517a NEGATIVE CONTROL: reconstruction is sensitive to a real edit OUTSIDE the stripped regions (proves it is not vacuously true)', () => {
  // Tamper something that survives every strip/replace above untouched (the
  // pre-existing AGENTS section title, far from every t-517a marker used in
  // reconstructPreT517a) — a change here can ONLY be caught if the
  // reconstruction is a real byte comparison, not a no-op.
  const tamperedSrc = src.replace(
    "<Section title={t('commandCenter.agents')}>",
    "<Section title={t('commandCenter.agentsTAMPERED')}>"
  );
  const reconstructed = reconstructPreT517a(tamperedSrc);
  assert.notEqual(sha256(reconstructed), PRE_T517A_SHA256,
    'a real change outside the intended edits must NOT reconstruct to the pinned baseline');
});
