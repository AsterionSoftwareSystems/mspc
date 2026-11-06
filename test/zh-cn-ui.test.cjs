'use strict';

// The zh-CN twin of arabic-ui's "no Arabic string is left as its English
// source" (t-460). A missing key falls back to English on purpose; a COPIED
// English string is worse — it looks translated and is not, and nothing else in
// the suite can tell the two apart (locale-parity compares key paths, not text).
//
// Chinese CORRECTNESS is NOT tested here and is NOT claimed. Like the Arabic,
// the strings were written by an agent, not reviewed by a Chinese reader. This
// checks coverage only — never whether the Chinese reads well.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const locale = (code) =>
  JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8'));

/** Every leaf path in a locale tree, arrays included by index. */
function leaves(node, prefix = '') {
  if (Array.isArray(node)) return node.flatMap((v, i) => leaves(v, `${prefix}.${i}`));
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
  }
  return [[prefix, node]];
}
const pathsOf = (o) => new Map(leaves(o));

const en = locale('en');
const zh = locale('zh-CN');

// t-472: the 24 QuitWarningModal keys, named one by one (not derived from the
// section) so translating one makes the stale check below point at it.
const QUIT_WARNING_PENDING = [
  'titleQuit', 'titleClosing',
  'closing.headlineComplete', 'closing.headlineTimeout', 'closing.headlineRunning',
  'closing.bodyComplete', 'closing.bodyRunning', 'closing.progress', 'closing.progressWaiting',
  'closing.noWorkers', 'closing.timeoutHint', 'closing.cancel', 'closing.forceQuit',
  'killing',
  'warn.headlineOne', 'warn.headlineMany', 'warn.bodyOne', 'warn.bodyMany', 'warn.tip',
  'warn.startError', 'warn.keepRunning', 'warn.closingTime', 'warn.killOne', 'warn.killAll'
].map((k) => `quitWarning.${k}`);
// t-472 (audit #7): the update toast and the title-bar badge, same rule.
// t-474: the update chip labels/titles and per-OS install steps moved out of
// src/shared/updateState.ts into `updateState.*`. es-AR is done; this language
// waits for a human, never an invented string.
const UPDATE_STATE_PENDING = [
  'updateState.chip.downloadingLabel',
  'updateState.chip.downloadingTitle',
  'updateState.chip.restartLabel',
  'updateState.chip.restartTitle',
  'updateState.chip.updateLabel',
  'updateState.chip.updateTitle',
  'updateState.chip.downloadLabel',
  'updateState.chip.downloadTitle',
  'updateState.chip.downloadTitleReason',
  'updateState.chip.checkingLabel',
  'updateState.chip.checkingTitle',
  'updateState.chip.errorLabel',
  'updateState.chip.errorTitle',
  'updateState.chip.latestLabel',
  'updateState.chip.latestTitle',
  'updateState.chip.idleTitle',
  'updateState.steps.mac1',
  'updateState.steps.mac2',
  'updateState.steps.win1',
  'updateState.steps.win2',
  'updateState.steps.linux1',
  'updateState.steps.linux2',
];
// t-477: the floor backup section (Settings → General). es-AR is done; this
// language waits for a human, never an invented string.
const FLOOR_BACKUP_PENDING = [
  'floorBackup.title',
  'floorBackup.desc',
  'floorBackup.exportBtn',
  'floorBackup.importBtn',
  'floorBackup.exported',
  'floorBackup.exportFailed',
  'floorBackup.importFailed',
  'floorBackup.planTitle',
  'floorBackup.colAgent',
  'floorBackup.colFolder',
  'floorBackup.colEngine',
  'floorBackup.colAccount',
  'floorBackup.skipExists',
  'floorBackup.skipGod',
  'floorBackup.skipAssistant',
  'floorBackup.folderOk',
  'floorBackup.folderMissing',
  'floorBackup.pickFolder',
  'floorBackup.engineInstalled',
  'floorBackup.engineFirstRun',
  'floorBackup.engineManual',
  'floorBackup.engineUnknown',
  'floorBackup.accountNone',
  'floorBackup.accountUnknown',
  'floorBackup.confirm',
  'floorBackup.cancel',
  'floorBackup.done',
  'floorBackup.nothing',
  // t-477 stage 2: merge/replace, the pre-restore backup, the wizard entry.
  'floorBackup.modeMerge',
  'floorBackup.modeReplace',
  'floorBackup.settingsInFile',
  'floorBackup.replaceBlocked',
  'floorBackup.confirmReplace',
  'floorBackup.replaced',
  'floorBackup.replaceFailed',
  'floorBackup.wizardImport',
  'floorBackup.wizardImportDesc',
  'floorBackup.wizardLoaded',
  'floorBackup.wizardClear',
  // t-477 stage 3: the opt-in content boxes (memories, board, tasks) and their messages.
  'floorBackup.includeLabel',
  'floorBackup.includeMemories',
  'floorBackup.includeBoard',
  'floorBackup.includeTasks',
  'floorBackup.contentTooBig',
  'floorBackup.contentInFile',
  'floorBackup.useMemories',
  'floorBackup.useBoard',
  'floorBackup.useTasks',
  'floorBackup.contentApplied',
  'floorBackup.contentKept',
  'floorBackup.contentBackups',
  'floorBackup.contentFailed',
];
const UPDATES_PENDING = [
  'toast.downloadedTitle', 'toast.availableTitle', 'toast.restartHint', 'toast.manualHint',
  'toast.whatsNew', 'toast.readMore', 'toast.star', 'toast.later', 'toast.restarting',
  'toast.restartToUpdate', 'toast.downloadVersion', 'toast.openReleases',
  'badge.ariaCheck', 'badge.clickToDownload', 'badge.manualBody', 'badge.onOs',
  'badge.installDialog', 'badge.downloadingTitle', 'badge.downloadingBody', 'badge.gotIt',
  'badge.latestTitle', 'badge.latestDetail'
].map((k) => `updates.${k}`);
// t-472 (audit #10): the App shell — header tooltips, placeholders, IDE fallback.
const APP_SHELL_PENDING = [
  'header.autoModeOn', 'header.autoModeOff', 'header.lightTheme', 'header.darkTheme',
  'header.toggleTheme', 'header.settings', 'header.exitFocus', 'header.focusMode', 'header.toggleFocus',
  'emptyFloor.title', 'emptyFloor.body',
  'waking.title', 'waking.line1', 'waking.line2',
  'noAgent.title', 'noAgent.line1', 'noAgent.line2',
  'loadingIde'
].map((k) => `appShell.${k}`);

test('no Chinese string is left as its English source', () => {
  // Strings that are IDENTICAL ON PURPOSE. Each is a proper noun, a literal
  // path the user types, or a pure format string — translating any of them
  // would make the UI wrong, not more Chinese. Measured on zh-CN itself, not
  // copied from the Arabic list: the two locales made different calls.
  const SAME_ON_PURPOSE = new Set([
    'cafeteria.exchange.12.1', // god-oscar-pause-001: a cafeteria pause beat, '...' in every locale (t-590 S13)
    'cafeteria.exchange.26.1',
    'floorBackup.accountMatched',            // "{{label}}" — pure interpolation (t-477)
    'settings.connections.slack',            // product name
    'skillsTab.apache2Badge',                // t-616: a license name, kept the same in every locale
    'onboarding.providerBlurb.claude',       // "Claude Code — Anthropic": two product names
    'onboarding.providerBlurb.codex',
    'onboarding.providerBlurb.antigravity',
    'addAgent.projectPlaceholder',           // /path/to/your/project — a filesystem path
    'onboarding.home.placeholder',           // /path/to/HarnessAgents — same
    'webhooksSection.summary',               // "{{count}} · {{state}}" — pure interpolation
    'commandCenter.fleetTokens',             // "Σ {{value}} tok" — same
    'triggersTab.channelSlack',              // product name, same convention as settings.connections.slack
    'triggerHistory.sectionSlack',  // t-588s S2: product name, same convention
    'inboxScreen.repeatCount',                // "{{count}}×" — pure interpolation + symbol, same convention
    'pairingConfirm.osLinux',                 // t-651: an OS product name, never translated
    'pairingConfirm.osWindows',               // t-651: same as osLinux
    'mainUi.scmAstralUnavailableDetail'       // t-2036: "{{reason}}" — pure interpolation, same convention as floorBackup.accountMatched
  ]);
  // PENDING HUMAN TRANSLATION, declared (t-437 / t-411). The English was fixed
  // at the source for all four locales at once, and the new or changed keys
  // carry the English here rather than invented Chinese. Named, not hidden:
  // every entry must still BE the English, so the day a human translates one,
  // the anti-rot check below demands it leave this list.
  const PENDING_HUMAN = new Set([
    // LANDING-REBASE MERGE (Oscar): the union of two cards' declared-English entries.
    // Both sets are real: t-2085's picker/heartbeat strings and S9's astral-default
    // banner are all still untranslated, and dropping either side would turn a declared
    // gap into an undeclared one — which is the single thing these guards exist to catch.
    // t-2085 (#4, the t-2084 incident): the picker's "that folder has never been a config" warning
    // and the heartbeat line on the locked banner carry the English until a native speaker
    // translates them — declared, not invented.
    'hivePicker.notAHiveTitle', 'hivePicker.notAHiveBody', 'hivePicker.notAHiveOpenKnown',
    'hivePicker.notAHiveCreate', 'hivePicker.heldHeartbeat',
    // t-2062 S9: the startup banner for a build that cannot run ASTRAL, now the default backend.
    // Carries the English until a native speaker translates it — declared, not invented.
    'mainUi.scmAstralDefaultBlockedHeader', 'mainUi.scmAstralDefaultBlockedDetail',
    'mainUi.scmAstralDefaultBlockedFix',
    // t-2062 S9 (Jim's item 3): the lock-lease downgrade card, declared here rather than
    // invented — same three-key shape as the blocked-default card above.
    'mainUi.scmAstralLeaseDegradedHeader', 'mainUi.scmAstralLeaseDegradedDetail',
    'mainUi.scmAstralLeaseDegradedFix',
    // t-2062 S9 (god's D2): the downgrade hatch — a File-menu item and its confirmation,
    // declared here rather than invented.
    'mainUi.menuAstralLeaseRollback', 'mainUi.scmLeaseRollbackConfirmTitle',
    'mainUi.scmLeaseRollbackConfirmBody', 'mainUi.scmLeaseRollbackConfirmGo',
    'mainUi.scmLeaseRollbackNothing', 'mainUi.scmLeaseRollbackDoneTitle',
    'mainUi.scmLeaseRollbackQuitNow',
    'mainUi.scmLeaseRollbackConfirmStops',
    // t-2023: the quit dialog now names the workers closing time is NOT waiting for (it stopped
    // demanding an ACK from agents the human had silenced). The line and its four reason words
    // carry the English until a native speaker translates them — declared, not invented.
    'quitWarning.closing.excluded',
    'quitWarning.closing.excuse.archived', 'quitWarning.closing.excuse.halted',
    'quitWarning.closing.excuse.noTerminal', 'quitWarning.closing.excuse.paused',
    // t-911: the disabled-updater copy (Settings detail, chip tooltip) and the line that shows a
    // refused update action carry the English until a native speaker translates them.
    'updatesSection.disabledDetail', 'updatesSection.disabledBadgeTitle',
    'updatesSection.refused', 'updatesSection.refusedUnknown',
    // t-774: the five content-loss P1s each needed a way to SAY what went wrong, and a
    // message that does not exist cannot be shown. These carry the English until a native
    // speaker translates them — declared here rather than invented, which is the whole
    // point of this list.
    // t-772: the Teams fail-opens needed a line to SAY a change was refused; it carries the
    // English until a native speaker translates it.
    'teams.changeFailed',
    // t-800a: the local C7 review ritual (read the untrusted diff, approve a command line,
    // run it isolated) needed words of its own; English until a native speaker translates them.
    'teams.reviewOpenButton', 'teams.reviewUntrusted',
    'teams.reviewArgvLabel', 'teams.reviewTimeoutLabel', 'teams.reviewApproveButton',
    'teams.reviewRunPassed',
    // t-800b: the Incorporate step's own words (the button, and where the branch landed).
    'teams.incorporateButton', 'teams.incorporateLanded',
    'teams.reviewArgvPlaceholder', 'teams.reviewArgvRequired',
    'threads.replyFailed',
    'askMe.answerNotSaved', 'askMe.answerStranded', 'askMe.retryNotify',
    'schedulesSection.saveFailed', 'schedulesSection.saveUnknown',
    'contextSection.saveFailed', 'contextSection.saveUnknown',
    'skillsTab.curatedReadFailed',
    // t-771: the failed-revoke warning carries English until a native speaker translates it.
    'webhooksSection.revokeFailed',
    // t-702 C8: Teams role/consent and auto-route copy awaits native review.
    'teams.peerControlsTitle', 'teams.orchestrationConsentLabel', 'teams.shareCapabilitiesLabel', 'teams.shareResourcesLabel', 'teams.roleConfirm', 'teams.becomeOrchestrator', 'teams.becomeNormal', 'teams.autoRouteBadge', 'teams.advancedHint', 'teams.toggle.autoRoute',
    // t-550: Recover's "restart and continue" option carries English until a native speaker translates it.
    'recoverAgent.continueLabel', 'recoverAgent.continueEffect', 'recoverAgent.continueNoSession', 'recoverAgent.continueNoTranscript', 'recoverAgent.continueRefused',
    // t-549: the ARCHIVED list's restore and hide labels carry English until a native speaker translates them.
    'commandCenter.restoreArchived', 'commandCenter.restoreArchivedTip', 'commandCenter.restoreArchivedFailed', 'commandCenter.archivedHideTip',
    // t-524 stage 4: the restart's missing-folder line carries English until a native speaker translates it.
    'commandCenter.restartFolderMissing', 'commandCenter.restartChangeFolder',
    // t-524 banner: the stuck-agent banner carries English until a native speaker translates it.
    'stuckBanner.label', 'stuckBanner.more', 'stuckBanner.tip', 'stuckBanner.haltedSilent', 'stuckBanner.cwdMissing', 'stuckBanner.closingSteer', 'stuckBanner.closingInbox', 'stuckBanner.closingNoNewShift', 'stuckBanner.terminalBlocked', 'stuckBanner.deliveryHeld',
    // t-524 stage 2: the Recover modal carries English until a native speaker translates it.
    'recoverAgent.title', 'recoverAgent.intro', 'recoverAgent.godNote', 'recoverAgent.restartLabel', 'recoverAgent.restartEffect', 'recoverAgent.folderLabel', 'recoverAgent.folderEffect', 'recoverAgent.folderMissing', 'recoverAgent.folderPick', 'recoverAgent.folderChosen', 'recoverAgent.cleanLabel', 'recoverAgent.cleanEffect', 'recoverAgent.clearQueueLabel', 'recoverAgent.confirm', 'recoverAgent.working', 'recoverAgent.cancel', 'recoverAgent.folderFailed', 'recoverAgent.killFailed', 'recoverAgent.spawnFailed', 'recoverAgent.button', 'recoverAgent.buttonTip',
    'settings.general.keepAwakeWindows',
    'settings.general.keepAwakeLinux',
    'settings.voice.freeFlowHintMac',        // the false mic-permission sentence dropped
    'settings.voice.freeFlowHintAlt',
    'commandCenter.openInTerminalWindows',
    'commandCenter.openInTerminalLinux',
    'queueComposer.ffTitleAlt',
    'queueComposer.ffClickOrHoldMac',        // "right Option" → "either Option"
    'queueComposer.ffClickOrHoldAlt',
    'queueComposer.ffHoldHintAlt',
    'onboarding.welcome.features.engines.label',     // the count removed
    'onboarding.welcome.features.engines.descPlain',
    // t-472: QuitWarningModal moved out of hard-coded English. es-AR is done;
    // Chinese waits for a human, never an invented string.
    ...QUIT_WARNING_PENDING,
    ...UPDATES_PENDING,
    ...FLOOR_BACKUP_PENDING,
    ...UPDATE_STATE_PENDING,
    ...APP_SHELL_PENDING,
    'editAgent.title',                       // t-472 addendum: the Edit Agent dialog title
    // t-475: the rest of EditAgentModal that has no Add twin (the other 15 reuse addAgent.* / common.*)
    'editAgent.engineHint', 'editAgent.engineNote', 'editAgent.descriptionPlaceholder',
    'editAgent.saveChanges', 'editAgent.modelCurrent',
    // t-479: focus mode's header edit button, out of hard-coded English. es-AR is done.
    'fullscreenTerminal.editTip', 'fullscreenTerminal.editAria',
    // t-481: Claude accounts (new Settings section + Add/Edit picker + Edit's
    // new-session warning). es-AR is done; Chinese waits for a human.
    'common.loading',
    'settings.nav.accounts',
    'settings.claudeAccounts.heading', 'settings.claudeAccounts.explainer',
    'settings.claudeAccounts.builtin',
    'settings.claudeAccounts.login.logged-in', 'settings.claudeAccounts.login.logged-out',
    'settings.claudeAccounts.login.unknown', 'settings.claudeAccounts.login.missing-dir',
    'settings.claudeAccounts.login.action',
    'settings.claudeAccounts.empty', 'settings.claudeAccounts.isDefault',
    'settings.claudeAccounts.makeDefault', 'settings.claudeAccounts.clearDefault',
    'settings.claudeAccounts.legacyFound', 'settings.claudeAccounts.legacyRegister',
    'settings.claudeAccounts.add', 'settings.claudeAccounts.loggingIn',
    'settings.claudeAccounts.loginFailed', 'settings.claudeAccounts.setDefaultFailed',
    // t-484: the general Cuentas section — every other provider's row.
    'settings.accounts.otherProviders', 'settings.accounts.otherProvidersExplainer',
    'settings.accounts.notInstalled',
    'settings.accounts.login.logged-in', 'settings.accounts.login.logged-out',
    'settings.accounts.login.unknown', 'settings.accounts.login.action',
    'settings.accounts.loggingIn', 'settings.accounts.loginFailed',
    // t-487: sourced signals for grok/opencode/copilot/gemini + Crush's
    // distinct no-login state + Copilot's TUI-internal /login hint.
    'settings.accounts.login.api-key', 'settings.accounts.login.copilotHint',
    'settings.accounts.machineWideNote',
    // t-676: Codex accounts — the new Settings block + the codex picker's
    // default option in Add/Edit Agent. es-AR is done; Chinese waits for a human.
    'settings.codexAccounts.heading',
  'mainUi.codexAccountInvalidName', 'settings.codexAccounts.explainer',
    'settings.codexAccounts.default',
    'settings.codexAccounts.login.logged-in', 'settings.codexAccounts.login.logged-out',
    'settings.codexAccounts.login.missing-dir',
    // t-696: the add/remove strings carry the English until a native speaker translates them (t-437 rule —
    // an agent does not invent this locale's copy; the changed explainer stays English on the line above too).
    'settings.codexAccounts.add',
    'settings.codexAccounts.addPrompt',
    'settings.codexAccounts.addCreate',
    'settings.codexAccounts.removeConfirm',
    'mainUi.codexAccountDuplicate',
    'mainUi.codexAccountNotFound',
    'mainUi.codexAccountUnsafePath',
    'mainUi.failedStart', // t-751: waits for a native speaker
    'addAgent.accountDefaultCodex',
    'addAgent.account', 'addAgent.accountDefault', 'editAgent.confirmAccountChange',
    // t-2116: god's engine-row restart-now confirm + the running-vs-roster mismatch note.
    'editAgent.confirmRestartOnAccount', 'editAgent.accountMismatch',
    // t-494: the theme switch says archived, not deleted, and names the agent it could not stop. es-AR is done; Chinese waits for a human.
    'officeTheme.deleteCount', 'officeTheme.deleteCountPlural', 'officeTheme.deleteSwitch', 'officeTheme.switchAbortedAgent',
    // t-496: the direct agent delete (its confirm and buttons). es-AR is done; Chinese waits for a human.
    'deleteAgent.title', 'deleteAgent.goes', 'deleteAgent.stopsFirst', 'deleteAgent.transcripts', 'deleteAgent.folderLabel', 'deleteAgent.folderKeeps', 'deleteAgent.folderNone', 'deleteAgent.backup', 'deleteAgent.confirm', 'deleteAgent.deleting', 'deleteAgent.killFailed', 'deleteAgent.failed', 'deleteAgent.protected', 'deleteAgent.button', 'deleteAgent.buttonTip',
    // t-498: the two views are named Pro mode and Chill mode now; the changed strings carry the English until a human translates them.
    'fullscreenTerminal.exitFullscreen', 'agentDetail.fullscreenDesc', 'agentDetail.inFullscreen', 'commandCenter.terminalFullscreen',
    // t-498: Settings → Default view chooses the VIEW now (the skin follows it).
    'settings.general.defaultViewDesc', 'settings.general.view.office', 'settings.general.view.professional',
    // t-493 stage B: the Pro nav rail's disabled-tooltip when no god is running.
    'fullscreenTerminal.noGodForNav',
    // t-509: the rail's 3 micro-labeled groups (O2).
    'fullscreenTerminal.navGroupWork', 'fullscreenTerminal.navGroupMemory', 'fullscreenTerminal.navGroupFloor',
    // t-708: the MEMORY group's single rail item, named for both views it opens.
    'fullscreenTerminal.navMemoryGraph',
    // t-709: the FLOOR rail item renamed to "Equipo" (Nicolás's markup).
    'fullscreenTerminal.navTeam',
    // t-709 S2: the workers console's new home in the Inbox page (row, section label and subtitle).
    'inboxScreen.tabs.workers', 'inboxScreen.sectionWorkers', 'inboxScreen.workersSubtitle',
    // t-709 S2: the Equipo page's declared gap (no per-agent inventory until the capabilities exchange).
    'teams.pageInventoryPending',
    // t-511 stage 1 (O3): the per-screen static subtitle, one per GLOBAL_NAV_TABS key.
    'commandCenter.screenSubtitle.floor', 'commandCenter.screenSubtitle.tasks',
    'commandCenter.screenSubtitle.human', 'commandCenter.screenSubtitle.triggers',
    'commandCenter.screenSubtitle.trigger-history', 'commandCenter.screenSubtitle.memory',
    'commandCenter.screenSubtitle.graph', 'commandCenter.screenSubtitle.activity',
    'commandCenter.screenSubtitle.skills', 'commandCenter.screenSubtitle.workers',
    // t-511 stage 2 (O3): the agent chip's aria labels.
    'commandCenter.agentChipAria', 'commandCenter.agentChipPopoverAria',
    // t-511 stage 3 (O3): the floor screen's conditional breaker suffix.
    'commandCenter.screenSubtitle.floorBreakerArmedSuffix',
    // t-517a (B1, t512-backlog-jim.md item 4): the sec-15 monitor stat-cards.
    'commandCenter.statCards.budget', 'commandCenter.statCards.budgetValue',
    'commandCenter.statCards.breaker', 'commandCenter.statCards.breakerOk',
    'commandCenter.statCards.breakerArmed', 'commandCenter.statCards.tasks',
    'commandCenter.statCards.tasksValue', 'commandCenter.statCards.waiting',
    'commandCenter.statCards.waitingValue', 'commandCenter.statCards.waitingValuePlural',
    // t-521: the effect lines + the Pro composer's delivery hint.
    'commandCenter.dispatchEffect', 'quitWarning.warn.effect', 'floorBackup.replaceEffect', 'queueComposer.deliveryHint',
    // t-517b (S3, t512-backlog-jim.md item 7): the kanban agent-filter chips.
    'kanban.filterGroupAria', 'kanban.filterAll', 'kanban.filterArchived',
    // t-535 (t512-backlog-jim.md item 12): the Pro skills grid.
    'skillsTab.badgeSkill', 'skillsTab.thisMachine', 'skillsTab.foundOnMachine', 'skillsTab.onThisMachine', 'skillsTab.viewGrid', 'skillsTab.viewList', 'skillsTab.viewLabel',
    // t-520 stage 1: the Pro Memory screen's Graph | List switcher. es-AR is done; Chinese waits for a human.
    'commandCenter.memoryViews.label', 'commandCenter.memoryViews.graph', 'commandCenter.memoryViews.list', 'commandCenter.memoryHeader',
    // t-533 (B3, t512-backlog-jim.md item 6): the ask-me rail badge's aria label. es-AR is done; Chinese waits for a human.
    'fullscreenTerminal.askMeWaitingAria', 'fullscreenTerminal.askMeWaitingAriaPlural',
    // t-520 stage 3: the Results view and its search box. es-AR is done; Chinese waits for a human.
    'commandCenter.memoryViews.results', 'commandCenter.memoryViews.searchPlaceholder',
    // t-520 stage 4: the WHOSE MEMORY chips. es-AR is done; Chinese waits for a human.
    'commandCenter.memoryViews.whose', 'commandCenter.memoryViews.everyone',
    // t-546 stage 1: the Automations screen's title and filters. es-AR is done; Chinese waits for a human.
    'triggersTab.automations', 'triggersTab.filterAll', 'triggersTab.filterScheduled', 'triggersTab.filterContext',
    'triggersTab.filterWebhooks', 'triggersTab.filterOrganisation',
    // t-546 stage 2: the schedule editor's autoCompact checkbox. es-AR is done; Chinese waits for a human.
    'schedulesSection.autoCompact',
    // t-546 stage 3: the Automations rows' descriptors. es-AR is done; Chinese waits for a human.
    'triggersTab.descEvery', 'triggersTab.descChecksEvery', 'triggersTab.descFromPct', 'triggersTab.orgRowName',
    // t-546 stage 4: "New automation". es-AR is done; Chinese waits for a human.
    'triggersTab.newAutomation',
    // t-588 stage 1: the Pro Inbox screen's title. es-AR is done; Chinese waits for a human.
    'inboxScreen.title',
    // t-588 stage 2a: the Everyone/routed-messages feed's copy and the 7 act-chip labels.
    // es-AR is done; Chinese waits for a human.
    'inboxScreen.everyone', 'inboxScreen.everyoneSubtitle', 'inboxScreen.needsReply',
    'inboxScreen.showMoreLine', 'inboxScreen.showMoreLines', 'inboxScreen.empty',
    'inboxScreen.actRequest', 'inboxScreen.actInform', 'inboxScreen.actPropose',
    'inboxScreen.actQuery', 'inboxScreen.actAgree', 'inboxScreen.actRefuse', 'inboxScreen.actDone',
    // t-588 stage 2a, Kelly's QA notes: the inner tab's own label + the file chip's
    // hover hint. es-AR is done; Chinese waits for a human.
    'inboxScreen.tabs.askMe', 'inboxScreen.fileMentionHint',
    // t-588, Nicolás's left-queue-list layout: the two section micro-labels.
    // es-AR is done; Chinese waits for a human.
    'inboxScreen.sectionForYou', 'inboxScreen.sectionEveryone',
    // t-588 stage 2c: the OUTSIDE section (webhooks + org, reusing TriggerHistoryTab
    // verbatim) and the composer. es-AR is done; Chinese waits for a human.
    'inboxScreen.sectionOutside', 'inboxScreen.outside', 'inboxScreen.outsideSubtitle',
    'inboxScreen.composerSend', 'inboxScreen.composerPlaceholder',
    // t-588, Dwight's QA B4/B5/B7/B12: the repeat badge, translated 'broadcast',
    // the 3-bucket relative time, and the non-counted "show more" fallback.
    // es-AR is done; Chinese waits for a human.
    'inboxScreen.showMore', 'inboxScreen.broadcast', 'inboxScreen.timeJustNow',
    'inboxScreen.timeAgo', 'inboxScreen.timeIn', 'inboxScreen.repeatHint',
    // t-616: Browse's "Local / custom" section and the pinned Anthropic-official
    // + Documents shelf. es-AR is done; Chinese waits for a human.
    'skillsTab.localCustom', 'skillsTab.localCustomHint', 'skillsTab.localBadge',
    'skillsTab.shadowsBundled', 'skillsTab.localUnreviewed', 'skillsTab.officialShelf',
    'skillsTab.officialShelfHint', 'skillsTab.pinned', 'skillsTab.officialBadge',
    'skillsTab.documentSkills', 'skillsTab.documentSkillsHint', 'skillsTab.notBundled',
    'skillsTab.onDemandApps', 'skillsTab.onDemandAppsHint', 'skillsTab.needsDisk', 'skillsTab.youHaveFree',
    'skillsTab.notEnoughSpace', 'skillsTab.spaceUnknown', 'skillsTab.requiresLabel', 'skillsTab.sizeSource',
    'skillsTab.installedByYou', // t-762 B6: awaiting a human translator, like the rest of this shelf
    // t-769: the curated bundled-skills shelf and its on/off switch. Same shelf, same wait for a human.
    'skillsTab.curatedSkills', 'skillsTab.curatedSkillsHint', 'skillsTab.curatedToggleFailed',
    'skillsTab.skillEnabled', 'skillsTab.authorizedUseOnly', 'skillsTab.enableSkill',
    'skillsTab.disableSkill', 'skillsTab.skillFootprint',
    'skillsTab.communityCatalog'
  ]);
  const e = pathsOf(en), z = pathsOf(zh);
  const untranslated = [];
  for (const [k, v] of e) {
    if (typeof v !== 'string' || !/[A-Za-z]{4}/.test(v)) continue; // symbols, ids, brands
    if (z.get(k) === v && !SAME_ON_PURPOSE.has(k) && !PENDING_HUMAN.has(k)) untranslated.push(k);
  }
  assert.deepEqual(untranslated, [], `${untranslated.length} Chinese strings are still English`);
  // The allowlists must not rot into a way of hiding real gaps.
  const stale = [...SAME_ON_PURPOSE].filter((k) => z.get(k) !== e.get(k));
  assert.deepEqual(stale, [], 'allowlisted keys that ARE translated — drop them from the list');
  const done = [...PENDING_HUMAN].filter((k) => z.get(k) !== e.get(k));
  assert.deepEqual(done, [], 'pending keys that ARE translated now — drop them from PENDING_HUMAN');
});
