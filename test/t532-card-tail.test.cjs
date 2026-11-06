'use strict';

/**
 * t-532 stage 2 — the Pro monitor's agent cards render the ticket in mono, the
 * frames' "N tok" chip and a live 3-line terminal tail. Pro only: everything
 * else in CommandCenterPanel.tsx is byte-identical to the file this stage was
 * built on (sha256 below, of fac2fc7's CommandCenterPanel.tsx).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/CommandCenterPanel.tsx'), 'utf8');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// t-524 stage 2 fix: god's "recover…" in CommandCenterPanel: re-pinned (the value differs from HEAD's only by 9
// lines this unit inserts; checked at build time by repinCC).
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
// reconstructions of 5f1025c's file and of this one differ ONLY by t-551's 9 lines.
// t-559 S1 (the Pro Agents page header + search): re-pinned. strip(04f8a98's file) and
// strip(this file) differ ONLY by t-559 S1's hunks: the agentQuery state + setAddAgentOpen,
// the floor branch in the Pro title block, FloorTab's agentQuery prop and param, shownAgents
// and the no-match line, agentMatchesQuery + AgentsPageHeader (checked with a line diff).
// t-559 S2 (the Pro orchestrator card): re-pinned. strip(5c781ab's file) and strip(this file) differ
// ONLY by t-559 S2's hunks: the orchestrator card around the stat-cards, FloorTab exported, the Edit
// state, the card's consts and renderGodEngine, god's engine row gated out of his Pro roster row, Office's
// dispatch section wrapped without its null-rendering note, Select's optional label, the style consts.
// t-559 S3 (pure refactor): re-pinned. strip(6cb0a54's file) and strip(this file) differ by exactly
// two hunks: the row's controls block replaced by one <AgentFloorControls …/> call, and the component
// holding the same block (dedented, lastToolName passed in; checked verbatim).
// t-559 S4 (the Pro agent card grid): re-pinned. strip(3e5c598's file) and strip(this file) differ ONLY by
// t-559 S4's hunks (the row becomes a Pro card around the untouched t-532 block: helpers, god filter,
// card style/subline/foot/Edit panel, Office-gated meta, AgentGrid, AgentContextBar, styles; checked with a
// line diff: every removed line moved into viewOf/renderControls or an Office gate).
// t-559 S5: re-pinned. strip(cc284e0's file) and strip(this file) differ by exactly two hunks: the
// setFullscreen selector replaced by openAgentFromAgentsPage, and the card's Prompt onClick calling it.
const PRE_T532_SHA256 = '69fe44996da40cec1f27782a9826e0074a2b39f721fcdda735ed5d3f120b5c24';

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
const { makeReplaceOnce } = require('./replace-once.cjs'); // t-660/t-661: the shared reconstruction guard
const IMPORT = "import { useTerminalTails } from '@/hooks/useTerminalTails';\n";
const HOOK_START = '  // t-532: the live terminal tail of every agent card, Pro only (see\n';
const BLOCK_START = '            {/* t-532 (Pro only): the agent\'s ticket in mono';
const BLOCK_END = '            })()}\n';

function region(s, startMark, endMark) {
  const a = s.indexOf(startMark);
  assert.ok(a >= 0, `missing ${startMark.slice(0, 40)}`);
  const b = s.indexOf(endMark, a);
  assert.ok(b > a, 'unterminated region');
  return [a, b + endMark.length];
}
/**
 * t-656 (the defect this file taught the floor), now t-661: every replacement below matches a whole
 * block of CommandCenterPanel.tsx BY LITERAL TEXT. A String.replace whose literal stops matching is a
 * SILENT NO-OP - no throw, no warning - so the reconstruction simply drifts and the only symptom is a
 * sha mismatch at the bottom of the file, pointing nowhere. That is how t-644 broke this: it edited
 * the Pro InboxScreen call site, one of these literals stopped matching, and the failure named
 * nothing. replaceOnce() turns that whole class LOUD, and it names the literal that moved.
 *
 * The guard's body used to be COPIED here. It now comes from test/replace-once.cjs, which t517a also
 * consumes - the two harnesses reconstruct the SAME source file and therefore share the literals
 * themselves, so one edit to CommandCenterPanel.tsx can invalidate a literal in both at once. Read
 * that module for the full reasoning and for the rule the message states when it throws.
 *
 * THE ARGUMENT BELOW IS LOAD-BEARING, not a caption: it is the ONLY thing that keeps the two callers
 * distinguishable once they share one implementation, and it is pinned by the teeth test at the
 * bottom of both files. A shared guard that cannot say which harness is speaking is an instrument
 * that can lie about who is speaking - which is exactly how a mutation on t-660 produced a perfect
 * 11/11 -> 9/11 and proved nothing, because the throw came from a DIFFERENT module than the one
 * under test. Right number, wrong reason. If you add a third consumer, give it its own label and add
 * its own half of that teeth test in the SAME card.
 */
const replaceOnce = makeReplaceOnce('t-532 strip()');

function strip(s) {
  // Undo the newest card first, so every older literal gets exactly the text it was written
  // against; a String.replace whose literal no longer matches is a SILENT no-op, which is why
  // this order matters. t-669 rebases ON TOP of t-697 (t-697 landed on main first), so in the
  // real file t-669's edits are the newest and are undone first. t-697 is undone next: it edits
  // text t-644 recorded (the ccZoom gate), so it must go before t-644's undo, or t-644's undo
  // would look for a literal that no longer exists. Then t-644, before the verbatim replacements
  // below, one of which is the Pro InboxScreen call site that t-644 edited (it passes the
  // Inbox/Terminal pair in as `nav`) — leaving t-644 in that chain made this reconstruction drift
  // with nothing to show for it.
  // t-718 is the NEWEST edit to this file, so its undo runs before every literal below.
  // It is one comment line: t-718 replaced the old line-number anchor with the code it
  // points at, because a line number does not travel with the code. This harness pins the WHOLE
  // reconstructed file by sha, not just the t-532 regions, so ANY byte anywhere in the file breaks
  // it - a comment exactly as much as code. That is the real lesson here: this assertion reads as
  // "removing t-532's edits rebuilds fac2fc7", but it can only stay true while NO other card ever
  // touches the file; it silently conflates "t-532's edits" with "every edit since fac2fc7".
  // Registering t-718's line does not weaken the pin, it makes it true again.
  // Exact reverse replacement, never a skip: a skip would stop the harness from looking at this
  // line forever, which is the lax direction, and it would be papering over a red rather than
  // reconstructing the bytes. replaceOnce THROWS on 0 or 2 matches, so this cannot rot silently.
  // t-387 is the newest edit to this file, so its undo runs FIRST. One comment: the engine
  // Select's docstring described the ctx% signal as something the god filter required, which
  // reads as enforcement; it never was. Its module explains the pair, why there is only one,
  // and why the labels above are not the order — the order of these calls is.
  s = T1048.undo(s); // t-1048 is now the newest edit to this file: its undo runs before t-937's
  s = T937.undo(s); // t-937's undo runs before t-387's
  s = T387.undo(s);
  s = replaceOnce(s,
    '          (usePtyParser.ts, `if (isGod)`), and AgentDetailPanel returns\n',
    '          (usePtyParser.ts:155, `if (isGod)`), and AgentDetailPanel returns\n'
  );
  s = T876.undo(s); // t-876/W1 FIRST of all: the header-row zoom returns to its own inline ccZoom block
  s = T772.undo(s); // then t-772: it edits the inside of the TeamsPage function t-709 S2 recorded whole
  s = T709B.undo(s); // t-709 S2 next: its title edit sits inside the line t-582 owns
  s = T669.undo(s);
  s = T697.undo(s);
  s = T644.undo(s);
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
  // Kelly's review on 3603317 (t-588w, newest of all): FloorTab's dispatch() goes
  // back to its flat, try/catch-less shape.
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
  // t-590 review note on this file (newest of all): the model-select fallback word
  // goes back to its old hardcoded English literal (Oscar's t-590 review found it;
  // this file isn't one t-590 itself touches, so it waited for this commit).
  s = replaceOnce(s, "a.model ?? t('commandCenter.current')", "a.model ?? 'current'");
  // t-392c: the degraded badge on the floor cards goes back out.
  s = replaceOnce(s, "              {a.degraded && <span data-degraded title={a.degraded.message} style={{ fontFamily: 'var(--cth-font-display)', fontSize: 7, lineHeight: '11px', background: 'var(--cth-coral)', color: 'var(--cth-ink-900)', padding: '1px 4px 0', flexShrink: 0 }}>{t('agentCard.degraded')}</span>}\n", '');
  // t-588 (Dwight's QA B4/B5/B7/B12, newest of all): the two new top-of-file type-only
  // imports (TFunction, AgentCharacterName) go back out — they didn't exist before this round.
  s = replaceOnce(replaceOnce(s, "import type { TFunction } from 'i18next';\n", ''), "import type { AgentCharacterName } from '@/scene/office/characterNames';\n", '');
  // t-588 (stage 1): FloorTab's godName fallback goes back to its hardcoded English
  // literal (t-590 slice 1 translated the other 9 sites; this one waited for t-588's own commit).
  s = replaceOnce(s, "agents.find((a) => a.isGod)?.name ?? t('common.orchestrator');", "agents.find((a) => a.isGod)?.name ?? 'the orchestrator';");
  // t-588: the Inbox screen (InboxScreen, ASK ME as its first inner tab) undone —
  // the body-switch back to its one unconditional AskMeTab line, the automationsView line back to
  // t-566 S1's (tasks only, no 'human'), and the InboxScreen definition itself removed.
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
  s = replaceOnce(s, 
    "  // t-566 S1: the Pro Tasks page is the same kind of screen: TasksKanban's own row is its header.\n" +
    "  // t-588: 'human' joins them — under Pro it is the Inbox screen (InboxScreen, own header + ASK ME\n" +
    "  // as its first inner tab), not the generic non-agent header below. Office keeps the plain 'ask me' tab.\n" +
    "  const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || tab === 'human');\n",
    "  // t-566 S1: the Pro Tasks page is the same kind of screen: TasksKanban's own row is its header.\n" +
    "  const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks');\n"
  );
  {
    const start = s.indexOf('// ─── Inbox (Pro) ───');
    const end = s.indexOf('/** t-520 stage 4 (§D.4, sec-05\'s WHOSE MEMORY panel)');
    assert.ok(start !== -1 && end !== -1 && start < end, 't-588 InboxScreen markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }
  s = T641.undo(s); // t-641: the Inbox/Terminal pair leaves the header row
  s = T582B.undo(s); // t-582b first (newest): tasks leaves the pageFlows set, comment reverts to t-582's
  s = T582.undo(s); // then t-582, then t-580's revert, then t-574's
  s = T580.revert(s); // t-580 first (newest): the bar's token count back to its inline sum
  s = replaceOnce(replaceOnce(replaceOnce(s, '\n' + T574.NEW_TABS, ''), T574.NEW_CONST, ''), '{!noAgentStrip && (', '{!automationsView && ('); // t-574 first
  let out = replaceOnce(replaceOnce(s, IMPORT, ''), "  // t-566 S1: the Pro Tasks page is the same kind of screen: TasksKanban's own row is its header.\n  const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks');\n", "  const automationsView = skin === 'professional' && tab === 'triggers';\n"); // t-566 S1: the own-header line back to t-551's
  const [h0, h1] = region(out, HOOK_START, "skin === 'professional');\n");
  out = out.slice(0, h0) + out.slice(h1);
  const [b0, b1] = region(out, BLOCK_START, BLOCK_END);
  return out.slice(0, b0) + out.slice(b1);
}
const block = () => { const [a, b] = region(src, BLOCK_START, BLOCK_END); return src.slice(a, b); };
const floorTab = () => src.slice(src.indexOf('function FloorTab('), src.indexOf('// ─── ', src.indexOf('function FloorTab(')) >>> 0 || undefined);

test('t532: stripping every t-532 edit reconstructs fac2fc7\'s CommandCenterPanel.tsx byte-for-byte (other skins untouched)', () => {
  assert.equal(sha256(strip(src)), PRE_T532_SHA256);
});

test('t532 NEGATIVE CONTROL: the reconstruction notices an edit outside the t-532 regions', () => {
  const touched = src.replace("{t('commandCenter.agents')}", "{t('commandCenter.agents') + ''}");
  assert.notEqual(touched, src, 'the control edit must land');
  assert.notEqual(sha256(strip(touched)), PRE_T532_SHA256);
});

test('t-656/t-661: strip() cannot drift silently - a literal that stops matching THROWS, and the throw names THIS harness', () => {
  // The defect this replaces: String.replace with a non-matching literal returns the input unchanged
  // and says nothing, so the reconstruction drifts and only the sha at the end complains, about
  // nothing in particular. Proven both ways here so the guard cannot rot into a decoration.
  //
  // t-661 adds the half the shared module made necessary: the message must name THIS harness.
  // t517a's copy of this test asserts the mirror image, so the pair fails if the two labels are ever
  // swapped, dropped, or collapsed into one - which no single-file test can detect, and which is the
  // seam that let a mutation on t-660 look like proof while the throw came from t-582's undo().
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /t-532 strip\(\)/,
    'the shared guard says WHICH harness drifted - this one');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), (e) => !/t-517a/.test(e.message),
    "and never attributes this file's drift to the other consumer");
  assert.equal(replaceOnce('abc', 'b', 'B'), 'aBc', 'the normal case still replaces');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /matched 0 times/, 'a literal that stopped matching is LOUD');
  assert.throws(() => replaceOnce('aa', 'a', 'x'), /matched 2 times/, 'an ambiguous literal is LOUD too');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /newest undo must come first/, 'and it says what usually caused it');
  // \$ patterns in the replacement are inert (the function form), so a literal containing $& or $' is safe
  assert.equal(replaceOnce('a-b', '-', "\$&"), "a\$&b", 'the replacement is taken literally, not as a $-pattern');
});

test('t532: the card block renders only under the Pro skin', () => {
  assert.ok(block().includes("{skin === 'professional' && (() => {"));
});

test('t532: the tails poll only under Pro, from inside FloorTab', () => {
  const ft = floorTab();
  assert.match(ft, /const terminalTails = useTerminalTails\(agents\.flatMap\(\(a\) => \(a\.ptyId \? \[a\.ptyId\] : \[\]\)\), skin === 'professional'\);/);
});

test('t532: each card reads the tail of ITS OWN pty, never a neighbour\'s', () => {
  assert.match(block(), /const tail = a\.ptyId \? terminalTails\[a\.ptyId\] \?\? \[\] : \[\];/);
});

test('t532: the ticket is the agent\'s own card in progress on the task board, shown as "id title"', () => {
  const b = block();
  assert.match(b, /tasks\.find\(\(tk\) => tk\.assignee === a\.id && tk\.status === 'doing'\)/);
  assert.match(b, /\{ticket\.id\} \{ticket\.title\}/);
  assert.match(b, /fontFamily: 'var\(--cth-font-mono\)', fontSize: 11/);
});

test('t532: the "N tok" chip shows the same per-agent token number the card already computes', () => {
  assert.match(block(), /\{fmtTokens\(tokens\)\} \{t\('costHud\.tok'\)\}/);
});

test('t532: the tail box is 3 lines tall, plain text, and no terminal is built for it', () => {
  const b = block();
  assert.match(b, /height: 46, boxSizing: 'border-box', padding: '2px 6px'/);
  assert.match(b, /lineHeight: '14px'/);
  assert.match(b, /\{tail\.join\('\\n'\)\}<\/pre>/);
  assert.doesNotMatch(b, /acquireTerminal|new Terminal|PtyTerminalView|dangerouslySetInnerHTML/);
});

test('t532: no Prompt button and no "Add a ticket" (left out, as god confirmed)', () => {
  assert.doesNotMatch(block(), /Prompt|addTicket|Add a ticket/);
});

test('t532: every label reuses an existing i18n key (no new strings for ar/zh to chase)', () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  assert.equal(typeof en.commandCenter.tabs.terminal, 'string');
  assert.equal(typeof en.costHud.tok, 'string');
  const keys = [...block().matchAll(/t\('([^']+)'\)/g)].map((m) => m[1]);
  assert.deepEqual(keys.sort(), ['commandCenter.tabs.terminal', 'costHud.tok']);
});
