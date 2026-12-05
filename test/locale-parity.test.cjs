'use strict';

/**
 * Every locale must carry EXACTLY the key tree of `en.json` — not a key more,
 * not a key less.
 *
 * A missing key does not crash: i18next falls back to English, so half a
 * translation looks like a finished one with a few stubborn English lines, and
 * nobody can tell "not translated yet" from "translated back into English on
 * purpose". An EXTRA key is worse in the other direction: it is dead weight that
 * looks like coverage, and it survives every future rename of the real key.
 *
 * COMPARED BY FULL KEY PATH, NEVER BY COUNT. Two locales can hold the same
 * number of keys and still differ — one missing and one invented cancel out
 * perfectly in a total. This suite has already been bitten by a count that
 * hid a difference, so the assertion names the paths.
 *
 * This guard must be GREEN at all times — a red here is a real fault, never
 * "translation in progress". `es-AR.json` started as a byte copy of `en.json`,
 * so the tree matched from the first commit and stays matched while strings are
 * translated in place. Translation progress is a different number — how many
 * es-AR values still equal en's — and it is read as a report, not asserted here:
 * a test that stayed red for a whole translation would teach everyone to ignore
 * red. The one-liner lives in `docs/ES-AR-VOICE.md`, under "El guard".
 *
 * WHAT IT DOES NOT CHECK: that the Spanish is good Spanish, or that a string was
 * translated at all rather than left in English. Parity is structure. Meaning is
 * read by a person — and for this fork, by its owner.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
const read = (code) => JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8'));

/** Every leaf path in the tree, dotted: `settings.general.homeFolder`. */
function keyPaths(node, prefix = '') {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return [prefix];
  return Object.entries(node).flatMap(([k, v]) => keyPaths(v, prefix ? `${prefix}.${k}` : k));
}

const EN = read('en');
const EN_KEYS = keyPaths(EN).sort();

/** The locales on disk, minus English itself — derived, so a new locale file is
 *  covered the moment it is dropped in and cannot be forgotten here. */
const LOCALES = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -'.json'.length))
  .filter((code) => code !== 'en')
  .sort();

test('English itself is a sane baseline: keys, sections, and no empty strings', () => {
  // 1175 → 1183 (t-437): six keys that stated one platform's thing on every
  // platform were split into per-platform variants (+8). Deliberate, not silent.
  // 1183 → 1207, 47 → 48 sections (t-472): QuitWarningModal's hard-coded English
  // moved into the new `quitWarning` section (+24).
  // 1207 → 1229, 48 → 49 (t-472, audit #7): the update toast and title-bar badge
  // moved into the new `updates` section (+22).
  // 1229 → 1247, 49 → 50 (t-472, audit #10): the App shell's header tooltips,
  // placeholder panels and IDE loading fallback moved into `appShell` (+18).
  // 1247 → 1248, 50 → 51 (t-472 addendum): EditAgentModal's title, `editAgent`.
  // 1248 → 1270, 51 → 52 (t-474): the update chip's labels/titles and the per-OS install
  // steps moved out of shared/updateState.ts into `updateState` (+22).
  // 1270 → 1275 (t-475): the rest of EditAgentModal, 5 new editAgent keys; the other
  // 15 strings reuse addAgent.* / common.* (one concept, one word).
  // 1275 → 1277 (t-479): focus mode's header edit button — its tooltip + aria-label
  // moved out of hard-coded English into fullscreenTerminal.* (+2).
  // 1277 → 1300 (t-481): Claude accounts — the new `settings.claudeAccounts`
  // block (17 keys incl. nested `login`, +1 nav label), the Add/Edit account
  // picker (`addAgent.account`/`accountDefault`, reused by both modals), and
  // Edit's new-session warning (`editAgent.confirmAccountChange`), plus
  // `common.loading` (+23, no new top-level section — all nested in existing
  // ones).
  // 1300 → 1329, 52 → 53 (t-477 stage 1): the floor backup section, `floorBackup` (+29).
  // 1329 → 1338 (t-484): Settings' Claude-only accounts section became a general
  // `settings.accounts` one (9 new keys incl. nested `login`); `settings.nav.
  // claudeAccounts` was renamed to `settings.nav.accounts` in place (net 0);
  // `settings.claudeAccounts.*` itself is untouched — no new top-level section.
  // 1338 → 1341 (t-487): sourced signals for grok/opencode/copilot/gemini added
  // no new keys of their own (pure data-table entries, not UI strings), but the
  // UI gained Crush's distinct no-login state, Copilot's TUI-internal /login
  // hint, and the per-agent-home caveat note (+3, all nested in the existing
  // `settings.accounts` section — no new top-level section).
  // 1341 → 1352 (t-477 stage 2): `floorBackup` gains merge/replace, the pre-restore
  // backup messages and the first-run wizard's import entry (+11, same section).
  // 1352 → 1353 (t-494): the office-theme switch names the agent whose terminal
  // would not close, `officeTheme.switchAbortedAgent` (+1, same section).
  // 1353 → 1368, 53 → 54 (t-496): the direct agent delete, its confirm and
  // buttons, the new `deleteAgent` section (+15).
  // 1368 → 1377, 54 → 55 (t-499): the Knight Rider info card, `knightRider` —
  // the 8 roles as Nicolás's sheet prints them + the portrait's alt text (+9).
  // 1377 → 1378 (t-493 stage B): the Pro nav rail's disabled tooltip when no
  // god is running, `fullscreenTerminal.noGodForNav` (+1, same section).
  // 1378 → 1391 (t-477 stage 3): `floorBackup` gains the opt-in content boxes —
  // memories, board, tasks — on export and import, and their messages (+13, same section).
  // 1391 → 1394 (t-509): the Pro rail's 3 micro-labeled groups (O2) —
  // `fullscreenTerminal.navGroupWork/Memory/Floor` (+3, same section).
  // 1394 → 1404 (t-511 stage 1, O3): a static subtitle per non-terminal screen,
  // `commandCenter.screenSubtitle` — one entry per GLOBAL_NAV_TABS key (+10,
  // same section).
  // 1404 → 1406 (t-511 stage 2, O3): the agent chip's aria labels,
  // `commandCenter.agentChipAria` / `agentChipPopoverAria` (+2, same section).
  // 1406 → 1407 (t-511 stage 3, O3): the floor screen's conditional breaker
  // suffix, `commandCenter.screenSubtitle.floorBreakerArmedSuffix` (+1, same
  // section — tasks/human/floor/triggers went from static to live text but
  // kept their existing keys, so no other count change).
  // 1407 → 1417 (t-517a, B1, t512-backlog-jim.md item 4): the sec-15 monitor
  // stat-cards, `commandCenter.statCards.*` — 10 keys (+10, same section).
  // 1417 → 1421 (t-521): one effect line per consequence surface —
  // `commandCenter.dispatchEffect`, `quitWarning.warn.effect`,
  // `floorBackup.replaceEffect` — and the Pro composer's fixed
  // `queueComposer.deliveryHint` (+4, all in existing sections).
  // 1421 → 1424 (t-517b, S3, t512-backlog-jim.md item 7): the kanban
  // agent-filter chips, `kanban.filterGroupAria`/`filterAll`/`filterArchived`
  // (+3, same section).
  // 1424 → 1427 (t-520 stage 1): the Pro Memory screen's Graph | List switcher,
  // `commandCenter.memoryViews.label`/`graph`/`list` (+3, same section).
  // 1427 → 1448, 55 → 56 sections (t-524 stage 2): the Recover modal, `recoverAgent.*`
  // (21 keys in a new section).
  // 1448 → 1449 (t-520 stage 2): the Pro Memory screen's header count,
  // `commandCenter.memoryHeader` (+1, same section).
  // 1449 → 1453 (t-533, B3, t512-backlog-jim.md item 6): the triggers
  // channel status lines (`triggersTab.channelWebhooks`/`channelSlack`) and
  // the ask-me rail badge's aria label
  // (`fullscreenTerminal.askMeWaitingAria`/`askMeWaitingAriaPlural`) (+4,
  // both existing sections).
  // 1453 → 1460 (t-535, t512-backlog-jim.md item 12): the Pro skills grid's seven
  // skillsTab.* keys (badgeSkill/thisMachine/foundOnMachine/onThisMachine/viewGrid/
  // viewList/viewLabel), same section.
  // 1460 → 1462 (t-520 stage 3): the Pro Memory screen's Results view and its one
  // search box, `commandCenter.memoryViews.results`/`searchPlaceholder` (+2, same section).
  // 1462 → 1464 (t-520 stage 4): the Pro Memory screen's WHOSE MEMORY chips,
  // `commandCenter.memoryViews.whose`/`everyone` (+2, same section).
  // 1464 → 1472, 56 → 57 sections (t-524 banner): the stuck-agent banner, `stuckBanner.*`
  // (8 keys in a new section).
  // 1472 → 1474 (t-524 stage 4): the restart's missing-folder line,
  // `commandCenter.restartFolderMissing`/`restartChangeFolder` (+2, same section).
  // 1474 → 1480 (t-546 stage 1): the Pro Automations screen's title and its five
  // filters, `triggersTab.automations` / `filterAll…filterOrganisation` (+6, same section).
  // 1480 → 1481 (t-546 stage 2): the Pro schedule editor's checkbox for the mission's
  // existing autoCompact field, `schedulesSection.autoCompact` (+1, same section).
  // 1481 → 1485 (t-546 stage 3): the Automations rows' descriptor phrases and the
  // organisation row's name, `triggersTab.descEvery/descChecksEvery/descFromPct/orgRowName` (+4).
  // 1485 → 1486 (t-546 stage 4): the Automations screen's "New automation" button,
  // `triggersTab.newAutomation` (+1, same section).
  // 1486 → 1490 (t-549): the ARCHIVED list's restore and hide labels,
  // `commandCenter.restoreArchived`/`restoreArchivedTip`/`restoreArchivedFailed`/`archivedHideTip` (+4, same section).
  // 1490 → 1495 (t-550): Recover's "restart and continue" option,
  // `recoverAgent.continueLabel`/`continueEffect`/`continueNoSession`/`continueNoTranscript`/`continueRefused` (+5, same section).
  // 1495 → 1496 (t-557 S3): the Pro compact composer folds the Enter/Shift-Enter
  // hint into the message placeholder, `queueComposer.enterHint` (+1, same section).
  // 1496 → 1500 (t-560): Settings → General "Hive at startup", `settings.general.hiveAtStartup`/
  // `hiveAtStartupDesc`/`hiveAtStartupLast`/`hiveAtStartupAsk` (+4, same section).
  // 1500 → 1504 (t-559 S1): the Pro Agents page header, `commandCenter.agentsPage.title`/
  // `search`/`noMatch`/`open` (+4, same section).
  // 1504 → 1507 (t-559 S2): the Pro orchestrator card, `commandCenter.orchestratorCard.badge`/
  // `edit`/`send` (+3, same section).
  // 1507 → 1509 (t-566 S1): the Pro Tasks header's two new chips, `kanban.filterAsks`/`filterUnassigned` (+2, same section).
  // 1509 → 1513 (t-559 S4): the Pro agent card, `commandCenter.agentCard.context`/`prompt`/
  // `promptTitle`/`restartFailed` (+4, same section).
  // 1513 → 1514 (t-566 S2): the Pro board's empty column, `kanban.nothingHere` (+1, same section).
  // 1514 → 1516 (t-566 S3): the Pro search, `kanban.search`/`nothingMatches` (+2, same section).
  // 1516 → 1525 (t-566 S4): Board / List / Cards and the list headers, `kanban.view*`/`list*` (+9, same section).
  // 1525 → 1540 (t-566 S5): "+ New task" and its form, `kanban.newTask*` (+15, same section).
  // 1540 → 1544 (t-482): Edit's read-only Workspace section, `editAgent.workspaceHint/runsIn/isolationOn/isolationOff` (+4).
  // 1544 → 1546 (t-583 S1): the plan select on every account, `settings.accounts.plan/planTip` (+2).
  // 1546 → 1548 (t-583 S3): the Claude window brake's field, `settings.autonomy.windowTrip/windowTripPlaceholder` (+2).
  // 1548 → 1549, 57 → 58 sections (t-588 stage 1): the Pro Inbox screen's title, `inboxScreen.title` (1 key in a new section).
  // 1549 → 1562 (t-588 stage 2a): the Everyone/routed-messages feed's copy + 7 act labels,
  // `inboxScreen.everyone/everyoneSubtitle/needsReply/showMoreLine/showMoreLines/empty/act*` (+13, same section).
  // 1562 → 1563 (t-590 slice 1): the god-name fallback made translatable, `common.orchestrator` (+1).
  // 1563 → 1596, 58 → 59 sections (t-589): the Stapler — its Settings toggle, `settings.voice.stapler/staplerTitle/staplerDesc` (+3), and the puck's own words, the new `stapler` section (+30).
  // 1596 → 1598 (t-588 stage 2a, Kelly's QA notes): the ASK ME inner tab's own label
  // (`inboxScreen.tabs.askMe`, no longer reusing Office's lowercase commandCenter.tabs.human)
  // and the file chip's honest-heuristic hover hint, `inboxScreen.fileMentionHint` (+2, same section).
  // 1598 → 1600 (t-588, Nicolás's left-queue-list layout): the two section micro-labels
  // over the left column, `inboxScreen.sectionForYou/sectionEveryone` (+2, same section).
  // 1600 → 1607 (t-588, Dwight's QA B4/B5/B7/B12): the repeat-count badge + its hover hint,
  // the translated 'broadcast' word, the 3-bucket relative-time strings, and the
  // non-counted "show more" fallback for a clamp with no real newlines to count
  // (+7: showMore/broadcast/timeJustNow/timeAgo/timeIn/repeatCount/repeatHint, same section).
  // 1607 → 1608 (t-598b, Kelly's BLOCK on f49e069): the puck's pointer cancel ✕ while
  // recording (a non-focusable puck gets no Escape), `stapler.cancel` (+1, same section).
  // 1608 → 1618, 59 → 60 sections (t-590 slice 3): the release-notes modal's chrome, the new
  // `releaseDrop` section (+5), and the Settings hero card's update line + baked plan copy,
  // `settingsHero.versionOut/downloadVersion/downloadTitle/localLabel/localBlurb` (+5).
  // 1618 → 1649, 60 → 62 sections (t-590 slice 5): IDE / editor / terminal chrome — the new
  // `terminal` (9) and `completionToast` (1) sections, `idePanel` (+9 incl. 5 `shortcuts.*` and the
  // god badge), `fileEditor` (+2), `queueComposer` (+2), `common.dismiss/recent` (+2).
  // 1649 → 1670, 62 → 63 sections (t-590 slice 6a): the agent flows' own error/result lines —
  // recover, restore, delete, theme switch, new task, the team-restore summary — in the new
  // `agentFlow` section (+17), and AddAgentModal's skipped-hire and remove-project lines (+4).
  // 1670 → 1672 (t-596): fullscreenTerminal.collapseSections + expandSections (+2, same section).
  // 1672 → 1708, 63 → 64 sections (t-590 slice 2b): the main process's own native strings —
  // menus, dialogs, notifications, the hook/degraded notices — in the new `mainUi` section
  // (+35), and the built-in standup's display label `schedulesSection.opsStandupLabel` (+1).
  // 1708 → 1737, 64 → 67 sections (t-590 slice 7a): the hive picker (it had no i18n at all),
  // the new `hivePicker` section (+26), the booting card `booting.title/settling` (+2) and the Credits
  // title `credits.title` (+1; the attribution lines stay verbatim).
  // 1737 → 1765, 67 → 69 sections (t-590 slice 7b): Settings' status notes and 'who can add agents'
  // (new `settingsNotes`, +13), onboarding's engine check (`onboarding.engineCheck`, +4), the memory
  // graph's empty state + tooltips (+4) and the office-theme blurbs (new `themeBlurbs`, +7).
  // 1765 → 1777, 69 → 71 sections (t-590 slice 6b): the 1:1 hold button's tooltips, labels and
  // errors (new `agentHold`, +8) and the rename editor + the store's rename fallback (new `agentName`, +4).
  // 1777 → 1800, 71 → 72 sections (t-590 slice 6c): the agents' stored status captions, shown in
  // the UI language through i18n/captions.ts — the new `captions` section (+23).
  // 1800 → 1808, 72 → 74 sections (t-590 slice 6d, Kelly's review): the team-restore summary gets
  // singular/plural keys (3 → 6 in agentFlow), MarkdownPreview's image chip (new `markdownImage`, +3) and
  // RecentText's idle/live (new `recentText`, +2).
  // 1808 → 1809 (t-596 block-fix): the rail's rename moves to a rail-only key
  // `fullscreenTerminal.commandCenter` (+1); `commandCenter.tabs.terminal` reverts to
  // 'terminal' so Office's tab strip and the Pro agent card are unchanged (net 0 there).
  // 1809 → 1814 (t-588t): the Inbox's YOUR TEAM section and its search box —
  // `inboxScreen.sectionTeam/search/teamSubtitle/teamEmpty/searchEmpty` (+5, same section).
  // 1814 → 1819 (t-588 stage 2c): the OUTSIDE section (webhooks + org, reusing the
  // existing TriggerHistoryTab verbatim) and the composer, `inboxScreen.sectionOutside/
  // outside/outsideSubtitle/composerSend/composerPlaceholder` (+5, same section — inboxScreen
  // already existed, so the section count is unaffected).
  // 1819 → 1820 (Oscar's t-590 review flagged this in my file): the model-select
  // fallback word shown when an agent's own model id isn't known yet,
  // `commandCenter.current` (+1, same section — real ar/zh-CN, not allowlisted).
  // 1820 → 1896, 74 → 80 sections (t-590 slice 8): the shared catalogs — weekly schedules (new
  // `weekly`, +20), the trigger-mode gate (new `triggerModes`, +6) and `orgSection.cloneNodeBlurb` (+1),
  // onboarding's engine badges + dead-end message (new `engineStatus`, +4), the setup panel's tool lines
  // (new `setupTools`, +7), the MCP descriptions (new `mcpDescriptions`, +10), the integration templates'
  // secret label/help (new `integrationTemplates`, +21) and main's no-terminal + palace lines (`mainUi`, +7).
  // 1896 → 1917 (t-590 slice 9, Dwight's live walks): the Pro title bar + roster notes (fullscreenTerminal +1,
  // agentStrip +2), the splitter tip (sidebar +1), main's config-error notices (mainUi +5), Credits' connecting
  // words (credits +4), the heartbeat's display label (schedulesSection +1), the setup summary's singular tail
  // (setupPanel +1), the base-URL placeholders (aiEngines +4) and the browser's 'Default' device (devicePicker +2).
  // 1917 → 1954 (t-590 slice 10): the cast blurbs (office.cast +15, knightRider.blurbs +9), the floor's
  // task-board thoughts, GPU give-up note and init failure (office.boardThought +4, office +2), the Slack connect
  // walkthrough (settings.connections +1) and Settings' raw status notes (settingsNotes +6). No new section.
  // 1954 → 1959 (t-588s S2): Slack in the trigger history and its Settings gate —
  // `triggerHistory.sectionSlack/sectionSlackBlurb/emptySlackTitle/emptySlackBody` and
  // `settings.connections.slackModeHelp` (+5, existing sections).
  // 1959 → 2322, 80 → 81 sections (t-590c): the Office cafeteria's break-room lines, the new `cafeteria`
  // section (+363: 410 beats, the 48 identical "that’s what she said." punchlines sharing one key).
  // 2322 → 2324 (t-588s S3c): `triggerHistory.decidedElsewhere` (Kelly's nit c) and
  // `triggerHistory.slackHeldLost`, the notice for a held Slack message that could not be recorded (+2).
  // 2324 → 2421 (t-590 slice 11): the shared validators' refusals as codes — floorBackup.errors +63,
  // addAgent.hireErrors +19, integrations.errors +13 — the generic REST template's label
  // (integrationTemplates.customRest +1) and the imported-without-a-folder caption (captions +1). No new section.
  // 2421 → 2464 (t-590 S12): the last visible English outside S11's files — template descriptions
  // (addAgent.templatesHint.*.description +5), engine labels (addAgent.engineLabels +2), agentDetail +4,
  // commandCenter +8, integrations +3, gitPanes +1, memoryGraph +2, triggersUi +1, queueComposer +7,
  // blockedBanner +4, imagePreview +1, mcpDefaults +3, setupPanel +1, mainUi +1. No new section.
  // 2464 → 2465 (t-588y, Kelly on 064b69e): `triggerHistory.slackHeldLost` becomes explicit
  // `slackHeldLostOne` / `slackHeldLostMany` (like heldOne/heldMany) — one key out, two in (+1).
  // 2465 → 2472, 81 → 82 sections (t-590n S15): the theme picker's show titles, `themeTitles` (+7).
  // 2472 → 2473 (t-392): mainUi.degradedUnknownEvents, the runtime 'all Unknown' degraded notice (+1).
  // 2473 → 2475 (t-562m): the locked screen names a hive whose services failed to start, `hivePicker.bootstrapFailedTitle` / `bootstrapFailed`.
  // 2475 → 2476 (t-392c): agentCard.degraded, the floor card's degraded badge (+1).
  // 2476 → 2477 (t-611): the pane line for a present-but-not-executable CLI, `mainUi.cliNotExecutable`.
  // 2477 → 2478 (t-611): the npm claude-code stub hint, `mainUi.cliNpmIncomplete`.
  // 2478 → 2475 (t-615b): the removed db / email-calendar MCP entries' labels and descriptions
  // (mcpDefaults.labelDb/labelEmailCalendar, mcpDescriptions.db/emailCalendar, -4) and the hire
  // warning for a removed id, `addAgent.hireErrors.mcpRemoved` (+1).
  // 2475 → 2488 (t-616): Skills Browse's "Local / custom" section + the pinned
  // Anthropic-official shelf + the per-format document-skills group, `skillsTab.*` (+13).
  // 2488 → 2513 (t-616, t590 fix): the t590 English-literal guard flagged
  // officialSkills.ts's own description/badge/note literals — routed through
  // t() like McpDefaultsSettings does for mcpCatalog.ts, `skillsTab.officialDescriptions.*`
  // (+15), `skillsTab.documentDescriptions.*` (+8), `apache2Badge` + `noteExtractionOnly` (+2).
  // 2513 → 2515 (t-624b): settings.general.unstickRestart + unstickRestartDesc, the restart opt-out.
  // 2515 → 2523 (t-637): an invalid claude config is named at once, `mainUi.configStuckTitle` / `configStuckNotice`,
  // `configDetailEmpty` / `Unparsable` / `Unreadable` and `configFixEmpty` / `Unparsable` / `Unreadable` (+8).
  // 2523 → 2524 (t-653): stuckBanner.terminalBlocked, the wedged-terminal signal.
  // 2524 → 2600 (t-651): two new top-level namespaces, `teams` and `pairingConfirm`, for the
  // LAN Teams Settings panel, sidebar section, and pairing confirmation dialog.
  // 2600 → 2602 (t-651 follow-up): `pairingConfirm.osLinux`/`osWindows` — the OS family name
  // now routes through t() too (t590-english-literal-guard), even though its value never varies
  // by locale.
  // 2602 → 2603 (t-651, angela nit 2): `teams.pending.peerAlreadyConfirmed` — the "other side
  // already confirmed" ritual feedback for `hasPeerRecord`.
  // 2603 → 2610 (t-676): Codex accounts — the new `settings.codexAccounts`
  // block (heading/explainer/default + a 3-state `login`), and the codex
  // picker's default option in Add/Edit Agent, `addAgent.accountDefaultCodex`
  // (+7, no new top-level section — nested in the existing `settings` and
  // `addAgent` ones; the login overlay reuses settings.accounts.* strings).
  // 2610 → 2611 (t-676 gate): the login error is now composed via mainT at the
  // consumption point — one key in every locale, enforced here.
  // 2611 → 2616 (t-696): Codex accounts add/remove — the codex block gains
  // `add`/`addPrompt`/`addCreate` (+3, same section; cancel/delete/sure reuse
  // common.* and settings.connections.sure) and mainUi gains the duplicate /
  // not-found refusals, `codexAccountDuplicate`/`codexAccountNotFound` (+2,
  // same section — the invalid-name refusal they sit beside was the t-676 gate).
  // 2616 → 2618 (t-696, trash ruling): settings.codexAccounts.removeConfirm (the
  // confirm click says TRASH) and mainUi.codexAccountUnsafePath (the symlink /
  // not-a-direct-child refusal), +1 each, both in sections that already exist.
  // 2739 → 2740 (t-787): webhooksSection.secretStored — once main stopped handing stored
  // webhook secrets to the renderer, both surfaces showed an empty box with a live Copy
  // button, which reads as "this endpoint has no secret". One key, in an existing section.

  // 2618 → 2619 (t-708, Nicolás's sidebar markup): fullscreenTerminal.navMemoryGraph, the
  // name of the ONE surviving MEMORY rail item now that it opens both views (+1, in a
  // section that already exists — the rail's other labels live right beside it).
  // 2619 -> 2620 (t-709, Nicolás's sidebar markup): fullscreenTerminal.navTeam, the FLOOR rail item's
  // new name (+1, same section as the other rail labels).
  // 2620 -> 2623 (t-709 S2): the workers console moved into the Inbox page and needs its row, its
  // section label and its subtitle — inboxScreen.tabs.workers / sectionWorkers / workersSubtitle (+3,
  // all in a section that already exists). +1 more: teams.pageInventoryPending, the Equipo page's own
  // line naming what it does NOT show yet. 2620 -> 2624 in total.
  // 2624 -> 2634 (t-737, Kelly): the `gitError` section, one new top-level key holding ten
  // strings. t-736 pinned git to LC_ALL=C so main parses a stable English; that left the git
  // error channel reaching the SCREEN in English too, and the app-composed half of it had been
  // hardcoded English all along. These ten are that half, translated properly — plus `fromGit`,
  // the frame around git's own stderr, which stays verbatim because it is not our text to
  // translate (see src/renderer/src/i18n/gitError.ts). +10, in a section that did not exist.
  // 2634 -> 2635 (t-740, Kelly): gitError.gitMissing. A failed spawn used to reach the
  // screen as Node's own `spawn git ENOENT`, which names no action and is Node's wording
  // to change at will. git.ts now composes that case itself, which makes it ours to
  // translate — and puts it under the t-737 literal pin. +1, existing section.
  // 2635 -> 2636 (t-743, Kelly): gitError.repoGone. spawn reports the SAME ENOENT whether git is
  // missing or `cwd` is gone, so t-740's single message told people to reinstall a git they had
  // when their repo folder had simply been deleted or unmounted. +1, existing section.
  // 2636 -> 2637 (t-751, Stanley): mainUi.failedStart. A Codex that dies within minutes of its spawn is left
  // disconnected with this cause on its card instead of archived. +1, existing section.
  // 2637 -> 2646 (t-702 C8, Toby): peer consent/role controls and the persistent auto-route badge.
  // 2646 -> 2647 (t-603, Kevin): updatesSection.build, the "Build <sha> · <date>" line under the version in Settings.
  // +1, existing section.
  // 2647 -> 2656 (t-762 B6, Oscar): skillsTab.onDemandApps + Hint, needsDisk, youHaveFree, notEnoughSpace,
  // spaceUnknown, requiresLabel, sizeSource, installedByYou — the cost of an app we pin but never install,
  // shown before the user goes and gets it. +9, existing section. (Rebased over t-603: both cards moved this
  // line, so the total is 2647 + 9, not the 2655 this branch carried while it sat on 32ee7eb.)
  // 2656 -> 2664 (t-769, Oscar): skillsTab.curatedSkills + Hint, curatedToggleFailed, skillEnabled,
  // authorizedUseOnly, enableSkill, disableSkill, skillFootprint — the shelf that finally lets a person say yes
  // to a bundled third-party skill, and see whose terms come with it. +8, existing section.
  // 2664 -> 2665 (t-771): webhooksSection.revokeFailed — the warning shown when a revoke did not land,
  // so a live endpoint is never represented by a row that simply vanished. +1, existing section.
  // (Rebased over t-769: this branch carried 2657 while it sat on 863bca3, so the total is 2664 + 1.)
  // 2665 -> 2672 (t-774): the five content-loss P1s each needed a way to SAY what went
  // wrong, and a message that does not exist cannot be shown. threads.replyFailed;
  // askMe.answerNotSaved, answerStranded, retryNotify; schedulesSection.saveFailed;
  // contextSection.saveFailed; skillsTab.curatedReadFailed. +7, all existing sections.
  // ar and zh-CN carry the ENGLISH text for all NINE of this card's keys, counting the two
  // added in R2 below (t-437). They are declared by name in the PENDING_HUMAN sets of
  // arabic-ui and zh-cn-ui — the mechanism t-437 exists for. Kelly's gate caught that this
  // comment named the right mechanism while the code did not use it, and said "seven"
  // besides.
  // 2672 -> 2674 (t-774 R2, Ryan M2): schedulesSection.saveUnknown and
  // contextSection.saveUnknown — "could not save" and "could not even find out what is
  // running" are different things to tell someone, and only the second is honest when the
  // transport is gone in both directions. +2, existing sections.
  // 2674 -> 2679 (t-702 C11): convergence result actions and review guidance. +5,
  // existing Teams section.
  // 2679 -> 2680 (t-772): teams.changeFailed — the Teams switches (consent, unpair, on/off)
  // could not SAY that a change had been refused, which is half of why a refusal looked like
  // success. +1, existing section.
  // 2680 -> 2686 (t-800a): the C7 review ritual finally has a UI, and it needed words — the
  // untrusted-content warning, the command line, the timeout, the two buttons. +7 when this was
  // written, +6 here: one of those seven was `teams.reviewRequired`, which said exactly what C11's
  // `teams.convergenceReviewRequired` already says. C11 landed first and owns that sentence, so
  // the duplicate is deleted rather than carried, and the component reads C11's key.
  // 2686 -> 2688 (t-800b): the Incorporate button and the line that says where the branch landed —
  // the operator has to be told which repo it is in, since nothing is checked out. +2.
  // 2688 -> 2690 (t-800b R1, Jim): the execution surface has no default any more — a command that
  // always passes verifies nothing — so the field needs a placeholder and a line saying why it is
  // empty. +2.
  // 2690 -> 2692 (t-764): symmetric Pair action labels. +2, existing Teams section.
  // 2692 -> 2693 (t-799 C6): per-peer code-transfer consent. +1, existing Teams section.
  // t-764/t-799 were written against a pre-t-772 count and have now been rebased twice; every
  // delta ADDS on top of whatever main already carries, rather than one side's total winning.
  // 2693 -> 2696 (t-799 R2): explicit artifact send action/result. +3, existing Teams section.
  // 2696 -> 2731 (t-798): the outbound entry point's operator surface — `teams.offload.*`.
  // 22 for the dialog itself, 4 classifier facts, 11 refusal sentences. The eleven are the
  // reason this is not a smaller block: `describeOffload` refuses under ten distinct names and
  // they mean genuinely different things to the person standing there — `base-undeterminable`
  // is "your git is broken", `repo-not-registered` is "register this repo first", `human-qa` is
  // "this card is waiting on you". Collapsing them into one "could not offload" is how an
  // operator concludes the feature is broken. +35, one new section under the existing `teams`.
  // (Rebase note, stanley: this pin has now been rebased across t-772, t-800 and t-764/t-799. Every
  // delta is SUMMED onto whatever main already carries, with each provenance kept, rather than one
  // side's total silently winning — a clobbered pin hides exactly what pinning it exists to show.)
  // 2731 -> 2738 (t-798 R2, Jim's required change): an approval the route seam REFUSED used to
  // answer `{ok:true}` while the message died on the unknown-recipient path. `notDispatched` plus
  // one sentence per local reason it can refuse for — the same argument as the block above: "could
  // not send" and "this machine cannot price the work" send an operator to different places. +7.
  // 2738 -> 2739 (t-798, god's delta): `undispatched.budget-unavailable`. Every switch the
  // operator can see is ON and the seam still refused, because the workflow cap ($5 by default) is
  // below the ceiling they approved. That fell out as `unknown` — "the reason is not known here" —
  // which sends someone to re-check settings that were never the problem. +1.
  // 2740 -> 2744 (t-773 phase 2): `terminalTheme.mirror.*`. The theme toggle used to mirror into
  // config.terminalTheme with a bare `void`, so a refused write looked exactly like a landed one
  // and the next agent came up in the old palette with nothing said. Four sentences, not one with
  // the palette interpolated: a colour name dropped into the middle of a sentence is the t-437
  // hazard. Three of them are the three things that can be true after a refusal — light is
  // persisted, dark is persisted, nothing is persisted — and the fourth is the one that must not
  // be collapsed into them: the re-read failed, so which palette new agents get is NOT KNOWN.
  // "the default is persisted" and "we could not find out" send someone to different places. +4.
  // (Rebase note, stanley: written against 2739, rebased onto main's 2740 from t-787. The +4 is
  // SUMMED onto whatever main already carries and t-787's provenance above is kept intact —
  // a clobbered pin hides exactly what pinning it exists to show.)
  // 2744 -> 2747 (t-773 phase 3): `aiEngines.mirror.*`. The base-URL and default-model fields
  // saved on blur with `try { await updateConfig(...) } catch { /* noop */ }` under a setState
  // that had already put the typed value on screen, so a refused save showed a value that was
  // never stored and the next agent spawned against the old one. Three sentences, matching the
  // three things that can be true after a refusal: a value IS stored, NOTHING is stored (the
  // built-in default applies — a measurement, not an absence of one), or the stored value could
  // not be read at all. The middle one is the one that must not be folded into the last. +3.
  // 2747 -> 2749 (t-829): `orgSection.keySetPlaceholder` / `orgSection.keySetHint`. Once main
  // answers every org door with presence (t-787/t-827), a saved key can no longer be shown back
  // to the screen that saved it. The empty field and the "a key is stored, this screen cannot
  // read it" field are DIFFERENT STATES and get different sentences — neutralising them into one
  // placeholder would tell an operator with a working key that they have none, which is the t-437
  // hazard exactly. +2, summed onto whatever main carries; every provenance above kept intact.
  // 2749 -> 2750 (t-829, god's ruling on O2): `orgSection.removeKey`. Treating a whitespace-only
  // key as "typed nothing" closed the ACCIDENTAL route to deletion — and that was the only route
  // there was, since emptying the box used to clear the key. Restoring the capability as an
  // explicit act needs its own label; without it the card would quietly REMOVE a capability. +1.
  // 2750 -> 2751 (t-815): `settings.saveFailed`. A failed Settings save reused `saveNote` — one
  // string that also had to mean "it worked", because the footer painted EVERY note in the success
  // colour and hid the unsaved-changes hint as soon as one existed. A failure needs its own
  // sentence, not the raw exception text wearing the success sentence's clothes. The cause is
  // interpolated at the END: an error string dropped mid-sentence is the t-437 hazard. +1, summed
  // onto whatever main carries; every provenance above kept intact.
  // 2751 -> 2753 (t-785): `workersTab.stopFailed` / `workersTab.stopFailedUnknown`. The Stop button
  // had NO failure sentence at all — the catch swallowed the error and the button stayed disabled
  // reading "stopping…", so a stop that never happened looked exactly like one in progress. Same
  // family as `settings.saveFailed` above, and the same two states kept apart: main NAMED a reason
  // (interpolated at the END, t-437) or main gave none, which is still a failure and says so
  // rather than borrowing the success path's silence. +2, summed onto whatever main carries; every
  // provenance above kept intact.
  // 2753 -> 2754 (t-877): `fullscreenTerminal.closeButton`. The consolidated X-menu's "cerrar" item
  // needs a short label distinct from `closeAgent` (a full sentence, used as the trigger's tooltip)
  // — same short-verb style as `deleteAgent.button`. +1, same section.
  // 2754 -> 2760 (t-387): `onboarding.orchestrator.ctxMeter.{none,noneTitle,unmeasured,
  // unmeasuredTitle}` + `commandCenter.ctxMeter.{none,unmeasured}`. A provider could be picked
  // to ORCHESTRATE the floor with no way to report its own ctx% and nothing said a word — the
  // condition kimi was excluded for, except cursor's eligibility was inherited, so nobody ever
  // decided it. Nicolas ruled the engines stay selectable and the CHOICE gets told the truth, so
  // both god pickers now disclose instead of filtering. FOUR keys, not two, because 'unmeasured'
  // (codex: nobody has run it) is a different sentence from 'none' — collapsing them would state
  // a measurement no one took. TWO of the six have no consumer yet: the Command Center notice is
  // t-880, because adding it touches four other cards' suites (t559-s1..s4) and the shared panel
  // stub — NOT, as an earlier draft of this line said, because it moves render hashes; measured, it
  // moves none. So the onboarding picker discloses TODAY and the Command Center's keys are staged —
  // said precisely
  // because an earlier draft of this comment claimed both pickers disclose, which is the exact
  // kind of sentence t-387 exists to delete. +6, summed onto whatever main carries; every
  // provenance above kept intact.
  // 2760 -> 2763 (t-887): `appShell.errorBoundary.{title,body,reload}`. The renderer had NO error
  // boundary at all — any render-phase throw anywhere in the tree (measured trigger: disabling
  // Teams/discovery) blanked the whole app to black with no fallback. The boundary's own fallback
  // screen needs its own three strings, same section as its neighbors (`emptyFloor`/`noAgent`/
  // `waking`). +3, summed onto whatever main carries; every provenance above kept intact.
  // 2763 -> 2764 (t-887, god's follow-up): `appShell.errorBoundary.detailsLabel`. The human can
  // reproduce the crash at will on their machine, so the fallback became the diagnostic surface —
  // it now shows the caught error's message + component stack with a copy button, and that block
  // needs a label saying what it is. +1.
  // 2764 -> 2772 (t-889): the Teams empty state. `teams.noCandidates` + five lines of advice
  // (`noCandidatesBoth`/`Network`/`Firewall`/`Multicast`/`Static`) and the two announce-diagnosis
  // lines (`announcingOn`/`announcingNowhere`). t-888 measured that a machine finding nobody
  // rendered NOTHING, so discovery-on-with-no-peers and discovery-off looked the same; these are
  // the words that tell those apart. `noCandidatesFirewall` and `announcingOn` interpolate
  // ({{port}}, {{interfaces}}) AT THE END per t-437.
  // 2772 -> 2784 (t-889 A2, god's decision): pairing BY ADDRESS. The title/hint/placeholders and
  // button (`pairByAddress*`), the two validation refusals (`pairAddressHostRequired`,
  // `pairAddressPortInvalid`) and the four failure sentences (`pairAddressRefused`/`Timeout`/
  // `Unreachable`/`Failed`). main has accepted `{host, port}` since t-764 and no renderer ever
  // sent it; this is the path that works on a network filtering multicast. `{{target}}`/`{{error}}`
  // interpolate AT THE END per t-437.
  // t-881 (merge of t-889 with main): t-889 was written against 2760 and main had already
  // reached 2764 via t-887, so t-889's two transitions were renumbered (+8 then +12, the same
  // deltas) to keep this chain continuous. Both provenances above are intact, word for word.
  // 2784 -> 2789 (t-890): `teams.link{Talking,EmergencyStop,CommOff,NoConsent,Silent}`. The peer
  // dot was announce freshness alone, so a peer we could HEAR but not talk to looked identical to
  // a working one — measured live: perfect 30s announces, green dot, and `peerComm=false` blocking
  // every exchange. One sentence per blocking reason, because the two that produce the SAME
  // unknown-recipient symptom (local peerComm vs this peer's orchestration consent) need
  // DIFFERENT fixes. None of the five interpolate. (Written against 2780 and renumbered onto
  // main's 2784 by the same continuous-chain rule the note above states.)
  // 2789 -> 2793 (t-911): `updatesSection.{disabledDetail,disabledBadgeTitle,refused,refusedUnknown}`.
  // With UPDATES_DISABLED the Settings block and the title-bar chip promised checks every 6 hours
  // and silently dropped main's refusal; these say updates are manual here and show a refusal.
  // `refused` interpolates {{message}} and `disabledBadgeTitle` {{v}}, both AT THE END per t-437.
  // 2793 -> 2810 (t-915): `teams.firewall.{missingTitle,missingBody,blockedTitle,blockedBody,nativePrompt,
  // fixButton,running,declined,failed,publicTitle,publicBody,publicButton,publicHowTo}`. The Windows
  // firewall state Teams depends on, stated above every other list in the sidebar with the button that
  // fixes each part: the rule (elevated netsh repair) and a Public network (elevated
  // Set-NetConnectionProfile, or the Settings path). `{{port}}`/`{{network}}` interpolate.
  // Then +4 on god's decision (Pam's findings): `partialTitle`/`partialBody` (one of UDP/TCP let in),
  // `blockedHowTo` (a Block is reported with the way to remove it, never deleted by the app) and
  // `unverified` (the action ran but no probe could check it). Written against 2789 (2802, then 2806)
  // and renumbered onto main's 2793 (t-911) by the continuous-chain rule above: +17 in all.
  // 2810 -> 2818 (t-916 TIP 2): the peer card finally has a way to write to a team —
  // `teams.detailAddress`/`detailAddressCopy` (the `michael@<team_id>` form, measured as used ZERO
  // times in ten days because nobody could discover it) plus the composer's six
  // `sendMessage*` strings. None of the eight interpolate.
  // (Written against 2793 and renumbered onto main's 2810 from t-915 by the continuous-chain
  // rule above; the +8 is unchanged and the total is MEASURED, not summed.)
  // 2818 -> 2821 (t-895): the peer card's second door to the offload path —
  // `teams.offload.fromPeerButton` (the button), `pickCard` (which local card) and `noCards`
  // (nothing open to send). The dialog they open is the one t-798 already built, so nothing else
  // is added; all three are translated in every locale and none interpolates.
  // 2821 -> 2824 (t-923): what the /24 sweep could not reach, said on screen instead of only in the
  // `team-sweep` log row — `teams.sweepInterrupted` (a stop cut it short), `sweepSkipped` (the
  // interface cap, the only one that interpolates: {{looked}} of {{total}}) and `sweepPartial` (254
  // addresses per interface is not a whole subnet). One of the three is rendered at most.
  // 2824 -> 2825 (t-907): `teams.pairAddressMalformed`, the third PARSE refusal for pairing by
  // address. The two that existed both lied about an unclosed bracket — the host is not empty and
  // the port is fine — so naming it needed its own sentence rather than a reused one. No
  // interpolation; it carries a literal `[fe80::1]:53318` example, which t907-address-malformed
  // guards in all four locales because the example is the actionable half.
  // 2825 -> 2828 (t-937): the model pickers fold the older catalog models (the human: "put the
  // old ones under a see-older button", never remove them) — `addAgent.showOlderModels` (the chip,
  // the only one that interpolates: {{count}} folded), `showFewerModels` (collapse) and
  // `olderModelsGroup` (the <optgroup> label where a native select cannot hold a button).
  // 2828 -> 2838 (t-940): ten strings for the three things the operator could not do. Six turn an
  // in-flight pairing into something a person can read and answer — `pending.requestsTitle`,
  // `wantsToPair` (no placeholder: t-651 keeps the codename out of t(), so the name is rendered
  // beside it), `acceptButton`, `ignoreButton`, `waitingTitle`, `retryButton` — because an incoming
  // request used to render as an unlabelled row carrying the same word, "Pair", as the Discovered
  // row underneath it. Four are the "Search for teams" button and its answer: `scanButton`,
  // `scanRunning`, `scanDone` ({{found}}/{{candidates}}) and `scanFailed` ({{error}}).
  // 2838 -> 2811 (t-940, god's decisions 4/5/6): twenty-seven strings deleted because what they
  // said is either done automatically now or was never true.
  //   - Seven `teams.toggle.*` for controls with no production consumer (autoRoute, autoReturn,
  //     crossTeamAudit, sharedCodeValidation, orchestrator, selfDevelopment, autoUpdateCycles) plus
  //     `autoRouteBadge` and `advancedHint` ("reserved for later phases"), which described them.
  //   - Nine `teams.firewall.*` bodies and how-tos, including the whole "mark this network as
  //     private" branch: the rule this app creates now covers Public too, so the four paragraphs
  //     asking the operator to reconfigure Windows have nothing left to ask for.
  //   - Five `noCandidates*`/`announcing*` hints and `detailMoreLater`, `pairByAddressHint`: the
  //     empty-list checklist became one line and a button that actually looks.
  // The operator's words for what these added up to: "jamas te di autorizacion de escribir el
  // capitulo 1 de moby dick en la app, 400000 lineas de instrucciones PARA FUNCIONES QUE NO
  // FUNCIONAN".
  // 2811 -> 2816 (t-948, an account's name next to who is logged in): `settings.accounts.aliasLabel`,
  // `aliasPlaceholder`, `aliasSave`, `aliasEdit` and `aliasFailed` — the name field in each account
  // row and in the login overlay.
  // 2816 -> 2824 (t-951, pause one agent until further notice): `agentControl.pauseDelivery`,
  // `pauseDeliveryTip`, `resumeDelivery`, `resumeDeliveryTip`, `pausedSince`, `pauseReasonHuman`,
  // `pauseReasonWedgeAnswered`, `pauseReasonWedgeDismissed` — 8 keys x 4 locales.
  // 2824 -> 2825 (t-2017): mainUi.degradedLoginRequired, the card badge for a CLI that is not signed in.
  // 2825 -> 2829 (t-2016, Steady Monitor BUG 1): `mainUi.failedStartExit` ({{exitCode}}) and
  // `mainUi.failedStartOutput` ({{lines}}) — the failed-start card now says HOW the PTY died,
  // exit code + last output lines — plus `mainUi.engineCliMissingHeader` ({{cli}}/{{label}}) and
  // `mainUi.engineCliMissingLogin` ({{command}}), the frame of the preflight card that names the
  // missing engine CLI, its per-OS install steps, and its login command (t-2016/t-2017 integration,
  // kevin/675-int: the login COMMAND TEXT itself is the single one t-2017 built — see loginRequired.ts
  // / loginCommandFor — this key only wraps it in the preflight card's own sentence).
  // 2829 -> 2834 (t-2023, closing time stops waiting for silenced agents): the quit dialog now
  // names the workers it is NOT waiting for, because `total` quietly shrinking read exactly like a
  // smaller floor — `quitWarning.closing.excluded` ({{count}}/{{names}}) plus the four reason words
  // `closing.excuse.paused|halted|archived|noTerminal` — 5 keys x 4 locales.
  // 2834 -> 2838 (t-2029, Windows claude.cmd broken npm shim): `mainUi.engineCliBrokenHeader`
  // ({{cli}}/{{label}}), `engineCliBrokenDetail`/`engineCliBrokenDetailConfirmed` ({{path}}) and
  // `engineCliBrokenFix` ({{cli}}/{{command}}) — the frame of the new engine-cli-broken card,
  // same split as t-2016's engineCliMissing* pair above.
  // 2838 -> 2841 (t-2036, god's W1 follow-up): `mainUi.scmAstralUnavailableHeader` ({{agent}}),
  // `scmAstralUnavailableDetail` ({{reason}}), `scmAstralUnavailableFix` — the card shown when
  // sourceControl.mode:'astral' is requested but select()/allocateWorkspace can't deliver it, so
  // the spawn fails closed instead of silently falling back to an un-isolated shared cwd.
  // 2841 -> 2842 (t-2042, Kelly's N1): `mainUi.scmAstralUnavailableFixNoRepo` — the
  // degraded card's fix line specific to the cwd-isn't-a-repo cause, since the
  // generic "switch sourceControl.mode" line is wrong advice for that one.
  // 2842 -> 2863 (t-2045, angela's K2 follow-up to t-2041): `workersTab.quarantine`/
  // `quarantineIntro`, the 5 `quarantineState.*` labels, the 3 `quarantineDeletable.*` labels,
  // `quarantineUncaptured` ({{count}}), `quarantineDelete`/`quarantineDeleting`,
  // `quarantineConfirmPrompt`/`quarantineConfirmYes`, `quarantineDeleted`/
  // `quarantineDeletedCaptured` ({{id}}), `quarantineDeleteFailed` ({{reason}})/
  // `quarantineDeleteFailedUnknown`, `quarantineRepoTitle`/`quarantineCreatedTitle` — the
  // ASTRAL-quarantine section of the Workers tab (21 keys).
  // 2863 -> 2864 (t-2045, Jim's N4): the renderer-side confirm pair
  // (`workersTab.quarantineConfirmPrompt`/`quarantineConfirmYes`) is gone — the
  // confirmation moved into a native main-process dialog (`mainUi.
  // quarantineConfirmDeleteBtn`/`quarantineConfirmDeleteMessage`/
  // `quarantineConfirmDeleteDetail`), the one thing no renderer JS can click
  // through. Net -2 +3 = +1.
  // 2864 -> 2867 (t-2045, Jim's F1 re-pass of N4): `mainUi.quarantineConfirmDeleteOriginal`
  // ({{path}}), `quarantineConfirmDeleteCurrentPath` ({{path}}), `quarantineConfirmDeleteCreated`
  // ({{date}}) — the dialog now names the real entry it's about to delete, instead of
  // identical fixed text regardless of which id was requested.
  // 2867 -> 2868 (t-2077, Kelly's review R1): `stuckBanner.deliveryHeld`, the new stuck signal.
  // 2868 -> 2873 (t-2085, Oscar): the words the t-2084 incident had no way to say. Four for the
  // picker's "this folder has never been a harness config" question (title, body, the two answers)
  // and one for the heartbeat age on the locked banner, which is what tells a frozen holder from a
  // recycled pid. +5, existing section. ar and zh-CN carry the ENGLISH for all five, declared by
  // name in the PENDING_HUMAN sets of arabic-ui and zh-cn-ui.
  // 2873 -> 2876 (t-2062 S9, ASTRAL becomes the default VCS): the ONE startup banner for a build
  // that cannot run the default backend — `mainUi.scmAstralDefaultBlockedHeader`, `…Detail`
  // ({{reason}}) and `…Fix` (repair the vendored package, or ask for git). Distinct from the
  // per-spawn scmAstralUnavailable* card above it: that one is per agent and said "requested",
  // which stopped being true the day astral became the default — 3 keys x 4 locales.
  // LANDING-REBASE MERGE (Oscar): both provenance notes are kept, because each explains keys that
  // are really there — this card's +3 landed on top of t-2085's +5, so the pin is 2873 + 3. The
  // NUMBER is not arithmetic I trust: it is RE-DERIVED by the run in s9land.sh, which reports
  // "PIN MOVED: a !== b" if this is wrong. I computed a pin by hand once on this very branch
  // (2880 when the suite said 2881), which is why the rule is now "derived from a run or it is not
  // a number".
  // 2871 -> 2874 (t-2062 S9, Jim's item 3): the lock lease is best-effort, and a SAFETY feature
  // that degrades silently is one people find out about afterwards. `mainUi.scmAstralLeaseDegraded
  // Header`, `…Detail` ({{reason}}) and `…Fix` say it once, on its own card id — 3 keys x 4
  // locales. Its text leads with "your work is being saved normally" on purpose: this is a
  // weakened guarantee, not data loss, and a card that reads like data loss gets the wrong
  // reaction.
  // LANDING-REBASE MERGE (Oscar): this commit's own delta is +3 (2871 -> 2874 on the OLD base), applied to the 2876 this file
  //   carries on the NEW base: 2876 + 3 = 2879. Its absolute number was about a base that no
  //   longer exists. RE-DERIVED by the run; the suite is the authority, not this arithmetic.
  // 2874 -> 2880 (t-2062 S9, god's D2): 677 -> 676 downgrade IS supported (the human's rule:
  // migrations recoverable, read compatibility kept), and PN-1 makes a store unreadable to an
  // older binary — so there is a File-menu hatch that takes the lease off again.
  // `mainUi.menuAstralLeaseRollback`, `scmLeaseRollbackConfirmTitle`, `…ConfirmBody` ({{count}}),
  // `…ConfirmGo`, `…Nothing` and `…DoneTitle` ({{removed}}, {{total}}) — 6 keys x 4 locales. The
  // confirmation states the cost of saying yes, because removing PN-1 removes the protection.
  // LANDING-REBASE MERGE (Oscar): this commit's own delta is +6 (2874 -> 2880 on the OLD base), applied to the 2879 this file
  //   carries on the NEW base: 2879 + 6 = 2885. Its absolute number was about a base that no
  //   longer exists. RE-DERIVED by the run; the suite is the authority, not this arithmetic.
  // 2880 -> 2881 (t-2062 S9, Jim's second-pass P2): `mainUi.scmLeaseRollbackQuitNow`. "Removed"
  // stops being true the next time 0.4.677 starts — it arms the lease again on every store it
  // opens — so the dialog that says "removed" has to say "quit now" in the same breath.
  // LANDING-REBASE MERGE (Oscar): this commit's own delta is +0 (2880 -> 2880 on the OLD base), applied to the 2885 this file
  //   carries on the NEW base: 2885 + 0 = 2885. Its absolute number was about a base that no
  //   longer exists. RE-DERIVED by the run; the suite is the authority, not this arithmetic.
  // LANDING-REBASE MERGE (Oscar): the incoming commit is S9's OWN earlier landing rebase
  //   ("one pin, measured not computed"), where I replaced a hand-computed 2880 with the 2881 the
  //   suite actually reported. Its delta is therefore +1, and it carries no "A -> B" comment to
  //   read, which is why the mechanical resolver refused it instead of guessing: 2885 + 1 = 2886.
  //   The lesson that commit exists to record is the one that governs this whole rebase — the pin
  //   is RE-DERIVED from a run, and every number above is a prediction the suite gets to overrule.
  // 2881 -> 2882 (t-2062 S9, Kelly's K4): `mainUi.scmLeaseRollbackConfirmStops`. The fallback
  // removal path also closes the other handles on that store, which leaves agents already
  // running against it without version control until they are restarted. The confirmation has
  // to say that before the human says yes, and it is shown only when that path will actually
  // run. (Her other note rode the same commit: the done headline no longer counts an ALREADY-OFF
  // store as "removed" — two different good-news facts, counted separately.)
  // LANDING-REBASE MERGE (Oscar): this commit's own delta is +1 (2881 -> 2882 on the OLD base), applied to the 2886 this file
  //   carries on the NEW base: 2886 + 1 = 2887. Its absolute number was about a base that no
  //   longer exists. RE-DERIVED by the run; the suite is the authority, not this arithmetic.
  // t-2116 (kev5): +2 -- editAgent.confirmRestartOnAccount, editAgent.accountMismatch.
  assert.equal(EN_KEYS.length, 2907, // t-2138: +9 settings.codexAccounts.cli* (Codex CLI update), +8 pool*, +1 modelNeedsUpdate
    'the key count is pinned so a silent gain or loss is visible');
  assert.equal(Object.keys(EN).length, 86, 'top-level sections'); // +2 (t-651): teams, pairingConfirm; +1 (t-737): gitError; +1 (t-773 phase 2): terminalTheme
  const empty = EN_KEYS.filter((k) => k.split('.').reduce((o, p) => o[p], EN) === '');
  assert.deepEqual(empty, [], 'an empty English string would fall back to nothing at all');
});

test('every locale on disk is covered by this guard', () => {
  assert.ok(LOCALES.includes('es-AR'), 'es-AR must exist');
  assert.ok(LOCALES.includes('ar') && LOCALES.includes('zh-CN'), 'the locales that already shipped');
});

for (const code of LOCALES) {
  test(`${code}: the key tree is EXACTLY English's — by path, not by count`, () => {
    const keys = keyPaths(read(code)).sort();
    const missing = EN_KEYS.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !EN_KEYS.includes(k));
    assert.deepEqual(missing, [],
      `${code} is MISSING these keys — i18next will quietly serve English for them, `
      + 'which is indistinguishable from a deliberate choice to leave them English. '
      + 'Before you write the Spanish, read docs/ES-AR-VOICE.md — it is two minutes and '
      + 'it is why every batch so far sounds like one person.');
    assert.deepEqual(extra, [],
      `${code} has keys English does NOT have — dead weight that looks like coverage `
      + 'and will outlive the next rename of the real key');
    // Only after the paths match does a count comparison mean anything.
    assert.equal(keys.length, EN_KEYS.length);
  });

  test(`${code}: no empty translations — an empty string is not a fallback`, () => {
    const data = read(code);
    const blank = EN_KEYS.filter((k) => k.split('.').reduce((o, p) => (o ?? {})[p], data) === '');
    assert.deepEqual(blank, [],
      `${code}: an empty value does NOT fall back to English — it renders as nothing. `
      + 'Leave the English text in place instead, which is honest and visible.');
  });

  // The voice of es-AR is written down in docs/ES-AR-VOICE.md: voseo, the
  // tie-breaker (natural over elegant), what is never translated, and what to do
  // when the ENGLISH string is the one that is wrong. This file is where someone
  // stands when they are about to break it, so the pointer lives here too.
  test(`${code}: every interpolation from English survives, intact`, () => {
    const data = read(code);
    const at = (obj, k) => k.split('.').reduce((o, p) => (o ?? {})[p], obj);
    const vars = (s) => (typeof s === 'string' ? (s.match(/\{\{[^}]+\}\}/g) ?? []).sort() : []);
    const broken = [];
    for (const k of EN_KEYS) {
      const want = vars(at(EN, k));
      const got = vars(at(data, k));
      if (want.join('|') !== got.join('|')) broken.push({ key: k, en: want, [code]: got });
    }
    assert.deepEqual(broken, [],
      'a placeholder that was dropped, renamed or mistyped does NOT raise an error — '
      + 'i18next prints the literal text on screen, so {{godName}} becomes visible UI');
  });
}
