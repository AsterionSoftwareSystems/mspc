'use strict';

// The UI half of PR #213: the Arabic locale, and right-to-left layout.
//
// It lands under ONE condition, the same one the terminal half landed under and
// the only condition the founder attached to shipping this with gaps: NOTHING
// CHANGES FOR A USER WHO HAS NOT SELECTED ARABIC. Not layout, not direction,
// not fonts, not spacing. These tests are that condition, plus the structural
// checks that keep a partial translation falling back to English cleanly.
//
// Arabic CORRECTNESS is NOT tested here and is NOT claimed. The strings were
// written by an agent, not reviewed by an Arabic reader. Everything below is
// about coverage, shape, and inertness — never about whether the Arabic reads
// well. Do not let a green run here be read as "the translation was checked".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const locale = (code) =>
  JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));

/** Every leaf path in a locale tree, arrays included by index. */
function leaves(node, prefix = '') {
  if (Array.isArray(node)) return node.flatMap((v, i) => leaves(v, `${prefix}.${i}`));
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
  }
  return [[prefix, node]];
}
const pathsOf = (o) => new Map(leaves(o));

/** Source with comments removed, for assertions about what the CODE does. */
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const en = locale('en');
const ar = locale('ar');
const zh = locale('zh-CN');

// --- the gate: inert for everyone who did not pick Arabic ------------------

test('direction is decided by the SELECTED language and nothing else', () => {
  const src = read('src/renderer/src/i18n/useDirection.ts');
  // Comments stripped throughout this file: these modules explain at length what
  // they refuse to read, and naming an API must not read as calling it.
  const code = strip(src);
  // Not the OS, not the browser, not the content on screen. Each of these would
  // mirror the UI of a user who never asked for it.
  for (const sniff of ['navigator', 'matchMedia', 'textContent']) {
    assert.ok(!code.includes(sniff), `useDirection reads ${sniff} — that is not a user choice`);
  }
  assert.match(code, /isRtlLanguage\(i18n\.language\)/);
});

test('an unregistered language code is left-to-right, never guessed at', () => {
  const src = read('src/renderer/src/i18n/index.ts');
  // Exact set membership. A prefix match ('ar-EG'.startsWith('ar')) or a script
  // guess would let an unknown value mirror somebody's UI, and LTR is the
  // direction every existing user already has.
  assert.match(src, /RTL_CODES\.has\(lng\)/,
    'isRtlLanguage must be exact-match on a registered code');
  assert.match(src, /LANGUAGES\.filter\(\(l\) => l\.dir === 'rtl'\)/,
    'the RTL set must be derived from LANGUAGES, not maintained separately');
});

test('every RTL CSS rule is scoped to [dir="rtl"], so LTR sees no change at all', () => {
  const css = read('src/renderer/src/design/global.css');
  const marker = css.indexOf('─── RTL app language');
  assert.ok(marker > 0, 'the RTL section vanished');
  // Start at the comment's OPENING delimiter, or strip() sees a dangling `*/`
  // and eats the wrong span.
  const start = css.lastIndexOf('/*', marker);
  const next = css.indexOf('/* ───', marker + 20);
  // Comments stripped first: this section explains WHY each rule exists, in
  // prose that otherwise reads like a selector list.
  const body = strip(next > 0 ? css.slice(start, next) : css.slice(start));
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  const selectors = lines.filter((l) => /^[.[#a-z]/.test(l) && (l.includes('{') || l.endsWith(',')));
  assert.ok(selectors.length >= 5, `expected the RTL rules, found ${selectors.length}`);
  for (const sel of selectors) {
    assert.ok(sel.includes('[dir="rtl"]'),
      `an unscoped rule in the RTL section changes layout for everyone: ${sel.trim()}`);
  }
});

test('the terminal grid is pinned LTR under an RTL page', () => {
  // `direction` inherits. Without this the xterm viewport picks up rtl from
  // <html>, right-aligns the whole cell grid, and reverses every box-drawing
  // frame — while the pty still addresses columns from the left. Per-row
  // direction is a different layer (.cth-bidi) and is not affected.
  const css = strip(read('src/renderer/src/design/global.css'));
  // Every part of the grid, checked one at a time. A single regex over the whole
  // rule passes while three of the four selectors are missing — the root alone
  // does cover the rows by inheritance, but the viewport carries the scrollbar
  // and the measure container decides cell width, and a partial removal here
  // must not read as green.
  const rule = css.slice(css.indexOf('[dir="rtl"] .xterm'));
  const decl = rule.slice(0, rule.indexOf('}') + 1);
  assert.match(decl, /direction: ltr;/, 'the xterm pin lost its declaration');
  for (const sel of ['.xterm', '.xterm-viewport', '.xterm-screen', '.xterm-rows',
                     '.xterm-width-cache-measure-container']) {
    // Anchored on the selector's END. `.xterm` is a prefix of every other name
    // here, so a plain substring test reports the root as pinned when only
    // `.xterm-viewport` survives.
    const re = new RegExp(`\\[dir="rtl"\\] \\${sel}(?=\\s*[,{])`);
    assert.match(decl, re,
      `${sel} is not pinned to ltr, so an RTL app language mirrors part of the terminal`);
  }
});

test('content direction in components is gated, never content-sniffed', () => {
  // `dir="auto"` resolves from the first strong character, so ungated it flips
  // a block of an ENGLISH user's UI the moment an agent writes a line of
  // Arabic into it. Every site has to be behind the language gate.
  const files = [
    'components/AddAgentModal', 'components/AgentStrip', 'components/AskMeTab',
    'components/CommandCenterPanel', 'components/FullscreenTerminal',
    'components/MemoryPanel', 'components/MessageQueueComposer',
    'components/TasksKanban', 'components/ThreadsPanel',
    'components/triggers/ContextSection', 'components/triggers/SchedulesSection',
    'components/triggers/TriggerHistoryTab'
  ];
  let gated = 0;
  for (const f of files) {
    const src = read(`src/renderer/src/${f}.tsx`);
    const bare = src.match(/dir="auto"/g) ?? [];
    assert.equal(bare.length, 0,
      `${f} has an UNGATED dir="auto" — it fires for an English user`);
    const g = src.match(/dir=\{rtl \? 'auto' : undefined\}/g) ?? [];
    if (g.length) {
      assert.match(src, /const rtl = useRtl\(\);/, `${f} uses rtl without reading it`);
      assert.match(src, /from '@\/i18n\/useDirection'/, `${f} never imports the gate`);
    }
    gated += g.length;
  }
  assert.ok(gated >= 17, `expected the PR's dir sites to be carried over, found ${gated}`);
});

test('the markdown auto-direction plugin only runs for an RTL language', () => {
  // The one piece Kevin held explicitly, because it is content-driven by design:
  // an English user reading a document that happens to contain Arabic would
  // have had blocks of it mirrored.
  const src = read('src/renderer/src/markdown/MarkdownPreview.tsx');
  assert.match(src, /rehypePlugins=\{rtl \? AUTO_DIR_PLUGINS : NO_PLUGINS\}/,
    'rehypeAutoDir is not behind the language gate');
  assert.match(src, /const rtl = useRtl\(\);/);
  // And the security invariant it sits next to is unchanged.
  assert.ok(!src.includes('rehypeRaw'), 'rehype-raw must never be added here');
});

test('no unbundled webfont rides in with the Arabic locale', () => {
  // PR #213 added IBM Plex Sans Arabic to every token stack and re-added the
  // Google Fonts <link> that 41ea4c37 deliberately removed — a network fetch on
  // boot, blocked in mainland China, and an ungated font change for every user.
  // The bundled stacks already name system Arabic faces, so nothing is needed.
  const tokens = read('src/renderer/src/design/tokens.css');
  const html = read('src/renderer/index.html');
  assert.ok(!tokens.includes('IBM Plex Sans Arabic'),
    'an unbundled font in a token stack changes type for every user');
  assert.doesNotMatch(html, /<link[^>]*fonts\.googleapis\.com/,
    'the Google Fonts link is back — the app must render its own type offline');
  assert.match(html, /font-src 'self'/,
    'the CSP no longer pins fonts to the bundle');
  for (const face of ['Geeza Pro', 'Noto Naskh Arabic']) {
    assert.ok(tokens.includes(face), `${face} fallback is missing from the token stacks`);
  }
});

// --- coverage and shape: what makes a PARTIAL translation safe -------------

test('English is still the fallback, and Arabic is still never auto-detected', () => {
  // ADAPTED, not dropped (2026-09-11). This used to forbid the token `navigator`
  // outright, to stop a new locale from switching on OS auto-detect for
  // everybody. The fork's owner then asked for ONE language to be followed —
  // Spanish — so the blanket ban is no longer true, but the thing it protected
  // still is: no Arabic machine's UI may move on its own.
  //
  // That guarantee is now behavioural, in `language-startup.test.cjs`, which
  // boots i18n with a stubbed OS locale and checks the language that comes out.
  // A source-text pin could never have proved it; it only forbade a word.
  const code = strip(read('src/renderer/src/i18n/index.ts'));
  assert.match(code, /return 'en';/, 'the fallback language must stay English');
  assert.match(code, /fallbackLng: 'en'/, 'a missing Arabic key must fall back to English');
  assert.ok(!/['\"`]ar['\"`]\s*;?\s*\/\/.*auto|return 'ar'/.test(code),
    'no path may hand back Arabic without the user asking for it');
});

test('ar is registered everywhere a language has to be registered', () => {
  const src = read('src/renderer/src/i18n/index.ts');
  assert.match(src, /ar: \{ translation: ar \}/, 'ar is missing from resources');
  assert.match(src, /supportedLngs: \[[^\]]*'ar'[^\]]*\]/, 'ar is missing from supportedLngs');
  assert.match(src, /code: 'ar'[^}]*dir: 'rtl'/, 'ar is not marked right-to-left');
});

test('every locale has exactly the same key tree', () => {
  const e = pathsOf(en), a = pathsOf(ar), z = pathsOf(zh);
  const missing = [...e.keys()].filter((k) => !a.has(k));
  const extra = [...a.keys()].filter((k) => !e.has(k));
  assert.deepEqual(missing, [], 'ar is missing keys — they would silently fall back');
  assert.deepEqual(extra, [], 'ar has keys en does not — dead strings');
  assert.equal(z.size, e.size, 'zh-CN drifted from en');
  assert.ok(e.size > 1000, `sanity: only ${e.size} keys found`);
});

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

test('no Arabic string is left as its English source', () => {
  // A copied English string is worse than a missing one: a missing key falls
  // back to English deliberately, a copied one looks translated and is not.
  // Strings that are IDENTICAL ON PURPOSE. Each is a proper noun, a literal
  // path the user types, or a pure format string — translating any of them
  // would make the UI wrong, not more Arabic.
  const SAME_ON_PURPOSE = new Set([
    'cafeteria.exchange.12.1', // god-oscar-pause-001: a cafeteria pause beat, '...' in every locale (t-590 S13)
    'cafeteria.exchange.26.1',
    'floorBackup.accountMatched',            // "{{label}}" — pure interpolation (t-477)
    'settings.connections.slack',            // product name
    'skillsTab.apache2Badge',                // t-616: a license name, kept the same in every locale
    'onboarding.providerBlurb.claude',       // "Claude Code — Anthropic": two product names
    'onboarding.providerBlurb.codex',
    'onboarding.providerBlurb.antigravity',
    'onboarding.providerBlurb.gemini',
    'addAgent.projectPlaceholder',           // /path/to/your/project — a filesystem path
    'onboarding.home.placeholder',           // /path/to/HarnessAgents — same
    'mcpDefaults.toggleNote',                // "{{id}}: {{state}}" — pure interpolation
    'webhooksSection.summary',               // "{{count}} · {{state}}" — same
    'triggersTab.channelSlack',              // product name, same convention as settings.connections.slack
    'triggerHistory.sectionSlack',  // t-588s S2: product name, same convention
    'inboxScreen.repeatCount',                // "{{count}}×" — pure interpolation + symbol, same convention
    'pairingConfirm.osLinux',                 // t-651: an OS product name, never translated
    'pairingConfirm.osWindows',               // t-651: same as osLinux
    'mainUi.scmAstralUnavailableDetail'       // t-2036: "{{reason}}" — pure interpolation, same convention as floorBackup.accountMatched
  ]);
  // PENDING HUMAN TRANSLATION, declared (t-437). The English was fixed at the
  // source for all four locales at once — per-platform splits and rewrites of
  // copy that stated something false — and the new or changed keys carry the
  // English here rather than invented Arabic. Named, not hidden: every entry
  // must still BE the English, so the day a human translates one, the stale
  // check below demands it leave this list.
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
    // t-771: the failed-revoke warning carries English until a native speaker translates it.
    'webhooksSection.revokeFailed',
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
    // Arabic waits for a human, never an invented string.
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
    // new-session warning). es-AR is done; Arabic waits for a human.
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
    'addAgent.account', 'addAgent.accountDefault', 'editAgent.confirmAccountChange',
    // t-2116: god's engine-row restart-now confirm + the running-vs-roster mismatch note.
    'editAgent.confirmRestartOnAccount', 'editAgent.accountMismatch',
    // t-487: sourced signals for grok/opencode/copilot/gemini + Crush's
    // distinct no-login state + Copilot's TUI-internal /login hint.
    'settings.accounts.login.api-key', 'settings.accounts.login.copilotHint',
    'settings.accounts.machineWideNote',
    // t-676: Codex accounts — the new Settings block + the codex picker's
    // default option in Add/Edit Agent. es-AR is done; Arabic waits for a human.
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
    // t-494: the theme switch says archived, not deleted, and names the agent it could not stop. es-AR is done; Arabic waits for a human.
    'officeTheme.deleteCount', 'officeTheme.deleteCountPlural', 'officeTheme.deleteSwitch', 'officeTheme.switchAbortedAgent',
    // t-496: the direct agent delete (its confirm and buttons). es-AR is done; Arabic waits for a human.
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
    // t-520 stage 1: the Pro Memory screen's Graph | List switcher. es-AR is done; Arabic waits for a human.
    'commandCenter.memoryViews.label', 'commandCenter.memoryViews.graph', 'commandCenter.memoryViews.list', 'commandCenter.memoryHeader',
    // t-533 (B3, t512-backlog-jim.md item 6): the ask-me rail badge's aria label. es-AR is done; Arabic waits for a human.
    'fullscreenTerminal.askMeWaitingAria', 'fullscreenTerminal.askMeWaitingAriaPlural',
    // t-520 stage 3: the Results view and its search box. es-AR is done; Arabic waits for a human.
    'commandCenter.memoryViews.results', 'commandCenter.memoryViews.searchPlaceholder',
    // t-520 stage 4: the WHOSE MEMORY chips. es-AR is done; Arabic waits for a human.
    'commandCenter.memoryViews.whose', 'commandCenter.memoryViews.everyone',
    // t-546 stage 1: the Automations screen's title and filters. es-AR is done; Arabic waits for a human.
    'triggersTab.automations', 'triggersTab.filterAll', 'triggersTab.filterScheduled', 'triggersTab.filterContext',
    'triggersTab.filterWebhooks', 'triggersTab.filterOrganisation',
    // t-546 stage 2: the schedule editor's autoCompact checkbox. es-AR is done; Arabic waits for a human.
    'schedulesSection.autoCompact',
    // t-546 stage 3: the Automations rows' descriptors. es-AR is done; Arabic waits for a human.
    'triggersTab.descEvery', 'triggersTab.descChecksEvery', 'triggersTab.descFromPct', 'triggersTab.orgRowName',
    // t-546 stage 4: "New automation". es-AR is done; Arabic waits for a human.
    'triggersTab.newAutomation',
    // t-588 stage 1: the Pro Inbox screen's title. es-AR is done; Arabic waits for a human.
    'inboxScreen.title',
    // t-588 stage 2a: the Everyone/routed-messages feed's copy and the 7 act-chip labels.
    // es-AR is done; Arabic waits for a human.
    'inboxScreen.everyone', 'inboxScreen.everyoneSubtitle', 'inboxScreen.needsReply',
    'inboxScreen.showMoreLine', 'inboxScreen.showMoreLines', 'inboxScreen.empty',
    'inboxScreen.actRequest', 'inboxScreen.actInform', 'inboxScreen.actPropose',
    'inboxScreen.actQuery', 'inboxScreen.actAgree', 'inboxScreen.actRefuse', 'inboxScreen.actDone',
    // t-588 stage 2a, Kelly's QA notes: the inner tab's own label + the file chip's
    // hover hint. es-AR is done; Arabic waits for a human.
    'inboxScreen.tabs.askMe', 'inboxScreen.fileMentionHint',
    // t-588, Nicolás's left-queue-list layout: the two section micro-labels.
    // es-AR is done; Arabic waits for a human.
    'inboxScreen.sectionForYou', 'inboxScreen.sectionEveryone',
    // t-588 stage 2c: the OUTSIDE section (webhooks + org, reusing TriggerHistoryTab
    // verbatim) and the composer. es-AR is done; Arabic waits for a human.
    'inboxScreen.sectionOutside', 'inboxScreen.outside', 'inboxScreen.outsideSubtitle',
    'inboxScreen.composerSend', 'inboxScreen.composerPlaceholder',
    // t-588, Dwight's QA B4/B5/B7/B12: the repeat badge, translated 'broadcast',
    // the 3-bucket relative time, and the non-counted "show more" fallback.
    // es-AR is done; Arabic waits for a human.
    'inboxScreen.showMore', 'inboxScreen.broadcast', 'inboxScreen.timeJustNow',
    'inboxScreen.timeAgo', 'inboxScreen.timeIn', 'inboxScreen.repeatHint',
    // t-616: Browse's "Local / custom" section and the pinned Anthropic-official
    // + Documents shelf. es-AR is done; Arabic waits for a human.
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
  const e = pathsOf(en), a = pathsOf(ar);
  const untranslated = [];
  for (const [k, v] of e) {
    if (typeof v !== 'string' || !/[A-Za-z]{4}/.test(v)) continue; // symbols, ids, brands
    if (a.get(k) === v && !SAME_ON_PURPOSE.has(k) && !PENDING_HUMAN.has(k)) untranslated.push(k);
  }
  assert.deepEqual(untranslated, [], `${untranslated.length} Arabic strings are still English`);
  // The allowlists must not rot into a way of hiding real gaps.
  const stale = [...SAME_ON_PURPOSE].filter((k) => a.get(k) !== e.get(k));
  assert.deepEqual(stale, [], 'allowlisted keys that ARE translated — drop them from the list');
  const done = [...PENDING_HUMAN].filter((k) => a.get(k) !== e.get(k));
  assert.deepEqual(done, [], 'pending keys that ARE translated now — drop them from PENDING_HUMAN');
});

test('every interpolation variable survives translation', () => {
  // `{{godName}}` mistyped is a literal "{{godname}}" on screen, and i18next
  // will not warn. This is the highest-frequency way a locale file breaks.
  const e = pathsOf(en), a = pathsOf(ar), z = pathsOf(zh);
  const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
  const bad = [];
  for (const [k, v] of e) {
    if (vars(v) !== vars(a.get(k))) bad.push(`ar ${k}: [${vars(v)}] -> [${vars(a.get(k))}]`);
    if (vars(v) !== vars(z.get(k))) bad.push(`zh ${k}: [${vars(v)}] -> [${vars(z.get(k))}]`);
  }
  assert.deepEqual(bad, []);
  // Positive control: the comparison above can actually fail.
  assert.notEqual(vars('a {{x}}'), vars('a'));
});

test('inline markup and array shapes are preserved', () => {
  // Several onboarding strings carry <strong>; the office flavour lines are
  // arrays indexed by the scene, so a short array is an out-of-range read.
  const e = pathsOf(en), a = pathsOf(ar);
  const tags = (s) => [...String(s).matchAll(/<\/?([a-z]+)>/g)].map((m) => m[1]).sort().join(',');
  for (const [k, v] of e) {
    assert.equal(tags(a.get(k)), tags(v), `markup changed in ${k}`);
  }
  const count = (o, p) => p.split('.').reduce((n, s) => n?.[s], o);
  for (const p of ['office.errand.smoke', 'office.suckUp', 'office.gossip', 'office.cheer']) {
    assert.equal(count(ar, p).length, count(en, p).length, `${p} changed length`);
  }
});

test('the terminal setting still explains its performance cost, in every locale', () => {
  // The founder's amendment moved this setting's default onto the language but
  // explicitly kept the control, because ON swaps the renderer and costs speed.
  // Losing that explanation would be a real regression.
  for (const [code, l] of [['en', en], ['zh-CN', zh], ['ar', ar]]) {
    const g = l.settings.general;
    assert.ok(g.arabicTerminalDesc, `${code} lost arabicTerminalDesc`);
    assert.ok(g.arabicTerminalDesc.length > 80,
      `${code}'s description is too short to still explain the tradeoff`);
    assert.ok(g.arabicTerminalFollowsLanguage,
      `${code} never says the value is coming from the language`);
  }
  // en names the two renderers explicitly; that is the substance of the note.
  assert.match(en.settings.general.arabicTerminalDesc, /GPU/);
});
