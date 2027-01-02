import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, powerMonitor, powerSaveBlocker, screen, shell, Notification } from 'electron';
import { registerFloorBackupIpc, noteKnownFolder } from './floorBackup';
import { sweepDisconnectedAtBoot } from './disconnectSweep';
import { buildAgentProfile } from './agentProfile';
import { createQuitGuard } from './quitGuard';
import { resolveAppIdentity, UPSTREAM_APP_NAME } from './appIdentity';
import { setMainLanguage, currentMainLanguage, mainT } from './i18n';
import { createConsoleForwarder, isBootEventKind } from './rendererConsole';
import { probeHive } from './startupHive';
import { normalizeHiveAtStartup, type HiveProbe } from '../shared/hiveAtStartup';
import { installQuitSignals } from './quitSignals';
import { createExitLog, installExitLog, platformExitHardPath } from './exitLog';
import { startStallWatch } from './mainStall';
import { timedSync } from './ipcSlow';
import { openHiveGuarded, bootstrapPlan } from './hiveOpen';
import { windowGeometryFor } from './windowGeometry';
import { createWindowGuard } from './windowGuard';
import { isInAppNavigation } from './navigationGuard';
import { allowPermissionRequest, allowPermissionCheck } from './permissionPolicy';
import { registerFloorContentIpc } from './floorContent';
import { resolveClaudeAccount, claudeConfigDirOverride, ACCOUNT_DEFAULT } from '../shared/claudeProfiles';
import { configDirsFromListing, defaultClaudeDir, legacyClaudeAltDir, listClaudeProfiles, registerClaudeProfileIpc, resolveResumeConfigDir } from './claudeProfiles';
import { registerProviderAccountIpc } from './providerAccounts';
import { registerCodexAccountIpc } from './codexAccounts';
import { execFileSync, spawn } from 'node:child_process';
import {
  rmSync, existsSync, readFileSync, readdirSync, statSync, cpSync, writeFileSync,
  unlinkSync, mkdirSync, renameSync, createWriteStream, copyFileSync, lstatSync,
  readlinkSync, symlinkSync, writeSync, statfsSync,
  openSync, fsyncSync, closeSync
} from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { join, resolve, sep, basename, dirname, isAbsolute } from 'node:path';
import { freemem, homedir, hostname, totalmem, userInfo } from 'node:os';
import { request as httpsRequest } from 'node:https';
import { PtyManager, type SpawnOptions } from './pty';
import { resolveCommand as resolveCliCommand, isSafeCommandName, claudeNpmPackageOf } from './shellEnv';
import { initAutoUpdater, abortPendingRestart } from './updater';
import { RealtimeFloorWatcher } from './realtimeFloorWatcher';
import {
  readConfig, writeConfig, setAgentTokenCap, resetConfig, onConfigWritten, ensureHarnessHome, ensureClaudePermissionsAccepted,
  modelForRole, OPS_STANDUP_MISSION, HEARTBEAT_MISSION, COMPACT_MAINTENANCE_MISSION, type HarnessConfig, type ScheduledMission,
  type TeamsConfig
} from './config';
import { TeamLink, loadOrCreateTeamKey, signCanonical } from './teamlink/teamlink';
import { shouldLogAnnounce, TEAM_ANNOUNCE_LOG_POLICY, type LoggedAnnounce } from './teamlink/announceLog';
import { Discovery, DEFAULT_PORT as TEAM_DEFAULT_PORT, listLanInterfaces as listTeamLanInterfaces,
  type Announce as TeamAnnounce } from './teamlink/discovery';
import { checkFirewall as checkTeamFirewall, repairFirewall as repairTeamFirewall, ruleProgramFor as teamFirewallProgram,
  setNetworkPrivate as setTeamNetworkPrivate, settlementIsCurrent as teamFirewallSettlementIsCurrent,
  layerIsCurrent as teamFirewallLayerIsCurrent,
  type FirewallEvaluation, type RunProcess as FirewallRunProcess } from './teamlink/firewall';
import type { TeamFirewallView } from '../shared/teamsIpc';
import {
  startPairingServer, requestHandshake, requestPairingConfirm, signHandshake, signPairingConfirm,
  requestEnvelope, requestRoleConfirmation, signRoleConfirmation, signRoleRequest,
  type PairingHandshake as TeamHandshake, type PairingConfirmRecord, type UnsignedPairingConfirm
} from './teamlink/gateway';
import { PairingState, completeSymmetricPairing, dispatchLegacyPairing, ownDisclosureForInbound, pendingAwaitingOurConfirm, recordCandidateHandshake, resolvePairingSelection, sessionForTransportRestart } from './teamlink/pairing';
import { peerControlsRequest, peerWriteErrorMessage, selfRenameRequest, unpairRequest } from './teamlink/controls';
import { LocalReviewDesk } from './teamlink/review';
import { incorporateRequest, type ProjectResolver } from './teamlink/incorporate';
import { resolveProjectByRootCommit } from './teamlink/projectId';
import { LayerTeardown, teamTransportShape, teardownFailureSummary, type TeardownOutcome } from './teamlink/layer';
// t-921: the four halves of the presence beat. WHERE to look (scanPlan), HOW to knock (probe),
// WHEN to ask again (heartbeat), and WHAT an answer means (sweepBeat).
import { planScan, SCAN_CONCURRENCY_PER_INTERFACE, SCAN_PROBE_TIMEOUT_MS } from './teamlink/scanPlan';
import { probeAll } from './teamlink/probe';
import { shouldProbe, applyProbe, HEARTBEAT_FRESH_MS } from './teamlink/heartbeat';
import { PRESENCE_BEAT_MS, FIRST_BEAT_DELAY_MS, HANDSHAKE_TIMEOUT_MS, HANDSHAKE_CONCURRENCY,
  sweepDue, peerProbeTarget, candidateFromHandshake, replyIsPinnedPeer, isIdentityConflict } from './teamlink/sweepBeat';
import type { TeamRecord } from './teamlink/store';
import { buildLocalStatusPayload, STATUS_FEATURE, STATUS_PUBLISH_MS, statusForPeer, TeamStatusStore } from './teamlink/status';
import { TeamDeliveryStore } from './teamlink/delivery';
import { TeamInboundPipeline } from './teamlink/pipeline';
import { TeamWorkflowStore } from './teamlink/workflow';
import { TeamOffloadStore, drainOffloadPeer, proposalDigest } from './teamlink/offload';
import { TeamConvergenceStore, joinConvergence, locallyImportedArtifacts, type ConvergenceResponse } from './teamlink/convergence';
import { ArtifactTransferStore, MAX_TRANSFER_BYTES, type TransferContentType } from './teamlink/transfer';
import { secretContentKind } from './teamlink/secretScan';
import { acceptInboundStatus, makeStatusEnvelope, sendOutboundArtifact, transferChunkFromEnvelope, transferOfferFromEnvelope } from './teamlink/statusTransferWire';
import { TeamQuarantine } from './teamlink/quarantine';
import { roleProofRefusalNote } from './teamlink/roleProof';
import { baseFactsFor, realGit, resolveProjectRepo } from './teamlink/baseVerify';
import { convergenceVerification, importClaimedArtifacts, sendCandidateArtifact } from './teamlink/remoteArtifact';
import { buildRemoteTaskCard, remoteTaskCardId, remoteTaskFactsFrom } from './teamlink/remoteTaskCard';
import { prepareResultBranch } from './teamlink/resultBranch';
import { AcceptedRequestStore, acceptedRequestsPath, materializationDecision, payloadDigest } from './teamlink/acceptedRequests';
import { buildRemoteTaskResponse, settlementSpend, spendBetween, taskResponseAllowed, unsignedTaskResponse, type RemoteTaskResponsePayload } from './teamlink/remoteTaskResponse';
import { RemoteTaskMeter, remoteTaskMeterPath } from './teamlink/remoteTaskMeter';
import { markAttempted as markAskMeAttempted, markNotified as markAskMeNotified,
  pendingNotices as askMePendingNotices,
  type NotifiedDeps as AskMeNotifiedDeps } from './askMeNotified';
import { randomUUID as randomTeamMessageId } from 'node:crypto';
import { signEnvelope as signTeamEnvelope, type TeamEnvelope } from './teamlink/envelope';
import { buildMessagePayload, messageRefusalKey, MessageRate, RecentEnvelopes,
  parseSeenEnvelopes, serializeSeenEnvelopes, TEAM_MESSAGE_PROJECT } from './teamlink/messageWire';
import { grantOnPair, grantOnUpgrade } from './teamlink/pairGrant';
import { resolveLocalRecipient } from './teamlink/localRecipient';
import { usageTokens } from '../shared/usageTokens';
import { TASK_ARCHIVE_FILE } from '../shared/taskArchive';
import { SYSTEM_RESUME_NOTIFY_MS, sleepResumeMessage } from '../shared/sleepGap';
import { hasOpenAsk } from '../shared/humanQA';
import { redactConfig, redactWebhookTriggers, redactOrgTrigger, type OrgTriggerView, type RedactedHarnessConfig } from '../shared/redactConfig';
import { createTaskRouteExtension, inboundTaskAllowed, inboundTaskBudgetAllowed, outboundTaskAllowed, receiveTaskEnvelope } from './teamlink/taskWire';
import { registerTeamRoutingExtension, unregisterTeamRoutingExtension } from './teamlink/routing';
import { describeOffload, dispatchRefusalReason, liveMachineMeasurable, offloadFactsFor, teamTaskBody, dispatchLanded, type OffloadRequest } from './teamlink/offloadRequest';
import type { ClassifierFacts } from './teamlink/offload';
import type { TeamsScanResult, TeamsSnapshot, TeamSweepView } from '../shared/teamsIpc';
import { listDir, readFileText, readFileBinary, writeFileText, statAbs, expandTilde } from './fs';
import { allowedRoots, rootAllowed, pathAllowed, cwdsFromRoster } from './fsRoots';
import { setCredentialRefusalLog } from './fs';
import { skillRevealTarget } from './skillReveal';
import { normalizeWeekly, weeklyDelayMs } from '../shared/weeklySchedule';
import {
  getBranch, getStatus, getLog, getBranches, getAheadBehind, isRepo, getDiff, mainRepoRoot,
  removeWorktree, worktreeHasUnintegratedWork, worktreeIsGcSafe,
  getLogGraph, getCommitFiles, getFileAtRev, compareRefs, listWorktrees, checkoutRef
} from './git';
import { selectBackend, closeAstralBackends, closeAstralStoreHandles, openAstralBackends, openAstralStores, loadAstral, armLockLease, leaseState, storeLeaseState, noteLeaseRolledBack, wasLeaseRolledBack, astralUnavailableReason, DEFAULT_ASTRAL_MODULE, type AstralHandle } from './scm/select';
import { planLeaseRollbackFor, runLeaseRollback, leaseRollbackSummary, type RollbackableStore } from './scm/astralLeaseRollback';
import { shouldIdleVerify, verifyOneStore, IDLE_VERIFY_QUIET_MS } from './scm/astralIdleVerify';
import { bannerAction } from './scm/astralBannerDecision';
import type { BackendMode, OpContext, SourceControlBackend, Workspace } from './scm/types';
import { loadQuarantineHandle, listQuarantine, confirmDeleteQuarantine, type QuarantineEntry, type ConfirmDeleteResult } from './scm/astralQuarantine';
import { maybeRecoverAstralAfterCrash } from './scm/astralCrashRecovery';
import { migrateAstralStore, migrationLogEvent, type MigratableStore } from './scm/astralStoreMigrate';
import { HiveManager, redactSecrets, type AgentMeta, type HiveMessage, type HiveTask, type HiveOpenGate } from './hive';
import { HookServer, activitySecAgo } from './hooks';
import { UsageWindowStore, liveFiveHour, usageLineText } from './usageWindows';
import type { AgentPlanFacts } from './hive';
import { planAccountKey, resolvePlan } from '../shared/providerPlans';
import { CircuitBreaker, type BreakerInput } from './breaker';
import { holdsSuiteSlot } from './suiteLock';
import type { UsageProvider } from './usage';
import { MemoryManager } from './memory';
import { KnowledgeManager } from './knowledge';
import { MemoryReflector, BUDGET_BYTES, type ReflectSettings, atomicWrite } from './reflect';
import { PersistStore } from './db';
import { readContextTokens, seedSessionTranscript, sessionSearchDirs, resolveSessionCwd, configureUsageIndex, closeUsageIndex } from './transcript';
import { listIssues, listCIRuns } from './github';
import { SlackWebhookServer, SlackReplyServer, postSlackReply, type SlackEventFile } from './slack';
import {
  WebhookServer,
  type WebhookDispatch, type WebhookEndpointRef, type WebhookInbound, type WebhookTaskStatus
} from './webhook';
import {
  classifyInboundKind, isAutoAllowed,
  DEFAULT_CONTEXT_TRIGGER, DEFAULT_ORG_TRIGGER, DEFAULT_TRIGGER_MODE, DEFAULT_WEBHOOK_SCHEMA,
  type ContextRule, type ContextTriggerConfig, type InboundKind, type OrgTriggerConfig,
  type TriggerHistoryEntry, type TriggerMode, type WebhookTrigger
} from '../shared/triggers';
import {
  appendTriggerHistory, appendTriggerHistoryChecked, clearTriggerHistory, listTriggerHistory, updateTriggerHistory
} from './triggerHistory';
import { recordSlackInbound, recordSlackOutbound, slackModeOf, slackReplayOf, type SlackInboundForLedger } from './slackHistory';
import { decideHeld } from './triggerDecide';
import { transcribeWithGroq, DEFAULT_GROQ_MODEL } from './freeflow';
import { initStapler } from './stapler';
import { gateClaudeConfig } from './claudeConfigGate';
import { claudeConfigFilePath } from '../shared/claudeConfigGuard';
import { registerRealtimeIpc } from './realtime';
import { registerRealtimeActionIpc } from './realtimeActions';
import { initCompletionWatcher } from './realtimeCompletionWatcher';
import type { TaskCard, InboxMessage } from './realtimeCompletionWatcher';
import { TelemetryCollector } from './telemetry';
import { CostLedgerTotals } from './costLifetime';
import { analytics, isRendererMessageSurface } from './analytics';
import type { SpawnFailReason } from './analytics';
import { IntegrationBroker } from './integrationBroker';
import * as integrations from './integrations';
import { validateBaseUrl, buildAuthHeaders, resolveUpstreamUrl, secretRefFor, INTEGRATION_TEMPLATES, INTEGRATION_ERRORS_NS } from '../shared/integrations';
import { codedText } from '../shared/codedError';
import { RosterStore, rosterBackupDir } from './roster';
import { deleteAgentRecord, previewAgentDelete, type AgentDeleteDeps } from './agentDelete';
import { buildWorkerLaunch } from './workerLaunch';
import { ControlRegistry, DELIVERY_PAUSE_TEXT, isDeliveryPauseReason, type DeliveryPauseInfo, type DeliveryPauseReason } from './control';
import { WedgeAskBook, humanWedgeResponse, wedgeCardAgent, wedgeCardText, WEDGE_CARD_PREFIX, type AdoptableCard } from './wedgeAsk';
import { killTreeVerified, killScopeVerified, scopeCgroupDir, mergeSurvivors } from './procTree';
import type { TreeKillResult } from './procTree';
import { WorkerWakeWatchdog, WORKER_WAKE_ASSIGNED_NUDGE, WORKER_WAKE_HOLDING_REPEATS, WORKER_WAKE_IDLE_MS, deliveryPendingField, type WorkerWakeFacts } from './workerWake';
import { EngineErrorGate, codexRolloutTail, engineTurnStartedSince, readLastEngineTurn, type EngineTurn } from './engineTurns';
import { effectiveOrder, exhausted, lastRateLimits, pickAccount, type AccountWindows } from '../shared/codexPool';
import { listCodexAccounts } from '../shared/codexAccounts';
import { CODEX_NPM_PACKAGE, codexInstallArgs, compareVersions, parseCodexVersion, planCodexUpdate, type CodexAgentState } from './codexUpdate';
import { parseCodexModelsCache, pickNewestCatalog, type LiveCodexCatalog } from '../shared/codexModels';
import { inboxNudgeText, nudgeMarker } from '../shared/hiveNudge';
import { terminalCandidates, noTerminalMessage } from '../shared/terminalLauncher';
import { resolveGodName } from '../shared/godIdentity';
import { fetchHireManifest, readHireManifestFiles } from './hire';
import { parseHireDeepLink, type HireManifest } from '../shared/hire';
import { ClosingTimeController } from './closingTime';
import { AvailabilityBook, availabilityFields, availabilitySourceFields, breakerBlocksWork, breakerSource, resolveAvailability } from './availability';
import { ClaudeConfigNotifier, configFloorText, diagnoseConfigPath } from './claudeConfigNotice';
import { stuckSignals, stuckFactsFor } from './stuckAgent';
import { isWedged } from '../shared/deliveryBackoff';
import { writeScreenCapture } from './screenCapture';
import { ScreenCaptureBook, screenAvailabilityField } from '../shared/screenClassify';
import { UnstickController, makeRestart } from './unstick';
import { makeRotate, rotateGate } from './rotate';
import {
  argsWithAutoModeFlag,
  stripExcludedAutoMode,
  inferAgentProvider,
  isAgentProvider,
  isClaudeProvider,
  nonInteractiveEnvForProvider,
  providerPreset,
  installInfoForProvider,
  type AgentProvider
} from '../shared/agentProvider';
import { pastePayloadFor } from '../shared/providerAutomation';
import { typeAndSubmit, shouldVerifySubmit, sanitizeDeliveryLog, screenText, awaitDraftConsumed, retryUnsubmittedEnter, type DeliveryLogKind } from '../shared/submitVerify';
import { buildMissingCliScript, chooseInstallRung, InstallOncePerSession } from './cliInstall';
import { loginCommandFor } from './loginRequired';
import { lastOutputLines, missingCliCard, planMissingCliMessage, brokenShimCard, planBrokenShimMessage, scmAstralUnavailableCard, scmAstralDefaultBlockedCard, scmAstralLeaseDegradedCard } from './enginePreflight';
import { detectNodeVersion, nodeIsUsable, resolveNodeInstaller } from './nodeInstall';
import { toolCatalog, type ToolStatus } from '../shared/toolCatalog';
import { FORK_NAME } from '../shared/fork';
import { listLocalSkills, skillsPerCwd, loadCatalog, installSkill, installCuratedSkill, uninstallSkill, validateSkillCatalog, readCuratedCatalog, onDemandAppViews, curatedSkillViews, type LocalSkill, type OnDemandAppView, type CuratedSkillView } from './skills';
import { vendoredSkillIndex } from '../shared/vendoredSkills';
import { revokeWebhook } from './webhookRevoke';
import { saveMissions } from './missionsSave';
import { hiveTextSearch } from './hiveTextSearch';
import { saveContextTrigger } from './contextTriggerSave';
import { reconcileWebhooks, stopServing } from './webhookReconcile';
import { loadHero } from './hero';
import {
  CODEX_REMOTE_SOCKET_RELATIVE,
  codexRemoteAliasPath,
  codexRemoteEndpoint,
  codexRemoteSocketFits,
  withCodexRemoteArgs
} from '../shared/codexRemote';

// t-2135: 0.4.679-0.4.680 forced ASTRAL_NATIVE=off / ASTRAL_WATCH=off on Windows here, because the native core crashed
// the main process. ASTRAL 1bc181e (t-2132) binds napi_* to the host process on win32, so that block is gone: Windows
// loads the native core and watcher like Linux, and a user-set ASTRAL_NATIVE / ASTRAL_WATCH is honoured as on every platform.

// CONFIG ISOLATION (t-377) — must run before ready() and before any
// app.getPath('userData') call. The shipped package.json carries no
// `productName`, so app.name falls back to `name` = 'munder-difflin' in dev
// AND packaged — meaning this fork would otherwise read and write the RUNNING
// upstream app's config dir (~/.config/munder-difflin, where autoUpdate:false
// lives), and even `npm run dev` would touch it. One call moves all fourteen
// userData consumers (config.json, harness.db, integration secrets, …) to
// ~/.config/msp-company at once, and the single-instance lock moves with them,
// so fork and upstream can run side by side. The visible product name is NOT
// this string — brand rename is a separate decision Nicolás holds.
// Known residues, on purpose: the munderdifflin:// deep link stays registered
// by both apps (hire-link ambiguity, no config risk), and integration secrets
// do not migrate (a probe build should start without them).
//
// t-562c (Nicolás): the PACKAGED app is an in-place update of the installed 0.4.6, so it takes
// 0.4.6's identity: the name 'munder-difflin' and its folder ~/.config/munder-difflin (the same
// config.json, harness.db, safeStorage label and single-instance lock). Dev and tests stay
// isolated as above. src/main/appIdentity.ts decides; MSPC_ISOLATED_USERDATA=1 keeps a packaged
// probe build isolated. The explicit setPath keeps the folder even if the product is renamed.
const appIdentity = resolveAppIdentity(app.isPackaged, process.env);
if (appIdentity.isolated) {
  app.setName('msp-company');
} else {
  app.setName(appIdentity.name);
  app.setPath('userData', join(app.getPath('appData'), appIdentity.name));
}

const isDev = !!process.env.ELECTRON_RENDERER_URL;

// t-570: say WHY the main process exits. Every quit phase (with what started
// it), render/child-process-gone, fatal throws and the moment the last PTY dies
// go to stdout AND the hive's log.jsonl, both written synchronously so a process
// about to vanish has already flushed them; a native crash leaves a minidump in
// userData/crash-dumps. Nothing is uploaded. The dev fork died twice with no trace
// of why (t-569) — this is what makes the next one diagnosable. See exitLog.ts.
const exitLog = createExitLog({
  writeStdout: (line) => { try { writeSync(1, line + '\n'); } catch { /* stdout gone */ } },
  // `hive` and `ptyManager` are declared further down: an event that fires before
  // them hits the TDZ, and the try drops it (the stdout line still lands).
  appendLog: (event) => { try { hive.appendLog(event); } catch { /* hive not up yet */ } },
  ptyCount: () => { try { return ptyManager.list().length; } catch { return -1; } }
});
/** The frame that called the caller of this — names a teardownAndQuit caller in the log. */
function callerFrame(): string {
  const lines = (new Error().stack ?? '').split('\n');
  return (lines[3] ?? '').trim();
}
installExitLog({
  app,
  proc: process,
  crashReporter,
  crashDumpsDir: () => join(app.getPath('userData'), 'crash-dumps'),
  setCrashDumpsPath: (dir) => app.setPath('crashDumps', dir),
  log: exitLog,
  // t-562r (Kelly's guard): the main loop ended with no recorded cause, so
  // teardownAndQuit never ran. Kill the agent PTYs' process groups FIRST, THEN free
  // owner.lock: a lock freed while those sessions live would let a fast relaunch
  // resume the same sessionIds (two writers). Lazy closures: TDZ-safe at exit.
  onPlatformExit: platformExitHardPath({
    killPtys: () => ptyManager.killAllSync(),
    releaseLock: () => hive.releaseLock()
  })
});
// t-2159 F10a: whichever named, synchronous beat most recently ran to completion, with how
// long IT took and when it ended -- read by the stall watch below to attribute a 'main-stall'
// event (Jim's assessment: the 46 s stalls we saw were never attributed to anything).
// Module-scope, not a closure inside one beat, because several distinct beats (breaker,
// worker-wake, task-archive, fleet snapshot, owed-cards, the router tick) share this one
// watchdog. Jim's review on PR #7: a bare label blamed whatever beat happened to run last
// even when it finished long before the stall window started -- {endedAt, ms} (both on the
// SAME monotonic clock the stall watch itself reads) lets mainStall.ts require the beat to
// have actually ended INSIDE the stalled window and taken a real fraction of it, not just be
// the most recent name on file.
interface LastBeat { label: string; endedAt: number; ms: number; }
let lastBeat: LastBeat | null = null;
function runNamedBeat<T>(label: string, fn: () => T): T {
  const startedAt = performance.now();
  try {
    return fn();
  } finally {
    const endedAt = performance.now();
    lastBeat = { label, endedAt, ms: endedAt - startedAt };
  }
}
// t-562r: log every >1 s block of this event loop, the kind that got MSPC dropped
// by KWin (t-562q). Same sinks as the exit log; see mainStall.ts.
startStallWatch({
  writeStdout: (line) => { try { writeSync(1, line + '\n'); } catch { /* stdout gone */ } },
  append: (event) => { try { hive.appendLog(event); } catch { /* hive not up yet */ } },
  currentBeat: () => lastBeat
});

// Keep the main process alive on an unexpected throw/rejection. The harness is a
// multi-agent supervisor — a single stray throw (e.g. node-pty's ConPTY console
// helper choking when a fast-exiting agent CLI's console is already gone) must
// NOT take the whole app and every running agent down with it. Log and continue
// rather than letting the default handler exit the process.
// (Restored during the #71 merge — the PR's rebase dropped these handlers.)
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException (kept alive):', err);
  exitLog.fatal('uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection (kept alive):', reason);
  exitLog.fatal('unhandledRejection', reason);
});

const ptyManager = new PtyManager();

function runCodexDaemonCommand(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 20_000
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolveResult) => {
    let settled = false;
    let stderr = '';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(executable, args, {
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true
      });
    } catch (e) {
      resolveResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
      return;
    }
    let timer: NodeJS.Timeout;
    const finish = (result: { ok: boolean; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(result);
    };
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8_000) stderr += String(chunk);
    });
    child.once('error', (e) => finish({ ok: false, error: e.message }));
    child.once('exit', (code) => {
      finish(code === 0
        ? { ok: true }
        : { ok: false, error: stderr.trim() || `Codex exited with code ${code ?? 'unknown'}` });
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* already exited */ }
      finish({ ok: false, error: `Codex daemon command timed out after ${timeoutMs}ms` });
    }, timeoutMs);
  });
}

/** Start/enable one managed remote-control daemon for this isolated Codex home,
 * then point the TUI at its app-server socket. Failure is non-fatal: the worker
 * still starts as a normal local Codex session. */
async function enableCodexRemoteForSpawn(
  opts: SpawnOptions & { hive?: AgentMeta },
  agentId: string
): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const realHome = opts.env?.CODEX_HOME;
  if (!realHome) return false;
  try {
    const alias = codexRemoteAliasPath(realHome, agentId);
    // Bail before touching the filesystem if even the short alias would exceed
    // sun_path — the daemon would start and then die on bind, and the warning
    // below names the real reason instead of a generic readiness timeout.
    if (!codexRemoteSocketFits(alias)) {
      console.warn('[codex-remote] socket path exceeds sun_path; starting local TUI:', alias);
      return false;
    }
    const aliasRoot = dirname(alias);
    mkdirSync(aliasRoot, { recursive: true });
    if (existsSync(alias)) {
      const st = lstatSync(alias);
      if (!st.isSymbolicLink() || resolve(dirname(alias), readlinkSync(alias)) !== resolve(realHome)) {
        console.warn('[codex-remote] short home alias is occupied; starting local TUI:', alias);
        return false;
      }
    } else {
      symlinkSync(realHome, alias, 'dir');
    }

    const socket = join(alias, CODEX_REMOTE_SOCKET_RELATIVE);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(opts.env ?? {}),
      CODEX_HOME: alias
    };
    // shellEnv's resolver mirrors PtyManager's (which is private + returns
    // {path, found}); the daemon just needs the best executable path.
    const executable = resolveCliCommand(opts.command);
    const started = await runCodexDaemonCommand(
      executable,
      ['app-server', 'daemon', 'start'],
      env
    );
    if (!started.ok) {
      console.warn('[codex-remote] daemon start failed; starting local TUI:', started.error);
      return false;
    }
    const enabled = await runCodexDaemonCommand(
      executable,
      ['app-server', 'daemon', 'enable-remote-control'],
      env
    );
    if (!enabled.ok) {
      console.warn('[codex-remote] enable failed; starting local TUI:', enabled.error);
      return false;
    }
    if (!existsSync(socket)) {
      console.warn('[codex-remote] daemon returned without a control socket; starting local TUI');
      return false;
    }
    opts.env = { ...(opts.env ?? {}), CODEX_HOME: alias };
    opts.args = withCodexRemoteArgs(opts.args ?? [], codexRemoteEndpoint(alias));
    return true;
  } catch (e) {
    console.warn('[codex-remote] setup failed; starting local TUI:',
      e instanceof Error ? e.message : e);
    return false;
  }
}
/** Live PTY id → its hive agent id, recorded at spawn. The pty:kill handler only
 *  gets the PTY id, so this lets a closed tab archive the right registry agent. */
const ptyToAgent = new Map<string, string>();
/** t-2017: the agent name and engine binary of each hive PTY, for the "not signed in" badge. */
const ptyEngine = new Map<string, { name?: string; bin: string }>();
/** PTY id → the spawn it should auto restart-and-continue into once a first-time
 *  CLI install finishes. The missing-CLI short-circuit runs the engine's installer
 *  in this PTY; when it exits cleanly the exit handler re-runs the SAME spawn (with
 *  install disabled) so the freshly-installed CLI launches in the SAME pty/window —
 *  no user click. Cleared the moment it's consumed, so it can never loop installs. */
/** t-2017 (b): engines whose installer already auto-ran this session (strict: once each). */
const installsThisSession = new InstallOncePerSession();
const pendingInstallRelaunch = new Map<string, { opts: AgentSpawnOptions; owner: Electron.WebContents | null; bin: string; rung: string }>();
const hive = new HiveManager(
  () => readConfig().harnessHome,
  (channel, payload) => {
    const wc = liveWebContents();
    if (!wc) return false;
    try { wc.send(channel, payload); return true; } catch { return false; }
  },
  { commitMode: 'async' } // t-731 S1: the hive's git commit runs off the main thread (a 119 MiB blob froze the app for 14 min)
);
// #7C — operator control state (pause/gate/steer/halt), read by the HookServer
// when deciding hook returns.
const control = new ControlRegistry();
// Stage 7A — the live observability tap. Receives Claude Code's first-party OTel
// over loopback OTLP/JSON and exposes the locked usage-provider seam. resolveCwd
// lets the transcript fallback find an agent's cwd from the hive registry.
const telemetry = new TelemetryCollector({
  emit: (channel, payload) => { try { liveWebContents()?.send(channel, payload); } catch { /* window tore down */ } },
  resolveCwd: (agentId) => hive.registry().agents[agentId]?.cwd ?? null,
  // D11: scopes the transcript fallback to this agent's own session instead of
  // summing every transcript in a (routinely shared) cwd.
  resolveSessionId: (agentId) => hive.lastSession(agentId),
  // t-752: no Claude-transcript fallback for a Kimi/Codex agent (it would only ever read zeros).
  resolveProvider: (agentId) => hive.registry().agents[agentId]?.provider,
  // t-792 (D2): …and this is where a Codex agent's usage actually lives. installCodexHooks
  // gives each worker an isolated CODEX_HOME at `<agentDir>/.codex`, whose `sessions` is a
  // symlink into the namespaced global scan root; the rollout under it carries every
  // token_usage_record. Only Codex workers resolve — everyone else gets null and the chain
  // is unchanged for them.
  resolveCodexSessions: (agentId) => {
    if (hive.registry().agents[agentId]?.provider !== 'codex') return null;
    const root = hive.root();
    return root ? join(root, 'agents', agentId, '.codex', 'sessions') : null;
  },
  // t-836: the transcript fallback has to read where this agent's CLI WRITES — its account profile's
  // config dir, resolved as spawn resolves it (the recorded account, else the default profile). The
  // profile WINS over an inherited CLAUDE_CONFIG_DIR, because spawn applies it as the last env write;
  // the inherited value only stands in when there is no profile, as t-835 does for resume.
  // Not reached, and stated rather than implied: spawn also passes the COMMAND, so a legacy claude-alt
  // wrapper agent with no recorded account and an unregistered ~/.claude-alt runs on that legacy dir,
  // while this resolves the default. The registry does not keep the command, so it cannot be reached
  // from here; that class reads as it did before t-836. Best-effort: an unreadable config means the
  // default login, never a throw into the usage poll.
  resolveConfigDir: (agentId) => {
    try {
      const account = hive.registeredAccount(agentId);
      const resolved = resolveClaudeAccount(readConfig(), { account, command: '' }, legacyClaudeAltDir());
      // t-2116 (F4, Jim's review): a profile wins; otherwise the CLI's own default dir, never
      // whatever CLAUDE_CONFIG_DIR happens to be inherited — same correction as t-835's
      // resolveResumeConfigDir call site above, same reason (claudeConfigDirOverride answers
      // '' for the no-profile/explicit-default case now, on purpose; it carries no dir signal).
      return resolved.profile?.configDir || defaultClaudeDir();
    } catch {
      return defaultClaudeDir();
    }
  }
});
// Usage provider (Seam 1): Oscar's telemetry collector (#7) IS the provider. Same
// getAgentUsage(agentId) pull seam, so the breaker + cost ledger consumers are
// untouched; telemetry has a transcript fallback built in, so it works before any
// live OTel arrives.
const usageProvider: UsageProvider = telemetry;
// Circuit breaker (Lane A #6.6b) — the REAL policy (replaces Lane C's interim
// glue). POLICY only; the heartbeat beat feeds it signals (via usageProvider) +
// enforces its decisions. Config read live so a settings change applies next beat.
const breaker = new CircuitBreaker(() => {
  const c = readConfig();
  return { ...(c.circuitBreaker ?? {}), costCapUsd: c.costCapUsd, costCapTokens: c.costCapTokens, agentTokenCaps: c.agentTokenCaps };
});
// Always-on beats (decoupled from the optional heartbeat): the live fleet snapshot
// Michael reads + the breaker beat, so guardrails + monitoring work even when the
// heartbeat mission is disabled (it ships off).
let fleetTimer: ReturnType<typeof setInterval> | null = null;
let breakerBeatTimer: ReturnType<typeof setInterval> | null = null;
let screenRequestTimer: ReturnType<typeof setInterval> | null = null;
// Feed the breaker's api_error-storm trip from Oscar's OTel api_error spans —
// Jim's one breaker input with no on-branch source (telemetry.onApiError seam).
telemetry.onApiError((agentId) => breaker.recordError(agentId));
// Shared roster on disk — created early so HookServer can re-read standing goals
// on every UserPromptSubmit (Edit Agent saves land here via persistAgents).
const roster = new RosterStore(() => readConfig().harnessHome);
function standingGoalFromRoster(agentId: string): string | null {
  const snap = roster.read();
  if (!snap || !Array.isArray(snap.agents)) return null;
  for (const entry of snap.agents) {
    if (!entry || typeof entry !== 'object') continue;
    const a = entry as { id?: unknown; goal?: unknown };
    if (a.id !== agentId) continue;
    return typeof a.goal === 'string' && a.goal.trim() ? a.goal.trim() : null;
  }
  return null;
}
// Worker inbox-wake watchdog (#151): finds idle workers with undrained inbox mail
// and types the same guarded nudge the renderer would have (so a throttled
// background window can't leave a worker parked on an unread inbox forever).
// HookServer feeds it the hook stream so a permission/HITL prompt blocks nudges.
const workerWake = new WorkerWakeWatchdog();
// HookServer needs BOTH: Oscar's control registry (HITL pause/gate/steer/halt via
// hook returns) AND Jim's breaker (feed recordToolUse on each PostToolUse).
// t-583 S1: each Claude account's real usage window (statusLine rate_limits) →
// <hive>/usage.json, rewritten only when an account's numbers change.
const usageWindows = new UsageWindowStore(() => hive.root());
const hookServer = new HookServer(
  hive,
  () => liveWebContents(),
  () => readConfig(),
  control,
  breaker,
  standingGoalFromRoster,
  (agentId, event, message) => workerWake.noteHook(agentId, event, message),
  usageWindows,
  (key) => refreshUsageLines(key)
);
/** t-583 S3: the live 5-hour window of the account an agent's OWN statusLine ticks
 *  report (Claude only — other engines never tick one), or undefined when there is
 *  none yet or it has already reset (a stale high reading must not keep braking). */
function liveWindow(agentId: string, nowMs: number): { usedPercentage: number; resetsAt: number } | undefined {
  return liveFiveHour(hookServer.usageKeyFor(agentId), (key) => usageWindows.entry(key), nowMs); // t-583 S2b: the rule is tested in usageWindows.ts
}

/** t-583 S2: an account's window changed materially — rewrite the "Plan & usage
 *  window" line of every agent whose ticks report that account. */
function refreshUsageLines(key: string): void {
  try {
    const entry = usageWindows.entry(key);
    if (!entry || !hive.enabled()) return;
    const line = usageLineText(entry.plan, entry, true);
    for (const id of Object.keys(hive.registry().agents)) {
      if (hookServer.usageKeyFor(id) === key) hive.writeUsageLine(id, line);
    }
  } catch { /* telemetry never breaks the hook path */ }
}

/** t-583 S2: an agent's plan (stable facts, for its prompt) and its account's current
 *  window (for the top of its memory.md), at spawn. Claude: the account it spawns on
 *  (resolveClaudeAccount's result); other engines: their provider's plan, no window. */
function spawnPlan(
  provider: AgentProvider,
  claudeProvider: boolean,
  claudeAccount: { profile?: { id: string; label: string } } | null
): { plan?: AgentPlanFacts; usageLine?: string } {
  const planAccount = claudeProvider ? (claudeAccount?.profile?.id ?? 'default') : undefined;
  const resolvedPlan = resolvePlan(readConfig().providerPlans, provider, planAccount);
  if (!resolvedPlan) return {};
  const usageKey = claudeProvider ? planAccountKey('claude', planAccount) : undefined;
  return {
    plan: {
      engine: providerPreset(provider).label,
      ...(claudeAccount?.profile ? { account: claudeAccount.profile.label } : {}),
      plan: resolvedPlan.label,
      ...(usageKey ? { usageKey } : {})
    },
    usageLine: usageLineText(resolvedPlan, usageKey ? usageWindows.entry(usageKey) : undefined, claudeProvider)
  };
}
const memory = new MemoryManager(
  () => readConfig().harnessHome,
  () => { const c = readConfig(); return { enabled: c.semanticMemory !== false, model: c.embeddingModel ?? 'minilm' }; }
);
// Enterprise Knowledge Graph — file-backed store + agent CLI (default OFF).
const knowledge = new KnowledgeManager();
/** Reads the reflect tunables from config each tick (defaults baked in here so a
 *  pre-existing config.json without the keys still gets sane values). */
function reflectSettings(): ReflectSettings {
  const c = readConfig();
  return {
    enabled: c.reflectEnabled !== false,
    intervalMs: c.reflectIntervalMs ?? 1_800_000,
    byteTriggerPct: c.reflectByteTriggerPct ?? 50,
    sectionTrigger: c.reflectSectionTrigger ?? 50,
    recentKeep: c.reflectRecentKeep ?? 12,
    minBytes: c.reflectMinBytes ?? 16_384,
    // t-655: 4 KB sits between p75 (2,239 B) and p90 (6,617 B) of the real
    // growth-between-aborts distribution, so it suppresses the re-buys without
    // starving a file that genuinely grew. 6 h is the transient-failure escape.
    retryGrowthBytes: c.reflectRetryGrowthBytes ?? 4_096,
    retryCooldownMs: c.reflectRetryCooldownMs ?? 21_600_000
  };
}
// Finishes the janitor's missing condense half: bounds each agent's memory.md
// (Haiku tail-summary, backup→verify→atomic-swap) so it never grows unbounded.
const reflector = new MemoryReflector(
  () => readConfig().harnessHome,
  () => readConfig().defaultCommand ?? 'claude',
  () => memory.env(),
  reflectSettings,
  (event) => { try { hive.appendLog(event); } catch { /* best-effort */ } },
  // t-2138 (D): Codex/Kimi agents only — skip when there is no usable Claude login to run the
  // hidden summarizer (Claude agents keep exactly today's behaviour: this returns null for them).
  (id) => {
    const provider = inferAgentProvider(undefined, hive.registry().agents[id]?.provider);
    if (provider !== 'codex' && provider !== 'kimi') return null;
    return hasUsableClaudeLogin() ? null : 'no-claude-login';
  }
);

/** t-2138 (D): is there a Claude login the hidden summarizer can use? File EXISTENCE only, never a
 *  token read (the app's doctrine): an API key in the environment, or Claude Code's credentials
 *  file in its config dir. macOS keeps the login in the Keychain, which existence cannot see, so
 *  there this fails OPEN (assume yes) rather than switch condense off for a logged-in user. */
function hasUsableClaudeLogin(): boolean {
  if (process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN) return true;
  if (process.platform === 'darwin') return true;
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  try { return existsSync(join(dir, '.credentials.json')); } catch { return true; }
}
// Durable harness state (SQLite, main process). Phase A: window bounds (kv) +
// net-new command history. Opened in whenReady, closed in the teardown blocks.
const persist = new PersistStore();
/** The PRIMARY window — the one running the hive/god orchestration and the sink
 *  for process-global timer events (missions, breaker, Slack ingestion). It is
 *  the most-recently-focused live window, so global events follow the user.
 *  Additional "floor" windows are tracked in `allWindows` below. */
let mainWindow: BrowserWindow | null = null;
/** Every open window (primary + floors). A registry, not a single handle, so
 *  multi-window lifecycle (focus tracking, quit fan-out) is correct. */
const allWindows = new Set<BrowserWindow>();
// t-570 guard (windowGuard.ts): losing the last window while agents run recreates
// it instead of killing the floor, and a crashed renderer is reloaded.
const windowGuard = createWindowGuard();
/** How the most recently closed window went away (for the window-all-closed log). */
let lastWindowLoss: string | null = null;
/** Sessions handed to the newest primary window when it opened (see adoptOrphans). */
let lastAdopted = 0;
/** Monotonic floor counter → a stable, unique session partition per floor so
 *  each floor's renderer state (localStorage: agents, queues, selection) is
 *  isolated from every other window's. */
let floorSeq = 0;

/** When true, skip the quit interceptor (user already confirmed). */
let allowQuit = false;

/** Agents spawned with `isolate: true` get a dedicated workspace (git worktree,
 *  or an ASTRAL-managed one); this maps the agent/pty id → its path so other code
 *  (hasWorktree, the renderer's worktreePath echo) keeps working unchanged. */
const worktreePaths = new Map<string, string>();
/** id → the backend that allocated this id's workspace, the Workspace record
 *  itself, and the mode/fallback select() resolved it with (t-2036). Teardown
 *  releases through `backend.releaseWorkspace(workspace, ctx)` — the SAME backend
 *  the workspace was allocated with, never re-selected (§4.2: "backend fixed per
 *  workspace, no mid-flight switch"). Replaces the old worktreeOrigins/
 *  worktreeBaseBranches maps, whose only reader was teardownPty. `mode`/`fallback`
 *  are read once by processSpawnRequest to populate HiveTask.scm when a worker's
 *  reqId happens to be a real task id (best-effort — most aren't). */
const scmWorkspaces = new Map<string, { backend: SourceControlBackend; workspace: Workspace; mode: BackendMode; fallback?: string }>();

/** A live god-triggered ephemeral worker, tracked from spawn to teardown. */
interface WorkerRec {
  workerId: string;       // == the PTY id == hive agent id (`worker-<reqId>`)
  reqId: string;          // the spawn-request id
  name?: string;          // display name (for the worker tab)
  slack?: { channel: string; thread_ts: string };
  baseBranch: string;     // the branch its worktree was cut from (for ahead-of-base)
  spawnedAt: number;      // epoch ms
  releasing?: boolean;    // kill issued; awaiting teardownPty (skip re-processing)
  /** Per-worker TOTAL-token cap from the spawn-request (overrides the config
   *  default). 0/undefined = no per-request cap. P4 plumbing — unlimited today. */
  tokenCap?: number;
}
/** Live ephemeral workers by id. Populated by the spawn-request watcher; consulted
 *  by teardownPty so a finished/crashed/reaped worker's worktree is PRESERVED (not
 *  force-removed) when it holds unintegrated work — god is the sole integrator. */
const liveWorkers = new Map<string, WorkerRec>();

/** The loopback secret broker (Phase 2). Workers reach registered integrations through
 *  it without ever seeing a credential. getRecord/getSecret are injected so the broker
 *  stays electron-free + unit-testable. Started in bootstrapHiveServices; each worker is
 *  granted a per-worker capability token at spawn (revoked in teardownPty). */
const integrationBroker = new IntegrationBroker({
  getRecord: integrations.getRecord,
  getSecret: integrations.getSecret
});

/** BYOK backend model-providers whose API keys the non-Claude CLI engines
 *  (OpenCode/Crush/pi/qwen) read from standard env vars. Keys are stored
 *  WRITE-ONLY in the same encrypted secret broker as integrations, under
 *  `apikey:<backend>`, and materialized MAIN-ONLY at spawn (never over IPC). */
const BACKEND_KEY_ENV: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY'
};
const providerKeyRef = (backend: string): string => `apikey:${backend}`;

/** A worker worktree that teardown PRESERVED because it held unintegrated work.
 *  Tracked so the GC sweep can reclaim it (+ its scratch dir) once the work lands
 *  in base or the worktree is removed by hand — see gcPreservedWorktrees(). */
interface PreservedWorktree {
  workerId: string;
  wtPath: string;
  origCwd: string;        // the parent repo to run `git worktree remove` from
  baseBranch: string;     // re-checked against this for "integrated yet?"
  scratchDir: string | null; // HIVE_ROOT/agents/<workerId> — removed alongside the worktree
  slack?: { channel: string; thread_ts: string };
  preservedAt: number;    // epoch ms
}
/** Preserved worker worktrees awaiting integration, keyed by worktree path. The GC
 *  sweep drains this: an entry is removed (worktree + scratch GC'd) only when the
 *  work is provably integrated, or when the worktree is already gone from disk. */
const preservedWorktrees = new Map<string, PreservedWorktree>();

/**
 * Tear down everything tied to a PTY id: archive its hive agent, remove its
 * isolated git worktree, and drop the bookkeeping-map entries. Runs on BOTH an
 * explicit `pty:kill` AND a natural PTY exit (the child finished, crashed, or
 * was killed externally) — without this the agent stays "active" (broadcasts
 * keep mailing a dead inbox), the worktree orphans (plus a dangling `git
 * worktree` registration in the user's real repo), and the maps leak an entry
 * per dead PTY.
 *
 * Idempotent: guarded on map presence and the already-idempotent
 * `hive.setArchived`, so a double call is a harmless no-op. NOTE: an explicit
 * `ptyManager.kill()` does NOT reach here via onExit — kill() deletes the
 * session synchronously, so node-pty's later async exit callback fails the
 * session-identity guard and is swallowed. Every kill site must therefore call
 * teardownPty itself right after the kill (all of them do). Best-effort — every
 * step is wrapped so a teardown error can never crash the caller (an IPC
 * handler or node-pty's onExit).
 */
/** t-554: is the app closing? A natural PTY exit while it is (or within a short grace:
 *  a scope stop SIGTERMs the PTYs and main at once) marks the agent disconnected,
 *  never archived. teardownAndQuit marks it first thing. */
const quitGuard = createQuitGuard();
/** t-751: when each agent PTY was spawned, so a natural exit can tell a failed start from a closed tab. */
const ptySpawnedAt = new Map<string, number>();
/** t-2016: how many last output lines a failed-start card + log entry carry. */
const FAILED_START_OUTPUT_LINES = 6;

function teardownPty(id: string, opts: { naturalExit?: boolean; exitCode?: number; exitOutput?: string } = {}): void {
  // Ephemeral-worker flag, read BEFORE the cleanup below deletes the entry. All
  // worker deaths (done-release, idle/token reap, manual stop, crash) funnel
  // through here, so this is the one place their floor card gets archived
  // (workers card via the hive:agentSpawned broadcast in processSpawnRequest).
  // pty id == worker id == agent id for workers.
  const wasWorker = liveWorkers.has(id);
  // 0) Revoke this id's broker capability (if any). Idempotent + harmless for a
  //    non-worker PTY; ensures a dead worker's token can never reach an integration.
  try { integrationBroker.revoke(id); } catch { /* best-effort */ }
  // 1) Archive the agent — retained + flagged; only live-PTY agents are active.
  const agentId = ptyToAgent.get(id);
  const spawnedAt = ptySpawnedAt.get(id);
  ptySpawnedAt.delete(id);
  ptyEngine.delete(id); // t-2017
  if (agentId) {
    ptyToAgent.delete(id);
    // Drop watchdog state so a dead agent can't get nudged or leak its grace.
    try { workerWake.forget(agentId, id); engineGate.forget(agentId); } catch { /* best-effort */ }
    // Drop breaker state so a dead agent can't leak/zombie a tripped level.
    try { breaker.forget(agentId); } catch { /* best-effort */ }
    // t-2160: same shape — a respawned id must not inherit a stale screen-sourced block.
    screenCapture.forget(agentId);
    lastAutoCaptureAt.delete(agentId);
    loginRequiredNotified.delete(agentId);
    // A replacement using this id needs a new usage counter, not the dead PTY's.
    try { telemetry.forgetAgent(agentId); } catch { /* best-effort */ }
    // W1 — kill this agent's proxy-bridge sidecar (qwen), if any, so a dead
    // PTY never leaves an orphan loopback listener. No-op for non-proxy agents.
    try { hive.stopProxyBridge(agentId); } catch (e) { console.error('[hive] stopProxyBridge failed:', e); }
    if (hive.enabled()) {
      // t-554: a NATURAL exit (no kill of ours caused it) may be the app closing under
      // it: quitGuard archives only if the app is still alive after a short grace, and
      // otherwise marks it disconnected (t-545). Deliberate kills archive at once.
      // t-637: a claude the config-error restarter gave up on is NOT archived: it stays on the floor DISCONNECTED and
      // NOT ACCEPTING (config), with the cause on its card, and a respawn brings it back once the file reads OK.
      // Kelly's gate: torn down any other way (killed, archived, a natural exit), it leaves its config episode.
      if (!configGaveUp.has(id)) forgetConfigHold(agentId);
      if (configGaveUp.delete(id)) {
        try { hive.markDisconnected([agentId]); } catch (e) { console.error('[hive] markDisconnected failed:', e); }
      } else if (opts.naturalExit) {
        // t-2160: a natural (not a deliberate kill) exit, captured from the ALREADY-READ
        // exitOutput (ptyManager.exitTail is read-once, already consumed above into
        // opts.exitOutput) rather than asking the PTY again — by teardown time its session
        // is gone. The forget() above (this same id, a few lines up) already ran, so this
        // starts the new screen.txt/availability entry clean, not carrying over the dead
        // instance's reason.
        if (opts.exitOutput) captureAgentScreen(agentId, 'worker-exit', opts.exitOutput);
        quitGuard.onNaturalExit(agentId, {
          isLive: (a) => [...ptyToAgent.values()].includes(a), // t-554b: respawned within the grace
          archive: (a) => { try { hive.setArchived(a, true); } catch (e) { console.error('[hive] setArchived failed:', e); } },
          disconnect: (a) => { try { hive.markDisconnected([a]); } catch (e) { console.error('[hive] markDisconnected failed:', e); } },
          // t-751: an exit this soon after the spawn is a failed start: DISCONNECTED with the cause on its card.
          failedStart: (a, ageMs) => {
            try { hive.markDisconnected([a]); } catch (e) { console.error('[hive] markDisconnected failed:', e); }
            // t-2016: the log entry and the card now carry HOW it died — the exit code
            // and the last output lines of the dead PTY — not just "it died N s in".
            const lastLines = lastOutputLines(opts.exitOutput ?? '', FAILED_START_OUTPUT_LINES);
            try { hive.appendLog({ kind: 'failed-start', agentId: a, ptyId: id, ageMs, exitCode: typeof opts.exitCode === 'number' ? opts.exitCode : null, lastLines }); } catch { /* best-effort */ }
            try {
              const name = hive.registry().agents[a]?.name ?? a;
              const base = mainT('mainUi.failedStart', { name, seconds: Math.round(ageMs / 1000) });
              const parts = [base];
              if (typeof opts.exitCode === 'number') parts.push(mainT('mainUi.failedStartExit', { exitCode: opts.exitCode }));
              if (lastLines) parts.push(mainT('mainUi.failedStartOutput', { lines: lastLines }));
              hive.markDegraded({ agentId: a, name, reason: 'failed-start', message: parts.join('\n') });
            } catch (e) { console.error('[hive] markDegraded failed:', e); }
          }
        }, spawnedAt === undefined ? undefined : Date.now() - spawnedAt);
      } else {
        try { hive.setArchived(agentId, true); } catch (e) { console.error('[hive] setArchived failed:', e); }
      }
    }
  }
  // 2) Release the isolated workspace, if any, through the SAME backend it was
  //    allocated with (t-2036). Non-blocking; errors are logged.
  const scmEntry = scmWorkspaces.get(id);
  if (scmEntry) {
    worktreePaths.delete(id);
    scmWorkspaces.delete(id);
    // Ephemeral workers AND normal isolated agents get the SAME safety-gated
    // teardown: never auto-remove a workspace that holds unintegrated work (t-2034
    // — a normal agent's `--force` remove used to discard uncommitted/untracked
    // work unconditionally). This sits INSIDE teardownPty so it covers ALL teardown
    // routes — killed, crashed, idle-reaped, or the app closing all land here.
    const worker = liveWorkers.get(id);
    if (worker) {
      liveWorkers.delete(id);
      void finalizeWorkerWorktree(scmEntry.backend, scmEntry.workspace, worker);
    } else {
      void finalizeAgentWorktree(id, scmEntry.backend, scmEntry.workspace);
    }
  }
  // A worker whose isolation failed (non-repo cwd) has no worktree to gate above —
  // still clear its tracking entry so the controller stops watching a dead PTY.
  if (liveWorkers.has(id)) liveWorkers.delete(id);
  // Archive the dead worker's floor card (mirrors killAgent's voice-kill path;
  // the renderer's archiveAgent is a no-op if the card is already gone). NOT
  // done for regular agents: their kill flows already manage their own card.
  if (wasWorker) {
    try { liveWebContents()?.send('hive:agentArchived', { id }); } catch { /* window torn down */ }
  }
  syncKeepAwake();
}

/** Send an inform to the god agent (the human's proxy). The ephemeral-worker
 *  controller uses this to surface every terminal failure AND to carry the Slack
 *  {channel,thread_ts} so god can post a 'couldn't complete' reply — closing the
 *  Slack loop (the success path is the worker replying in-thread itself). */
function informGod(subject: string, body: string, slack?: { channel: string; thread_ts: string }): void {
  try {
    const slackLine = slack
      // The bundled-node launcher, spelled as an ABSOLUTE PATH — NOT bare `node`
      // (absent from the PATH of any machine whose node comes from nvm) and NOT
      // `$HIVE_NODE` (POSIX-only: cmd.exe/PowerShell expand it to nothing, so the
      // whole reply command was dead on Windows).
      ? `\n\n[SLACK] Close the loop — post a reply to channel ${slack.channel} thread ${slack.thread_ts} via:\n  "${hive.nodeCommand()}" "${slackReplyScriptPath()}" --channel ${slack.channel} --thread ${slack.thread_ts} --text "<your message>"`
      : '';
    hive.send({ to: 'god', act: 'inform', subject, body: body + slackLine }, 'ephemeral-worker');
  } catch (e) {
    console.error('[worker] informGod failed:', e);
  }
}

/** t-2042 (Kelly's N1): tags the isolate block's own non-repo throw so the catch
 *  below can tell it apart from a real select()/allocateWorkspace failure — the
 *  degraded card's fix line is wrong advice for this specific cause ("switch to
 *  git/auto" would just silently un-isolate, exactly what failing closed here
 *  prevents), so it needs its own text. Carries no data beyond the message. */
class ScmNoRepoCwd extends Error {}

/** The options every `selectBackend()` call in this file shares (t-2036): the
 *  worktree root for the git backend, where ASTRAL keeps its own store (kept
 *  under this app's userData, never inside the hive repo or any project repo —
 *  Jim's t-2031 audit §5), the configured ASTRAL module override if any, and the
 *  `kind: 'scm'` logger. Read fresh each call so a config change takes effect on
 *  the next spawn without a restart.
 *
 *  Kelly's F2 (t-2036 gate): `origCwd` is the pre-t-2036 fallback for
 *  `worktreesRoot` when `harnessHome` is unset (the default) — `<origCwd>/
 *  worktrees`, exactly what the old direct `addWorktree` call site used. An
 *  earlier draft fell back to `app.getPath('userData')` instead, a real
 *  behaviour change on the git path the CHANGELOG claims doesn't exist.
 *
 *  Kelly's N5 (t-2033 gate): §4.3 says every `scm` event carries `mode` and
 *  `fallback` — but a backend (git or astral) has no idea which mode or fallback
 *  reason it was selected under, by design (it is select-agnostic). The SAME log
 *  function is handed to both `select()` itself (as the top-level `log`) and to
 *  the chosen backend (as `git: { log }`), closing over `mode` (known by the
 *  caller up front) and a mutable `fallback` box this returns a setter for — the
 *  caller fills it in right after `selectBackend()` resolves, BEFORE any
 *  allocate/release call reaches the backend, so every one of ITS OWN events is
 *  enriched too, not just select's own 'select' op (whose event already carries
 *  both fields directly and is never overwritten by the merge below). */
function scmSelectOptions(mode: BackendMode, origCwd: string): { opts: import('./scm/select').SelectOptions; setFallback: (fallback: string | undefined) => void } {
  const cfg = readConfig();
  const box: { fallback?: string } = {};
  const log = (e: Record<string, unknown>): void => {
    try { hive.appendLog({ mode, ...(box.fallback !== undefined ? { fallback: box.fallback } : {}), ...e }); } catch { /* best-effort */ }
  };
  applyAstralWatchKillSwitch(cfg.sourceControl?.watchEnabled);
  const opts: import('./scm/select').SelectOptions = {
    git: { worktreesRoot: join(cfg.harnessHome ?? origCwd, 'worktrees'), log },
    astralModule: cfg.sourceControl?.astralModulePath ? expandTilde(cfg.sourceControl.astralModulePath) : undefined,
    astralStoreDir: join(app.getPath('userData'), 'astral'),
    // t-2056: never forward anything from `cfg` here — astralWatchBinaryDir()
    // resolves a fixed on-disk location (the vendored prebuilds dir or nothing),
    // not a value a config file or renderer could point anywhere.
    watchBinaryDir: cfg.sourceControl?.watchEnabled === false ? undefined : astralWatchBinaryDir(),
    // t-2096: the same fixed location rule, for astral-core's prebuilds.
    coreBinaryDir: astralCoreBinaryDir(),
    log
  };
  return { opts, setFallback: (fallback) => { box.fallback = fallback; } };
}

/** Gated workspace teardown for an ephemeral worker: release it through the SAME
 *  backend it was allocated with (t-2036), remove it ONLY when nothing is lost;
 *  otherwise leave it in place and ping god, the sole integrator. Async +
 *  best-effort; on any uncertainty it KEEPS the workspace (fail-safe).
 *
 *  Scope note: the GC sweep below (`gcPreservedWorktrees`) still calls git.ts
 *  directly to reclaim a PRESERVED entry later (`worktreeIsGcSafe`/`removeWorktree`)
 *  — that path assumes git semantics and is not generalized to ASTRAL in this card.
 *  It is correct today because ASTRAL isn't live; the one path that IS backend-
 *  agnostic and exercised either way is the deferred-scratch-dir case right below
 *  (existsSync(wtPath) is false for a workspace EITHER backend already removed). */
async function finalizeWorkerWorktree(backend: SourceControlBackend, workspace: Workspace, worker: WorkerRec): Promise<void> {
  const wtPath = workspace.path;
  const origCwd = workspace.repoPath;
  const preserve = (detail: string): void => {
    console.warn(`[worker] PRESERVING workspace with unintegrated work: ${wtPath} (${detail})`);
    // Track it so the GC sweep can reclaim it (+ scratch dir) once integrated —
    // the worker is gone from liveWorkers by now, so its identity lives here.
    preservedWorktrees.set(wtPath, {
      workerId: worker.workerId, wtPath, origCwd, baseBranch: worker.baseBranch,
      scratchDir: workerScratchDir(worker.workerId), slack: worker.slack, preservedAt: Date.now()
    });
    const reclaim = backend.id === 'git'
      ? ` — it will be auto-reclaimed once its work lands in ${worker.baseBranch}, or remove it now with: git -C "${origCwd}" worktree remove "${wtPath}"`
      : '.';
    informGod(
      `[worker worktree preserved] ${worker.workerId}`,
      `Ephemeral worker ${worker.workerId} ended but its workspace holds unintegrated work, so it was NOT auto-removed (you are the sole integrator).\n`
      + `Workspace (${backend.id}): ${wtPath}${workspace.branch ? `\nBranch: ${workspace.branch}` : ''}\nState: ${detail}\n`
      + `Review/merge it${reclaim}`,
      worker.slack
    );
  };
  try {
    const r = await backend.releaseWorkspace(workspace, { opId: randomUUID(), agentId: worker.workerId, actor: 'system' });
    if (r.preserved || !r.removed) { preserve(r.detail); return; }
    // Workspace is gone (clean/integrated at teardown), but DEFER its scratch-dir
    // cleanup to the throttled GC sweep rather than deleting it synchronously here:
    // HIVE_ROOT/agents/<id> holds the worker's memory.md and the MemPalace miner
    // ingests it asynchronously, so an immediate delete can beat the miner and
    // permanently lose the worker's durable notes from the shared palace. Register
    // it (its workspace path is now absent) so the sweep's path-gone branch reclaims
    // the scratch after a window — same throttled path the preserved case uses.
    preservedWorktrees.set(wtPath, {
      workerId: worker.workerId, wtPath, origCwd, baseBranch: worker.baseBranch,
      scratchDir: workerScratchDir(worker.workerId), slack: worker.slack, preservedAt: Date.now()
    });
  } catch (e) {
    console.error('[worker] finalizeWorkerWorktree threw (workspace left in place):', e);
  }
}

/** Gated workspace teardown for a NORMAL (non-ephemeral) isolated agent — the
 *  counterpart to finalizeWorkerWorktree. Releases through the SAME backend the
 *  workspace was allocated with (t-2036). Removes it ONLY when nothing is lost;
 *  otherwise leaves it in place and pings god, the sole integrator. Unlike a
 *  worker, a normal agent's hive scratch dir (memory, inbox) is NOT ephemeral, so
 *  this never registers it with the worker GC sweep — a human reclaims the
 *  workspace by hand, per the message. Async + best-effort. */
async function finalizeAgentWorktree(agentId: string, backend: SourceControlBackend, workspace: Workspace): Promise<void> {
  try {
    const r = await backend.releaseWorkspace(workspace, { opId: randomUUID(), agentId, actor: 'system' });
    if (!r.preserved) return;
    console.warn(`[worktree] PRESERVING agent workspace with unintegrated work: ${workspace.path} (${r.detail})`);
    const reclaim = backend.id === 'git'
      ? `, or remove it now with: git -C "${workspace.repoPath}" worktree remove "${workspace.path}"`
      : '.';
    informGod(
      `[agent worktree preserved] ${agentId}`,
      `Agent ${agentId} was torn down but its isolated workspace holds unintegrated work, so it was NOT auto-removed (you are the sole integrator).\n`
      + `Workspace (${backend.id}): ${workspace.path}${workspace.branch ? `\nBranch: ${workspace.branch}` : ''}\nState: ${r.detail}\n`
      + `Review/merge it${reclaim}`
    );
  } catch (e) {
    console.error('[worktree] finalizeAgentWorktree threw (workspace left in place):', e);
  }
}

/** The hive scratch dir for a worker (its inbox/outbox/memory): HIVE_ROOT/agents/<id>.
 *  Null when there's no hive root. */
function workerScratchDir(workerId: string): string | null {
  const root = hive.root();
  return root ? join(root, 'agents', workerId) : null;
}

/** Best-effort removal of a worker's scratch (hive agent) dir. Guarded to ONLY ever
 *  delete a path that resolves to exactly HIVE_ROOT/agents/<workerId> and never a
 *  still-live worker — so a crafted/mismatched id can't escape the agents root. */
function removeWorkerScratch(workerId: string): void {
  if (liveWorkers.has(workerId)) return; // never wipe a live worker's mailbox
  const dir = workerScratchDir(workerId);
  const root = hive.root();
  if (!dir || !root) return;
  const agentsRoot = join(root, 'agents');
  // Path-safety: the resolved dir must sit directly under agents/ with basename == id.
  if (resolve(dir) !== join(resolve(agentsRoot), basename(dir)) || basename(dir) !== workerId) return;
  try { rmSync(dir, { recursive: true, force: true }); }
  catch (e) { console.error('[worker] removeWorkerScratch failed:', e); }
}
// A natural PTY exit must run the same teardown as an explicit kill — EXCEPT when
// the PTY was the missing-CLI installer: a clean exit there means the engine CLI was
// just installed, so auto restart-and-continue by re-running the SAME spawn into the
// SAME pty/window (no user click). Provider-agnostic. Idempotent by construction: the
// relaunch carries `noAutoInstall`, so the installer can never fire (let alone loop) a
// second time — a binary that's somehow still missing just spawns and exits normally.
// t-593: the config-error restarter's events (agent-spawn-config-error / -retry / -gave-up).
ptyManager.setSpawnEventLog((e) => { try { hive.appendLog(e); } catch { /* best-effort */ } });
ptyManager.setExitHandler((id, exitCode, oom, signal) => {
  exitLog.ptyExit(id, exitCode, signal, ptyManager.list().length); // t-570: logs when the LAST one dies
  if (oom) {
    // t-531: the kernel's OOM killer stopped this agent's own scope. The app and
    // every other agent are untouched; say so where the floor looks.
    console.warn(`[pty] ${id} was killed by the kernel's OOM killer`);
    try { hive.appendLog({ kind: 'agent-oom', ptyId: id }); } catch { /* best-effort */ }
  }
  const pending = pendingInstallRelaunch.get(id);
  if (pending) {
    pendingInstallRelaunch.delete(id);
    // Activation funnel: did the auto-installer actually complete? A non-zero exit
    // is the Linux-installer-cannot-finish-unattended signal that used to be silent.
    const provider = pending.opts.provider ?? inferAgentProvider(pending.opts.command, undefined);
    if (exitCode === 0) {
      analytics.track('agent_install_finished', { provider, rung: pending.rung, outcome: 'agent_launched' });
      // Re-arm the renderer's pooled terminal (clear the "process exited" line +
      // re-enable input) so the freshly-spawned CLI paints onto a clean, typeable
      // grid, then re-run the normal spawn — which now finds the installed binary.
      const wc = (pending.owner && !pending.owner.isDestroyed()) ? pending.owner : liveWebContents();
      try { wc?.send(`pty:relaunch:${id}`); } catch { /* window gone */ }
      void spawnAgentCore({ ...pending.opts, noAutoInstall: true }, pending.owner);
      return; // an install PTY has no agent/worktree to tear down
    }
    // Non-zero exit = install failed; leave its honest manual-fix message on screen.
    analytics.track('agent_install_finished', { provider, rung: pending.rung, outcome: 'install_failed' });
  }
  // t-2016: hand the natural-exit teardown the dead PTY's exit code and its last
  // output (read-once — onExit snapshots the tail before deleting the session, so
  // by the time teardownPty runs tail(id) already reads ''), for the failed-start
  // card and the log.jsonl entry.
  teardownPty(id, { naturalExit: true, exitCode, exitOutput: ptyManager.exitTail(id) ?? '' }); // t-554: quitGuard decides archive vs disconnected
});
// t-531b: the kernel's OOM killer killed a process under an agent (a build, a
// test suite) and the agent kept running (OOMPolicy=continue). A toast, not a
// terminal line: writing into a live TUI would garble its screen.
// t-2017: an engine CLI that started but is not signed in (Kimi: "No model configured. Run kimi
// and use /login") just sits there. Badge the agent's card with how to sign in; the badge clears
// on the agent's first readable hook event, i.e. once it actually works.
ptyManager.setLoginRequiredHandler((id) => {
  const agentId = ptyToAgent.get(id);
  if (!agentId) return;
  const eng = ptyEngine.get(id);
  const name = eng?.name ?? agentId;
  try { hive.appendLog({ kind: 'agent-login-required', agentId, ptyId: id, bin: eng?.bin ?? '' }); } catch { /* best-effort */ }
  hive.markDegraded({ agentId, name, reason: 'login-required',
    message: mainT('mainUi.degradedLoginRequired', { name, login: loginCommandFor(eng?.bin ?? '') }) });
});

ptyManager.setOomChildHandler((id) => {
  console.warn(`[pty] the OOM killer killed a process under ${id}; the agent is still running`);
  try { hive.appendLog({ kind: 'agent-oom-child', ptyId: id }); } catch { /* best-effort */ }
  breakerToast(mainT('mainUi.oomTitle'), mainT('mainUi.oomBody', { id }));
});

/** Keep the system from suspending the harness while agents are running.
 *  Windows Modern Standby suspends desktop apps (and their child `claude`
 *  processes!) shortly after the display sleeps/locks — the whole hive froze
 *  mid-turn until unlock. `prevent-app-suspension` blocks exactly that while
 *  still letting the display turn off and the session lock. Held only while at
 *  least one PTY is alive, so an idle harness doesn't pin a laptop awake.
 *
 *  Opt-in `config.strongKeepalive` escalates to `prevent-display-sleep`, which on
 *  macOS ALSO blocks true system sleep (lid-close/idle) so timers & PTYs keep
 *  firing on time while away — at a battery cost. The default ('prevent-app-
 *  suspension') still lets the Mac truly sleep; we survive that and catch up once
 *  on resume (see onSystemResume). Re-evaluated on every call so toggling the
 *  flag while agents run swaps the blocker mode live. */
type KeepAwakeMode = 'prevent-app-suspension' | 'prevent-display-sleep';
let keepAwakeId: number | null = null;
let keepAwakeMode: KeepAwakeMode | null = null;
function syncKeepAwake(): void {
  const live = ptyManager.list().length > 0;
  const desired: KeepAwakeMode | null = live
    ? (readConfig().strongKeepalive ? 'prevent-display-sleep' : 'prevent-app-suspension')
    : null;
  if (desired === keepAwakeMode) return; // no change — avoid stop/start churn + log spam
  // Tear down the current blocker (mode change, or going idle with no agents).
  if (keepAwakeId !== null) {
    try { if (powerSaveBlocker.isStarted(keepAwakeId)) powerSaveBlocker.stop(keepAwakeId); } catch { /* noop */ }
    keepAwakeId = null;
  }
  keepAwakeMode = desired;
  if (desired) {
    keepAwakeId = powerSaveBlocker.start(desired);
    console.log(`[power] keep-awake ON (${desired}) — agents running`);
  } else {
    console.log('[power] keep-awake off — no agents');
  }
}

/** A mission's live scheduler handles: the initial `setTimeout` that waits out
 *  the time remaining until its next due fire, and the steady `setInterval`
 *  armed once it has fired. Both are tracked so shutdown can clear whichever is
 *  pending. */
interface MissionTimer {
  timeout?: NodeJS.Timeout;
  interval?: NodeJS.Timeout;
}

/** Active scheduler timers keyed by mission id. */
const missionTimers = new Map<string, MissionTimer>();

/** Clear and forget every armed mission timer (both the setTimeout and the
 *  setInterval handle). Safe to call from syncMissions and from shutdown
 *  teardown so a tick never fires into half-torn-down services. */
function clearMissionTimers(): void {
  for (const t of missionTimers.values()) {
    if (t.timeout) clearTimeout(t.timeout);
    if (t.interval) clearInterval(t.interval);
  }
  missionTimers.clear();
}

/** Rebuild the scheduler from persisted config: clear every existing timer,
 *  then arm each enabled mission honoring its lastFiredAt — a setTimeout for the
 *  time remaining until its next due fire, which then settles into a steady
 *  interval. Each tick dispatches the mission to its target agent and stamps
 *  lastFiredAt back into config. Called on boot (after the router starts) and
 *  after every missions:save. */
function syncMissions(): void {
  clearMissionTimers();
  const missions = readConfig().missions ?? [];
  for (const m of missions) {
    if (!m.enabled) continue;
    // A weekly mission (day-of-week + time) is armed below and does NOT need an
    // interval, so the interval guard has to come after that branch — it used to
    // be folded into the line above and would have rejected every one of them.
    const weekly = m.kind === 'heartbeat' ? null : normalizeWeekly(m.weekly);
    if (!weekly && !(m.intervalMs > 0)) continue;
    // Heartbeat (Lane A #1) opts out of the fixed setInterval and self-reschedules
    // with an adaptive cadence. Registered into the same missionTimers map so
    // clearMissionTimers() tears it down identically on quit/reset.
    if (m.kind === 'heartbeat') { armHeartbeat(m); continue; }
    const fire = (): void => {
      try {
        // A 'compact' maintenance mission (maint-1) is compaction-ONLY: it carries
        // no dispatch body/target, so skip the hive.send and just fire auto-compact.
        // Gate on `kind!=='compact'` ALONE — that already excludes the compact mission;
        // we deliberately do NOT add `&& m.body`, so other (dispatch) missions keep
        // their prior behaviour, including the historical empty-body send (Pam N1).
        if (m.kind !== 'compact' && hive.enabled()) {
          // t-594: a scheduled mission (the hourly standup included) asks for work, not an answer —
          // a reply to 'scheduler' bounces — so it never shows as "needs a reply" in the Inbox.
          hive.send({ to: m.to, act: 'request', subject: m.label, body: m.body, requires_reply: false }, 'scheduler');
        }
        // Auto-compact: do NOT jam /compact into busy terminals. Hand it to the
        // renderer, which queues a /compact per agent (deduped — never two at
        // once) and delivers it only when that agent goes idle (its drain loop),
        // so a working agent compacts between steps, never mid-step.
        //
        // The CADENCE now belongs to the context trigger, not to a mission — but
        // the legacy per-mission `autoCompact` flag keeps working, routed through
        // the same emit so there is exactly ONE path from main to the renderer.
        // It carries the context trigger's current rule so a mission-driven
        // compaction obeys the same pressure thresholds as a trigger-driven one.
        if (m.autoCompact || m.kind === 'compact') {
          emitContextTrigger('compact', contextRule('compact'));
        }
        const current = readConfig().missions ?? [];
        const next = current.map((x) =>
          x.id === m.id ? { ...x, lastFiredAt: Date.now() } : x
        );
        writeConfig({ missions: next });
        // Let the SCHEDULES panel refresh its "last fired" without a reload (#2.3).
        try { liveWebContents()?.send('missions:updated'); } catch { /* window gone */ }
      } catch (e) {
        console.error('[scheduler] mission', m.id, e);
      }
    };
    const entry: MissionTimer = {};
    if (weekly) {
      // Weekly self-reschedules: there is no steady interval to settle into,
      // because the gap between two slots varies (Fri to Mon is not Mon to Wed,
      // and the week the clocks change is not 168 hours long).
      //
      // `justFired` is a spin guard, not a nicety. weeklyDelayMs returns 0 for a
      // slot that was missed and not yet run, and it learns "already run" from
      // the persisted lastFiredAt — so if fire()'s writeConfig ever failed, the
      // next computation would return 0 again, forever. Passing `now` as the
      // last-fired floor after a fire makes the catch-up branch unreachable, so
      // the worst case is a lost stamp rather than a hot loop.
      const rearm = (justFired: boolean): void => {
        const now = Date.now();
        const persisted = (readConfig().missions ?? []).find((x) => x.id === m.id)?.lastFiredAt ?? 0;
        const delay = weeklyDelayMs(weekly, now, justFired ? Math.max(persisted, now) : persisted);
        if (delay === null) return;
        entry.timeout = setTimeout(() => { fire(); rearm(true); }, delay);
      };
      rearm(false);
      missionTimers.set(m.id, entry);
      continue;
    }
    // Honor lastFiredAt so a partially-elapsed interval is not restarted from
    // zero on reboot or when an unrelated mission is edited: wait only the time
    // remaining until the next due fire, then settle into a steady interval.
    const remaining = Math.max(0, m.intervalMs - (Date.now() - (m.lastFiredAt ?? 0)));
    entry.timeout = setTimeout(() => {
      fire();
      entry.interval = setInterval(fire, m.intervalMs);
    }, remaining);
    missionTimers.set(m.id, entry);
  }
}

// ─── Context trigger (auto-compact / auto-clear own their own timers) ────────
// Compaction used to ride on a mission (`compact-maintenance`), which meant the
// operator had TWO competing controls for one behaviour — a schedule with an
// interval and a trigger with a cadence. The mission is retired (see the
// retirement migration in ensureDefaultMissions); these timers are the single
// remaining source of scheduled context maintenance.
//
// Main owns only the CADENCE. The pressure gate (`minContextPct`) needs each
// agent's live context usage, which only the renderer has, so the whole rule
// rides along in the event and the renderer decides which agents actually get
// the command. That split is why the payload carries the rule rather than a bare
// "go" signal.

/** Timers for the two halves, keyed by action. Same two-phase shape as
 *  `missionTimers` (a setTimeout for the remaining time, then a steady interval)
 *  so a partially-elapsed cadence survives a re-arm. */
const contextTimers = new Map<'compact' | 'clear' | 'rotate', MissionTimer>();

/** `ContextRule` has no `lastFiredAt` (unlike `ScheduledMission`), so the last-run
 *  instants live in the durable kv store instead. Without them every re-arm —
 *  boot, a settings edit, a wake from sleep — would restart a 2h cadence from
 *  zero, and an operator who edits the rule twice a day would never see it fire. */
const CONTEXT_LAST_RUN_KV_KEY = 'triggers.context.lastRun';
let contextLastRun: Record<string, number> | null = null;

function contextRunMap(): Record<string, number> {
  if (!contextLastRun) {
    try { contextLastRun = persist.getKv<Record<string, number>>(CONTEXT_LAST_RUN_KV_KEY) ?? {}; }
    catch { contextLastRun = {}; }
  }
  return contextLastRun;
}

/** When the rule last ran. An UNRECORDED half is stamped NOW rather than read as
 *  the epoch: `remaining` would otherwise clamp to 0 and compact every terminal
 *  the instant the app boots. It is the same trap `ensureDefaultMissions` avoids
 *  by stamping `lastFiredAt` when it seeds a mission — a first launch should wait
 *  a full cadence, not open with an interruption. */
function contextLastRunAt(action: 'compact' | 'clear' | 'rotate'): number {
  const map = contextRunMap();
  const v = map[action];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return stampContextRun(action);
}

function stampContextRun(action: 'compact' | 'clear' | 'rotate'): number {
  const map = contextRunMap();
  const at = Date.now();
  map[action] = at;
  try { persist.setKv(CONTEXT_LAST_RUN_KV_KEY, map); } catch { /* DB best-effort */ }
  return at;
}

/** The live rule for one half, deep-filled. `readConfig` already fills both
 *  halves, so the default is only a belt-and-braces fallback. */
function contextRule(action: 'compact' | 'clear' | 'rotate'): ContextRule {
  return readConfig().contextTrigger?.[action] ?? DEFAULT_CONTEXT_TRIGGER[action];
}

/** Clear and forget both context timers (setTimeout + setInterval handles). */
function clearContextTimers(): void {
  for (const t of contextTimers.values()) {
    if (t.timeout) clearTimeout(t.timeout);
    if (t.interval) clearInterval(t.interval);
  }
  contextTimers.clear();
}

/** Ask the renderer to run one half of the context trigger.
 *
 *  Both callers funnel through here — the legacy per-mission `autoCompact` flag
 *  and the context trigger's own timer — so there is exactly one path from main
 *  to the renderer for each action. */
function emitContextTrigger(action: 'compact' | 'clear' | 'rotate', rule: ContextRule): void {
  try { liveWebContents()?.send('trigger:context', { action, rule }); } catch { /* window gone */ }
  // TRANSITIONAL ALIAS: the renderer still carries the pre-Triggers
  // `mission:autoCompact` listener as a fallback. Both fire for compact until
  // every consumer has moved to `trigger:context`; then this line goes.
  if (action === 'compact') {
    try { liveWebContents()?.send('mission:autoCompact'); } catch { /* window gone */ }
  }
}

/** (Re)arm both context timers from persisted config. Clear-then-arm, so calling
 *  it after a settings change, on boot, or on wake from sleep can never stack
 *  duplicates. Honors elapsed-time-since-last-run exactly like mission arming:
 *  an overdue rule fires ONCE and then settles into its steady cadence. */
function syncContextTriggers(): void {
  clearContextTimers();
  for (const action of ['compact', 'clear', 'rotate'] as const) {
    const rule = contextRule(action);
    if (!rule.enabled || !(rule.everyMs > 0)) continue;
    const fire = (): void => {
      try {
        stampContextRun(action);
        // Re-read: the operator may have edited the message/thresholds since the
        // timer was armed, and the renderer should act on what's current.
        emitContextTrigger(action, contextRule(action));
      } catch (e) {
        console.error('[triggers] context', action, e);
      }
    };
    const remaining = Math.max(0, rule.everyMs - (Date.now() - contextLastRunAt(action)));
    const entry: MissionTimer = {};
    entry.timeout = setTimeout(() => {
      fire();
      entry.interval = setInterval(fire, rule.everyMs);
    }, remaining);
    contextTimers.set(action, entry);
  }
}

/** Startup sweep (#57/#58, t-545): every non-god entry that is not archived but has NO
 *  live PTY is marked DISCONNECTED, never archived. This runs in bootstrapHiveServices,
 *  BEFORE the renderer can respawn anything, so at this point NO agent owns a PTY. Left
 *  unmarked, such an entry would be steered by the breaker beat, and the steer bounces
 *  to GOD as a requires_reply GOD can't clear → inbox flood (a broadcast bounces the
 *  same way for a hookless provider). The mark keeps those guards (the breaker and the
 *  broadcast fan-out; a closing-time note still reaches its inbox) but leaves the agent on the floor: the team
 *  restore reconnects it through ensureAgent, which clears the mark. Archiving here
 *  made every restart look like the agents were gone (t-542). An agent the user
 *  archived stays archived; god is never touched; nothing is deleted. The rule lives
 *  in disconnectSweep.ts; one summary line, not one per agent. */
function disconnectOrphanedAgents(): void {
  if (!hive.enabled()) return;
  try {
    sweepDisconnectedAtBoot({
      registry: () => hive.registry(),
      hasLivePty: (id) => !!ptyForAgent(id),
      markDisconnected: (ids) => hive.markDisconnected(ids),
      log: (line) => console.log('[startup]', line)
    });
  } catch (e) {
    console.error('[startup] disconnectOrphanedAgents failed:', e);
  }
}

/** One-time migration: ensure the built-in hourly ops standup exists for installs
 *  that predate it. Guarded by `opsStandupSeeded` so a user who later deletes the
 *  mission doesn't get it re-added on every boot. Stamps lastFiredAt = now so the
 *  first standup waits a full interval instead of firing (and compacting every
 *  terminal) immediately on launch. */
function ensureDefaultMissions(): void {
  const cfg = readConfig();
  if (!cfg.opsStandupSeeded) {
    const missions = cfg.missions ?? [];
    const has = missions.some((m) => m.id === OPS_STANDUP_MISSION.id);
    writeConfig({
      missions: has ? missions : [...missions, { ...OPS_STANDUP_MISSION, lastFiredAt: Date.now() }],
      opsStandupSeeded: true
    });
  }
  // Seed the built-in heartbeat (Lane A #1) once. Shipped DISABLED, so it just
  // appears in the SCHEDULES panel for the user to turn on; lastFiredAt = now so
  // it doesn't fire on the very first launch after a user enables it.
  const cfg2 = readConfig();
  if (!cfg2.heartbeatSeeded) {
    const missions = cfg2.missions ?? [];
    const has = missions.some((m) => m.id === HEARTBEAT_MISSION.id);
    writeConfig({
      missions: has ? missions : [...missions, { ...HEARTBEAT_MISSION, lastFiredAt: Date.now() }],
      heartbeatSeeded: true
    });
  }

  // maint-1 RETIREMENT: `compact-maintenance` is no longer a mission. Scheduled
  // compaction is now the CONTEXT TRIGGER's job, so the operator has exactly one
  // control (a cadence + a pressure gate + an editable message) instead of two
  // that could disagree — a mission saying "hourly" while the trigger said "2h"
  // was a real, unresolvable conflict.
  //
  // The carry-over preserves the operator's decisions: whether compaction was ON
  // and how often. It runs at most once per install, and its guard is the
  // mission's own ABSENCE — nothing seeds `compact-maintenance` any more, so once
  // this has removed it there is nothing left to carry and a later hand-edit of
  // the trigger can never be clobbered. That keeps the `*Seeded` convention's
  // promise (exactly once, ever) without a config flag that would only ever be
  // read here; `compactMaintenanceSeeded` is left set so nothing re-seeds it.
  const cfg3 = readConfig();
  const missions3 = cfg3.missions ?? [];
  const retiring = missions3.find((m) => m.id === COMPACT_MAINTENANCE_MISSION.id);
  if (retiring) {
    const current = cfg3.contextTrigger ?? DEFAULT_CONTEXT_TRIGGER;
    writeConfig({
      missions: missions3.filter((m) => m.id !== COMPACT_MAINTENANCE_MISSION.id),
      contextTrigger: {
        ...current,
        compact: {
          ...current.compact,
          enabled: retiring.enabled,
          // A hand-tuned interval is a decision; only a missing/absurd one falls
          // back to whatever the trigger already carries.
          everyMs: retiring.intervalMs > 0 ? retiring.intervalMs : current.compact.everyMs
        }
      },
      compactMaintenanceSeeded: true
    });
    // …and its elapsed time, so retiring the mission mid-cycle doesn't restart a
    // 2h cadence from zero (the timers honour last-run exactly as arming did).
    if (typeof retiring.lastFiredAt === 'number' && retiring.lastFiredAt > 0) {
      const map = contextRunMap();
      map.compact = retiring.lastFiredAt;
      try { persist.setKv(CONTEXT_LAST_RUN_KV_KEY, map); } catch { /* DB best-effort */ }
    }
    console.log('[triggers] retired the compact-maintenance mission into contextTrigger.compact',
      `(enabled: ${retiring.enabled}, everyMs: ${retiring.intervalMs})`);
  }

  // autoCompact RETIREMENT: the flag above was only ever half-removed. Retiring
  // `compact-maintenance` left `autoCompact: true` sitting on the ops standup, so
  // a default install still asked for compaction on TWO cadences — hourly from the
  // standup, 2-hourly from the trigger — which is precisely the disagreement that
  // retirement claims to have ended. (config.ts even documented a migration that
  // strips this; it did not exist.)
  //
  // Strip it wherever it survives. This is a pure de-duplication, not a behaviour
  // change: contextTrigger.compact still runs, still on the user's own cadence and
  // pressure gate, and it is what actually performed every one of these
  // compactions already — both paths have called emitContextTrigger since Triggers
  // landed. Idempotent, so it costs one no-op scan per boot once clean.
  const cfg4 = readConfig();
  const missions4 = cfg4.missions ?? [];
  if (missions4.some((m) => m.autoCompact)) {
    writeConfig({
      missions: missions4.map(({ autoCompact, ...rest }) => {
        void autoCompact;
        return rest;
      })
    });
    console.log('[triggers] dropped the legacy per-mission autoCompact flag —',
      'contextTrigger.compact is now the only schedule that compacts');
  }
}

// ─── Heartbeat (Lane A #1) + circuit-breaker beat (#6.6b) ────────────────────

/** Is the floor quiet? Derived ONLY from signals agents themselves produce —
 *  each agent's inbox + outbox/.sent mtimes, and every live PTY's lastOutputAt
 *  (an agent printing/thinking counts as activity). Crucially NOT
 *  registry.status, which is written 'idle' once at spawn and never
 *  transitions in main — reading it would see the floor quiet forever.
 *  t-2159 F3: log.jsonl is deliberately NOT a quiet signal here, even though
 *  it is the master append-log for routed mail/drains/spawns/tasks — the app
 *  writes it itself on its own ~1 min beats (nudges, router-tick, main-stall,
 *  team-pairing-request), so counting its mtime meant the floor read as
 *  "never quiet" and the hourly standup (armHeartbeat) starved to two fires
 *  in 17 h. */
function isFloorQuiet(thresholdMs: number): boolean {
  const root = hive.root();
  if (!root) return false;
  const times: number[] = [];
  const pushMtime = (p: string): void => { try { times.push(statSync(p).mtimeMs); } catch { /* missing */ } };
  const agentsDir = join(root, 'agents');
  if (existsSync(agentsDir)) {
    for (const id of readdirSync(agentsDir)) {
      pushMtime(join(agentsDir, id, 'inbox'));
      pushMtime(join(agentsDir, id, 'outbox', '.sent'));
    }
  }
  for (const t of ptyManager.list()) times.push(t.lastOutputAt);
  if (times.length === 0) return false; // nothing to judge → don't fire
  return Date.now() - Math.max(...times) > thresholdMs;
}

/** Newest coordination-file mtime for one agent (inbox + inbox/.done, outbox +
 *  outbox/.sent, memory.md) — FILES only, deliberately excluding PTY output, so
 *  "no-progress" means "not coordinating" even while the agent is busy printing
 *  tokens. inbox/.done and the outbox dir count because handling mail (moving a
 *  message to .done, drafting an outbox message) IS coordination — without them
 *  an inbox-ack turn reads as no-progress (issue #109's second trigger). */
function lastCoordinationAt(agentId: string): number {
  const root = hive.root();
  if (!root) return 0;
  const times: number[] = [0];
  const pushMtime = (p: string): void => { try { times.push(statSync(p).mtimeMs); } catch { /* missing */ } };
  const dir = join(root, 'agents', agentId);
  pushMtime(join(dir, 'inbox'));
  pushMtime(join(dir, 'inbox', '.done'));
  pushMtime(join(dir, 'outbox'));
  pushMtime(join(dir, 'outbox', '.sent'));
  pushMtime(join(dir, 'memory.md'));
  return Math.max(...times);
}

/** PTY id owning a given agent id, or undefined. */
function ptyForAgent(agentId: string): string | undefined {
  for (const [ptyId, a] of ptyToAgent) if (a === agentId) return ptyId;
  return undefined;
}

/** "Stuck" = some worker's PTY is actively printing (recent output) while its
 *  coordination files have gone stale — working-but-not-coordinating. Tightens
 *  the heartbeat cadence so we notice a wedged agent sooner. */
function looksStuck(windowMs: number): boolean {
  const reg = hive.registry();
  const now = Date.now();
  for (const [id, a] of Object.entries(reg.agents)) {
    if (a.archived || id === reg.godId) continue;
    const ptyId = ptyForAgent(id);
    if (!ptyId) continue;
    const idle = ptyManager.idleFor(ptyId) ?? Infinity;
    if (idle < 15_000 && now - lastCoordinationAt(id) > windowMs) return true;
  }
  return false;
}

/** Bounded digest for god — paths + counts, never full files (reference-passing,
 *  #6.2). A few hundred tokens at most. */
function buildHeartbeatDigest(quietMs: number, actionable = 0): string {
  const reg = hive.registry();
  const active = Object.entries(reg.agents).filter(([id, a]) => !a.archived && !a.disconnected && id !== reg.godId);
  const names = active.map(([, a]) => a.name).join(', ') || '—';
  const boardHead = hive.board().split('\n').slice(0, 10).join('\n').trim();
  const log = hive.logTail(8).map((e) => { try { return JSON.stringify(e); } catch { return ''; } }).filter(Boolean).join('\n');
  const withInbox = active.filter(([id]) => hive.inbox(id).length > 0).map(([, a]) => a.name);
  // When real agent/human mail is waiting, lead with an explicit call-to-action
  // instead of the "quiet" line — this beat fired BECAUSE of unread actionable
  // inbox, not because the floor went quiet, and god must read it now.
  const header = actionable > 0
    ? `Floor heartbeat — ${actionable} actionable inbox message(s) awaiting you (worker/human mail). Drain your inbox NOW and act on them.`
    : `Floor heartbeat — quiet ~${Math.round(quietMs / 60000)}m.`;
  return [
    header,
    `Active agents (${active.length}): ${names}.`,
    withInbox.length ? `Undrained inbox: ${withInbox.join(', ')}.` : 'No undrained inboxes.',
    '',
    'Board (head):',
    boardHead || '(empty)',
    '',
    'Recent log:',
    log || '(none)',
    '',
    'Re-engage anyone stalled or blocked and keep the board accurate — or rest if the work is genuinely done.'
  ].join('\n');
}

/** Senders whose mail is the scheduler's OWN noise (heartbeat beats, ops-standup
 *  via 'scheduler', breaker steers, generic 'system') — never a reason to wake
 *  god. Everything else (a worker agent id, 'webhook', a human reply) is real
 *  mail god must act on. Kept narrow so any future real sender counts by default. */
const SYSTEM_SENDERS = new Set(['heartbeat', 'scheduler', 'breaker', 'system']);

/** Count of UNREAD actionable messages in god's inbox — real agent/human mail,
 *  excluding the scheduler's own beats. Drives an inbox-aware re-engage so a
 *  worker's reply (or a human answer) doesn't sit unread while the floor is busy:
 *  the floor-quiet gate alone misses that case — any active agent keeps the floor
 *  "loud", so god was never re-engaged until everything else went idle. */
function godActionableInboxCount(): number {
  try {
    const godId = hive.registry().godId;
    if (!godId) return 0;
    return hive.inbox(godId).filter((m) => !SYSTEM_SENDERS.has(m.from)).length;
  } catch { return 0; }
}

/** Re-engage a quiet floor: drop a durable digest into god's inbox. We never
 *  type directly into god's PTY here — if he's busy that would jam mid-step. The
 *  inbox message is delivered by the renderer's busy-aware inbox-wake (it nudges
 *  god to read his inbox only once he's idle), so the heartbeat defers around a
 *  working god instead of interrupting him. */
function reengageGod(digest: string): void {
  if (!hive.enabled()) return;
  // t-594: like the scheduled missions, the heartbeat asks god to act, not to answer 'heartbeat'.
  hive.send({ to: 'god', act: 'request', subject: 'Heartbeat', body: digest, requires_reply: false }, 'heartbeat');
}

/** A native toast for breaker constrain/stop, gated on the notifications setting. */
function breakerToast(title: string, body: string): void {
  if (!readConfig().notifications) return;
  try { if (Notification.isSupported()) new Notification({ title, body }).show(); }
  catch { /* unsupported platform */ }
}

/** t-752: log a synchronous main-thread handler that takes > 500 ms as { kind: 'ipc-slow', channel, ms } (ipcSlow.ts). */
function timedIpc<T>(channel: string, fn: () => T): T {
  return timedSync(channel, fn, { append: (e) => hive.appendLog(e) });
}

/** t-753: the transcript index finished parsing in the background. The fallback samples that were "no data yet" while it
 *  ran (telemetry:snapshot answered null for them) go to the renderer now, the way the breaker beat pushes them. */
function republishFallbackUsage(): void {
  if (!hive.enabled()) return;
  const reg = hive.registry();
  for (const [id, a] of Object.entries(reg.agents)) {
    if (a.archived || a.disconnected || a.isAssistant) continue;
    if (id !== reg.godId && !ptyForAgent(id)) continue;
    telemetry.publishFallbackUsage(usageProvider.getAgentUsage(id));
  }
}

/** One circuit-breaker beat: pull a fresh usage sample per active agent, append
 *  it to the durable cost ledger (the SOLE durable cost store), tick the breaker,
 *  emit each BreakerState on control:breakerState (Seam 2), and enforce any
 *  escalation. God is in the LEDGER (cost visibility) but NOT the breaker inputs
 *  (the heartbeat manages god; we never auto-steer/kill the orchestrator). */
function runBreakerBeat(progressWindowMs: number): void {
  if (!hive.enabled()) return;
  const reg = hive.registry();
  const now = Date.now();
  const inputs: BreakerInput[] = [];
  // t-2126: computed once per beat, not per agent -- holdsSuiteSlot's own fs/flock reads are
  // the same regardless of which agent is being checked.
  const hiveRoot = hive.root();
  const locksDir = hiveRoot ? join(hiveRoot, 'locks') : null;
  for (const [id, a] of Object.entries(reg.agents)) {
    if (a.archived || a.disconnected) continue; // t-545: a disconnected agent is never steered
    // #57/#58: skip assistant + orphaned shells. The breaker must only evaluate
    // live, real agents. An assistant entry (e.g. the pre-acc13a3 headless
    // 'Dwight') or any orphaned entry left archived:false with NO live PTY would
    // otherwise be steered, and that steer bounces to GOD as a requires_reply GOD
    // can't clear → inbox flood. ptyForAgent(id) === undefined means no live PTY.
    // God is exempt from this orphan check (it keeps its own flow + the godId skip
    // below) so its ledger row is unaffected. Live real agents always own a PTY
    // (ptyToAgent is set at spawn), so their breaker behavior is unchanged.
    if (a.isAssistant) continue;
    if (id !== reg.godId && !ptyForAgent(id)) continue;
    const sample = usageProvider.getAgentUsage(id);
    // t-580: a transcript-fallback sample never reaches the renderer through the
    // live push, so the bar read 0 while this very number fed the caps below.
    telemetry.publishFallbackUsage(sample);
    // #56: only append a ledger row for a LIVE session sample. A dead/orphaned
    // agent with a frozen transcript still yields a sample via the transcript
    // fallback, but with an EMPTY sessionId (aggregateLive returns null → no live
    // OTel session). Appending it every ~30s rewrote the identical row forever
    // (2,417 dupes observed). A truthy sessionId is set only by a live session
    // (aggregateLive picks the most-recent live session id), so this gates on
    // "is there a live session" without changing any live-agent behavior.
    if (sample?.sessionId) hive.appendCostLedger(sample); // ledger covers everyone incl. god
    // Second source for the resume key, FILL-ONLY. recordSession() is otherwise
    // reachable only from the hook shim, so a window where hooks don't land leaves
    // the registry with no sessionId and "Restart & Continue" refuses to continue;
    // the sample fills that gap. It must never REPLACE a key: the OTel session.id
    // is NOT always the hooks' id. A `claude --resume <id>` process reports its
    // startup id here (no transcript behind it) while its hooks carry <id>, so
    // replacing the key flipped it to a session that cannot be resumed (t-586:
    // every Claude agent came back fresh in cutover 20260913T170327).
    if (sample?.sessionId) hive.recordSession(id, sample.sessionId, { fillOnly: true });
    if (id === reg.godId) continue;            // breaker skips god
    // Progress = fresh coordination files OR a recent OTel tool span. The span
    // leg closes the background-work blind spot: subagent/Workflow tool calls
    // never reach the parent session's PostToolUse hook (so the breaker's own
    // distinct-tool clock stays stale) but their spans DO flow through the
    // collector under this agent's id — an idle parent supervising a hard-
    // working background fleet is progressing, not wedged. Observed live: the
    // one residual no-progress false positive after the #109 fixes.
    const spans = telemetry.getSpans(id);
    const lastSpanAt = spans.length ? spans[spans.length - 1].ts : 0;
    inputs.push({
      agentId: id,
      sample,
      window: liveWindow(id, now), // t-583 S3
      // t-2126: running the shared heavy suite, or waiting its FIFO turn for it, moves
      // neither a coordination file nor an OTel span -- the same blind spot the span leg
      // above closed for background tool work, now closed for the shared suite lock too.
      progressing: now - lastCoordinationAt(id) < progressWindowMs || now - lastSpanAt < progressWindowMs
        || holdsSuiteSlot(id, locksDir)
    });
  }
  for (const d of breaker.tick(inputs, now)) {
    try { liveWebContents()?.send('control:breakerState', d.state); } catch { /* window gone */ }
    // t-620a: constrained / stopped tells the agent to stop active work, so it is not accepting
    // new work until it recovers. Budget trips ride the same ladder; the reason tells them apart.
    const aid = d.state.agentId;
    if (breakerBlocksWork(d.state.level)) {
      const src = breakerSource(d.state.reason);
      availability.clear(aid, src === 'budget' ? 'breaker' : 'budget');
      availability.mark(aid, src, `${d.state.level}: ${d.state.reason}`, now);
      captureAgentScreen(aid, 'breaker'); // t-2160: what the breaker tripped on, in the agent's own words
    } else {
      availability.clear(aid, 'breaker');
      availability.clear(aid, 'budget');
    }
    if (d.action === 'none') continue;
    const name = reg.agents[d.state.agentId]?.name ?? d.state.agentId;
    const reason = d.state.reason;
    if (d.action === 'steer') {
      hive.send({ to: d.state.agentId, act: 'request', subject: 'Circuit breaker: steer',
        body: `Automated guardrail: ${reason}. Re-check your approach — if you're looping or stuck, STOP repeating, summarize what you've tried, and ask god for direction.` }, 'breaker');
    } else if (d.action === 'constrain') {
      hive.send({ to: d.state.agentId, act: 'request', subject: 'Circuit breaker: constrain',
        body: `Automated guardrail escalated: ${reason}. Stop active work now: switch to read-only/plan, write a short plan of your next step, and send it to god for sign-off BEFORE running more tools.` }, 'breaker');
      breakerToast(mainT('mainUi.breakerConstrained', { name }), reason);
    } else if (d.action === 'stop') {
      const ptyId = ptyForAgent(d.state.agentId);
      if (ptyId) { try { ptyManager.kill(ptyId); } catch { /* already gone */ } teardownPty(ptyId); }
      breakerToast(mainT('mainUi.breakerStopped', { name }), reason);
    }
  }
}

/** Lifetime spend, folded from cost-ledger.jsonl. `telemetry`'s usd counter is
 *  cumulative-since-process-start and restarts at ~0 on every app restart, so
 *  it cannot answer "what has this agent cost us". See costLifetime.ts. */
const costTotals = new CostLedgerTotals();

/** t-620a: why an agent is not accepting work right now (closing time, breaker, budget,
 *  directive; ON HOLD is folded in from the registry). Feeds fleet.json's `accepting` /
 *  `unavailableReason`, the roster's NOT ACCEPTING, and the router's dispatch bounce. */
const availability = new AvailabilityBook();
/** t-2160: a second, screen-sourced reason an agent is not accepting work — classified from
 *  its own terminal tail, so it covers what the breaker's cost/token signals cannot: a
 *  usage-limit/login/overload screen on Codex or Kimi (which have no breaker at all) or a
 *  Claude session rate-limited before its own statusLine catches up. Feeds fleet.json's
 *  `availability` field and the wake watchdog's pacing (t-2160a), never the breaker ladder. */
const screenCapture = new ScreenCaptureBook();
/** Last automatic (non on-demand) capture per agent, so a breaker beat every 30s or a
 *  wedge re-detected every delivery attempt cannot rewrite screen.txt every tick while the
 *  SAME episode is still live. On-demand (god's screen.request) is rate-limited separately,
 *  much shorter, inside captureAgentScreen itself. */
const lastAutoCaptureAt = new Map<string, number>();
const SCREEN_AUTO_CAPTURE_MIN_GAP_MS = 60_000;
const SCREEN_ON_DEMAND_MIN_GAP_MS = 5_000;
/** Read-only: whoever raised a login-required episode for an agent, so god is told once per
 *  episode (t-2160a), not once per capture — the same "once per path per episode" shape t-637's
 *  config notifier already uses a few lines below. */
const loginRequiredNotified = new Set<string>();

/** Capture `agentId`'s current screen tail, classify it, write screen.txt, log a
 *  `screen-capture` event, fold the result into the screen availability book and — once per
 *  login-required episode — tell god (t-2160). Rate-limited per agentId+trigger so a state
 *  that stays tripped for hours does not rewrite the file on every beat.
 *  `rawTail` lets a caller that already has the text (teardownPty's exitOutput, already
 *  read-once from ptyManager) pass it directly instead of asking a PTY that may be gone. */
function captureAgentScreen(agentId: string, trigger: string, rawTail?: string): void {
  if (!hive.enabled()) return;
  const hiveRoot = hive.root();
  if (!hiveRoot) return;
  const now = Date.now();
  const onDemand = trigger === 'on-demand';
  const last = lastAutoCaptureAt.get(agentId) ?? 0;
  if (now - last < (onDemand ? SCREEN_ON_DEMAND_MIN_GAP_MS : SCREEN_AUTO_CAPTURE_MIN_GAP_MS)) return;
  const text = rawTail ?? (() => { const ptyId = ptyForAgent(agentId); return ptyId ? ptyManager.tail(ptyId) : ''; })();
  if (!text) return;
  lastAutoCaptureAt.set(agentId, now);
  const result = writeScreenCapture(join(hiveRoot, 'agents', agentId), trigger, text, now);
  try {
    hive.appendLog({ kind: 'screen-capture', agentId, trigger, reason: result.reason, ...(result.resetAt !== undefined ? { resetAt: result.resetAt } : {}) });
  } catch { /* best-effort */ }
  const avail = screenCapture.record(agentId, result, now);
  if (avail?.reason === 'login-required') {
    if (!loginRequiredNotified.has(agentId)) {
      loginRequiredNotified.add(agentId);
      const name = hive.registry().agents[agentId]?.name ?? agentId;
      try {
        hive.send({ to: 'god', act: 'inform', subject: `${name}'s screen asks to log in`,
          body: `${name}'s terminal (trigger: ${trigger}) shows a login/authentication prompt. Nudging it won't help — open its tab and sign it back in; the wake watchdog is holding off until then.` }, 'screen');
      } catch (e) { console.error('[screen-capture] god notify failed:', e); }
    }
  } else {
    loginRequiredNotified.delete(agentId);
  }
}

// t-637: an invalid claude config file is named at once (the agent's badge + a toast + ONE god inform per path per
// episode), and a config give-up leaves the agent DISCONNECTED and NOT ACCEPTING (config) instead of archiving it.
// READ ONLY on the file (claudeConfigNotice.ts).
const configGaveUp = new Set<string>();
const configNotifier = new ClaudeConfigNotifier({
  diagnose: diagnoseConfigPath,
  notifyFloor: (agentId, d) => {
    const name = hive.registry().agents[agentId]?.name ?? agentId;
    const message = configFloorText(name, d);
    hive.markDegraded({ agentId, name, reason: 'claude-config', message });
    breakerToast(mainT('mainUi.configStuckTitle'), message);
  },
  clearFloor: (agentId) => hive.clearDegraded(agentId),
  informGod: (subject, body) => { hive.send({ to: 'god', act: 'inform', subject, body }, 'harness'); },
  log: (e) => { try { hive.appendLog(e); } catch { /* best-effort */ } },
  nameOf: (agentId) => hive.registry().agents[agentId]?.name ?? agentId
});
function onClaudeConfigEvent(agentId: string, configPath: string, event: 'stuck' | 'ok' | 'gave-up'): void {
  if (event === 'ok') {
    // Kelly's gate: the file reading OK is a fact about the PATH, so it releases every agent the episode held.
    for (const held of configNotifier.ok(agentId, configPath)) availability.clear(held, 'config');
    availability.clear(agentId, 'config');
    return;
  }
  const d = configNotifier.stuck(agentId, configPath);
  if (d) availability.mark(agentId, 'config', `${d.path} is ${d.detail}`);
}
/** The pre-spawn gate's hooks for one agent's claude (a spawn without a hive agent has nobody to tell). */
function configGateHooks(agentId: string | undefined, configPath: string): { onStuck: () => void; onReady: () => void } {
  return {
    onStuck: () => { if (agentId) onClaudeConfigEvent(agentId, configPath, 'stuck'); },
    onReady: () => { if (agentId) onClaudeConfigEvent(agentId, configPath, 'ok'); }
  };
}
/** A held agent torn down any other way than the config give-up (killed, archived, a natural exit) leaves its episode. */
function forgetConfigHold(agentId: string): void {
  configNotifier.forget(agentId);
  availability.clear(agentId, 'config');
}
ptyManager.setConfigEventHandler((ptyId, configPath, event) => {
  const agentId = ptyToAgent.get(ptyId);
  if (!agentId) return;
  if (event === 'gave-up') configGaveUp.add(ptyId);
  onClaudeConfigEvent(agentId, configPath, event);
});

/** t-620 S3: `profile` is a few filesystem stats away, but writeFleetSnapshot
 *  fires on an 8s timer — cache each roleless agent's string for ~60s so a
 *  quiet floor isn't re-statting memory.md/inbox/.done ~7x for nothing. */
const PROFILE_CACHE_MS = 60_000;
const profileCache = new Map<string, { ts: number; value: string }>();
function cachedAgentProfile(id: string, agentDir: string, cwd: string | undefined, now: number): string {
  const hit = profileCache.get(id);
  if (hit && now - hit.ts < PROFILE_CACHE_MS) return hit.value;
  const value = buildAgentProfile(agentDir, cwd, now);
  profileCache.set(id, { ts: now, value });
  return value;
}

/** Build + write the live fleet snapshot Michael reads (`<hive>/fleet.json`).
 *  Always-on (independent of the heartbeat) since `claude agents` can't see the
 *  hive's sibling sessions. PII-free; never throws (called from a timer). */
/** t-2160b: the planning view — every agent with a known screen-sourced availableAt (so god
 *  can route work around the future, not just read today's accepting:false), plus the raw
 *  account usage windows (usage.json) those same agents' Claude accounts tick. Best-effort:
 *  a missing/unparsable usage.json still lets the agent list write. */
function writeAvailabilityPlanningView(hiveRoot: string, agents: Array<{ id: string; name?: string; availability?: { state: string; reason: string; resetAt?: number; availableAt?: number; since: number } }>, now: number): void {
  try {
    const planned = agents
      .filter((a) => a.availability?.availableAt !== undefined)
      .map((a) => ({ id: a.id, name: a.name, ...a.availability }));
    let usageWindows: unknown = null;
    try { usageWindows = JSON.parse(readFileSync(join(hiveRoot, 'usage.json'), 'utf8')); } catch { /* none yet, or unreadable */ }
    atomicWrite(join(hiveRoot, 'availability.json'), JSON.stringify({ ts: now, agents: planned, usageWindows }, null, 1));
  } catch (e) { console.error('[availability.json]', e); }
}

function writeFleetSnapshot(): void {
  if (!hive.enabled()) return;
  try {
    const reg = hive.registry();
    const snap = telemetry.snapshot();
    const usageById = new Map(snap.usage.map((u) => [u.agentId, u]));
    const now = Date.now();
    // Async + incremental; returns immediately and never throws into the timer.
    const hiveRoot = hive.root();
    if (hiveRoot) void costTotals.refresh(join(hiveRoot, 'cost-ledger.jsonl'));
    const agents = Object.entries(reg.agents)
      .filter(([, a]) => !a.archived && !a.disconnected) // t-545: fleet.json is live-only
      .map(([id, a]) => {
        const u = usageById.get(id);
        const spans = snap.spans[id] ?? [];
        const tokens = usageTokens(u); // t-580b: the one count the breaker, the bar and the header read
        // `usd` is LIFETIME (reset-corrected). Until the first fold completes we
        // fall back to the session figure rather than publishing a cold $0.
        const lifetime = costTotals.usdFor(id);
        const sessionUsd = u ? Number(u.usd.toFixed(4)) : 0;
        // t-620 S3: no more generic 'agent'/"a fresh harness" filler — an
        // unset role stays unset, and `profile` (disk-derived) fills the gap
        // for the roster to render instead.
        const role = a.role || (a.isGod ? 'orchestrator' : undefined);
        return {
          id,
          name: a.name,
          role,
          profile: role || !hiveRoot ? undefined : cachedAgentProfile(id, join(hiveRoot, 'agents', id), a.cwd, now),
          cwd: a.cwd,
          isGod: !!a.isGod,
          breaker: breaker.levelFor(id),
          tokens,
          usd: lifetime === null ? sessionUsd : Number(lifetime.toFixed(4)),
          sessionUsd,
          lastTool: spans.length ? spans[spans.length - 1].tool : null,
          lastActiveSecAgo: lastActiveSecAgo(u?.ts, id, now),
          // t-620 S4: registry's own persisted lastSeen, so the roster can say
          // "last seen Xh ago (before this session)" instead of a flat "no
          // activity yet" whenever the session-scoped telemetry above is null.
          lastSeen: a.lastSeen ?? null,
          inboxBacklog: hive.inboxBacklog(id),
          onHold: !!a.onHold,
          // t-2113: fleet.json used to say nothing beyond plain "active" (this filter's
          // absence) for an agent sitting on a long unverified/unsubmitted delivery hold —
          // from the outside that is indistinguishable from an agent genuinely working,
          // which is why the owner's report reads "fleet.json shows active + inbox backlog
          // 2-3" as the symptom. `workerWake.unsubmittedSince` is the SAME deliveryHeldSince
          // clock t-2077's stuckSignals already reads (armed by noteUnsubmitted from either
          // delivery path — this handler above, or main's own nudgeWorker — disarmed by a
          // genuine settle/submit); surfacing it here needs no new tracking, just a new
          // reader (deliveryPendingField, workerWake.ts).
          ...deliveryPendingField(workerWake.unsubmittedSince(id)),
          // t-620a: additive. `accepting:false` + the reason, from the availability book.
          ...availabilityFields(resolveAvailability(availability.marksFor(id), !!a.onHold)),
          ...availabilitySourceFields(resolveAvailability(availability.marksFor(id), !!a.onHold)),
          // t-2160b: the screen-classified reason, separate from the breaker-sourced fields
          // above — {state, reason, resetAt, availableAt, since, source:'screen'}, so god can
          // plan around a FUTURE availableAt, not just read today's accepting:false.
          ...screenAvailabilityField(screenCapture.availabilityFor(id, now))
        };
      });
    hive.writeFleetSnapshot({ ts: now, agents });
    if (hiveRoot) writeAvailabilityPlanningView(hiveRoot, agents, now);
  } catch (e) {
    console.error('[fleet] snapshot failed:', e);
  }
}

/** Arm the heartbeat with an adaptive, self-rescheduling cadence (recursive
 *  setTimeout instead of a fixed setInterval). Each beat runs the cost/breaker
 *  pass, re-engages a quiet floor, stamps lastFiredAt, then re-arms: ~base on a
 *  normal beat, base/4 (min 30s) when an agent looks stuck, base*2.5 right after
 *  a re-engage. Registered into missionTimers so shutdown tears it down. */
function armHeartbeat(m: ScheduledMission): void {
  const base = m.intervalMs;
  const quiet = m.quietThresholdMs ?? 300_000;
  // t-2159 F3: the CHECK cadence (this is the "hourly standup" Jim's assessment
  // wanted kept true) and the re-engage ACTION now back off independently. Before,
  // re-engaging stretched `next` itself to base*2.5, so the next CHECK — not just
  // the next re-engage — was 2.5h away; combined with isFloorQuiet rarely being
  // true (see its own doc comment), the standup fired twice in 17h instead of
  // hourly. lastReengagedAt is its own cooldown clock, separate from the beat's
  // own re-arm, so the beat always re-arms at `base` (or tighter when stuck) while
  // a genuinely-quiet floor still only gets re-engaged once per ~2.5 base.
  // Jim (PR #7 nit): seeded at 0, not m.lastFiredAt -- lastFiredAt is when the BEAT last
  // fired, which is not the same fact as when god was last RE-ENGAGED (most firings don't
  // re-engage at all), so carrying it over on restart could suppress a legitimate re-engage
  // for up to ~2.5*base on session start for no real reason.
  let lastReengagedAt = 0;
  const beat = (): void => {
    let next = base;
    try {
      runNamedBeat('heartbeat', () => {
        // (the breaker beat + cost ledger now run on their own always-on timer)
        // Re-engage god when the floor is quiet OR when real agent/human mail is
        // waiting in god's inbox — the latter is independent of floor-quiet so a
        // worker's reply doesn't sit unread while other agents keep the floor busy.
        const actionable = godActionableInboxCount();
        const now = Date.now();
        if ((isFloorQuiet(quiet) || actionable > 0) && now - lastReengagedAt >= Math.round(base * 2.5)) {
          reengageGod(buildHeartbeatDigest(quiet, actionable));
          lastReengagedAt = now;
        } else if (looksStuck(quiet)) {
          next = Math.max(30_000, Math.round(base / 4)); // tighten when an agent is wedged
        }
        const cur = readConfig().missions ?? [];
        writeConfig({ missions: cur.map((x) => (x.id === m.id ? { ...x, lastFiredAt: Date.now() } : x)) });
        try { liveWebContents()?.send('missions:updated'); } catch { /* window gone */ }
      });
    } catch (e) {
      console.error('[heartbeat]', e);
    }
    const entry = missionTimers.get(m.id) ?? {};
    entry.timeout = setTimeout(beat, next);
    missionTimers.set(m.id, entry);
  };
  const remaining = Math.max(0, base - (Date.now() - (m.lastFiredAt ?? 0)));
  missionTimers.set(m.id, { timeout: setTimeout(beat, remaining) });
}

/** The live renderer webContents, or null if the window is gone/destroyed.
 *  Anything that emits to the renderer from a timer/socket/child callback must
 *  route through here — during quit the window can be destroyed while those
 *  callbacks are still in flight, and `.send()` on a destroyed webContents
 *  throws "Object has been destroyed" (the main-process crash dialog). */
function liveWebContents(): Electron.WebContents | null {
  const wc = mainWindow?.webContents;
  if (wc && !wc.isDestroyed()) return wc;
  // Primary gone (closed/destroyed): fall back to any other live window so a
  // global event still reaches a renderer instead of being silently dropped.
  for (const w of allWindows) {
    if (!w.isDestroyed() && !w.webContents.isDestroyed()) return w.webContents;
  }
  return null;
}

// ─── Slack webhook server (Slack message → Michael's queue) ──────────────────
/** The running Slack ingestion server, or null when disabled/stopped. */
let slackServer: SlackWebhookServer | null = null;
/** The loopback-only reply endpoint (lets the bundled helper post back to Slack
 *  without ever seeing the bot token). Lifecycle is tied to `slackServer`. */
let slackReplyServer: SlackReplyServer | null = null;
/** Last public tunnel URL handed out — persisted so Settings can re-show the
 *  Request URL after a reopen (Slack reuses it until the server is stopped). */
let lastSlackUrl: string | undefined;

/** AUTONOMOUS REQUEST PROTOCOL — built PER MESSAGE (not a static const) so it can
 *  embed the request's concrete `channel`, `thread_ts`, and the resolved helper
 *  path. Prepended (server-side, authoritatively) to the working instruction god
 *  reads for any Slack-origin request: there is no interactive human at the
 *  keyboard, so god must route fast, delegate WITH the exact reply command (so the
 *  worker posts its real result back into THIS thread itself), stay autonomous,
 *  and only block on enumerated high-severity actions. Prepended to god's PROMPT
 *  only — the human-facing kanban card TITLE stays the user's raw text (the
 *  renderer keeps them split). Trailing space is intentional so the user's message
 *  reads naturally after it. */
function buildAutonomousRequestProtocol(channel: string, threadTs: string, helperPath: string): string {
  return `[AUTONOMOUS REQUEST PROTOCOL — this request arrived via Slack; no interactive human is watching] Handle it under this protocol:
1. ROUTE FAST — triage and hand this to the single most-relevant agent right away. CHECK THE LIVE ROSTER FIRST (active agents in registry.json + their state in fleet.json) and prefer an EXISTING agent that fits — especially when the request names one ("ask Pam…", "have Jim…"): route to that agent and only spawn a new one if none is a sensible fit. Decompose only if it genuinely needs several. Don't sit on it.
2. DELEGATE WITH THE REPLY HANDLE — tell that agent to do the work autonomously AND to post its result back to THIS Slack thread itself when done, using exactly: "${hive.nodeCommand()}" "${helperPath}" --channel ${channel} --thread ${threadTs} --text "<substantive result>" (that first path is the harness's bundled Node, already resolved for this machine — pass it verbatim; bare "node" is not on the hook/agent PATH on many machines.)
3. AUTONOMOUS EXECUTION — no interactive questions. PAUSE/ask ONLY for high-severity actions: pushing to main or any remote; buying or spawning infrastructure or paid services; deleting an existing repo, file, or folder it did not create. Stay READ-ONLY at critical infrastructure and git-push-type changes unless explicitly approved.
4. DIRECT, SUBSTANTIVE REPLY — the agent posts a real Slack-mrkdwn answer (short *bold* headline + the actual outcome/specifics/links), NEVER a bare "done"/":white_check_mark:".
5. REPORT TO GOD — the agent then tells you (Michael) what it did.
6. ASYNC QUESTIONS — if a decision is genuinely needed, don't block: post the question + numbered OPTIONS to the thread via that reply command, and record {q, options, askedAt (ISO + day & time), thread_ts ${threadTs}} so the threaded human reply correlates back and resumes.
The user's message starts now: `;
}

// ─── Slack done-notifier (Slack-origin task → done → one summary reply) ───────
/** Polls the shared kanban (hive/tasks.json) for Slack-origin tasks that reach
 *  'done' and posts ONE summary reply into the originating thread. Lifecycle is
 *  tied to `slackServer`. OUTBOUND-only: it never touches inbound queue/lanes. */
let slackDoneTimer: ReturnType<typeof setInterval> | null = null;
/** Re-entrancy guard so a slow post can't overlap the next tick. */
let slackDonePolling = false;
/** Task ids already notified — exactly-once across re-reads AND restarts. Lazily
 *  loaded from / persisted to `slackDoneNotifiedPath()`. */
let slackDoneNotified: Set<string> | null = null;
/** Ids already 'done' when the observer started — baselined (never notified) so a
 *  summary only ever fires on a live …→done transition, not on pre-existing dones. */
let slackDoneBaseline: Set<string> | null = null;
/** thread_ts values an agent has ALREADY answered directly via the loopback
 *  `/reply` endpoint. The done-summary poller skips these — the agent's own
 *  substantive reply already landed in-thread, so the poller is a fallback, not a
 *  duplicator (this is what stops the bare/duplicate `:white_check_mark:` posts). */
const directlyRepliedThreads = new Set<string>();

/** Absolute path to the bundled `md-slack-reply.cjs` helper. Packaged: under
 *  `process.resourcesPath` (electron-builder extraResources). Dev: the repo's
 *  `resources/` dir, resolved from the app path. */
function slackReplyScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'md-slack-reply.cjs')
    : join(app.getAppPath(), 'resources', 'md-slack-reply.cjs');
}

/** W3 — the bundled read-only `skills/` source dir copied into each agent's
 *  `.claude/skills/` at spawn. Same packaged/dev resolution as the helpers above.
 *  Tolerated-missing until lp-manifest (Kevin) populates it (the hive copy is a
 *  no-op on an absent dir). */
function skillsResourceDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'skills')
    : join(app.getAppPath(), 'resources', 'skills');
}

/** t-762 B5 — the curated catalog's vendored skill trees, and the catalog itself.
 *  Same packaged/dev resolution as skillsResourceDir() above, and DELIBERATELY a
 *  different directory from it: everything under `skills/` is copied into every
 *  agent on every spawn, and nothing here may be, until the user turns that entry
 *  on. Two directories is what keeps "off by default" true rather than promised.
 *  t-762 B3 rests on exactly that: what makes a skill third-party is WHERE IT SHIPS, not what a
 *  catalog file says, so a catalog that goes missing cannot turn one of these into "ours" (Ryan's
 *  first pass). One folder per catalog entry, named by its id (`skill-vendor/<catalog-id>`). */
function skillVendorResourceDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'skill-vendor')
    : join(app.getAppPath(), 'resources', 'skill-vendor');
}

/** t-762 — the curated catalog that ships beside those trees (electron-builder.yml puts it at
 *  <resourcesPath>/skill-catalog.json), resolved the same way. EVERY reader of the catalog goes
 *  through here: B5, B3 and B2 each grew their own spelling of this path and t-768 collapsed the
 *  three into one, so a change of layout has a single place to happen. */
function skillCatalogPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'skill-catalog.json')
    : join(app.getAppPath(), 'resources', 'skill-catalog.json');
}

/** t-2056 (MSPC packaging, Kevin): astral-watch's prebuilt `.node` directory, IF
 *  a build vendored astral-scm (tools/sync-astral-scm.cjs) — unlike the resource
 *  dirs above, astral-scm is NOT an extraResource: its loader + compiled-in sha256
 *  constant (native/watch/index.mjs, expected-sha256.generated.mjs) must live
 *  INSIDE app.asar, same integrity boundary as the rest of astral-scm's code
 *  (Kelly's gate condition #1, research/astral/review-t-2056-kelly.md) — only the
 *  prebuilt binaries themselves are diverted to app.asar.unpacked
 *  (electron-builder.yml's asarUnpack), because Electron needs a real on-disk
 *  file to dlopen a native addon from. Packaged: resourcesPath/app.asar.unpacked/
 *  node_modules/astral-scm/native/watch/prebuilds. Dev: the same relative path
 *  under the app's own node_modules (no asar at all in dev).
 *  `undefined` when nothing was vendored there (every normal build today) —
 *  the caller must not pass a nonexistent directory down (ASTRAL already treats
 *  that as "no watcher" per its own OpenOptions doc, but checking here gives a
 *  clearer log line than a silent miss on every `changes()` call). */
function astralWatchBinaryDir(): string | undefined {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'astral-scm')
    : join(app.getAppPath(), 'node_modules', 'astral-scm');
  const dir = join(base, 'native', 'watch', 'prebuilds');
  return existsSync(dir) ? dir : undefined;
}

/** t-2096 (ASTRAL's native core on by default): astral-core's prebuilt `.node`
 *  directory, resolved exactly as astralWatchBinaryDir() above (the loader and
 *  its sha256 anchor stay inside app.asar; only the binaries are unpacked).
 *  `undefined` when nothing was vendored: ASTRAL then runs its JS core. */
function astralCoreBinaryDir(): string | undefined {
  const base = app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'astral-scm')
    : join(app.getAppPath(), 'node_modules', 'astral-scm');
  const dir = join(base, 'native', 'core', 'prebuilds');
  return existsSync(dir) ? dir : undefined;
}

/** t-2056 (Stanley, stanley-mthkru0l, 2026-10-22 16:41Z): "Kill switch:
 *  process.env.ASTRAL_WATCH = 'off' before Astral.open (map the MSPC setting
 *  to it)" — astral-scm's own global, process-wide switch (native/watch/
 *  index.mjs's loadWatchModule(), checked before anything else, including
 *  reaching for `watchBinaryDir` at all). Omitting `watchBinaryDir` already
 *  reaches the SAME documented outcome for the one caller that passes it
 *  (OpenOptions: "Absent, or ASTRAL_WATCH=off: no watcher"), but the env var
 *  is process-global, so it is the one mechanism that also covers any OTHER
 *  AstralBackend construction in this process (today: astralQuarantine.ts's
 *  repo-agnostic handle, which never passes watchBinaryDir either way, but
 *  nothing enforces that staying true as this grows) — set it too, as asked.
 *
 *  Captured ONCE at module load, before `scmSelectOptions` can touch it: an
 *  operator who set ASTRAL_WATCH themselves (shell env, launcher) is an
 *  EXPLICIT override this must never fight with or silently undo on the next
 *  spawn — once true, this function becomes a permanent no-op for the rest
 *  of the process, in EITHER direction. */
const ASTRAL_WATCH_SET_EXTERNALLY = process.env.ASTRAL_WATCH !== undefined;

/** Read fresh on every `scmSelectOptions()` call, same as everything else
 *  there — a live toggle of the setting takes effect on the NEXT spawn, no
 *  restart, by setting or clearing the env var MSPC itself owns (never an
 *  externally-set one, per the guard above). */
function applyAstralWatchKillSwitch(watchEnabled: boolean | undefined): void {
  if (ASTRAL_WATCH_SET_EXTERNALLY) return;
  if (watchEnabled === false) process.env.ASTRAL_WATCH = 'off';
  else delete process.env.ASTRAL_WATCH;
}

/** t-762 B3 — the catalog's dirName -> id index for those folders. A catalog that is missing or does
 *  not validate yields an EMPTY index, and an empty index copies NOTHING out of the vendored dir (and
 *  takes back what an earlier spawn copied): with no catalog there is no id the user could have said
 *  yes to, so the only safe answer is no. */
function vendoredSkillsIndex(): ReadonlyMap<string, string> {
  const file = skillCatalogPath();
  try {
    const parsed = validateSkillCatalog(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.ok) {
      console.error('[skills] the curated catalog was refused, so no vendored skill is offered:', parsed.errors.join('; '));
      return new Map();
    }
    return vendoredSkillIndex(parsed.catalog.entries);
  } catch (e) {
    console.error('[skills] could not read the curated catalog:', e);
    return new Map();
  }
}

/** Where the helper discovers `{ port, token }` for the loopback endpoint. Kept
 *  under userData (NOT the git repo, NOT mined into MemPalace). */
function slackReplyConfigPath(): string {
  return join(app.getPath('userData'), 'slack-reply.json');
}

/** Ledger of task ids whose done-summary has already been posted. Ids ONLY — no
 *  secret ever lands here. Under userData (out of the repo, out of MemPalace). */
function slackDoneNotifiedPath(): string {
  return join(app.getPath('userData'), 'slack-done-notified.json');
}

/** Directory where downloaded Slack attachments are saved (out of repo, out of MemPalace). */
function slackFilesDir(): string {
  return join(app.getPath('userData'), 'slack-files');
}

/** Per-file download size cap — reject files larger than 10 MB before writing. */
const SLACK_FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Socket inactivity timeout for Slack file downloads (matches fetchText.ts's 12s). */
const SLACK_DOWNLOAD_TIMEOUT_MS = 12_000;

/** Sanitize a Slack filename: keep only the basename, replace non-safe chars,
 *  prefix with a random hex tag to prevent collisions and path-traversal attacks. */
function sanitizeSlackFilename(name: string | undefined, tag: string): string {
  const safe = (typeof name === 'string' && name)
    ? basename(name).replace(/[^\w.\-]/g, '_').replace(/^\.+/, '_').slice(0, 200) || 'file'
    : 'file';
  return `${tag}-${safe}`;
}

/**
 * Download a single Slack private file into slackFilesDir() using the bot token.
 * Returns the local path on success, null on any failure (size limit, network, etc.).
 * The bot token is used only in the Authorization header and is NEVER logged.
 */
function downloadSlackFile(
  file: SlackEventFile,
  botToken: string,
  destDir: string
): Promise<{ path: string; name: string; mimetype: string } | null> {
  return new Promise((resolve) => {
    const tag = randomBytes(4).toString('hex');
    const filename = sanitizeSlackFilename(file.name, tag);
    const destPath = join(destDir, filename);
    const name = file.name ?? filename;
    const mimetype = file.mimetype ?? 'application/octet-stream';

    try {
      mkdirSync(destDir, { recursive: true });
    } catch {
      resolve(null);
      return;
    }

    let urlObj: URL;
    try {
      urlObj = new URL(file.url_private);
    } catch {
      resolve(null);
      return;
    }
    if (urlObj.protocol !== 'https:') { resolve(null); return; }

    const req = httpsRequest(
      { hostname: urlObj.hostname, path: urlObj.pathname + urlObj.search, method: 'GET',
        headers: { authorization: `Bearer ${botToken}` } },
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          res.resume(); // drain response body
          resolve(null);
          return;
        }
        let written = 0;
        let aborted = false;
        const stream = createWriteStream(destPath);
        // Mid-body 'error' fires on res with no listener otherwise — an
        // uncaught exception in main, and neither 'end' nor the stream finish
        // would run (t-442). Same contract as every other failure here: null.
        res.on('error', () => { aborted = true; stream.destroy(); resolve(null); });
        res.on('data', (chunk: Buffer) => {
          if (aborted) return;
          written += chunk.length;
          if (written > SLACK_FILE_MAX_BYTES) {
            aborted = true;
            stream.destroy();
            try { unlinkSync(destPath); } catch { /* best-effort cleanup */ }
            res.destroy();
            resolve(null);
            return;
          }
          stream.write(chunk);
        });
        res.on('end', () => {
          if (aborted) return;
          stream.end(() => resolve({ path: destPath, name, mimetype }));
        });
        res.on('error', () => { stream.destroy(); resolve(null); });
        stream.on('error', () => { res.destroy(); resolve(null); });
      }
    );
    req.on('error', () => resolve(null));
    // Node has no default socket timeout: a peer that accepts the connection but
    // never responds would leave this promise pending forever, and onMessage
    // awaits the download — after the webhook already 200-acked Slack — so the
    // inbound message would be silently dropped. Destroy with an error so the
    // 'error' handler resolves null (a dropped attachment, not a dropped message).
    req.setTimeout(SLACK_DOWNLOAD_TIMEOUT_MS, () => req.destroy(new Error('timed out')));
    req.end();
  });
}

/**
 * Download all raw Slack files (up to cap) and return the local-path file list.
 * Failures are silently dropped — a partial list is still useful to the agent.
 */
async function downloadSlackFiles(
  rawFiles: SlackEventFile[],
  botToken: string | undefined
): Promise<{ path: string; name: string; mimetype: string }[]> {
  if (!rawFiles.length || !botToken) return [];
  const destDir = slackFilesDir();
  const results = await Promise.all(
    rawFiles.map((f) => downloadSlackFile(f, botToken, destDir))
  );
  return results.filter((r): r is { path: string; name: string; mimetype: string } => r !== null);
}

function loadSlackDoneNotified(): Set<string> {
  try {
    const arr = JSON.parse(readFileSync(slackDoneNotifiedPath(), 'utf8'));
    if (Array.isArray(arr)) return new Set(arr.filter((x): x is string => typeof x === 'string'));
  } catch { /* missing/corrupt → start empty */ }
  return new Set();
}

function persistSlackDoneNotified(set: Set<string>): void {
  try { writeFileSync(slackDoneNotifiedPath(), JSON.stringify([...set])); }
  catch (e) { console.error('[slack] could not persist done-notify ledger:', e); }
}

/** Slack `chat.postMessage` errors that are permanent for this config — retrying
 *  can never make them succeed, so a failed post with one of these is recorded
 *  (not retried) to avoid flooding the log every 5s. Anything else is treated as
 *  transient and left to retry. */
const TERMINAL_SLACK_ERRORS = new Set<string>([
  'missing_scope', 'invalid_auth', 'not_authed', 'account_inactive',
  'token_revoked', 'token_expired', 'no_permission', 'channel_not_found',
  'not_in_channel', 'is_archived', 'restricted_action', 'org_login_required',
]);

/** The single in-thread summary for a finished task. Sourced from the task's
 *  result/description (falling back to the title), trimmed Slack-friendly. */
function slackDoneSummary(task: HiveTask): string {
  const body = (task.result ?? task.description ?? '').trim();
  const head = `:white_check_mark: *${task.title}*`;
  const text = body ? `${head}\n\n${body}` : head;
  return text.length > 2800 ? `${text.slice(0, 2799)}…` : text;
}

/** One observation pass over the kanban. Posts a summary for any Slack-origin
 *  task that has newly reached 'done'. Best-effort and self-guarding — it must
 *  never throw into the timer, and the bot token never leaves this function. */
async function pollSlackDoneTasks(): Promise<void> {
  if (slackDonePolling) return;
  const botToken = readConfig().slackBotToken;
  if (!botToken) return; // can't post without the token — nothing to do
  let tasks: HiveTask[];
  try {
    const ledger = hive.tasks() as { tasks?: HiveTask[] };
    tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  } catch { return; } // unreadable/missing tasks.json → skip this tick

  const notified = slackDoneNotified ?? (slackDoneNotified = loadSlackDoneNotified());

  // First tick seeds the baseline (ids already done) and posts nothing — so we
  // only ever fire on a transition observed live this session.
  if (slackDoneBaseline === null) {
    slackDoneBaseline = new Set(tasks.filter((t) => t.status === 'done').map((t) => t.id));
    return;
  }
  const baseline = slackDoneBaseline;

  slackDonePolling = true;
  try {
    for (const t of tasks) {
      if (t.status !== 'done') continue;
      if (baseline.has(t.id) || notified.has(t.id)) continue; // already handled
      const slack = t.slack;
      if (!slack || !slack.channel || !slack.thread_ts) continue; // non-Slack-origin → leave alone
      // FALLBACK-ONLY: if the agent already posted a DIRECT reply into this thread
      // (loopback /reply), the human has its substantive answer — don't double-post.
      if (directlyRepliedThreads.has(slack.thread_ts)) { notified.add(t.id); persistSlackDoneNotified(notified); continue; }
      // Never post a bare `:white_check_mark: *title*` with no substance: if the card
      // carries neither a result nor a description, there is nothing meaningful to
      // deliver — skip it (still under the FALLBACK contract).
      if (!(t.result ?? t.description ?? '').trim()) { notified.add(t.id); persistSlackDoneNotified(notified); continue; }
      const res = await postSlackReply({
        botToken, channel: slack.channel, thread_ts: slack.thread_ts, text: slackDoneSummary(t)
      });
      if (res.ok) {
        notified.add(t.id);
        persistSlackDoneNotified(notified); // mark-on-success → exactly one delivered reply
        recordSlackPost(slack.channel, slack.thread_ts, slackDoneSummary(t));
      } else if (res.error && TERMINAL_SLACK_ERRORS.has(res.error)) {
        // A permanent config/auth error (e.g. the bot token lacks `chat:write`)
        // will NEVER succeed — record the id so we stop hammering every tick, and
        // log the reason once. Never log the token or message body.
        notified.add(t.id);
        persistSlackDoneNotified(notified);
        console.error('[slack] done-summary post for task', t.id,
          '— giving up (terminal error:', res.error + '). Fix the Slack bot scope/permissions; later tasks post once resolved.');
      } else {
        // Transient (network / rate-limit / unknown) → leave unmarked so a later
        // tick retries. Log the id + error only; never the token or message body.
        console.error('[slack] done-summary post failed for task', t.id, '-', res.error, '(will retry)');
      }
    }
  } finally {
    slackDonePolling = false;
  }
}

/** Begin watching the kanban for Slack-origin done-transitions (idempotent). */
function startSlackDoneObserver(): void {
  if (slackDoneTimer) return;
  slackDoneNotified = loadSlackDoneNotified();
  slackDoneBaseline = null; // re-seed on the first tick of this session
  slackDoneTimer = setInterval(() => { void pollSlackDoneTasks(); }, 5000);
}

/** Stop watching the kanban. Safe to call when not running. */
function stopSlackDoneObserver(): void {
  if (slackDoneTimer) { clearInterval(slackDoneTimer); slackDoneTimer = null; }
  slackDoneBaseline = null;
}

/** t-588s (Kelly/god on 222892c: fail closed must be VISIBLE): held Slack messages that could not be
 *  written to the trigger history. They were never delivered and are not listed, so the UI shows them
 *  from here (slack:status). Ids only, never the body; the last 20; reset on restart. */
const slackHeldLost: { channel: string; ts: string; at: number }[] = [];

/** t-588s: the ONE hand-off of a Slack message to the renderer's dispatch path
 *  (useHive's slack:incomingMessage listener → god's queue), for a live message and an
 *  Approved held one alike. `text` is what god works from; the autonomy preamble is
 *  built per message with THIS thread's reply command. false = no window took it. */
function emitSlackMessage(m: SlackInboundForLedger): boolean {
  const wc = liveWebContents();
  if (!wc) return false;
  const ipcMsg: { text: string; channel: string; ts: string; thread_ts: string; autonomyPreamble: string; files?: SlackInboundForLedger['files'] } = {
    text: m.text, channel: m.channel, ts: m.ts, thread_ts: m.thread_ts,
    autonomyPreamble: buildAutonomousRequestProtocol(m.channel, m.thread_ts, slackReplyScriptPath())
  };
  if (m.files && m.files.length > 0) ipcMsg.files = m.files;
  try { wc.send('slack:incomingMessage', ipcMsg); return true; }
  catch { return false; /* window torn down */ }
}

/** t-588s: a post that REACHED a Slack thread, as an outbound ledger row paired with its
 *  request by thread_ts. Called only on ok: true, so a failed post never reads as sent. */
function recordSlackPost(channel: string, thread_ts: string, text: string): void {
  recordSlackOutbound({ channel, thread_ts, text }, { append: appendTriggerHistory, redact: redactSecrets });
  notifyTriggerHistoryUpdated();
}

/** Build a SlackWebhookServer from the current config and start it, replacing
 *  any running instance, and return the start result (incl. the public tunnel
 *  URL the user pastes into Slack). No-op + error result when the integration is
 *  disabled or the signing secret is unset. */
async function startSlackServer(): Promise<{ ok: boolean; url?: string; error?: string }> {
  const cfg = readConfig();
  if (!cfg.slackEnabled || !cfg.slackSigningSecret) {
    return { ok: false, error: 'slack disabled or missing signing secret' };
  }
  slackServer?.stop();
  slackServer = new SlackWebhookServer({
    port: cfg.slackPort && cfg.slackPort > 0 ? cfg.slackPort : 3847,
    signingSecret: cfg.slackSigningSecret,
    channelId: cfg.slackChannelId,
    // Fires from the HTTP server's event loop (not the IPC thread); route through
    // liveWebContents() so a message arriving during window teardown can't throw.
    // Downloads any file attachments (bot token stays in main; local paths go to IPC).
    onMessage: async (m) => {
      const localFiles = await downloadSlackFiles(
        m._rawFiles ?? [],
        readConfig().slackBotToken
      );
      // `text` stays the user's RAW Slack text → drives the readable kanban card
      // title. `autonomyPreamble` is the authoritative policy block the renderer
      // prepends ONLY to god's working instruction (his PTY prompt), keeping the
      // card title human-facing-clean. Built PER MESSAGE so the AUTONOMOUS REQUEST
      // PROTOCOL carries THIS request's concrete channel, thread_ts, and the
      // resolved helper path — god hands the worker an exact reply command.
      // Server-side so it applies to every session.
      // t-588s: every accepted message is a ledger row; slackMode (default allow-all)
      // decides whether it goes to god now or waits, held, for the operator's Approve.
      const inbound: SlackInboundForLedger = { text: m.text, channel: m.channel, ts: m.ts, thread_ts: m.thread_ts };
      if (m.user) inbound.user = m.user;
      if (localFiles.length > 0) inbound.files = localFiles;
      const { entry, dispatch } = recordSlackInbound(inbound, slackModeOf(readConfig().slackMode), { append: appendTriggerHistoryChecked, redact: redactSecrets });
      if (!entry && !dispatch) {
        // t-588s (Kelly's nit b; god: fail closed + loud): held but not recorded, so it exists nowhere.
        // Strict promised nothing reaches the hive unapproved, so it is NOT sent on: say so (ids only, never the body).
        console.error('[slack] a held message could not be written to the trigger history and was NOT delivered: channel', m.channel, 'ts', m.ts);
        slackHeldLost.push({ channel: m.channel, ts: m.ts, at: Date.now() });
        if (slackHeldLost.length > 20) slackHeldLost.shift();
      }
      notifyTriggerHistoryUpdated();
      if (dispatch) emitSlackMessage(inbound);
    }
  });
  const res = await slackServer.start();
  // ok:false means we never bound the port → drop the instance. ok:true with no
  // url just means the tunnel is unavailable; the local handler is still live.
  if (!res.ok) { slackServer = null; return res; }
  if (res.url) lastSlackUrl = res.url;
  // Bring up the loopback reply endpoint (token-gated, never tunneled) and drop
  // the discovery file for the bundled helper. Best-effort: reply path being
  // unavailable must not sink ingestion.
  await startSlackReplyServer();
  // Begin watching the kanban for Slack-origin tasks that reach 'done', to post
  // their one summary reply in-thread. OUTBOUND-only; never touches ingestion.
  startSlackDoneObserver();
  analytics.trackFeature('slack_trigger');
  return res;
}

/** Start the loopback reply endpoint and write its `{ port, token }` to userData
 *  so `md-slack-reply.cjs` can reach it. The bot token is read lazily from config
 *  at reply time and never written to this file. */
async function startSlackReplyServer(): Promise<void> {
  slackReplyServer?.stop();
  const token = randomBytes(24).toString('hex');
  slackReplyServer = new SlackReplyServer({
    token,
    getBotToken: () => readConfig().slackBotToken,
    // An agent posted a DIRECT substantive reply into this thread → record it so the
    // done-summary poller skips it (the poller is a fallback, not a duplicator).
    onReplied: (thread_ts, post) => {
      directlyRepliedThreads.add(thread_ts);
      if (post) recordSlackPost(post.channel, thread_ts, post.text); // t-588s: the agent's reply, in the ledger
    }
  });
  const r = await slackReplyServer.start();
  if (!r.ok || r.port === undefined) {
    console.error('[slack] reply endpoint failed to start:', r.error);
    slackReplyServer = null;
    return;
  }
  try {
    writeFileSync(slackReplyConfigPath(), JSON.stringify({ port: r.port, token }), { mode: 0o600 });
  } catch (e) {
    console.error('[slack] could not write reply config:', e);
  }
}

/** Stop and forget the Slack server (+ reply endpoint). Best-effort; safe to call
 *  when not running. The last tunnel URL is retained so Settings keeps showing it. */
function stopSlackServer(): void {
  try { slackServer?.stop(); } catch (e) { console.error('[slack] stop failed:', e); }
  slackServer = null;
  try { slackReplyServer?.stop(); } catch (e) { console.error('[slack] reply stop failed:', e); }
  slackReplyServer = null;
  stopSlackDoneObserver();
  try { if (existsSync(slackReplyConfigPath())) unlinkSync(slackReplyConfigPath()); } catch { /* noop */ }
}

// ─── Generic inbound webhook + status API (multi-endpoint) ───────────────────
/** The running generic-webhook server, or null when disabled/stopped. A PUBLIC
 *  (tunnel-forwarded) surface — secret-gated, unlike the loopback /reply. ONE
 *  server and ONE tunnel serve EVERY configured endpoint; the id in the request
 *  path picks which. Adding a webhook therefore costs no port and no tunnel, and
 *  never disturbs a caller already pointed at another endpoint's URL. */
let webhookServer: WebhookServer | null = null;
/** Last public tunnel URL handed out — retained so Settings can re-show the
 *  endpoint after a reopen (the tunnel rotates it per restart). */
let lastWebhookUrl: string | undefined;

/** Local port the shared server binds to. The port is a property of the SERVER,
 *  not of any one trigger — `webhookPort` stays the (legacy) override. */
const WEBHOOK_DEFAULT_PORT = 3849;

/** The endpoints the operator has switched on. A disabled webhook is not merely
 *  rejected at the door — it is never handed to the server, so its id does not
 *  exist on the wire and its secret is not in memory on the request path. */
function enabledWebhookEndpoints(): WebhookTrigger[] {
  return (readConfig().webhookTriggers ?? []).filter((t) => t.enabled && !!t.secret);
}

/** SHA-256 hex of a capability token. The raw token is returned to the caller
 *  exactly once (the POST response) and never persisted; only this digest lands
 *  on the kanban card, so a GET can match without the raw token ever resting. */
function hashWebhookToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** tokenHash → id of the `pending` history entry it belongs to.
 *
 *  A message the mode gate held has NO kanban card (the card is what approval
 *  creates), so this map is the only way its caller's GET can be answered — and
 *  answered HONESTLY, as "awaiting-approval" rather than a lie about queued work.
 *  It stores the token's DIGEST, never the token, exactly like the card stamp,
 *  and it is mirrored into the durable kv store so a restart doesn't 404 every
 *  caller that is still politely waiting on the operator. */
let heldWebhookTokens: Map<string, string> | null = null;
const HELD_TOKENS_KV_KEY = 'triggers.webhook.heldTokens';

function heldTokens(): Map<string, string> {
  if (heldWebhookTokens) return heldWebhookTokens;
  let stored: Record<string, string> | undefined;
  try { stored = persist.getKv<Record<string, string>>(HELD_TOKENS_KV_KEY); }
  catch { stored = undefined; }
  const entries = stored && typeof stored === 'object' ? Object.entries(stored) : [];
  heldWebhookTokens = new Map(entries.filter((e): e is [string, string] => typeof e[1] === 'string'));
  return heldWebhookTokens;
}

function persistHeldTokens(): void {
  try { persist.setKv(HELD_TOKENS_KV_KEY, Object.fromEntries(heldTokens())); }
  catch (e) { console.error('[webhook] could not persist held-token map:', e); }
}

/** Drop mappings whose history entry has aged out of the (capped) ledger — the
 *  operator can no longer decide them, so their tokens are dead weight. */
function pruneHeldTokens(): void {
  const map = heldTokens();
  if (map.size === 0) return;
  const live = new Set(listTriggerHistory().map((e) => e.id));
  let changed = false;
  for (const [hash, entryId] of [...map]) {
    if (!live.has(entryId)) { map.delete(hash); changed = true; }
  }
  if (changed) persistHeldTokens();
}

/** The token digest a held history entry was accepted under, if we still have it. */
function heldTokenHashFor(entryId: string): string | undefined {
  for (const [hash, id] of heldTokens()) if (id === entryId) return hash;
  return undefined;
}

/** Tell the Triggers tab its ledger moved, so history live-refreshes instead of
 *  waiting for the operator to re-open the tab. */
function notifyTriggerHistoryUpdated(): void {
  try { liveWebContents()?.send('triggerHistory:updated'); } catch { /* window gone */ }
}

/**
 * Create the stamped kanban card for an inbound message and route it to god.
 *
 * Split out of `handleWebhookMessage` because the APPROVAL path takes exactly
 * this route later — an operator saying yes must produce the same card and the
 * same god request an auto-allowed message would have, or the two paths drift
 * and "approved" quietly means something weaker than "allowed".
 *
 * Returns false only when the card — the thing the caller polls — could not be
 * written. The god routing is best-effort: the card already exists and is
 * pollable even if the send hiccups.
 */
function dispatchWebhookWork(arg: {
  taskId: string;
  title: string;
  message: string;
  /** Stamped onto the card so a GET can match the caller's token. */
  tokenHash?: string;
  /** 'webhook' | 'org' — only for the subject line and the god-facing note. */
  origin: 'webhook' | 'org';
}): boolean {
  try {
    const card: HiveTask = {
      id: arg.taskId,
      title: arg.title,
      description: arg.message,
      status: 'todo',
      dependsOn: [],
      priority: 1,
      createdAt: new Date().toISOString(),
      ...(arg.tokenHash ? { webhook: { tokenHash: arg.tokenHash } } : {})
    };
    // addTask appends against the latest on-disk ledger and is idempotent by task
    // id, so a concurrent card writer (Slack, god, voice, another webhook) can't
    // have its card lost to our stale whole-ledger overwrite. (writeTasks(...existing)
    // recreated exactly that race.) A fresh taskId never collides, so this always adds.
    hive.addTask(card);
  } catch (e) {
    console.error('[webhook] could not create task card:', e instanceof Error ? e.message : e);
    return false;
  }
  // Body carries ONLY the sender's message + the card id (so whoever finishes it
  // updates that card's status/result for the caller's GET) — never the secret,
  // never the raw token.
  try {
    hive.send({
      to: 'god',
      act: 'request',
      subject: `[${arg.origin}] ${arg.title}`,
      body: `${arg.message}\n\n(Inbound via the generic ${arg.origin} API, tracked as kanban card ${arg.taskId}. When this work is finished, set that card's status to 'done' and fill its 'result' so the caller's status check reflects the outcome.)`,
      requires_reply: false
    }, 'webhook');
  } catch (e) {
    console.error('[webhook] could not route to god:', e instanceof Error ? e.message : e);
  }
  return true;
}

/**
 * A verified POST, run through the endpoint's TriggerMode.
 *
 * `isAutoAllowed(mode, kind)` is the whole gate. When it says yes this behaves
 * exactly as the single-endpoint server always did — card, god request, capability
 * token. When it says no NOTHING reaches the hive: the message is written to the
 * ledger as `pending` and sits there until the operator decides, and the caller
 * is handed its token plus a 202 so it can watch the hold rather than believe
 * work started.
 *
 * Either way an `inbound` history row is recorded. The secret never reaches here
 * (the server hands over `{id,name}` only) and no credential is ever written to
 * the ledger.
 */
function handleWebhookMessage(msg: WebhookInbound, endpoint: WebhookEndpointRef): WebhookDispatch | null {
  // 192-bit unguessable token, returned once; only its hash is stored.
  const token = randomBytes(24).toString('hex');
  const tokenHash = hashWebhookToken(token);
  const full = msg.title ?? msg.message;
  const title = full.length > 80 ? `${full.slice(0, 79)}…` : full;

  const trigger = (readConfig().webhookTriggers ?? []).find((t) => t.id === endpoint.id);
  // An endpoint that vanished between the request and this lookup falls back to
  // the STRICTEST mode, never the most permissive one.
  const mode: TriggerMode = trigger?.mode ?? DEFAULT_TRIGGER_MODE;
  // The caller's own declaration wins; `classifyInboundKind` is the conservative
  // guess for callers that don't declare (it leans 'directive' on purpose).
  const kind: InboundKind = msg.kind ?? classifyInboundKind(msg.message);
  const peer = msg.from?.trim() || endpoint.name || endpoint.id;
  // Minted here, not derived from the task id, because a HELD message has no task
  // id yet and must still be pairable with the reply it eventually earns.
  const correlationId = randomBytes(8).toString('hex');

  const base = {
    source: 'webhook' as const,
    sourceId: endpoint.id,
    sourceName: endpoint.name,
    direction: 'inbound' as const,
    peer,
    title,
    body: msg.message,
    kind,
    correlationId
  };

  if (!isAutoAllowed(mode, kind)) {
    // t-588s (Kelly on 507e86a): a held message whose row did not reach disk exists nowhere, and its
    // token would later resolve to 'unknown'. Answer the caller's error instead (null, the same path as a
    // failed dispatch), so the sender retries; heldTokens never points at a row that does not exist.
    const entry = appendTriggerHistoryChecked({ ...base, decision: 'pending' });
    if (!entry) return null;
    heldTokens().set(tokenHash, entry.id);
    persistHeldTokens();
    notifyTriggerHistoryUpdated();
    return { token, pending: true };
  }

  const taskId = `webhook-${randomBytes(8).toString('hex')}`;
  if (!dispatchWebhookWork({ taskId, title, message: msg.message, tokenHash, origin: 'webhook' })) return null;
  appendTriggerHistory({ ...base, decision: 'auto-allowed', taskId });
  notifyTriggerHistoryUpdated();
  return { token, taskId, pending: false };
}

/** Resolve a capability token to its task's public status — scoped to the ONE
 *  card (or the ONE held message) whose stored hash matches; never lists or leaks
 *  any other task. Returns null for any non-match (the server answers 404 either
 *  way, so a probe can't tell "unknown" from "malformed"). */
function lookupWebhookStatus(token: string): WebhookTaskStatus | null {
  const hash = hashWebhookToken(token);

  // Held messages first — they have no card, and the O(1) hit keeps the common
  // "still waiting" poll off the task scan entirely.
  const heldEntryId = heldTokens().get(hash);
  if (heldEntryId) {
    const entry = listTriggerHistory().find((e) => e.id === heldEntryId);
    if (!entry) { heldTokens().delete(hash); persistHeldTokens(); return null; }
    if (entry.decision === 'pending') {
      return { status: 'awaiting-approval', title: entry.title ?? '' };
    }
    if (entry.decision === 'rejected') {
      return { status: 'rejected', title: entry.title ?? '' };
    }
    // Approved: the release stamped this hash onto a real card, so fall through.
  }

  const wanted = Buffer.from(hash);
  let tasks: HiveTask[];
  try {
    const ledger = hive.tasks() as { tasks?: HiveTask[] };
    tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  } catch { return null; }
  for (const t of tasks) {
    const h = t.webhook?.tokenHash;
    if (!h) continue;
    const have = Buffer.from(h);
    // Both are fixed-length sha-256 hex; compare in constant time defensively.
    if (have.length === wanted.length && timingSafeEqual(have, wanted)) {
      return { status: t.status, title: t.title, result: t.result };
    }
  }
  return null;
}

// ─── Webhook done-observer (the OUTBOUND half of the trigger ledger) ─────────
// Mirrors `pollSlackDoneTasks`: watch the kanban for webhook-origin cards that
// reach 'done' and write the reply side of the conversation, tagged with the
// inbound row's correlationId so the UI can pair request ↔ response.
//
// Unlike the Slack poller there is no "baseline" of already-done ids: the LEDGER
// is the record of what we've already paired, so a card that finished while the
// app was closed still gets its outbound row on the next boot, and re-seeding
// from the ledger makes a duplicate impossible.
let webhookDoneTimer: ReturnType<typeof setInterval> | null = null;
let webhookOutboundRecorded: Set<string> | null = null;

function seedWebhookOutbound(): Set<string> {
  const seen = new Set<string>();
  try {
    for (const e of listTriggerHistory()) {
      if (e.direction === 'outbound' && e.taskId) seen.add(e.taskId);
    }
  } catch { /* unreadable ledger → treat as empty; appends are still deduped by taskId */ }
  return seen;
}

function pollWebhookDoneTasks(): void {
  let tasks: HiveTask[];
  try {
    const ledger = hive.tasks() as { tasks?: HiveTask[] };
    tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  } catch { return; } // unreadable/missing tasks.json → skip this tick
  const done = tasks.filter((t) =>
    t.status === 'done' && (t.webhook != null || t.id.startsWith('webhook-')));
  if (done.length === 0) return;
  const recorded = webhookOutboundRecorded ?? (webhookOutboundRecorded = seedWebhookOutbound());
  const fresh = done.filter((t) => !recorded.has(t.id));
  if (fresh.length === 0) return;

  const history = listTriggerHistory();
  let wrote = false;
  for (const t of fresh) {
    const inbound = history.find((e) => e.direction === 'inbound' && e.taskId === t.id);
    // No inbound row = a card from before the ledger existed. Nothing to pair it
    // with, so mark it handled rather than writing a half of a conversation.
    if (!inbound) { recorded.add(t.id); continue; }
    appendTriggerHistory({
      source: inbound.source,
      sourceId: inbound.sourceId,
      sourceName: inbound.sourceName,
      direction: 'outbound',
      peer: inbound.peer,
      title: t.title,
      body: (t.result ?? '').trim() || '(finished with no result recorded)',
      kind: inbound.kind,
      correlationId: inbound.correlationId,
      taskId: t.id
    });
    recorded.add(t.id);
    wrote = true;
  }
  if (wrote) notifyTriggerHistoryUpdated();
}

/** Begin watching the kanban for webhook-origin done-transitions (idempotent). */
function startWebhookDoneObserver(): void {
  if (webhookDoneTimer) return;
  webhookOutboundRecorded = seedWebhookOutbound();
  webhookDoneTimer = setInterval(() => {
    try { pollWebhookDoneTasks(); } catch (e) { console.error('[webhook] done-observer:', e); }
  }, 5000);
}

/** Stop watching the kanban. Safe to call when not running. */
function stopWebhookDoneObserver(): void {
  if (webhookDoneTimer) { clearInterval(webhookDoneTimer); webhookDoneTimer = null; }
  webhookOutboundRecorded = null;
}

/** Build the shared WebhookServer from the enabled endpoints and start it. A
 *  server that is already up is RE-POINTED rather than restarted (see
 *  `reconcileWebhookServer`): restarting would mint a fresh tunnel URL and break
 *  every other endpoint's caller. The public tunnel is opened only here — never
 *  on a default; a webhook reaches the wire only once the operator enables it. */
async function startWebhookServer(): Promise<{ ok: boolean; url?: string; error?: string }> {
  const endpoints = enabledWebhookEndpoints();
  if (endpoints.length === 0) return { ok: false, error: 'no enabled webhook endpoints' };
  if (webhookServer) {
    webhookServer.setEndpoints(endpoints);
    return { ok: true, url: webhookServer.publicUrl() ?? lastWebhookUrl };
  }
  pruneHeldTokens();
  const cfg = readConfig();
  const server = new WebhookServer({
    port: cfg.webhookPort && cfg.webhookPort > 0 ? cfg.webhookPort : WEBHOOK_DEFAULT_PORT,
    endpoints,
    onMessage: handleWebhookMessage,
    lookupStatus: lookupWebhookStatus
  });
  webhookServer = server;
  const res = await server.start();
  // ok:false covers BOTH "never bound the port" (fatal → drop the instance) and
  // "bound fine, tunnel unavailable" (the security boundary is live and must stay
  // reachable/stoppable — dropping it there would leak an unstoppable listener).
  if (!res.ok && !server.listening()) { webhookServer = null; return res; }
  analytics.trackFeature('webhook_trigger');
  if (res.url) lastWebhookUrl = res.url;
  startWebhookDoneObserver();
  return res;
}

/** Bring the running server in line with config after any webhook mutation.
 *  Live endpoint swap when it's up, start when the enabled set becomes non-empty,
 *  stop when it empties. Never restarts a healthy server. */
function reconcileWebhookServer(): void {
  // t-771 (Ryan H1): the order — authorization withdrawn before any teardown — is a
  // security rule, so it lives in webhookReconcile.ts where a test can drive it.
  reconcileWebhooks({
    endpoints: enabledWebhookEndpoints,
    server: () => webhookServer,
    stop: stopWebhookServer,
    start: () => {
      void startWebhookServer().then((r) => {
        if (!r.ok) console.error('[webhook] start failed:', r.error);
        else console.log('[webhook] listening', r.url ? `(tunnel: ${r.url})` : '(no tunnel)');
      });
    }
  });
}

/** Per-endpoint public URLs for the settings surface's copy button. Empty string
 *  when no tunnel has ever come up — the UI shows the endpoint, just not a URL
 *  it could hand out yet. */
function webhookEndpointUrls(): { id: string; url: string }[] {
  const base = (webhookServer?.publicUrl() ?? lastWebhookUrl ?? '').replace(/\/+$/, '');
  return (readConfig().webhookTriggers ?? []).map((t) => ({
    id: t.id,
    url: base ? `${base}/${encodeURIComponent(t.id)}` : ''
  }));
}

/** Stop the webhook server. Safe when not running; the last tunnel URL is retained
 *  so Settings keeps showing it. NOT best-effort since t-771: a socket that would
 *  not close is reported, not forgotten. */
function stopWebhookServer(): void {
  // t-771: a stop that failed is NOT a stop. `stopServing` hands back the handle to
  // keep — null once the socket really closed, the same handle when it did not — so
  // nothing reports success over a server that may still be listening. Callers that
  // legitimately do not care (quit, changeHome) already wrap this in try/catch.
  const { handle, error } = stopServing(webhookServer, (s) => { s.stop(); });
  webhookServer = handle;
  if (error) {
    console.error('[webhook] stop failed:', error);
    throw error;
  }
  // The done-observer deliberately OUTLIVES the server (it is a ledger concern,
  // not a transport one) — it is torn down with the process/hive, not here.
}

/** The persisted main-window geometry (kv key `window.bounds`). */
interface WindowBounds { x?: number; y?: number; width: number; height: number }

/** Validate restored bounds, and drop a position that no longer lands on any connected display (monitor
 *  unplugged) so the window can't open off-screen. Returns null for unusable input. t-2010: the size is NOT
 *  forced up to a fixed minimum here any more; createWindow fits it to the display it opens on
 *  (windowGeometry.ts), because a fixed 1280x800 was taller than a 1366x768 screen. */
function clampBounds(b: unknown): WindowBounds | null {
  if (!b || typeof b !== 'object') return null;
  const r = b as Partial<WindowBounds>;
  if (typeof r.width !== 'number' || typeof r.height !== 'number') return null;
  if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 0 || r.height <= 0) return null;
  const width = Math.round(r.width);
  const height = Math.round(r.height);
  if (typeof r.x !== 'number' || typeof r.y !== 'number') return { width, height };
  const x = Math.round(r.x), y = Math.round(r.y);
  // Keep the position only if the window rect overlaps some display's work area.
  const onScreen = screen.getAllDisplays().some((d) => {
    const wa = d.workArea;
    return x < wa.x + wa.width && x + width > wa.x && y < wa.y + wa.height && y + height > wa.y;
  });
  return onScreen ? { x, y, width, height } : { width, height };
}

/** Minimal trailing-edge debounce for the move/resize flood. */
function debounce(fn: () => void, ms: number): () => void {
  let t: NodeJS.Timeout | null = null;
  return () => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
}

/** Cascade a new floor off the focused window so it doesn't stack exactly on
 *  top, clamped on-screen (clampBounds drops an off-display position). */
function floorCascade(): WindowBounds | null {
  const base = (mainWindow && !mainWindow.isDestroyed())
    ? mainWindow
    : [...allWindows].find((w) => !w.isDestroyed());
  if (!base) return null;
  const b = base.getBounds();
  const OFFSET = 36;
  return clampBounds({ x: b.x + OFFSET, y: b.y + OFFSET, width: b.width, height: b.height });
}

// ─── Shareable hires: munderdifflin:// deep link + file import ──────────────
// A hire manifest NEVER auto-spawns: it is validated, then handed to the
// renderer, which pre-fills the Add-Agent modal for human review. See
// src/shared/hire.ts for the spec + security model.

/** Manifests that arrived before the renderer was ready to receive them.
 *  The renderer PULLS these via hire:drainPending once its subscription is
 *  mounted — main never pushes blind, so a fast-loading packaged renderer
 *  can't lose a deep link to a startup race. */
const pendingHires: HireManifest[] = [];
let rendererReadyForHires = false;

function deliverHire(manifest: HireManifest): void {
  if (rendererReadyForHires && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('hire:import', manifest);
  } else {
    pendingHires.push(manifest);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  }
}

async function handleHireLink(link: string): Promise<void> {
  const src = parseHireDeepLink(link);
  if (!src) { console.warn('[hire] ignoring malformed deep link'); return; }
  const res = await fetchHireManifest(src);
  if (!res.ok) {
    console.error('[hire] deep link rejected:', res.error);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('hire:error', { error: res.error });
    }
    return;
  }
  deliverHire(res.manifest);
  analytics.trackFeature('hire_install');
}

// Register the protocol. In dev (electron .) Windows needs the explicit
// exe+args form or the registration points at electron.exe with no entry.
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('munderdifflin', process.execPath, [resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient('munderdifflin');
}

// Deep links on Windows/Linux arrive as the argv of a SECOND process — take the
// single-instance lock and forward them to the running instance. (macOS gets
// the 'open-url' event instead.) The lock also rules out two harnesses fighting
// over the same hive, which was previously possible but never useful.
//
// t-2131 (0.4.679): a leftover or hung copy holding the lock used to make every new start quit SILENTLY (no window,
// no log), which reads as "the app does not open" on Windows. Now the losing start says so and, on Windows, offers to
// close the other copy and relaunch. The dialog runs from whenReady (dialogs need a ready app) and ends in app.exit;
// the app's own whenReady handler returns at once in the losing process (`if (!gotInstanceLock) return;`).
// Jim B1: a second click on a HEALTHY copy also lands here. So the dialog waits SINGLE_INSTANCE_DIALOG_DELAY_MS (the
// healthy copy's own window surfaces first, via second-instance), 'Salir' is the default, and the text says the kill
// takes the agents with it.
// Jim's review (t-2131): only OUR copies are closed (same executable path, same Windows session; never this process,
// never one of its own children, and no /T so a tree that holds this process is not taken down); the relaunch happens
// at most ONCE (SINGLE_INSTANCE_RELAUNCHED_FLAG): a relaunched start that still loses the lock says so and quits.
const SINGLE_INSTANCE_RELAUNCHED_FLAG = '--mspc-relaunched';
const SINGLE_INSTANCE_DIALOG_DELAY_MS = 3_000;
function otherCopiesOfThisApp(): number[] {
  const ps = [
    '$self = [int]$env:MSPC_SELF_PID; $exe = $env:MSPC_SELF_EXE;',
    '$sid = (Get-Process -Id $self).SessionId;',
    'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $exe) -and',
    '($_.ProcessId -ne $self) -and ($_.ParentProcessId -ne $self) -and ($_.SessionId -eq $sid) } |',
    'ForEach-Object { $_.ProcessId }'
  ].join(' ');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
    env: { ...process.env, MSPC_SELF_PID: String(process.pid), MSPC_SELF_EXE: process.execPath }
  });
  return out.split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
}
const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) {
  allowQuit = true;
  if (process.platform === 'win32') {
    void app.whenReady().then(() => setTimeout(() => {
      const es = app.getLocale().toLowerCase().startsWith('es');
      if (process.argv.includes(SINGLE_INSTANCE_RELAUNCHED_FLAG)) {
        dialog.showMessageBoxSync({
          type: 'error',
          title: 'Michael Scott Paper Company',
          message: es
            ? 'No se pudo cerrar la otra copia. Reiniciá Windows y volvé a abrir.'
            : 'The other copy could not be closed. Restart Windows and open the app again.',
          buttons: es ? ['Salir'] : ['Quit'],
          noLink: true
        });
        app.exit(0);
        return;
      }
      const choice = dialog.showMessageBoxSync({
        type: 'warning',
        title: 'Michael Scott Paper Company',
        message: es
          ? 'Ya hay otra copia de Michael Scott Paper Company abierta. Si su ventana no apareció, puede estar colgada. «Cerrarla y abrir esta» también corta a sus agentes.'
          : 'Another copy of Michael Scott Paper Company is already open. If its window did not appear, it may be hung. "Close it and open this one" also stops its agents.',
        buttons: es ? ['Cerrarla y abrir esta', 'Salir'] : ['Close it and open this one', 'Quit'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      });
      if (choice === 0) {
        let others: number[] = [];
        try { others = otherCopiesOfThisApp(); } catch { /* no PowerShell/CIM: nothing is killed, the relaunch reports it */ }
        for (const pid of others) {
          try {
            execFileSync('taskkill', ['/F', '/FI', `USERNAME eq ${userInfo().username}`, '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
          } catch { /* already gone, or not ours to kill */ }
        }
        // Jim P2: in the PORTABLE build process.execPath is the inner exe in the wrapper's temp folder, which the wrapper
        // deletes once that process exits: relaunch the wrapper itself (electron-builder sets PORTABLE_EXECUTABLE_FILE).
        app.relaunch({
          execPath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
          args: [...process.argv.slice(1).filter((a) => a !== SINGLE_INSTANCE_RELAUNCHED_FLAG), SINGLE_INSTANCE_RELAUNCHED_FLAG]
        });
      }
      app.exit(0);
    }, SINGLE_INSTANCE_DIALOG_DELAY_MS));
  } else {
    app.quit();
  }
} else {
  app.on('second-instance', (_evt, argv) => {
    if ((!mainWindow || mainWindow.isDestroyed()) && !allowQuit) {
      // t-2131: the running copy has no window left (closed, or never created): a second start must show one, not
      // vanish into a process the person cannot see. Not while it is shutting down (allowQuit).
      createWindow();
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    const link = argv.find((a) => a.startsWith('munderdifflin://'));
    if (link) void handleHireLink(link);
  });
}

app.on('open-url', (evt, url) => {
  evt.preventDefault();
  void handleHireLink(url);
});

// IPC: the renderer signals readiness and PULLS anything queued (deep links
// that arrived before the window/subscription existed, incl. cold starts).
ipcMain.handle('hire:drainPending', () => {
  rendererReadyForHires = true;
  const out = pendingHires.splice(0, pendingHires.length);
  return out;
});

// IPC: "import hires…" file picker in the Add-Agent modal. Every selected file
// is validated independently; valid neighbours survive an invalid manifest.
ipcMain.handle('hire:openFile', async () => {
  const res = await dialog.showOpenDialog({
    title: mainT('mainUi.importHireTitle'),
    filters: [{ name: mainT('mainUi.hireManifestFilter'), extensions: ['json'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (res.canceled || res.filePaths.length === 0) {
    return { ok: false, manifests: [], errors: [], error: 'cancelled' };
  }
  const batch = readHireManifestFiles(res.filePaths);
  return {
    ok: batch.manifests.length > 0,
    ...batch,
    error: batch.manifests.length === 0 ? 'no valid hire manifests selected' : undefined
  };
});

/**
 * Create a window. The PRIMARY window (no opts) restores saved geometry, uses
 * the default session, runs the hive, and keeps the existing app-quit warning.
 * A FLOOR window (`{ floor: true }`) gets its own persistent session partition
 * — isolating its renderer state (agents/queues/selection) from every other
 * window — cascades its position, and on close stops only its OWN terminals
 * while the app keeps running.
 */
function createWindow(opts: { floor?: boolean } = {}): BrowserWindow {
  const isFloor = opts.floor === true;

  // Primary restores saved geometry; floors cascade off the focused window.
  let saved: WindowBounds | null = null;
  if (!isFloor) { try { saved = clampBounds(persist.getKv('window.bounds')); } catch { saved = null; } }
  const cascade = isFloor ? floorCascade() : null;
  const geom = cascade ?? saved;
  // t-2010: limits and size from the work area of the display the window opens on (the one its saved rect
  // lands on, else the primary), so a small screen gets a window that fits and can still be resized.
  const display = geom && geom.x !== undefined && geom.y !== undefined
    ? screen.getDisplayMatching({ x: geom.x, y: geom.y, width: geom.width, height: geom.height })
    : screen.getPrimaryDisplay();
  const fit = windowGeometryFor(geom, display.workArea);

  const win = new BrowserWindow({
    width: fit.size.width,
    height: fit.size.height,
    ...(fit.pos ? { x: fit.pos.x, y: fit.pos.y } : {}),
    minWidth: fit.min.width,
    minHeight: fit.min.height,
    // t-2085 (#4): the hive's folder, always visible. The incident's human spent sixteen hours in
    // front of a window that said only "Munder Difflin" — nothing on screen said WHICH hive it was
    // showing, so an empty board read as "my team is gone" rather than "this is the wrong hive".
    title: hiveWindowTitle(isFloor),
    backgroundColor: '#FFF8E7',
    titleBarStyle: 'hiddenInset',
    // t-539 (Nicolás): no native menu bar (File/Edit/View/Window) on Linux/Windows. autoHideMenuBar stays false so
    // Alt cannot bring it back; the bar itself is hidden right after construction, and the MENU is kept.
    autoHideMenuBar: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Keep Chromium's OS renderer sandbox active; privileged work stays behind
      // the narrow contextBridge/IPC surface owned by the main process.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // The renderer runs the hive's heartbeat loops (inbox nudge, message
      // flush, telemetry polls). Chromium throttles timers in occluded windows
      // — incl. behind the LOCK SCREEN — which silently stalls the hive while
      // the user is away. Don't.
      backgroundThrottling: false,
      // Each floor gets its OWN persistent session partition → isolated
      // localStorage so floors never share or stomp each other's office state.
      // The primary keeps the DEFAULT session so existing persisted state loads.
      ...(isFloor ? { partition: `persist:floor-${++floorSeq}` } : {})
    }
  });

  // t-539: hide the bar, keep the menu. Menu.setApplicationMenu(null) or removeMenu() would also drop every
  // accelerator it carries (reload, devtools, zoom, New Floor). macOS has a global menu and no per-window bar.
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);

  // Capture the webContents once: after 'closed' the window is gone, but this
  // reference stays valid as the per-PTY ownership key.
  const wc = win.webContents;

  allWindows.add(win);
  // Global timer events follow the user — the most-recently-focused window is
  // primary. The primary is also seeded synchronously so boot events route now.
  win.on('focus', () => { mainWindow = win; });
  if (!isFloor) mainWindow = win;

  // Permission gate for the renderer (our own trusted, local content). The only
  // permission we constrain is microphone capture: it's allowed ONLY while a mic
  // feature is actually live — Free Flow dictation (`freeflowEnabled`) OR a
  // Realtime Michael voice session (`realtimeVoiceEnabled`, flipped on by the
  // session at start() before getUserMedia, off at stop()). With both flags off,
  // there's zero mic access even at the Electron layer. We deliberately do NOT
  // gate on OpenAI-key presence: that key (`apikey:openai`) is shared with the CLI
  // engines, so a CLI-only user must not have the mic gate opened. Every other
  // permission is deny-by-default except what the app uses (t-526 F6, see
  // permissionPolicy.ts: the clipboard write behind the copy buttons).
  const micFeatureLive = (): boolean => {
    const cfg = readConfig();
    return cfg.freeflowEnabled === true || cfg.realtimeVoiceEnabled === true;
  };
  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission === 'media') {
      const mediaTypes = details && 'mediaTypes' in details ? details.mediaTypes : undefined;
      const wantsAudio = !mediaTypes || mediaTypes.includes('audio');
      callback(allowPermissionRequest(permission, micFeatureLive(), wantsAudio));
      return;
    }
    callback(allowPermissionRequest(permission, false, false));
  });
  ses.setPermissionCheckHandler((_wc, permission) => allowPermissionCheck(permission, permission === 'media' && micFeatureLive()));

  // Only the primary persists geometry (kv `window.bounds`); floors cascade
  // fresh each launch. Skip while maximized/minimized so a restore doesn't save
  // the fullscreen rect.
  if (!isFloor) {
    const saveBounds = debounce(() => {
      if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
      try { persist.setKv('window.bounds', win.getBounds()); } catch { /* DB best-effort */ }
    }, 400);
    win.on('resized', saveBounds);
    win.on('moved', saveBounds);
    win.on('close', () => {
      if (win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
      try { persist.setKv('window.bounds', win.getBounds()); } catch { /* DB best-effort */ }
    });
  }


  win.once('ready-to-show', () => win.show());

  // Never opens a window; hands the URL to the OS browser instead.
  //
  // Scheme-checked, because this is now reachable from AUTHOR-CONTROLLED markup:
  // a release drop's iframe has `allow-popups`, so a target="_blank" link in a
  // release body arrives here. http(s) only — an unguarded openExternal will
  // happily launch file://, or a registered custom scheme, on the user's machine.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // t-556a: the renderer's warnings and errors reach this process's stdout (the run
  // log), capped and redacted, so a boot that stalls in the renderer leaves a trace.
  const forwardConsole = createConsoleForwarder((line) => console.log(line));
  win.webContents.on('console-message', (details) => { forwardConsole(details.level, details.message, details.sourceId); });
  // t-526 F3: nothing navigates this window away from the app's own page (a plain
  // <a href> left to its default, a `location =`). External links keep going
  // through the scheme-checked handler above / openExternal; see navigationGuard.ts.
  win.webContents.on('will-navigate', (e, url) => {
    if (!isInAppNavigation(url, win.webContents.getURL())) e.preventDefault();
  });

  // Close interception when live PTYs exist. The red-X destroys the window;
  // intercept it the same way before-quit does so PTY users aren't surprised.
  win.on('close', (e) => {
    if (allowQuit) return;
    if (isFloor) {
      // A floor's close is NOT an app quit — confirm only its OWN terminals,
      // via a self-contained native dialog (no renderer modal). Confirming lets
      // the window close; its PTYs are stopped in the 'closed' handler.
      const owned = ptyManager.countByOwner(wc);
      if (owned > 0) {
        const choice = dialog.showMessageBoxSync(win, {
          type: 'warning',
          buttons: [mainT('mainUi.closeFloorBtn'), mainT('mainUi.cancel')],
          defaultId: 1,
          cancelId: 1,
          message: owned === 1 ? mainT('mainUi.closeFloorOne') : mainT('mainUi.closeFloorMany', { n: owned }),
          detail: mainT('mainUi.closeFloorDetail')
        });
        if (choice === 1) e.preventDefault();
      }
      return;
    }
    // Primary window: existing app-wide quit warning (renderer modal).
    const count = ptyManager.list().length;
    if (count === 0) return;
    e.preventDefault();
    win.focus();
    wc.send('app:closeRequested', { ptyCount: count });
  });

  // The primary is the default PTY sink; floors route purely by per-PTY owner.
  if (!isFloor) ptyManager.attachWebContents(wc);
  // t-570: a PTY records the window that spawned it as its owner and output to a
  // destroyed owner is dropped, so a primary recreated after a loss adopts the
  // agents the old one left behind — their output shows again.
  if (!isFloor) lastAdopted = ptyManager.adoptOrphans(wc);

  // A main-frame reload unmounts the renderer's hire subscription — queue again
  // until the fresh renderer drains. Guard on isMainFrame: a stray sub-frame
  // navigation must NOT flip readiness off (the renderer only drains on mount,
  // so a later deep link would otherwise queue and sit until a full reload).
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame) rendererReadyForHires = false;
  });

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  // t-570: a crashed renderer is reloaded (the window and its agents stay); how
  // this window goes away is remembered for the window-all-closed log.
  let rendererGone: string | null = null;
  let lastCloseEventAt = 0;
  win.on('close', () => { lastCloseEventAt = Date.now(); });
  win.webContents.on('render-process-gone', (_e, details) => {
    rendererGone = details.reason;
    const d = windowGuard.onRendererGone({ allowQuit, reason: details.reason });
    if (d.action === 'reload') {
      exitLog.windowRecovery({ how: 'reload', trigger: d.reason, attempt: d.attempt });
      if (!win.isDestroyed()) win.webContents.reload();
    } else if (d.action === 'ask') {
      exitLog.windowRecovery({ how: 'ask', trigger: `renderer-${details.reason}`, attempt: d.attempt });
      askAfterRepeatedWindowLoss(win);
    }
  });
  win.on('unresponsive', () => exitLog.windowEvent('unresponsive', isFloor ? 'floor' : 'primary'));
  win.on('responsive', () => exitLog.windowEvent('responsive', isFloor ? 'floor' : 'primary'));
  win.on('closed', () => {
    // The primary's agents stop routing to this dead window; a recreated primary
    // adopts them (floors' own agents are stopped by the handler below instead).
    if (!isFloor) ptyManager.releaseOwner(wc);
    const how = rendererGone ? `renderer-gone:${rendererGone}`
      : Date.now() - lastCloseEventAt < 5_000 ? 'close-event' : 'destroyed-without-close';
    lastWindowLoss = `${isFloor ? 'floor' : 'primary'}:${how}`;
  });

  win.on('closed', () => {
    allWindows.delete(win);
    // A closed floor must not leave its terminals running headless. (Natural
    // onExit teardown — archive + worktree cleanup — still runs per PTY.)
    if (isFloor) { try { ptyManager.killByOwner(wc); } catch { /* best-effort */ } }
    if (mainWindow === win) {
      mainWindow = null;
      for (const w of allWindows) { if (!w.isDestroyed()) { mainWindow = w; break; } }
    }
    syncKeepAwake();
  });

  return win;
}

/** Open a new floor window — gated by the multiWindow flag. Returns the window,
 *  or null when the feature is off (the entry points are hidden in that case,
 *  but the IPC stays defensive). */
function openFloor(): BrowserWindow | null {
  if (!readConfig().multiWindow) return null;
  return createWindow({ floor: true });
}

/** Build + install the application menu. Only called when multiWindow is on, so
 *  flag-off keeps Electron's default menu (zero behavior change). Uses standard
 *  role-based items so copy/paste/quit/etc. work per-platform, and adds the
 *  "New Floor" item (Cmd/Ctrl+Shift+N). */
function installAppMenu(): void {
  const isMac = process.platform === 'darwin';
  const newFloorItem = {
    label: mainT('mainUi.menuNewFloor'),
    accelerator: 'CmdOrCtrl+Shift+N',
    click: () => { openFloor(); }
  };
  // t-2062 S9 (god's D2): the documented way back to a build before 0.4.677. No accelerator —
  // this is a deliberate, rare action, not something to hit by mistake next to Cmd+Shift+N.
  const leaseRollbackItem = {
    label: mainT('mainUi.menuAstralLeaseRollback'),
    click: () => { void runAstralLeaseRollback().catch((e) => console.error('[scm] lease rollback:', e)); }
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: mainT('mainUi.menuFile'),
      submenu: isMac
        ? [newFloorItem, leaseRollbackItem, { type: 'separator' as const }, { role: 'close' as const }]
        : [newFloorItem, leaseRollbackItem, { type: 'separator' as const }, { role: 'quit' as const }]
    },
    // The Edit menu is spelled out rather than `{ role: 'editMenu' }` for one
    // reason: `registerAccelerator: false` on the clipboard items.
    //
    // A registered accelerator is claimed by the MENU, which then replays the
    // action through `webContents.paste()` — an async hop that runs a beat after
    // the keystroke. Dictation tools (Muesli, Wispr Flow, …) insert text by
    // stashing the clipboard, writing the transcript, sending the paste key, and
    // restoring the old clipboard immediately; the menu's late paste therefore
    // read the RESTORED clipboard and typed the user's previous copy instead of
    // what they had just said. It hit the terminal and the composer alike,
    // because both were downstream of the same replay.
    //
    // With registerAccelerator false the item still shows its shortcut, but the
    // key is left for the focused element to handle inline — xterm's own paste
    // handler and the textarea's native paste event both read the clipboard
    // synchronously, inside the keystroke, before any restore can land.
    {
      label: mainT('mainUi.menuEdit'),
      submenu: [
        { role: 'undo' as const, registerAccelerator: false },
        { role: 'redo' as const, registerAccelerator: false },
        { type: 'separator' as const },
        { role: 'cut' as const, registerAccelerator: false },
        { role: 'copy' as const, registerAccelerator: false },
        { role: 'paste' as const, registerAccelerator: false },
        { role: 'selectAll' as const, registerAccelerator: false }
      ]
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}


// ─── IPC: pty lifecycle ─────────────────────────────────────────────────────
/** Codex stores its rollout transcripts under a PER-AGENT CODEX_HOME
 *  (<hive>/agents/<id>/.codex/sessions/<Y>/<M>/<D>/rollout-*-<sessionId>.jsonl).
 *  A NEWLY added agent gets an empty CODEX_HOME, so `codex resume <sid>` finds
 *  nothing and silently opens a BLANK session — which is exactly what the Add
 *  Agent "resume session" field looked like it was doing. Find the agent whose
 *  CODEX_HOME owns this rollout and RETURN that home so the resumed agent can be
 *  pointed at it (the rollout AND its state_5.sqlite index live there together). */
function findCodexHomeForSession(sessionId: string, siblingsRoot: string): string | null {
  try {
    if (!sessionId || !/^[0-9a-fA-F][0-9a-fA-F-]{15,}$/.test(sessionId)) return null;
    let fallbackHome: string | null = null;
    // Walk each sibling agent's CODEX_HOME (<agent>/.codex) looking for the
    // rollout that owns this session. We RETURN that home rather than copy the
    // rollout out of it: Codex indexes sessions in its state_5.sqlite, so a lone
    // rollout file in a fresh home is invisible to `codex resume`. Pointing the
    // resumed agent at the OWNING home gives it the rollout AND the index.
    let agents: Array<{ name: string; isDirectory(): boolean }>;
    try {
      agents = readdirSync(siblingsRoot, { withFileTypes: true }) as unknown as Array<{ name: string; isDirectory(): boolean }>;
    } catch { return null; }
    for (const a of agents) {
      if (!a.isDirectory()) continue;
      const home = join(siblingsRoot, a.name, '.codex');
      const sessions = join(home, 'sessions');
      if (!existsSync(sessions)) continue;
      const stack = [sessions];
      let hasRollout = false;
      while (stack.length && !hasRollout) {
        const d = stack.pop() as string;
        let ents: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
        try {
          ents = readdirSync(d, { withFileTypes: true }) as unknown as Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
        } catch { continue; }
        for (const e of ents) {
          const pth = join(d, e.name);
          if (e.isDirectory()) stack.push(pth);
          else if (e.isFile() && e.name.endsWith('.jsonl') && e.name.includes(sessionId)) { hasRollout = true; break; }
        }
      }
      if (!hasRollout) continue;
      // Prefer the home whose Codex state DB actually INDEXES this session — a
      // fresh/seeded home may carry only a stray rollout copy (no index), which
      // `codex resume` can't open. Match the id as raw bytes in state_5.sqlite
      // (+ its WAL). Homes with the rollout but no index are a last-resort fallback.
      const idBuf = Buffer.from(sessionId);
      let indexed = false;
      for (const db of ['state_5.sqlite', 'state_5.sqlite-wal']) {
        try { if (readFileSync(join(home, db)).includes(idBuf)) { indexed = true; break; } } catch { /* no db */ }
      }
      if (indexed) return home;
      if (!fallbackHome) fallbackHome = home;
    }
    return fallbackHome;
  } catch (e) {
    console.error('[resume] findCodexHomeForSession failed:', e);
    return null;
  }
}

/** Spawn options shared by the `pty:spawn` IPC handler and the god-triggered
 *  ephemeral-worker watcher. */
type AgentSpawnOptions = SpawnOptions & { hive?: AgentMeta; isolate?: boolean; resume?: boolean; requireResume?: boolean; resumeSessionId?: string; provider?: AgentProvider; noAutoInstall?: boolean;
  /** The agent's account (Claude profile id, t-480; Codex account name, t-676).
   *  null = explicitly the default account; omitted = what the hive registry
   *  recorded for this agent, else the default. */
  account?: string | null };

/** Map a `ptyManager.spawn` failure string to the closed `agent_spawn_failed.reason`
 *  enum (analytics.ts). The two known strings come from PtyManager.spawn; anything
 *  else is a generic `spawn_error`. The raw message never leaves the machine — only
 *  the enum value does, per TELEMETRY.md. */
function spawnFailReason(error?: string): SpawnFailReason {
  if (error?.startsWith('cwd does not exist')) return 'cwd_missing';
  if (error?.includes('already exists')) return 'already_running';
  return 'spawn_error';
}

ipcMain.handle('pty:spawn', async (evt, opts: AgentSpawnOptions) => {
  if (!opts || typeof opts.id !== 'string' || typeof opts.cwd !== 'string' || typeof opts.command !== 'string') {
    return { ok: false, error: 'invalid SpawnOptions' };
  }
  // Record the spawning window as the PTY's owner so its output routes ONLY back
  // to that floor, then run the shared spawn core.
  const owner = BrowserWindow.fromWebContents(evt.sender)?.webContents ?? null;
  return spawnAgentCore(opts, owner);
});

/** Core agent-spawn logic — provider inference, the missing-CLI installer
 *  short-circuit, git-worktree isolation, hive provisioning, model/resume flags,
 *  and the final PTY spawn. Extracted VERBATIM from the `pty:spawn` IPC handler so
 *  it can ALSO be invoked by the god-triggered ephemeral-worker watcher (which has
 *  no renderer `evt`). `owner` is the window that should receive this PTY's output
 *  (null → the primary window). Behavior-identical to the prior inline handler. */
async function spawnAgentCore(opts: AgentSpawnOptions, owner: Electron.WebContents | null): Promise<{ ok: boolean; error?: string; cwd?: string; worktreePath?: string; resumeNotFound?: boolean; resumed?: boolean; seedPrompt?: string; account?: string; accountWarning?: string; normalizedCommand?: string; legacyAccountUnregistered?: boolean }> {
  // ── cwd INGESTION — expand `~` exactly once, here ───────────────────────────
  // This is the single door every agent spawn comes through (`pty:spawn` IPC and
  // the god-triggered ephemeral-worker watcher), so it is where a user-typed
  // `~/dev/foo` becomes an absolute path. Only a shell expands `~`; Node treats it
  // as a literal dir, so without this every downstream existsSync/statSync fails
  // with `cwd does not exist`. Expanding BEFORE hive provisioning is what makes the
  // registry store an ABSOLUTE cwd (and `cwdValid: true`). The resolved value is
  // returned to the caller so the renderer records the same absolute path.
  opts.cwd = expandTilde(opts.cwd);
  if (opts.hive) opts.hive = { ...opts.hive, cwd: expandTilde(opts.hive.cwd) };
  // ── t-562j: REFUSE a hive-registered spawn unless this instance HOLDS the
  // hive lock ────────────────────────────────────────────────────────────────
  // spawnAgentCore is the single door EVERY agent spawn comes through (see the
  // cwd-ingestion comment above) — `pty:spawn` IPC (manual hires AND
  // useRestoreTeam's automatic boot restore) and the realtime/voice god
  // auto-spawn action (registerRealtimeActionIpc's spawnAgent). None of those
  // callers check the hive lock themselves. Downstream, `if (opts.hive &&
  // hive.enabled())` only gates HIVE PROVISIONING (registry/inbox/identity) —
  // hive.enabled() is deliberately true across a lock refusal (so the
  // HivePicker's "Try again" retry still works; see its own doc comment) — so
  // that check alone let a refused lock spawn a real, hive-blind PTY anyway:
  // a live agent process invisible to the lock but fully counted by
  // ptyManager.list() (keep-awake, ptys=N at teardown). Gate the ACTUAL spawn
  // here instead, at the one choke point every caller shares.
  //
  // Gated on `holdsLock()`, NOT `lockGate().ok`, on Kelly's review (t-562j,
  // kelly-t-562j-kevin-v): `lockGate()` is `_lockRefused ?? {ok:true}` — it
  // reads {ok:true} for BOTH "the lock is genuinely held" and "acquireLock was
  // never called, or threw, so _lockRefused was never set" (e.g. onboarding's
  // `try { bootstrapHiveServices() } catch (e) { console.error(...) }`,
  // config:update). That second case fails OPEN: a hive that was never
  // actually acquired would still pass `lockGate().ok`. `holdsLock()` only
  // ever answers "did acquireLock succeed and set `_lockHeldPid`" — true
  // possession, not the absence of a recorded refusal — so it fails CLOSED in
  // both cases (an explicit refusal and a never-attempted/threw acquire).
  // `hive.enabled()` keeps a no-home configuration exempt (nothing to hold a
  // lock against, same condition as the provisioning branch below) — without
  // it, EVERY spawn would refuse whenever no harnessHome is configured, since
  // holdsLock() is permanently false there too.
  if (opts.hive && hive.enabled() && !hive.holdsLock()) {
    const lockGate = hive.lockGate();
    return {
      ok: false,
      error: lockGate.ok
        ? 'refusing spawn: hive lock was never acquired — this app instance does not own the hive.'
        : `refusing spawn: hive lock is refused (${lockGate.reason}) — this app instance does not own the hive.`
    };
  }
  // Which CLI is this? Explicit wins; else inferred from the binary
  // (claude/codex/grok/agy). Non-Claude providers skip every Claude-only spawn step
  // below. Persist the resolved provider onto opts (+ hive meta) so the registry
  // record and downstream provider-aware steps agree on one value.
  // ── UNKNOWN ENGINE ID → refuse here, with a reason ──────────────────────────
  // A safer preset default protects but does not inform: nothing would ever tell
  // anyone the registry names an engine this build no longer has. No code path
  // produces an unknown id (inferAgentProvider always returns a union member),
  // so if one arrives it came off DISK — an old registry.json, a migration, or a
  // hand-edited file. Refuse in the shape the worker path already uses
  // ("refusing spawn: …", index.ts, spawn-request validation) instead of
  // silently running SOMETHING and hoping it is right.
  const rawProvider: unknown = opts.provider ?? opts.hive?.provider;
  if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '' && !isAgentProvider(rawProvider)) {
    return {
      ok: false,
      error: `refusing spawn: engine "${String(rawProvider)}" is not one this build knows. `
        + 'Its record (registry.json or the app config) names an id that no longer exists — '
        + "pick the agent's engine again in the Command Center, or re-hire it."
    };
  }
  const provider = inferAgentProvider(opts.command, opts.provider ?? opts.hive?.provider);
  const claudeProvider = isClaudeProvider(provider);
  opts.provider = provider;
  if (opts.hive) opts.hive = { ...opts.hive, provider };
  // Claude account (t-480, design t-478). Resolved HERE, before anything reads the
  // command or writes the registry: a claude-alt command whose dir is a registered
  // profile is rewritten to plain `claude` (args byte for byte) and the account
  // moves to CLAUDE_CONFIG_DIR, applied as the LAST env write below. With no
  // profiles, no default and no account this is a no-op — today's spawn exactly.
  const requestedAccount = opts.account === null ? undefined
    : (opts.account ?? opts.hive?.account ?? hive.registeredAccount(opts.hive?.id));
  const claudeAccount = claudeProvider
    ? resolveClaudeAccount(readConfig(), { account: requestedAccount, command: opts.command }, legacyClaudeAltDir())
    : null;
  if (claudeAccount) {
    opts.command = claudeAccount.command;
    // The registry records the account in USE — except after a fallback, where it
    // keeps the one asked for, so the warning repeats on every spawn until someone
    // fixes the assignment instead of quietly becoming the new truth.
    // t-2116 (F3, Jim's review): an EXPLICIT "default" choice records the ACCOUNT_DEFAULT
    // sentinel, not `profile?.id` (undefined for it, identical to "never named an account").
    // Without this, the registry forgot the choice was ever explicit, and the NEXT spawn
    // (useHive.ts seeds god's account from the registry; any agent's restore-on-restart does
    // the same) read back `undefined`, fell through to fallback() again, and reverted —
    // the human's exact complaint, surviving even after F1/F2.
    if (opts.hive) opts.hive = { ...opts.hive, account: claudeAccount.warning ? requestedAccount : (claudeAccount.explicitDefault ? ACCOUNT_DEFAULT : claudeAccount.profile?.id) };
    if (claudeAccount.warning) {
      console.warn(`[account] ${opts.hive?.id ?? opts.id}: ${claudeAccount.warning}`);
      if (opts.hive?.id) hive.appendLog({ kind: 'account-fallback', agentId: opts.hive.id, requested: requestedAccount ?? null, warning: claudeAccount.warning });
    }
  }
  // Codex account (t-676). No env rewrite and no command change: the account only
  // moves the auth.json LINK the isolated CODEX_HOME gets (installCodexHooks, via
  // codexAuthLinkPlan), and a fallback there is loud, never silent. So all that
  // happens HERE is recording what was asked for — same registry rule as Claude,
  // including keeping the requested name through a fallback so the warning repeats.
  else if (provider === 'codex' && opts.hive) {
    opts.hive = { ...opts.hive, account: requestedAccount };
  }
  // Activation-funnel entry (v0.4.6): every spawn REQUEST, so (attempted − spawned)
  // measures the fallout the whole rebuild exists to see. Gated on !noAutoInstall so
  // the missing-CLI relaunch (the only re-entry, index.ts install-exit handler) does
  // NOT double-count a single user attempt — it is the SAME attempt continuing.
  if (!opts.noAutoInstall) analytics.track('agent_spawn_attempted', { provider });
  // ── Missing engine CLI → run its installer visibly (pre-spawn) ───────────────
  // If the agent's engine binary (claude/codex/…) isn't installed, spawning it
  // just dies with "— process exited (code 1) —" and the user has no idea why.
  // Detect the absent binary BEFORE spawning and, in this SAME terminal, print a
  // banner + RUN the provider's install command so the user can watch it (and
  // complete any interactive sign-in). On a CLEAN install exit the PTY-exit handler
  // auto restart-and-continues — it re-runs THIS spawn (with noAutoInstall) so the
  // freshly-installed CLI launches in the SAME pty/window, no user click. STRICTLY
  // pre-spawn: a non-zero exit from a CLI that DID start never reaches here, so there
  // is no install loop; and the relaunch's noAutoInstall guarantees the installer
  // can't fire twice. Providers with no known installer get a manual hint only (and
  // are NOT armed for relaunch) — nothing arbitrary is ever auto-run. We short-circuit
  // BEFORE worktree/hive/Claude-flag setup: ptyToAgent + worktreePaths stay unset for
  // this id, so when the install PTY exits teardownPty is a harmless no-op (the agent
  // isn't archived and no worktree is torn down) before the relaunch takes over.
  {
    const bin = opts.command.trim().split(/\s+/)[0] || opts.command;
    // An EMPTY command used to skip this whole block — and this block is the only
    // thing that explains a missing engine. So the one value that guarantees the
    // spawn fails was also the one that disarmed the diagnosis: the terminal
    // opened, the process died, and the banner this code exists to print never
    // ran. Refuse it here instead, with the reason.
    if (!bin) {
      return {
        ok: false,
        error: 'refusing spawn: this agent has no engine command. '
          + "Set its engine in the Command Center (or the app's default command in Settings) and try again."
      };
    }
    // The installer commands are `npm install -g …`. Probing npm costs a
    // synchronous `node --version` on the main thread (5 s cap), so it is computed
    // LAZILY and memoized (Kelly N1, t-2016 v2): a spawn whose CLI is present — the
    // common case, and every agent of a team restore — must not pay it. Both
    // consumers live inside the missing-CLI condition, where the probe is due.
    // An npm whose Node is BELOW the floor counts as unavailable: founder rule
    // (2026-08-07) is "their Node newer than ours → leave it alone; absent or
    // older → install the latest stable for them".
    let npmAvailableMemo: boolean | null = null;
    const npmAvailable = (): boolean => {
      if (npmAvailableMemo === null) {
        npmAvailableMemo =
          ptyManager.isCommandAvailable('npm') &&
          nodeIsUsable(detectNodeVersion(ptyManager.commandPath('node')));
      }
      return npmAvailableMemo;
    };
    // t-2029: computed once — a Windows CLI that resolved to a broken npm shim (the
    // extensionless POSIX file is there, but no matching .cmd/.exe is) is NOT a
    // missing CLI: something IS installed, just not something CreateProcess can run.
    // Like t-611's commandBlockedAt, it must exclude BOTH the missing-CLI card below
    // and the auto-install path — re-running the installer would just reproduce the
    // EBUSY that left the shim half-written in the first place.
    const brokenShim = ptyManager.commandBrokenShim(bin);
    // ── t-2016 PREFLIGHT: say WHAT is missing, in the UI, before anything spawns ──
    // Whatever the auto-install flow below decides, the floor must say up front
    // that the engine CLI is missing — which CLI, how to install it (per OS; claude
    // carries the npm 11 --allow-scripts flag), and how to log in. Two paths used
    // to leave the user staring at a dead floor: the 'manual' installer rung (a
    // hint printed into a terminal tab that may never be opened — Steady Monitor
    // BUG 1) and the noAutoInstall relaunch after a failed install (spawn → die →
    // failed-start, silently). A degraded card covers both; the t-611 blocked-
    // binary case is excluded (that CLI IS installed; spawn shows the chmod fix),
    // and a spawn that gets past the preflight clears the card.
    // Gated on opts.hive?.id (Kelly N3): the clear runs under the same condition,
    // and every current caller passes hive — a hive-less spawn would otherwise
    // leave a never-cleared card keyed by the PTY id.
    if (opts.hive?.id && !ptyManager.isCommandAvailable(bin) && !ptyManager.commandBlockedAt(bin) && !brokenShim) {
      try {
        const agentId = opts.hive?.id ?? opts.id;
        const name = hive.registry().agents[agentId]?.name ?? agentId;
        const plan = planMissingCliMessage({ bin, provider, platform: process.platform, nodeUsable: npmAvailable() });
        hive.markDegraded({ agentId, name, reason: 'engine-cli-missing', message: missingCliCard(mainT, plan) });
      } catch (e) { console.error('[hive] markDegraded (engine-cli-missing) failed:', e); }
    }
    // t-2029: the broken-shim case gets its own card — "close every claude, reinstall"
    // — never the missing-CLI one, and never the auto-install path (see above).
    if (opts.hive?.id && brokenShim) {
      try {
        const agentId = opts.hive?.id ?? opts.id;
        const name = hive.registry().agents[agentId]?.name ?? agentId;
        const plan = planBrokenShimMessage({ bin, provider, platform: process.platform, shimPath: brokenShim.path, halfUpdate: brokenShim.halfUpdate });
        hive.markDegraded({ agentId, name, reason: 'engine-cli-broken', message: brokenShimCard(mainT, plan) });
      } catch (e) { console.error('[hive] markDegraded (engine-cli-broken) failed:', e); }
    }
    // angela (t-2029 review, F1): there is no useful PTY to spawn here — the resolved
    // shim is a POSIX script CreateProcess can never run, so falling through would just
    // reproduce t-2028's cmd.exe "not recognized as a command" a moment later. Worse,
    // that failed-start would then markDegraded('failed-start'), and since degraded
    // notices are ONE SLOT PER AGENT, it would silently OVERWRITE the engine-cli-broken
    // card above with the old generic hover-only one. Stop here instead — same shape
    // as the manual-installer rung below (report, then return, nothing spawned). Not
    // gated on opts.hive?.id: a hive-less spawn attempt is just as doomed as a hive one.
    if (brokenShim) {
      analytics.track('agent_spawn_failed', { provider, reason: 'cli_broken_shim' });
      syncKeepAwake();
      return { ok: false, error: `engine CLI "${bin}" resolved to a broken shim: ${brokenShim.path}` };
    }
    // t-611: a present-but-NOT-executable engine is installed already; spawn shows the chmod fix.
    if (!opts.noAutoInstall && !ptyManager.isCommandAvailable(bin) && !ptyManager.commandBlockedAt(bin) && !brokenShim) {
      // Only reach the network when we actually need to (npm missing/too old);
      // resolveNodeInstaller is timeout-bounded and returns null offline, which
      // simply drops the ladder to the native/manual rung.
      const nodeInstaller = npmAvailable() ? null : await resolveNodeInstaller();
      const rung = chooseInstallRung(installInfoForProvider(provider), npmAvailable(), nodeInstaller);
      // t-2017 (b): a second miss for an engine whose installer already ran this session gets the
      // manual banner (the command + "restart MSPC") and downloads nothing.
      const alreadyRan = installsThisSession.hasRun(provider);
      const res = ptyManager.spawn(
        {
          id: opts.id,
          cwd: opts.cwd,
          command: bin,
          cols: opts.cols,
          rows: opts.rows,
          shellScript: buildMissingCliScript(bin, provider, npmAvailable(), process.platform, nodeInstaller, alreadyRan)
        },
        owner
      );
      // Arm auto restart-and-continue: when this installer PTY exits cleanly, the
      // exit handler re-runs the spawn so the just-installed CLI launches in place
      // (no user click). Only when an installer actually RAN (a provider with no
      // bundled installer just prints a manual hint and exits 0 — relaunching there
      // would spawn the still-missing binary and die) and the PTY actually started.
      // …keyed on the RUNG, not on `installCommand`: the manual rung prints a hint
      // and exits 0, and relaunching there would just respawn the still-missing
      // binary and die with the bare "process exited (code 1)" this whole path exists
      // to replace.
      if (res.ok && rung.command && !alreadyRan) {
        installsThisSession.markRun(provider); // t-2017 (b)
        pendingInstallRelaunch.set(opts.id, { opts, owner, bin, rung: rung.kind });
        // The auto-installer PTY is running; agent_install_finished on its exit says
        // whether it actually produced an agent (rung is non-manual here by construction).
        analytics.track('agent_install_started', { provider, rung: rung.kind });
      } else if (res.ok) {
        // Manual rung: the PTY only printed a hint (no installer to run, no relaunch
        // armed), so no agent will start. This is the Mode 2 case that used to send
        // NOTHING — an absent engine with no unattended install path.
        analytics.track('agent_spawn_failed', { provider, reason: 'cli_missing' });
      } else {
        // The install PTY itself failed to spawn (cwd gone, id clash, throw).
        analytics.track('agent_spawn_failed', { provider, reason: spawnFailReason(res.error) });
      }
      syncKeepAwake();
      return res;
    }
  }
  // Isolation: when requested and the cwd is a real repo, give this agent its own
  // workspace (a git worktree on an `agent/<id>` branch, or an ASTRAL-managed one
  // — t-2036: select()+allocateWorkspace, never git.ts directly) so it can't
  // clobber other agents' (or the user's) working tree.
  // NOTE (tracked, not yet hardened): the restore flow passes isolate:false and
  // re-enters the existing worktree by cwd, so it never reaches here. But a stale
  // `isolate:true` recipe spawned against an already-existing worktree path would
  // make allocateWorkspace below conflict (path/branch exists) and fall back to the
  // base cwd — reuse-existing-worktree handling here is the follow-up.
  if (opts.isolate === true) {
    const origCwd = opts.cwd;
    const agentId = opts.hive?.id ?? opts.id;
    const mode = readConfig().sourceControl?.mode ?? 'git';
    const repoHere = await isRepo(origCwd);
    // t-2042 (Kelly's N7, t-2036 follow-up): this used to be a single condition,
    // `opts.isolate === true && await isRepo(opts.cwd)`, so a non-repo cwd skipped
    // the whole block — mode:'astral' spawned on the shared cwd exactly like
    // 'git'/'auto' always have, the one case W1's fail-closed guard below never
    // saw. 'astral' means "never a shared cwd", full stop, so it has to reach that
    // SAME guard even when there's no repo at all. 'git'/'auto' + non-repo is
    // UNCHANGED: still skip entirely, no try/catch entered, no log line — the
    // same silent, intentional no-op as before (isolation simply isn't attempted
    // outside a repo for those modes).
    if (repoHere || mode === 'astral') {
      try {
        if (!repoHere) {
          throw new ScmNoRepoCwd('cwd is not a git repository (ASTRAL requires one to manage workspaces)');
        }
        // Renderer-supplied (validated only as a string). Slugified so a crafted id
        // can't inject path separators; the git backend re-checks containment itself
        // (safeJoin against its own worktreesRoot) — defends against a bare '..'
        // that this slugify leaves intact.
        const seg = agentId.replace(/[^A-Za-z0-9._-]/g, '-');
        const { opts: selectOpts, setFallback } = scmSelectOptions(mode, origCwd);
        const { backend, fallback } = await selectBackend(mode, origCwd, selectOpts);
        setFallback(fallback);
        if (fallback) console.warn(`[scm] ${agentId}: 'auto' fell back to git — ${fallback}`);
        // t-2056: once per process, before this process's first mutating ASTRAL
        // call — ASTRAL decides for itself (ifCrashed) whether a full recovery
        // is actually needed; best-effort, never blocks or fails the spawn
        // (see astralCrashRecovery.ts).
        await maybeRecoverAstralAfterCrash(backend, origCwd, selectOpts.astralStoreDir ?? '', selectOpts.log);
        // t-2062 S9: and the schema migration, explicitly, at the same moment — before this
        // process's first MUTATING call, which is what would otherwise migrate the store as a
        // side effect with its report going nowhere. Once per store per process.
        await maybeMigrateAstralStore(backend, selectOpts.astralStoreDir ?? '', selectOpts.log ?? (() => {}));
        const ws = await backend.allocateWorkspace(
          { repoPath: origCwd, isolate: true, slug: seg },
          { opId: randomUUID(), agentId, actor: 'system' }
        );
        opts.cwd = ws.path;
        worktreePaths.set(opts.id, ws.path);
        scmWorkspaces.set(opts.id, { backend, workspace: ws, mode, fallback });
      } catch (e) {
        // t-2036 (god's W1, from angela's review): 'git'/'auto' keep the pre-existing
        // best-effort posture — a failure here falls back to the shared cwd rather
        // than blocking the spawn. 'astral' fails the SPAWN closed instead, with an
        // actionable card naming what's missing and how to fix it — never a bare,
        // unexplained "spawn failed".
        // t-2062 S9: the ORIGINAL justification for that asymmetry was "'astral' was
        // asked for EXPLICITLY (not a default)". From 0.4.677 that is no longer true
        // and the comment is not kept as if it were. The behaviour is unchanged on a
        // new justification — god's decision A: failing open would put the floor on
        // Git while reporting success, which IS the Git-default 677 the human ruled
        // out, and would hide what the 677 performance gate exists to measure. What
        // changed is the BLAST RADIUS, not the posture: a machine where ASTRAL cannot
        // load now fails every spawn, so the floor also says it ONCE at startup
        // (astralDefaultPreflight) instead of only per agent.
        if (mode === 'astral') {
          const reason = e instanceof Error ? e.message : String(e);
          if (opts.hive?.id) {
            try {
              const name = hive.registry().agents[agentId]?.name ?? agentId;
              hive.markDegraded({
                agentId, name, reason: 'scm-astral-unavailable',
                message: scmAstralUnavailableCard(mainT, { agentId: name, reason, ...(e instanceof ScmNoRepoCwd ? { cause: 'no-repo' } : {}) })
              });
            } catch (markErr) { console.error('[hive] markDegraded (scm-astral-unavailable) failed:', markErr); }
          }
          analytics.track('agent_spawn_failed', { provider, reason: 'scm_astral_unavailable' });
          syncKeepAwake();
          return { ok: false, error: `ASTRAL backend requested but unavailable: ${reason}` };
        }
        console.error('[worktree] isolation failed:', e);
      }
    }
  }
  // Proxy-tier CLIs (qwen/crush) route their LLM traffic through a loopback sidecar
  // whose UPSTREAM is read from the preset's bridge.baseUrlEnv inside hive.ensureAgent.
  // For the local-LLM path, feed the user's configured base URL as that upstream so the
  // proxy forwards to their endpoint (Ollama/LM Studio/vLLM). Passed to ensureAgent as
  // an option, read fresh on every spawn. It used to be written into the main
  // process.env and never deleted, so clearing the field in Settings kept the old
  // endpoint until restart — and every later spawn inherited it (t-461).
  // (Crush's baseUrlEnv is an inert sentinel used ONLY as this upstream source; its
  // real routing is the per-agent CRUSH_GLOBAL_CONFIG base_url.)
  let proxyUpstream: string | undefined;
  if (opts.hive && (provider === 'crush' || provider === 'qwen')) {
    const bridge = providerPreset(provider).bridge;
    const baseUrl = readConfig().providerBaseUrls?.[provider];
    if (bridge && bridge.kind === 'proxy' && baseUrl) proxyUpstream = baseUrl;
  }
  // If the agent carries hive metadata, provision its workspace and add
  // provider-specific spawn injection. Non-Claude providers get shared AGENT_*
  // env only; Claude Code also gets prompt/settings hook args.
  // Protocol seed that must be TYPED into a bare TUI after boot (Crush —
  // seedDelivery:'type-into-tui') rather than passed on argv. Surfaced in the spawn
  // result so the renderer types it through the per-pty write-chain. (ondev-b)
  let seedPrompt: string | undefined;
  if (opts.hive && hive.enabled()) {
    try {
      const inj = await hive.ensureAgent(
        { ...opts.hive, cwd: opts.cwd, provider },
        {
          semanticMemory: memory.active(),
          knowledgeGraph: knowledge.active(),
          // Bake the ABSOLUTE KG CLI path into the agent's prompt. The prompt used
          // to spell it `$KG_CLI`, which is POSIX-only: under cmd.exe/PowerShell it
          // expands to nothing, so every knowledge-graph instruction was dead on a
          // Windows floor. Empty when the KG is off (the line isn't emitted then).
          kgCliPath: knowledge.env().KG_CLI,
          theme: readConfig().terminalTheme ?? 'light',
          // W3 — default-MCP consent state + the bundled skills source dir.
          mcpDefaults: readConfig().mcpDefaults,
          skillsDir: skillsResourceDir(),
          // t-762 B3: which of those folders are third-party, and which the user turned on.
          vendoredSkillsDir: skillVendorResourceDir(),
          vendoredSkills: vendoredSkillsIndex(),
          skillConsent: readConfig().skillDefaults,
          // The shared palace is mutated by the agent's own `mempalace` calls, so
          // the OS sandbox must let it through (empty when memory is off).
          extraWritableDirs: [memory.env().MEMPALACE_PALACE_PATH].filter((p): p is string => !!p),
          ...spawnPlan(provider, claudeProvider, claudeAccount), // t-583 S2
          proxyUpstream
        }
      );
      opts.args = [...(opts.args ?? []), ...inj.args];
      seedPrompt = inj.seedPrompt;
      // A degraded spawn (proxy bridge never bound, Kimi hooks not installed) is told
      // to the user the same way breaker escalations are: a native toast, gated on the
      // notifications setting. The hive also logged it and sent hive:degraded, which the
      // floor keeps as a badge on the agent's card (t-392c), notifications on or off.
      if (inj.degraded) breakerToast(mainT('mainUi.degradedTitle'), inj.degraded);
      // Point the agent's mempalace CLI at the shared palace + the `kg` CLI at the
      // enterprise knowledge store (both no-ops / empty when their flags are off).
      opts.env = { ...(opts.env ?? {}), ...inj.env, ...memory.env(), ...knowledge.env() };
    } catch (e) {
      // Hive provisioning is best-effort; never block a spawn on it.
      console.error('[hive] ensureAgent failed:', e);
    }
  }
  // Long-run guardrails + tiering (Lane A #6.4/#6.6). All additive to the args
  // already assembled (incl. the hive injection); an explicit choice always wins.
  // Set when an explicit Add Agent "resume session" id couldn't be located and we
  // silently fell back to a fresh session — returned so the dialog can surface it.
  let resumeNotFound = false;
  // Set when `--resume` was actually attached (explicit id or restore-on-restart),
  // so the renderer can skip re-orienting a god/assistant that resumed its thread.
  let didResume = false;
  // Claude-only — these are Claude Code flags; other CLIs carry their own flags
  // in the command string the renderer already built.
  if (opts.hive && claudeProvider) {
    const cfg = readConfig();
    // Permission posture (D9): only a GUI hire (Add Agent) builds its command
    // through buildSpawnCommand, which bakes autoMode's bypass flag into the
    // command STRING before this function ever sees it. A main-only spawn (the
    // ephemeral-worker watcher, a voice hire) skips that step entirely, so it
    // previously reached here with neither the flag nor any equivalent — every
    // other Claude spawn path got the user's autoMode posture and this one
    // didn't. argsWithAutoModeFlag is idempotent (a GUI spawn's args already has
    // the flag, so this is a no-op for it) and is the SAME check spawnAgentCore
    // already applies for opencode/crush et al a few lines below via
    // HIVE_AUTO_APPROVE — one global toggle, one posture, every spawn path.
    // Confirmed live: a worker spawned without this flag deadlocked — a
    // cross-session message to it came back "held for the recipient user's
    // approval" with no surface for anyone to ever grant that approval.
    // t-565: a hand-typed auto flag next to one the CLI cannot combine it with (Kimi: -p/--prompt +
    // --auto) is dropped too, or the CLI exits at spawn; say so in the log.
    const stripped = stripExcludedAutoMode(provider, argsWithAutoModeFlag(opts.args ?? [], cfg.autoMode, provider));
    if (stripped.dropped.length) {
      console.warn(`[spawn] ${provider} ${opts.id}: dropped ${stripped.dropped.join(' ')} (it cannot be combined with -p/--prompt; the CLI would exit at start)`);
      try { hive.appendLog({ kind: 'auto-flag-dropped', ptyId: opts.id, provider, dropped: stripped.dropped }); } catch { /* best-effort */ }
    }
    const args = stripped.args;
    // Model precedence: an explicit per-agent --model (from the renderer) wins;
    // else the user's global defaultModel; else the role-based default tier. The
    // GOD is special-cased: it has its own engine config (godProvider/godModel), so
    // modelForRole resolves it and that wins over the worker-oriented defaultModel.
    if (!args.includes('--model')) {
      const m = opts.hive.isGod
        ? modelForRole(opts.hive, cfg)
        : cfg.defaultModel ?? modelForRole(opts.hive, cfg);
      if (m) args.push('--model', m);
    }
    // Name the Remote Control session after the agent (Michael, Jim, Dev1…) so it
    // is identifiable in claude.ai / the mobile app. Otherwise Claude defaults the
    // prefix to the machine hostname (e.g. "vyapaks-macbook-pro-…"), which is
    // opaque when several agents run at once — especially with remoteControlAtStartup
    // on, where RC auto-enables for every session. Slugify the friendly name into a
    // single safe token; Claude still appends its own random suffix for uniqueness.
    if (!args.includes('--remote-control-session-name-prefix')) {
      const label = (opts.hive.name || opts.hive.id || '')
        .trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
      if (label) args.push('--remote-control-session-name-prefix', label);
    }
    // Coarse runaway cap.
    if (typeof cfg.maxTurns === 'number' && cfg.maxTurns > 0 && !args.includes('--max-turns')) {
      args.push('--max-turns', String(cfg.maxTurns));
    }
    // Resume: an explicit session id (Add Agent "resume session" field, #2) wins,
    // else this agent's last recorded session (#1 restore-on-restart / #6.6a).
    // Seed the transcript into the target cwd's Claude project dir first — Claude
    // keys sessions by cwd, so a session started elsewhere is invisible until its
    // `.jsonl` is copied across. Only attach `--resume` if the transcript is
    // actually present (already or after the copy); otherwise fall back to a fresh
    // session rather than launching a `--resume` against a missing id.
    const explicitSid = typeof opts.resumeSessionId === 'string' ? opts.resumeSessionId.trim() : '';
    const sid = explicitSid || (opts.resume === true ? hive.lastSession(opts.hive.id) : undefined);
    // t-835: look for the transcript under the config dir this spawn will actually run the
    // CLI with, not under the default one. Same order the PTY ends up with: the account
    // profile is applied as the LAST env write below and buildPtyEnv's layer 3 lets it win
    // over anything inherited, so the profile decides first and an inherited value only
    // stands in when there is no profile. Before this, an agent on a non-default account
    // (CLAUDE_CONFIG_DIR=~/.claude-alt) had its transcript looked up in ~/.claude/projects,
    // found none, and started a FRESH session on every restart — silently (t-833).
    // t-2116 (F4, Jim's review): a profile wins as before; with NO profile but a real
    // claudeAccount resolution (the no-profile/explicit-default case F1 fixed), the dir is the
    // CLI's own default, NEVER whatever CLAUDE_CONFIG_DIR happens to be inherited from —
    // after F1, the env no longer carries that signal at all (claudeConfigDirOverride answers
    // '' there on purpose). Non-claude spawns (claudeAccount is null) are unchanged: the
    // original opts.env/process.env fallback chain still applies for them.
    const resumeConfigDir = resolveResumeConfigDir(
      claudeAccount?.profile?.configDir ?? (claudeAccount ? defaultClaudeDir() : undefined),
      opts.env,
      process.env
    );
    if (sid && !args.includes('--resume')) {
      if (seedSessionTranscript(opts.cwd, sid, resumeConfigDir)) {
        args.push('--resume', sid);
        didResume = true;
      } else if (explicitSid) {
        // The user typed a session id in the Add Agent dialog but it isn't in any
        // Claude project dir — we fall back to a FRESH session rather than a broken
        // `--resume`. Make that non-silent: warn on the floor and flag it back to
        // the renderer so the dialog can tell the user 'started fresh'.
        console.warn(`[resume] session "${explicitSid}" not found in any Claude project dir — starting a fresh session`);
        resumeNotFound = true;
      } else {
        // t-835: the restore-on-restart path (#1 / #6.6a). This used to be the SILENT one —
        // only an explicitly typed id got a warning — so an agent whose transcript we could
        // not find lost its session history on every start with nothing on the floor to see.
        // t-833 ran that way from 2026-09-17 to 2026-09-25 across five releases, and was
        // only ever caught because a deploy gate happened to sample the session id.
        // Name the dirs actually searched: "not found" without them is unactionable.
        const searched = sessionSearchDirs(opts.cwd, resumeConfigDir);
        console.warn(`[resume] ${opts.hive.id}: session "${sid}" not found in ${searched.join(', ')} — starting a fresh session`);
        hive.appendLog({ kind: 'resume-fresh', agentId: opts.hive.id, sessionId: sid, dirs: searched });
      }
    }
    opts.args = args;
  }
  // Idempotent session resume on respawn (#6.6a) — provider-aware: Claude
  // `--resume <sid>`, Grok `--resume <sid>`, Antigravity `--conversation <id>`.
  // The recorded session id comes from hook payloads, so
  // a restored worker continues its prior CLI session. Only when requested AND a
  // prior id exists for this agent.
  // Claude resume — incl. transcript seeding + only-attach-when-present — is
  // handled in the Claude-only block above; this generic flag path covers the
  // other CLIs (it must not blindly attach `--resume` when the seed failed).
  if (opts.hive && !claudeProvider) {
    const preset = providerPreset(provider);
    const rf = preset.resumeFlag;
    const rsub = preset.resumeSubcommand;
    // An id typed into Add Agent's "resume session" field wins; otherwise fall
    // back to this agent's own recorded session (restart-in-place). Previously
    // resumeSessionId was read ONLY in the Claude branch, so a Codex agent
    // silently ignored it and started a brand-new empty session.
    const typedSid = typeof opts.resumeSessionId === 'string' ? opts.resumeSessionId.trim() : '';
    const sid = typedSid || (opts.resume === true ? hive.lastSession(opts.hive.id) : undefined);
    if (sid && rf) {
      const args = opts.args ?? [];
      if (!args.includes(rf)) { args.push(rf, sid); opts.args = args; didResume = true; }
    } else if (sid && rsub) {
      // Subcommand form (Codex): `codex resume [OPTIONS] [SESSION_ID]` — the
      // subcommand MUST be argv[0], the id trails the flags. Codex indexes
      // sessions in state_5.sqlite, so a fresh agent's empty CODEX_HOME can't
      // resume by id. If this agent's own home already has the session, resume in
      // place; otherwise point CODEX_HOME at the agent home that OWNS it (that
      // home has both the rollout and the sqlite index).
      const myHome = (opts.env ?? {}).CODEX_HOME;
      const agentsRoot = myHome ? dirname(dirname(myHome)) : '';
      const ownerHome = agentsRoot ? findCodexHomeForSession(sid, agentsRoot) : null;
      if (!ownerHome) {
        console.warn(`[resume] codex session "${sid}" not found in any agent CODEX_HOME - starting fresh`);
        if (typedSid) resumeNotFound = true;
      } else {
        if (ownerHome !== myHome) opts.env = { ...(opts.env ?? {}), CODEX_HOME: ownerHome };
        const args = opts.args ?? [];
        // Positional order matters: `codex resume [OPTIONS] [SESSION_ID] [PROMPT]`.
        // The hive identity prompt rides in `args` as a POSITIONAL (codex has no
        // prompt flag), so the id must come BEFORE it — appending the id last made
        // codex read the prompt as SESSION_ID ("No saved session found with ID
        // You are \"Dev2\"…") and the id as the prompt.
        if (args[0] !== rsub) { opts.args = [rsub, sid, ...args]; didResume = true; }
        console.log('[resume] codex resume', sid, 'in', ownerHome);
      }
    }
  }
  if (opts.requireResume === true && !didResume) {
    return {
      ok: false,
      error: 'Existing session could not be resumed; no replacement process was started.',
      ...(resumeNotFound ? { resumeNotFound: true } : {})
    };
  }
  // Remember which agent owns this PTY so closing the tab can archive it. A
  // live terminal means active — ensureAgent above already cleared `archived`.
  if (opts.hive?.id) {
    ptyEngine.set(opts.id, { name: opts.hive.name, bin: opts.command.trim().split(/\s+/)[0] || '' }); // t-2017
    ptyToAgent.set(opts.id, opts.hive.id);
    // Worker inbox-wake watchdog (#151): boot grace starts at spawn so the
    // initial orientation prompt is never mistaken for an idle agent.
    workerWake.noteSpawn(opts.id);
    // t-624a (G2/G5): every spawn settles a closing time this agent may still carry (closingTime.ts).
    try { if (closingTime.settleAgent(opts.hive.id)) console.log('[closing-time] new shift for', opts.hive.id); } catch (e) { console.error('[closing-time] settle agent:', e); }
    ptySpawnedAt.set(opts.id, Date.now()); // t-751
    // t-751: a respawn is a new start: the last one's failed-start badge no longer describes it.
    try { if (hive.clearFailedStart(opts.hive.id)) liveWebContents()?.send('hive:degraded', { agentId: opts.hive.id, cleared: true }); } catch { /* best-effort */ }
    // t-2016: a spawn that got past the preflight (the CLI is there, or the installer
    // just put it there) clears the missing-CLI card the same way.
    try { if (hive.clearEngineCliMissing(opts.hive.id)) liveWebContents()?.send('hive:degraded', { agentId: opts.hive.id, cleared: true }); } catch { /* best-effort */ }
    // t-2029: same contract for the broken-shim card (the shim was fixed by hand,
    // or a different binary is now configured).
    try { if (hive.clearEngineCliBroken(opts.hive.id)) liveWebContents()?.send('hive:degraded', { agentId: opts.hive.id, cleared: true }); } catch { /* best-effort */ }
  }
  // Pre-accept Claude Code's bypass-mode warning + folder-trust dialog so the
  // agent (spawned with --permission-mode bypassPermissions) doesn't stall on an
  // interactive prompt it can't answer and exit code 1. Best-effort, never blocks.
  // Claude-only — other CLIs handle their own permission UX.
  if (claudeProvider) {
    try { ensureClaudePermissionsAccepted(opts.cwd, claudeAccount?.profile?.configDir); } catch { /* never block spawn */ }
  }
  // Suppress first-run interactive prompts for providers that need it (e.g. Codex
  // directory-trust gate via CODEX_NON_INTERACTIVE). Merges into any env already
  // set on opts.
  const nonInteractiveEnv = nonInteractiveEnvForProvider(provider);
  if (Object.keys(nonInteractiveEnv).length > 0) {
    opts.env = { ...(opts.env ?? {}), ...nonInteractiveEnv };
  }
  // ── BYOK keys + per-provider config for the non-Claude CLI engines (v0.3.1) ──
  // OpenCode / Crush / pi / qwen read BYOK API keys from standard env vars and, for
  // the local-LLM path, a per-provider base URL. Keys are write-only in the broker
  // (read MAIN-ONLY here, never logged); base URLs ride HarnessConfig. Claude/codex
  // use their own login, so they skip this. Pam guardrails #3/#4/#5.
  if (opts.hive && (provider === 'opencode' || provider === 'crush' || provider === 'pi' || provider === 'qwen')) {
    const cfg = readConfig();
    const extra: Record<string, string> = {};
    // 1) BYOK keys — LEAST-PRIVILEGE (Pam/Jim NIT-2): inject ONLY the key for the
    //    spawned model's provider prefix when we can identify it; fall back to all
    //    stored keys when the model/prefix is unknown (default model, qwen slugs,
    //    custom). Reduces the blast radius vs handing every CLI all keys.
    const modelIdx = (opts.args ?? []).indexOf('--model');
    const modelSlug = modelIdx >= 0 ? (opts.args?.[modelIdx + 1] ?? '') : '';
    const prefix = modelSlug.includes('/') ? modelSlug.split('/')[0].toLowerCase() : '';
    const PREFIX_BACKEND: Record<string, string> = {
      anthropic: 'anthropic', openai: 'openai', google: 'google', gemini: 'google', groq: 'groq', openrouter: 'openrouter'
    };
    const scoped = PREFIX_BACKEND[prefix];
    const backends = scoped ? [scoped] : Object.keys(BACKEND_KEY_ENV);
    for (const backend of backends) {
      const key = integrations.getSecret(providerKeyRef(backend));
      if (!key) continue;
      extra[BACKEND_KEY_ENV[backend]] = key;
      // OpenCode/AI-SDK's Google provider reads GOOGLE_GENERATIVE_AI_API_KEY, not
      // GEMINI_API_KEY — inject both so google/* authenticates (Jim NIT #1).
      if (backend === 'google') extra.GOOGLE_GENERATIVE_AI_API_KEY = key;
    }
    // 2) Floor auto-state for pi's bundled extension auto-allow (guardrail #5): it
    //    only auto-approves tool calls when this is '1' (i.e. floor auto mode on).
    extra.HIVE_AUTO_APPROVE = cfg.autoMode ? '1' : '0';
    // 3) OpenCode's auto-approve + local provider live in its single config-injection
    //    env var, built dynamically so permission:allow is GATED on autoMode (#2).
    if (provider === 'opencode') {
      const oc: Record<string, unknown> = { autoupdate: false };
      if (cfg.autoMode) oc.permission = { edit: 'allow', bash: 'allow', webfetch: 'allow' };
      const baseUrl = cfg.providerBaseUrls?.opencode;
      if (baseUrl) {
        // Register the model id the user actually selects (the part after 'local/')
        // so `--model local/<id>` resolves; default to 'local'. Without this the
        // dropdown's `local/llama3` failed against a config that only declared model
        // 'local' (Jim verify-opencode MUST-FIX #2).
        const localModel = (prefix === 'local' && modelSlug.slice(6)) || 'local';
        oc.provider = {
          local: { npm: '@ai-sdk/openai-compatible', name: 'Local (self-hosted)', options: { baseURL: baseUrl }, models: { [localModel]: { name: localModel } } }
        };
      }
      extra.OPENCODE_CONFIG_CONTENT = JSON.stringify(oc);
    }
    opts.env = { ...(opts.env ?? {}), ...extra };
  }
  // Codex Remote is daemon-based (there is no `/remote-control` slash command).
  // Start/enable the daemon under this agent's isolated CODEX_HOME and connect
  // the TUI to it so the thread is visible in ChatGPT mobile. Best-effort: an
  // unavailable/older Codex install still gets a normal local terminal.
  if (provider === 'codex' && opts.hive?.id) {
    await enableCodexRemoteForSpawn(opts, opts.hive.id);
  }
  // The agent's Claude account, as its LAST env write, so nothing merged above can
  // move it. buildPtyEnv's layer 3 then wins over any CLAUDE_CONFIG_DIR inherited
  // from the shell that launched the app (`buildPtyEnv`, ptyEnv.ts) — the launcher never
  // picks an agent's account by accident. The command string is not touched here.
  // t-2133 (P0, human report Windows, then Jim's re-measurement — CORRECTED a second time,
  // see claudeConfigDirOverride's own doc comment for the full history): a real profile's
  // dir, on every platform; otherwise (an EXPLICIT "default" choice, or no account ever
  // named at all) CLAUDE_CONFIG_DIR must be GENUINELY ABSENT from the child, on EVERY
  // platform — never `''` (resolves the CLI's config dir against the spawn's cwd instead of
  // $HOME/.claude — the actual Windows credentials bug) and never the default dir named out
  // loud (moves `.claude.json` inside it, de-identifying real agents — F1, still true on
  // 2.1.319). Deleting it from `opts.env` only stops THIS layer from setting it; an inherited
  // value (a parent export, or a Windows `setx`) would otherwise still win, so `opts.unsetEnv`
  // tells buildPtyEnv's `unset` parameter to strip it from the inherited layer too.
  // `claudeAccount` is set whenever `claudeProvider` is true (never null for a Claude spawn),
  // so this covers every one of them.
  if (claudeAccount) {
    const configDirOverride = claudeConfigDirOverride(claudeAccount);
    opts.env = { ...(opts.env ?? {}) };
    if (configDirOverride === undefined) {
      delete opts.env.CLAUDE_CONFIG_DIR;
      opts.unsetEnv = [...(opts.unsetEnv ?? []), 'CLAUDE_CONFIG_DIR'];
    } else {
      opts.env.CLAUDE_CONFIG_DIR = configDirOverride;
    }
  }
  // t-593: never start claude while its config file is a sandbox placeholder (it would stop at
  // "Configuration error" and our Enter picks Exit). READ ONLY. A claude that still meets the screen
  // never gets an automated Enter (the submit blocker, t-593 stage 2) and is started again by
  // pty.ts's restarter once the file is gone or valid.
  if (provider === 'claude' && typeof opts.shellScript !== 'string') {
    // t-2133 (P2, Kelly's review): opts.unsetEnv tells the guard the same thing it told
    // buildPtyEnv -- CLAUDE_CONFIG_DIR resolves to the default dir, not whatever the app
    // itself inherited (process.env here is the APP's own env, not the stripped child's).
    const configPath = claudeConfigFilePath(opts.env, process.env, homedir(), opts.unsetEnv);
    const readConfig = (): Uint8Array | null => {
      try { return readFileSync(configPath); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    };
    const configHooks = configGateHooks(opts.hive?.id, configPath); // t-637: told after a minute, cleared when it reads OK
    await gateClaudeConfig(configPath, { readConfig, log: (e) => { try { hive.appendLog({ ...e, ptyId: opts.id }); } catch { /* best-effort */ } }, ...configHooks });
    opts.watchConfigError = true;
    opts.configPath = configPath;
  }
  const res = ptyManager.spawn(opts, owner);
  if (res.ok) analytics.track('agent_spawned', { provider });
  else analytics.track('agent_spawn_failed', { provider, reason: spawnFailReason(res.error) });
  syncKeepAwake(); // arm the power-save blocker while ≥1 agent PTY is alive (#18)
  // Hand the resolved worktree path back to the renderer so it can persist it on
  // the agent (only set when isolation actually provisioned a worktree above).
  // The restore flow re-enters this exact worktree (cwd = worktreePath) so a
  // restored isolated agent resumes in the CORRECT checkout, not the base repo.
  const worktreePath = worktreePaths.get(opts.id);
  // `cwd` echoes back the TILDE-EXPANDED absolute path so the renderer's agent
  // record matches what the registry and the PTY actually used.
  return { ...res, cwd: opts.cwd, ...(worktreePath ? { worktreePath } : {}), ...(resumeNotFound ? { resumeNotFound: true } : {}), ...(didResume ? { resumed: true } : {}), ...(seedPrompt ? { seedPrompt } : {}), ...accountResult(claudeAccount) };
}

/** What the renderer learns about the account a spawn used (t-480). */
function accountResult(a: ReturnType<typeof resolveClaudeAccount> | null): { account?: string; accountWarning?: string; normalizedCommand?: string; legacyAccountUnregistered?: boolean } {
  if (!a) return {};
  return {
    ...(a.profile ? { account: a.profile.id } : {}),
    ...(a.warning ? { accountWarning: a.warning } : {}),
    ...(a.migratedFromWrapper ? { normalizedCommand: a.command } : {}),
    ...(a.legacyUnregistered ? { legacyAccountUnregistered: true } : {})
  };
}
ipcMain.handle('pty:write', (_evt, id: string, data: string) => {
  if (typeof id !== 'string' || typeof data !== 'string') return { ok: false, error: 'invalid args' };
  return ptyManager.write(id, data);
});
// t-591b: the renderer queue's delivery events (nudge / deliver / deliver-unsubmitted)
// into log.jsonl, which used to hold no delivery evidence at all. Validated field by
// field (sanitizeDeliveryLog): known kinds and bounded fields only, never text.
ipcMain.handle('hive:deliveryLog', (_evt, raw: unknown) => {
  const ev = sanitizeDeliveryLog(raw, 'renderer');
  if (ev) {
    hive.appendLog({ ...ev });
    // t-802 (Jim's note N4 on t-758's review): the renderer's queue drain keeps its OWN
    // BlockedBackoff and this handler used to do nothing but append a line, so a wedge that ONLY
    // the renderer path ever hit reached no human at all — `noteBlockedDelivery` was never called,
    // so no ASK ME card was ever written for it. Forward the verdict into the SAME book main's
    // watchdog writes (workerWake's BlockedBackoff + the AvailabilityBook) instead of growing a
    // second writer: one episode, one card, one dedupe, whichever path saw the refusal.
    if (ev.kind === 'deliver-blocked') noteBlockedDelivery(ev.agentId, ev.reason);
    // t-896: the renderer's OWN hold (now started for 'unverified' too, not just a retried-and-
    // failed 'unsubmitted') never told the watchdog to back off — without this, the watchdog kept
    // re-nudging an agent the renderer was already holding, exactly the ownership gap this card
    // exists to close. `noteUnsubmitted` is idempotent (a Map.set), so it is safe even if the
    // watchdog already independently holds the same agent.
    else if (ev.kind === 'deliver-unsubmitted') workerWake.noteUnsubmitted(ev.agentId);
    // t-2077 (Kelly's K2): the renderer's OWN Enter-only retry (retryUnsubmittedEnter,
    // useHive.ts) runs entirely client-side -- main's workerWake.retrying map, which noteHook
    // checks before clearing deliveryHeldSince on an unrelated hook, never learns this retry
    // exists (beginUnsubmittedRetry is a MAIN-only call, from main's OWN nudgeWorker retry).
    // Without this, an unrelated hook during the renderer's retry (god's own turn doing
    // something else, not submitting the stuck nudge) would clear deliveryHeldSince exactly
    // like it would for a healthy agent, reopening K1 for precisely the case this card exists
    // to fix. Re-arm on every round reported: noteUnsubmitted is idempotent when the hold is
    // still running (set-if-absent), and restarts the clock when an earlier hook wrongly
    // cleared it -- the next round (at most ~2 min later, t-2021's steady-state cadence) always
    // catches up.
    else if (ev.kind === 'deliver-enter-retry') workerWake.noteUnsubmitted(ev.agentId);
    // The other half, and the reason this has to be a pair: a book is only honest if the path that
    // can write "wedged" can also write "healthy again". Wiring only the refusal would leave main's
    // watchdog backed off for an agent the renderer alone recovered (WorkerWakeWatchdog.decide
    // gates on `blocked.ready`, and six refusals give up for good) and the ASK ME card open
    // forever — a worse lie than the silence this fixes. Same three calls as main's success line,
    // IN ITS ORDER: t-758b made resolveTerminalWedgeAsk return early when there is no blocked
    // state, so it has to run BEFORE noteDelivered clears that state — reverse the two and the
    // card is never resolved, which is precisely the bug this half exists to prevent.
    // t-896: also releases the mirrored watchdog hold (settleUnverifiedHold) and resets the
    // unconfirmed-release streak (noteUnverifiedSettled) — a renderer-side settle, whether from a
    // hook, the generic screen check, or its own timeout-release, must free the watchdog too.
    // t-951: only a CONFIRMED delivery closes the card and re-arms the book: a verified submit, or a
    // late item a submit HOOK settled. Ryan R1: a late acknowledgement also follows a screen check or
    // a t-896 hold (consumed, or RELEASED on its timeout) — exactly the unpaid-Kimi case — so its
    // provenance (`lateVia`) decides. An unverified one still clears the back-off as before.
    else if (ev.kind === 'deliver') {
      resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || (ev.late === true && ev.lateVia === 'hook'));
      workerWake.noteDelivered(ev.agentId);
      workerWake.settleUnverifiedHold(ev.agentId);
      workerWake.noteUnverifiedSettled(ev.agentId);
      availability.clear(ev.agentId, 'terminal');
    }
  }
  return { ok: ev !== null };
});
ipcMain.handle('pty:resize', (_evt, id: string, cols: number, rows: number) => {
  if (typeof id !== 'string' || typeof cols !== 'number' || typeof rows !== 'number') return { ok: false, error: 'invalid args' };
  return ptyManager.resize(id, cols, rows);
});
ipcMain.handle('pty:redraw', (_evt, id: string) => {
  if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
  return ptyManager.redraw(id);
});
ipcMain.handle('pty:kill', (_evt, id: string) => {
  if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
  // Kill the process, then run the shared lifecycle teardown (archive the agent,
  // remove its isolated worktree, drop the maps). teardownPty is idempotent, so
  // node-pty firing onExit once the child actually dies is a harmless no-op.
  const res = ptyManager.kill(id);
  teardownPty(id);
  return res;
});
// t-524 stage 1: a FORCED stop of the agent's WHOLE process tree (procTree.ts),
// VERIFIED gone before any teardown. It asks the agent nothing, so it works while
// a cooperative halt ("stop after this step") hangs. It clears the halt/pause
// flags AND any queued steer (a closing-time order still waiting for a hook
// must never reach the respawned session), so a respawn starts clean. If
// anything survives, it tears nothing down and says so.
// t-624b: the same stop, callable from main (god's UNSTICK restart rung, unstick.ts).
async function forceStopPty(id: string): Promise<{ ok: boolean; error?: string; targeted?: number; forced?: number; survivors: number[] }> {
  const pid = ptyManager.list().find((p) => p.id === id)?.pid;
  // The agent's OWN scope (Linux, t-531), read BEFORE any signal while the leader lives.
  // t-531c: this is the app's own stop, so its exit is never labelled 'killed: out
  // of memory' by the OOM window, even if a child was just OOM-killed.
  if (pid) ptyManager.markStopping(id);
  const scopeDir = pid ? scopeCgroupDir(pid, ptyManager.scopeOf(id)) : null;
  const tree: TreeKillResult =
    pid ? await killTreeVerified(pid) : { targeted: 0, forced: 0, survivors: [] };
  // Then cgroup.kill whatever is still in the scope (setsid escapes, re-parented
  // orphans); cgroup.procs empty is the real "verified gone" (Kelly's blocker, d342399).
  const scope = scopeDir ? await killScopeVerified(scopeDir) : null;
  // t-524 (b): with a scope, ALSO the tree members outside it that resisted SIGKILL
  // (a child forked before the t-531 attach stays in the app's scope).
  const res = { targeted: tree.targeted, forced: tree.forced, survivors: mergeSurvivors(tree.survivors, scope ? scope.survivors : null) };
  if (res.survivors.length) {
    // t-524 (Stanley's residual on 85fa5f1): the stop FAILED and the agent lives on,
    // so drop the mark: a real OOM kill afterwards is labelled again.
    ptyManager.clearStopping(id);
    return { ok: false, error: `${res.survivors.length} process(es) of this agent survived SIGKILL`, survivors: res.survivors.map((e) => e.pid) };
  }
  ptyManager.release(id);
  const agentId = ptyToAgent.get(id);
  if (agentId) { control.resume(agentId); control.clearSteers(agentId); }
  teardownPty(id);
  return { ok: true, targeted: res.targeted, forced: res.forced, survivors: [] };
}
ipcMain.handle('agent:forceStop', async (_evt, id: unknown) => {
  if (typeof id !== 'string') return { ok: false, error: 'invalid id', survivors: [] };
  return forceStopPty(id);
});
// t-524 banner: the measurable signs that an agent is stuck (stuckAgent.ts), read here and
// only read. The renderer sends ONLY the agent's id: its folder is the REGISTERED one, so
// no renderer-supplied path is ever probed (fb502f8 review).
// t-624b: also god's UNSTICK precondition (unstick.ts), so both read the same signals.
function agentStuckSignals(agentId: string): string[] {
  // t-951: an agent the human paused reads PAUSED, not stuck — its refusing screen is the very thing
  // the human already answered, and UNSTICK has nothing to unstick on the human's behalf.
  const paused = control.isAutoDeliveryPaused(agentId);
  return stuckSignals(stuckFactsFor(agentId, {
    now: Date.now,
    registeredCwd: (id) => hive.registry().agents[id]?.cwd,
    expand: expandTilde,
    exists: existsSync,
    halted: (id) => control.snapshot(id).halted,
    haltInfo: (id) => control.haltInfo(id),
    lastOutputAt: (id) => {
      const ptyId = ptyForAgent(id);
      const pty = ptyId ? ptyManager.list().find((p) => p.id === ptyId) : undefined;
      return pty ? pty.lastOutputAt : null;
    },
    terminalBlocked: (id) => workerWake.blockedState(id), // t-653: UNSTICK reads the wedge too
    unsubmittedSince: (id) => workerWake.unsubmittedSince(id), // t-2077: UNSTICK reads the hold too
    closingActive: () => closingTime.isActive(),
    steers: (id) => control.peekSteers(id),
    inboxSubjects: (id) => hive.inbox(id).map((m) => String(m.subject ?? '')),
    marker: () => closingTime.readMarker()
  })).filter((sig) => !(paused && sig === 'terminalBlocked'));
}
ipcMain.handle('agent:stuckSignals', (_evt, agentId: unknown) => (typeof agentId === 'string' ? agentStuckSignals(agentId) : []));
ipcMain.handle('pty:list', () => ptyManager.list());

// Floor backup/restore, stage 1 (t-477): save / open a package through a dialog
// the user drives, and check which imported folders exist here (hive's own rule).
registerFloorBackupIpc({
  ipcMain,
  registeredCwds: () => Object.values(hive.registry().agents).map((a) => a?.cwd).filter((c): c is string => typeof c === 'string' && c.length > 0),
  expand: expandTilde, // t-540: floor:cwdCheck answers only for folders main knows (floorBackup.ts)
  log: (event) => { try { hive.appendLog(event); } catch { /* hive off */ } }, // t-544: a package over the cwd-hint cap
  saveDialog: async (evt, defaultName) => {
    const win = BrowserWindow.fromWebContents((evt as Electron.IpcMainInvokeEvent).sender);
    const opts = { defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: 'Floor package', extensions: ['json'] }] };
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    return r.canceled || !r.filePath ? null : r.filePath;
  },
  openDialog: async (evt) => {
    const win = BrowserWindow.fromWebContents((evt as Electron.IpcMainInvokeEvent).sender);
    const opts = { properties: ['openFile' as const], filters: [{ name: 'Floor package', extensions: ['json'] }] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  },
  cwdStatus: (cwd) => hive.cwdStatus(cwd),
  backupDir: () => { const h = readConfig().harnessHome; return h ? rosterBackupDir(h) : null; },
  snapshotRoster: (reason) => roster.backupNow(reason)
});

// Floor backup, stage 3 (t-477 E3): the opt-in content an import writes into the
// hive — memory.md, board.md, and cards through the ledger's own writer.
registerFloorContentIpc({
  ipcMain,
  hiveRoot: () => hive.root(),
  backupDir: () => { const h = readConfig().harnessHome; return h ? rosterBackupDir(h) : null; },
  appendTasks: (incoming) => {
    const ledger = hive.tasks() as { tasks?: HiveTask[] };
    const current = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
    const taken = new Set(current.map((t) => t?.id));
    const fresh = incoming.filter((t) => !taken.has(t.id) && taken.add(t.id)) as HiveTask[];
    if (fresh.length) hive.writeTasks([...current, ...fresh]);
    return fresh.length;
  },
  commit: (message) => hive.commit(message)
});

// Claude accounts (t-480): list / add / register ~/.claude-alt / rename / remove /
// default / login. The login is the CLI's own `/login`, in an ephemeral PTY whose
// only difference is CLAUDE_CONFIG_DIR — the app never sees the token.
registerClaudeProfileIpc({
  ipcMain,
  readConfig,
  writeConfig,
  userDataDir: () => app.getPath('userData'),
  spawnLogin: (evt, p) => {
    const owner = BrowserWindow.fromWebContents((evt as Electron.IpcMainInvokeEvent).sender)?.webContents ?? null;
    const ptyId = `claude-login-${p.id}-${Date.now()}`;
    const r = ptyManager.spawn({ id: ptyId, cwd: homedir(), command: 'claude', args: ['/login'], env: { CLAUDE_CONFIG_DIR: p.configDir } }, owner);
    return r.ok ? { ok: true, ptyId } : { ok: false, error: r.error };
  }
});

// Other providers' accounts (t-484): state only, by file EXISTENCE — never a
// token read. A login action only exists for a provider with a KNOWN CLI
// subcommand (see PROVIDER_LOGIN_COMMANDS); everything else is a state label.
registerProviderAccountIpc({
  ipcMain,
  homeDir: () => homedir(),
  spawnLogin: (evt, p) => {
    const owner = BrowserWindow.fromWebContents((evt as Electron.IpcMainInvokeEvent).sender)?.webContents ?? null;
    const ptyId = `${p.provider}-login-${Date.now()}`;
    const r = ptyManager.spawn({ id: ptyId, cwd: homedir(), command: p.command, args: p.args }, owner);
    return r.ok ? { ok: true, ptyId } : { ok: false, error: r.error };
  }
});

// Codex accounts (t-676): one folder under ~/.codex-accounts per account, the
// registry IS the filesystem. Login state by file EXISTENCE only; the login is
// the CLI's own `codex login` (PROVIDER_LOGIN_COMMANDS) in an ephemeral PTY
// whose ONLY difference is CODEX_HOME — the app never sees the token. A login
// for a not-yet-created account dir mkdirs an EMPTY 0700 dir first (the
// addClaudeProfile move); nothing here ever deletes or rewrites an account dir.
registerCodexAccountIpc({
  ipcMain,
  homeDir: () => homedir(),
  readConfig,
  writeConfig,
  spawnLogin: (evt, p) => {
    const owner = BrowserWindow.fromWebContents((evt as Electron.IpcMainInvokeEvent).sender)?.webContents ?? null;
    const ptyId = `codex-login-${p.account}-${Date.now()}`;
    const r = ptyManager.spawn({ id: ptyId, cwd: homedir(), command: p.command, args: p.args, env: { CODEX_HOME: p.dir } }, owner);
    return r.ok ? { ok: true, ptyId } : { ok: false, error: r.error };
  }
});

// ─── IPC: analytics (the ONE renderer-facing seam) ──────────────────────────
/** Count one human-sent message (TELEMETRY.md → `message_sent`). A COUNT, and
 *  nothing else: this channel takes no text, no length and no id, so there is
 *  no shape in which message content could cross it.
 *
 *  This is the only analytics event the renderer can cause. It exists because
 *  two of the four send surfaces — a line typed into the agent's terminal, and
 *  the queue composer — are submits main cannot observe: the `pty:write` handler
 *  above fires on EVERY KEYSTROKE, so counting there would produce a keystroke
 *  meter, not a message count. `steer` and `hive` are counted at their own IPC
 *  handlers in this file and are rejected here (isRendererMessageSurface) so
 *  they can never be counted twice. The event name is fixed here, not passed
 *  in: the renderer chooses a surface, never an event. */
ipcMain.handle('analytics:messageSent', (_evt, surface: unknown) => {
  if (!isRendererMessageSurface(surface)) return { ok: false };
  analytics.trackMessageSent(surface);
  return { ok: true };
});

// Resolve a pasted Claude session id to the cwd it originally ran in, so the Add
// Agent dialog can auto-fill the folder for a resume (#2 zero-step resume). Reads
// the cwd from a transcript record; null when the id is invalid/unknown.
/** t-835: every Claude config dir this install knows about — the built-in login, each
 *  registered account profile, and an unregistered ~/.claude-alt if it is there. The id
 *  reaching `session:resolveCwd` was PASTED by hand, so there is no agent and no profile
 *  to read an account off: the only honest answer is to look everywhere we could have
 *  written a transcript. Searching the default alone is what made a second-account id
 *  auto-fill nothing at all, silently, which is the same defect as t-833 one dialog over.
 *  Best-effort: an unreadable config yields the default root rather than throwing into IPC. */
function knownClaudeConfigDirs(): string[] {
  try {
    return configDirsFromListing(listClaudeProfiles(readConfig(), { legacyDir: legacyClaudeAltDir() }));
  } catch {
    return [];
  }
}

ipcMain.handle('session:resolveCwd', (_evt, sessionId: unknown) =>
  (typeof sessionId === 'string' ? resolveSessionCwd(sessionId, knownClaudeConfigDirs()) : null));

// ─── IPC: clipboard ─────────────────────────────────────────────────────────
ipcMain.handle('app:copyToClipboard', (_evt, text: unknown) => {
  if (typeof text !== 'string') return { ok: false, error: 'invalid text' };
  try { clipboard.writeText(text); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});
ipcMain.handle('app:readClipboard', () => {
  try { return clipboard.readText(); } catch { return ''; }
});
// Same read, SYNCHRONOUS, for the terminal's paste shortcut.
//
// Dictation tools (muesli.works, Wispr Flow, …) type by stashing the user's
// clipboard, writing the transcript, sending the paste key, then restoring the
// old clipboard immediately. An `invoke` read returns a tick or two later — by
// which point the restore has already landed and we paste the PREVIOUS text.
// A `sendSync` read completes inside the keydown handler, before the tool gets
// a chance to put the old contents back.
ipcMain.on('app:readClipboardSync', (evt) => {
  try { evt.returnValue = clipboard.readText(); } catch { evt.returnValue = ''; }
});
// NOTE: the terminal theme is mirrored into each agent's per-session Claude
// settings at spawn (hive.ensureAgent theme option) — deliberately NOT via
// `claude config set -g theme`, which would also restyle the user's own
// Claude sessions outside the app.

// ─── IPC: folder picker ─────────────────────────────────────────────────────
/** t-2085 (#4): "<app> — <hive folder>", or the plain app name when no home is set yet. The folder
 *  NAME, not the whole path: a title is truncated from the right by every window manager, so the
 *  part that distinguishes two hives has to come early. The full path stays one click away in
 *  Settings, and the picker shows it in full. Recomputed per window, which is enough: changing hive
 *  goes through changeHome, and that relaunches the process. */
function hiveWindowTitle(isFloor: boolean): string {
  const base = isFloor ? `${FORK_NAME} — Floor` : FORK_NAME;
  try {
    const home = readConfig().harnessHome;
    const name = typeof home === 'string' ? home.split(/[\\/]/).filter(Boolean).pop() : null;
    return name ? `${base} — ${name}` : base;
  } catch { return base; }
}

ipcMain.handle('dialog:chooseFolder', async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  if (!win) return { ok: false as const, error: 'no window' };
  const res = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
    title: mainT('mainUi.pickFolderTitle')
  });
  if (res.canceled || res.filePaths.length === 0) return { ok: false as const, error: 'cancelled' };
  noteKnownFolder(res.filePaths[0]); // t-540: floor:cwdCheck may answer for a folder the user picked
  // t-2085 (#4): probe it here, in the same answer. The hive picker's one-click "open this folder"
  // is how the 2026-10-29 floor ended up on an empty TEMPORAL hive while its real one was right
  // there: a folder that has never been a hive looks exactly like the right one in a dialog. The
  // renderer cannot stat anything, and widening this reply costs nothing — every other caller of
  // chooseFolder ignores the extra field.
  return { ok: true as const, path: res.filePaths[0], probe: probeHive(res.filePaths[0]) };
});

// ─── IPC: a terminal at a folder ────────────────────────────────────────────
/**
 * This ran `open -a Terminal <cwd>` on every platform, which is macOS syntax and
 * this build ships on Linux. The failure was not the clean "command not found"
 * you would hope for: on a Debian-family box `open` is an alternatives symlink to
 * `xdg-open`, which rejects `-a` as an unexpected option and prints its usage —
 * so the button answered with xdg-open's help text in the error strip, reading
 * like a bug in the user's folder path. Candidate order and the reason for it
 * live in shared/terminalLauncher.ts.
 *
 * RESOLVED ON LAUNCH, NOT ON EXIT, and that is not a shortcut. `open` returns
 * immediately once Terminal.app is up, but a Linux emulator is the window: konsole
 * and xterm stay alive for as long as the user keeps it open, so waiting for
 * 'close' would leave this promise pending for minutes — or forever — which is
 * exactly the immortal-promise shape that made a test cancel silently in t-418.
 * So a candidate counts as launched when it has survived a short grace without
 * erroring or exiting non-zero, and an emulator that dies inside that window is
 * treated as "this one is not usable here" and the next is tried.
 */
const TERMINAL_LAUNCH_GRACE_MS = 400;

ipcMain.handle('terminal:openAtFolder', async (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string' || cwd.length === 0) return { ok: false, error: 'invalid cwd' };

  const candidates = terminalCandidates(process.platform, process.env);
  const tried: string[] = [];

  for (const candidate of candidates) {
    // PATH first: spawning a missing binary only to catch ENOENT works, but it
    // makes every miss cost a process, and the list is long on Linux.
    let resolved: string;
    try {
      resolved = resolveCliCommand(candidate.bin);
      if (resolved === candidate.bin && !existsSync(resolved)) continue;
    } catch { continue; }
    tried.push(candidate.bin);

    const args = candidate.cwdAsArg ? [...candidate.args, cwd] : candidate.args;
    const started = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const done = (r: { ok: boolean; error?: string }) => { if (!settled) { settled = true; resolve(r); } };
      let err = '';
      try {
        const child = spawn(resolved, args, {
          // The folder is the working directory for everything but macOS, where
          // `open` hands it to Terminal.app as an argument instead.
          cwd: candidate.cwdAsArg ? undefined : cwd,
          detached: true,
          stdio: ['ignore', 'ignore', 'pipe']
        });
        child.stderr?.on('data', (d) => { err += d.toString(); });
        child.on('error', (e) => done({ ok: false, error: e.message }));
        child.on('exit', (code) => {
          // An emulator that exits 0 has usually forked its window away; one that
          // exits non-zero refused, and the next candidate gets a turn.
          done(code === 0 ? { ok: true } : { ok: false, error: err.trim() || `${candidate.bin} exited ${code}` });
        });
        // Still running after the grace = the window is up and holding the process.
        setTimeout(() => { child.unref(); done({ ok: true }); }, TERMINAL_LAUNCH_GRACE_MS).unref();
      } catch (e) {
        done({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    });
    if (started.ok) return { ok: true };
  }

  return { ok: false, error: noTerminalMessage(process.platform, tried, mainT) };
});

// ─── IPC: integrations (Phase 2 registry — backend for Ryan's Settings UI) ────
// Records are metadata only (config-backed); secrets are encrypted at rest and NEVER
// returned over IPC. `list` redacts secretRef to a `hasSecret` boolean.
ipcMain.handle('integrations:list', () => integrations.listRecordsRedacted());
ipcMain.handle('integrations:templates', () => INTEGRATION_TEMPLATES);
ipcMain.handle('integrations:upsert', (_evt, record: unknown) => integrations.upsertRecord(record));
ipcMain.handle('integrations:setSecret', (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { id?: unknown; secret?: unknown };
  if (typeof p.id !== 'string' || !p.id) return { ok: false, error: 'id required' };
  if (typeof p.secret !== 'string' || !p.secret) return { ok: false, error: 'secret required' };
  return integrations.setSecret(secretRefFor(p.id), p.secret);
});
ipcMain.handle('integrations:remove', (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { id?: unknown };
  if (typeof p.id !== 'string' || !p.id) return { ok: false, error: 'id required' };
  return integrations.removeRecord(p.id);
});
// ─── IPC: per-CLI-provider BYOK keys (write-only) ────────────────────────────
// API keys for the backend model-providers the non-Claude CLIs use are stored
// WRITE-ONLY under `apikey:<backend>` in the same encrypted broker. The renderer
// can SET a key and ASK whether one is set (boolean) — it can never read the
// plaintext back. Keys are materialized MAIN-ONLY at spawn (spawnAgentCore). Base
// URLs are non-secret and ride HarnessConfig.providerBaseUrls (normal config save).
ipcMain.handle('providerKey:set', (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { backend?: unknown; key?: unknown };
  if (typeof p.backend !== 'string' || !(p.backend in BACKEND_KEY_ENV)) return { ok: false, error: 'unknown backend' };
  if (typeof p.key !== 'string' || !p.key) return { ok: false, error: 'key required' };
  return integrations.setSecret(providerKeyRef(p.backend), p.key);
});
ipcMain.handle('providerKey:has', (_evt, backend: unknown) =>
  typeof backend === 'string' ? integrations.hasSecret(providerKeyRef(backend)) : false);
ipcMain.handle('providerKey:clear', (_evt, backend: unknown) => {
  if (typeof backend !== 'string' || !(backend in BACKEND_KEY_ENV)) return { ok: false, error: 'unknown backend' };
  try { integrations.deleteSecret(providerKeyRef(backend)); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});
// Probe an integration's reachability through the broker's own auth path (admin-only;
// runs in main, so the secret is used but never returned — only the upstream status).
ipcMain.handle('integrations:test', async (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { id?: unknown; path?: unknown };
  if (typeof p.id !== 'string' || !p.id) return { ok: false, error: 'id required' };
  const rec = integrations.getRecord(p.id);
  if (!rec) return { ok: false, error: 'unknown integration' };
  const probe = validateBaseUrl(rec.baseUrl);
  if (!probe.ok) return { ok: false, error: codedText(mainT, INTEGRATION_ERRORS_NS, probe.error) };
  // Confine the probe path through the SAME gate as the worker forward() path, so an
  // absolute URL / backslash-host / traversal in p.path can't override the origin and
  // exfiltrate the secret to an attacker host. Resolve (and reject) BEFORE the secret
  // is ever materialized, so a bad path never even decrypts it.
  const target = resolveUpstreamUrl(rec.baseUrl, typeof p.path === 'string' ? p.path : '');
  if (!target) return { ok: false, error: 'path escapes the integration baseUrl', code: 'bad_request' };
  const secret = integrations.getSecret(rec.secretRef);
  const headers = buildAuthHeaders(rec.authType, rec.authHeader, secret);
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    const r = await fetch(target, { method: 'GET', headers, redirect: 'manual', signal: ac.signal });
    clearTimeout(timer);
    return { ok: r.ok, status: r.status };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

// ─── IPC: config ────────────────────────────────────────────────────────────
// t-787: the renderer gets the config MINUS every secret. Both doors go through the same
// `redactConfig` — this one and the `config:changed` broadcast — because a redaction applied at
// one door and forgotten at the other is how this kind of fix passes review and still leaks.
ipcMain.handle('config:get', (): RedactedHarnessConfig => redactConfig(readConfig()));
ipcMain.handle('config:update', (_evt, patch: Partial<HarnessConfig>): RedactedHarnessConfig => {
  // FIRST RUN: every hive-bound service is started by bootstrapHiveServices(),
  // which runs once at app-ready and early-returns on `!hive.enabled()` — i.e.
  // whenever harnessHome is still null, which is exactly the state a fresh
  // install boots in. Onboarding then sets harnessHome through THIS handler and
  // nothing re-bootstrapped, so the hook server, message router, telemetry
  // collector and mission scheduler all stayed dead for the rest of the session.
  //
  // Symptom: agents spawn and run (the PTY is not hive-bound), but no hook ever
  // reaches the app — no `hooks.sock` on disk, so no SessionStart, which means
  // recordSession() is never called and "Restart & Continue" fails with "No
  // recorded session ID"; the cards also sit on "ctx no status tick yet" and 0
  // tool calls. Everything healed on the next app launch, which is what hid it.
  //
  // changeHome() has always handled this by relaunching; onboarding does not
  // relaunch, so bootstrap here on the null → set transition. Gated on the
  // transition so ordinary config writes never re-enter it.
  const hiveWasEnabled = hive.enabled();
  const wasOnboarded = readConfig().onboardingComplete;
  const next = writeConfig(patch);
  // Live opt-in/out from Settings → Privacy (TELEMETRY.md).
  // t-838 — ONCE THE BYTES ARE ON DISK, THIS HANDLER MUST NOT REJECT.
  //
  // Everything below is a best-effort side effect of a save that has ALREADY happened:
  // `persistConfig` commits by temp + rename and returns only once the new file is in place. A
  // throw from any of it would reject the IPC call, and a renderer cannot tell "the write was
  // refused" from "the write landed and something afterwards fell over" — the rejection carries an
  // Error, never the config. Settings would then say the save did not happen while the file on disk
  // said otherwise: the screen-disagrees-with-disk defect t-773/t-815 exist to remove, reached from
  // the other side.
  //
  // Measured at 7aa29dced: none of the four CAN throw today — two are field assignments,
  // `analytics.track` wraps its only risky call, and `openHiveServices` goes through
  // `openHiveGuarded`, which is total by construction. So this belt is redundant TODAY and
  // load-bearing for the next line somebody adds here. The alternative on the table was a renderer
  // that re-reads the config after every failure to learn what it could already have been told.
  //
  // t-815 declared this uncertainty instead of guessing; this is the answer, put where it stays
  // true rather than where it has to be re-derived.
  try {
    if (typeof patch?.telemetryEnabled === 'boolean') analytics.setEnabled(patch.telemetryEnabled);
    // Activation funnel (v0.4.6): onboarding just finished (false → true) — the top of
    // the launch → first-agent funnel. `provider` is the engine chosen in the wizard.
    // Fired here (main), not in the renderer, so it rides the same allowlist as the rest.
    if (!wasOnboarded && next.onboardingComplete) {
      analytics.track('onboarding_completed', { provider: next.godProvider ?? 'claude' });
    }
    // Keep the hive's mirror of the spawn gate current. The queue itself reads
    // config per tick so it gates immediately; this is for the PROMPT, which is
    // built per spawn, so flipping the toggle reaches god the next time he starts.
    if (typeof patch?.orchestratorMaySpawn === 'boolean') hive.setOrchestratorMaySpawn(patch.orchestratorMaySpawn);
    if (!hiveWasEnabled && hive.enabled()) {
      console.log('[hive] harnessHome configured — bootstrapping hive services');
      // t-562m: a refused OR thrown bootstrap used to vanish into the console here. It
      // still does not block this write (the config is saved either way): the renderer asks
      // hive:lockStatus right after onboarding and shows the locked screen. t-562t: its Try again
      // is a real retry because the bootstrap RESUMES the steps under the lock it still holds —
      // not, as this comment said until t-562t, because the throw released a half-taken lock.
      const gate = openHiveServices();
      if (!gate.ok) console.error('[hive] bootstrap after onboarding refused:', gate.reason === 'error' ? gate.message : gate.reason);
    }
  } catch (e) {
    // Logged, never rethrown: the config IS saved, and saying otherwise would be a lie about the
    // one thing the operator asked for.
    console.error('[config] post-write side effect failed (the save itself succeeded):', e);
  }
  // t-787 R2: `next` is the RAW config — writeConfig returns the whole file — and this handler runs
  // on EVERY settings save, so returning it un-redacted handed the renderer every secret again the
  // moment it wrote anything. The local `next` above stays raw on purpose (the analytics and hive
  // bootstrap branches read real fields off it); only what CROSSES is redacted.
  return redactConfig(next);
});
// t-787 R2: both of these also end in a whole HarnessConfig — `setAgentTokenCap` returns the file
// it just wrote, and `writeConfig` always does. Found by enumerating the return position of every
// config producer in this file rather than by re-reading the three doors I had already named.
ipcMain.handle('config:setAgentTokenCap', (_evt, agentId: unknown, tokenCap: unknown): RedactedHarnessConfig =>
  redactConfig(setAgentTokenCap(agentId, tokenCap))
);
ipcMain.handle('config:ensureHome', (_evt, path: unknown) => {
  if (typeof path !== 'string' || path.length === 0) return { ok: false, error: 'invalid path' };
  return ensureHarnessHome(path);
});

// Change the harnessHome folder. Because every derived path (hive root, palace,
// sock, agent dirs) resolves lazily through getHome(), the only real work is
// optionally MOVING the existing hive + palace and relaunching so every service
// re-binds against the new root. mode: 'move' copies the data (old kept as a
// safety net), 'fresh' just re-points and bootstraps an empty home.
ipcMain.handle('config:changeHome', async (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { newHome?: unknown; mode?: unknown };
  if (typeof p.newHome !== 'string' || !p.newHome) return { ok: false, error: 'invalid newHome' };
  const mode: 'move' | 'fresh' = p.mode === 'fresh' ? 'fresh' : 'move';
  // expandTilde BEFORE resolve: both UI callers feed a folder-dialog result
  // (always absolute), but the hive picker's recents list can serve a literal
  // "~/…" persisted by a pre-#140 build — resolve() would anchor that at cwd
  // and the app would relaunch against a real directory named "~". Same
  // defence-in-depth-at-the-consumer rule as expandTilde's own doc.
  const newHome = resolve(expandTilde(p.newHome));
  const oldRaw = readConfig().harnessHome;
  const oldHome = oldRaw ? resolve(oldRaw) : null;

  // Guard against same-folder / nested-folder (a move would self-copy forever).
  if (oldHome) {
    if (newHome === oldHome) return { ok: false, error: 'That is already the current home folder.' };
    const a = newHome + sep, b = oldHome + sep;
    if (a.startsWith(b) || b.startsWith(a)) {
      return { ok: false, error: 'Pick a folder that is not inside (or a parent of) the current home.' };
    }
  }

  const ensured = ensureHarnessHome(newHome);
  if (!ensured.ok) return ensured;

  // Tear down everything bound to the OLD root before copying, so nothing writes
  // mid-copy — a live git commit into hive/.git would otherwise be copied as a
  // half-written object and corrupt the moved repo.
  try { clearMissionTimers(); } catch (e) { console.error('[changeHome] clearMissionTimers:', e); }
  try { clearContextTimers(); } catch (e) { console.error('[changeHome] clearContextTimers:', e); }
  try { stopWebhookDoneObserver(); } catch (e) { console.error('[changeHome] stopWebhookDoneObserver:', e); }
  try { stopEphemeralWorkerWatcher(); } catch (e) { console.error('[changeHome] stopWorkerWatcher:', e); }
  try { integrationBroker.stop(); } catch (e) { console.error('[changeHome] broker.stop:', e); }
  try { hive.stopRouter(); } catch (e) { console.error('[changeHome] stopRouter:', e); }
  try { hive.releaseLock(); } catch (e) { console.error('[changeHome] hive.releaseLock:', e); } // t-564: free the OLD home; bootstrapHiveServices acquires the new (or, on a failed move, the same) one fresh
  try { hookServer.stop(); } catch (e) { console.error('[changeHome] hookServer.stop:', e); }
  try { stopSlackServer(); } catch (e) { console.error('[changeHome] slack.stop:', e); }
  try { stopWebhookServer(); } catch (e) { console.error('[changeHome] webhook.stop:', e); }
  try { memory.stop(); } catch (e) { console.error('[changeHome] memory.stop:', e); }
  try { reflector.stop(); } catch (e) { console.error('[changeHome] reflector.stop:', e); }

  if (mode === 'move' && oldHome) {
    try {
      // roster.json + its backups ride along with hive/palace: the roster is the
      // renderer's half of the same state, and leaving it behind would move the
      // agents' sessions and memory to the new home while their names, notes and
      // worktree paths stayed at the old one.
      for (const sub of ['hive', 'palace', 'roster.json', 'roster-backups']) {
        const src = join(oldHome, sub);
        if (!existsSync(src)) continue;
        // cpSync copies the whole tree incl. .git and is cross-device safe (unlike
        // renameSync, which throws EXDEV across volumes). We COPY, never delete —
        // the old folder stays as a safety net the user removes manually.
        cpSync(src, join(newHome, sub), { recursive: true, force: true, dereference: false });
      }
    } catch (e) {
      // Copy failed: recover IN PLACE against the unchanged old home (config never
      // repointed) so the user loses nothing, and surface the error — no relaunch.
      bootstrapHiveServices();
      const cfg = readConfig();
      if (cfg.slackEnabled && cfg.slackSigningSecret) void startSlackServer();
      reconcileWebhookServer();
      return { ok: false, error: `Could not copy data: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  // Repoint config and relaunch so every service re-bootstraps against newHome.
  // (Identical recovery path to resetAll — relaunch is the clean re-bind.)
  allowQuit = true;
  writeConfig({ harnessHome: newHome });
  try { ptyManager.killAll(); } catch (e) { console.error('[changeHome] killAll:', e); }
  exitLog.setInitiator('relaunch', 'changeHome');
  app.relaunch();
  app.exit(0);
  return { ok: true as const }; // unreachable (process exits) — typed for the renderer
});

// ─── IPC: filesystem (sandboxed to a root) ──────────────────────────────────
// t-525 F2: the ROOT is main's to decide, not the renderer's. It must be one of the
// agents' cwds (or the hive root) — see fsRoots.ts for why harnessHome as a whole is
// not. Every refusal is logged, so a renderer probing for files leaves a trace.
const fsRootSources = {
  hiveRoot: () => hive.root(),
  registryCwds: () => Object.values(hive.registry().agents ?? {}).map((a) => a.cwd),
  ptyCwds: () => ptyManager.list().map((p) => p.cwd),
  rosterCwds: () => cwdsFromRoster(roster.read())
};
setCredentialRefusalLog((path, segment) => {
  try { hive.appendLog({ kind: 'fs-credential-refused', path: path.slice(0, 300), segment }); } catch { /* hive off */ }
});
function fsRootRefused(channel: string, root: unknown): { ok: false; error: string } | null {
  if (rootAllowed(root, allowedRoots(fsRootSources))) return null;
  try { hive.appendLog({ kind: 'fs-root-refused', channel, root: String(root).slice(0, 300) }); } catch { /* hive off */ }
  return { ok: false, error: 'root not allowed' };
}
ipcMain.handle('fs:listDir', (_evt, root: unknown, rel: unknown) => {
  if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
  const refused = fsRootRefused('fs:listDir', root); if (refused) return refused;
  return listDir(root, rel);
});
ipcMain.handle('fs:readFile', (_evt, root: unknown, rel: unknown) => {
  if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
  const refused = fsRootRefused('fs:readFile', root); if (refused) return refused;
  return readFileText(root, rel);
});
// Raw bytes for files the text reader refuses (images). The renderer cannot
// load them off disk itself — the CSP has no `file:` source and no file
// protocol is registered — so the bytes come through here and become a `blob:`
// URL on the other side. Same root confinement as every other fs handler.
ipcMain.handle('fs:readBinary', (_evt, root: unknown, rel: unknown) => {
  if (typeof root !== 'string' || typeof rel !== 'string') return { ok: false, error: 'invalid args' };
  const refused = fsRootRefused('fs:readBinary', root); if (refused) return refused;
  return readFileBinary(root, rel);
});
ipcMain.handle('fs:writeFile', (_evt, root: unknown, rel: unknown, content: unknown) => {
  if (typeof root !== 'string' || typeof rel !== 'string' || typeof content !== 'string') {
    return { ok: false, error: 'invalid args' };
  }
  const refused = fsRootRefused('fs:writeFile', root); if (refused) return refused;
  return writeFileText(root, rel, content);
});
// v0.3.4: existence check for the terminal ⌘-click markdown flow (metadata only).
ipcMain.handle('fs:statAbs', (_evt, p: unknown) => {
  if (typeof p !== 'string' || p.length > 4096 || p.includes('\0')) {
    return { exists: false, isFile: false, path: '' };
  }
  return statAbs(p);
});

/** Reveal a path in the OS file browser — Finder, Explorer, or whatever the
 *  Linux desktop registers. Backs ⌘-click on a terminal path we cannot open
 *  ourselves (an image, an archive, an unknown extension).
 *
 *  `showItemInFolder`, NEVER `shell.openPath`, for a file. The path arrives
 *  from agent output, and openPath hands an arbitrary file to its default
 *  application: a printed `installer.dmg` or `.desktop` would be one click from
 *  executing. Revealing only ever opens a file browser, so the worst an agent
 *  can achieve by printing a path is a window at a folder the user could
 *  already open themselves.
 *
 *  openPath IS used for a directory, and only after statAbs has confirmed it is
 *  one — a directory has no default application to launch, so the execution
 *  argument above does not apply, and revealing a folder inside its parent is
 *  not what "open this folder" means to anyone. */
ipcMain.handle('fs:revealPath', async (_evt, p: unknown) => {
  if (typeof p !== 'string' || !p.length || p.length > 4096 || p.includes('\0')) {
    return { ok: false, error: 'bad request' };
  }
  const st = await statAbs(p);
  if (!st.exists) return { ok: false, error: 'not found' };
  if (st.isFile) { shell.showItemInFolder(st.path); return { ok: true }; }
  const err = await shell.openPath(st.path);
  return err ? { ok: false, error: err } : { ok: true };
});

// ─── IPC: git ───────────────────────────────────────────────────────────────
ipcMain.handle('git:isRepo', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string') return false;
  return isRepo(cwd);
});

// The repo a cwd belongs to, following a linked worktree back to its main
// checkout — the renderer groups the agent roster by this.
ipcMain.handle('git:mainRepo', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string' || !cwd) return null;
  return mainRepoRoot(cwd);
});
ipcMain.handle('git:branch', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid cwd' };
  return getBranch(cwd);
});
ipcMain.handle('git:status', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid cwd' };
  return getStatus(cwd);
});
ipcMain.handle('git:log', (_evt, cwd: unknown, n: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid cwd' };
  const count = typeof n === 'number' ? Math.min(500, Math.max(1, n)) : 50;
  return getLog(cwd, count);
});
ipcMain.handle('git:branches', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid cwd' };
  return getBranches(cwd);
});
ipcMain.handle('git:aheadBehind', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid cwd' };
  return getAheadBehind(cwd);
});
ipcMain.handle('git:diff', (_evt, cwd: unknown, relPath: unknown) => {
  if (typeof cwd !== 'string' || typeof relPath !== 'string') {
    return { ok: false, error: 'invalid args' };
  }
  return getDiff(cwd, relPath);
});
// ─── v0.3.4: history / compare / checkout (git visualization) ───────────────
ipcMain.handle('git:logGraph', (_evt, cwd: unknown, n: unknown, skip: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid args' };
  const count = Math.min(500, Math.max(1, typeof n === 'number' ? n : 200));
  const off = Math.max(0, typeof skip === 'number' ? skip : 0);
  return getLogGraph(cwd, count, off);
});
ipcMain.handle('git:commitFiles', (_evt, cwd: unknown, sha: unknown) => {
  if (typeof cwd !== 'string' || typeof sha !== 'string') return { error: 'invalid args' };
  return getCommitFiles(cwd, sha);
});
ipcMain.handle('git:showFile', (_evt, cwd: unknown, rev: unknown, relPath: unknown) => {
  if (typeof cwd !== 'string' || typeof rev !== 'string' || typeof relPath !== 'string') {
    return { ok: false, error: 'invalid args' };
  }
  return getFileAtRev(cwd, rev, relPath);
});
ipcMain.handle('git:compareRefs', (_evt, cwd: unknown, base: unknown, head: unknown, mode: unknown) => {
  if (typeof cwd !== 'string' || typeof base !== 'string' || typeof head !== 'string') {
    return { error: 'invalid args' };
  }
  return compareRefs(cwd, base, head, mode === 'two' ? 'two' : 'three');
});
ipcMain.handle('git:worktrees', (_evt, cwd: unknown) => {
  if (typeof cwd !== 'string') return { error: 'invalid args' };
  return listWorktrees(cwd);
});
ipcMain.handle('git:checkout', async (_evt, cwd: unknown, ref: unknown, detach: unknown) => {
  if (typeof cwd !== 'string' || typeof ref !== 'string') return { ok: false, error: 'invalid args' };
  // Guard: never swap files under an actively-working agent. Objective signal
  // owned by main — any live pty whose cwd sits in this tree and emitted output
  // in the last 10s is treated as mid-run. (Idle-but-open terminals are fine:
  // checkoutRef additionally requires a clean tree, and TUIs redraw on fs
  // changes gracefully.)
  const busy = ptyManager.list().find((p) =>
    (p.cwd === cwd || p.cwd.startsWith(cwd.endsWith('/') ? cwd : `${cwd}/`)) &&
    Date.now() - p.lastOutputAt < 10_000
  );
  if (busy) {
    return { ok: false, error: `an agent is actively working in this repo (${busy.id}) — try again when it goes quiet` };
  }
  return checkoutRef(cwd, ref, detach === true);
});

// ─── IPC: roster mirror (shared between dev and a packaged build) ───────────
// The renderer's store is built synchronously at module load, before any async
// IPC could resolve, so the read is `ipcMain.on` + `returnValue` — one blocking
// round trip at boot, in exchange for the roster being correct on first paint
// instead of flashing an empty floor and then filling in.
// (`roster` itself is constructed earlier so HookServer can read standing goals.)
ipcMain.on('roster:readSync', (evt) => { evt.returnValue = roster.read(); });
ipcMain.on('config:homeSync', (evt) => { evt.returnValue = readConfig().harnessHome ?? null; });
// The UI language lives in the renderer's localStorage, not config — so main is
// TOLD it (i18n bootstrap on init + on every change) rather than reading it.
ipcMain.on('app:setLanguage', (_evt, lng) => {
  const before = currentMainLanguage();
  setMainLanguage(lng);
  // The app menu is built at startup, before the renderer has told main the
  // language (so it starts in English); rebuild it whenever the language changes.
  if (currentMainLanguage() !== before && readConfig().multiWindow) installAppMenu();
});
ipcMain.handle('roster:read', () => roster.read());
ipcMain.handle('roster:write', (_evt, snap: unknown) => roster.write(snap));

// ─── IPC: hive (multi-agent coordination) ───────────────────────────────────
ipcMain.handle('hive:registry', () => hive.registry());
// t-634: the renderer's read of the disk-derived profile caption (fleet.json's
// `profile` field, t-620b — roleless live agents only). Main rewrites the file
// every 8s; the renderer polls on a slow cadence, so this is a plain read of
// the latest snapshot. Read-only and never throws — the file may not exist yet
// before the first snapshot write.
ipcMain.handle('hive:fleet', () => {
  try {
    const root = hive.root();
    if (!root) return [];
    const snap = JSON.parse(readFileSync(join(root, 'fleet.json'), 'utf8')) as {
      agents?: Array<{ id?: unknown; profile?: unknown }>;
    };
    if (!Array.isArray(snap.agents)) return [];
    return snap.agents
      .filter((a) => a && typeof a.id === 'string' && typeof a.profile === 'string' && a.profile)
      .map((a) => ({ id: a.id as string, profile: a.profile as string }));
  } catch {
    return [];
  }
});
ipcMain.handle('hive:renameAgent', (_evt, id: unknown, name: unknown) => {
  if (typeof id !== 'string' || typeof name !== 'string') {
    return { ok: false, error: 'Invalid rename request' };
  }
  return hive.renameAgent(id, name);
});
ipcMain.handle('hive:setAgentHold', (_evt, id: unknown, hold: unknown) => {
  if (typeof id !== 'string' || typeof hold !== 'boolean') {
    return { ok: false, error: 'Invalid hold request' };
  }
  return hive.setAgentHold(id, hold);
});
ipcMain.handle('hive:board', () => hive.board());
// t-514 F2: the renderer's pollers (roster strip, floor, kanban, ask-me…) only read,
// and IPC copies the value anyway, so they get the cached parse.
ipcMain.handle('hive:tasks', () => hive.tasksShared());
// t-2004: the archive is READ-ONLY over IPC. Archiving is the app's own
// maintenance (see runTaskArchiveBeat); exposing a "move these now" verb would
// give the renderer a way to shrink the ledger on a user's click, which is a
// destructive act nobody asked a button for. Reading is what an operator needs:
// "where did t-123 go", and the board's own "show archived".
ipcMain.handle('hive:archivedTasks', () => hive.archivedTasks());
ipcMain.handle('hive:archivedTask', (_evt, id: unknown) =>
  (typeof id === 'string' ? hive.archivedTask(id) : null));
ipcMain.handle('hive:log', (_evt, n: unknown) => hive.logTail(typeof n === 'number' ? n : 200));
ipcMain.handle('hive:memory', (_evt, id: unknown) => (typeof id === 'string' ? hive.memory(id) : ''));
ipcMain.handle('hive:inbox', (_evt, id: unknown) => (typeof id === 'string' ? hive.inbox(id) : []));
// Voice read-layer: recent message CONTENT (inbox/outbox bodies), REDACTED
// main-side by hive.voiceMessages(). The renderer/voice layer never sees a raw
// body — secrets are stripped here, before the result crosses IPC.
ipcMain.handle('hive:messages', (_evt, opts: unknown) =>
  hive.voiceMessages(opts && typeof opts === 'object' ? (opts as Parameters<typeof hive.voiceMessages>[0]) : {})
);
// t-588 (Kelly's BLOCK): the Inbox EVERYONE feed's own reader — async, content-
// cached by message id, safe to poll every few seconds (see hive.ts's
// routedMessagesFeed doc comment). hive:messages/voiceMessages above is
// UNCHANGED and untouched by this — that one-off, full-rescan reader keeps
// serving the voice-briefing feature exactly as before.
ipcMain.handle('hive:routedMessagesFeed', (_evt, limit: unknown) =>
  hive.routedMessagesFeed(typeof limit === 'number' ? limit : 40)
);
/**
 * t-916: send a plain message to a paired team and say what happened, synchronously.
 *
 * Deliberately not `hive:send`: that returns the message, not whether routing accepted it, so a
 * renderer using it would show "sent" for something that was refused — which is the whole failure
 * this card exists to end.
 */
ipcMain.handle('teams:sendMessage', (_evt, to: unknown, subject: unknown, body: unknown, conversation: unknown) => {
  if (typeof to !== 'string' || !to.trim()) return { ok: false, error: 'no recipient' };
  if (typeof body !== 'string' || !body.trim()) return { ok: false, error: 'the message is empty' };
  if (!teamSendMessage) return { ok: false, error: 'Teams is off on this machine (Settings > Team)' };
  const refusal = teamSendMessage(to.trim(), typeof subject === 'string' ? subject : '', body,
    typeof conversation === 'string' ? conversation : undefined);
  return refusal === null ? { ok: true } : { ok: false, error: refusal };
});

ipcMain.handle('hive:send', (_evt, partial: Partial<HiveMessage>, from: unknown) => {
  if (!hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const sender = typeof from === 'string' ? from : 'system';
  const msg = hive.send(partial ?? {}, sender);
  // Count only what a PERSON sent. Every renderer surface that dispatches on a
  // human's behalf passes 'human' (Command Center dispatch, thread replies, ASK
  // ME answers); agent-to-agent traffic passes the agent id and would swamp the
  // number. Counted AFTER the send so a rejected message is never counted.
  if (sender === 'human') analytics.trackMessageSent('hive');
  return { ok: true, message: msg };
});
ipcMain.handle('hive:addTask', (_evt, task: unknown) => {
  if (!task || typeof task !== 'object' || Array.isArray(task)
    || typeof (task as { id?: unknown }).id !== 'string') {
    return { ok: false, error: 'invalid task' };
  }
  if (!hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
  return { ok: hive.addTask(task as HiveTask) };
});
/**
 * t-777 — the AskMe notices this machine still owes the god, rebuilt after a restart.
 *
 * The answer is on the card; whether WE told the god is local state, so it lives in a sidecar
 * beside `slack-done-notified.json` and never enters the shared humanQA schema (god's ruling, and
 * the measurement behind it: a floor package drops unknown entry keys on export and refuses them
 * on import). `askMeNotified.ts` holds the rules, including why the first run seeds.
 */
function askMeNotifiedPath(): string {
  return join(app.getPath('userData'), 'askme-notified.json');
}

function askMeNotifiedDeps(): AskMeNotifiedDeps {
  return {
    read: () => {
      try { return JSON.parse(readFileSync(askMeNotifiedPath(), 'utf8')) as { seeded?: boolean; notified?: unknown }; }
      catch { return null; } // absent or unreadable: "first run", which seeds rather than floods
    },
    write: (next) => {
      try { writeFileSync(askMeNotifiedPath(), JSON.stringify(next), { encoding: 'utf8', mode: 0o600 }); }
      catch (e) { console.error('[askme] could not record the notice marker:', e); }
    },
    // A ledger that cannot be read must stay `null` — the module treats that differently from an
    // empty one, deliberately, so a transient failure neither seeds a lie nor sweeps every mark.
    tasks: () => (hive.enabled() ? (hive.tasks() as { tasks?: unknown } | null) : null)
  };
}

ipcMain.handle('askme:pendingNotices', () => {
  try { return askMePendingNotices(askMeNotifiedDeps()); }
  catch (e) { console.error('[askme] pendingNotices:', e); return []; }
});

ipcMain.handle('askme:markNotified', (_evt, id: unknown, askedAt: unknown, index: unknown) => {
  if (typeof id !== 'string' || !id || typeof askedAt !== 'string' || typeof index !== 'number') {
    return { ok: false, error: 'invalid notice marker' };
  }
  try { markAskMeNotified(askMeNotifiedDeps(), id, askedAt, index); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});

/** The other half of the marker: this machine TRIED. An answer that reaches the ledger any other
 *  way (a floor package import, another machine) never passes through here, which is what stops it
 *  becoming a notice nobody ever owed. */
ipcMain.handle('askme:markAttempted', (_evt, id: unknown, askedAt: unknown, index: unknown) => {
  if (typeof id !== 'string' || !id || typeof askedAt !== 'string' || typeof index !== 'number') {
    return { ok: false, error: 'invalid notice marker' };
  }
  try { markAskMeAttempted(askMeNotifiedDeps(), id, askedAt, index); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});

ipcMain.handle('hive:patchTask', (_evt, id: unknown, patch: unknown) => {
  if (typeof id !== 'string' || !id || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'invalid task patch' };
  }
  if (!hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const ok = hive.patchTask(id, patch as Partial<Omit<HiveTask, 'id'>>);
  // t-951 (2): the human answering, dismissing or closing a stuck-terminal card is the human saying
  // "I know" — pause that agent until they resume it, so the watchdog stops typing at it and no
  // further card is opened. Only this IPC (the human's UI) counts; god's own ledger edits do not.
  const wedged = ok ? wedgeCardAgent(id) : null;
  const response = wedged ? humanWedgeResponse(patch) : null;
  if (wedged && response) setDeliveryPause(wedged, true, response === 'answered' ? 'wedge-answered' : 'wedge-dismissed');
  return { ok };
});
ipcMain.handle('hive:deleteTask', (_evt, id: unknown) => {
  if (typeof id !== 'string' || !id) return { ok: false, error: 'invalid task id' };
  if (!hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
  const ok = hive.deleteTask(id);
  // t-951 (2): dismissing the card off the kanban is a dismissal too.
  const wedged = ok ? wedgeCardAgent(id) : null;
  if (wedged) setDeliveryPause(wedged, true, 'wedge-dismissed');
  return { ok };
});
// t-556a: the renderer's two boot events (App has its config; the hive picker waits),
// so the next slow boot says where it waited. Only those two kinds, no free text.
/** t-560: the home as main found it at boot (before bootstrapHiveServices), and the hive
 *  saved in Settings, for the renderer's startup decision (src/shared/hiveAtStartup.ts). */
let startupHomeProbe: HiveProbe | null = null;
ipcMain.handle('hive:startupProbe', () => {
  const pref = normalizeHiveAtStartup(readConfig().hiveAtStartup);
  return { current: startupHomeProbe, pinned: pref.mode === 'hive' ? probeHive(pref.home) : null };
});
/** t-564: is the CURRENT home's hive lock ours? Re-attempts every call (never just a
 *  cached read) — `bootstrapHiveServices()` skips once the lock is ours AND its services are
 *  up, so the common case is a one-line no-op; a still-refused hive is retried fresh, which is
 *  exactly what "Try again" on the locked screen needs, and it is also the FIRST check
 *  the renderer makes (the boot-time attempt at app.whenReady already ran, but this is
 *  what tells the renderer, and what post-relaunch "skip the picker once" waits on). */
/** t-562m/t-562t: bootstrapHiveServices, with a THROW turned into a gate the locked screen
 *  shows. The lock is KEPT (t-562t): the services that already started are not lock-gated, so
 *  freeing it would let a second instance take the hive alongside them — two routers. Its Try
 *  again RESUMES the remaining steps under the lock we still hold. */
function openHiveServices(): HiveOpenGate {
  return openHiveGuarded(bootstrapHiveServices, (e) => console.error('[hive] bootstrap failed:', e));
}
ipcMain.handle('hive:lockStatus', (): HiveOpenGate => openHiveServices());
ipcMain.handle('hive:bootEvent', (_evt, kind: unknown) => {
  if (!isBootEventKind(kind)) return { ok: false };
  try { hive.appendLog({ kind }); } catch { /* hive off */ }
  return { ok: true };
});
ipcMain.handle('hive:setArchived', (_evt, id: unknown, archived: unknown) => {
  if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
  if (!hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
  hive.setArchived(id, archived === true);
  return { ok: true };
});
// t-496: delete an agent directly. Roster backup first, then its registry entry,
// then (only when asked) its own hive folder, minus the engine config homes.
const agentDeleteDeps: AgentDeleteDeps = {
  hiveRoot: () => hive.root(),
  registry: () => hive.registry(),
  removeRegistryEntry: (id) => hive.removeAgentRecord(id),
  backupNow: (reason) => roster.backupNow(reason)
};
ipcMain.handle('hive:deletePreview', (_evt, id: unknown) => previewAgentDelete(agentDeleteDeps, id));
ipcMain.handle('hive:deleteAgent', (_evt, id: unknown, deleteFolder: unknown) => {
  const r = deleteAgentRecord(agentDeleteDeps, id, deleteFolder === true);
  if (r.ok) hive.commit(`hive: delete ${String(id)}`);
  if (r.ok && typeof id === 'string') hookServer.forgetAgent(id); // t-392c: drop its 'Unknown' run
  return r;
});
// t-392d: the agents still degraded, for a renderer that loads after their hive:degraded fired.
ipcMain.handle('hive:degradedAgents', () => hive.degradedAgents());
ipcMain.handle('hive:patchAgentRole', (_evt, id: unknown, role: unknown) => {
  if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
  if (typeof role !== 'string') return { ok: false, error: 'invalid role' };
  if (!hive.enabled()) return { ok: false, error: 'hive disabled (no harnessHome)' };
  return hive.patchAgentRole(id, role);
});

// ─── IPC: Settings hero payload (remote data, cached) ───────────────────────
/** Plan copy and sponsor, fetched from the repo so they can change without a
 *  release. Validated in shared/heroPayload before it reaches the renderer. */
ipcMain.handle('hero:payload', async (_evt, force: unknown) =>
  loadHero(join(app.getPath('userData'), 'hero.json'), { force: force === true }));

// ─── IPC: skills (installed locally, and the browsable catalog) ─────────────
/** Skills the CLIs on this machine can already use. Scans the registered repos
 *  plus the agent's own cwd, so a project-scoped skill shows up where it applies. */
ipcMain.handle('skills:local', (_evt, cwd: unknown): LocalSkill[] => {
  const cfg = readConfig();
  const cwds = [
    ...(typeof cwd === 'string' && cwd ? [cwd] : []),
    ...(cfg.registeredRepos ?? [])
  ];
  try {
    // t-837: every known profile's skills root, not just the builtin one — a cuenta-2 agent's skills
    // live under ITS config dir and were invisible here.
    return listLocalSkills({ cwds, bundledDir: skillsResourceDir(), configDirs: knownClaudeConfigDirs() });
  } catch (e) {
    console.error('[skills] local scan failed:', e);
    return [];
  }
});
/** The skills catalog, parsed from its README and cached in userData.
 *  `force` is the explicit refresh button; everything else is served from a
 *  day-old cache so opening the tab never waits on the network. */
ipcMain.handle('skills:catalog', async (_evt, force: unknown) => {
  const cachePath = join(app.getPath('userData'), 'skill-catalog.json');
  return loadCatalog(cachePath, { force: force === true });
});

/** Install one catalog skill into ~/.claude/skills. Structured refusals, never a
 *  throw: the UI distinguishes "not installable" from "install failed". */
ipcMain.handle('skills:install', async (_evt, url: unknown, name: unknown) => {
  if (typeof url !== 'string' || typeof name !== 'string') {
    return { ok: false as const, error: 'bad request' };
  }
  return installSkill(url, name);
});
/** t-762 B2: install one CURATED entry by id — pinned to its commit and checked
 *  against its sha256 before anything is written. The pin comes from the shipped
 *  catalog, never from the renderer, so a caller cannot ask for an unpinned one. */
/** t-762 B6: the apps this product pins but never installs, with their declared cost and whether this machine
 *  has room for it. The free-space figure is read HERE (statfs on the user's home, where such a download would
 *  land); a failure to read it becomes `null`, which the view turns into "could not tell" rather than "fits". */
ipcMain.handle('skills:onDemandApps', () => {
  const read = readCuratedCatalog(skillCatalogPath());
  if (!read.ok) return { ok: false as const, error: 'the shipped catalog was refused' };
  let free: number | null = null;
  try {
    const st = statfsSync(homedir());
    free = st.bavail * st.bsize;
  } catch {
    free = null;
  }
  return { ok: true as const, apps: onDemandAppViews(read.catalog, free) };
});

/** t-769: the curated third-party skills that ship inside this app, each with the terms it carries and the
 *  switch position the spawn path will actually honour. Consent is read from the SAME config field
 *  (`skillDefaults`) that vendoredSkillAction() consults, so the list cannot show a state the next spawn
 *  disagrees with. A catalog that will not validate yields no rows at all — the same fail-closed answer
 *  vendoredSkillsIndex() gives, because with no catalog there is no id the user could have consented to. */
ipcMain.handle('skills:curatedSkills', () => {
  const read = readCuratedCatalog(skillCatalogPath());
  if (!read.ok) return { ok: false as const, error: 'the shipped catalog was refused' };
  return { ok: true as const, skills: curatedSkillViews(read.catalog, readConfig().skillDefaults) };
});

/** t-769: turn one curated skill on or off, by catalog id. This writes the consent B3 enforces; it does not
 *  fetch anything. The id must be one the shipped catalog names — a renderer cannot invent an id and have it
 *  persisted, or config would carry consent for something no catalog ever offered. */
ipcMain.handle('skills:setCuratedEnabled', (_evt, id: unknown, enabled: unknown) => {
  if (typeof id !== 'string' || !id || typeof enabled !== 'boolean') return { ok: false as const, error: 'bad request' };
  const read = readCuratedCatalog(skillCatalogPath());
  if (!read.ok) return { ok: false as const, error: 'the shipped catalog was refused' };
  const entry = read.catalog.entries.find((e) => e.id === id && e.kind === 'skill' && e.delivery === 'vendored');
  if (!entry) return { ok: false as const, error: 'no curated skill with that id' };
  // A patch, not the whole config: writeConfig merges, so writing back every field this handler happened to
  // read would also write back anything changed elsewhere since that read.
  const next = { ...(readConfig().skillDefaults ?? {}), [id]: { enabled } };
  // Ryan's t-769 first pass: writeConfig THROWS when the save fails (a full disk, a read-only home), and an
  // ipcMain handler that throws makes invoke() REJECT. The renderer's error state only ever saw a resolved
  // { ok: false }, so a real ENOSPC reached the user as a click that did nothing and said nothing. A refusal
  // this side of the bridge is a value, not an exception — the transport is not the place to learn the disk
  // is full.
  try {
    writeConfig({ skillDefaults: next });
  } catch (e) {
    return { ok: false as const, error: `could not save that choice: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { ok: true as const, skills: curatedSkillViews(read.catalog, next) };
});

ipcMain.handle('skills:installCurated', async (_evt, id: unknown) => {
  if (typeof id !== 'string' || !id) return { ok: false as const, error: 'bad request' };
  return installCuratedSkill(id, skillCatalogPath());
});
/** Delete an installed skill. The guard rails live in uninstallSkill — it refuses
 *  any path it cannot prove is a skill folder inside a skills root. */
ipcMain.handle('skills:uninstall', (_evt, path: unknown) => {
  if (typeof path !== 'string') return { ok: false as const, error: 'bad request' };
  const cfg = readConfig();
  // t-837: the guard has to recognise every profile's root, or a cuenta-2 skill cannot be removed
  // from the screen that shows it.
  return uninstallSkill(path, { cwds: cfg.registeredRepos ?? [], configDirs: knownClaudeConfigDirs() });
});
/** Reveal a skill on disk. `openExternal` is deliberately https-only, so a
 *  file:// URL cannot (and should not) be smuggled through it. */
ipcMain.handle('skills:reveal', (_evt, path: unknown) => {
  if (typeof path !== 'string' || !path.trim()) return { ok: false, error: 'bad request' };
  const skillRoots = [join(homedir(), '.claude', 'skills'), join(homedir(), '.config', 'opencode'), ...(readConfig().registeredRepos ?? [])];
  // t-536: containment is checked after realpath on the path AND the roots (t-525 F4's helpers), not only
  // lexically, so a symlink inside a root that points out is refused. Same roots as before, none added.
  const target = skillRevealTarget(path, skillRoots);
  if (!target) return { ok: false, error: 'outside a managed skills directory' };
  shell.showItemInFolder(target);
  return { ok: true };
});
/** t-535: "who has what" for the Pro skills grid: each agent cwd's own skills.
 *  Read-only, and only for cwds main itself counts as agent roots (t-525
 *  allowedRoots: the hive root and every agent's cwd). Anything else is dropped
 *  and logged, so the renderer cannot point this at an arbitrary folder. */
ipcMain.handle('skills:perCwd', (_evt, cwds: unknown) => {
  if (!Array.isArray(cwds)) return [];
  const roots = allowedRoots(fsRootSources);
  const ok: string[] = [];
  for (const c of cwds.slice(0, 64)) {
    if (typeof c !== 'string' || !c || c.length > 4096) continue;
    if (rootAllowed(c, roots)) ok.push(c);
    else {
      try { hive.appendLog({ kind: 'fs-root-refused', channel: 'skills:perCwd', root: c.slice(0, 300) }); } catch { /* hive off */ }
    }
  }
  try {
    return skillsPerCwd(ok, skillsResourceDir());
  } catch (e) {
    console.error('[skills] per-cwd scan failed:', e);
    return [];
  }
});

// ─── IPC: setup catalog (which external tools are actually here) ────────────
/**
 * Probe every catalog row against THIS machine.
 *
 * Presence is a PATH resolution, not a spawn: running each candidate to read a
 * --version would be a dozen process launches on every panel open, and several of
 * these CLIs boot a TUI when invoked bare. `resolveCommand` returns its input
 * unchanged when it finds nothing, so "resolved to a real, existing path that is
 * not just the bare name" is the found test.
 *
 * mempalace is the one row that does NOT come from PATH: the memory subsystem
 * already resolves it (including uv/pip locations PATH may not carry for a
 * Finder-launched app) and knows whether the palace is initialised, so it is
 * authoritative and reused rather than re-probed differently here.
 */
ipcMain.handle('tools:status', (): ToolStatus[] => {
  const win = process.platform === 'win32';
  const mem = (() => { try { memory.resetBinCache(); return memory.status(); } catch { return null; } })();
  return toolCatalog().map((spec): ToolStatus => {
    const installCommand = win ? spec.install.win32 : spec.install.posix;
    if (spec.id === 'mempalace') {
      return {
        ...spec,
        installCommand,
        found: !!mem?.available,
        path: mem?.bin ?? null,
        detail: mem?.available
          ? (mem.initialized ? mainT('mainUi.palaceInitialised') : mainT('mainUi.palaceNotBuilt'))
          : undefined
      };
    }
    if (!spec.bin) return { ...spec, installCommand, found: false, path: null };
    let path: string | null = null;
    try {
      const resolved = resolveCliCommand(spec.bin);
      if (resolved !== spec.bin && existsSync(resolved)) path = resolved;
    } catch { /* a probe must never take the panel down */ }
    return { ...spec, installCommand, found: !!path, path };
  });
});

// ─── IPC: harness-managed Codex CLI update (t-2138 A) ───────────────────────
/** Run a CLI to completion, capturing output. Main process only — never inside an agent sandbox.
 *  Windows: npm/codex are .cmd shims, which spawn refuses without a shell. */
function runCapture(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolveRun) => {
    let out = '';
    let done = false;
    const finish = (code: number | null): void => { if (!done) { done = true; resolveRun({ code, out: out.slice(-8000) }); } };
    try {
      const child = spawn(resolveCliCommand(cmd), args, { shell: process.platform === 'win32', windowsHide: true, env: process.env });
      child.stdout?.on('data', (d) => { out += String(d); });
      child.stderr?.on('data', (d) => { out += String(d); });
      child.on('error', (e) => { out += String(e); finish(null); });
      child.on('close', (code) => finish(code));
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } out += '\n[timed out]'; finish(null); }, timeoutMs);
    } catch (e) { out += String(e); finish(null); }
  });
}

/** Every live Codex agent, with what the update needs to know about it. */
function codexAgentStates(now = Date.now()): CodexAgentState[] {
  const reg = hive.registry();
  const out: CodexAgentState[] = [];
  for (const [agentId, a] of Object.entries(reg.agents)) {
    if (a?.archived || inferAgentProvider(undefined, a?.provider) !== 'codex') continue;
    const ptyId = ptyForAgent(agentId);
    if (!ptyId) continue;
    const last = ptyManager.lastOutputAt(ptyId) ?? 0;
    out.push({
      agentId,
      name: a?.name ?? agentId,
      idle: last > 0 && now - last >= WORKER_WAKE_IDLE_MS,
      // A paused or halted agent is never stopped here: forceStopPty would lift the human's own hold
      // (Kelly §0 on UNSTICK). It is reported as skipped and keeps the old binary until respawned.
      restartable: !restartPorts.isWorker(ptyId) && !restartPorts.hasWorktree(ptyId) && !!restartPorts.ownerOf(ptyId)
        && !(() => { const c = control.snapshot(agentId); return c.paused || c.halted; })()
    });
  }
  return out;
}

async function codexUpdateStatus(): Promise<{ installed: string | null; latest: string | null; plan: ReturnType<typeof planCodexUpdate> }> {
  const [v, l] = await Promise.all([runCapture('codex', ['--version'], 20_000), runCapture('npm', ['view', CODEX_NPM_PACKAGE, 'version'], 30_000)]);
  const installed = v.code === 0 ? parseCodexVersion(v.out) : null;
  const latest = l.code === 0 ? parseCodexVersion(l.out) : null;
  return { installed, latest, plan: planCodexUpdate(installed, latest, codexAgentStates()) };
}

/** t-2138 (B): the installed Codex CLI's own model list. Read from models_cache.json (the CLI
 *  refreshes it on start) in the user's ~/.codex and every worker's CODEX_HOME; the newest CLI's
 *  copy wins. No credential and no network: a file the CLI already wrote. */
ipcMain.handle('codex:liveModels', (): LiveCodexCatalog | null => {
  const files = [join(homedir(), '.codex', 'models_cache.json')];
  const root = hive.root();
  if (root) {
    try { for (const id of readdirSync(join(root, 'agents'))) files.push(join(root, 'agents', id, '.codex', 'models_cache.json')); } catch { /* no agents dir */ }
  }
  const cats: LiveCodexCatalog[] = [];
  for (const f of files) {
    try { if (existsSync(f)) { const c = parseCodexModelsCache(readFileSync(f, 'utf8')); if (c) cats.push(c); } } catch { /* unreadable: skip */ }
  }
  return pickNewestCatalog(cats, compareVersions);
});

let codexUpdateRunning = false;
ipcMain.handle('codex:updateStatus', () => codexUpdateStatus());
ipcMain.handle('codex:update', async () => {
  if (codexUpdateRunning) return { ok: false, error: 'an update is already running' };
  codexUpdateRunning = true;
  try {
    const st = await codexUpdateStatus();
    if (st.plan.action !== 'update' || !st.latest) return { ok: st.plan.action === 'none', ...st, error: st.plan.action === 'wait' ? st.plan.reason : undefined };
    // Stop every restartable Codex agent FIRST (Windows cannot replace a running codex.exe), then
    // install, then respawn each one RESUMING its session (the same renderer path as UNSTICK's rung).
    const stopped: Array<{ agentId: string; ptyId: string; owner: Electron.WebContents }> = [];
    for (const agentId of st.plan.restart) {
      const ptyId = restartPorts.ptyFor(agentId);
      const owner = ptyId ? restartPorts.ownerOf(ptyId) : null;
      if (!ptyId || !owner) continue;
      const r = await restartPorts.forceStop(ptyId);
      if (r.ok) stopped.push({ agentId, ptyId, owner });
    }
    const inst = await runCapture('npm', codexInstallArgs(st.latest), 10 * 60_000);
    const after = parseCodexVersion((await runCapture('codex', ['--version'], 20_000)).out);
    for (const s of stopped) {
      try { if (!s.owner.isDestroyed()) s.owner.send('agent:unstickRestart', { ptyId: s.ptyId, agentId: s.agentId }); } catch { /* window gone: recover button */ }
    }
    const ok = inst.code === 0 && after === st.latest;
    hive.appendLog({ kind: 'codex-update', ok, from: st.installed, to: st.latest, installed: after, restarted: stopped.map((s) => s.agentId), skipped: st.plan.skipped, ...(ok ? {} : { output: inst.out.slice(-1500) }) });
    return { ok, installed: after, latest: st.latest, restarted: stopped.map((s) => s.agentId), skipped: st.plan.skipped, ...(ok ? {} : { error: inst.out.slice(-1500) || 'npm install failed' }) };
  } finally { codexUpdateRunning = false; }
});

// ─── IPC: semantic memory (MemPalace CLI) ───────────────────────────────────
// refresh() = resetBinCache + an idempotent start(). The poll is the one thing
// that reliably notices mempalace being installed after boot, so it is what arms
// the mine loop that boot's start() had to skip — otherwise the pill reads
// "getting ready" until the app is restarted.
ipcMain.handle('hive:memoryStatus', () => memory.refresh());
ipcMain.handle('hive:searchMemory', (_evt, query: unknown, wing: unknown) => {
  if (typeof query !== 'string' || !query.trim()) return { ok: false, output: '', error: 'empty query' };
  return memory.search(query, { wing: typeof wing === 'string' ? wing : undefined });
});
ipcMain.handle('hive:memoryWakeUp', (_evt, wing: unknown) =>
  memory.wakeUp(typeof wing === 'string' ? wing : undefined));
ipcMain.handle('hive:mineNow', () => { memory.mineNow(); return { ok: true }; });
// Condense memory.md on demand: an explicit id condenses that one agent (skips
// the size trigger — a "condense now" button); no id runs a full threshold scan.
ipcMain.handle('memory:reflectNow', (_evt, id: unknown) =>
  reflector.reflectNow(typeof id === 'string' && id ? id : undefined));

// ─── IPC: enterprise Knowledge Graph (multimodal context for agents) ─────────
ipcMain.handle('kg:status', () => knowledge.status());
ipcMain.handle('kg:list', () => knowledge.list());
ipcMain.handle('kg:search', (_evt, query: unknown, limit: unknown) => {
  if (typeof query !== 'string' || !query.trim()) return [];
  return knowledge.search(query, typeof limit === 'number' ? limit : undefined);
});
ipcMain.handle('kg:get', (_evt, id: unknown) =>
  (typeof id === 'string' && id ? knowledge.get(id) : null));
ipcMain.handle('kg:remove', (_evt, id: unknown) =>
  ({ ok: typeof id === 'string' && id ? knowledge.remove(id) : false }));
// Ingest one or more files from disk. Best-effort per file; returns per-file
// results so the UI can report partial success.
ipcMain.handle('kg:ingestFiles', (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { paths?: unknown; tags?: unknown };
  const paths = Array.isArray(p.paths) ? p.paths.filter((x): x is string => typeof x === 'string') : [];
  const tags = Array.isArray(p.tags) ? p.tags.filter((x): x is string => typeof x === 'string') : undefined;
  // t-525 F5: the same root policy as fs:* — each path must lie under an allowed root.
  // (kg:addFiles, whose paths come from main's own picker, is unaffected.)
  const roots = allowedRoots(fsRootSources);
  const results = paths.map((srcPath) => {
    if (!pathAllowed(srcPath, roots)) {
      try { hive.appendLog({ kind: 'fs-root-refused', channel: 'kg:ingestFiles', root: srcPath.slice(0, 300) }); } catch { /* hive off */ }
      return { ok: false as const, srcPath, error: 'path not allowed' };
    }
    try {
      const r = knowledge.ingestFile(srcPath, { tags });
      return { ok: true as const, srcPath, docId: r.docId, chunkCount: r.chunkCount };
    } catch (e) {
      return { ok: false as const, srcPath, error: e instanceof Error ? e.message : String(e) };
    }
  });
  return { results };
});
// Open a multi-file picker and ingest the chosen artifacts in one round-trip.
ipcMain.handle('kg:addFiles', async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  if (!win) return { ok: false as const, error: 'no window' };
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    title: mainT('mainUi.addDocsTitle')
  });
  if (res.canceled || res.filePaths.length === 0) return { ok: false as const, error: 'cancelled' };
  const results = res.filePaths.map((srcPath) => {
    try {
      const r = knowledge.ingestFile(srcPath);
      return { ok: true as const, srcPath, docId: r.docId, chunkCount: r.chunkCount };
    } catch (e) {
      return { ok: false as const, srcPath, error: e instanceof Error ? e.message : String(e) };
    }
  });
  return { ok: true as const, results };
});

// ─── IPC: composer attachments (images + arbitrary files, attached by PATH) ──
// The message queue pipes raw text into a Claude CLI PTY, so attachments travel
// as a file PATH the agent reads with its Read tool (same convention as Slack).
// Picker offers an Images group + All Files.
ipcMain.handle('dialog:attachFiles', async (evt) => {
  const win = BrowserWindow.fromWebContents(evt.sender);
  if (!win) return { ok: false as const, error: 'no window' };
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    title: mainT('mainUi.attachTitle'),
    filters: [
      { name: mainT('mainUi.filterImages'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'tiff', 'avif'] },
      { name: mainT('mainUi.filterAllFiles'), extensions: ['*'] }
    ]
  });
  if (res.canceled || res.filePaths.length === 0) return { ok: false as const, error: 'cancelled' };
  return { ok: true as const, files: res.filePaths.map((p) => ({ path: p, name: basename(p) })) };
});

// Persist the current native clipboard image to a temp PNG so a pasted
// screenshot can be attached by PATH. Returns an error result when the
// clipboard holds no image (e.g. a normal text paste).
ipcMain.handle('clipboard:saveImage', async () => {
  try {
    const img = clipboard.readImage();
    if (img.isEmpty()) return { ok: false as const, error: 'no image in clipboard' };
    const dir = join(app.getPath('temp'), 'cth-pastes');
    mkdirSync(dir, { recursive: true });
    const name = `paste-${Date.now()}.png`;
    const dest = join(dir, name);
    writeFileSync(dest, img.toPNG());
    return { ok: true as const, file: { path: dest, name } };
  } catch (e) {
    return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
  }
});

// ─── IPC: command history (SQLite — every prompt submitted to an agent) ──────
ipcMain.handle('history:add', (_evt, payload: unknown) => {
  const p = (payload ?? {}) as { agentId?: unknown; cwd?: unknown; text?: unknown };
  if (typeof p.agentId !== 'string' || typeof p.text !== 'string') return { ok: false, error: 'invalid args' };
  try {
    persist.addHistory({ agentId: p.agentId, cwd: typeof p.cwd === 'string' ? p.cwd : null, text: p.text });
    return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});
ipcMain.handle('history:list', (_evt, agentId: unknown, limit: unknown) =>
  persist.listHistory(
    typeof agentId === 'string' && agentId ? agentId : undefined,
    typeof limit === 'number' ? limit : undefined
  ));
ipcMain.handle('history:search', (_evt, query: unknown, limit: unknown) =>
  persist.searchHistory(typeof query === 'string' ? query : '', typeof limit === 'number' ? limit : undefined));

// ─── IPC: quit confirmation ─────────────────────────────────────────────────
/** Tear the harness down and quit. Shared by the hard "kill all & quit" path
 *  and the closing-time conclusion (after the god confirmed the floor saved). */
function teardownAndQuit(): void {
  allowQuit = true;
  quitGuard.markClosing(); // t-554: a terminal that exits from here on is not archived
  exitLog.setInitiator('teardownAndQuit'); // t-570: only if nothing earlier (signal, user, ...) claimed it
  exitLog.teardown(ptyManager.list().length, callerFrame());
  // Each teardown step is best-effort: a throw here (e.g. a dying child or a
  // half-torn-down socket) must never abort the quit or pop a crash dialog.
  try { clearMissionTimers(); } catch (e) { console.error('[quit] clearMissionTimers:', e); }
  try { clearContextTimers(); } catch (e) { console.error('[quit] clearContextTimers:', e); }
  try { stopWebhookDoneObserver(); } catch (e) { console.error('[quit] stopWebhookDoneObserver:', e); }
  try { stopEphemeralWorkerWatcher(); } catch (e) { console.error('[quit] stopWorkerWatcher:', e); }
  try { stopAstralIdleVerify(); } catch (e) { console.error('[quit] stopAstralIdleVerify:', e); } // t-2062 S9
  try { integrationBroker.stop(); } catch (e) { console.error('[quit] broker.stop:', e); }
  try { hive.stopRouter(); } catch (e) { console.error('[quit] stopRouter:', e); }
  try { hive.flushCommitsSync(); } catch (e) { console.error('[quit] flushCommitsSync:', e); } // t-731 S1: what is still queued, before the lock is freed
  try { hive.releaseLock(); } catch (e) { console.error('[quit] hive.releaseLock:', e); } // t-564: free the hive for the next opener
  try { hookServer.stop(); } catch (e) { console.error('[quit] hookServer.stop:', e); }
  try { telemetry.stop(); } catch (e) { console.error('[quit] telemetry.stop:', e); }
  // t-753: stop the background parse, write the cache. It sits BELOW hive.releaseLock() only because t564 pins releaseLock() within 1200
  // characters of `function teardownAndQuit()`: a layout guard, not a rule about order. The write is atomic (tmp + rename) and every loaded
  // entry is re-checked by size/mtime/fingerprint, so a next instance starting while this one writes can at worst see a superseded file.
  try { closeUsageIndex(); } catch (e) { console.error('[quit] closeUsageIndex:', e); }
  try { stopSlackServer(); } catch (e) { console.error('[quit] slack.stop:', e); }
  try { stopWebhookServer(); } catch (e) { console.error('[quit] webhook.stop:', e); }
  try { memory.stop(); } catch (e) { console.error('[quit] memory.stop:', e); }
  try { reflector.stop(); } catch (e) { console.error('[quit] reflector.stop:', e); }
  try { persist.close(); } catch (e) { console.error('[quit] persist.close:', e); }
  // t-2062 S9: close every ASTRAL store this process opened — its watcher threads and its store
  // lock. It sits with the other resource closers and above killAll, so the next opener finds the
  // store free. Best-effort inside, like everything here: never aborts the quit.
  try { closeAstralBackends((e) => hive.appendLog(e)); } catch (e) { console.error('[quit] closeAstralBackends:', e); }
  try { hive.stopAllProxyBridges(); } catch (e) { console.error('[quit] stopAllProxyBridges:', e); }
  try { ptyManager.killAll(); } catch (e) { console.error('[quit] killAll:', e); }
  app.quit();
}
ipcMain.handle('app:confirmClose', () => {
  closingTime.cancel(); // a hard quit overrides a closing time in progress
  exitLog.setInitiator('user', 'confirmClose');
  teardownAndQuit();
});
ipcMain.handle('app:cancelClose', () => {
  // The modal closes on the renderer side. The one thing main owes anybody here
  // is the truth about a restart-to-install: if this quit was one, it has just
  // been called off, and whoever is waiting on it needs to hear that rather than
  // sit disabled forever waiting for a process that is not going to die.
  abortPendingRestart();
});

// Open a new floor (independent office window). Gated by the multiWindow flag
// inside openFloor(); returns whether a window opened so a renderer button can
// reflect availability. The app-menu "New Floor" item calls openFloor() directly.
ipcMain.handle('window:newFloor', () => {
  const win = openFloor();
  return { ok: win != null };
});

// ─── IPC: closing time (graceful, data-loss-free shutdown) ──────────────────
// The third quit-dialog button. The god broadcasts closing time, every worker
// saves its memory and ACKs, the god concludes with CLOSING-TIME-COMPLETE —
// only then does the harness tear down. See closingTime.ts for the protocol.
const closingTime = new ClosingTimeController(
  hive,
  // Roster source: agents with a live PTY right now (ptyToAgent is pruned on
  // every teardown). The registry alone would include ghost workers from
  // sessions that ended with a hard quit — never archived, never able to ACK.
  () => [...new Set(ptyToAgent.values())],
  () => liveWebContents(),
  () => { exitLog.setInitiator('closing-time'); teardownAndQuit(); },
  // #7C.2 steering — the graceful interrupt that reaches deeply busy agents
  // at their next hook boundary instead of waiting for a Stop.
  control,
  availability // t-620a: steered workers read NOT ACCEPTING until the protocol ends
);
// t-624b: god's UNSTICK action (unstick.ts): resend the new shift, or restart the session.
// t-2138: the same restart ports UNSTICK's rung builds below (kept as its own literal there, unchanged),
// for the Codex CLI update, which must stop every Codex agent BEFORE npm replaces the binary and
// respawn them, resuming, AFTER — so it cannot use makeRestart's stop-then-respawn in one step.
const restartPorts = {
  ptyFor: ptyForAgent,
  isWorker: (ptyId: string) => liveWorkers.has(ptyId),
  hasWorktree: (ptyId: string) => worktreePaths.has(ptyId),
  // Kelly (R3): the pty's owner window, read before the stop drops the session. No recorded owner = the
  // default sink, the primary window, the same place its output goes; a destroyed owner = none.
  ownerOf: (ptyId: string) => { const o = ptyManager.ownerOf(ptyId); return o ? (o.isDestroyed() ? null : o) : liveWebContents(); },
  forceStop: forceStopPty
};
const unstick = new UnstickController({
  godId: () => hive.registry().godId,
  isAgent: (id) => !!hive.registry().agents[id],
  signals: (id) => agentStuckSignals(id),
  closingActive: () => closingTime.isActive(),
  resend: (id) => closingTime.resendNewShift(id),
  // Stop the tree (verified, steers cleared) and let the OWNING window respawn it RESUMING the session, the
  // same path as the sleep auto-revive. Refused BEFORE any stop when the respawn could not happen, or when
  // the stop would take something with it (teardownPty removes an isolated worktree; a worker is ephemeral).
  restart: makeRestart({
    ptyFor: ptyForAgent,
    isWorker: (ptyId) => liveWorkers.has(ptyId),
    hasWorktree: (ptyId) => worktreePaths.has(ptyId),
    // Kelly (R3): the pty's owner window, read before the stop drops the session. No recorded owner = the
    // default sink, the primary window, the same place its output goes; a destroyed owner = none.
    ownerOf: (ptyId) => { const o = ptyManager.ownerOf(ptyId); return o ? (o.isDestroyed() ? null : o) : liveWebContents(); },
    forceStop: forceStopPty
  }),
  restartAllowed: () => readConfig().unstickRestart !== false,
  // Kelly (§0): forceStopPty resumes the agent, so a restart would lift the human's own pause or halt.
  operatorHold: (id) => { const s = control.snapshot(id); return s.halted ? 'halted' : s.paused ? 'paused' : null; },
  // t-637: while the claude config is invalid (availability 'config'), a respawn cannot pass the config gate.
  spawnBlocked: (id) => (availability.marksFor(id).some((m) => m.source === 'config') ? 'the claude config is invalid' : null),
  clearAvailability: (id) => { availability.clear(id, 'closing-time'); availability.clear(id, 'directive'); },
  notifyGod: (subject, body) => { hive.send({ to: 'god', act: 'inform', subject, body }, 'harness'); },
  log: (event) => hive.appendLog(event),
  now: Date.now
});
// t-2025: the `rotate` rung (src/main/rotate.ts). Same stop mechanism and refusal set as
// UNSTICK's restart rung above, but asks for a FRESH respawn (no --resume) instead of a
// resuming one, seeded from the agent's own memory.md.
const rotate = makeRotate({
  ptyFor: ptyForAgent,
  isWorker: (ptyId) => liveWorkers.has(ptyId),
  hasWorktree: (ptyId) => worktreePaths.has(ptyId),
  ownerOf: (ptyId) => { const o = ptyManager.ownerOf(ptyId); return o ? (o.isDestroyed() ? null : o) : liveWebContents(); },
  forceStop: forceStopPty
});

/** t-2025 (god's N3 ruling, overrides the original design doc's §4, 2026-10-10): the
 *  fresh session's ENTIRE first turn — do NOT paste memory.md as a user-role turn. At
 *  85-204 KB for the two real pilot agents (≈25-55k tokens) that would itself re-import
 *  a meaningful slab of cache-read cost on every rotation, defeating much of the point,
 *  AND memory.md quotes other agents' own messages verbatim — pasting it raises that
 *  quoted text to user-turn standing, which is a trust boundary this card should not
 *  cross silently (Kelly N3). The hive protocol already tells every agent to read its
 *  own memory.md and inbox at the start of a task (see hive.ts's protocol text) — this
 *  notice just tells it THIS is that moment, nothing more. */
const ROTATE_SEED_NOTICE =
  'Your session was rotated to save context. Read your memory.md and your inbox now, ' +
  'then continue your open card.';

/** t-2025 (angela R2): the measurement payload the pilot exists to collect (design doc
 *  §4.4/§6.2) — main has no context telemetry of its own, so the renderer's `fire()`
 *  carries it on the IPC call (it already reads `a.contextTokens`/`contextFillPct`). */
interface RotateContextInfo { contextPct: number | null; contextTokens: number | null }

/** t-2025 (angela R1): the three safety gates (now `rotateGate`, src/main/rotate.ts — a
 *  pure, directly-testable predicate) BEFORE a rotation stops anything. Builds the seed
 *  text from the agent's current memory.md (already bounded by MemoryReflector) plus the
 *  notice above; carries NOTHING from the dying session's transcript. */
async function attemptRotate(agentId: string, info: RotateContextInfo): Promise<{ ok: boolean; error?: string }> {
  const pilot = readConfig().rotatePilotAgentIds ?? [];
  // t-2025 (Kelly F1): read the CURRENT on-disk memory.md BEFORE the gate, not after — the
  // durable oversized check needs its real size, and that size is the only part of this
  // that still means something at boot, before the reflector's in-memory state exists.
  const memoryText = hive.memory(agentId);
  const memoryBytes = Buffer.byteLength(memoryText, 'utf8');
  const gate = rotateGate({
    onPilot: pilot.includes(agentId),
    retrying: workerWake.isRetryingUnsubmitted(agentId),
    memoryOversized: memoryBytes > BUDGET_BYTES,
    condenseFailed: reflector.hasUnresolvedCondenseFailure(agentId)
  });
  if (!gate.ok) {
    if (gate.blockedReason) {
      hive.appendLog({
        kind: 'rotate-blocked',
        agentId,
        reason: gate.blockedReason === 'memory-oversized'
          ? `memory.md is ${memoryBytes} bytes, over the ${BUDGET_BYTES}-byte budget`
          : 'unresolved memory condense failure'
      });
    }
    return { ok: false, error: gate.error };
  }
  // god's N3: the notice alone, never memory.md's content — see ROTATE_SEED_NOTICE's doc.
  const seedText = ROTATE_SEED_NOTICE;
  const res = await rotate(agentId, seedText);
  hive.appendLog({
    kind: res.ok ? 'rotate' : 'rotate-failed',
    agentId,
    preRotateCtxPct: info.contextPct,
    preRotateTokensEstimate: info.contextTokens,
    // Still memory.md's size at rotation time (angela R2 / design doc §4.4), even though
    // god's N3 means it is no longer literally typed into the seed — this is still real
    // measurement signal: how much the agent will itself re-read when it opens memory.md.
    memoryBytesSeeded: memoryBytes,
    ...(res.error ? { reason: res.error } : {})
  });
  return res;
}

ipcMain.handle('agent:rotate', (_evt, id: unknown, info: unknown) => {
  if (typeof id !== 'string') return { ok: false, error: 'invalid id' };
  const i = (info ?? {}) as { contextPct?: unknown; contextTokens?: unknown };
  return attemptRotate(id, {
    contextPct: typeof i.contextPct === 'number' ? i.contextPct : null,
    contextTokens: typeof i.contextTokens === 'number' ? i.contextTokens : null
  });
});

hive.setRoutedObserver((msg, targets) => { closingTime.onRouted(msg, targets); unstick.onRouted(msg); });
// t-620a: the router bounces a dispatch to an agent that is not accepting work.
hive.setAvailabilityProvider((id) => resolveAvailability(availability.marksFor(id), !!hive.registry().agents[id]?.onHold));
ipcMain.handle('app:startClosingTime', () => closingTime.start());
ipcMain.handle('app:cancelClosingTime', () => closingTime.cancel());

// ─── LAN Teams (t-629c, Phase 1) ─────────────────────────────────────────────
// hive/research/munder-difflin/t631-lan-teams-architecture.md. §0.11: CORE never imports this
// tree's discovery/gateway wiring on its own initiative — this block is the one place that
// decides whether any of it runs, gated on `teams.enabled` alone. When it is false nothing
// below this line executes: no key is generated, no teams.json is written, no socket opens
// (the "layer OFF ⇒ zero listeners, zero files written" contract, D13 tier 1).
let teamLink: TeamLink | null = null;
let teamPairing: PairingState | null = null;
let teamDiscovery: Discovery | null = null;
/**
 * t-916 TIP 1: when we last HEARD each paired peer, in memory.
 *
 * THE BUG THIS EXISTS FOR, measured on a real machine: `last_seen` in teams.json had exactly one
 * writer — pairing — and nothing ever refreshed it, so `Date.now() - last_seen < 90s` was computed
 * against a timestamp frozen at pairing. Both of this machine's peers had `last_seen === pairedAt`
 * exactly, one of them ~8 hours stale while its announces were arriving every 30s. Every paired
 * peer therefore read "disconnected" 90s after pairing, forever, on every platform — which is what
 * the operator reported as "they pair and after ~4 minutes both go disconnected". It was never the
 * firewall.
 *
 * And the signal was never missing: `pairing.onAnnounce` files it into `candidates` with a fresh
 * timestamp, and then `teamsSnapshot` filters candidates by `!peers[team_id]` — discarding that
 * announce precisely BECAUSE the peer is already paired. The freshness arrived every 30s and was
 * thrown away.
 *
 * Kept in memory rather than written to teams.json on purpose: that file is the git-committed trust
 * store (14 changes in its entire history) and an announce lands every 30s per peer. A restart falls
 * back to the persisted value and shows the peer offline until its next announce, at most one beat.
 */
let teamPeerSeen = new Map<string, number>();

/**
 * t-921: the presence beat — the part of TIP 3 that runs. `teamPeerSeen` above is fed by announces
 * we HEAR; this is how a peer we cannot hear but CAN reach gets into it.
 *
 * All three are per layer, for the same reason `teamPeerSeen` is: a restart re-learns presence in
 * one beat, and carrying a backoff or a sweep clock across a reconfigure would make the first beat
 * of a new layer lie about how long it has been waiting.
 */
let teamPresenceTimer: ReturnType<typeof setInterval> | null = null;
/** The FIRST beat's own handle: it waits `FIRST_BEAT_DELAY_MS` rather than running inside
 *  `startTeamLink`, so the layer is actually listening before anything starts dialling. */
let teamPresenceStart: ReturnType<typeof setTimeout> | null = null;
/** Per peer: consecutive failed probes and when we last asked. Read by `shouldProbe`'s backoff. */
let teamProbeState: Map<string, { failures: number; lastProbeMs: number }> | null = null;
/** When the /24 sweep last ran. `null` means never in this layer, which is due immediately. */
let teamLastSweepMs: number | null = null;
/** t-923: what the last sweep of this layer could not cover, for the sidebar. `null` means no sweep
 *  has finished here yet, and the snapshot then carries no `sweep` field at all — the UI must say
 *  nothing about coverage rather than guess. Per layer, like the clock above. */
let teamLastSweep: TeamSweepView | null = null;
/**
 * t-940: the manual "Search for teams" run in flight, and the layer that owns it.
 *
 * It holds the PROMISE, not a boolean, because two clicks on one button are one question: the
 * second press joins the scan already running and gets the same answer, instead of either starting
 * a second /24 over the first or being told "busy" about a scan it is entitled to the result of.
 * Carries the generation for the same reason `teamBeatRunning` does — a scan from a torn-down layer
 * must not be handed to the layer that replaced it.
 */
let teamScanRunning: { generation: number; run: Promise<TeamsScanResult> } | null = null;
/** t-940: the transport shape the live layer was built from. A config write whose shape matches
 *  this one changes nothing a socket cares about, so the layer is left alone (see
 *  `teamTransportShape`). Set beside every `startTeamLink` the config listener drives. */
let teamTransportShapeNow: string = 'off';
/**
 * t-924: the beat that is running right now, and which layer owns it.
 *
 * `setInterval` does not wait for an async callback, and a beat can legitimately outlast its own
 * interval: a sweep is 253 addresses per interface in waves of 50 at 500 ms, plus a handshake wave
 * per 8 reachable hosts at 2 s each, which passes 15 s on a populated /24 without anything being
 * wrong. So the next tick used to start a SECOND beat on top of the first.
 *
 * It carries the GENERATION rather than a bare boolean, and that is the whole design: a beat from a
 * torn-down layer must not be able to release the flag the CURRENT layer's beat is holding. That is
 * the same "read before the await, used after it" class as t-921 H2/R2/R3, which is exactly what a
 * naive `teamBeatInFlight = false` in a `finally` would have reintroduced one level up.
 */
let teamBeatRunning: { generation: number; startedMs: number } | null = null;

/**
 * t-898: what we last WROTE about each peer's announce, and when we last SAW one. Two clocks on
 * purpose (see announceLog.ts): the written one rate-limits rows, the seen one decides whether a
 * peer was actually gone. Named `team*` so t-778's derived seeding covers it in the harnesses that
 * slice this file. Cleared with the layer, because a restart genuinely has nothing to suppress.
 */
let teamAnnounceLog = new Map<string, LoggedAnnounce>();
/**
 * t-916: per-peer message ceiling, so a looping sender cannot flood a paired machine.
 *
 * Declared NULL and built when the layer starts, deliberately. An initialiser that calls an
 * imported constructor breaks every harness that slices this file: t-778 seeds module handles to
 * null, and the vm context has no `MessageRate` to call — measured, t704 died with
 * "MessageRate is not defined". `new Map()` gets away with it because Map is a global; our own
 * imports are not. A new module handle must not be able to redden someone else's suite.
 */
let teamMessageRate: MessageRate | null = null;

/**
 * t-916 2f: the INBOUND ceiling, keyed by the sending team. Separate instance from the outbound
 * one on purpose — they bound different things, and sharing one would let our own sending eat the
 * budget a peer is allowed to use on us.
 */
let teamInboundRate: MessageRate | null = null;

/**
 * t-916 2g: envelope ids already delivered, so a retry does not duplicate.
 *
 * BOUNDED, after Kelly's reading note. My first comment here claimed it was "bounded by the rate
 * ceiling above" — which is false: the ceiling bounds the RATE, not the total, so this grew by
 * roughly 43k keys per peer per day and never shrank while the layer lived. A cap with
 * oldest-first eviction makes the claim true instead of asserting it.
 */
let teamSeenEnvelopes: RecentEnvelopes | null = null;
/**
 * t-916 2k (Ryan's 2j durability residual): keys DELIVERED locally whose seen write failed. They
 * stay in teamSeenEnvelopes so a retry never delivers a second file, but they are not durable, so
 * a duplicate of one must re-persist before it may ACK. Memory alone is not an ACK.
 */
let teamSeenPending: Set<string> | null = null;

/** t-916 2i: where the delivered-envelope ids live, beside teams.json in the hive. */
function seenEnvelopesPath(): string | null {
  const root = hive.root();
  return root ? join(root, 'teams-seen-envelopes.json') : null;
}

/** Never throws on a delivery path: an unreadable file means "remember nothing", which risks one
 *  duplicate, where throwing would lose the message entirely. */
function readSeenEnvelopes(): string[] {
  const p = seenEnvelopesPath();
  if (!p) return [];
  try { return parseSeenEnvelopes(JSON.parse(readFileSync(p, 'utf8'))); } catch { return []; }
}

/**
 * t-916 2j: durable or false. temp + fsync + atomic rename, the same idiom tasks.json and
 * teams.json use — a rename is what makes the previous content survive a crash mid-write, and the
 * fsync is what makes the rename mean something after a power cut.
 *
 * Returns whether the key is really on disk, because the caller's ACK is a promise made on its
 * behalf and must not outrun it.
 */
function writeSeenEnvelopes(ids: readonly string[]): boolean {
  const p = seenEnvelopesPath();
  if (!p) return false;
  const tmp = `${p}.tmp-${process.pid}`;
  try {
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(serializeSeenEnvelopes(ids)) + '\n');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(tmp, p);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* nothing to clean */ }
    return false;
  }
}

/**
 * t-916: the live send path, published for the IPC so the UI can report "sent" or the exact
 * reason. Set when the layer starts, null when it is down — declared null so no harness that
 * slices this file needs to know it exists.
 *
 * It exists because `hive.send` cannot answer this question: it returns the message, not whether
 * routing accepted it, so a renderer calling it would show "sent" for a message that was refused.
 * The refusal already reaches the sender's INBOX via the seam; this is the same answer, returned
 * synchronously to the surface that asked.
 */
let teamSendMessage: ((to: string, subject: string, body: string, conversation?: string) => string | null) | null = null;

/**
 * The operator-facing sentence for a refusal the transport decided. Main has no translator — the
 * renderer owns i18n — so these are the English fallbacks that ride to the SENDER's terminal, and
 * `messageRefusalKey` keeps the renderer able to translate the same set when it shows them.
 */
function messageRefusalText(reason: Parameters<typeof messageRefusalKey>[0]): string {
  switch (reason) {
    case 'not-a-team-address': return 'that is not a <agent>@<team> address';
    case 'agent-empty': return 'the address is missing the agent before the @';
    case 'team-empty': return 'the address is missing the team after the @';
    case 'unknown-team': return 'no paired team answers to that id';
    case 'no-consent': return 'that team is paired but not allowed to coordinate from here';
    case 'comm-off': return 'peer communication is off on this machine (Settings > Team)';
    case 'emergency-stop': return 'emergency stop is on, so nothing leaves this machine';
    case 'body-too-large': return 'the message body is larger than the 16 KiB limit';
    case 'rate-limited': return 'too many messages to that team in the last minute';
  }
}
let teamPairingServer: { close(): void } | null = null;
let teamStatus: TeamStatusStore | null = null;
let teamDelivery: TeamDeliveryStore | null = null;
let teamWorkflows: TeamWorkflowStore | null = null;
let teamOffload: TeamOffloadStore | null = null;
let teamConvergence: TeamConvergenceStore | null = null;
let teamTransfers: ArtifactTransferStore | null = null;
let teamQuarantine: TeamQuarantine | null = null;
/** t-800a: the local review ritual's desk. In memory on purpose — an approval never outlives the
 *  session that read the diff, so turning Teams off or restarting means reading it again. */
let teamReviewDesk: LocalReviewDesk | null = null;
/** t-800b: which local clone a project_id names, through t-776's contract — the OID of the
 *  repository's ROOT commit, matched against the operator's own registeredRepos and nothing else.
 *  Stanley's helper does the work; this only renames its answer into the shape the landing step
 *  takes. `absent` and `undeterminable` both stay refusals: two clones of the same repository is
 *  an ordinary thing to have, and picking one would make "which was registered first" into a
 *  decision about where a stranger's commit lands. */
const teamProjectResolver: ProjectResolver = {
  resolve: (projectId) => {
    const match = resolveProjectByRootCommit({ git: realGit }, projectId, readConfig().registeredRepos ?? []);
    return match.ok ? { ok: true, repo: match.path }
      : { ok: false, reason: match.reason === 'absent' ? 'project-absent' : 'project-undeterminable' };
  }
};
let teamPipeline: TeamInboundPipeline | null = null;
/** t-776 R3: what this machine accepted, and the cards it still owes for it. */
let teamAccepted: AcceptedRequestStore | null = null;
let teamOwedCardsTimer: ReturnType<typeof setInterval> | null = null;
/** t-797: baselines for the spend window + the exactly-once responded set. */
let teamTaskMeter: RemoteTaskMeter | null = null;
/** t-797: the live layer's envelope feature set, so the response leg signs with exactly what the
 *  request leg does rather than a second copy that could drift. */
let teamEnvelopeFeatures: Set<string> = new Set(['envelope-v1']);
let remoteResponseTimer: ReturnType<typeof setInterval> | null = null;
let currentTeamPort = TEAM_DEFAULT_PORT;
let teamLinkGeneration = 0;
let teamLinkAbort: AbortController | null = null;
let teamStatusTimer: ReturnType<typeof setInterval> | null = null;
let teamArtifactSender: ((teamId: string, selectedPath: string) => Promise<string>) | null = null;
/** t-915: the Windows firewall rule as last measured. null off Windows and before the first check. */
let teamFirewall: TeamFirewallView | null = null;
/** t-915 (Ryan M5): ONE elevated firewall action at a time across Teams restarts — `teamFirewall` is
 *  reset on every start, so its `repair: 'running'` alone could not hold the lock — and a counter
 *  that stamps each action, so a result that outlived its layer or port is recognised as stale. */
let teamFirewallElevating = false;
let teamFirewallOp = 0;

/** t-915: netsh/powershell runner. Arguments arrive pre-quoted for Windows (firewall.ts cmdArg), so
 *  they go through verbatim — Node's own quoting would hand netsh `"name=a b"`. `timeoutMs` bounds the
 *  read-only check; the elevated repair has none, because a person is reading the UAC prompt. */
function runFirewallProcess(timeoutMs?: number): FirewallRunProcess {
  return (file, args) => new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsVerbatimArguments: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    const timer = timeoutMs ? setTimeout(() => child.kill(), timeoutMs) : null;
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString('latin1'); });
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, stdout }); });
  });
}

/** t-915: measure the rule for `port` and publish it. Windows only; `isCurrent` drops a result that
 *  lands after the layer it was measured for has been torn down or restarted. REQUIRED, with no
 *  default: a default of "always current" is exactly how a late refresh overwrote a newer layer
 *  (Ryan, M5 residual on 91adefc35). */
async function refreshTeamFirewall(port: number, isCurrent: () => boolean): Promise<void> {
  if (process.platform !== 'win32') return;
  const evaluation = await checkTeamFirewall(runFirewallProcess(30_000), port, teamFirewallTarget());
  if (!isCurrent()) return;
  teamFirewall = { status: evaluation.status, publicNetworks: evaluation.publicNetworks, port };
  broadcastTeamsChanged();
}

const teamFirewallExe = (): string | null => teamFirewallProgram(process.execPath, process.env);
const teamLanAliases = (): string[] => listTeamLanInterfaces().map((i) => i.name);
/** What a rule must cover is the RUNNING exe, even when the rule we create is port-only (portable). */
const teamFirewallTarget = () => ({ exe: process.execPath, lanAliases: teamLanAliases() });
const teamFirewallStamp = () => ({ generation: teamLinkGeneration, port: currentTeamPort, op: teamFirewallOp });

/** t-915: run one elevated firewall action and publish its outcome — onto the layer that started
 *  it only. A stale result (Teams restarted, port changed, another action since) is dropped and the
 *  CURRENT layer is re-measured instead (Ryan M5). */
async function runTeamFirewallAction(
  action: (port: number) => Promise<{ outcome: 'ok' | 'declined' | 'failed' | 'unverified'; after: FirewallEvaluation | null }>
): Promise<{ outcome: 'ok' | 'declined' | 'failed' | 'unverified' }> {
  if (teamFirewallElevating || !teamFirewall) return { outcome: 'failed' };
  teamFirewallElevating = true;
  teamFirewallOp += 1;
  const started = teamFirewallStamp(), prev = teamFirewall;
  teamFirewall = { ...prev, repair: 'running' };
  broadcastTeamsChanged();
  try {
    const { outcome, after } = await action(started.port);
    if (teamFirewallSettlementIsCurrent(started, teamFirewallStamp())) settleTeamFirewall(started.port, outcome, after, prev);
    else if (teamLink) {
      // The re-measure of the CURRENT layer is itself asynchronous: stamp it now, so that if Teams
      // restarts or changes port again before it lands, it is dropped like the action was.
      const refreshing = teamFirewallStamp();
      void refreshTeamFirewall(refreshing.port, () => teamFirewallLayerIsCurrent(refreshing, teamFirewallStamp()));
    }
    return { outcome };
  } finally { teamFirewallElevating = false; }
}

/** t-915: publish the outcome of an elevated action. A measurement that could not be taken keeps the
 *  previous one rather than inventing `unknown` over a state we did measure. */
function settleTeamFirewall(port: number, outcome: 'ok' | 'declined' | 'failed' | 'unverified', after: FirewallEvaluation | null, prev: TeamFirewallView): void {
  const measured = after ?? prev;
  teamFirewall = { status: measured.status, publicNetworks: measured.publicNetworks, port, ...(outcome === 'ok' ? {} : { repair: outcome }) };
  broadcastTeamsChanged();
}

/** Manual transfers expose only the basename selected by the operator. Refuse hidden and commonly
 * secret-bearing names before an offer exists; the receiver still stores the bytes inertly. */
function manualTransferFileAllowed(relativeFile: string): boolean {
  if (basename(relativeFile) !== relativeFile || relativeFile.startsWith('.')) return false;
  return !/(^|[._-])(env|secret|secrets|credential|credentials|token|tokens|private|id_rsa|id_ed25519)([._-]|$)/i.test(relativeFile);
}

function manualTransferContentType(file: string): TransferContentType {
  const lower = file.toLowerCase();
  if (lower.endsWith('.patch') || lower.endsWith('.diff')) return 'patch';
  if (lower.endsWith('.bundle')) return 'bundle';
  if (lower.endsWith('.repro')) return 'repro';
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.json')) return 'report';
  return 'artifact';
}

/** t-772: the last teardown's report, kept for the snapshot so the operator who flipped the
 *  switch can be told that something under it refused to stop. Cleared by a clean stop. */
let teamsStopFailure: string | null = null;
/** t-772 R1/H1: outlives every layer generation on purpose — it is what remembers a close that
 *  failed, so the next teardown retries it instead of publishing a clean stop over it. */
const teamTeardown = new LayerTeardown();
/** t-772 R2/H2: why the layer refused to come up, for the operator who turned it on. */
let teamsStartFailure: string | null = null;
/** t-2015: the layer itself came up (identity on disk, `teamLink` set), but the pairing TCP
 *  listener failed asynchronously after that — `teamsStartFailure` is a DIFFERENT, earlier
 *  failure mode (it is only ever read while `!teamLink`) and would never surface this one. */
let teamsGatewayFailure: string | null = null;

function stopTeamLink(): TeardownOutcome {
  // Invalidate callbacks/await continuations before closing transports. OFF→ON
  // must never let work from the previous layer generation affect the new one.
  // This is NOT one of the guarded steps on purpose: it is the cheap assignment the rest of the
  // teardown's safety rests on, and it must be true before the first socket is touched.
  teamLinkGeneration += 1;

  // t-772 R1/H1 (Ryan): two phases, and the order matters.
  //
  // DETACH first — plain assignments that cannot throw — so nothing the old layer owns is
  // reachable as the current one for a moment longer than the generation bump. Then CLOSE, with
  // every closer holding the handle it detached: that is what makes a retry a real retry. The
  // closures below deliberately capture these locals rather than reading the module variables,
  // which are already null by the time any of them runs.
  const abort = teamLinkAbort; teamLinkAbort = null;
  teamPeerSeen = new Map();   // t-916: liveness is per-layer; a restart re-learns it in one beat
  // t-921: the beat's own memory goes with it. A backoff carried into a new layer would make its
  // first beat claim it had already been waiting, and a stale sweep clock would skip the sweep the
  // operator restarted the layer to get.
  teamProbeState = null;
  teamLastSweepMs = null;
  teamLastSweep = null;   // t-923: what the OLD layer could not cover says nothing about the new one
  teamBeatRunning = null;   // t-924: the new layer's first beat must not wait on the old one's flag
  const presenceTimer = teamPresenceTimer; teamPresenceTimer = null;
  const presenceStart = teamPresenceStart; teamPresenceStart = null;
  teamAnnounceLog = new Map();   // t-898: a restart has nothing to suppress
  teamMessageRate = null;   // t-916: a torn-down layer keeps no ceiling
  teamInboundRate = null;   // t-916 2f: same for the inbound ceiling
  teamSeenEnvelopes = null; // t-916 2g: and the delivered-envelope memory
  teamSeenPending = null;   // t-916 2k: pending keys are part of that memory
  teamSendMessage = null;   // t-916: with no layer there is no send path to publish
  const discovery = teamDiscovery; teamDiscovery = null;
  const pairingServer = teamPairingServer; teamPairingServer = null;
  const delivery = teamDelivery; teamDelivery = null;
  const desk = teamReviewDesk; teamReviewDesk = null;
  // t-799's status beat, detached on the same rule: a timer left armed after the layer is gone
  // keeps writing status for a generation that no longer exists.
  const statusTimer = teamStatusTimer; teamStatusTimer = null;
  // t-799's artifact sender: a plain detach, nothing to close.
  teamArtifactSender = null;
  teamWorkflows = null;
  teamOffload = null;
  teamConvergence = null;
  teamTransfers = null; teamQuarantine = null;
  teamPipeline = null;
  teamStatus = null;
  teamLink = null;
  teamPairing = null;

  const outcome = teamTeardown.run([
    { name: 'in-flight requests', run: () => abort?.abort() },
    { name: 'status beat', run: () => { if (statusTimer) clearInterval(statusTimer); } },
    // t-921: same rule as the status beat — a timer left armed after the layer is gone keeps
    // dialling the network for a generation that no longer exists.
    { name: 'presence beat', run: () => {
      if (presenceTimer) clearInterval(presenceTimer);
      // Both handles: a first beat still waiting out its delay would fire into a layer that is gone.
      if (presenceStart) clearTimeout(presenceStart);
    } },
    { name: 'discovery', run: () => discovery?.stop() },
    { name: 'pairing server', run: () => pairingServer?.close() },
    // t-916: tearing the layer DOWN is the one case that still unregisters — "there is no layer"
    // is a different statement from "the layer is here and declines", and only the first is true here.
    { name: 'routing extension', run: () => unregisterTeamRoutingExtension(hive) },
    { name: 'delivery', run: () => delivery?.setStopped(true) },
    { name: 'review desk', run: () => desk?.clear() }
  ]);
  // A stop that closed nothing cannot clear the warning: `run` re-reports everything still
  // unresolved, so an unrelated config save (startTeamLink runs on every config write) can no
  // longer turn a socket that is still open into a clean shutdown.
  teamsStopFailure = teardownFailureSummary(outcome);
  return outcome;
}

/** Renderer snapshot (t-651): every window loads this once and gets `teams:changed` pushes
 *  after, same idiom as `config:changed`. `enabled:false` when the layer is off — the sidebar/
 *  Settings panel render nothing else in that case, matching the "layer off ⇒ zero UI too"
 *  spirit `teams.enabled` already gives the backend. */
function teamsSnapshot(): TeamsSnapshot {
  // t-772: `stopFailure` rides even the disabled snapshot — it exists precisely for the moment
  // the switch is off and something underneath did not obey, which is the one state where the
  // rest of this object is empty and the operator most needs to be told.
  if (!teamLink || !teamPairing) return { enabled: false, stopFailure: teamsStopFailure ?? teamsStartFailure ?? undefined };
  const link = teamLink;
  const self = link.ensureSelf();
  // Discovery is intentionally stateless with respect to the trust store, so a
  // paired team can announce again after pairing or after this layer restarts.
  // Reconcile at the single snapshot boundary used by every renderer: identity
  // is the pinned team_id, never its mutable display name or network address.
  const peers = link.listPeers();
  // t-940: read once, because the candidate list below is filtered against it. A team that is
  // mid-ceremony must appear exactly once, in the block that can finish the ceremony.
  const pendingRows = teamPairing.listPending();
  return {
    enabled: true,
    // t-2015: the layer itself is up (teamLink is set), but its pairing listener may have failed
    // asynchronously after that — previously invisible here, since this branch never consulted
    // teamsStartFailure (a different, earlier failure) or anything else for it.
    stopFailure: teamsStopFailure ?? teamsGatewayFailure ?? undefined,
    autoRoute: readConfig().teams?.autoRoute === true,
    self: { team_id: self.team_id, codename: link.currentCodename(), team_name: self.team_name, fingerprint: self.fingerprint, host_name: self.host_name },
    // Narrow views only (src/shared/teamsIpc.ts's own header explains why): a candidate/pending
    // row NEVER crosses this boundary carrying more than the pre-trust announce already has, and
    // `hasPeerRecord` is a boolean, never the peer's actual disclosed fields.
    candidates: teamPairing.listCandidates()
      .filter((c) => !peers[c.team_id])
      // t-940: and not the ones already in flight. The operator reported pressing "Pair" over and
      // over on two machines that never paired; the list they were pressing it in is this one, and
      // the row they needed was the pending row below — which carried the SAME word on its button.
      // A team that has handshaken is still announcing, so it stayed here as well, and the two rows
      // were indistinguishable. Matched on fingerprint too: a team_id that comes back on a DIFFERENT
      // key is a different identity and genuinely is a second row (`pinnedIdentityConflict` and
      // `resolvePairingSelection` both make that distinction; this filter must not erase it).
      .filter((c) => !pendingRows.some((p) => p.team_id === c.team_id && p.fingerprint === c.fingerprint))
      .map((c) => ({ team_id: c.team_id, codename: c.codename, os: c.os, fingerprint: c.fingerprint })),
    pending: pendingRows.map((p) => ({
      team_id: p.team_id, fingerprint: p.fingerprint, codename: p.codename, os: p.os,
      confirmedByMe: p.confirmedByMe, hasPeerRecord: !!p.peerRecord
    })),
    peers: Object.values(peers).map((p: TeamRecord) => ({
      team_id: p.team_id, team_name: p.team_name, codename: p.codename, host_name: p.host_name,
      os: p.os, fingerprint: p.fingerprint, role: p.role, pairedAt: p.pairedAt,
      // t-916 TIP 1: the LIVE sighting wins over the stored one, which only ever holds pairing time.
      // `Math.max` rather than a plain override so a stored value that is somehow newer (a peer
      // re-paired in this session) is never moved backwards.
      // `?.` because t-778's derivation seeds every module handle to null in the harnesses that
      // slice this file: a new handle must not redden unrelated suites, which is the whole point of
      // deriving them. In production this Map is initialised at its declaration and never null.
      last_seen: Math.max(p.last_seen ?? 0, teamPeerSeen?.get(p.team_id) ?? 0) || undefined,
      orchestrationConsent: Boolean(p.orchestrationConsent),
      codeTransferConsent: Boolean(p.codeTransferConsent),
      orchestratorConfirmed: link.peerHasValidRoleConfirmation(p.team_id),
      shareCapabilities: Boolean(p.shareCapabilities), shareResources: Boolean(p.shareResources),
      status: teamStatus?.view(p.team_id)
    })),
    offload: teamOffload?.inbox().map((p) => ({ proposal_id: p.proposal_id, revision: p.revision, digest: p.digest,
      workflow_id: p.workflow_id, card_id: p.card_id, destination_team_id: p.destination_team_id,
      objective: p.card.objective, ceiling: p.remote_budget_ceiling, deadline_at: p.deadline_at,
      mode: p.mode, reason: p.reason, state: p.state, cancellation_requested: p.cancellation_requested })) ?? []
    , convergence: teamConvergence?.snapshot() ?? []
    // t-889: the diagnosis half. `on` reads the LIVE socket rather than `teams.discovery`, because
    // a config flag that is true over a layer that failed to start is exactly the state the hint
    // exists to expose. The interfaces are recomputed here (os.networkInterfaces is cheap and a
    // cached list would go stale the moment someone plugs in a cable).
    , discovery: {
      on: teamDiscovery !== null,
      port: currentTeamPort,
      interfaces: listTeamLanInterfaces()
    }
    // t-890: the two switches that block a PAIRED peer from exchanging anything. Measured live:
    // with `peerComm` false the routing extension is never registered at all (see the
    // `registerTeamRoutingExtension` call), so core falls through its ordinary unknown-recipient
    // path and the operator is told the agent does not exist — not that a local switch is off.
    // The sidebar's dot meanwhile stayed green, because it only ever measured announce freshness.
    , gates: {
      peerComm: readConfig().teams?.peerComm === true,
      emergencyStop: readConfig().teams?.emergencyStop === true
    }
    // t-915: absent off Windows and until netsh has answered, so the sidebar never guesses.
    , firewall: teamFirewall ?? undefined
    // t-923: absent until a sweep has finished in this layer, for the same reason.
    , sweep: teamLastSweep ?? undefined
  };
}

function broadcastTeamsChanged(): void {
  const snapshot = teamsSnapshot();
  for (const w of allWindows) {
    if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
    w.webContents.send('teams:changed', snapshot);
  }
}

function localTeamOs(): 'linux' | 'win' {
  return process.platform === 'win32' ? 'win' : 'linux';
}

function signOwnHandshake(self: TeamRecord, ownPort = currentTeamPort): TeamHandshake {
  return signHandshake(
    (canonical) => { const { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData')); return signCanonical(privateKeyPem, canonical); },
    { team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint,
      codename: teamLink?.currentCodename(), os: localTeamOs(), port: ownPort }
  );
}

/** t-651: the post-trust disclosure this side is willing to send. Every caller of this function
 *  is itself gated on `confirmedByMe` already being true for that peer (pairing.ts) — this
 *  function has no gate of its own, by design, so there is exactly ONE place in the whole
 *  feature that decides whether to disclose, not two copies that could drift apart. */
function signOwnConfirm(self: TeamRecord, ownPort: number): PairingConfirmRecord {
  const unsigned: UnsignedPairingConfirm = {
    kind: 'confirm', team_id: self.team_id, team_name: self.team_name,
    codename: teamLink?.currentCodename(), os: localTeamOs(), host_name: self.host_name,
    mspc_version: self.mspc_version, team_protocol: self.team_protocol, capabilities: self.capabilities,
    role: self.role, pubkey: self.pubkey, fingerprint: self.fingerprint, port: ownPort
  };
  const { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData'));
  return signPairingConfirm((canonical) => signCanonical(privateKeyPem, canonical), unsigned);
}

/** The ONLY path that ever pins a peer as trusted (D5) — called after EITHER side of the confirm
 *  exchange completes, from whichever direction (our outbound request got a reply, or an inbound
 *  onConfirm arrived) makes `readyToTrust` true. Idempotent: finalizeTrust() itself no-ops once
 *  the pending entry is already gone. */
function finalizeAndPinIfReady(team_id: string): void {
  if (!teamLink || !teamPairing) return;
  if (!teamPairing.readyToTrust(team_id)) return;
  const pending = teamPairing.getPending(team_id);
  const staticPeers = readConfig().teams?.staticPeers ?? [];
  const learned: 'discovery' | 'static' = pending && staticPeers.some((p) => p.host === pending.host && p.port === pending.port) ? 'static' : 'discovery';
  // t-765 R1/MED: persist FIRST, then consume the pending row and announce. `team-paired` used to
  // be logged on the strength of a pinPeer() that could refuse silently, so the operator was told a
  // pairing had completed while teams.json held nothing of it. A refusal is now visible and, because
  // the pending row survives it, the next confirm re-runs this and completes the pairing for real.
  const link = teamLink;
  const trusted = teamPairing.finalizeTrust(team_id, learned, (record) => link.pinPeer(record));
  if (trusted) {
    hive.appendLog({ kind: 'team-paired', team_id, team_name: trusted.team_name ?? null });
    // t-916: pairing IS the permission. Measured on the shipped build: two machines paired and then
    // could not exchange anything, because these default to false and nothing in the flow says so —
    // the operator got "discarded, no destination inbox" six times and their agent concluded the
    // product could not message another team. The switches remain, as opt-OUT.
    // `emergencyStop` is never touched: that one is the operator saying "stop everything".
    // Scope note: `remoteTaskIn` ("accept work from that machine") is a larger grant than the other
    // two; it is included per god's decision, and pairGrant.ts keeps the list as DATA so narrowing
    // it is one word.
    const liveTeams = readConfig().teams;
    const grant = grantOnPair(liveTeams, trusted.orchestrationConsent === true);
    if (liveTeams && Object.keys(grant.config).length > 0) {
      writeConfig({ teams: { ...liveTeams, ...grant.config } });
    }
    if (grant.peerConsent) link.setPeerOrchestrationConsent(team_id, true);
    if (grant.granted.length > 0) {
      hive.appendLog({ kind: 'team-pair-granted', team_id, granted: grant.granted });
    }
  } else if (teamPairing.readyToTrust(team_id)) {
    hive.appendLog({ kind: 'team-pair-persist-failed', team_id });
  }
}

/**
 * t-798: what this machine can honestly account for, sampled from its own agents.
 *
 * This replaces the literal `{ tokens: false, usd: false }` that made `outboundTaskAllowed`
 * unable to return true under ANY configuration — the outbound mirror of the two constants
 * t-776 removed inbound. The rule is Stanley's (t-797): the answer is derived from a SAMPLE and
 * never declared, so "can we measure" and "did we measure" cannot disagree. `costBasis === 'none'`
 * becomes `null`, NOT zero — on the Codex path a zero means unknown, not free, and reading it as
 * a real cost would enable sending work this machine cannot price.
 */
function localMeasurable(): { tokens: boolean; usd: boolean } {
  // t-798 R2 (Jim N1): archived agents and stale readings are excluded. The first cut walked
  // every registry entry and ignored the sample's age, so one long-archived agent's transcript
  // from weeks ago could make the machine "measurable" — the comment claimed "an agent here, now,
  // can account for this" while the code only showed that one once did.
  const agents = hive.registry().agents;
  return liveMachineMeasurable(Object.entries(agents).map(([id, agent]) => {
    const sample = usageProvider.getAgentUsage(id);
    return {
      archived: agent?.archived === true,
      sample: sample
        ? { tokens: usageTokens(sample), usd: sample.costBasis !== 'none' ? sample.usd : null, ts: sample.ts }
        : null
    };
  }), Date.now());
}

/** A pinned team_id changing keys is an identity conflict even when it arrives from a new
 *  address (where Discovery's address-level spoof check correctly has no prior host match).
 *  Keep this check at the wiring boundary: PairingState remains a pre-trust candidate store,
 *  while the pinned trust store remains the authority for an already-known identity. */
function pinnedIdentityConflict(a: TeamAnnounce): TeamRecord | null {
  if (!teamLink) return null;
  const pinned = teamLink.listPeers()[a.team_id];
  return pinned && pinned.fingerprint !== a.fingerprint ? pinned : null;
}

/**
 * t-776 R3: pay a card debt — create the card for work already accepted, and record that we did.
 *
 * Returns false when the ledger refuses; the debt stays owed and the next beat tries again.
 * `addTask` is idempotent by id, so paying twice is a no-op rather than a duplicate card.
 */
function materializeOwedCard(correlationId: string, originTeam: string, facts: unknown): boolean {
  if (!facts) return false;
  try {
    const card = buildRemoteTaskCard(facts as never, new Date());
    // t-810: put `team/<task-id>` at the agreed base BEFORE the card is visible, so the first
    // worker to open it already has somewhere to commit that the requester will accept.
    //
    // A FAILURE HERE DOES NOT BLOCK THE CARD, and that is deliberate. t-776's whole point is that
    // an accepted request becomes a card even when something on this machine is broken; refusing
    // to materialize because a ref could not be written would turn a git problem into a dropped
    // obligation. The refusal is named in the log, and the far end gets `result-branch-missing`
    // rather than a wrong bundle — which is the outcome this card exists to guarantee.
    const f = facts as { correlationId?: string; projectId?: string; baseCommit?: string };
    const prepared = prepareResultBranch(
      { git: realGit, resolveRepo: (projectId) => {
        const r = teamProjectResolver.resolve(projectId);
        return r.ok ? { ok: true as const, path: r.repo } : { ok: false as const, reason: r.reason };
      } },
      String(f.correlationId ?? ''), String(f.projectId ?? ''), String(f.baseCommit ?? '')
    );
    hive.appendLog(prepared.ok
      ? { kind: 'team-result-branch-ready', team_id: originTeam, correlation_id: correlationId,
          branch: prepared.branch, created: prepared.created }
      : { kind: 'team-result-branch-refused', team_id: originTeam, correlation_id: correlationId,
          reason: prepared.reason });
    const created = hive.addTask({ ...card, priority: card.priority });
    teamAccepted?.markMaterialized(correlationId);
    hive.appendLog({ kind: created ? 'team-task-carded' : 'team-task-replay',
      team_id: originTeam, correlation_id: correlationId, card_id: card.id });
    return true;
  } catch (e) {
    hive.appendLog({ kind: 'team-task-card-deferred', team_id: originTeam,
      correlation_id: correlationId, error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/**
 * t-776 R3 (Ryan H3b): the receiver-side recovery the sender does not provide.
 *
 * My R2 fix bounced so the sender would retransmit. Ryan checked the real sending
 * TeamDeliveryStore: a bounce there is TERMINAL — heal the disk, restart the app, and it is one
 * send and zero cards. The recovery story depended on someone else's retry policy that I had never
 * verified. So recovery lives here, where it depends on nothing but this machine, and it runs at
 * startup too: a restart mid-debt is exactly when it matters.
 */
function payOwedCards(): void {
  const store = teamAccepted;
  if (!store || !hive.enabled()) return;
  for (const { correlationId, entry } of store.owing()) {
    materializeOwedCard(correlationId, entry.originTeam, entry.facts);
  }
}

/** C5 publishes only the allowlisted, percentage/opaque-slot snapshot. Provider account ids stay
 * local as the hash input; quota remains honestly unavailable until a real provider meter exists. */
function buildCurrentTeamStatus(snapshotSeq: number) {
  const label = (value: string, fallback: string) => /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(value) ? value : fallback;
  const tag = (value: string) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value);
  const agents = Object.values(hive.registry().agents).filter((agent) => !agent.archived).map((agent, index) => {
    const provider = label(agent.provider ?? 'claude', 'unknown');
    const accepting = availabilityFields(resolveAvailability(availability.marksFor(agent.id), !!agent.onHold)).accepting
      && !agent.disconnected && agent.status !== 'gone';
    return { accountKey: `${provider}:${agent.account ?? 'default'}`,
      agent_label: label(agent.name, `Agent ${index + 1}`), skills: (agent.capabilities ?? []).filter(tag),
      provider, plan_tier: 'Unavailable', accepting, quota: { kind: 'unavailable' as const } };
  });
  const resources: { ram_free_pct?: number; disk_free_pct?: number } = {};
  const ram = totalmem();
  if (ram > 0) resources.ram_free_pct = Math.max(0, Math.min(100, Math.round(freemem() * 10_000 / ram) / 100));
  const root = hive.root();
  if (root) try {
    const disk = statfsSync(root), blocks = Number(disk.blocks), available = Number(disk.bavail);
    if (blocks > 0) resources.disk_free_pct = Math.max(0, Math.min(100, Math.round(available * 10_000 / blocks) / 100));
  } catch { /* an unavailable disk sample is omitted, never invented */ }
  return buildLocalStatusPayload(snapshotSeq, Date.now(), agents, [], resources);
}

/**
 * t-916: teams that paired under the old rules and have been unable to talk ever since.
 *
 * This is the case on the operator's own machines right now: two peers paired days ago, both with
 * every switch off, both showing as unreachable for anything they tried to send. Runs ONCE, latched
 * in config, and says what it changed rather than changing it silently.
 */
function applyPairGrantMigration(): void {
  const cfg = readConfig().teams;
  if (!cfg || !teamLink) return;
  const peers = Object.values(teamLink.listPeers());
  const out = grantOnUpgrade({
    current: cfg,
    pairedPeerIds: peers.map((p) => p.team_id),
    peersWithoutConsent: peers.filter((p) => p.orchestrationConsent !== true).map((p) => p.team_id),
    alreadyMigrated: cfg.pairGrantMigrated === true
  });
  if (!out.notify) {
    // Latch even when nothing changed, so a machine that was already open never re-checks.
    if (cfg.pairGrantMigrated !== true) writeConfig({ teams: { ...cfg, pairGrantMigrated: true } });
    return;
  }
  // t-916 2g (Ryan's M5): grant the peers FIRST and latch only if every one of them actually
  // landed. Measured by him: an EIO on the atomic rename while granting the SECOND peer still
  // latched and still logged success, so the healthy retry never came and peer2 was left unable to
  // talk — a failure that reports itself as a completion is worse than one that reports nothing.
  const grantLink = teamLink;
  const failed = out.peers.filter((id) => grantLink.setPeerOrchestrationConsent(id, true) !== true);
  if (failed.length > 0) {
    hive.appendLog({ kind: 'team-pair-grant-migration-failed', peers: failed.length,
      granted: out.granted });
    // No latch: the next launch tries again, which is the whole point of not latching here.
    return;
  }
  writeConfig({ teams: { ...cfg, ...out.config, pairGrantMigrated: true } });
  hive.appendLog({ kind: 'team-pair-grant-migrated', granted: out.granted, peers: out.peers.length });
}

/**
 * t-940 — the ONE place a recipient LABEL becomes a peer.
 *
 * It was written out three times (the send path, the routing extension's resolver, and a refusal
 * hook that explained why the other two had said no), and the three copies did not agree: two of
 * them also required `orchestrationConsent`, so a paired team was a peer for one question and not a
 * peer for another. That disagreement is what the operator met — a message to a machine they had
 * just paired with bounced off a permission whose switch they could not find, "EN NINGUN LUGAR DE LA
 * APP EXISTE ESE PUTO PERMISO".
 *
 * So the rule is here, once, and it is only about IDENTITY: which pinned team answers to this name.
 * Whether something may be SENT is the caller's question, asked after this one — and for a message
 * the answer is pairing itself (see `pairGrant.ts`), while for WORK it is `orchestrationConsent`,
 * still enforced per envelope at dispatch in `drainOffloadPeer`.
 *
 * Matched case-insensitively across every name a peer legitimately answers to, which is what the
 * three copies did and the only part of them worth keeping.
 */
function findPeerByLabel(peers: Record<string, TeamRecord>, label: string): TeamRecord | null {
  const wanted = String(label).toLowerCase();
  return Object.values(peers).find((p) => [p.team_id, p.team_name, p.codename, p.host_name]
    .some((value) => value?.toLowerCase() === wanted)) ?? null;
}

/**
 * t-921 R3 — may this machine dial another one RIGHT NOW?
 *
 * Read live, every time, because that is the whole point of these two switches. The emergency stop
 * means "stop talking to other machines now", and a beat that read it once and then spent seconds
 * handshaking peers and 254 connects sweeping a subnet would keep dialling long after the operator
 * pressed it. `peerComm` is the same statement in calmer words.
 *
 * Same class as Ryan's H2 and R2 one level up: a decision read before an await and acted on after
 * it is not the decision the operator is making.
 */
/**
 * t-940 R2 (Ryan) — MAY WE FINISH A PAIRING THE OPERATOR ALREADY CONFIRMED?
 *
 * Separate from `teamDialingAllowed` because the general gate makes the pairing fix circular, and
 * he measured it with the SHIPPED defaults: `peerComm` starts false and is turned on BY a completed
 * pairing (`grantOnPair`). So the beat returned at the generic gate, `retryConfirmedPairings` never
 * ran, and with one TCP direction broken the pair ended 0/1 — the switch that a pairing grants was
 * the switch that stopped the pairing finishing. My own tests hid it: the fixture's beat skips the
 * gates, and the sliced ones defaulted `peerComm` to true.
 *
 * WHAT THIS PERMITS, and it is deliberately the smallest thing that closes the loop: re-sending
 * OUR OWN already-signed confirm to ONE identity this operator pressed Pair on, whose fingerprint
 * we hold, over an address that identity gave us. No sweep, no announce, no message traffic, no new
 * peer — `retryConfirmedPairings` walks only `confirmedByMe` rows and everything it can do is
 * complete a ceremony that is already two-thirds done.
 *
 * WHAT IT DOES NOT PERMIT: the emergency stop still wins. That switch means "stop talking to other
 * machines now", it is on screen, and a pairing in flight is not an argument against it.
 */
function teamPairingContinuationAllowed(): boolean {
  return readConfig().teams?.emergencyStop !== true;
}

function teamDialingAllowed(): boolean {
  const teams = readConfig().teams;
  // t-926 (Kelly's advisory on the t-921 gate): `peerComm === true`, not `!== false`. Every other
  // reader of this key in main treats an ABSENT value as OFF — the send path, the inbound guard, the
  // routing extension, the artifact and status paths, and the `gates` the snapshot publishes to the
  // sidebar — and t-629c already wrote the rule down when it made `readConfig` merge
  // DEFAULT_TEAMS_CONFIG: "every capability gate needs a real boolean to compare against". This one
  // line read it the other way, so an absent value meant DIAL. The two answers then contradicted
  // each other on the same config: the sidebar was told peerComm was off and blocking while the beat
  // was handshaking peers, which is the worst shape a consent flag can have. Absent consent is not
  // consent, and the fail-closed direction is the only safe one for a switch that puts packets on
  // someone else's machine.
  return teams?.emergencyStop !== true && teams?.peerComm === true;
}

/**
 * t-921 — one handshake, bounded, that says WHO answered an address.
 *
 * This is the whole difference between the beat and a port scanner. `requestHandshake` verifies the
 * reply's signature and gives back the peer's own team_id; a completed TCP connect gives back
 * nothing. Ryan measured LocalSend requiring the same thing (t-917): "an unrelated open TCP port is
 * insufficient". After a DHCP shuffle the address a peer used can be answered by a printer, and
 * "something is listening" must never read as "they are back".
 *
 * Bounded twice over: `requestHandshake`'s own default is 10s, which is right for an operator who
 * clicked Pair and far too long for a beat, so it gets its own controller — and the layer's abort
 * still cancels it, because a torn-down layer must not keep dialling.
 */
async function teamHandshakeAt(host: string, port: number, signal?: AbortSignal): Promise<TeamHandshake | null> {
  const link = teamLink;
  if (!link || signal?.aborted) return null;
  const bounded = new AbortController();
  const stop = setTimeout(() => bounded.abort(), HANDSHAKE_TIMEOUT_MS);
  const cancel = () => bounded.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await requestHandshake(host, port, signOwnHandshake(link.ensureSelf()), bounded.signal);
  } catch {
    // A refused, timed-out or unverifiable handshake is an ordinary outcome on a sweep: it is the
    // answer "not a peer", not an error to surface.
    return null;
  } finally {
    clearTimeout(stop);
    signal?.removeEventListener('abort', cancel);
  }
}

/**
 * t-921 — the bounded /24 sweep: find the peer multicast cannot reach.
 *
 * Two stages on purpose. The cheap one opens up to 50 connects per interface with a 500 ms budget
 * and only NOMINATES the hosts that answer; the expensive one asks those few who they are. A
 * verified reply becomes a CANDIDATE through the same `pairing.onAnnounce` a multicast announce
 * goes through — discovery, not authorization: the operator still pairs it.
 *
 * A swept host that turns out to be a peer we already trust is also a sighting, which is the case
 * the operator reported: two Windows machines that paired with the Linux box, could reach each
 * other over TCP, and both read "disconnected" because the only thing that fed presence was an
 * announce neither of them received.
 */
async function runTeamSweep(signal?: AbortSignal): Promise<boolean> {
  const link = teamLink;
  const pairing = teamPairing;
  if (!link || !pairing) return false;
  const generation = teamLinkGeneration;
  const stillCurrent = () => signal?.aborted !== true && teamLinkGeneration === generation && teamLink === link;
  const peers = link.listPeers();
  const self = link.ensureSelf();
  // Known addresses first, and they are planned even off-subnet: a peer that moved to another
  // subnet is exactly who we most want to re-reach (see planScan).
  const knownPeers = Object.values(peers)
    .map((p) => peerProbeTarget(p))
    .filter((a): a is { host: string; port: number } => a !== null);
  const plan = planScan({ interfaces: listTeamLanInterfaces(), port: currentTeamPort, knownPeers });
  const reachable: { host: string; port: number }[] = [];
  await probeAll(plan.targets, {
    concurrency: SCAN_CONCURRENCY_PER_INTERFACE,
    timeoutMs: SCAN_PROBE_TIMEOUT_MS,
    // t-921 R3: `probeAll` polls this between waves, so an emergency stop pressed while 254 hosts
    // are being tried stops the rest of them instead of finishing the sweep first.
    signal: { get aborted() { return !stillCurrent() || !teamDialingAllowed(); } },
    onResult: (target, ok) => { if (ok) reachable.push({ host: target.host, port: target.port }); }
  });
  let identified = 0;
  let sighted = 0;
  // t-921 R4: why the sweep stopped early, when it did. Without this the row would read
  // "6 reachable, 0 identified" — which says "six open ports and none of them was a peer" when the
  // truth is that nobody was asked. The numbers would be accurate and the sentence false.
  let interrupted: 'stopped' | 'layer' | null = null;
  // t-923 (Ryan's non-blocking R4 finding): the PROBE phase can be cut short too, and it is the
  // phase that takes the time. `interrupted` used to be set only inside the wave loop below, so a
  // stop landing during the 254 connects with nothing reachable yet left the row saying
  // `interrupted: null` after 50 of 253 connects — "a complete sweep that found nothing", which is
  // the exact falsehood the field was added to prevent. Asked here, before anything is applied.
  if (!stillCurrent()) interrupted = 'layer';
  else if (!teamDialingAllowed()) interrupted = 'stopped';
  for (let i = 0; i < reachable.length; i += HANDSHAKE_CONCURRENCY) {
    if (!stillCurrent()) { interrupted = 'layer'; break; }
    if (!teamDialingAllowed()) { interrupted = 'stopped'; break; }
    const wave = reachable.slice(i, i + HANDSHAKE_CONCURRENCY);
    const replies = await Promise.all(wave.map(async (target) =>
      ({ target, reply: await teamHandshakeAt(target.host, target.port, signal) })));
    // t-921 R4: same rule one level in. Eight handshakes were in flight when the stop landed; they
    // are allowed to finish, and then nothing is applied — no candidate, no sighting, no address.
    if (!stillCurrent()) { interrupted = 'layer'; break; }
    if (!teamDialingAllowed()) { interrupted = 'stopped'; break; }
    for (const { target, reply } of replies) {
      if (!reply || !stillCurrent()) continue;
      const verdict = candidateFromHandshake({ reply, host: target.host, port: target.port, selfTeamId: self.team_id });
      if (!verdict.ok) continue;
      const announce = verdict.announce;
      // The same refusal the multicast path makes, for the same reason: a host claiming a team_id
      // we have pinned to a different key is a spoof, and finding it by sweeping changes nothing.
      const conflict = pinnedIdentityConflict(announce);
      if (conflict) {
        hive.appendLog({ kind: 'team-identity-conflict', team_id: announce.team_id, addr: target.host,
          expectedFingerprint: conflict.fingerprint, receivedFingerprint: announce.fingerprint });
        continue;
      }
      identified += 1;
      pairing.onAnnounce(announce, target.host);
      // t-921 R2: the same re-read, for the same reason. `peers` here is older than the handshakes
      // that just came back, and an unpair during a sweep is exactly as ordinary as one during a
      // heartbeat. A machine that was unpaired mid-sweep still becomes a CANDIDATE on the line
      // above — that is discovery offering it again, which is right; what it must not do is come
      // back as a trusted peer with a refreshed address.
      if (link.listPeers()[announce.team_id]) {
        teamPeerSeen?.set(announce.team_id, Date.now());
        link.markPeerAddress(announce.team_id, { host: target.host, port: announce.port });
        // t-921 R1 (Ryan's M3): finding them ENDS the run of failures. Without this the recovery
        // left `failures: 1` behind, so a SECOND move went to 2 — past the first-failure trigger —
        // and the beat waited out the full five-minute clock with the stale address on the record.
        teamProbeState?.delete(announce.team_id);
        sighted += 1;
      }
    }
  }
  // One row per sweep, not per host: 254 probes are not 254 pieces of news. `partial` is the honest
  // half of a fixed /24 — an empty result on a /16 does not mean nobody is there.
  const partial = plan.interfaces.some((name) => plan.coversWholeSubnet[name] !== true);
  hive.appendLog({ kind: 'team-sweep', interfaces: plan.interfaces, skipped: plan.skipped,
    targets: plan.targets.length, reachable: reachable.length, identified, sighted, interrupted,
    partial });
  // t-923: the same facts, for the person instead of the log. Written only while this layer is
  // still the current one — the t-921 H2 rule: a sweep whose layer was replaced mid-flight must not
  // publish coverage into the layer that replaced it (and nobody is left to show it anyway).
  if (stillCurrent()) {
    teamLastSweep = { interfaces: plan.interfaces, skipped: plan.skipped, partial, interrupted };
  }
  return sighted > 0 || identified > 0;
}

/**
 * t-921 — one beat: refresh the peers we cannot hear, and sweep on a slower clock.
 *
 * GATES, read LIVE every beat (the t-916 2b rule — a gate read once at layer start is a gate that
 * stops being true): the emergency stop and `peerComm` both stop it, because probing is an exchange
 * with another machine and the UI already tells the operator that those switches are what is in the
 * way. `discovery: false` stops the SWEEP only — knocking on the door of a machine we already
 * paired with is not discovery, and a peer we trust should not go dark because we stopped listening
 * to multicast.
 */
/**
 * t-924 — ONE beat at a time, per layer.
 *
 * WHY A GUARD AND NOT A CHAINED `setTimeout`: the cadence is the point. A chain restarts the clock
 * after each beat, so a run of slow sweeps quietly stretches the 15 s heartbeat into 15 s + however
 * long the last sweep took. The guard keeps the clock fixed and drops the tick it cannot serve,
 * which is what a heartbeat should do when it is late.
 *
 * WHY A FLAG IS SAFE HERE, stated because a flag that never clears is a feature that turns itself
 * off: every await inside a beat is bounded — `HANDSHAKE_TIMEOUT_MS` per handshake, and `probeAll`'s
 * per-target timeout inside bounded waves — so a beat cannot hang for ever, and `finally` releases
 * it on the failure path too.
 *
 * WHAT OVERLAP ACTUALLY COST (not only wasted connects, which is how I first reported it): two beats
 * probe the same silent peer, and both fold their own result into `teamProbeState` after their own
 * await. If the successful one writes first and the failed one second, the peer ends the pair of
 * beats with `failures: 1` — and `failures === 1` deliberately nulls the sweep clock to wake the
 * sweep early, so an overlap could buy a full extra /24 sweep for a peer that had just answered.
 */
async function runPresenceBeat(): Promise<void> {
  const link = teamLink;
  if (!link || !teamPairing) return;
  const generation = teamLinkGeneration;
  if (teamBeatRunning?.generation === generation) {
    // One row, and it carries how long the beat it skipped has been running: "the beat is slower
    // than its own interval" is the fact an operator (or the next card) needs, and a skipped tick
    // with no trace would make a slow sweep look like a beat that simply did nothing.
    hive.appendLog({ kind: 'team-beat-skipped', reason: 'previous beat still running',
      elapsedMs: Date.now() - teamBeatRunning.startedMs });
    return;
  }
  teamBeatRunning = { generation, startedMs: Date.now() };
  try {
    await runPresenceBeatOnce();
  } finally {
    // Only if it is still OURS. A beat whose layer was replaced mid-flight would otherwise clear the
    // flag held by the new layer's beat and let the very overlap this exists to stop happen again.
    if (teamBeatRunning?.generation === generation) teamBeatRunning = null;
  }
}

/**
 * t-940 R1 (Ryan) — FINISH A PAIRING THIS OPERATOR ALREADY CONFIRMED, over whichever direction works.
 *
 * WHAT HE MEASURED at 787b06e08, and it is the half my first cut missed: with A->B working and
 * B->A refused, the ORDER of the two clicks decided the outcome. Blocked side first was fine (the
 * stored press applies when the working side's handshake arrives). Working side first was not: A
 * pressed, B accepted, B's outbound confirm hit ECONNREFUSED, and both machines stayed unpaired no
 * matter how often either of them pressed. One operator gesture on each side, and nothing to show
 * for it.
 *
 * Two things fix that, and this is the second. `completeSymmetricPairing` now finalises on a failed
 * exchange when it already holds both artifacts — that pairs the side that could not send. This
 * pairs the OTHER side: our own confirm never arrived, so the beat that is already dialling every
 * 15 s carries it again, through the direction that does work.
 *
 * BOUNDED, because a retry loop that dials on a timer is exactly the thing this file keeps
 * refusing to grow: only rows this operator HAS confirmed (`confirmedByMe`) and that are still
 * missing the peer's record; one attempt per row per beat; the same live gates, generation checks
 * and abort signal as every other dial in the beat. It grants nothing — `recordPeerConfirm` still
 * checks the fingerprint it was shown, and pinning still goes through `finalizeAndPinIfReady`.
 */
async function retryConfirmedPairings(signal: AbortSignal | undefined, stillCurrent: () => boolean): Promise<boolean> {
  const link = teamLink;
  const pairing = teamPairing;
  if (!link || !pairing) return false;
  let changed = false;
  for (const row of pendingAwaitingOurConfirm(pairing.listPending())) {
    if (!stillCurrent() || !teamPairingContinuationAllowed()) break;
    // t-940 R3/M3 (Ryan) — THE LIST IS A SNAPSHOT AND THE LOOP HAS AWAITS IN IT.
    //
    // `pendingAwaitingOurConfirm` is read once, before the first dial. Every row after the first
    // is therefore acted on with a list that is as old as all the confirms before it: he held row
    // A's confirm open, cancelled row B during that await, released A — and we still sent our
    // signed confirm to B, whose pending row no longer existed. The operator had withdrawn, and
    // the machine went on asking on their behalf.
    //
    // Identity, not presence: `=== row` and not `!== undefined`, because a row can also be
    // REPLACED during the await — a new handshake from that team_id builds a fresh object — and
    // sending against the old one would be disclosing on the strength of a ceremony that has been
    // superseded. The object we planned to dial for has to still be the object on file.
    //
    // This is the class this whole layer keeps meeting (t-921 H2/R2/R3, t-924, t-928): a value
    // read before an await and acted on after it. I reintroduced it in the fix for R1, which is
    // the honest way to say that knowing the shape is not the same as checking for it.
    if (pairing.getPending(row.team_id) !== row) continue;
    let reply;
    try {
      reply = await requestPairingConfirm(row.host, row.port, signOwnConfirm(link.ensureSelf(), currentTeamPort), signal);
    } catch {
      continue;   // still unreachable this beat; the row keeps waiting, exactly as it did
    }
    // The same post-await re-read every other dial in this file makes: an unpair, a layer swap or
    // a Cancel during those milliseconds must not be overwritten by a reply that predates it.
    if (!stillCurrent() || reply.kind !== 'confirm') continue;
    if (!pairing.recordPeerConfirm(reply)) continue;      // a different key is a different machine
    hive.appendLog({ kind: 'team-pairing-completed-by-beat', team_id: row.team_id });
    finalizeAndPinIfReady(row.team_id);
    changed = true;
  }
  return changed;
}

async function runPresenceBeatOnce(): Promise<void> {
  const link = teamLink;
  if (!link || !teamPairing) return;
  const generation = teamLinkGeneration;
  const signal = teamLinkAbort?.signal;
  const stillCurrent = () => signal?.aborted !== true && teamLinkGeneration === generation && teamLink === link;
  // t-940 R2: BEFORE the generic gate, and that order is the fix. `peerComm` ships false and is
  // granted by a completed pairing, so gating the completion of a pairing on it is a circle the
  // operator cannot get out of: Ryan measured 0/1 with the shipped defaults and one direction
  // broken. This call has its own narrower permission (`teamPairingContinuationAllowed`) and can
  // do nothing but finish a ceremony this operator already confirmed.
  // Asked before awaiting, and that is not a micro-optimisation: `await` suspends the beat, and
  // with nothing to finish the beat would yield before reaching its first handshake for no reason.
  // t-924's and t-928's harnesses measure the beat AT that first suspension point, which is how
  // this showed up — but the behaviour they pin is real: a beat with no work to do should not
  // become asynchronous before its work starts.
  const finishedPairing = pendingAwaitingOurConfirm(teamPairing.listPending()).length > 0
    ? await retryConfirmedPairings(signal, stillCurrent)
    : false;
  if (!teamDialingAllowed()) {
    // The beat stops here as it always did — but news is news, and the pairing that just completed
    // has to reach the screen even though nothing else in this beat may run.
    if (finishedPairing && stillCurrent()) broadcastTeamsChanged();
    return;
  }
  const now = Date.now();
  const peers = link.listPeers();
  const candidates = Object.values(peers).map((p) => ({
    team_id: p.team_id,
    // Anything we have heard counts as hearing them: an announce this layer received, or the
    // persisted value a restart fell back to. Probing a peer that just announced is pure cost.
    lastSeenMs: Math.max(p.last_seen ?? 0, teamPeerSeen?.get(p.team_id) ?? 0),
    lastProbeMs: teamProbeState?.get(p.team_id)?.lastProbeMs,
    failures: teamProbeState?.get(p.team_id)?.failures,
    hasAddress: peerProbeTarget(p) !== null
  }));
  // t-921 R1 (Ryan's M3, the announce half): the backoff counts failures SINCE we last heard them,
  // so a peer that came back on its own must not keep a count from before. Only peers inside the
  // announce window are touched, which is why W18's permanently-absent peer still widens.
  for (const peer of candidates) {
    if (now - (peer.lastSeenMs ?? 0) < HEARTBEAT_FRESH_MS && teamProbeState?.get(peer.team_id)) {
      teamProbeState.delete(peer.team_id);
    }
  }
  let changed = false;
  for (const teamId of shouldProbe(candidates, now)) {
    // Between two handshakes is exactly where an emergency stop lands when a floor has several
    // silent peers: the gate is asked again rather than once at the top.
    if (!stillCurrent() || !teamDialingAllowed()) return;
    const target = peerProbeTarget(peers[teamId]);
    if (!target) continue;
    // t-928 R1 (Ryan's M1): the baseline is the sighting that SELECTED this peer, not a fresh read
    // taken when we finally get to it. `shouldProbe` computes the whole due list before ANY handshake,
    // and the loop is sequential — so for the second peer in a beat, an earlier peer's await sits
    // between the freshness decision and the read. Measured by him: A and B both due, B announces
    // from its new address while A's handshake is in flight, and B's `heardBefore` then captures that
    // announce, so its own failure compares equal and is recorded — `failures: 1` and 253 probes for a
    // machine the beat had already been told is present. Reading `candidates` (built before the first
    // await) restores the comparison the guard was supposed to make, and it reads BOTH sources of
    // presence — the live sighting Map and the persisted `last_seen` on the record.
    const heardBefore = candidates.find((c) => c.team_id === teamId)?.lastSeenMs ?? 0;
    const reply = await teamHandshakeAt(target.host, target.port, signal);
    // t-921 R1 (Ryan's H2): the FIRST thing after the await, before anything is read or written.
    // Measured: abort the layer mid-handshake and replace it synchronously, and the old beat wrote
    // a failure into the NEW layer's map and reset the NEW sweep clock; a reply that resolved in
    // that window wrote NEW presence. Every map and clock below is a module global that teardown
    // replaces, so the generation has to be re-checked on this side of the suspension.
    if (!stillCurrent()) return;
    // t-921 R4 (Ryan's boundary, god's decision): STOPPING IS STOPPING for what was already in
    // flight too. The socket that was open when the operator pressed it may finish — we cannot
    // un-send it — but its RESULT is discarded: no failure recorded, no presence, no sweep clock
    // reset. Measured: a stop during a heartbeat still wrote `failures: 1` and woke the sweep,
    // because the live gates above guard the next DIAL and this is the processing after one.
    if (!teamDialingAllowed()) return;
    // WHO answered, and with WHOSE KEY. A reply from another team_id at that address is a failed
    // probe for THIS peer (the printer-on-the-old-IP bug); a reply carrying this peer's team_id
    // signed with a different key is a spoof that `gateway.ts` cannot refuse on its own, because
    // it verifies ownership of the key IN the reply and nothing about the key we pinned (H1).
    //
    // t-921 R2 (Ryan): and the TRUST is re-read here too, not carried across the await. `peers` was
    // read before the handshake; an operator who unpairs while it is in flight does NOT restart the
    // layer, so the generation guard above cannot see that — and the old record would still say the
    // reply matches a machine we no longer trust. Measured with the real store and the real
    // `unpairRequest`: the pin was gone from disk and the beat still recorded a sighting.
    const pinned = link.listPeers()[teamId];
    if (!pinned) { teamProbeState?.delete(teamId); continue; }
    const verdict = replyIsPinnedPeer(reply, pinned, teamId);
    if (reply && !verdict.ok && isIdentityConflict(verdict.reason)) {
      hive.appendLog({ kind: 'team-identity-conflict', team_id: teamId, addr: target.host,
        expectedFingerprint: pinned.fingerprint, receivedFingerprint: reply.fingerprint });
    }
    // t-928: AN ANNOUNCE THAT ARRIVED WHILE WE WERE KNOCKING IS NEWER EVIDENCE THAN THE KNOCK.
    //
    // Discovery's `onCandidate` writes the sighting straight into `teamPeerSeen` and does not restart
    // the layer, so the generation guard above cannot see it — the generation is identical. Measured
    // by Ryan with the real callback and the real beat: hold the handshake to the peer's OLD address,
    // let a valid announce arrive from its NEW one, then let the old handshake fail. The beat folded
    // `failures: 1` over a peer it had just been told is present, and `failures === 1` nulls the
    // sweep clock on purpose, so that stale failure bought a 253-host sweep for a machine that had
    // announced itself half a second earlier. The failure is not wrong about the ADDRESS — nobody
    // answered there — it is wrong about the PEER, which is what the probe state is about.
    //
    // A conflict row is logged above before this returns: newer presence must not swallow the one
    // signal that says somebody is impersonating a peer we pinned.
    //
    // ON MILLISECOND PRECISION: I claimed the announce freshness window made an equal-millisecond
    // comparison safe, and Ryan disproved it — a peer waiting behind another peer's await can be
    // announced at any time, including the same millisecond, long after `shouldProbe` looked at it.
    // The claim was about the wrong instant. With the baseline taken from the selection snapshot the
    // window is the whole beat rather than the gap between two lines, so any announce that arrives
    // after the beat decided to probe is strictly newer than what it decided on.
    // t-928 R2 (Ryan): the AFTER side has to read the same two places the BEFORE side does. The
    // baseline folds in the persisted `last_seen`, but this comparison read only the live Map — so a
    // PAIRING completing during the probe, which writes `last_seen` on the record and touches no Map,
    // was invisible here. He measured it with the real `PairingState` and the production
    // `finalizeAndPinIfReady`: the record said 9000100, the Map was empty, and the late failure still
    // landed `failures: 1` and 253 probes on a machine that had just finished pairing. I had claimed
    // the new baseline closed that gap; it did not, because a baseline is only half of a comparison.
    // `pinned` is already re-read here for trust (t-921 R2), so reading it costs nothing.
    const heardAfter = Math.max(teamPeerSeen?.get(teamId) ?? 0, pinned.last_seen ?? 0);
    if (!verdict.ok && heardAfter > heardBefore) {
      // They answered, just not at the address we tried: the run of failures is over, exactly as it
      // is when the sweep finds them (t-921 R1). Nothing is recorded, so nothing wakes the sweep.
      teamProbeState?.delete(teamId);
      continue;
    }
    const outcome = applyProbe({ team_id: teamId, hasAddress: true,
      failures: teamProbeState?.get(teamId)?.failures }, verdict.ok, Date.now());
    teamProbeState?.set(teamId, { failures: outcome.failures, lastProbeMs: outcome.lastProbeMs });
    if (outcome.seenAt !== null) { teamPeerSeen?.set(teamId, outcome.seenAt); changed = true; }
    // The address we had stopped answering AS THEM, and the likeliest reason is that they moved:
    // that is the case the sweep exists for, so it stops waiting out its own clock. Only on the
    // FIRST failure — a machine that is simply off would otherwise buy a 254-host sweep every
    // beat, which is the cost the two clocks were separated to avoid.
    if (outcome.failures === 1) teamLastSweepMs = null;
  }
  // t-940 R1 ran this here, before the sweep. R2 moved it to the top of the beat (see above), so
  // what is left is folding its result into the same `changed` the rest of the beat uses.
  if (finishedPairing) changed = true;
  if (readConfig().teams?.discovery !== false && sweepDue(teamLastSweepMs, now)) {
    // The sweep is the expensive half and it starts AFTER every handshake above has resolved, so it
    // gets its own live reading rather than the one taken at the top of the beat.
    //
    // t-921 R4: the gate comes BEFORE the stamp, not after. Stamping first meant a beat stopped on
    // this line still recorded "swept at NOW" and pushed the next real sweep five minutes out — a
    // clock that says something happened when nothing did.
    //
    // HONEST NOTE ON ITS MUTANT: swapping these two lines back reddens nothing today, because the
    // post-await gate in the heartbeat loop above already returns on a stop and there is no other
    // suspension between the top of the beat and this line. It is kept in the right order anyway —
    // the day another await appears above, the ordering is what makes the difference — but it is
    // defensive, not measured, and saying so is better than pretending a case covers it.
    // The stamp stays BEFORE the sweep for a different reason that IS load-bearing: a sweep slower
    // than one beat would otherwise be started again by the next beat.
    if (!stillCurrent() || !teamDialingAllowed()) return;
    teamLastSweepMs = now;
    const coverageBefore = teamLastSweep;
    if (await runTeamSweep(signal)) changed = true;
    // t-923: a sweep that found nobody used to be silent, and that is precisely the sweep whose
    // coverage the sidebar has to state — "nothing found" and "we could not look everywhere" are
    // the same screen. One snapshot per sweep, so every five minutes at worst.
    if (teamLastSweep !== coverageBefore) changed = true;
  }
  if (changed && stillCurrent()) broadcastTeamsChanged();
}

function startTeamLink(teams: TeamsConfig | undefined): void {
  // Config writes rebuild the transport, but must not erase an operator's in-flight pairing.
  // Carry only process-local ceremony state when Teams remains enabled; completed trust is
  // already durable in teams.json, and disabling Teams intentionally discards pending intent.
  const pairingSession = sessionForTransportRestart(teamPairing, teams?.enabled === true);
  stopTeamLink(); // idempotent: a config re-save re-derives from scratch, never layers state
  if (!teams?.enabled) {
    teamsGatewayFailure = null; // t-2015: "layer is off" and "its listener failed" must never both show
    // A subscribed renderer may still hold the last enabled snapshot. Publish
    // the completed stop immediately so every open window removes Teams UI.
    broadcastTeamsChanged();
    return;
  }

  const link = new TeamLink({
    hiveRoot: () => hive.root(),
    userDataDir: () => app.getPath('userData'),
    hostName: hostname(),
    mspcVersion: app.getVersion(),
    capabilities: [STATUS_FEATURE]
  });
  // t-772 R2/H2 (Ryan): the identity reaches the LAN through discovery's announce and the pairing
  // handshake, and those closures hold whatever they were given for the life of the layer. A
  // provisional identity published here is one a peer can pin and this machine will never claim
  // again, so the layer does not come up at all until teams.json holds the identity it would
  // announce. The operator is told why; a later config write (or the disk coming back) retries.
  const identity = link.durableSelf();
  if (!identity.ok) {
    teamsStartFailure = `Teams did not start: ${peerWriteErrorMessage(identity.reason)}`;
    console.error(`[teamlink] refusing to publish an identity that is not on disk (${identity.reason}); Teams stays off.`);
    broadcastTeamsChanged();
    return;
  }
  teamsStartFailure = null;
  teamsGatewayFailure = null; // t-2015: a fresh attempt starts clean; the listener below may re-set this
  teamLink = link;
  const statusRoot = hive.root();
  teamStatus = statusRoot ? new TeamStatusStore(statusRoot) : null;
  const generation = teamLinkGeneration;
  const abort = new AbortController();
  teamLinkAbort = abort;
  const layerIsCurrent = () => teamLinkGeneration === generation && teamLink === link && !abort.signal.aborted;
  const pairing = new PairingState(pairingSession);
  teamPairing = pairing;
  const self = identity.record; // durable by construction: durableSelf() refused above otherwise
  const envelopeFeatures = new Set(['envelope-v1']);
  teamEnvelopeFeatures = envelopeFeatures; // t-797: the response leg signs with the same set
  // t-799 announces one MORE feature on the gateway than the envelope set signs with, on purpose:
  // STATUS_FEATURE says "this peer can serve status", which is a capability, not something the
  // response leg signs. Keeping the two sets separate is what lets t-797's signing set stay exact.
  const gatewayFeatures = new Set(['envelope-v1', STATUS_FEATURE]);
  let publishStatus: (() => Promise<void>) | null = null;
  if (statusRoot) {
    const delivery = new TeamDeliveryStore(statusRoot);
    delivery.setStopped(false);
    const workflows = new TeamWorkflowStore(statusRoot);
    const offload = new TeamOffloadStore(statusRoot);
    const convergence = new TeamConvergenceStore(statusRoot);
    const transfers = new ArtifactTransferStore(statusRoot);
    const quarantine = new TeamQuarantine(statusRoot);
    const currentPeer = (teamId: string) => link.listPeers()[teamId];
    const pipeline = new TeamInboundPipeline(statusRoot, delivery, {
      authorize: (envelope) => {
        const peer = currentPeer(envelope.origin_team), cfg = readConfig().teams;
        // t-776: baseKnown/baseCompatible were the literals `false`, which made this predicate
        // unable to return true for ANY task_request — the inbound-dark posture C10 pinned. They
        // are now computed against the real repository. Every other gate is untouched: turning
        // inbound on still needs enabled + peerComm + remoteTaskIn + per-peer consent + the role
        // pairing + a budget that fits. This adds a NINTH condition, it does not relax eight.
        const base = envelope.type === 'task_request'
          ? baseFactsFor({ git: realGit }, { projectId: String(envelope.payload.project_id ?? ''),
              baseCommit: String(envelope.payload.base_commit ?? ''), registeredRepos: readConfig().registeredRepos ?? [] })
          : { baseKnown: true, baseCompatible: true, refusal: null };
        const taskAllowed = envelope.type !== 'task_request' || inboundTaskAllowed({ remoteTaskIn: cfg?.remoteTaskIn === true,
          stopped: cfg?.emergencyStop === true, peerConsent: peer?.orchestrationConsent === true,
          // t-776 R2 (Ryan H2): the peer's authority is DERIVED from a live grant we issued, not
          // read from `peer.role`. That field turned out to have no writer at all — nothing ever
          // sets it to 'orchestrator' — so the gate was consulting a value that could only ever be
          // its default: the same "wired to a constant" shape as the base booleans, arrived at by
          // accident rather than design. A grant that has lapsed now reads as 'normal', which is
          // what makes role-proof-v2's expiry load-bearing on the receiving side.
          peerRole: link.peerRoleAuthority(envelope.origin_team), selfRole: link.ensureSelf().role,
          baseKnown: base.baseKnown, baseCompatible: base.baseCompatible, budgetAllowed: inboundTaskBudgetAllowed(envelope) });
        if (peer && cfg?.peerComm === true && taskAllowed) return { allowed: true };
        // A gate that refuses for a reason nobody can read is how an operator concludes the
        // feature is simply broken. Say which of the several different things went wrong.
        const reason = !peer || cfg?.peerComm !== true ? 'peer communication is not authorized'
          : base.refusal ?? 'peer communication is not authorized';
        if (base.refusal) hive.appendLog({ kind: 'team-task-base-refused', team_id: envelope.origin_team,
          project: String(envelope.payload.project_id ?? ''), reason: base.refusal });
        return { allowed: false, reason, action: 'reject' };
      },
      policy: (envelope) => envelope.destination_team === self.team_id && readConfig().teams?.emergencyStop !== true
        ? { allowed: true } : { allowed: false, reason: 'destination or emergency-stop policy refused', action: 'reject' },
      budget: (envelope) => inboundTaskBudgetAllowed(envelope)
        ? { allowed: true } : { allowed: false, reason: 'signed task budget exceeds envelope budget', action: 'reject' }
    });
    teamAccepted = new AcceptedRequestStore(acceptedRequestsPath(statusRoot));
    teamTaskMeter = new RemoteTaskMeter(remoteTaskMeterPath(statusRoot));
    teamDelivery = delivery; teamWorkflows = workflows; teamOffload = offload; teamConvergence = convergence;
    teamTransfers = transfers; teamQuarantine = quarantine; teamPipeline = pipeline;
    // t-800a: C7's review ritual finally has a caller. The label is display-only (the UNTRUSTED
    // banner); identity stays the pinned team_id.
    teamReviewDesk = new LocalReviewDesk({
      quarantine,
      convergence,
      teamLabel: (teamId) => {
        const peer = link.listPeers()[teamId];
        return peer?.team_name ?? peer?.codename ?? teamId;
      }
    });
    teamArtifactSender = async (teamId, selectedPath) => {
      if (!layerIsCurrent()) throw new Error('teams was disabled or reconfigured');
      const peer = currentPeer(teamId), address = peer?.addresses[0];
      if (!peer || !address) throw new Error('paired team is unavailable');
      const expectedFingerprint = peer.fingerprint;
      const selected = lstatSync(selectedPath);
      if (selected.isSymbolicLink() || !selected.isFile()) throw new Error('only regular files can be transferred');
      if (selected.size <= 0 || selected.size > MAX_TRANSFER_BYTES) throw new Error('file is empty or exceeds the transfer limit');
      const file = basename(selectedPath);
      if (!manualTransferFileAllowed(file)) throw new Error('file name was refused by the secret scanner');
      const bytes = readFileSync(selectedPath);
      if (bytes.length !== selected.size || bytes.length > MAX_TRANSFER_BYTES) throw new Error('file changed while it was being selected');
      // t-806: the name check above cannot see a credential pasted into an innocently named file.
      // Refuse by CONTENT too, before the signing key is even loaded. The kind is reported; the
      // matched text never is.
      const secretKind = secretContentKind(bytes);
      if (secretKind) throw new Error(`file contents were refused by the secret scanner (${secretKind})`);
      const { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData'));
      const offer = await sendOutboundArtifact({ host: address.host, port: address.port,
        peerPublicKey: peer.pubkey, privateKeyPem, originTeam: self.team_id, destinationTeam: peer.team_id,
        contentType: manualTransferContentType(file), project: 'manual-transfer', correlationId: randomUUID(),
        files: [file], bytes, fileAllowed: (entry) => entry === file && manualTransferFileAllowed(entry),
        liveGates: () => {
          const cfg = readConfig().teams, livePeer = currentPeer(teamId);
          const identityCurrent = layerIsCurrent() && livePeer?.fingerprint === expectedFingerprint;
          return { artifactTransfer: identityCurrent && cfg?.peerComm === true && cfg.artifactTransfer === true,
            codeTransfer: identityCurrent && cfg?.codeTransfer === true,
            codeConsent: identityCurrent && livePeer?.codeTransferConsent === true,
            emergencyStop: !identityCurrent || cfg?.emergencyStop === true };
        }, nextSequence: () => delivery.nextSequence(), signal: abort.signal });
      return offer.transfer_id;
    };
    const drain = (peerId: string) => {
      void drainOffloadPeer({ delivery, offload, peerId, peer: () => currentPeer(peerId),
        facts: (envelope) => { const cfg = readConfig().teams; const reservation = workflows.snapshot(envelope.provenance.workflow_id)?.reservations[envelope.correlation_id]; return {
          layer_current: layerIsCurrent(), emergency_stop: cfg?.emergencyStop === true, peer_comm: cfg?.peerComm === true,
          remote_task_out: cfg?.remoteTaskOut === true, budget_available: reservation?.status === 'reserved' }; },
        send: async (envelope, livePeer) => { const address = livePeer.addresses[0];
          const reply = await requestEnvelope(address.host, address.port, envelope, livePeer.pubkey, abort.signal);
          return reply.kind === 'ack' ? { kind: 'acked' }
            : reply.kind === 'bounce' ? { kind: 'bounced', reason: reply.reason }
              : { kind: 'no-ack', error: 'unexpected artifact request reply' }; }
      });
    };
    let statusPublishing = false;
    publishStatus = async () => {
      if (statusPublishing || !layerIsCurrent()) return;
      const cfg = readConfig().teams;
      if (cfg?.peerComm !== true || cfg.emergencyStop === true) return;
      statusPublishing = true;
      try {
        const { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData'));
        for (const peer of Object.values(link.listPeers())) {
          if (!layerIsCurrent()) return;
          const address = peer.addresses[0];
          if (!address) continue;
          const seq = delivery.nextSequence(), local = buildCurrentTeamStatus(seq);
          if (!local) continue;
          const payload = statusForPeer(local, link.peerSharing(peer.team_id), new Set(peer.capabilities));
          if (!payload) continue;
          const envelope = makeStatusEnvelope({ originTeam: self.team_id, destinationTeam: peer.team_id,
            seq, privateKeyPem, payload });
          try { await requestEnvelope(address.host, address.port, envelope, peer.pubkey, abort.signal); }
          catch { /* status is a periodic hint; the next fresh snapshot retries naturally */ }
        }
      } finally { statusPublishing = false; }
    };
    // t-916: the already-paired case, once, now that teamLink is live.
    applyPairGrantMigration();
    teamMessageRate = teamMessageRate ?? new MessageRate();
    // The one send path, published for the IPC. The route extension below uses the same closure,
    // so the UI and core can never disagree about whether a message was accepted or why not.
    const sendOneMessage = (peerId: string, message: { id?: string; from?: string; to?: string;
      subject?: string; body?: string; conversation?: string }): string | null => {
      // t-916 2g: the machine-wide gates are checked HERE, live, because this is the one path both
      // the IPC and the route extension use. Checking them only at registration meant a switch
      // flipped after the layer started was never seen by the extension.
      const gates = readConfig().teams;
      if (gates?.emergencyStop === true) return 'emergency stop is on, so nothing leaves this machine';
      if (gates?.peerComm !== true) return 'peer communication is off on this machine (Settings > Team)';
      // t-916 2i (Ryan's R2): `remoteTaskOut` is deliberately NOT checked here. It governs sending
      // WORK to another team; a sentence is not work. Measured by him: with peerComm on and
      // remoteTaskOut off the composer queued and the core refused as work-off, so the operator had
      // turned on the switch whose label describes exactly what they were trying to do and it still
      // failed. The task path keeps the switch (see the registration's `enabled`).
      const peer = link.listPeers()[peerId];
      if (!peer) return `no paired team with id ${peerId}`;
      const address = peer.addresses[0];
      if (!address) return `no reachable address for "${peer.codename ?? peerId}" yet`;
      if (teamMessageRate && !teamMessageRate.take(peerId, Date.now())) {
        return `too many messages to "${peer.codename ?? peerId}" in the last minute`;
      }
      const built = buildMessagePayload({ fromAgent: String(message.from ?? 'michael'),
        selfTeam: self.team_id, to: String(message.to ?? ''), subject: String(message.subject ?? ''),
        body: String(message.body ?? ''), conversation: String(message.conversation ?? '') });
      if (!built.ok) return messageRefusalText(built.reason);
      const messageId = randomUUID();
      let envelope: TeamEnvelope;
      try {
        envelope = signTeamEnvelope({
          team_protocol: 1, message_id: messageId, seq: delivery.nextSequence(), type: 'message',
          origin_team: self.team_id, destination_team: peerId, project: TEAM_MESSAGE_PROJECT,
          // t-916 2g (Ryan's H1): these three were empty and `validateUnsignedEnvelope` requires a
          // PROJECT_ID and two UUIDs, so signing failed EVERY time and no message ever left the
          // machine. My tests stubbed the signer, which is exactly why they could not see it.
          //
          // Filled rather than relaxing the shared validation: a peer running code that does not
          // know about a relaxation would reject our envelope, so loosening the rule would trade a
          // local failure for an interoperability one. `correlation_id` and `workflow_id` are the
          // message's own id — a message is its own unit of work, which is truer than inventing an
          // unrelated UUID for each.
          timestamp: Date.now(), correlation_id: messageId, parent_task_id: null,
          features: [...envelopeFeatures],
          provenance: { workflow_id: messageId, hop_count: 0, generation: 0, created_at: Date.now(),
            budget: { tokens: 0, usd: 0, wall_ms: 0, bytes: Buffer.byteLength(built.payload.body, 'utf8') },
            operator_policy: { routed_hive_message_id: message.id ?? '' } },
          payload: { ...built.payload }
        }, loadOrCreateTeamKey(app.getPath('userData')).privateKeyPem, envelopeFeatures);
      } catch (e) { return `could not sign the message: ${e instanceof Error ? e.message : String(e)}`; }
      try { delivery.enqueue(envelope); } catch (e) {
        return `could not queue the message: ${e instanceof Error ? e.message : String(e)}`;
      }
      drain(peerId);
      return null;
    };
    teamSendMessage = (to, subject, body, conversation) => {
      const cfg = readConfig().teams;
      if (cfg?.emergencyStop === true) return 'emergency stop is on, so nothing leaves this machine';
      if (cfg?.peerComm !== true) return 'peer communication is off on this machine (Settings > Team)';
      const label = String(to).split('@')[1] ?? '';
      const match = findPeerByLabel(link.listPeers(), label);
      if (!match) return `no paired team answers to "${label}"`;
      // t-940: PAIRING IS THE PERMISSION, and a message is the smallest thing two paired machines
      // can do. This line used to refuse with "paired but not allowed to coordinate from here
      // (turn on 'coordinate work' for that team in Settings > Team)" — a per-peer
      // `orchestrationConsent` flag. The operator hit it on two real machines and reported, in
      // capitals, that no such switch exists anywhere they can reach: the sidebar is where they
      // pair and send, and the peer controls live on a different surface entirely. A refusal that
      // names a control the person cannot find is indistinguishable from a broken product.
      //
      // WHAT IS NOT WIDENED BY THIS, because "delete a permission check" deserves the boundary
      // stated: WORK still requires that consent. A task envelope is refused at dispatch by
      // `drainOffloadPeer`, whose `permission_current` reads `peer.orchestrationConsent === true`
      // (offload.ts) — on the wire, per envelope, after this function is long finished. Sending a
      // sentence and dispatching a job were only ever gated by the same flag here by accident.
      return sendOneMessage(match.team_id, { from: 'michael', to, subject, body, conversation });
    };
    // t-916: the hook is registered whatever the switches say; when they refuse, it says WHICH one.
    // A bare refusal made core report a paired peer as a non-existent agent (t-912).
    // t-916 2g (Ryan's H3a): read the config LIVE here, not the `teams` captured when
    // startTeamLink was called. The migration above may have just turned these on, and using the
    // captured value installed the REFUSING hook on a machine whose switches had all become true —
    // so the grant landed and the layer still said no. Measured by him with a real registration.
    // t-940: asked per route now, not once here. See registerTeamRoutingExtension.
    const routingPermitted = (): boolean => {
      const cfg = readConfig().teams;
      return cfg?.peerComm === true && cfg?.emergencyStop !== true;
    };
    // t-916 2i (Ryan's R2): installing the extension requires only peerComm (and no emergency
    // stop). `remoteTaskOut` used to be part of this decision, which installed the REFUSING stub
    // on a machine that had peer communication ON — so a plain message was rejected as "work off"
    // and the operator had already enabled the switch whose label describes what they were doing.
    // The task path keeps remoteTaskOut: it lives in `enabled` below, inside the extension.
    registerTeamRoutingExtension(hive, routingPermitted,
      createTaskRouteExtension({ delivery, workflows, selfTeamId: () => self.team_id,
        // t-940: matched on identity alone. The `&& p.orchestrationConsent === true` that used to
        // hang off this find made a PAIRED peer unresolvable, so a plain message died here with
        // the same phantom permission the send path above no longer speaks. The task branch of the
        // extension shares this resolver, and its own gate is `beforeQueue` (an approved offload
        // proposal) plus `drainOffloadPeer`'s per-envelope `permission_current` — so consent still
        // decides whether WORK leaves, at the point where it is actually checked against the wire.
        resolvePeer: (label) => findPeerByLabel(link.listPeers(), label)?.team_id ?? null,
        privateKey: () => loadOrCreateTeamKey(app.getPath('userData')).privateKeyPem,
        features: envelopeFeatures, now: Date.now,
        // t-916 TIP 2 told "unknown id" and "no consent" apart, because `resolvePeer` returned
        // null for both and the collapse made core report a paired peer as a missing agent.
        // t-940 removes the second case rather than the distinction: a paired peer now resolves,
        // so the only thing left for this hook to say is what the extension already says better
        // (`no paired team answers to "<label>"`, with the label in it). It is passed no longer,
        // and `TaskWireDeps.peerRefusal` stays optional for the day a refusal exists that the
        // operator can actually act on — which the one just deleted was not.
        // The plain-message path. Kept off the task machinery on purpose: a message reserves no
        // budget and belongs to no workflow, so routing it through `reserve` would demand a
        // reservation for something that spends nothing.
        sendMessage: (peerId, message) => sendOneMessage(peerId, message),
        beforeQueue: (task, peerId) => {
          const proposal = offload.snapshot(task.correlation_id);
          if (!proposal || proposal.destination_team_id !== peerId || proposal.workflow_id !== task.workflow_id) return null;
          const digest = proposalDigest({ workflow_id: task.workflow_id, card_id: proposal.card_id,
            destination_team_id: peerId, required_capabilities: task.required_capabilities, project_id: task.project_id,
            base_commit: task.base_commit, remote_budget_ceiling: task.remote_budget_ceiling, deadline_ms: task.deadline_ms,
            card: task.card, verification: task.verification }, proposal.revision);
          const decision = digest === proposal.digest && offload.beforeDispatch(proposal.proposal_id, digest, {
            emergency_stop: readConfig().teams?.emergencyStop === true, permission_current: true, budget_available: true });
          return decision && decision.ok ? { proposal_id: proposal.proposal_id, revision: proposal.revision, digest } : null;
        },
        enabled: () => { const cfg = readConfig().teams, measurable = localMeasurable();
          return cfg?.peerComm === true && cfg.remoteTaskOut === true && outboundTaskAllowed({ stopped: cfg.emergencyStop === true,
            peerConsent: true, selfRole: link.ensureSelf().role, measurable }); },
        measurable: localMeasurable, onQueued: drain }),
      () => {
        // Read live, not captured: the operator may flip a switch after the layer started, and a
        // stale sentence would send them to the wrong toggle. Named in the order the code refuses.
        const cfg = readConfig().teams;
        if (cfg?.emergencyStop === true) return 'emergency stop is on, so nothing leaves this machine';
        if (cfg?.peerComm !== true) return 'peer communication is off on this machine (Settings > Team)';
        // remoteTaskOut is NOT named here any more: this hook is only installed when peerComm is
        // off or the stop is on, and blaming a switch that is not the blocker sends the operator
        // to the wrong place — the failure this whole card is about.
        return 'this machine is not currently routing to other teams';
      });
  }
  const teamPort = teams.port ?? TEAM_DEFAULT_PORT;
  currentTeamPort = teamPort;
  // t-915: every Teams start on Windows re-measures the firewall rule — the installer may never have
  // been elevated (per-user install, portable build), and a rule can be deleted after install.
  teamFirewall = null;
  void refreshTeamFirewall(teamPort, layerIsCurrent);
  const os: 'linux' | 'win' = process.platform === 'win32' ? 'win' : 'linux';

  if (teams.discovery) {
    const discovery = new Discovery({
      selfFacts: () => ({ team_id: self.team_id, fingerprint: self.fingerprint, team_protocol: self.team_protocol }),
      currentCodename: () => link.currentCodename(),
      os,
      port: teamPort,
      staticPeers: (teams.staticPeers ?? []).map((p) => ({ host: p.host, port: p.port })),
      onCandidate: (a: TeamAnnounce, addr: string) => {
        if (!layerIsCurrent()) return;
        const conflict = pinnedIdentityConflict(a);
        if (conflict) {
          console.error('[teamlink] announce refused (pinned team_id, different fingerprint):', a.team_id, addr, 'expected', conflict.fingerprint, 'got', a.fingerprint);
          hive.appendLog({ kind: 'team-identity-conflict', team_id: a.team_id, addr, expectedFingerprint: conflict.fingerprint, receivedFingerprint: a.fingerprint });
          return;
        }
        // Phase 1: discovery surfaces candidates for the TEAMS UI to list with [Trust]/[Ignore];
        // nothing here trusts or persists anything on its own (D4/D5).
        pairing.onAnnounce(a, addr);
        // t-916 TIP 1: a paired peer's announce is the freshness signal the UI needs, and it used to
        // be discarded because the candidate list drops anyone already paired. Record it, and move
        // the durable address only when it actually changed (see markPeerAddress for why).
        if (link.listPeers()[a.team_id]) {
          // `?.` for the same reason as the snapshot read: a harness slicing this handler gets the
          // null seed, and a new module handle must not be able to redden someone else's suite.
          teamPeerSeen?.set(a.team_id, Date.now());
          if (link.markPeerAddress(a.team_id, { host: addr, port: a.port })) broadcastTeamsChanged();
        }
        // t-898: `team-candidate` was 47.8% of log.jsonl — one row per peer every 30s forever, and
        // measured, 36,223 of those gaps were a healthy unchanged beat. Now a row is written when
        // the announce is NEWS (first sight, a return after OFFLINE_AFTER_MS, a changed identity or
        // address) plus one summary row per peer per hour so "I saw them at 14:35" stays derivable
        // to the hour. Audited before changing it: nothing in src/ or the hive tooling READS these
        // rows, and the UI's liveness comes from the in-memory snapshot's `last_seen`, never here.
        // `team-identity-conflict` and `team-spoof-refused` are separate paths and stay unchanged —
        // a refused announce is news every time.
        const identity = { team_id: a.team_id, fingerprint: a.fingerprint, addr };
        // `?.` on both accesses: t-778's derivation seeds module handles to null in the harnesses
        // that slice this file, and t-916's own wiring harness does not know this handle exists.
        // Measured on the MERGED tree — t-898 green alone, t-916 green alone, null.get together.
        // A new module handle must never be able to redden someone else's suite.
        const previous = teamAnnounceLog?.get(a.team_id);
        const now = Date.now();
        const decision = shouldLogAnnounce(identity, previous, now, TEAM_ANNOUNCE_LOG_POLICY);
        if (decision.log) {
          hive.appendLog({ kind: 'team-candidate', team_id: a.team_id, codename: a.codename, addr,
            reason: decision.reason, heartbeats: previous ? previous.heartbeats : 0,
            lastSeen: previous ? previous.seenAt : now });
        }
        // `seenAt` advances on EVERY accepted announce; `writtenAt` only when we wrote. Conflating
        // them made an uninterrupted peer read as "returned" every 90s.
        teamAnnounceLog?.set(a.team_id, { ...identity, seenAt: now,
          writtenAt: decision.log ? now : (previous ? previous.writtenAt : now),
          heartbeats: decision.log ? 0 : (previous ? previous.heartbeats + 1 : 1) });
        broadcastTeamsChanged();
      },
      onSpoofWarning: (a: TeamAnnounce, addr: string, knownFingerprint: string) => {
        if (!layerIsCurrent()) return;
        console.error('[teamlink] spoofed announce refused (known address, different fingerprint):', addr, 'expected', knownFingerprint, 'got', a.fingerprint);
        hive.appendLog({ kind: 'team-spoof-refused', team_id: a.team_id, addr, knownFingerprint });
      }
    });
    discovery.start();
    teamDiscovery = discovery;
  }

  // Pairing (server half) is part of the base layer, not a separate toggle — a static-address
  // pairing needs no discovery running at all (D4).
  teamPairingServer = startPairingServer({
    port: teamPort,
    // t-2015: this used to be console.error only — invisible once the moment passed, since
    // nothing captures main-process stdout/stderr. A failed listen (EADDRINUSE from another
    // process still releasing the port on a fast restart, an address-family mismatch, …) left
    // Teams looking fully enabled (config, identity, discovery, outbound all fine) while inbound
    // pairing/envelopes were silently dead — exactly the shape god measured on 0.4.674. Now it is
    // logged (so it survives in log.jsonl, not just a stdout line nobody is watching) and
    // surfaced on the snapshot every open window already polls.
    onListenError: (err) => {
      if (!layerIsCurrent()) return;
      teamsGatewayFailure = `Teams peer listener failed to start on port ${teamPort}: ${err.message}`;
      hive.appendLog({ kind: 'team-gateway-listen-error', port: teamPort, error: err.message });
      broadcastTeamsChanged();
    },
    // t-2015 R1 (god): visibility alone left Teams inbound dead until a manual restart on an
    // EADDRINUSE that clears itself a moment later — gateway.ts now retries that case with
    // backoff on its own; this only needs to clear the failure once it actually binds.
    // afterRetries===0 is the ordinary "always worked" case and gets no log line — only a
    // RECOVERY (it failed first, then bound) is news.
    onListening: (afterRetries) => {
      if (!layerIsCurrent()) return;
      teamsGatewayFailure = null;
      if (afterRetries > 0) {
        hive.appendLog({ kind: 'team-gateway-listen-recovered', port: teamPort, afterRetries });
        broadcastTeamsChanged();
      }
    },
    buildOwnHandshake: () => ({ team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint,
      codename: link.currentCodename(), os, port: teamPort }),
    sign: (canonical) => {
      const { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData'));
      return signCanonical(privateKeyPem, canonical);
    },
    onCandidate: (handshake: TeamHandshake, addr: string) => {
      if (!layerIsCurrent()) return;
      // A verified handshake proves key ownership only (angela's t-629c R1) — never trust, never
      // a disclosure. Surfaced as a PENDING row; only an explicit local Confirm click can ever
      // move it further.
      const row = pairing.recordHandshake(handshake, addr, handshake.port ?? teamPort, handshake.codename, handshake.os);
      hive.appendLog({ kind: 'team-pairing-request', team_id: handshake.team_id, addr,
        // t-940: whether THIS machine's operator had already pressed Pair on this identity and the
        // dial never got through. When it had, the row arrives already confirmed and the confirm
        // that follows on this same inbound connection completes the pair — which is how one click
        // on each side closes even though only one TCP direction works.
        appliedLocalRequest: row.confirmedByMe });
      // The peer's disclosure may already be on file from an earlier half-finished attempt; with
      // the press now applied this is the moment that becomes a pairing.
      finalizeAndPinIfReady(handshake.team_id);
      broadcastTeamsChanged();
    },
    onConfirm: (record: PairingConfirmRecord, addr: string) => {
      if (!layerIsCurrent()) return;
      // This message only exists because the SENDER's own operator already clicked Confirm
      // (index.ts's teams:confirmPairing / gateway.ts's header comment) — but that says nothing
      // about whether OUR OWN operator has. recordPeerConfirm only stores it; finalizeAndPinIfReady
      // only proceeds if `readyToTrust` — i.e. our own confirmedByMe is ALSO already true.
      pairing.recordPeerConfirm(record);
      finalizeAndPinIfReady(record.team_id);
      hive.appendLog({ kind: 'team-confirm-received', team_id: record.team_id, addr });
      broadcastTeamsChanged();
    },
    ownConfirmIfReady: (team_id: string, fingerprint: string) => {
      if (!layerIsCurrent()) return null;
      const pending = pairing.getPending(team_id);
      // t-772 R2/H2: this record is SIGNED and pinned by the peer, so it is a publication like the
      // announce. If teams.json has become unreadable since the layer came up, ensureSelf would
      // hand back the provisional identity — and the peer would pin a team_id this machine will
      // never claim again. Pairing waits for the disk instead.
      // t-764 binds the disclosure below to the peer KEY that asked for it (`fingerprint`), so a
      // reply cannot be harvested by a different candidate claiming the same team_id. Both guards
      // apply: t-772 decides WHETHER this machine may disclose at all, t-764 decides TO WHOM.
      // t-940 — RE-PAIRING a machine we never stopped trusting is a SECOND way to reach the
      // disclosure below.
      //
      // PROVENANCE, stated exactly, because a first draft of this comment overstated it and Ryan
      // caught that: what the operator's Mint actually shows in hive/log.jsonl (2026-09-29
      // 00:27-00:30Z) is repeated INBOUND `team-pairing-request` rows with no `team-confirm-received`
      // after any of them — verified handshakes arriving and going unanswered. It does NOT show
      // that this machine still held a pin for that team: its trust store had `peers: {}` at the
      // time, and it was running 0.4.658 rather than the build under test. The re-pair case itself
      // is reproduced SYNTHETICALLY in Ryan's two-world harness, where a same-id/same-key handshake
      // against a pinned peer got no disclosure back and could never complete.
      // `ownDisclosureForInbound` holds the rule and the identity check that bounds it.
      // (Written ABOVE the durable check on purpose: t772b pins that the check and the signature
      // stay within 400 characters of each other, so prose must not wedge itself between them.)
      const pinnedFingerprint = link.listPeers()[team_id]?.fingerprint;
      const disclosable = link.durableSelf();
      if (!disclosable.ok) {
        console.error(`[teamlink] refusing to disclose a non-durable identity while pairing (${disclosable.reason}).`);
        return null;
      }
      const out = ownDisclosureForInbound({ pending, verifiedFingerprint: fingerprint,
        pinnedFingerprint, build: () => signOwnConfirm(disclosable.record, teamPort) });
      if (out?.reason === 'already-paired') hive.appendLog({ kind: 'team-repair-disclosed', team_id });
      return out?.record ?? null;
    },
    envelopeKeys: () => new Map(Object.values(link.listPeers()).map((peer) => [peer.team_id, peer.pubkey])),
    envelopeFeatures: gatewayFeatures,
    signEnvelopeReply: (canonical) => signCanonical(loadOrCreateTeamKey(app.getPath('userData')).privateKeyPem, canonical),
    onEnvelope: (envelope) => {
      if (!layerIsCurrent() || !teamPipeline || !teamWorkflows) return { kind: 'bounce', message_id: envelope.message_id, reason: 'teams disabled' };
      const peer = link.listPeers()[envelope.origin_team], cfg = readConfig().teams;
      if (!peer || cfg?.peerComm !== true || envelope.destination_team !== self.team_id) {
        return { kind: 'bounce', message_id: envelope.message_id, reason: 'peer communication is not authorized' };
      }
      // t-916 TIP 2: a plain message from a paired team lands in this floor's inbox like any other
      // message, with provenance the sender cannot forge — the peer's codename and team_id come
      // from OUR trust store keyed by the VERIFIED origin_team, never from the payload's `from`.
      // Until now nothing of this shape could arrive at all: the only accepted type was a
      // fully-formed task_request, which is why "send them something" had no path (t-912).
      if (envelope.type === 'message') {
        // t-916 2f (A, Kelly): emergency stop means "this floor stops talking to other teams" in
        // BOTH directions. The status branch below already honoured it; this one did not, so a
        // paired peer could still drop messages into local inboxes with the stop on. A stop that
        // only holds one way is not a stop.
        if (cfg.emergencyStop === true) {
          return { kind: 'bounce', message_id: envelope.message_id, reason: 'emergency_stop' };
        }
        // t-916 2i (Ryan's R3, second half): the dedupe runs BEFORE the ceiling. Measured by him:
        // with the ceiling first, a retry of an ALREADY DELIVERED envelope could be refused for
        // quota — so the peer keeps retrying something we already have, and its budget is spent on
        // work we will never do. A message we have already delivered costs nothing to acknowledge.
        //
        // t-916 2g (Ryan's H4): the SAME envelope arriving twice must not produce two inbox files.
        // Measured by him: a retry of one verified envelope delivered it again. A resend is the
        // normal reaction to a lost ack, so "at least once" on the wire has to become "exactly
        // once" here. Answering ack (not bounce) is deliberate: the peer's retry succeeded, it
        // simply does not need delivering twice.
        // t-916 2i (Ryan's R3): seeded from disk, so a layer restart does not re-deliver an
        // envelope the peer retries. Read once per layer; the file is a plain id list.
        teamSeenEnvelopes = teamSeenEnvelopes ?? new RecentEnvelopes(undefined, readSeenEnvelopes());
        teamSeenPending = teamSeenPending ?? new Set();
        const envelopeKey = `${envelope.origin_team}:${envelope.message_id}`;
        if (teamSeenEnvelopes.has(envelopeKey)) {
          // t-916 2k: delivered but never persisted — persist now, without delivering again, and
          // ACK only if that works. The durable fast path below stays as it was.
          if (teamSeenPending.has(envelopeKey)) {
            if (!writeSeenEnvelopes(teamSeenEnvelopes.list())) {
              hive.appendLog({ kind: 'team-message-seen-not-durable', team_id: envelope.origin_team,
                message_id: envelope.message_id });
              return { kind: 'bounce', message_id: envelope.message_id, reason: 'delivery not durable' };
            }
            teamSeenPending.clear(); // one write carries the whole list, every pending key included
          }
          hive.appendLog({ kind: 'team-message-duplicate', team_id: envelope.origin_team,
            message_id: envelope.message_id });
          return { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq };
        }
        // t-916 2f (B, Kelly): the ceiling was on OUR sender only, which does nothing about a
        // runaway peer — and I wrote it as "a cheap ceiling on a runaway sender", which is exactly
        // the asymmetry she caught. Every accepted envelope becomes one hive.send, so without this
        // a buggy peer floods local inboxes, bounded only by the 64 KB envelope cap and not by
        // count. Keyed by origin_team so one noisy peer cannot mute another.
        teamInboundRate = teamInboundRate ?? new MessageRate();
        if (!teamInboundRate.take(envelope.origin_team, Date.now())) {
          hive.appendLog({ kind: 'team-message-rate-limited', team_id: envelope.origin_team,
            message_id: envelope.message_id });
          return { kind: 'bounce', message_id: envelope.message_id, reason: 'rate_limited' };
        }
        const payload = envelope.payload as { from?: unknown; to?: unknown; subject?: unknown; body?: unknown; conversation?: unknown };
        // t-916 2f (C, confirmed by god): ANY local agent is addressable, god included. That is the
        // human's own case — a Michael on one machine writing to a Michael on another — and the
        // provenance tag from the trust store is what makes it safe to allow: the reader always
        // sees which paired team it came from, never what the payload claimed.
        //
        // t-916 2g (Ryan's H2): the token is an ALIAS, not an id. `michael@<team>` used to be
        // delivered to the literal `michael`, which is no agent anywhere — the seat's id is the god
        // id. The send ACKed with `delivered: []` and the floor produced two undeliverable notices,
        // so the sender was told it worked and nobody got it.
        const requested = String(payload.to ?? '').split('@')[0].trim();
        const reg = hive.registry();
        const resolved = resolveLocalRecipient(requested, {
          agents: reg.agents, godId: reg.godId ?? 'god',
          // The same idiom the rest of this file uses for the seat's display name.
          godName: resolveGodName(reg.agents[reg.godId ?? 'god']?.name)
        });
        if (!resolved.ok) {
          return { kind: 'bounce', message_id: envelope.message_id, reason: resolved.reason };
        }
        const localAgent = resolved.id;
        const shownFrom = `${peer.codename ?? peer.team_id} (${envelope.origin_team.slice(0, 8)})`;
        // t-916 2i (Ryan's R1): mark seen ONLY once the file is really there. Measured by him: a
        // recipient present in the registry but whose inbox DIRECTORY is missing was ACKed with
        // `delivered: []` and marked seen anyway — so restoring the inbox and letting the peer retry
        // delivered nothing, because we had already recorded the envelope as handled. Suppressing a
        // retry for a delivery that never happened is the one thing a dedupe must never do.
        //
        // Observed rather than assumed: `hive.send` returns the message, not whether a file was
        // written, so the inbox is counted before and after.
        // t-916 2j (Ryan's first residual): acceptance is decided PER MESSAGE, by looking for the
        // exact message we just wrote — never by a count. Counting was still an inference: he
        // measured a real delivery that ARCHIVED at the scheduling point, so the count did not
        // rise, we bounced although it had landed, and the peer's retry then wrote a SECOND file
        // because nothing was marked seen. "Observed" is not the same as "observed the right
        // thing"; the message's own id is the only answer that cannot be confounded.
        const routed = hive.sendReporting({
          to: localAgent,
          act: 'inform',
          conversation: String(payload.conversation ?? 'teams'),
          subject: `[${shownFrom}] ${String(payload.subject ?? '')}`.trim(),
          body: String(payload.body ?? '')
        }, `michael@${envelope.origin_team}`);
        // What the router DID, not what the inbox looks like afterwards. Both of my earlier
        // attempts were inferences — a count, then a lookup — and both lose to a message that is
        // delivered and then archived at the routed observer's scheduling point.
        if (!routed.delivered.includes(localAgent)) {
          hive.appendLog({ kind: 'team-message-undelivered', team_id: envelope.origin_team,
            to: localAgent, message_id: envelope.message_id });
          // Bounced, not ACKed: the sender has to learn this, and the peer's retry is exactly what
          // should succeed once the inbox exists again.
          return { kind: 'bounce', message_id: envelope.message_id,
            reason: `no inbox for "${localAgent}" on that floor` };
        }
        // t-916 2j (Ryan's second residual): ACK only once the seen key is DURABLE. Swallowing an
        // EIO here and acking anyway told the peer "delivered, stop retrying" while the key existed
        // only in memory — so a healthy restart plus the peer's next send wrote a second file. My
        // earlier comment ("a dedupe that cannot persist still works in memory") described the
        // in-memory half and ignored the promise the ACK makes on its behalf.
        teamSeenEnvelopes.add(envelopeKey);
        if (!writeSeenEnvelopes(teamSeenEnvelopes.list())) {
          teamSeenPending.add(envelopeKey); // t-916 2k: delivered, not durable — see the duplicate branch
          hive.appendLog({ kind: 'team-message-seen-not-durable', team_id: envelope.origin_team,
            message_id: envelope.message_id });
          // NOT acked: the sender retries, and the dedupe absorbs it once the disk recovers. The
          // message HAS been delivered locally, so a duplicate is the risk we accept here — the
          // alternative is telling the peer it is safe to forget something we cannot remember.
          return { kind: 'bounce', message_id: envelope.message_id, reason: 'delivery not durable' };
        }
        teamSeenPending.clear(); // this write carried every earlier pending key too
        hive.appendLog({ kind: 'team-message-received', team_id: envelope.origin_team,
          to: localAgent, message_id: envelope.message_id });
        return { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq };
      }
      if (envelope.type === 'status') {
        const accepted = acceptInboundStatus(teamStatus, envelope.origin_team, envelope.payload, cfg.emergencyStop === true);
        if (!accepted.accepted) {
          return { kind: 'bounce', message_id: envelope.message_id, reason: accepted.reason ?? 'status snapshot refused' };
        }
        broadcastTeamsChanged();
        return { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq };
      }
      const transferGates = { artifactTransfer: cfg.artifactTransfer === true, codeTransfer: cfg.codeTransfer === true,
        codeConsent: peer.codeTransferConsent === true, emergencyStop: cfg.emergencyStop === true };
      if (envelope.type === 'artifact_offer') {
        const offer = transferOfferFromEnvelope(envelope);
        if (!teamTransfers || !offer) return { kind: 'bounce', message_id: envelope.message_id, reason: 'invalid artifact offer' };
        const offered = teamTransfers.offer(offer, transferGates);
        if (!offered.accepted) return { kind: 'bounce', message_id: envelope.message_id, reason: offered.reason ?? 'artifact offer refused' };
        const existing = teamTransfers.view(offer.transfer_id);
        if (existing?.status === 'complete') return { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq };
        if (existing?.status === 'requested') {
          return { kind: 'artifact_request', message_id: envelope.message_id, transfer_id: offer.transfer_id };
        }
        const requested = teamTransfers.request(offer.transfer_id, transferGates);
        return requested.accepted
          ? { kind: 'artifact_request', message_id: envelope.message_id, transfer_id: offer.transfer_id }
          : { kind: 'bounce', message_id: envelope.message_id, reason: requested.reason ?? 'artifact request refused' };
      }
      if (envelope.type === 'artifact_chunk') {
        const chunk = transferChunkFromEnvelope(envelope), transfer = chunk && teamTransfers?.view(chunk.transfer_id);
        if (!chunk || !transfer || transfer.offer.origin !== envelope.origin_team || transfer.offer.destination !== self.team_id
          || transfer.offer.correlation_id !== envelope.correlation_id || transfer.offer.project !== envelope.project) {
          return { kind: 'bounce', message_id: envelope.message_id, reason: 'artifact chunk identity mismatch' };
        }
        const received = teamTransfers!.receiveChunk(chunk, transferGates);
        return received.accepted
          ? { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq }
          : { kind: 'bounce', message_id: envelope.message_id, reason: received.reason ?? 'artifact chunk refused' };
      }
      const result = receiveTaskEnvelope(teamPipeline, teamWorkflows, envelope);
      if (envelope.type === 'task_response' && envelope.payload.convergence && result.settlement?.ok) {
        const proposal = teamOffload?.snapshot(envelope.correlation_id), wire = envelope.payload.convergence as { base_oid: string; artifacts: ConvergenceResponse['artifacts'] };
        if (proposal) {
          const response: ConvergenceResponse = { peer_team_id: envelope.origin_team, correlation_id: envelope.correlation_id,
            project_id: envelope.project, base_oid: wire.base_oid, status: envelope.payload.status as ConvergenceResponse['status'], artifacts: wire.artifacts,
            verification: envelope.payload.verification as ConvergenceResponse['verification'] };
          const identity = { peer_team_id: proposal.destination_team_id, correlation_id: proposal.proposal_id,
            project_id: proposal.project_id, base_oid: proposal.base_commit };
          // t-803 (A side): import the claimed bundles into quarantine before asking whether they
          // are locally held. `importBundle` had NO production caller anywhere, so a completed C6
          // transfer never became an imported one and `locallyImportedArtifacts` was always empty
          // — C11 was complete and unreachable. This grants no execution authority: C7 still
          // revalidates its review binding before any run.
          if (teamTransfers && teamQuarantine) {
            const staged = app.getPath('userData');
            for (const outcome of importClaimedArtifacts({
              viewTransfer: (id) => teamTransfers!.view(id),
              readCompleted: (id) => teamTransfers!.readCompleted(id),
              stagePath: (id) => join(staged, `t803-in-${id}.bundle`),
              writeStaged: (p, bytes) => writeFileSync(p, bytes),
              removeStaged: (p) => rmSync(p, { force: true }),
              importBundle: (file, qid) => teamQuarantine!.importBundle(file, qid)
            }, identity, wire.artifacts)) {
              if (!outcome.ok) {
                hive.appendLog({ kind: 'team-artifact-import-refused', team_id: identity.peer_team_id,
                  correlation_id: identity.correlation_id, transfer_id: outcome.transfer_id, reason: outcome.reason });
              }
            }
          }
          const local = teamTransfers && teamQuarantine ? locallyImportedArtifacts(identity, wire.artifacts, teamTransfers, teamQuarantine) : new Map();
          const joined = joinConvergence(identity, response, local, proposal.state === 'completed');
          if (joined.ok) teamConvergence?.record(response, joined.late, true);
        }
      }
      // t-776 (3/3): an ACCEPTED remote task becomes an ordinary hive card, through the same
      // ledger a human request uses. Deliberately here and not inside the pipeline, which is
      // documented as dark (no router, socket, spawn or tool surface) — that darkness is what
      // keeps the wire structurally unable to cause execution by itself.
      //
      // Idempotent by CORRELATION, not message id: a lost ACK means the peer redelivers the same
      // work under a new message id, and hive.addTask already refuses an id it holds.
      // t-776 R3 (Ryan H3a/H3b). Two rules, both learned the hard way:
      //
      // 1. The MESSAGE ID is not authority. A request `authorize` REJECTED comes back as an
      //    identical replay, the pipeline calls it a duplicate, and my R2 branch materialized it —
      //    a refusal turned into work simply by being resent. And an ALTERED payload under the same
      //    id materialized bytes never accepted. So "duplicate" must mean duplicate of something
      //    THIS machine accepted, with the SAME bytes, which is what the digest is for.
      //
      // 2. Acceptance is recorded DURABLY FIRST, and a card we could not write stays a debt this
      //    machine retries on its own beat. My R2 story was that a bounce made the sender retry;
      //    Ryan checked the real sender and a bounce there is TERMINAL. Recovery cannot depend on
      //    someone else's retry policy that I never verified.
      let handoff: 'ok' | 'failed' | 'not-applicable' = 'not-applicable';
      if (envelope.type === 'task_request'
        && (result.decision.outcome === 'accepted' || result.decision.outcome === 'duplicate')) {
        const facts = remoteTaskFactsFrom(envelope as never);
        // R4 (Ryan H3a): the digest covers the WORK identity — payload AND workflow. A replay
        // carrying the same payload under a different workflow digested identically and passed as
        // a faithful duplicate.
        const digest = payloadDigest(envelope.payload, String(envelope.provenance?.workflow_id ?? ''));
        const existing = teamAccepted?.get(facts?.correlationId ?? '') ?? null;
        const decision = materializationDecision({ outcome: result.decision.outcome,
          record: existing, digest, originTeam: envelope.origin_team,
          // R4 (Ryan H3b): the pipeline returns the accepted frame on a duplicate, and that frame
          // IS this machine's durable acceptance. My journal beside it is an index. Without this,
          // a journal write that failed AFTER the pipeline accepted stranded the request forever:
          // the sender's bounce is terminal and every replay was refused as "never accepted".
          pipelineAccepted: !!result.decision.frame,
          // R5 (Jim R4-2): the frame's digest is what makes it evidence about BYTES rather than
          // just about an id. Delivery dedupes on the id alone and never compares payloads.
          pipelineDigest: result.decision.frame?.digest ?? null });

        if (decision.act === 'refuse') {
          hive.appendLog({ kind: 'team-task-materialize-refused', team_id: envelope.origin_team,
            message_id: envelope.message_id, reason: decision.reason });
          return { kind: 'bounce', message_id: envelope.message_id, reason: decision.reason };
        }
        if (!facts) {
          // Nothing an agent could act on. Ack so the peer stops resending a payload that will
          // never become a card; the log is where an operator finds out.
          hive.appendLog({ kind: 'team-task-unusable', team_id: envelope.origin_team,
            message_id: envelope.message_id, reason: 'accepted payload was missing fields a card needs' });
        } else if (decision.act === 'materialize') {
          // Durable acceptance BEFORE the ack. If this cannot be written we know nothing, so we
          // must not acknowledge — that is the one case where the peer resending is all we have.
          const recorded = teamAccepted?.record(facts.correlationId, {
            originTeam: envelope.origin_team, digest,
            ceiling: (envelope.payload.remote_budget_ceiling as { tokens: number; usd: number; wall_ms: number } | undefined) ?? null,
            acceptedAt: Date.now(), materialized: false, facts
          }) ?? false;
          if (!recorded) {
            handoff = 'failed';
            hive.appendLog({ kind: 'team-task-accept-unrecorded', team_id: envelope.origin_team,
              correlation_id: facts.correlationId, reason: 'acceptance could not be persisted' });
            // R4 (Ryan H3a): build from the FIRST record's facts. Paying an existing debt with the
            // CURRENT envelope's facts let a replay under the same correlation change the card's
            // objective — the identity was checked and then the changed version was used anyway.
            //
            // I DECLARED THIS EQUIVALENT ONCE AND WAS WRONG, so the claim is narrower now.
            //
            // The first declaration reasoned from tests that stubbed the pipeline into answering
            // `duplicate` for a NEW message id. The real pipeline dedupes on (origin, message_id),
            // so that case arrives as `accepted` — and the accepted branch did not look at the
            // record at all. The mutant was live on a path my tests could not reach, and I had
            // asserted it was safe, which is worse than not having tested it.
            //
            // It is equivalent NOW, and only because `materializationDecision` checks the stored
            // record on the accepted path too (Jim R4-1): a differing payload is refused before
            // this line, so a materialize implies the digests matched, and every fact here comes
            // from inside that digest. That is a conditional equivalence — weaken the check above
            // and this stops being safe — which is why the expression stays as the statement of
            // the rule at the point of use. `t776-R5 … via the real pipeline` is what exercises it.
          } else if (materializeOwedCard(facts.correlationId, envelope.origin_team,
            (teamAccepted?.get(facts.correlationId)?.facts ?? facts))) {
            handoff = 'ok';
          } else {
            // The card is a debt now, not a loss: recorded, retried locally, and the ack is honest
            // because this machine has durably taken responsibility for it.
            handoff = 'ok';
          }
        }
      }
      if (handoff === 'failed') {
        return { kind: 'bounce', message_id: envelope.message_id, reason: 'the task was accepted but could not be recorded locally; please resend' };
      }
      if (envelope.type === 'task_response' || result.decision.outcome === 'accepted' || result.decision.outcome === 'duplicate') {
        return { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq };
      }
      return { kind: 'bounce', message_id: envelope.message_id, reason: result.decision.reason ?? 'rejected' };
    },
    onRoleRequest: (request) => {
      const peer = link.listPeers()[request.requester_team_id];
      if (!layerIsCurrent() || request.approver_team_id !== self.team_id || peer?.orchestrationConsent !== true) return null;
      const { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData'));
      const confirmation = signRoleConfirmation((canonical) => signCanonical(privateKeyPem, canonical), self.team_id, request.requester_team_id);
      // t-776 R2 (Ryan H2): REMEMBER what we just granted. Issuing authority and forgetting it is
      // how an expiry becomes decorative — the proof goes out, the peer keeps it, and nothing
      // local can ever decide it has lapsed. This record is what the inbound gate consults.
      // Ryan M6: if the grant could not be RECORDED, it must not be ISSUED. Returning a
      // cryptographically valid proof while our own authority record says 'normal' is precisely
      // the defect H2 fixed, re-entering through the failure path: the peer holds something that
      // verifies and we have no memory of granting it, so nothing local can ever expire it.
      const recorded = confirmation.nonce
        && typeof confirmation.issued_at === 'number' && typeof confirmation.expires_at === 'number'
        && link.recordIssuedRoleGrant(request.requester_team_id, { role: 'orchestrator',
          nonce: confirmation.nonce, issued_at: confirmation.issued_at, expires_at: confirmation.expires_at });
      if (!recorded) {
        hive.appendLog({ kind: 'team-role-grant-not-recorded', team_id: request.requester_team_id,
          reason: 'the grant could not be persisted, so it was not issued' });
        return null;
      }
      return confirmation;
    }
  });
  if (publishStatus) {
    teamStatusTimer = setInterval(() => { void publishStatus?.(); }, STATUS_PUBLISH_MS);
    void publishStatus();
  }
  // t-921: the presence beat. It starts with the layer and dies with it, and its first run is
  // immediate so the /24 sweep happens at startup rather than five minutes into it — the operator
  // who opens the app to find another machine should not have to wait for a second clock.
  teamProbeState = new Map();
  teamLastSweepMs = null;
  teamLastSweep = null;
  const beat = () => { void runPresenceBeat().catch((e) => console.error('[teamlink presence]', e)); };
  teamPresenceTimer = setInterval(beat, PRESENCE_BEAT_MS);
  // The first one is scheduled, not called here: `startTeamLink` runs on every config write, and a
  // function that dials the network as a side effect of being called is a function every caller has
  // to know that about. FIRST_BEAT_DELAY_MS also gives the sockets a moment to come up.
  teamPresenceStart = setTimeout(beat, FIRST_BEAT_DELAY_MS);
  // Do not make an already-open window wait for the first candidate or pairing
  // event before it learns that the layer is enabled.
  broadcastTeamsChanged();
}

/**
 * t-940: rebuild the layer only when the TRANSPORT actually changed.
 *
 * This used to be `startTeamLink(next.teams)` unconditionally, and completing a pairing writes a
 * config (the grants) from inside the gateway's own confirm handler — so finishing a pairing tore
 * down the socket that still had the reply to write. See `teamTransportShape` for the measurement
 * and for why every other Teams key is safe to leave alone: each is read live where it decides.
 */
function teamLayerNeedsRebuild(teams: TeamsConfig | undefined): boolean {
  const shape = teamTransportShape(teams);
  if (shape === teamTransportShapeNow) return false;
  teamTransportShapeNow = shape;
  return true;
}
onConfigWritten((next) => { if (teamLayerNeedsRebuild(next.teams)) startTeamLink(next.teams); });
teamTransportShapeNow = teamTransportShape(readConfig().teams);
startTeamLink(readConfig().teams);

// ─── IPC: LAN Teams (t-651) ──────────────────────────────────────────────────
// Read-only snapshot + the operator actions from D12's UI (candidates Trust/Ignore, the
// both-screens Confirm/Cancel, unpair, codename Rename/Reset, team Rename). Every toggle/
// port/staticPeers write reuses the existing single-writer `config:update` — teams.* is just
// another HarnessConfig field, already merged correctly by writeConfig's `teams` special case.
ipcMain.handle('teams:snapshot', () => teamsSnapshot());

/** t-915: the ONE elevated repair the sidebar offers when the rule is missing. Never started by main
 *  on its own: a UAC prompt appears only because the person pressed the button that explains it. */
ipcMain.handle('teams:fixFirewall', async (): Promise<{ outcome: 'ok' | 'declined' | 'failed' | 'unverified' }> => {
  if (process.platform !== 'win32' || !teamLink) return { outcome: 'failed' };
  return runTeamFirewallAction((port) => repairTeamFirewall(runFirewallProcess(), teamFirewallExe(), port, teamFirewallTarget()));
});

/** t-915: "mark this network as private" — only for a network the last measurement reported as a
 *  Public one Teams announces on; the renderer names it, main decides whether that name is allowed. */
ipcMain.handle('teams:setNetworkPrivate', async (_evt, alias: unknown): Promise<{ outcome: 'ok' | 'declined' | 'failed' | 'unverified' }> => {
  if (process.platform !== 'win32' || !teamLink || !teamFirewall) return { outcome: 'failed' };
  if (typeof alias !== 'string' || !teamFirewall.publicNetworks.includes(alias)) return { outcome: 'failed' };
  return runTeamFirewallAction((port) => setTeamNetworkPrivate(runFirewallProcess(), alias, port, teamFirewallTarget()));
});

ipcMain.handle('teams:sendArtifact', async (event, arg: unknown) => {
  const teamId = arg && typeof arg === 'object' && typeof (arg as { team_id?: unknown }).team_id === 'string'
    ? (arg as { team_id: string }).team_id : null;
  const sender = teamArtifactSender;
  if (!teamId || !sender) return { ok: false, error: 'teams is not enabled' };
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = { title: 'Send artifact', properties: ['openFile'] };
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
  if (picked.canceled || picked.filePaths.length !== 1) return { ok: false, error: 'cancelled' };
  try {
    return { ok: true, transfer_id: await sender(teamId, picked.filePaths[0]!) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

/**
 * t-798 — the outbound entry point. Until this handler existed, `propose()` had no caller outside
 * tests, so no proposal was ever created and `beforeQueue` above could only ever return null:
 * outbound was dark because nothing knocked, not because a gate refused.
 *
 * This handler DECIDES NOTHING about authority. It mints (`describeOffload`) and proposes; consent,
 * role, emergency stop, budget and the digest binding are all still enforced where they already
 * were — at approval, at `beforeDispatch`, and in the route seam.
 *
 * TWO FACTS ARE NOT THE RENDERER'S TO ASSERT: `has_human_qa` and `is_done`. A card waiting on the
 * human must never be shipped to another machine, and a card that is FINISHED has nothing to ship;
 * the floor already KNOWS which cards those are. Taking either bit from the renderer would make an
 * offload's safety depend on a UI that could simply be wrong; both are read from the ledger here
 * and OR-ed in, so a renderer that says `false` cannot win.
 */
ipcMain.handle('teams:proposeOffload', (_evt, arg: unknown) => {
  if (!teamOffload) return { ok: false, error: 'teams layer is not running' };
  if (!arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as Partial<OffloadRequest> & { facts?: Partial<ClassifierFacts> };
  const ledger = hive.tasks() as { tasks?: Array<{ id?: unknown; status?: unknown; humanQA?: unknown }> } | null;
  const card = ledger?.tasks?.find((t) => t?.id === value.card_id) ?? null;
  const facts = offloadFactsFor(value.facts, card);
  const described = describeOffload({ git: realGit }, value as OffloadRequest, facts, readConfig().registeredRepos ?? []);
  if (!described.ok) return { ok: false, error: described.reason };
  try {
    const proposal = teamOffload.propose(described.proposal_id, described.fields, 'manual',
      `offload of ${described.fields.card_id} to ${described.fields.destination_team_id}`, { ok: true });
    hive.appendLog({ kind: 'team-offload-proposed', team_id: described.fields.destination_team_id,
      card_id: described.fields.card_id, project: described.fields.project_id, proposal_id: proposal.proposal_id,
      revision: proposal.revision });
    broadcastTeamsChanged();
    return { ok: true, proposal_id: proposal.proposal_id, revision: proposal.revision, digest: proposal.digest };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});

// C10 operator decisions bind the exact revision+digest shown in Inbox. No renderer boolean can
// approve a changed proposal, and rejection/cancellation leave the local card untouched.
ipcMain.handle('teams:offloadDecision', (_evt, arg: unknown) => {
  if (!teamOffload || !arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as { action?: unknown; proposal_id?: unknown; revision?: unknown; digest?: unknown };
  if ((value.action !== 'approve' && value.action !== 'reject' && value.action !== 'cancel')
    || typeof value.proposal_id !== 'string' || !Number.isSafeInteger(value.revision) || typeof value.digest !== 'string') return { ok: false, error: 'invalid request' };
  try {
    if (value.action === 'approve') {
      const approved = teamOffload.approve(value.proposal_id, value.revision as number, value.digest);
      // t-798: approving used to flip a state and stop there — nothing ever built the `team_task`
      // hive message the route seam parses, so an approved proposal sat approved forever. The body
      // is built from the SAME fields the digest was taken over, and the message is addressed to
      // the reserved `michael@<team>` namespace, which is the ONE core touch point for remote
      // routing (hive.ts). Every outbound gate still runs inside that seam: this only knocks.
      hive.send({ to: `michael@${approved.destination_team_id}`, act: 'request',
        subject: `Offload ${approved.card_id}`, body: teamTaskBody(approved, approved.proposal_id),
        requires_reply: true }, 'teams');
      // t-798 R2 (Jim, required): and now we look at whether it LEFT. `hive.send` runs the route
      // extension synchronously, so the state here is the seam's verdict. A refusal used to answer
      // `{ ok: true }` while the message died on the unknown-recipient path and the proposal sat
      // `approved` forever with nothing on screen saying why — the t-770 shape.
      // t-798 (stanley, god's delta): ask the OUTBOX, not the state. `beforeDispatch` sets `queued`
      // at the top of the seam, so a budget/signing/enqueue refusal after it left the proposal
      // `queued` with nothing enqueued — and this handler answered `{ok:true}` for work that never
      // left. "Dispatched" is the signed envelope being durably in the outbox; anything else is a
      // record of what we tried.
      const after = teamOffload.snapshot(approved.proposal_id);
      if (!dispatchLanded({ proposal: after, proposalId: approved.proposal_id,
        outbox: teamDelivery ? teamDelivery.snapshot().outbox : [] })) {
        const cfg = readConfig().teams;
        const peer = teamLink ? teamLink.listPeers()[approved.destination_team_id] : undefined;
        // Naming the budget requires ESTABLISHING it, not inferring it from an absence. A refused
        // `workflows.reserve` and a `signEnvelope` throw leave the identical evidence — no
        // reservation — so "there is no reservation" cannot tell them apart. Three distinct answers:
        //   true      a reservation is held, so the money was never the problem;
        //   false     the ceiling provably does not fit the cap (the $5 default vs a larger ceiling);
        //   undefined we could not establish either, which must stay `unknown` rather than guess.
        const budgetReserved = ((): boolean | undefined => {
          if (!teamWorkflows) return undefined;
          const held = teamWorkflows.snapshot(approved.workflow_id)?.reservations[approved.proposal_id];
          if (held?.status === 'reserved') return true;
          const dry = teamWorkflows.wouldReserve(approved.workflow_id, approved.proposal_id,
            approved.remote_budget_ceiling, localMeasurable());
          return !dry.ok && dry.reason === 'budget-unavailable' ? false : undefined;
        })();
        const reason = dispatchRefusalReason({
          emergencyStop: cfg?.emergencyStop === true, peerComm: cfg?.peerComm === true,
          remoteTaskOut: cfg?.remoteTaskOut === true, measurable: localMeasurable(),
          peerConsent: peer?.orchestrationConsent === true,
          budgetReserved
        });
        hive.appendLog({ kind: 'team-offload-not-dispatched', team_id: approved.destination_team_id,
          card_id: approved.card_id, proposal_id: approved.proposal_id, reason });
        broadcastTeamsChanged();
        return { ok: false, error: `approved, but not dispatched: ${reason}`, reason };
      }
    }
    else if (value.action === 'reject') teamOffload.reject(value.proposal_id, value.revision as number, value.digest);
    else teamOffload.requestCancel(value.proposal_id, value.revision as number, value.digest);
    broadcastTeamsChanged(); return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});

ipcMain.handle('teams:convergenceDecision', (_evt, arg: unknown) => {
  if (!teamConvergence || !arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as { correlation_id?: unknown; choice?: unknown };
  if (typeof value.correlation_id !== 'string' || !['ignore','review'].includes(String(value.choice))) return { ok: false, error: 'invalid request' };
  try { teamConvergence.decide(value.correlation_id, value.choice as 'ignore'|'review'); broadcastTeamsChanged(); return { ok: true }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
});

// C5: the operator Settings surface is the sole writer of peer disclosure permissions.
// Transport/status input cannot elevate these booleans, and role/pairing never implies them.
ipcMain.handle('teams:setPeerSharing', (_evt, arg: unknown) => {
  if (!teamLink || !arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as { team_id?: unknown; shareCapabilities?: unknown; shareResources?: unknown };
  if (typeof value.team_id !== 'string' || typeof value.shareCapabilities !== 'boolean' || typeof value.shareResources !== 'boolean') {
    return { ok: false, error: 'invalid request' };
  }
  if (!teamLink.setPeerSharing(value.team_id, { shareCapabilities: value.shareCapabilities, shareResources: value.shareResources })) {
    return { ok: false, error: 'trusted peer not found' };
  }
  broadcastTeamsChanged();
  return { ok: true };
});

// C8: the Settings bridge is the only writer for peer consent/disclosure. Neither transport,
// restore, an agent message nor a self-announced remote role has a path to this transition.
// t-772: ONE atomic write for the three switches, and the verdict is the write's. The two-call
// version could land the sharing half, be refused on the consent half, and answer "trusted peer
// not found" for a store that had just changed. The decision itself lives in controls.ts, where
// a test can drive it without an app; this stays the channel binding it always was.
ipcMain.handle('teams:setPeerControls', (_evt, arg: unknown) => {
  // t-772 + t-799: the decision (including t-799's codeTransferConsent) lives in controls.ts and
  // reaches teams.json as ONE write behind ONE verdict. The three-call form this replaces could
  // apply some switches, fail on the next, and still answer with a single "trusted peer not
  // found" — the operator's screen and their disk disagreeing, which is the bug t-772 closed.
  const result = peerControlsRequest(teamLink, arg);
  // Broadcast on failure too: the panel's switches are drawn from this snapshot, so after a
  // refusal they must be re-drawn from what teams.json actually says, not left where the click
  // put them.
  broadcastTeamsChanged();
  return result;
});

ipcMain.handle('teams:setRole', async (_evt, arg: unknown) => {
  if (!teamLink || !arg || typeof arg !== 'object') return { ok: false, error: 'invalid request' };
  const value = arg as { role?: unknown; peer_team_id?: unknown };
  if ((value.role !== 'normal' && value.role !== 'orchestrator')
    || (value.peer_team_id !== undefined && typeof value.peer_team_id !== 'string')) return { ok: false, error: 'invalid request' };
  if (value.role === 'orchestrator') {
    const peerId = value.peer_team_id as string | undefined, peer = peerId ? teamLink.listPeers()[peerId] : undefined;
    const address = peer?.addresses[0], signal = teamLinkAbort?.signal;
    if (!peerId || !peer || !address || !signal || peer.orchestrationConsent !== true) return { ok: false, error: 'verified bilateral role confirmation and peer consent required' };
    try {
      const link = teamLink, generation = teamLinkGeneration;
      const self = link.ensureSelf(), { privateKeyPem } = loadOrCreateTeamKey(app.getPath('userData'));
      const request = signRoleRequest((canonical) => signCanonical(privateKeyPem, canonical), self.team_id, peerId);
      const confirmation = await requestRoleConfirmation(address.host, address.port, request, peer.pubkey, signal);
      if (signal.aborted || generation !== teamLinkGeneration || link !== teamLink) return { ok: false, error: 'role confirmation became stale' };
      // t-776: this used to be `!link.recordPeerRoleConfirmation(...)` on a boolean. It now returns
      // a VERDICT, and `!someObject` is always false — the guard would have stopped firing without
      // a single type error. Read `.ok`, and surface WHY: god's condition for refusing v1 proofs
      // outright was that the operator on both sides can see it, never a silent nothing.
      const recorded = link.recordPeerRoleConfirmation(peerId,
        { target_team_id: confirmation.target_team_id, role: confirmation.role, sig: confirmation.sig,
          nonce: confirmation.nonce, issued_at: confirmation.issued_at, expires_at: confirmation.expires_at });
      if (!recorded.ok) {
        const note = recorded.reason === 'no-peer' ? 'that peer is no longer paired' : roleProofRefusalNote(recorded.reason);
        hive.appendLog({ kind: 'team-role-proof-refused', team_id: peerId, reason: recorded.reason, note });
        broadcastTeamsChanged();
        return { ok: false, error: note };
      }
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }
  if (!teamLink.setSelfRole(value.role, value.peer_team_id as string | undefined)) return { ok: false, error: 'verified bilateral role confirmation and peer consent required' };
  broadcastTeamsChanged(); return { ok: true };
});

/** t-764: the single Bluetooth-style Pair action. The first side handshakes, grants its local
 * consent and sends its disclosure; the second side presses the same action on the pending row.
 * Repeating the action is safe after a dropped response because confirmedByMe is retained. */
async function pairTeam(arg: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!teamLink || !teamPairing) return { ok: false, error: 'teams is not enabled' };
  const link = teamLink;
  const pairing = teamPairing;
  const generation = teamLinkGeneration;
  const signal = teamLinkAbort?.signal;
  if (!signal) return { ok: false, error: 'teams is not enabled' };
  const stillCurrent = () => !signal.aborted && generation === teamLinkGeneration && link === teamLink && pairing === teamPairing;
  let teamId: string | undefined;
  let pending;
  if (arg && typeof arg === 'object' && typeof (arg as { host?: unknown }).host === 'string' && typeof (arg as { port?: unknown }).port === 'number') {
    const { host, port } = arg as { host: string; port: number };
    try {
      const reply = await requestHandshake(host, port, signOwnHandshake(link.ensureSelf()), signal);
      if (!stillCurrent()) return { ok: false, error: 'teams was disabled or reconfigured' };
      pending = pairing.recordHandshake(reply, host, reply.port ?? port, reply.codename, reply.os);
      teamId = pending.team_id;
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  } else if (arg && typeof arg === 'object' && typeof (arg as { team_id?: unknown }).team_id === 'string'
    && typeof (arg as { fingerprint?: unknown }).fingerprint === 'string') {
    teamId = (arg as { team_id: string }).team_id;
    const fingerprint = (arg as { fingerprint: string }).fingerprint;
    const selection = resolvePairingSelection(pairing, teamId, fingerprint);
    if (!selection) return { ok: false, error: 'pairing identity changed; select the team again' };
    // t-940: the press is recorded BEFORE anything is dialled, bound to the identity on screen.
    // Ryan measured the alternative on two real worlds: a refused connection took the operator's
    // consent with it, so the other machine's successful click found nothing to complete and BOTH
    // ended unpaired however many times either of them pressed. See `PairingState.requests`.
    pairing.requestPairing(teamId, fingerprint);
    if (selection.kind === 'pending') pending = selection.pending;
    else try {
      const candidate = selection.candidate;
      const reply = await requestHandshake(candidate.host, candidate.port, signOwnHandshake(link.ensureSelf()), signal);
      if (!stillCurrent()) return { ok: false, error: 'teams was disabled or reconfigured' };
      pending = recordCandidateHandshake(pairing, candidate, reply) ?? undefined;
      if (!pending) return { ok: false, error: 'pairing identity changed during handshake' };
    } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  } else {
    return { ok: false, error: 'invalid pairing target' };
  }
  try {
    await completeSymmetricPairing(pairing, teamId!, async (row) => {
      const reply = await requestPairingConfirm(row.host, row.port, signOwnConfirm(link.ensureSelf(), currentTeamPort), signal);
      if (!stillCurrent()) throw new Error('teams was disabled or reconfigured');
      return reply;
    }, finalizeAndPinIfReady, broadcastTeamsChanged);
    if (pairing.readyToTrust(teamId!)) throw new Error('pairing was verified but could not be persisted');
    broadcastTeamsChanged();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

ipcMain.handle('teams:pair', (_evt, arg: unknown) => pairTeam(arg));
// Compatibility aliases fail closed for legacy identity-only arguments: current mutable state
// cannot prove which key an older renderer displayed before its click. A refreshed renderer can
// send the identity-bound object and safely reuse either alias during a rolling update.
ipcMain.handle('teams:beginPairing', (_evt, arg: unknown) => dispatchLegacyPairing(arg, pairTeam));
ipcMain.handle('teams:confirmPairing', (_evt, arg: unknown) => dispatchLegacyPairing(arg, pairTeam));

// ─── t-800a: the local review ritual (C7) ───────────────────────────────────
// Three channels because they are three operator decisions: looking at untrusted work is not
// approving it, and approving a command line is not running it. The desk owns every refusal;
// these handlers only carry the answer back. A remote `passed` reaches none of them.
ipcMain.handle('teams:reviewOpen', (_evt, arg: unknown) => {
  if (!teamReviewDesk || !arg || typeof arg !== 'object') return { ok: false, error: 'teams is not enabled' };
  const value = arg as { correlation_id?: unknown; transfer_id?: unknown };
  return teamReviewDesk.open(value.correlation_id, value.transfer_id);
});

ipcMain.handle('teams:reviewApprove', (_evt, arg: unknown) => {
  if (!teamReviewDesk) return { ok: false, error: 'teams is not enabled' };
  const result = teamReviewDesk.approve(arg);
  return result.ok ? { ok: true } : result;
});

ipcMain.handle('teams:reviewRun', (_evt, correlationId: unknown) => {
  if (!teamReviewDesk) return { ok: false, error: 'teams is not enabled' };
  return teamReviewDesk.run(correlationId);
});

// t-800b: the Incorporate click. The isolated run happens again HERE, through C7's own
// incorporate (it re-validates the binding and the ref immediately before executing), and only a
// run that passed is followed by the landing. The binding comes from the desk, never from the
// renderer, so what lands is what was reviewed.
ipcMain.handle('teams:convergenceIncorporate', (_evt, correlationId: unknown) => {
  const result = incorporateRequest({
    desk: teamReviewDesk,
    convergence: teamConvergence,
    quarantine: teamQuarantine,
    quarantineRepo: hive.root() ? join(hive.root()!, 'team', 'quarantine', 'objects.git') : null,
    resolver: teamProjectResolver
  }, correlationId);
  broadcastTeamsChanged();
  return result;
});

/**
 * t-940 — "Search for teams", the button that was missing.
 *
 * WHY IT HAD TO EXIST, in the operator's own words: "no hay boton de busqueda de equipos, osea que
 * es random todo". Both halves of finding a machine ran on timers only — the /24 sweep every five
 * minutes and the multicast hello every thirty seconds — so a person who had just fixed a cable,
 * joined the right Wi-Fi or launched the app on the second machine had nothing to press and no way
 * to tell whether the app had looked since. A five-minute wait with no feedback is, from the chair,
 * the same experience as a feature that does not work.
 *
 * IT DOES BOTH HALVES, because the two failures it exists for are different machines' problems: the
 * sweep finds a peer whose announces never arrive here, and the hello finds a peer that never hears
 * ours. Doing only one would leave half the operator's LAN exactly as silent as before.
 *
 * WHAT IT IS NOT: a second discovery path, a permission, or a reason to relax anything. It runs the
 * SAME `runTeamSweep` the beat runs, under the same live gates (`teamDialingAllowed`), and a team it
 * turns up is a CANDIDATE that the operator still pairs — identical in every respect to one found by
 * the timer. The automatic sweep keeps its own clock; this only asks for one now.
 */
async function teamsScanNow(): Promise<TeamsScanResult> {
  const link = teamLink;
  const pairing = teamPairing;
  if (!link || !pairing) return { ok: false, error: 'teams is not enabled' };
  // Live, and named in the order the code refuses — the same order and the same words the routing
  // extension uses, so the button and the send path never blame different switches for one state.
  const cfg = readConfig().teams;
  if (cfg?.emergencyStop === true) return { ok: false, error: 'emergency stop is on, so nothing leaves this machine' };
  if (cfg?.peerComm !== true) return { ok: false, error: 'peer communication is off on this machine (Settings > Team)' };
  const generation = teamLinkGeneration;
  // A press while a scan of THIS layer is running joins it. A stale entry from a replaced layer is
  // not ours to join and is simply overwritten below.
  if (teamScanRunning?.generation === generation) {
    return teamScanRunning.run.then((result) => ({ ...result, joined: true }));
  }
  const signal = teamLinkAbort?.signal;
  const before = new Set(pairing.listCandidates().map((c) => c.team_id));
  const run = (async (): Promise<TeamsScanResult> => {
    // The hello goes first and does not wait for the sweep: it costs one datagram per interface,
    // and the peer it reaches may well answer while we are still knocking on doors.
    const announced = teamDiscovery?.announceNow() === true;
    // The stamp the automatic sweep reads. Set BEFORE the run, exactly as the beat does, so a beat
    // that ticks while this is in flight does not start a second /24 on top of it; and the manual
    // run genuinely resets the five-minute clock, because a sweep just happened.
    teamLastSweepMs = Date.now();
    try {
      // Its boolean answers "was there news for the beat" — the beat's question, not this one.
      // What the operator asked is how many teams are on the list now, which is counted below.
      await runTeamSweep(signal);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e), announced };
    }
    const peers = link.listPeers();
    const after = pairing.listCandidates().filter((c) => !peers[c.team_id]);
    return { ok: true, announced, candidates: after.length,
      found: after.filter((c) => !before.has(c.team_id)).length };
  })();
  teamScanRunning = { generation, run };
  try {
    const result = await run;
    // The sweep publishes coverage and may have added candidates; the sidebar is showing the list
    // this ran for, so it is republished here rather than waiting for the next beat's `changed`.
    if (teamLinkGeneration === generation) broadcastTeamsChanged();
    return result;
  } finally {
    if (teamScanRunning?.generation === generation) teamScanRunning = null;
  }
}

ipcMain.handle('teams:scanNow', () => teamsScanNow());

ipcMain.handle('teams:cancelPairing', (_evt, teamId: unknown) => {
  if (!teamPairing || typeof teamId !== 'string') return { ok: false, error: 'invalid request' };
  teamPairing.cancelPending(teamId);
  broadcastTeamsChanged();
  return { ok: true };
});

ipcMain.handle('teams:ignoreCandidate', (_evt, teamId: unknown) => {
  if (!teamPairing || typeof teamId !== 'string') return { ok: false, error: 'invalid request' };
  teamPairing.ignore(teamId);
  broadcastTeamsChanged();
  return { ok: true };
});

// t-766: revocation reports whether the peer is actually gone. `{ ok: true }` used to be
// unconditional over a void unpinPeer — an unreadable teams.json meant the peer stayed pinned
// while the operator was told it had been revoked.
ipcMain.handle('teams:unpair', (_evt, teamId: unknown) => {
  const result = unpairRequest(teamLink, teamId);
  // t-940: revoking a team also withdraws any standing press on it. Otherwise the intent recorded
  // for a pairing that DID complete would sit there and confirm the next handshake from that
  // machine by itself — a pairing nobody asked for, made out of a click that was already honoured.
  if (typeof teamId === 'string' && result.ok) teamPairing?.forgetRequest(teamId);
  broadcastTeamsChanged();
  return result;
});

// t-772 R1/M3 (Ryan): these three answered `{ ok: true }` over a write that may have been
// refused — the same dropped verdict as the consent and unpair handlers, one file over. The
// decision lives in controls.ts now; a refusal comes back with the STORED name, not the typed one.
ipcMain.handle('teams:renameCodename', (_evt, next: unknown) => {
  const result = selfRenameRequest(teamLink, 'codename', next);
  broadcastTeamsChanged();
  return result;
});

ipcMain.handle('teams:resetCodename', () => {
  const result = selfRenameRequest(teamLink, 'resetCodename', undefined);
  broadcastTeamsChanged();
  return result;
});

ipcMain.handle('teams:renameTeam', (_evt, next: unknown) => {
  const result = selfRenameRequest(teamLink, 'teamName', next);
  broadcastTeamsChanged();
  return result;
});

// ─── IPC: full reset (wipe data + config, relaunch into onboarding) ──────────
ipcMain.handle('app:resetAll', () => {
  allowQuit = true;
  // Tear everything down first so nothing writes back into the dirs we wipe.
  try { clearMissionTimers(); } catch (e) { console.error('[reset] clearMissionTimers:', e); }
  try { clearContextTimers(); } catch (e) { console.error('[reset] clearContextTimers:', e); }
  try { stopWebhookDoneObserver(); } catch (e) { console.error('[reset] stopWebhookDoneObserver:', e); }
  try { stopEphemeralWorkerWatcher(); } catch (e) { console.error('[reset] stopWorkerWatcher:', e); }
  try { integrationBroker.stop(); } catch (e) { console.error('[reset] broker.stop:', e); }
  try { hive.stopRouter(); } catch (e) { console.error('[reset] stopRouter:', e); }
  try { hookServer.stop(); } catch (e) { console.error('[reset] hookServer.stop:', e); }
  try { telemetry.stop(); } catch (e) { console.error('[reset] telemetry.stop:', e); }
  try { stopSlackServer(); } catch (e) { console.error('[reset] slack.stop:', e); }
  try { memory.stop(); } catch (e) { console.error('[reset] memory.stop:', e); }
  try { reflector.stop(); } catch (e) { console.error('[reset] reflector.stop:', e); }
  try { persist.close(); } catch (e) { console.error('[reset] persist.close:', e); }
  try { ptyManager.killAll(); } catch (e) { console.error('[reset] killAll:', e); }
  try { hive.removeExposedCodexData(); } catch (e) { console.error('[reset] removeExposedCodexData:', e); }
  // Erase the hive (Michael's + every agent's memory, inboxes, tasks, board,
  // git history) and the semantic-memory palace. Only these harness-created
  // subdirs are removed — never the user's whole harnessHome folder.
  for (const dir of [hive.root(), memory.palacePath()]) {
    if (!dir) continue;
    try { rmSync(dir, { recursive: true, force: true }); }
    catch (e) { console.error('[reset] rm', dir, e); }
  }
  // The roster is the renderer's half of the same state, so it retires with the
  // hive — archived into roster-backups/ rather than deleted, and cleared as the
  // active file so re-selecting this folder later doesn't resurrect agents whose
  // sessions and memory are gone.
  try { roster.archive(); }
  catch (e) { console.error('[reset] roster.archive:', e); }
  // Back to first-run defaults, then relaunch clean so all in-memory services
  // re-bootstrap from scratch and the renderer lands on onboarding.
  resetConfig();
  exitLog.setInitiator('relaunch', 'resetAll');
  app.relaunch();
  app.exit(0);
});

// ─── IPC: token telemetry (real usage + est. cost from CC transcripts) ───────
// Current context size (tokens) of an agent's LIVE session — the transcript
// path is learned from the agent's hook payloads (SessionStart fires right at
// spawn), so this works even when several agents share one cwd. Null until the
// first hook fires; a known-but-empty transcript reads as 0 so a freshly
// (re)started session zeroes the gauge instead of leaving a stale value up.
ipcMain.handle('hive:agentContext', (_evt, agentId: unknown) => {
  if (typeof agentId !== 'string') return null;
  const tp = hookServer.transcriptPath(agentId);
  if (!tp) return null;
  return readContextTokens(tp) ?? 0;
});

// A consolidated, NON-SENSITIVE per-agent directory for the voice read-layer
// (Realtime Michael's get_agent_detail / list_agents). One read that joins
// everything the office-floor sidebar + telemetry know per agent: the registry
// record (name/role/provider/cwd/status/archived/isGod/isAssistant/sessionId/
// cwdValid), live token + breaker + last-tool telemetry, and the current context
// window fill. Includes ARCHIVED agents (unlike the heartbeat's fleet.json, which
// is live-only) so Michael can speak to inactive agents — their cwd and memory
// stay reachable. PII-free: no secrets, env, or API keys ever leave main; cost is
// carried as tokens (+ a usd field the voice layer deliberately never speaks).
ipcMain.handle('hive:agentDirectory', () => {
  if (!hive.enabled()) return { godId: null, agents: [] };
  const reg = hive.registry();
  const snap = telemetry.snapshot();
  const usageById = new Map(snap.usage.map((u) => [u.agentId, u]));
  const now = Date.now();
  const agents = Object.entries(reg.agents).map(([id, a]) => {
    const u = usageById.get(id);
    const spans = snap.spans[id] ?? [];
    const tokens = usageTokens(u); // t-580b: the same count as fleet.json and the breaker
    const ctx = hookServer.contextFor(id);
    return {
      id,
      name: a.name,
      role: a.role ?? (a.isGod ? 'orchestrator' : 'agent'),
      provider: a.provider ?? 'claude',
      model: u?.model ?? null,
      status: a.status ?? 'idle',
      cwd: a.cwd ?? null,
      cwdValid: a.cwdValid ?? null,
      archived: !!a.archived,
      disconnected: !!a.disconnected, // t-545
      isGod: !!a.isGod,
      isAssistant: !!a.isAssistant,
      sessionId: a.sessionId ?? null,
      hasMemory: hive.hasMemory(id),
      inboxBacklog: hive.inboxBacklog(id),
      breaker: breaker.levelFor(id),
      tokens,
      usd: u ? Number(u.usd.toFixed(4)) : 0,
      lastTool: spans.length ? spans[spans.length - 1].tool : null,
      lastActiveSecAgo: lastActiveSecAgo(u?.ts, id, now),
      contextTokens: ctx?.tokens ?? null,
      contextLimit: ctx?.limit ?? null,
      contextPct: ctx && ctx.limit > 0 ? Math.round((ctx.tokens / ctx.limit) * 100) : null
    };
  });
  return { godId: reg.godId, agents };
});

// ─── IPC: live telemetry (the OTel collector — the locked usage-provider seam) ─
// The fleet grid + span waterfall (#7B) read these; Lane A's breaker (#6)
// consumes getAgentUsage in-process via the provider, not over IPC.
ipcMain.handle('telemetry:usage', (_evt, agentId: unknown) =>
  typeof agentId === 'string' ? telemetry.getAgentUsage(agentId) : null);
ipcMain.handle('telemetry:spans', (_evt, agentId: unknown) =>
  typeof agentId === 'string' ? telemetry.getSpans(agentId) : []);
// t-580: the roster lets the backfill carry the transcript fallback too — the
// number the breaker's caps read — for an agent with no live OTel.
ipcMain.handle('telemetry:snapshot', () =>
  timedIpc('telemetry:snapshot', () =>
    telemetry.snapshot(hive.enabled() ? Object.entries(hive.registry().agents).filter(([, a]) => !a.archived).map(([id]) => id) : [])));

// ─── IPC: circuit-breaker state (Lane A #6 policy → this lane's avatars/meter) ─
// Lane A's breaker calls this with a BreakerState; we fan it out to the renderer
// on `control:breakerState`, where the avatar adapter gives it precedence over
// hook-derived status (#5C looping/zombie). Defined here so the channel exists
// before Jim's policy lands; he produces, this lane consumes.
ipcMain.handle('control:setBreakerState', (_evt, state: unknown) => {
  try { liveWebContents()?.send('control:breakerState', state); } catch { /* window tore down */ }
  return { ok: true };
});

// ─── IPC: operator control over agents (#7C.1–7C.3) ─────────────────────────
// All return the agent's fresh control snapshot so the UI can reflect state.
ipcMain.handle('control:pause', (_evt, agentId: unknown, on: unknown) => {
  if (typeof agentId !== 'string') return null;
  control.pause(agentId, on === true);
  return control.snapshot(agentId);
});
ipcMain.handle('control:autoDelivery', (_evt, agentId: unknown, paused: unknown) => {
  if (typeof agentId !== 'string') return null;
  setDeliveryPause(agentId, paused === true, 'human');
  return control.snapshot(agentId);
});
ipcMain.handle('control:resume', (_evt, agentId: unknown) => {
  if (typeof agentId !== 'string') return null;
  control.resume(agentId);
  return control.snapshot(agentId);
});
ipcMain.handle('control:gateTool', (_evt, agentId: unknown, tool: unknown, on: unknown) => {
  if (typeof agentId !== 'string' || typeof tool !== 'string') return null;
  control.gateTool(agentId, tool, on === true);
  return control.snapshot(agentId);
});
ipcMain.handle('control:steer', (_evt, agentId: unknown, text: unknown) => {
  if (typeof agentId !== 'string' || typeof text !== 'string') return null;
  control.steer(agentId, text);
  // A steer typed into the control strip is a human message. Counted HERE, at
  // the IPC seam, and deliberately not inside control.steer(): closingTime and
  // the voice action layer call that directly, and neither is a person typing.
  analytics.trackMessageSent('steer');
  return control.snapshot(agentId);
});
ipcMain.handle('control:halt', (_evt, agentId: unknown) => {
  if (typeof agentId !== 'string') return null;
  control.halt(agentId);
  return control.snapshot(agentId);
});
ipcMain.handle('control:snapshot', (_evt, agentId: unknown) =>
  typeof agentId === 'string' ? control.snapshot(agentId) : null);

// ─── IPC: scheduled missions (recurring auto-dispatch) ──────────────────────
ipcMain.handle('missions:list', () => readConfig().missions ?? []);
// t-774 (3): the merge, the write and the re-arm live in missionsSave.ts, which keeps
// one invariant this handler could not: the armed timers follow what is PERSISTED, and
// the reply says whether what is persisted is what the user asked for. Before, a
// `writeConfig` that threw rejected the invoke, the renderer swallowed it, and a mission
// the user had switched OFF went on firing behind a switch that read off.
ipcMain.handle('missions:save', (_evt, missions) =>
  saveMissions({
    readMissions: () => readConfig().missions ?? [],
    writeMissions: (merged) => writeConfig({ missions: merged }),
    arm: () => syncMissions()
  }, missions));

// ─── IPC: full-text search across hive files (board, tasks, memory) ──────────
// t-783: the reads are async and live in hiveTextSearch.ts. They used to be readFileSync
// over every agent memory.md — 2-3 MB of sync I/O on the main thread per search, blocking
// every window, with no ceiling (memory.md is append-only). The `hits >= 3` guard capped
// matches, never I/O: the file was already read whole before that loop ran.
ipcMain.handle('hive:textSearch', (_evt, query: unknown) =>
  hiveTextSearch(
    {
      listAgents: () => readdir(join(hive.root() ?? '', 'agents')).catch(() => []),
      readText: (path) => readFile(path, 'utf8').catch(() => null)
    },
    hive.root(),
    query
  ));

// ─── IPC: GitHub issue ingestion (gh CLI) ────────────────────────────────────
ipcMain.handle('github:issues', (_evt, cwd: unknown) =>
  typeof cwd === 'string' ? listIssues(cwd) : { ok: false, error: 'no cwd' }
);

// ─── IPC: GitHub CI status watcher (gh CLI) ──────────────────────────────────
ipcMain.handle('github:ciRuns', (_evt, cwd: unknown) =>
  typeof cwd === 'string' ? listCIRuns(cwd) : { ok: false, error: 'no cwd' }
);

// ─── IPC: desktop notifications toggle ──────────────────────────────────────
ipcMain.handle('app:setNotifications', (_evt, val): RedactedHarnessConfig =>
  redactConfig(writeConfig({ notifications: val === true }))
);

// ─── IPC: onboarding reliability — open Settings deep-link + login-item toggle ─
/** Open a System Settings deep-link (or https URL) in the OS default handler.
 *  Restricted to Settings panes / https so the renderer can't shell arbitrary
 *  schemes. Used by the onboarding "Permissions & reliability" step. */
ipcMain.handle('app:openExternal', async (_evt, url: unknown) => {
  if (typeof url !== 'string' || !/^(x-apple\.systempreferences:|https:\/\/)/.test(url)) {
    return { ok: false, error: 'blocked url' };
  }
  await shell.openExternal(url);
  return { ok: true };
});
/** Toggle macOS "Open at Login" — fully programmatic, no permission prompt.
 *  Returns the resulting state so the renderer toggle reflects reality. */
ipcMain.handle('app:setLoginItem', (_evt, enabled: unknown) => {
  app.setLoginItemSettings({ openAtLogin: enabled === true });
  return app.getLoginItemSettings().openAtLogin;
});

// ─── IPC: Slack integration ─────────────────────────────────────────────────
ipcMain.handle('slack:start', () => startSlackServer());
/** Stop also PERSISTS the off state. Without this the server stops but the
 *  config still says slackEnabled:true, so Settings turns the pill back on the
 *  next time it hydrates from config (SettingsModal:550) and the launch check
 *  (`if (!cfg.slackEnabled || …) stopSlackServer()`) treats the integration as
 *  wanted. Stop is the user turning the integration OFF, not pausing a process.
 *  (Start persists the flag from the renderer, in `SettingsModal.startSlack`,
 *  not here.) */
ipcMain.handle('slack:stop', () => {
  writeConfig({ slackEnabled: false });
  stopSlackServer();
  return { ok: true };
});
/** Current connection state + last Request URL — lets Settings hydrate the
 *  "Connected" badge and re-show the persisted tunnel URL on reopen. */
ipcMain.handle('slack:status', () => ({ running: slackServer != null, url: lastSlackUrl, heldLost: slackHeldLost.slice() }));
// t-588y (Kelly on 064b69e): the person saw the notice (and asked the sender to repost): stop repeating it.
ipcMain.handle('slack:ackHeldLost', () => {
  slackHeldLost.length = 0;
  notifyTriggerHistoryUpdated();
  return { ok: true };
});
/** Absolute path to the bundled reply helper, for the prompt the office worker
 *  runs to post its summary back in-thread. No secret crosses this boundary. */
ipcMain.handle('slack:replyScriptPath', () => slackReplyScriptPath());
/** Renderer's immediate "queued" ack into the triggering Slack thread. The bot
 *  token stays in main — only channel/thread/text cross IPC. */
ipcMain.handle('slack:reply', (_evt, arg: unknown) => {
  const p = (arg ?? {}) as { channel?: unknown; thread_ts?: unknown; text?: unknown };
  const cfg = readConfig();
  // CLAUSE-3 (human: "stop posting into Slack by default"): this is the ONLY
  // app/voice-INITIATED proactive Slack post (the renderer's "queued" ack). It is
  // OFF unless the user opts in via Settings → Slack. The Slack-ORIGIN done-reply
  // round-trip (done-poller) and an agent's own direct /reply are NOT routed
  // through here, so they are unaffected and always stay on.
  if (!cfg.slackProactivePosting) return { ok: false, error: 'app-initiated Slack posting disabled (enable in Settings → Slack)' };
  const botToken = cfg.slackBotToken;
  if (!botToken) return { ok: false, error: 'no bot token' };
  if (typeof p.channel !== 'string' || typeof p.thread_ts !== 'string' || typeof p.text !== 'string') {
    return { ok: false, error: 'channel, thread_ts, text required' };
  }
  // CLAUSE-1 (fix-slack-integration): an app-initiated send must target an
  // EXPLICIT thread — reject a blank/whitespace channel or thread rather than
  // letting it fall through to an implicit destination (the channel root).
  if (!p.channel.trim() || !p.thread_ts.trim()) {
    return { ok: false, error: 'explicit channel + thread_ts required' };
  }
  const post = { channel: p.channel, thread_ts: p.thread_ts, text: p.text };
  return postSlackReply({ botToken, ...post }).then((r) => {
    if (r.ok) recordSlackPost(post.channel, post.thread_ts, post.text); // t-588s
    return r;
  });
});
ipcMain.handle('slack:setConfig', (_evt, patch: unknown) => {
  const p = (patch ?? {}) as {
    signingSecret?: unknown; botToken?: unknown; channelId?: unknown; port?: unknown; enabled?: unknown;
    proactivePosting?: unknown; mode?: unknown;
    /** t-787: explicit removal, because a blank field now means "keep" rather than "clear". */
    clearSigningSecret?: unknown; clearBotToken?: unknown;
  };
  const next: Partial<HarnessConfig> = {};
  // t-787: BLANK NOW KEEPS THE STORED SECRET, and clearing takes an explicit flag.
  //
  // This is the hazard the redaction itself creates, so it ships with it. Before, the renderer
  // was handed the real secret, pre-filled the input with it, and posted it straight back — so
  // "emptied field clears" meant what it said. Now the field starts EMPTY because the renderer is
  // never told the value, and the same save that changes the port or flips a toggle would have
  // wiped the signing secret and stopped the Slack server on the next reconcile below.
  //
  // The convention is already the product's own: `integrations.blankKeepsKey` — blank keeps the
  // stored key, and removal is its own deliberate action.
  if (typeof p.signingSecret === 'string' && p.signingSecret.trim()) next.slackSigningSecret = p.signingSecret.trim();
  if (typeof p.botToken === 'string' && p.botToken.trim()) next.slackBotToken = p.botToken.trim();
  if (p.clearSigningSecret === true) next.slackSigningSecret = undefined;
  if (p.clearBotToken === true) next.slackBotToken = undefined;
  if (typeof p.channelId === 'string') next.slackChannelId = p.channelId.trim() || undefined;
  if (typeof p.port === 'number' && Number.isFinite(p.port)) next.slackPort = p.port;
  if (typeof p.enabled === 'boolean') next.slackEnabled = p.enabled;
  if (typeof p.proactivePosting === 'boolean') next.slackProactivePosting = p.proactivePosting;
  // t-588s: the Slack gate's mode (Settings → Slack); anything unknown is ignored, never saved.
  if (p.mode === 'strict' || p.mode === 'allow-all' || p.mode === 'communication-only') next.slackMode = p.mode;
  writeConfig(next);
  // Reconcile the running server: disabling (or clearing the secret) stops it. We
  // deliberately do NOT auto-(re)start here — the user presses Start in Settings
  // to fetch the fresh (ephemeral) tunnel URL.
  const cfg = readConfig();
  if (!cfg.slackEnabled || !cfg.slackSigningSecret) stopSlackServer();
  return { ok: true };
});

// ─── IPC: Triggers — context (auto-compact / auto-clear) ────────────────────
ipcMain.handle('triggers:getContext', () => readConfig().contextTrigger ?? DEFAULT_CONTEXT_TRIGGER);
ipcMain.handle('triggers:setContext', (_evt, arg: unknown) => {
  const current = readConfig().contextTrigger ?? DEFAULT_CONTEXT_TRIGGER;
  const p = (arg ?? {}) as Partial<ContextTriggerConfig>;
  const next: ContextTriggerConfig = {
    compact: sanitizeContextRule(p.compact, current.compact),
    clear: sanitizeContextRule(p.clear, current.clear),
    rotate: sanitizeContextRule(p.rotate, current.rotate)
  };
  // The timers ARE the setting — a cadence saved but not re-armed would keep firing on
  // the old rhythm until the next boot. t-774 (4): that sentence was here and the code
  // did not honour it, because `writeConfig` throws and the throw landed BEFORE the
  // re-arm. Sanitising stays here (this is where the untrusted payload arrives); the
  // write-then-arm, and saying which half failed, is contextTriggerSave.ts.
  return saveContextTrigger({
    read: () => readConfig().contextTrigger ?? DEFAULT_CONTEXT_TRIGGER,
    write: (cfg) => writeConfig({ contextTrigger: cfg }),
    arm: () => syncContextTriggers()
  }, next);
});

/** Clamp one half of the context trigger. The renderer is not trusted with the
 *  arming maths: a zero/negative/NaN `everyMs` would arm a runaway timer, and an
 *  out-of-range percentage would silently disable (or permanently trip) the
 *  pressure gate. */
function sanitizeContextRule(patch: Partial<ContextRule> | undefined, current: ContextRule): ContextRule {
  const p = (patch ?? {}) as Partial<ContextRule>;
  const num = (v: unknown, fallback: number, min: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  return {
    enabled: typeof p.enabled === 'boolean' ? p.enabled : current.enabled,
    everyMs: num(p.everyMs, current.everyMs, 60_000, 86_400_000),
    minContextPct: num(p.minContextPct, current.minContextPct, 0, 100),
    minContextPctLargeWindow: num(p.minContextPctLargeWindow, current.minContextPctLargeWindow, 0, 100),
    // t-2025: optional and unbounded-above-a-sane-ceiling — undefined stays undefined
    // (no absolute bar) rather than coercing to a number, so "the operator never set
    // one" and "the operator set zero" stay distinguishable.
    minContextTokens: typeof p.minContextTokens === 'number' && Number.isFinite(p.minContextTokens)
      ? Math.min(2_000_000, Math.max(0, p.minContextTokens))
      : current.minContextTokens,
    message: typeof p.message === 'string' ? p.message : current.message
  };
}

// ─── IPC: Triggers — webhooks (many endpoints, one server, one tunnel) ──────
// t-787: the per-endpoint secrets never come back out. `redactConfig` owns the shape so this list
// and the config the renderer already holds cannot disagree about what a webhook trigger looks like.
ipcMain.handle('webhooks:list', () => redactConfig(readConfig()).webhookTriggers ?? []);
ipcMain.handle('webhooks:save', (_evt, arg: unknown) => {
  const incoming = Array.isArray(arg) ? arg : [];
  const existing = readConfig().webhookTriggers ?? [];
  const list: WebhookTrigger[] = [];
  const seen = new Set<string>();
  for (const raw of incoming) {
    const t = sanitizeWebhookTrigger(raw, existing);
    if (!t || seen.has(t.id)) continue; // an id is a URL path segment — one owner each
    seen.add(t.id);
    list.push(t);
  }
  writeConfig({ webhookTriggers: list });
  reconcileWebhookServer();
  // t-787 R2c: `list` carries the secrets sanitizeWebhookTrigger just filled in from disk for
  // every field the renderer did not send — so returning it raw handed back every endpoint's
  // secret on any save, including a rename or a trust-mode change.
  return redactWebhookTriggers(list);
});
// t-771: revoking is a security action, so the answer says whether the endpoint
// really stopped answering. The decision lives in webhookRevoke.ts, where a write
// that throws can be driven in a test; here we only supply the three effects.
// Revoking one endpoint must not disturb the others: the live server is
// re-pointed, not restarted, so every remaining caller's URL keeps working.
ipcMain.handle('webhooks:delete', (_evt, arg: unknown) => {
  const reply = revokeWebhook({
    readTriggers: () => readConfig().webhookTriggers ?? [],
    writeTriggers: (list) => { writeConfig({ webhookTriggers: list }); },
    reconcile: reconcileWebhookServer
  }, arg);
  // t-787 R2c: the reply carries the list main believes in — on BOTH outcomes, including the
  // refusal — and the UI adopts it wholesale. Redacted here rather than inside revokeWebhook so
  // that file keeps deciding one thing (did the endpoint really stop answering) and the boundary
  // keeps deciding the other (what may cross it).
  return { ...reply, list: redactWebhookTriggers(reply.list) };
});
/** Mint a strong (256-bit) secret for the operator to paste into their caller.
 *  Not persisted here — it belongs to whichever endpoint the UI saves it onto. */
ipcMain.handle('webhooks:generateSecret', () => randomBytes(32).toString('hex'));
/** Server state + the tunnel root + one public URL per configured endpoint (the
 *  UI offers a copy button per webhook, so the root alone isn't enough). */
ipcMain.handle('webhooks:status', () => ({
  running: webhookServer != null,
  url: lastWebhookUrl,
  endpoints: webhookEndpointUrls()
}));

/** Normalise one endpoint coming back from the renderer. Unknown/blank fields
 *  fall back to what is already persisted, so a UI that round-trips a partially
 *  filled row can never blank a live secret or silently widen a mode. */
function sanitizeWebhookTrigger(raw: unknown, existing: WebhookTrigger[]): WebhookTrigger | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<WebhookTrigger>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  // The id is spliced into a public URL path. Restrict it to a boring charset
  // rather than escaping later: no slashes (which would forge a nested route),
  // no encoded traversal, nothing that could make two endpoints alias.
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) return null;
  const prior = existing.find((t) => t.id === id);
  const secret = typeof r.secret === 'string' && r.secret.trim() ? r.secret.trim() : prior?.secret ?? '';
  const mode = isTriggerMode(r.mode) ? r.mode : prior?.mode ?? DEFAULT_TRIGGER_MODE;
  return {
    id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : prior?.name ?? id,
    secret,
    // A secretless endpoint can never be enabled — it would be an open door.
    enabled: secret ? (typeof r.enabled === 'boolean' ? r.enabled : prior?.enabled ?? false) : false,
    mode,
    schema: typeof r.schema === 'string' && r.schema.trim() ? r.schema : prior?.schema ?? DEFAULT_WEBHOOK_SCHEMA,
    createdAt: typeof r.createdAt === 'number' && r.createdAt > 0 ? r.createdAt : prior?.createdAt ?? Date.now()
  };
}

function isTriggerMode(v: unknown): v is TriggerMode {
  return v === 'strict' || v === 'allow-all' || v === 'communication-only';
}

// ─── IPC: Triggers — organisation (persistence only; no transport yet) ──────
// t-827: this answered with the RAW config section, `apiKey` included, while `config:get` one
// file over had been redacting the very same field since t-787. Same object, two shapes, and the
// unredacted one was the easier to reach. Both `org:*` handlers now answer through the shared
// `redactOrgTrigger` door, so a renderer learns THAT a key is set and never what it is.
ipcMain.handle('org:getTrigger', (): OrgTriggerView => redactOrgTrigger(readConfig().orgTrigger ?? DEFAULT_ORG_TRIGGER));
ipcMain.handle('org:setTrigger', (_evt, arg: unknown) => {
  const current = readConfig().orgTrigger ?? DEFAULT_ORG_TRIGGER;
  const p = (arg ?? {}) as Partial<OrgTriggerConfig>;
  // PERSIST ONLY — the peer messaging service does not exist yet, so nothing
  // reads `apiKey` beyond the settings surface that shows it. Deliberately no
  // start/stop, no network, no side effect of any kind.
  const next: OrgTriggerConfig = {
    apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim() : current.apiKey,
    enabled: typeof p.enabled === 'boolean' ? p.enabled : current.enabled,
    mode: isTriggerMode(p.mode) ? p.mode : current.mode
  };
  writeConfig({ orgTrigger: next });
  // t-827: the write sibling answered with the object it had just persisted — so the round trip
  // handed the key straight back, and a caller that never read `org:getTrigger` still received it.
  // This is the t-787 R2c shape exactly: the read door was the one everybody looked at.
  return redactOrgTrigger(next);
});

// ─── IPC: Triggers — history ledger + the approval gate ─────────────────────
ipcMain.handle('triggerHistory:list', () => listTriggerHistory());
ipcMain.handle('triggerHistory:clear', (_evt, arg: unknown) => {
  const source = arg === 'webhook' || arg === 'org' || arg === 'slack' ? arg : undefined;
  clearTriggerHistory(source);
  if (source === 'slack' || source === undefined) slackHeldLost.length = 0; // t-588y: clearing Slack's history acknowledges its lost holds
  pruneHeldTokens();
  notifyTriggerHistoryUpdated();
  return { ok: true };
});
/**
 * The operator's verdict on a held message.
 *
 * 'approved' RELEASES it: it takes the identical path an auto-allowed message
 * would have taken (card + god request), then the entry flips. 'rejected' just
 * flips — nothing is ever dispatched.
 *
 * Idempotent by construction: only an entry still sitting at `pending` can be
 * decided, so a double-click (or two windows deciding at once) cannot dispatch
 * the same message twice.
 *
 * t-588v: every miss (the id gone, nothing dispatched) answers { ok: false, error } and
 * notifies, so the tab rolls its optimistic verdict back (main/triggerDecide.ts).
 * t-588s: a held Slack row is released by replaying it through emitSlackMessage.
 */
ipcMain.handle('triggerHistory:decide', (_evt, arg: unknown) => {
  const p = (arg ?? {}) as { id?: unknown; decision?: unknown };
  const id = typeof p.id === 'string' ? p.id : '';
  const decision = p.decision === 'approved' ? 'approved' : p.decision === 'rejected' ? 'rejected' : null;
  if (!id || !decision) return { ok: false, error: 'id and decision required' };
  return decideHeld(id, decision, {
    find: (x) => listTriggerHistory().find((e) => e.id === x),
    update: updateTriggerHistory,
    notify: notifyTriggerHistoryUpdated,
    release: (entry) => {
      // t-588s: a held Slack message goes back through the ONE Slack dispatch path.
      if (entry.source === 'slack') {
        const replay = slackReplayOf(entry);
        return replay && emitSlackMessage(replay) ? {} : false;
      }
      const taskId = `webhook-${randomBytes(8).toString('hex')}`;
      const tokenHash = heldTokenHashFor(entry.id);
      const title = entry.title ?? (entry.body.length > 80 ? `${entry.body.slice(0, 79)}…` : entry.body);
      // The card is what the caller polls and what god works from. On failure the entry
      // stays pending, so the operator can approve again once the hive is writable.
      if (!dispatchWebhookWork({ taskId, title, message: entry.body, tokenHash, origin: entry.source === 'org' ? 'org' : 'webhook' })) return false;
      // The hash now lives on the card, so the caller's GET resolves through the
      // normal task lookup from here on.
      if (tokenHash) { heldTokens().delete(tokenHash); persistHeldTokens(); }
      pruneHeldTokens();
      return { taskId };
    }
  });
});

// ─── IPC: Generic webhook (LEGACY single-endpoint channels) ─────────────────
// Kept alive for Settings → Webhook, which still speaks the one-secret shape.
// They are now THIN SHIMS over the multi-endpoint engine: the legacy secret and
// enabled flag map onto the `legacy` WebhookTrigger the config migration created,
// so the two surfaces can never disagree about whether the endpoint is live.
ipcMain.handle('webhook:start', () => startWebhookServer());
// t-771: `{ ok: true }` used to be unconditional here too — the same false success,
// one surface over. Now it reports what actually happened to the socket.
ipcMain.handle('webhook:stop', () => {
  try {
    stopWebhookServer();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});
/** Current state + last public endpoint URL, for the Settings badge/URL field. */
ipcMain.handle('webhook:status', () => ({ running: webhookServer != null, url: lastWebhookUrl }));
/** Mint a strong (256-bit) secret, persist it, and return it so Settings can show
 *  it for the user to copy into their client. The previous secret is replaced. */
ipcMain.handle('webhook:generateSecret', () => {
  const secret = randomBytes(32).toString('hex');
  writeConfig({ webhookSecret: secret });
  upsertLegacyWebhookTrigger({ secret });
  return { ok: true, secret };
});
ipcMain.handle('webhook:setConfig', (_evt, patch: unknown) => {
  const p = (patch ?? {}) as { secret?: unknown; port?: unknown; enabled?: unknown };
  const next: Partial<HarnessConfig> = {};
  if (typeof p.secret === 'string') next.webhookSecret = p.secret.trim() || undefined;
  if (typeof p.port === 'number' && Number.isFinite(p.port)) next.webhookPort = p.port;
  if (typeof p.enabled === 'boolean') next.webhookEnabled = p.enabled;
  writeConfig(next);
  upsertLegacyWebhookTrigger({
    secret: typeof p.secret === 'string' ? p.secret.trim() : undefined,
    enabled: typeof p.enabled === 'boolean' ? p.enabled : undefined
  });
  // Disabling (or clearing the secret) stops the public surface immediately; the
  // reconcile also picks up the case where OTHER endpoints are still enabled, in
  // which case the server stays up minus the legacy one.
  reconcileWebhookServer();
  return { ok: true };
});

/** Mirror a legacy `webhook:setConfig` / `webhook:generateSecret` edit onto the
 *  `legacy` WebhookTrigger. Creates the row only once a secret exists — an
 *  enabled endpoint without a secret would be an open door, so a bare "enable"
 *  against a never-configured webhook is deliberately a no-op. */
function upsertLegacyWebhookTrigger(patch: { secret?: string; enabled?: boolean }): void {
  const list = readConfig().webhookTriggers ?? [];
  const prior = list.find((t) => t.id === 'legacy');
  const secret = patch.secret !== undefined ? patch.secret : prior?.secret ?? '';
  if (!secret) return;
  const row: WebhookTrigger = {
    id: 'legacy',
    name: prior?.name ?? 'Default webhook',
    secret,
    enabled: patch.enabled !== undefined ? patch.enabled : prior?.enabled ?? false,
    mode: prior?.mode ?? DEFAULT_TRIGGER_MODE,
    schema: prior?.schema ?? DEFAULT_WEBHOOK_SCHEMA,
    createdAt: prior?.createdAt ?? Date.now()
  };
  writeConfig({
    webhookTriggers: prior ? list.map((t) => (t.id === 'legacy' ? row : t)) : [...list, row]
  });
}

// ─── IPC: Free Flow (voice dictation → message queue) ────────────────────────
// Entry point B is hold-Option-to-talk, handled entirely in the renderer
// (capture-phase key listeners) — no globalShortcut here. macOS doesn't deliver
// the Fn key to Electron (electron#16714) and a faithful native Fn helper
// (CGEventTap) is deferred; hold-Option is the human-chosen v1 activation.

ipcMain.handle('freeflow:setConfig', (_evt, patch: unknown) => {
  const p = (patch ?? {}) as {
    enabled?: unknown; apiKey?: unknown; model?: unknown;
    /** t-787 R2: explicit removal, because a blank field now means "keep" rather than "clear". */
    clearApiKey?: unknown;
  };
  const next: Partial<HarnessConfig> = {};
  if (typeof p.enabled === 'boolean') next.freeflowEnabled = p.enabled;
  // t-787 R2: BLANK NOW KEEPS THE STORED KEY, and clearing takes an explicit flag — the same
  // hazard, and the same fix, as `slack:setConfig` above.
  //
  // `apiKey: x.trim() || undefined` was correct while the renderer was handed the real key and
  // echoed it back. Once the key is redacted out of the config push the Settings box starts EMPTY,
  // and `saveFreeflow` sends `apiKey` on EVERY save — including `toggleFreeflow`, which saves
  // immediately. Merely turning Free Flow off would therefore have deleted the stored Groq key.
  if (typeof p.apiKey === 'string' && p.apiKey.trim()) next.groqApiKey = p.apiKey.trim();
  if (p.clearApiKey === true) next.groqApiKey = undefined;
  if (typeof p.model === 'string') next.freeflowModel = p.model.trim() || DEFAULT_GROQ_MODEL;
  writeConfig(next);
  return { ok: true };
});

/** Transcribe one captured audio clip via Groq. Gated on the flag + a key being
 *  present, so a disabled feature can NEVER reach the network. The Groq key stays
 *  in main — only the audio bytes cross IPC inbound and the transcript outbound. */
ipcMain.handle('freeflow:transcribe', async (_evt, arg: unknown) => {
  const cfg = readConfig();
  if (!cfg.freeflowEnabled) return { ok: false, error: 'Free Flow is disabled' };
  if (!cfg.groqApiKey) return { ok: false, error: 'no Groq API key set' };
  const a = (arg ?? {}) as { audio?: unknown; mimeType?: unknown; filename?: unknown; language?: unknown };
  if (!(a.audio instanceof ArrayBuffer) && !(a.audio instanceof Uint8Array)) {
    return { ok: false, error: 'no audio' };
  }
  const out = await transcribeWithGroq({
    apiKey: cfg.groqApiKey,
    audio: a.audio,
    mimeType: typeof a.mimeType === 'string' ? a.mimeType : undefined,
    filename: typeof a.filename === 'string' ? a.filename : undefined,
    model: cfg.freeflowModel || DEFAULT_GROQ_MODEL,
    language: typeof a.language === 'string' && a.language ? a.language : undefined
  });
  if (out.ok) analytics.trackFeature('voice_dictation');
  return out;
});

// ─── IPC: Realtime Michael (voice orchestrator — ephemeral token mint, rt-1) ──
// MAIN owns the BYOK OpenAI key (encrypted broker, apikey:openai) and mints a
// short-lived EPHEMERAL client secret; the real key never crosses IPC. All wiring
// lives in ./realtime so this stays a single registration line.
registerRealtimeIpc();

// ─── IPC: Realtime Michael voice ACTIONS (rt-5, Phase 2) ─────────────────────
// Thin adapters over the SAME main fns the god PTY already uses. ALL of the safety
// spine — soft-vs-destructive tiering, the two-step verbal echo-back confirm, the
// distinct-token rule, the hard allowlist (kill-god / mass-ops forbidden), and the
// michael-voice attribution — lives in ./realtimeActions. This site only injects
// the existing functions; it adds NO new orchestration logic.
// ─── IPC: Realtime Michael completion watcher (rt-12, Phase 2) ───────────────
// Jim's net-new engine (realtimeCompletionWatcher.ts) detects a voice-dispatched
// task finishing (card→done OR a done-reply in michael-voice's inbox) and EMITS it;
// I own the seam — inject the hive read deps, push completions to the live session
// (so Michael speaks them unprompted), and bridge waitFor / queue-drain over IPC.
const completionWatcher = initCompletionWatcher({
  readTasks: () => { const t = hive.tasks() as { tasks?: TaskCard[] }; return Array.isArray(t?.tasks) ? t.tasks : []; },
  // Voice dispatches go out as from:michael-voice, so assignee done-replies land here.
  readInbox: () => {
    // Voice dispatches go out from:michael-voice, so done-replies normally land in its
    // inbox — but an assignee may address god out of habit. Merge both inboxes (de-dupe
    // by id) so a god-addressed completion isn't missed; the detector filters by sender.
    try {
      const mv = hive.inbox('michael-voice') as unknown as InboxMessage[];
      const godId = hive.registry().godId;
      const god = godId ? (hive.inbox(godId) as unknown as InboxMessage[]) : [];
      const seen = new Set<string>();
      return [...mv, ...god].filter((m) => !!m?.id && !seen.has(m.id) && seen.add(m.id) !== undefined);
    } catch {
      return [];
    }
  },
  onNotify: (evt) => {
    try {
      if (!Notification.isSupported()) return;
      const reg = hive.registry();
      const title = resolveGodName(reg.agents[reg.godId ?? 'god']?.name);
      new Notification({ title, body: evt.summary }).show();
    } catch { /* best-effort */ }
  }
});

registerRealtimeActionIpc({
  hiveEnabled: () => hive.enabled(),
  hiveSend: (partial, from) => hive.send(partial, from),
  hiveTasks: () => hive.tasks(),
  hiveWriteTasks: (tasks) => hive.writeTasks(tasks),
  hiveRegistry: () => hive.registry(),
  hiveLog: (event) => hive.appendLog(event),
  controlPause: (id, on) => control.pause(id, on),
  controlSteer: (id, text) => control.steer(id, text),
  controlHalt: (id) => control.halt(id),
  controlSnapshot: (id) => control.snapshot(id),
  killAgent: (id) => {
    const r = ptyManager.kill(id);
    teardownPty(id);
    // A voice (MAIN-initiated) kill: the renderer never removed the card itself
    // (unlike a UI kill), so tell the floor to archive it. Mirrors hive:agentSpawned.
    try { liveWebContents()?.send('hive:agentArchived', { id }); } catch { /* window torn down */ }
    return r;
  },
  spawnAgent: async (opts) => {
    const o = opts as AgentSpawnOptions;
    const res = await spawnAgentCore(o, null);
    // The renderer roster is only mutated by renderer-initiated hires (AddAgentModal),
    // so a MAIN-initiated spawn is invisible on the floor until we broadcast it. The
    // renderer (useHive) builds the Agent card from this descriptor; addAgent is
    // idempotent so a renderer-initiated hire is never double-carded.
    if (res.ok) {
      try {
        liveWebContents()?.send('hive:agentSpawned', {
          id: o.id,
          name: o.hive?.name ?? o.id,
          provider: o.provider ?? o.hive?.provider ?? 'claude',
          cwd: res.worktreePath ?? o.cwd,
          command: o.command,
          role: o.hive?.role,
          worktreePath: res.worktreePath
        });
      } catch { /* window torn down */ }
    }
    return res;
  },
  listMissions: () => readConfig().missions ?? [],
  // The spec carries lastFiredAt through from listMissions(), so a wholesale write
  // preserves the scheduler's stamps; edit_schedule is deliberate + rare.
  saveMissions: (missions) => { writeConfig({ missions }); },
  // rt-12: register each voice dispatch so the watcher can detect its completion.
  trackDispatch: (d) => { try { completionWatcher.track({ ...d, kind: 'dispatch' }); } catch { /* watcher unavailable */ } },
  // ── v0.3.4 full-control extensions ──
  controlResume: (id) => control.resume(id),
  // t-951 (Ryan R1): the same pause the strip and the Command Center set — reason, start, roster
  // PAUSED, persisted, and resume re-arming — not a bare flag that skips all of it.
  controlAutoDelivery: (id, paused) => setDeliveryPause(id, paused, 'human'),
  controlGateTool: (id, toolName, on) => control.gateTool(id, toolName, on),
  setArchived: (id, archived) => {
    if (!hive.enabled()) return { ok: false, error: 'hive disabled' };
    hive.setArchived(id, archived);
    try { liveWebContents()?.send(archived ? 'hive:agentArchived' : 'hive:agentSpawned', { id }); } catch { /* window gone */ }
    return { ok: true };
  },
  // t-549: voice unarchive restores through the renderer's ARCHIVED-list path (spawnPty →
  // ensureAgent with the agent's folder, model and command), not a bare flag flip.
  restoreArchived: (id) => {
    if (!hive.enabled()) return { ok: false, error: 'hive disabled' };
    const rec = hive.registry().agents[id];
    if (!rec) return { ok: false, error: 'no such agent' };
    const wc = liveWebContents();
    if (!wc) return { ok: false, error: 'the app window is not open' };
    try { wc.send('hive:restoreArchived', { id, name: rec.name, provider: rec.provider, cwd: rec.cwd, role: rec.role }); } catch (e) { return { ok: false, error: String(e) }; }
    return { ok: true };
  },
  // clear_context: hand the text to the renderer's queue so delivery rides every
  // existing gate (idle-only, boot grace, draft/picker safety).
  enqueueToAgent: (id, text) => {
    try { liveWebContents()?.send('realtime:enqueue', { agentId: id, text }); } catch { /* window gone */ }
  },
  getConfigValue: (key) => (readConfig() as unknown as Record<string, unknown>)[key],
  patchConfig: (patch) => { writeConfig(patch as Partial<HarnessConfig>); }
});

// rt-12 seam: push detected completions to the live floor; bridge live-flag, queue
// drain (closed-session warm-start), and wait_for over IPC. Then start polling.
completionWatcher.onCompletion((evt) => { try { liveWebContents()?.send('realtime:completion', evt); } catch { /* window gone */ } });
// v0.3.4: the floor delta watcher shares the session-live flag — while a voice
// session is open it pushes coalesced floor updates the renderer injects as
// silent conversation items (snapshot-at-connect + append-only deltas).
const floorWatcher = new RealtimeFloorWatcher({
  enabled: () => hive.enabled(),
  registry: () => hive.registry(),
  tasks: () => hive.tasksShared(), // t-514 F2: read-only (diffs ids/status every 5 s)
  ptys: () => ptyManager.list().map((p) => ({ id: p.id, lastOutputAt: p.lastOutputAt })),
  push: (text) => { try { liveWebContents()?.send('realtime:floorDelta', { text }); } catch { /* window gone */ } }
});
floorWatcher.start();
ipcMain.handle('realtime:setSessionLive', (_e, live: unknown) => {
  completionWatcher.setSessionLive(live === true);
  floorWatcher.setSessionLive(live === true);
  return { ok: true };
});
// v0.3.4: app self-knowledge for the voice get_app_info tool — version + the
// newest CHANGELOG sections. Read-only; ships CHANGELOG.md with the app.
ipcMain.handle('app:info', () => {
  let changelog = '';
  for (const p of [join(app.getAppPath(), 'CHANGELOG.md'), join(process.cwd(), 'CHANGELOG.md')]) {
    try { changelog = readFileSync(p, 'utf8'); if (changelog) break; } catch { /* try next */ }
  }
  const top = changelog
    ? changelog.split(/\n## /).slice(1, 3).map((s) => `## ${s}`).join('\n').slice(0, 8000)
    : '';
  return { version: app.getVersion(), changelog: top };
});
ipcMain.handle('realtime:drainCompletions', () => completionWatcher.drainQueuedCompletions());
ipcMain.handle('realtime:waitFor', (_e, taskId: unknown, timeoutMs: unknown) =>
  typeof taskId === 'string'
    ? completionWatcher.waitFor(taskId, typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 120_000)
    : Promise.resolve({ timedOut: true as const, taskId: '' }));
completionWatcher.start();

// ─── god-triggered ephemeral Slack workers ──────────────────────────────────
// god drops a spawn-request JSON into HIVE_ROOT/spawn-requests/; MAIN polls that
// queue (same cadence + atomic-rename archival as the hive router — reliability
// over latency, no fs.watch/dedup needed), spins up a FRESH ISOLATED worker via
// the shared spawnAgentCore, dispatches the objective through the standard inbox
// path, then watches each worker for a terminal `act:"done"` (success → release)
// or excessive idleness (reap). All teardown flows through teardownPty's
// safety-gate, so a worker's worktree is never auto-removed while it holds
// unintegrated work. Every terminal failure informs god WITH the Slack coords so
// god closes the Slack loop; the success path is the worker replying in-thread.

/** A spawn-request god drops into HIVE_ROOT/spawn-requests/<id>.json. god authors
 *  these directly; `objective` and `cwd` are the only required fields. */
interface SpawnRequest {
  id?: string;
  objective?: string;
  command?: string;                                   // engine CLI; default = config.defaultCommand
  provider?: AgentProvider;                           // optional explicit provider
  model?: string;                                     // optional --model override (Claude)
  cwd?: string;                                        // repo the worker (and its worktree) runs in
  name?: string;                                       // display name
  slack?: { channel: string; thread_ts: string };     // reply target + where failures surface
  isolate?: boolean;                                   // default true (fresh worktree)
  tokenCap?: number;                                   // optional per-worker token cap (advisory P1)
  // Appearance on the office floor. Both optional and both validated renderer-side
  // against the real cast and accent lists, so a bad value degrades to the default
  // rather than breaking the card.
  //
  // Naming a worker after a cast member ALREADY gets you their avatar: the floor
  // card infers it from the name. These two exist for the case that inference
  // cannot express, an agent called something else that should still look like a
  // particular character, and picking the accent instead of taking the one hashed
  // from the worker id.
  character?: string;
  accent?: string;
}

/** Polling cadence — matches the hive router. */
const WORKER_TICK_MS = 1500;
let workerWatchTimer: ReturnType<typeof setInterval> | null = null;
/** Re-entrancy guard so a slow tick (await spawn / git checks) never overlaps. */
let workerTickRunning = false;

/** HIVE_ROOT/spawn-requests — the queue dir god drops requests into. */
function spawnRequestsDir(): string | null {
  const root = hive.root();
  return root ? join(root, 'spawn-requests') : null;
}

/** Move a processed request out of the queue so it's never reprocessed. */
function archiveRequest(filePath: string, sub: '.done' | '.failed'): void {
  const queue = spawnRequestsDir();
  try {
    if (!queue) throw new Error('no hive root');
    const dir = join(queue, sub);
    mkdirSync(dir, { recursive: true });
    renameSync(filePath, join(dir, basename(filePath)));
  } catch (e) {
    // Last resort: delete it so a poison file can't loop forever.
    try { unlinkSync(filePath); } catch { /* noop */ }
    console.error('[worker] archiveRequest failed:', e);
  }
}

/** Did this worker post a terminal `act:"done"` yet? Scans its own outbox AND
 *  outbox/.sent (the router archives delivered mail there ~every 1.5s), so the
 *  signal is caught whether or not it's been routed out yet.
 *
 *  Stale-done guard: agent dirs persist after teardown, so REUSING a reqId would
 *  leave a PRIOR worker's `done` sitting in this same dir. Without a guard that
 *  stale signal would release the new worker on its very first tick — before it
 *  does anything or replies — causing a silent Slack hang. So we only count a
 *  `done` authored AFTER this worker spawned: by its `created_at` (the message's
 *  own timestamp), falling back to the file's mtime when `created_at` is missing
 *  or unparseable. When neither yields a usable timestamp we DON'T count it
 *  (fail toward keeping the worker alive — the idle reaper is the backstop). */
function workerSignaledDone(workerId: string, spawnedAt: number): boolean {
  const root = hive.root();
  if (!root) return false;
  const base = join(root, 'agents', workerId, 'outbox');
  for (const dir of [base, join(base, '.sent')]) {
    if (!existsSync(dir)) continue;
    let files: string[];
    try { files = readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const fp = join(dir, f);
      try {
        const msg = JSON.parse(readFileSync(fp, 'utf8')) as { act?: string; created_at?: string };
        if (msg.act !== 'done') continue;
        let ts = Date.parse(msg.created_at ?? '');
        if (!Number.isFinite(ts)) {
          try { ts = statSync(fp).mtimeMs; } catch { ts = NaN; }
        }
        if (Number.isFinite(ts) && ts > spawnedAt) return true;
      } catch { /* skip unreadable/partial */ }
    }
  }
  return false;
}

/** Spin up one ephemeral worker from a spawn-request. Terminal failures (bad
 *  request, missing CLI, spawn error) archive to .failed and inform god WITH the
 *  Slack coords so god can post a 'couldn't start' reply. On success the worker is
 *  registered (for done-scan / reaping / safe teardown) and dispatched its
 *  objective via the standard inbox path. */
async function processSpawnRequest(filePath: string): Promise<void> {
  let raw: SpawnRequest;
  try {
    // t-2076: PowerShell's `Set-Content -Encoding utf8` writes a leading BOM
    // (code point 0xFEFF); JSON.parse treats it as an invalid character and
    // rejects the whole file.
    let text = readFileSync(filePath, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    raw = JSON.parse(text) as SpawnRequest;
  } catch (e) {
    console.error('[worker] unparseable spawn-request:', filePath, e);
    informGod('[worker spawn rejected] unparseable request', `Could not parse spawn-request ${basename(filePath)} — ${String(e)}`);
    archiveRequest(filePath, '.failed');
    return;
  }
  const slack = raw.slack && typeof raw.slack.channel === 'string' && typeof raw.slack.thread_ts === 'string'
    ? { channel: raw.slack.channel, thread_ts: raw.slack.thread_ts } : undefined;
  const fail = (reason: string): void => {
    informGod(`[worker spawn rejected] ${reason}`, `Spawn-request ${basename(filePath)} rejected: ${reason}.`, slack);
    archiveRequest(filePath, '.failed');
  };

  const objective = typeof raw.objective === 'string' ? raw.objective.trim() : '';
  if (!objective) { fail('missing "objective"'); return; }

  const reqId = (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : basename(filePath).replace(/\.json$/i, ''))
    .replace(/[^A-Za-z0-9._-]/g, '-');
  const workerId = `worker-${reqId}`;
  if (liveWorkers.has(workerId)) { fail(`worker "${workerId}" already running`); return; }

  // Worker request files are hand/LLM-authored, so `~/…` shows up here too — expand
  // before the existence check (Node reads `~` literally).
  const cwd = typeof raw.cwd === 'string' && raw.cwd.trim() ? expandTilde(raw.cwd) : '';
  if (!cwd || !existsSync(cwd)) { fail(`"cwd" missing or not found (${cwd || 'unset'})`); return; }

  // Request line → executable + argv (auto-mode inheritance, tokenization,
  // model-flag dedupe). Pure and unit-tested — see workerLaunch.ts for why this
  // translation earned a test.
  const cfgSpawn = readConfig();
  const launch = buildWorkerLaunch({
    requestCommand: raw.command,
    requestProvider: raw.provider,
    requestModel: raw.model,
    defaultCommand: cfgSpawn.defaultCommand,
    autoMode: !!cfgSpawn.autoMode
  });
  const bin = launch.bin;
  // Validate the executable name on the spawn path. A spawn-request file is
  // untrusted input (authored by the orchestrator, reachable by anything that can
  // write HIVE_ROOT/spawn-requests), so the bin must be a plain command token or
  // an absolute path — never a string a downstream shell `which`/`where` could
  // reinterpret. Rejected here, before any resolution; the resolver guards behind
  // it validate the same thing in depth.
  if (!isSafeCommandName(bin) && !isAbsolute(bin)) {
    fail(`refusing spawn: engine command "${bin}" is not a plain command name or an absolute path`);
    return;
  }
  // Missing-CLI → FAIL FAST. A headless worker has no human to watch an installer,
  // so we never run the cc49e1e install banner here — we reject and tell god.
  if (!ptyManager.isCommandAvailable(bin)) {
    // t-611b (Kelly on c98a739): a present-but-NOT-executable engine IS installed. Say so, with
    // the fix, so god never tries to "install" it (an npm claude-code stub gets the npm fix too).
    const blockedAt = ptyManager.commandBlockedAt(bin);
    const brokenShim = ptyManager.commandBrokenShim(bin);
    if (blockedAt) {
      const pkg = claudeNpmPackageOf(blockedAt);
      fail(`engine CLI "${bin}" is present but not executable at ${blockedAt}: chmod +x ${blockedAt}`
        + (pkg ? ` (the Claude Code npm install looks incomplete: run \`node ${pkg}/install.cjs\` or reinstall it)` : ''));
    } else if (brokenShim) {
      // t-2029 (angela N1): a Windows CLI can resolve to a broken npm shim too — say
      // so instead of the generic "not installed", same distinction commandBlockedAt
      // already makes for a present-but-not-executable POSIX binary.
      fail(`engine CLI "${bin}" resolved to a broken install at ${brokenShim.path} (a half-finished npm update?): close every running ${bin} and reinstall`);
    } else {
      fail(`engine CLI "${bin}" is not installed`);
    }
    return;
  }

  const isolate = raw.isolate !== false; // default true
  // Base branch the worktree will be cut from (for the ahead-of-base safety check).
  let baseBranch = 'main';
  try { const br = await getBranch(cwd); if ('current' in br && br.current) baseBranch = br.current; } catch { /* keep default */ }

  const meta: AgentMeta = {
    id: workerId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Worker ${reqId.slice(0, 12)}`,
    provider: raw.provider,
    role: 'worker',
    cwd
  };
  // Phase 2: grant this worker a broker capability over the currently-enabled
  // integrations and inject the broker URL + a per-worker capability TOKEN (a handle,
  // never a secret) into its env, so it can reach registered REST integrations through
  // the loopback secret broker without ever seeing a credential. Only when the broker
  // is up; the grant is revoked in teardownPty (and below if the spawn fails).
  const brokerEnv: Record<string, string> = {};
  if (integrationBroker.running()) {
    const token = integrationBroker.grant(workerId, integrations.enabledIds());
    brokerEnv.MD_BROKER_URL = integrationBroker.url();
    brokerEnv.MD_BROKER_TOKEN = token;
  }
  const spawnOpts: AgentSpawnOptions = {
    id: workerId, cwd, command: bin, cols: 120, rows: 32,
    args: launch.args,
    hive: meta, isolate, provider: raw.provider, env: brokerEnv
  };

  let res: { ok: boolean; error?: string; worktreePath?: string };
  try {
    res = await spawnAgentCore(spawnOpts, liveWebContents());
  } catch (e) {
    res = { ok: false, error: String(e) };
  }
  if (!res.ok) { integrationBroker.revoke(workerId); fail(`spawn failed — ${res.error ?? 'unknown error'}`); return; }

  // t-2036 (E6): best-effort — reqId is OFTEN just an opaque spawn-request id, not
  // a real tasks.json card. patchTask() is itself a no-op when the id doesn't
  // match any card, so this only ever does something when the hint was true.
  const scmEntry = scmWorkspaces.get(workerId);
  if (scmEntry) {
    try {
      hive.patchTask(reqId, {
        scm: {
          backend: scmEntry.backend.id, mode: scmEntry.mode,
          ...(scmEntry.fallback ? { fallback: scmEntry.fallback } : {}),
          workspaceId: scmEntry.workspace.workspaceId, baseCommit: scmEntry.workspace.baseCommit
        }
      });
    } catch { /* best-effort */ }
  }

  // A god-hired worker is a MAIN-initiated spawn, so the renderer would never
  // card it on its own (same reason as the voice-spawn broadcast): without this
  // the worker is invisible on the floor, never enters the roster, and after a
  // restart nothing offers to restore it. The card rides the normal agent
  // lifecycle from here — teardownPty broadcasts the matching archive. A card
  // RESTORED after an app quit revives through the renderer's normal spawn path
  // and never re-enters liveWorkers: ephemerality is a property of the hiring,
  // not of the card, so a restored worker is a regular agent (no reaping).
  try {
    liveWebContents()?.send('hive:agentSpawned', {
      id: workerId,
      name: meta.name,
      provider: raw.provider ?? 'claude',
      cwd: res.worktreePath ?? cwd,
      command: launch.command,
      role: meta.role,
      worktreePath: res.worktreePath,
      character: typeof raw.character === 'string' ? raw.character : undefined,
      accent: typeof raw.accent === 'string' ? raw.accent : undefined
    });
  } catch { /* window torn down */ }

  // Register for done-scan / idle-reap / token-cap / safe teardown (pty id == workerId).
  // tokenCap is optional plumbing (default unlimited) — only a positive finite cap is kept.
  const tokenCap = typeof raw.tokenCap === 'number' && Number.isFinite(raw.tokenCap) && raw.tokenCap > 0
    ? raw.tokenCap : undefined;
  liveWorkers.set(workerId, { workerId, reqId, name: meta.name, slack, baseBranch, spawnedAt: Date.now(), tokenCap });

  // Dispatch the objective via the standard inbox path (zero new transport),
  // reusing the autonomous-request preamble so the worker gets the exact Slack
  // reply command + autonomy policy. `from: god` so the worker treats it as a god
  // dispatch per its protocol.
  try {
    const prefix = slack
      ? buildAutonomousRequestProtocol(slack.channel, slack.thread_ts, slackReplyScriptPath())
      : '[AUTONOMOUS WORKER TASK — no interactive human is watching. Work autonomously; do not ask interactive questions.] The task starts now: ';
    const suffix = `\n\n[CAPABILITIES] Before you start, consult your capability catalog — run the \`/capabilities\` skill (or read \`$AGENT_DIR/.claude/skills/capabilities/SKILL.md\`). It lists your temporal date-range skills (\`/today\`, \`/last30Days\`, \`/lastQuarter\`, …) and the integrations available to you (reached via the loopback broker) and how to call each. For any time-scoped work, resolve the dates with those skills instead of computing them by hand.\n\n[WORKER COMPLETION] When finished, signal done by sending ONE outbox message to god with "act":"done" and a short result summary — that releases this ephemeral worker (terminal closed; your branch is handed to god). Do NOT push to any remote; god is the sole integrator.`;
    hive.send({ to: workerId, conversation: `worker-${reqId}`, act: 'request', subject: meta.name, body: `${prefix}${objective}${suffix}` }, 'god');
  } catch (e) {
    console.error('[worker] dispatch send failed:', e);
  }

  console.log(`[worker] spawned ${workerId} (cwd=${cwd}, base=${baseBranch}${slack ? ', slack' : ''})`);
  archiveRequest(filePath, '.done');
}

/** Total tokens (all four kinds) a worker has burned so far, from the usage
 *  provider — 0 when unknown. The breaker's own count (t-580b: the shared
 *  usageTokens, so this cap can never drift from the breaker's). Used only by
 *  the (default-off) per-worker token cap. */
function workerTokensUsed(workerId: string): number {
  return usageTokens(usageProvider.getAgentUsage(workerId));
}

/** Throttle for the GC sweep — git checks are cheap but pointless every 1.5s tick. */
const GC_SWEEP_MS = 60_000;
let lastGcSweepAt = 0;
let gcSweepRunning = false;

/** Reclaim preserved worker worktrees (+ their scratch dirs) whose work is now
 *  integrated, or whose worktree was already removed by hand. Fail-safe: a worktree
 *  is removed ONLY when `worktreeIsGcSafe` proves it clean AND integrated; any doubt
 *  KEEPS it (never discards un-integrated work — god is the sole integrator). Runs
 *  inside the worker tick, throttled to GC_SWEEP_MS, and is a no-op when nothing is
 *  preserved (the common case → zero cost). */
async function gcPreservedWorktrees(): Promise<void> {
  if (gcSweepRunning || preservedWorktrees.size === 0) return;
  gcSweepRunning = true;
  try {
    for (const [key, e] of [...preservedWorktrees]) {
      // A worker id that is live again (reqId reuse) → never GC its worktree or
      // scratch out from under the new run; leave the stale entry for a later sweep.
      if (liveWorkers.has(e.workerId)) continue;
      // (a) Worktree already gone (removed at clean teardown, or god removed it by
      //     hand per the preserve note) → just reclaim the scratch dir + drop tracking.
      if (!existsSync(e.wtPath)) {
        removeWorkerScratch(e.workerId);
        preservedWorktrees.delete(key);
        console.log(`[worker gc] ${e.workerId}: worktree already gone — reclaimed scratch`);
        continue;
      }
      // (b) Still on disk → reclaim ONLY when provably integrated + clean.
      let safe: { gc: boolean; detail: string };
      try { safe = await worktreeIsGcSafe(e.wtPath, e.baseBranch); }
      catch (err) { console.error('[worker gc] gc-safe check threw (keeping):', err); continue; }
      if (!safe.gc) continue; // keep — fail-safe
      const r = await removeWorktree(e.origCwd, e.wtPath);
      if (!r.ok) { console.error(`[worker gc] removeWorktree failed (keeping ${e.workerId}):`, r.error); continue; }
      removeWorkerScratch(e.workerId);
      preservedWorktrees.delete(key);
      console.log(`[worker gc] reclaimed ${e.workerId} (${safe.detail})`);
      informGod(
        `[worker worktree reclaimed] ${e.workerId}`,
        `The preserved worktree for ${e.workerId} is now integrated (${safe.detail}), so it and its scratch dir were garbage-collected.\nWorktree: ${e.wtPath}`,
        e.slack
      );
    }
  } finally {
    gcSweepRunning = false;
  }
}

/** One controller tick: (1) finish/reap live workers (frees slots), then (2) pull
 *  new requests up to the concurrency cap. Order matters so a freed slot is reused
 *  the same tick. */
async function ephemeralWorkerTick(): Promise<void> {
  if (workerTickRunning) return;
  workerTickRunning = true;
  try {
    const cfg = readConfig();
    const maxWorkers = Math.max(1, cfg.maxConcurrentWorkers ?? 4);
    const idleTimeoutMs = Math.max(1, cfg.workerIdleTimeoutMinutes ?? 20) * 60_000;
    // Per-worker token cap. 0 = UNLIMITED (the default — wired but never throttles
    // unless a positive cap is set per-request or via defaultWorkerTokenCap).
    const defaultTokenCap = typeof cfg.defaultWorkerTokenCap === 'number' && cfg.defaultWorkerTokenCap > 0
      ? cfg.defaultWorkerTokenCap : 0;

    // (1) Finish or reap. Each release calls teardownPty EXPLICITLY after the
    //     kill, like every other kill site: ptyManager.kill() deletes the session
    //     synchronously, so when node-pty's async onExit later fires it fails the
    //     session-identity guard and the global exit handler (→ teardownPty)
    //     never runs. Relying on onExit here left released workers un-torn-down:
    //     no hive archive, no hive:agentArchived, frozen floor cards, and god
    //     kept mailing dead agents (seen live 2026-08-16 with worker-business/
    //     worker-qa/worker-bizreview). A double teardown is a harmless no-op.
    for (const [workerId, rec] of [...liveWorkers]) {
      if (rec.releasing) continue;
      if (workerSignaledDone(workerId, rec.spawnedAt)) {
        // Success: the worker already replied in-thread; just release it.
        rec.releasing = true;
        console.log(`[worker] ${workerId} signaled done — releasing`);
        ptyManager.kill(workerId);
        teardownPty(workerId);
        continue;
      }
      // Token-cap reap (default-off plumbing). An effective cap > 0 → reap when the
      // worker's cumulative token use exceeds it; its committed work is preserved.
      const tokenCap = (rec.tokenCap && rec.tokenCap > 0) ? rec.tokenCap : defaultTokenCap;
      if (tokenCap > 0) {
        const used = workerTokensUsed(workerId);
        if (used > tokenCap) {
          rec.releasing = true;
          console.warn(`[worker] reaping ${workerId} — token cap (${used.toLocaleString()} > ${tokenCap.toLocaleString()})`);
          informGod(
            `[worker reaped — token cap] ${workerId}`,
            `Worker ${workerId} used ${used.toLocaleString()} tokens (> its cap of ${tokenCap.toLocaleString()}) and was reaped. Any committed work on its branch is preserved for you.`,
            rec.slack
          );
          ptyManager.kill(workerId);
          teardownPty(workerId);
          continue;
        }
      }
      const idleMs = ptyManager.idleFor(workerId);
      if (idleMs === undefined) continue; // PTY already gone; teardownPty cleans up
      if (idleMs > idleTimeoutMs) {
        rec.releasing = true;
        console.warn(`[worker] reaping idle ${workerId} (${Math.round(idleMs / 60000)}min idle)`);
        informGod(
          `[worker reaped — idle] ${workerId}`,
          `Worker ${workerId} produced no output for ${Math.round(idleMs / 60000)} min (> the ${Math.round(idleTimeoutMs / 60000)} min cap) and never signaled done, so it was reaped. Any committed work on its branch is preserved for you.`,
          rec.slack
        );
        ptyManager.kill(workerId);
        teardownPty(workerId);
      }
    }

    // (2) Process new requests, honoring the concurrency cap (backpressure: leave
    //     the rest in the queue for a later tick).
    //
    //     Gated on config.orchestratorMaySpawn (default OFF): letting the
    //     orchestrator spin up agents unprompted is a SPEND decision, so the
    //     operator opts in. The gate sits HERE, on intake, and not on the watcher
    //     itself, because step (1) above owns the lifecycle of workers that are
    //     already running — reaping, teardown, the Slack failure notice — and
    //     turning the toggle off mid-flight must not strand them.
    //
    //     Declining also means declining to CONSUME. A request dropped in while
    //     this is off stays in the queue and runs when it is turned on, rather
    //     than being eaten and failed for a reason god never asked about.
    const dir = readConfig().orchestratorMaySpawn ? spawnRequestsDir() : null;
    if (dir && existsSync(dir)) {
      let files: string[] = [];
      try { files = readdirSync(dir).filter(f => f.endsWith('.json')).sort(); } catch { /* dir vanished */ }
      for (const f of files) {
        if (liveWorkers.size >= maxWorkers) break;
        await processSpawnRequest(join(dir, f));
      }
    }

    // (3) GC preserved worktrees whose work has since integrated. Throttled to
    //     GC_SWEEP_MS and a no-op when nothing is preserved (the common case).
    const now = Date.now();
    if (preservedWorktrees.size > 0 && now - lastGcSweepAt >= GC_SWEEP_MS) {
      lastGcSweepAt = now;
      await gcPreservedWorktrees();
    }
  } catch (e) {
    console.error('[worker] tick error:', e);
  } finally {
    workerTickRunning = false;
  }
}

function startEphemeralWorkerWatcher(): void {
  if (workerWatchTimer || !hive.enabled()) return;
  const dir = spawnRequestsDir();
  if (dir) { try { mkdirSync(dir, { recursive: true }); } catch { /* noop */ } }
  workerWatchTimer = setInterval(() => { void ephemeralWorkerTick(); }, WORKER_TICK_MS);
}

function stopEphemeralWorkerWatcher(): void {
  if (workerWatchTimer) { clearInterval(workerWatchTimer); workerWatchTimer = null; }
}

// ─── t-2062 S9: the full ASTRAL verify MSPC runs while the floor is idle ─────
// The decision lives in scm/astralIdleVerify.ts as a pure function, so it is tested without an
// Electron main; this is only the clock and the wiring. "Idle" is `isFloorQuiet`, main's own
// quiet rule, not a second notion of idleness.
let idleVerifyTimer: NodeJS.Timeout | null = null;
let idleVerifyRunning = false;
let idleVerifyLastAt: number | null = null;
const IDLE_VERIFY_TICK_MS = 5 * 60_000;

async function idleVerifyTick(): Promise<void> {
  const backends = openAstralStores(); // t-2062 S9: one pass per STORE, not per handle
  const decision = shouldIdleVerify({
    enabled: readConfig().sourceControl?.idleVerify === true,
    storesOpen: backends.length,
    floorQuiet: isFloorQuiet(IDLE_VERIFY_QUIET_MS),
    running: idleVerifyRunning,
    closing: closingTime.isActive(),
    lastRunAt: idleVerifyLastAt,
    now: Date.now()
  });
  if (!decision.run) return;
  idleVerifyRunning = true;
  const startedAt = Date.now();
  try {
    for (const backend of backends) {
      const outcome = await verifyOneStore(backend.astral);
      try {
        hive.appendLog({ kind: 'scm', op: 'idle-verify', ...outcome, ms: Date.now() - startedAt });
      } catch { /* best-effort */ }
      // Corruption found by nobody's request is the whole point of this pass: say so loudly.
      if (!outcome.ok) console.error('[scm] idle verify found a problem:', JSON.stringify(outcome));
    }
  } finally {
    idleVerifyRunning = false;
    // Stamped on FINISH, not on start: the gap is between passes, so a long pass cannot be
    // followed immediately by the next one.
    idleVerifyLastAt = Date.now();
  }
}

/** t-2062 S9: the store migration, once per store per process (the same shape as
 *  astralCrashRecovery's `attempted` map, and for the same reason: `migrate()` takes the store
 *  lock even to answer "nothing to do"). Never throws. */
const migratedStores = new Map<string, Promise<void>>();

async function maybeMigrateAstralStore(
  backend: { id?: string } & Partial<AstralHandle>,
  astralStoreDir: string,
  log: (event: Record<string, unknown>) => void
): Promise<void> {
  if (backend.id !== 'astral') return;
  const cached = migratedStores.get(astralStoreDir);
  if (cached) return cached;
  const run = (async () => {
    const outcome = await migrateAstralStore(backend.astral as MigratableStore | undefined);
    const { event, speak } = migrationLogEvent(outcome);
    try { log(event); } catch { /* best-effort */ }
    if (speak) console.error('[scm] astral store migration:', JSON.stringify(event));
    // t-2062 S9, Jim's P2: the lease is armed inside `loadAstral`, which runs BEFORE this — and
    // `enableLockLease` refuses a store below schema 2. So on the 676 -> 677 upgrade the first
    // arm always failed and PN-1 protection only arrived on some later load, which is the one
    // run where the store is most likely to be opened by two binaries at once. A store this
    // process just migrated is armed again, here, while we still hold the handle.
    if (outcome.kind === 'migrated') await armLockLease(backend, log, 'after-migration');
    // The migration has had its chance, so the lease answer is now final for this store.
    try { noteAstralLeaseState(backend, (readConfig().sourceControl?.mode ?? 'astral') as BackendMode); }
    catch (e) { console.error('[scm] lock-lease card:', e); }
  })();
  migratedStores.set(astralStoreDir, run);
  return run;
}

/**
 * t-2062 S9 — the ONE startup banner, when ASTRAL is the default and this build cannot run it.
 *
 * god's decision A on this card: no silent fallback to git (the human ruled out a Git-default
 * 677), so a build that cannot run ASTRAL fails closed per spawn. Without this, the human would
 * learn that from N degraded agent cards for a condition that is neither any agent's fault nor
 * fixable agent by agent. So the floor says it ONCE, on the ASK ME board — the surface the human
 * already watches — under a STABLE card id, which is what makes it one card instead of one per
 * start (the t-951 lesson: 158 cards for one cause).
 *
 * It checks only what is global: that the package loads and the store opens. It deliberately does
 * NOT health-check a repo — repo compatibility is per repo and legitimately varies, and that is
 * the per-spawn card's job.
 *
 * Clears itself: a later start that CAN run ASTRAL closes the card rather than leaving a
 * resolved-looking warning on the board for ever.
 */
const SCM_ASTRAL_DEFAULT_CARD = 'ask-scm-astral-default';
/** t-2062 S9 (Jim's item 3): a SEPARATE stable id from the blocked-default card. They are
 *  different conditions with different urgencies — one stops every spawn, the other weakens a
 *  guarantee while everything keeps working — and folding them into one id would make the
 *  milder one overwrite the fatal one. */
const SCM_ASTRAL_LEASE_CARD = 'ask-scm-astral-lease';

async function astralDefaultPreflight(): Promise<void> {
  // No hive, no board to put the card on. The check itself would still be honest, but there would
  // be nowhere to say it, and `addTask` on a hive with no root is not a silent no-op.
  if (!hive.enabled()) return;
  const cfg = readConfig();
  const mode: BackendMode = cfg.sourceControl?.mode ?? 'astral';
  const { opts } = scmSelectOptions(mode, process.cwd());
  const astralModule = opts.astralModule ?? DEFAULT_ASTRAL_MODULE;
  // Only the default is this card's business: an operator who asked for git is not blocked, and
  // 'auto' has its own logged fallback.
  const reason = mode !== 'astral'
    ? null
    // Jim's P3 on the S9 landing: the preflight now passes `opts.coreBinaryDir` too, so its handle
    // is built exactly like a spawn's. The preflight exists to answer "can this build run the
    // default backend?", and a handle that resolves a DIFFERENT native core than a spawn would is
    // answering a slightly different question. Harmless while the packaged default is the same core
    // in both, and latent the day a deployment sets `coreBinaryDir` — which is the case t-2096 added
    // the option for.
    //
    // The parameter order here is the one the landing rebase settled on (`log` 4th, `coreBinaryDir`
    // 5th): it keeps S9's twenty-six test call sites and this line correct, and my first attempt at
    // the opposite order is what reddened six tests with a message about lock leases.
    : (await loadAstral(astralModule, opts.astralStoreDir, opts.watchBinaryDir, opts.log, opts.coreBinaryDir))
      ? null
      : await astralUnavailableReason(astralModule);

  const ledger = hive.tasks() as { tasks?: Array<{ id?: unknown; status?: unknown }> } | null;
  const existing = ledger?.tasks?.find((t) => t?.id === SCM_ASTRAL_DEFAULT_CARD);
  // The rules live in scm/astralBannerDecision.ts as a pure function, so the branch that would
  // otherwise never be exercised — closing the card when a later start CAN run ASTRAL — is tested.
  const action = bannerAction({
    mode,
    reason,
    cardStatus: typeof existing?.status === 'string' ? existing.status : undefined
  });
  if (action.kind === 'none') return;
  if (action.kind === 'close') {
    try {
      hive.patchTask(SCM_ASTRAL_DEFAULT_CARD, { status: 'done' }); // only ever OUR card id
      hive.appendLog({ kind: 'scm', op: 'default-blocked', mode, cleared: true });
    } catch (e) { console.error('[scm] could not clear the astral-default card:', e); }
    return;
  }
  const message = scmAstralDefaultBlockedCard(mainT, { reason: reason as string });
  try { hive.appendLog({ kind: 'scm', op: 'default-blocked', mode, reason }); } catch { /* best-effort */ }
  console.error(`[scm] ${message.replace(/\n/g, ' ')}`);
  const title = mainT('mainUi.scmAstralDefaultBlockedHeader');
  try {
    if (action.kind === 'update' && hive.patchTask(SCM_ASTRAL_DEFAULT_CARD, { title, description: message, status: 'blocked' })) return;
    writeAstralDefaultCard(title, message);
  } catch (e) {
    // The console line above already carried the whole message, so the human can still be told
    // even when the board cannot take it.
    console.error('[scm] could not write the astral-default card:', e);
  }
}

/**
 * t-2062 S9 (Jim's item 3) — surface a failed lock-lease arm ONCE, instead of only logging it.
 *
 * Called from the migration step, not from the boot preflight, and that is the whole design:
 * `enableLockLease` refuses a store below schema 2, so on the 676 -> 677 upgrade the arm at open
 * fails and then succeeds a moment later once the store is migrated. A card raised at boot would
 * be a false alarm that clears itself. Here the migration has already had its chance, so an
 * unarmed store is really unarmed.
 *
 * Reuses `bannerAction` — the same lifecycle rules the blocked-default card needs are the ones
 * this needs (one card under a stable id, refreshed not duplicated, re-opened if the problem
 * comes back after someone closed it, and CLOSED when it stops being true).
 */
function noteAstralLeaseState(backend: object, mode: BackendMode): void {
  if (!hive.enabled()) return;
  // The STORE's answer, not this handle's. Kelly's K2 established the rule for the hatch and it
  // governs the card for the same reason: MSPC holds several handles on one store, so a store
  // another handle armed perfectly well must not be reported as unprotected merely because the
  // handle that happened to migrate it could not arm. Falls back to this handle when the store
  // cannot be named.
  const storeDir = (backend as { astral?: { storeDir?: unknown } }).astral?.storeDir;
  const state = storeLeaseState(storeDir) ?? leaseState(backend);
  // undefined = nothing was attempted here (not Linux): not a downgrade, and not our business.
  if (state === undefined) return;
  const reason = state.ok ? null : (state.reason ?? 'unknown');
  const ledger = hive.tasks() as { tasks?: Array<{ id?: unknown; status?: unknown }> } | null;
  const existing = ledger?.tasks?.find((t) => t?.id === SCM_ASTRAL_LEASE_CARD);
  const action = bannerAction({
    mode,
    reason,
    cardStatus: typeof existing?.status === 'string' ? existing.status : undefined
  });
  if (action.kind === 'none') return;
  if (action.kind === 'close') {
    try {
      hive.patchTask(SCM_ASTRAL_LEASE_CARD, { status: 'done' }); // only ever OUR card id
      hive.appendLog({ kind: 'scm', op: 'lock-lease-card', cleared: true });
    } catch (e) { console.error('[scm] could not clear the astral-lease card:', e); }
    return;
  }
  const message = scmAstralLeaseDegradedCard(mainT, { reason: reason as string });
  console.error(`[scm] ${message.replace(/\n/g, ' ')}`);
  const title = mainT('mainUi.scmAstralLeaseDegradedHeader');
  try {
    if (action.kind === 'update' && hive.patchTask(SCM_ASTRAL_LEASE_CARD, { title, description: message, status: 'blocked' })) return;
    hive.addTask({
      id: SCM_ASTRAL_LEASE_CARD,
      title,
      description: message,
      status: 'blocked',
      dependsOn: [],
      priority: 2, // below the blocked-default card: this one does not stop anyone working
      createdAt: new Date().toISOString(),
      humanQA: [{ q: message, askedAt: new Date().toISOString() }]
    });
  } catch (e) {
    // The console line above already carried the whole message.
    console.error('[scm] could not write the astral-lease card:', e);
  }
}

/**
 * t-2062 S9 (god's D2) — take PN-1 off every store this run armed, so a build before 0.4.677 can
 * open them again. The human's rule is that migrations stay recoverable and read compatibility is
 * kept; this is that rule for the lock lease.
 *
 * The rules and the refusals live in scm/astralLeaseRollback.ts and execute in a test. What is
 * here is the moment (a menu item the human chooses), the confirmation, and the report.
 */
async function runAstralLeaseRollback(): Promise<void> {
  // Jim's P3: a handle that cannot name its store gets its OWN key. They used to share the
  // literal '(unnamed store)', so the plan de-duplicated them into one and the rest disappeared
  // without even a skipped line — the same rule openAstralStores already follows for the verify,
  // and for the same reason: better to report a store twice than to lose one silently.
  let unnamed = 0;
  // Kelly's K2: EVERY handle, not one per store. openAstralStores keeps the FIRST, which on the
  // 676 -> 677 upgrade run is the boot preflight's — whose arm failed on a schema-1 store, so the
  // hatch refused its own target. planLeaseRollbackFor picks the right one per store.
  const handles = openAstralBackends().map((b) => ({
    storeDir: typeof b.astral?.storeDir === 'string' && b.astral.storeDir
      ? b.astral.storeDir
      : `(unnamed store ${++unnamed})`,
    lease: leaseState(b),
    store: (b.astral ?? {}) as RollbackableStore
  }));
  // Jim's re-check P2: planning, acting and REMEMBERING live together in runLeaseRollback, so a
  // test can run the real sequence twice. Done here, the record-on-success was wiring no test
  // could reach, and his mutants deleted it with everything still green.
  const plan = planLeaseRollbackFor(handles, wasLeaseRolledBack);
  const doable = plan.filter((p): p is Extract<typeof p, { act: true }> => p.act);
  if (doable.length === 0) {
    const lines = leaseRollbackSummary(plan, []).lines;
    await dialog.showMessageBox({
      type: 'info',
      message: mainT('mainUi.scmLeaseRollbackNothing'),
      // The skipped list is the useful part when there is nothing to do: it says WHY.
      detail: lines.join('\n') || undefined
    });
    return;
  }
  // Kelly's K4: the FALLBACK path also closes the other handles on that store, which leaves
  // agents already running against it without version control until they are restarted. Said
  // before the human answers, and only when that path will actually run — a warning that fires
  // when nothing will happen is how a confirmation stops being read.
  const needsStaged = doable.some((p) => typeof p.store.rollbackLockLease !== 'function');
  const confirm = await dialog.showMessageBox({
    type: 'warning',
    buttons: [mainT('mainUi.scmLeaseRollbackConfirmGo'), mainT('mainUi.cancel')],
    defaultId: 1,
    cancelId: 1,
    message: mainT('mainUi.scmLeaseRollbackConfirmTitle'),
    detail: `${mainT('mainUi.scmLeaseRollbackConfirmBody', { count: doable.length })}${needsStaged ? `\n\n${mainT('mainUi.scmLeaseRollbackConfirmStops')}` : ''}`
  });
  if (confirm.response !== 0) return;
  const { outcomes } = await runLeaseRollback(plan, {
    noteRolledBack: noteLeaseRolledBack,
    // Kelly's K1. `keep` is the handle we acted THROUGH: its cache is correct now, and closing
    // it here would leave the shutdown with nothing to close for this store.
    closeOtherHandles: (storeDir, keep) => {
      // `keep` is the ASTRAL object we acted through — the same thing closeAstralStoreHandles
      // compares against now (Kelly's K3: it used to take the BACKEND and so spared nobody).
      try { closeAstralStoreHandles(storeDir, (e) => hive.appendLog(e), keep); }
      catch (e) { console.error('[scm] close other handles:', e); }
    }
  });
  const summary = leaseRollbackSummary(plan, outcomes);
  try {
    hive.appendLog({ kind: 'scm', op: 'lock-lease-rollback', removed: summary.removed, already: summary.already, failed: summary.failed, skipped: summary.skipped });
  } catch { /* best-effort */ }
  console.error('[scm] lock-lease rollback:', JSON.stringify(summary));
  await dialog.showMessageBox({
    type: summary.failed > 0 ? 'warning' : 'info',
    message: mainT('mainUi.scmLeaseRollbackDoneTitle', { removed: summary.removed, already: summary.already, total: doable.length }),
    // Jim's P2: saying "removed" and stopping there is not true for long. This run will not arm
    // it again, but the NEXT start of 0.4.677 will, so the human has to quit before downgrading.
    // Quit-now applies whenever the store is now WITHOUT the lease, whether this run removed it
    // or found it already off: the next start of 0.4.677 arms it again either way.
    detail: `${summary.removed + summary.already > 0 ? `${mainT('mainUi.scmLeaseRollbackQuitNow')}\n\n` : ''}${summary.lines.join('\n')}`
  });
}

function writeAstralDefaultCard(title: string, message: string): void {
  hive.addTask({
    id: SCM_ASTRAL_DEFAULT_CARD,
    title,
    description: message,
    status: 'blocked',
    dependsOn: [],
    priority: 1,
    createdAt: new Date().toISOString(),
    humanQA: [{ q: message, askedAt: new Date().toISOString() }]
  });
}

function startAstralIdleVerify(): void {
  if (idleVerifyTimer) return;
  // t-2062 S9 (god's D1): OFF for 0.4.677. The tick would refuse on its own — `shouldIdleVerify`
  // names the reason — but an interval that exists only to say no every minute is a timer the
  // floor pays for and a line in every log. Opting in needs a restart, which is the honest cost
  // of a feature that can hold the main thread.
  if (readConfig().sourceControl?.idleVerify !== true) return;
  idleVerifyTimer = setInterval(() => { void idleVerifyTick(); }, IDLE_VERIFY_TICK_MS);
}

function stopAstralIdleVerify(): void {
  if (idleVerifyTimer) { clearInterval(idleVerifyTimer); idleVerifyTimer = null; }
}

/** Snapshot of one live ephemeral worker for the renderer Workers tab. */
interface WorkerSnapshot {
  workerId: string;
  reqId: string;
  name: string;
  baseBranch: string;
  spawnedAt: number;
  ageMs: number;
  idleMs: number | null;        // null = PTY already gone
  tokensUsed: number;
  tokenCap: number | null;      // effective cap (per-request or config default); null = unlimited
  hasSlack: boolean;
  releasing: boolean;
  status: 'releasing' | 'working';
}
/** Snapshot of a preserved-but-not-yet-GC'd worktree for the tab. */
interface PreservedSnapshot {
  workerId: string;
  wtPath: string;
  baseBranch: string;
  preservedAt: number;
}

/** List live ephemeral workers (+ preserved worktrees awaiting GC) for the tab. */
ipcMain.handle('workers:list', (): { live: WorkerSnapshot[]; preserved: PreservedSnapshot[]; maxWorkers: number } => {
  const cfg = readConfig();
  const defaultCap = typeof cfg.defaultWorkerTokenCap === 'number' && cfg.defaultWorkerTokenCap > 0
    ? cfg.defaultWorkerTokenCap : 0;
  const now = Date.now();
  const live: WorkerSnapshot[] = [...liveWorkers.values()].map((rec) => {
    const idle = ptyManager.idleFor(rec.workerId);
    const effCap = (rec.tokenCap && rec.tokenCap > 0) ? rec.tokenCap : (defaultCap > 0 ? defaultCap : 0);
    return {
      workerId: rec.workerId,
      reqId: rec.reqId,
      name: rec.name ?? rec.workerId,
      baseBranch: rec.baseBranch,
      spawnedAt: rec.spawnedAt,
      ageMs: Math.max(0, now - rec.spawnedAt),
      idleMs: idle === undefined ? null : idle,
      tokensUsed: workerTokensUsed(rec.workerId),
      tokenCap: effCap > 0 ? effCap : null,
      hasSlack: !!rec.slack,
      releasing: !!rec.releasing,
      status: rec.releasing ? 'releasing' : 'working'
    };
  });
  const preserved: PreservedSnapshot[] = [...preservedWorktrees.values()].map((e) => ({
    workerId: e.workerId, wtPath: e.wtPath, baseBranch: e.baseBranch, preservedAt: e.preservedAt
  }));
  return { live, preserved, maxWorkers: Math.max(1, cfg.maxConcurrentWorkers ?? 4) };
});

/** Manually stop a live ephemeral worker. Mirrors the done-release path: mark
 *  releasing, then kill + teardownPty runs the SAFETY-GATED worktree teardown
 *  (committed work is preserved, never force-discarded). Idempotent. teardownPty
 *  is called explicitly (D10) rather than left to the PTY's natural exit: kill()
 *  frees the manager's id slot synchronously, so by the time the process's real
 *  exit arrives the exit-handler's stale-id guard already misreads it as a
 *  reclaimed id and skips teardown — the worker would stay "live" in registry.json
 *  and fleet.json forever after this call. */
ipcMain.handle('workers:stop', (_evt, workerId: string): { ok: boolean; error?: string } => {
  if (typeof workerId !== 'string' || !workerId) return { ok: false, error: 'invalid worker id' };
  const rec = liveWorkers.get(workerId);
  if (!rec) return { ok: false, error: 'no such live worker' };
  if (rec.releasing) return { ok: true }; // already stopping
  rec.releasing = true;
  console.log(`[worker] manual stop requested for ${workerId}`);
  try { ptyManager.kill(workerId); } catch (e) { return { ok: false, error: String(e) }; }
  teardownPty(workerId);
  return { ok: true };
});

/** t-2045 (angela's K2 follow-up to t-2041): what ASTRAL currently has in quarantine,
 *  across every repo — so it never silently piles up with no way to see it. Resolves
 *  a repo-agnostic backend handle itself (never through the per-repo-gated
 *  `selectBackend`: there may be no one repo to anchor a health-check against, e.g.
 *  nothing is currently spawned in astral mode at all). Empty when ASTRAL isn't
 *  installed, or doesn't carry `listQuarantine` yet (Stanley's half of t-2045 is
 *  still in flight) — same as a store with nothing in quarantine; never an error. */
ipcMain.handle('scm:quarantineList', async (): Promise<QuarantineEntry[]> => {
  const cfg = readConfig();
  // Fast path: on the default `git` mode (virtually everyone), never even attempt
  // the dynamic import — this handler is polled, and there is nothing to find.
  const mode = cfg.sourceControl?.mode ?? 'git';
  if (mode !== 'astral' && mode !== 'auto') return [];
  const backend = await loadQuarantineHandle({
    astralModule: cfg.sourceControl?.astralModulePath ? expandTilde(cfg.sourceControl.astralModulePath) : undefined,
    astralStoreDir: join(app.getPath('userData'), 'astral')
  });
  return await listQuarantine(backend);
});

/** t-2045: a human-confirmed, one-off delete of a single quarantine entry.
 *
 *  Jim's N4: `ctx.actor: 'human'` has to come from a REAL, explicit click — never
 *  just asserted because this one IPC channel's handler happens to hardcode it.
 *  Any other caller of `scm:quarantineConfirmDelete` (devtools, a future renderer
 *  path, a compromised script) could otherwise invoke this exact channel and get
 *  the same unconditional `actor:'human'` with no actual human ever having clicked
 *  anything. The fix is a NATIVE, OS-level confirmation dialog, shown and awaited
 *  HERE, in main — the one thing no in-renderer JS can click through on a human's
 *  behalf, no matter what called this channel or why. Only a real "Delete" click
 *  in THAT dialog ever lets execution reach the `actor: 'human'` ctx below; every
 *  other outcome (Cancel, the dialog dismissed, no window to attach it to) returns
 *  `deleted:false` before the backend is ever touched.
 *
 *  Jim's F1 (N4 re-pass): a fixed-text dialog doesn't say WHICH entry it is about
 *  to delete — a non-UI caller of this exact channel (N4's own threat model) could
 *  request id B while a human believes they are confirming A. ASTRAL's own
 *  capture-before-delete still means no WORK is lost either way, but the human's
 *  intent would be bound to the wrong entry. So: resolve `id` against the real
 *  listing FIRST, and show its actual originalPath/quarantine path/creation date
 *  in the dialog; an entry that's already provably un-deletable (`deletable:'no'`)
 *  never even reaches the dialog — asking "are you sure" about something that is
 *  going to be refused regardless is its own kind of dishonest confirmation.
 *
 *  ASTRAL re-runs its own safety checks (clean/checkpoint-equal, then no live
 *  process) right before deleting; a human "yes" never skips them — `deleted:false`
 *  with a reason comes back exactly like any other refusal, never a thrown error. */
ipcMain.handle('scm:quarantineConfirmDelete', async (evt, repoPath: unknown, id: unknown): Promise<ConfirmDeleteResult> => {
  if (typeof repoPath !== 'string' || !repoPath || typeof id !== 'string' || !id) {
    return { deleted: false, reason: 'invalid args' };
  }
  const cfg = readConfig();
  const backend = await loadQuarantineHandle({
    astralModule: cfg.sourceControl?.astralModulePath ? expandTilde(cfg.sourceControl.astralModulePath) : undefined,
    astralStoreDir: join(app.getPath('userData'), 'astral')
  });
  const entries = await listQuarantine(backend);
  const entry = entries.find((e) => e.id === id);
  if (!entry) {
    return { deleted: false, reason: 'no such quarantine entry' };
  }
  if (entry.deletable === 'no') {
    return { deleted: false, reason: entry.why ?? 'not safe to delete' };
  }
  const win = BrowserWindow.fromWebContents(evt.sender);
  const DELETE_BTN = 0;
  const CANCEL_BTN = 1;
  const dialogButtons = [mainT('mainUi.quarantineConfirmDeleteBtn'), mainT('mainUi.cancel')];
  const dialogMessage = mainT('mainUi.quarantineConfirmDeleteMessage');
  const dialogDetail = [
    mainT('mainUi.quarantineConfirmDeleteOriginal', { path: entry.originalPath }),
    mainT('mainUi.quarantineConfirmDeleteCurrentPath', { path: entry.path }),
    mainT('mainUi.quarantineConfirmDeleteCreated', { date: entry.createdAt }),
    ...(entry.why ? [entry.why] : []),
    mainT('mainUi.quarantineConfirmDeleteDetail')
  ].join('\n');
  const { response } = win
    ? await dialog.showMessageBox(win, { type: 'warning', buttons: dialogButtons, defaultId: CANCEL_BTN, cancelId: CANCEL_BTN, message: dialogMessage, detail: dialogDetail })
    : await dialog.showMessageBox({ type: 'warning', buttons: dialogButtons, defaultId: CANCEL_BTN, cancelId: CANCEL_BTN, message: dialogMessage, detail: dialogDetail });
  if (response !== DELETE_BTN) {
    return { deleted: false, reason: 'cancelled by the user' };
  }
  // Kelly's N-M1: `entry.repoPath` (resolved from the real listing, just above)
  // is the authoritative one — the renderer's own `repoPath` argument could be
  // stale or simply wrong by the time a human actually clicks through a dialog
  // that was awaiting them. A mismatch there makes the real adapter throw
  // (NOT_FOUND/ENOENT), which must never reject this handler's promise — every
  // other refusal here is a `deleted:false` result, not a throw.
  try {
    return await confirmDeleteQuarantine(backend, entry.repoPath, id, { opId: randomUUID(), agentId: 'human', actor: 'human' });
  } catch (e) {
    return { deleted: false, reason: e instanceof Error ? e.message : String(e) };
  }
});

/** t-564: the shared legacy identity's userData dir (0.4.6 / a Kimi-launcher AppImage /
 *  any pre-t-564 packaged MSPC — all one identity, see appIdentity.ts). Read-only: this
 *  app only ever reads its config.json + SingletonLock to detect it, never writes here.
 *  `HIVE_LOCK_LEGACY_CFG_DIR` is a test-only override (same pattern as config.ts's
 *  `CTH_TEST_CONFIG_DIR`) so a test can point this at a throwaway fixture folder. */
function legacyCfgDir(): string {
  return process.env.HIVE_LOCK_LEGACY_CFG_DIR ?? join(app.getPath('appData'), UPSTREAM_APP_NAME);
}

/** Start every hive-bound background service against the current harnessHome.
 *  Called on boot, again to recover in place if a folder-change copy fails
 *  (config:changeHome tears these down before copying), and again from the renderer's
 *  `hive:lockStatus` query (the initial check AND every "Try again") — t-564 made this
 *  idempotent (`hive.holdsLock()`) specifically so that repeat call is always safe: once
 *  already bootstrapped this session, it is a one-line no-op, never a second service start.
 *  No-op (well, gate-only) without a home. */
/** t-562t: the app-start marker is logged ONCE PER LAUNCH, not once per bootstrap.
 *  A bootstrap that throws KEEPS the hive lock (hiveOpen.ts), so the locked screen's "Try again"
 *  RESUMES under the lock we still hold and re-runs this whole body — appending a SECOND app-start
 *  event inside one launch. (Before this card the lock was released and the retry re-ACQUIRED it;
 *  the body re-ran either way, so the guard is needed under both, but naming the old mechanism in
 *  the present tense would describe exactly what this card removed.)
 *  That event is how every agent reading log.jsonl detects a
 *  restart or a switch between a packaged build and a local one, so a spurious one does
 *  not just add noise: it asserts a restart that never happened, and the umask/env
 *  differences agents reason about from it would be attributed to the wrong process.
 *  Module scope, deliberately: the flag must outlive the bootstrap call, and survive a
 *  resumed one, for exactly as long as the process. */
let hiveAppStartLogged = false;

/** t-562t: have this launch's hive services finished starting at least once? With the lock
 *  KEPT on a throw, `holdsLock()` alone can no longer mean "everything is up" — that
 *  conflation is what made every "Try again" answer ok over a hive whose services were dead.
 *  Set only after the last step, so a bootstrap that threw leaves it false and the next call
 *  RESUMES under the lock we still hold. */
let hiveServicesReady = false;

function bootstrapHiveServices(): HiveOpenGate {
  const plan = bootstrapPlan(hive.enabled(), hive.holdsLock(), hiveServicesReady);
  if (plan === 'skip') return { ok: true };
  if (plan === 'acquire') {
    const gate = hive.acquireLock({
      legacyCfgDir: legacyCfgDir(),
      appIdentity: appIdentity.name,
      isolated: appIdentity.isolated,
      version: app.getVersion()
    });
    if (!gate.ok) {
      console.log('[hive] lock refused:', gate.reason);
      return gate;
    }
    hive.ensureHive();
    if (gate.reclaimed) {
      hive.appendLog({ kind: 'hive-lock-reclaimed', reason: gate.reclaimed.reason, previousPid: gate.reclaimed.previousPid });
    }
  } else {
    // 'resume': the lock is already ours, so we must NOT re-acquire it. ensureHive() still
    // runs — the throw that sent us here may have landed inside it — and it is idempotent by
    // construction (mkdir recursive, a generated PROTOCOL.md its own comment refreshes every
    // bootstrap, and an existsSync guard on registry.json).
    hive.ensureHive();
  }
  // Tell the hive what it is running inside, BEFORE anything spawns: the prompt
  // builder reads this, so an agent spawned earlier would never learn it.
  hive.setRuntimeInfo({ version: app.getVersion(), packaged: app.isPackaged, appPath: app.getAppPath() });
  hive.setOrchestratorMaySpawn(readConfig().orchestratorMaySpawn === true);
  // An app-start marker in the event log. log.jsonl had twelve event kinds and
  // none of them meant "the app restarted", so a relaunch, and more importantly a
  // switch between a packaged build and a local one, was invisible to every agent
  // reading the feed. That gap cost a multi-hour investigation whose answer was
  // exactly this: a local build inherits the launching shell's umask, a
  // Finder-launched app does not.
  if (!hiveAppStartLogged) {
    hiveAppStartLogged = true;
    hive.appendLog({
      kind: 'app-start',
      version: app.getVersion(),
      packaged: app.isPackaged,
      // WHICH bundle, not just which version. Version plus packaged is not enough
      // to tell two builds apart: a stale copy in /Applications and a fresh one in
      // dist/ can report the same version and both be packaged, and picking the
      // wrong one by habit looks exactly like the new build being broken. Cost us
      // twice before this line existed.
      appPath: app.getAppPath(),
      exePath: process.execPath,
      electron: process.versions.electron,
      platform: process.platform
    });
  }
  control.replaceAutoDeliveryPauses(readConfig().autoDeliveryPausedAgents ?? []);
  restoreDeliveryPauseInfo(); // t-951: the reason and start of each pause, and the roster's PAUSED
  try { hive.migrateTransientRoles(); } catch (e) { console.error('[startup] migrateTransientRoles failed:', e); } // t-620 S3: a placeholder role never persists as the durable job
  disconnectOrphanedAgents(); // #57/#58, t-545: PTY-less entries are marked disconnected, never archived
  // t-524: a closing time from the previous run is over; tell its recipients once (closingTime.ts).
  try { const told = closingTime.settleAfterRestart(); if (told.length) console.log('[closing-time] new-shift note to', told.join(', ')); } catch (e) { console.error('[closing-time] settle:', e); }
  hive.startRouter(1500, (fn) => runNamedBeat('router', fn));
  startEphemeralWorkerWatcher(); // poll HIVE_ROOT/spawn-requests → ephemeral workers
  startAstralIdleVerify(); // t-2062 S9: a full ASTRAL verify while the floor is idle
  // t-2062 S9: one card if the DEFAULT backend cannot run here. Best-effort like every other
  // step in this block: a preflight that cannot write its card must not take the start down,
  // and an unhandled rejection from a `void`-ed async call would do exactly that.
  void astralDefaultPreflight().catch((e) => console.error('[scm] astralDefaultPreflight:', e));
  // Phase 2: the loopback secret broker. Bind it BEFORE workers spawn so each spawn can
  // be granted a capability token + the broker URL in its env. Loopback-only, idempotent.
  void integrationBroker.start().then((r) => {
    if (r.ok) console.log('[broker] integration broker listening on', integrationBroker.url());
    else console.error('[broker] failed to start:', r.error);
  });
  ensureDefaultMissions(); // one-time: seed the built-in hourly ops standup
  syncMissions(); // arm recurring auto-dispatch missions now the router is live
  syncContextTriggers(); // …and the context trigger's own compact/clear cadences
  // Pair replies to inbound webhook messages in the ledger. Tied to the FEATURE
  // (any endpoint configured), not to the server: an approved message's card can
  // finish long after the operator switched the public surface back off, and its
  // reply still belongs in the history.
  if ((readConfig().webhookTriggers ?? []).length > 0) startWebhookDoneObserver();
  hookServer.start();
  // Bind the telemetry collector BEFORE the renderer spawns any agent, then point
  // the hive at it so every subsequent spawn is instrumented. Best-effort — a bind
  // failure just leaves telemetry off (transcript reconciler stays). No breaker.start():
  // the breaker is POLICY-only, ticked by the heartbeat beat (#1, ships disabled).
  void telemetry.start().then((r) => {
    if (r.ok && r.endpoint) { hive.setOtelEndpoint(r.endpoint); console.log('[telemetry] collector listening', r.endpoint); }
    else console.error('[telemetry] collector failed to start:', r.error);
  });
  memory.start(); // init shared palace + mine loop (no-op without mempalace)
  reflector.start(); // bound oversized memory.md files on a timer (no-op until threshold)

  armAlwaysOnBeats();
  // Last line, deliberately: anything that throws above leaves this false, which is exactly
  // what makes the next call 'resume' instead of answering ok over a half-started hive.
  hiveServicesReady = true;
  return { ok: true };
}

/** Cadence of the worker inbox-wake watchdog (#151). Well under the renderer's
 *  own nudge cooldown so a throttled window is caught within ~15s of a stall. */
const WORKER_WAKE_POLL_MS = 15_000;
let workerWakeTimer: ReturnType<typeof setInterval> | null = null;

/** t-2138: Codex/Kimi record every failed turn in their own session files; the hive never read
 *  them, so a quota or login failure looked like an idle agent and was re-nudged every minute
 *  (ryan: "usage limit" for 9 h; andy: "weekly (7-day) usage limit", 5,074 failed turns).
 *  Asked before every watchdog nudge. A BLOCKING failure (quota, auth) holds the nudge until the
 *  engine's own reset time (or a 30-min probe) and raises the agent's ONE wedge card with the
 *  engine's words; every distinct failure is logged once as `engine-error`. */
const engineGate = new EngineErrorGate();

// ─── t-2138 (E): the Codex account pool ─────────────────────────────────────
/** account → until (epoch ms): a usage-limit error seen on that account, not yet reset. */
const codexExhaustedUntil = new Map<string, number>();
/** agentId → when the pool's earliest account resets (a held agent re-tries the move then). */
const codexPoolRetryAt = new Map<string, number>();
/** Each Codex account's windows, from the newest `rate_limits` any of its workers' rollouts
 *  recorded, plus the usage-limit errors seen; the accounts, which are logged in, and the order. */
function codexPoolState(now = Date.now()): { windows: Map<string, AccountWindows>; order: string[]; loggedIn: Set<string>; entries: ReturnType<typeof listCodexAccounts> } {
  const windows = new Map<string, AccountWindows>();
  const root = hive.root();
  const reg = hive.registry();
  if (root) {
    for (const [id, a] of Object.entries(reg.agents)) {
      if (a?.archived || inferAgentProvider(undefined, a?.provider) !== 'codex') continue;
      const account = a?.account || 'default';
      const rl = lastRateLimits(codexRolloutTail(join(root, 'agents', id)));
      if (rl && !((windows.get(account)?.at ?? -1) >= rl.at)) windows.set(account, { account, ...rl });
    }
  }
  for (const [account, until] of codexExhaustedUntil) {
    if (until <= now) { codexExhaustedUntil.delete(account); continue; }
    const w = windows.get(account) ?? { account, planType: null, primary: null, secondary: null, at: 0 };
    windows.set(account, { ...w, exhaustedUntil: until });
  }
  const entries = (() => { try { return listCodexAccounts(); } catch { return []; } })();
  const loggedIn = new Set(entries.filter((e) => e.login === 'logged-in').map((e) => e.name));
  return { windows, order: effectiveOrder(readConfig().codexAccountOrder, entries.map((e) => e.name), windows), loggedIn, entries };
}

/** Move a Codex agent whose account hit its usage limit to the next account with headroom.
 *  Its session lives in its OWN CODEX_HOME (only auth.json points at the account), so the
 *  respawn resumes the same session under the new login. True when a move started. Never for a
 *  paused/halted agent, an ephemeral worker or an isolated worktree (the same refusals as
 *  UNSTICK's restart). */
function codexPoolMove(agentId: string, t: EngineTurn, now: number): boolean {
  try {
    const from = hive.registry().agents[agentId]?.account || 'default';
    codexExhaustedUntil.set(from, t.resetAt && t.resetAt > now ? t.resetAt : now + 30 * 60_000);
    const pool = codexPoolState(now);
    const pick = pickAccount(from, pool.order, pool.loggedIn, pool.windows, now);
    if (pick.kind === 'none') {
      // Every logged-in account is out too. The hold + ONE card apply (the caller), and the move is
      // re-tried when the EARLIEST account resets, not only when this agent's own one does.
      if (pick.earliestReset) codexPoolRetryAt.set(agentId, pick.earliestReset); else codexPoolRetryAt.delete(agentId);
      try { hive.appendLog({ kind: 'codex-pool-none', agentId, from, earliestReset: pick.earliestReset }); } catch { /* best-effort */ }
      return false;
    }
    codexPoolRetryAt.delete(agentId);
    const ptyId = restartPorts.ptyFor(agentId);
    const snap = control.snapshot(agentId);
    if (!ptyId || snap.paused || snap.halted || restartPorts.isWorker(ptyId) || restartPorts.hasWorktree(ptyId)) return false;
    const owner = restartPorts.ownerOf(ptyId);
    if (!owner) return false;
    const label = (a: string): string => { const w = pool.windows.get(a); return `${a}${w?.planType ? ` (${w.planType})` : ''}`; };
    const resetAt = codexExhaustedUntil.get(from) ?? null;
    engineGate.clearBefore(agentId, now);
    noteEngineCard(agentId, 'codex', null);
    void restartPorts.forceStop(ptyId).then((r) => {
      if (!r.ok || owner.isDestroyed()) return;
      owner.send('agent:codexAccountMove', { ptyId, agentId, account: pick.to,
        note: `moved from ${label(from)} to ${label(pick.to)}; ${from} resets at ${resetAt ? new Date(resetAt).toLocaleString() : 'an unknown time'}` });
    });
    try { hive.appendLog({ kind: 'codex-account-move', agentId, from, to: pick.to, fromResetsAt: resetAt }); } catch { /* best-effort */ }
    return true;
  } catch { return false; }
}

ipcMain.handle('codex:pool', () => {
  const now = Date.now();
  const p = codexPoolState(now);
  const labels = readConfig().codexAccountLabels ?? {};
  return {
    order: p.order,
    accounts: p.order.map((name) => {
      const w = p.windows.get(name);
      const ex = exhausted(w, now);
      return { name, label: labels[name], loggedIn: p.loggedIn.has(name), planType: w?.planType ?? null,
        primary: w?.primary ?? null, secondary: w?.secondary ?? null, exhaustedUntil: ex.out ? ex.until : null, seenAt: w?.at ?? null };
    })
  };
});
ipcMain.handle('codex:setAccountOrder', (_evt, order: unknown) => {
  writeConfig({ codexAccountOrder: Array.isArray(order) ? order.filter((x): x is string => typeof x === 'string') : [] });
  return { ok: true };
});
/** Jim P2-b: the engine hold has its OWN card, not the terminal-wedge ask. That card carries a
 *  humanQA whose answer/dismissal PAUSES delivery until Resume, so a human dismissing a quota
 *  notice would have left the agent paused past the reset. This one has no question: it informs,
 *  is updated in place on each new failure, and is closed by the agent's next successful turn.
 *  Dismissing (closing) it changes nothing about delivery; the gate resumes at the reset itself. */
const engineCardOpen = new Set<string>();
function noteEngineCard(agentId: string, provider: 'codex' | 'kimi', t: EngineTurn | null): void {
  const id = `engine-error-${agentId}`;
  try {
    if (!t) {
      if (engineCardOpen.delete(agentId)) hive.patchTask(id, { status: 'done' });
      return;
    }
    const name = hive.registry().agents[agentId]?.name ?? agentId;
    const engine = provider === 'codex' ? 'Codex' : 'Kimi';
    const what = t.cls === 'quota' ? 'usage limit' : 'login/auth error';
    const poolAt = provider === 'codex' ? codexPoolRetryAt.get(agentId) : undefined;
    const until = poolAt && (!t.resetAt || poolAt < t.resetAt)
      ? `every logged-in Codex account is at its limit; the earliest resets at ${new Date(poolAt).toLocaleString()}, and the agent moves there then`
      : t.resetAt ? `resumes automatically at ${new Date(t.resetAt).toLocaleString()}` : 're-checks every 30 min';
    const text = {
      title: `${name}: ${engine} ${what}; ${until}`,
      description: `${engine} ended ${name}'s last turn with: "${t.message}". The app stopped nudging ${name} and ${until}; nothing is paused, and closing this card changes nothing about delivery.`
        + (t.cls === 'auth' ? ` To fix it now, log the ${engine} account in again (Settings → accounts).` : '')
    };
    if (!hive.patchTask(id, { ...text, status: 'blocked' })) {
      hive.addTask({ id, ...text, status: 'blocked', dependsOn: [], priority: 2, createdAt: new Date().toISOString() });
    }
    engineCardOpen.add(agentId);
  } catch { /* a card is best-effort; the hold itself already happened */ }
}
function engineHoldsNudge(agentId: string, provider: AgentProvider | undefined, now: number): boolean {
  if (provider !== 'codex' && provider !== 'kimi') return false;
  const root = hive.root();
  if (!root) return false;
  const g = engineGate.check(agentId, readLastEngineTurn(provider, join(root, 'agents', agentId)), now);
  // t-2138 (E): a Codex usage limit first tries the account pool — move this agent to another
  // logged-in account with headroom and respawn it resuming. Only when no account can take it
  // does the hold below (and its card) apply.
  if (g.fresh && g.hold && g.turn && provider === 'codex' && g.turn.cls === 'quota' && codexPoolMove(agentId, g.turn, now)) return true;
  // Held because the whole pool was out: re-try the move once the earliest account has reset.
  if (!g.fresh && g.hold && g.turn && provider === 'codex' && g.turn.cls === 'quota' && (codexPoolRetryAt.get(agentId) ?? Infinity) <= now) {
    codexPoolRetryAt.delete(agentId);
    if (codexPoolMove(agentId, g.turn, now)) return true;
  }
  if (g.fresh && g.turn && !g.turn.ok) {
    const t = g.turn;
    try {
      hive.appendLog({ kind: 'engine-error', agentId, provider, cls: t.cls, message: t.message, at: t.at,
        ...(t.resetAt ? { resetAt: t.resetAt } : {}), held: g.hold });
    } catch { /* logging never blocks the watchdog */ }
    if (g.hold) noteEngineCard(agentId, provider, t);
  }
  if (!g.turn || g.turn.ok) noteEngineCard(agentId, provider, null);
  if (g.hold) console.log(`[worker-wake] ${agentId}: engine reports ${g.turn?.cls}, not nudging`);
  return g.hold;
}

/** Type the renderer's guarded nudge into one worker's PTY — text first, Enter a
 *  tick later (the exact submitToPty pattern: a single-chunk write would land the
 *  "\r" inside the input box and never submit). Best-effort + never throws.
 *
 *  `provider` is REQUIRED rather than optional on purpose. This watchdog used to
 *  write the nudge raw for every provider with no per-provider consideration at
 *  all, which is how it stayed broken for Kimi after the renderer was understood
 *  (t-354): the raw path turns our Enter into a newline inside Kimi's anti-paste
 *  window. Making it a parameter means the compiler asks the next caller the
 *  question instead of silently answering it. */
function nudgeWorker(ptyId: string, provider: AgentProvider | undefined, ids: string[] = [], agentId?: string, textOverride?: string): void {
  // Same text the renderer queues (#187's inboxNudgeText), so the two wake paths
  // produce byte-identical nudges: the queue's one-pending rule recognises either
  // via isInboxNudge, and a watchdog nudge names its ids so the agent can still
  // tell "I filed this last turn" from "woken for nothing".
  //
  // …and the same BYTES, not just the same text: pastePayloadFor is the single
  // decision point shared with submitToPty, so this path and the renderer's cannot
  // drift on whether a provider needs bracketed paste.
  //
  // t-591b: and the same SUBMIT, through typeAndSubmit. The Enter used to be fired
  // and forgotten; a TUI that read text and Enter as one chunk kept the nudge as
  // unsent text. Now, for Claude, the Enter must be followed by the agent's
  // UserPromptSubmit hook; without one it is re-sent alone (never the text), and a
  // nudge still unsent holds further nudges (workerWake) and is shown to the
  // renderer's queue as an automation draft. Every step lands in log.jsonl.
  // t-792: an assigned-and-idle wake supplies its own words. It is NOT an inbox nudge —
  // its inbox is empty — so it must not be built by inboxNudgeText, whose text the queue's
  // one-pending rule recognises via isInboxNudge.
  const text = textOverride ?? inboxNudgeText(ids);
  const since = Date.now();
  const verify = agentId !== undefined && shouldVerifySubmit(provider, text);
  const log = (kind: DeliveryLogKind, extra: Record<string, unknown> = {}): void => {
    if (!agentId) return;
    const ev = sanitizeDeliveryLog({ kind, agentId, nudge: true, ids, chars: text.length, ...extra }, 'watchdog');
    if (ev) hive.appendLog({ ...ev });
  };
  log('nudge');
  const marker = nudgeMarker(text);
  void typeAndSubmit({
    write: (data) => ptyManager.write(ptyId, data),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    // The main process has no rendered screen: the recent output stream is what
    // SUBMIT_BLOCKERS read (the words a dialog draws pass through it).
    screen: () => screenText(ptyManager.tail(ptyId)),
    ...(verify ? { submitted: () => workerWake.lastPromptSubmit(agentId!) >= since } : {})
  }, pastePayloadFor(provider, text)).then((r) => {
    if (r.outcome === 'blocked') {
      // t-653 (a)+(b): a refusing screen backs the watchdog off and, once the wedge has lasted,
      // says so on the roster: this agent cannot RECEIVE work, whatever its breaker says.
      if (agentId) noteBlockedDelivery(agentId, r.reason);
      // Not an input prompt (a dialog): no Enter was sent, so nothing was answered.
      // If the text went in, hold further nudges and tell the renderer (no stacking).
      if (r.typed && agentId) {
        workerWake.noteUnsubmitted(agentId);
        try { liveWebContents()?.send('pty:automation-draft', ptyId); } catch { /* window gone */ }
      }
      console.warn(`[worker-wake] ${agentId}: not submitted, the screen is not a prompt: ${r.reason}`);
      // t-853: the menu evidence rides the result, so both writers log the same two facts and
      // neither re-reads the screen to get them.
      log('deliver-blocked', { outcome: r.outcome, enters: r.enters, reason: r.reason,
        ...(r.boxVerb ? { verb: r.boxVerb } : {}),
        ...(r.menuFooter ? { menuFooter: r.menuFooter, inputBoxAfter: r.inputBoxAfter } : {}) });
    } else if (r.outcome === 'unsubmitted') {
      // t-2021 (the human's own call, overriding an earlier bounded-then-alert design): the OLD
      // behaviour stopped right here — the hold (noteUnsubmitted) then had no release but a
      // hook, and if the CLI that absorbed our Enter never fires one again (the Oscar/Stanley/
      // Jim incident: nothing for ~19h), it is held forever. No stuck-agent card, no human
      // intervention: keep pressing ONLY the Enter, unbounded backoff, forever, until a submit
      // or an empty prompt. `beginUnsubmittedRetry` closes the race a bare hook-triggered
      // release would reopen: an UNRELATED hook firing mid-retry must not let a second nudge
      // type on top of this one.
      workerWake.noteUnsubmitted(agentId!);
      const retryGeneration = workerWake.beginUnsubmittedRetry(agentId!);
      try { liveWebContents()?.send('pty:automation-draft', ptyId); } catch { /* window gone */ }
      console.warn(`[worker-wake] ${agentId}: Enter did not submit after ${r.enters} tries; retrying forever`);
      log('deliver-unsubmitted', { outcome: r.outcome, enters: r.enters });
      void retryUnsubmittedEnter({
        write: (data) => ptyManager.write(ptyId, data),
        sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
        screen: () => screenText(ptyManager.tail(ptyId)),
        // t-2081: no promptBlock here on purpose — the box parser is renderer-only
        // (promptBlockFromRows needs xterm's rows and cursor row), and main's watchdog has a
        // raw output tail and nothing else. This path therefore gets the OTHER half of the fix:
        // a marker that is unique to this nudge, so the 40-line test stops matching the echo of
        // an earlier one. That asymmetry is why the card needed both halves, not either.
        submitted: () => workerWake.lastPromptSubmit(agentId!) >= since,
        onRound: (info) => {
          if (!agentId) return;
          log('deliver-enter-retry', { outcome: 'unsubmitted', enters: info.enters, ...(info.skippedReason ? { reason: info.skippedReason } : {}) });
        }
      }, text, { marker }).then((rr) => {
        if (!agentId) return;
        workerWake.endUnsubmittedRetry(agentId, retryGeneration);
        workerWake.settleUnverifiedHold(agentId);
        // angela R1: must() rejects on a dead pty (ptyManager.write {ok:false}) — caught INSIDE
        // retryUnsubmittedEnter now, never reaching here as a rejection, but still never a
        // confirmed delivery: logged like a write failure, not like a release.
        if (rr.outcome === 'write-failed') {
          log('deliver-failed', { outcome: 'unsubmitted', enters: rr.attempts, reason: rr.error });
          return;
        }
        // 'submitted' (the hook fired) is a CONFIRMED delivery; 'empty' (the text left the
        // screen with no hook) is t-896's own floor evidence, not confirmation — the same
        // distinction the 'unverified' branch below draws, which is why only 'submitted' passes
        // `true` to resolveTerminalWedgeAsk.
        if (rr.outcome === 'submitted') {
          resolveTerminalWedgeAsk(agentId, true);
        } else {
          workerWake.noteUnverifiedSettled(agentId);
        }
        workerWake.noteDelivered(agentId);
        availability.clear(agentId, 'terminal');
        log('deliver', { outcome: 'unsubmitted', holdResolution: 'consumed', enters: rr.attempts });
      });
    } else if (r.outcome === 'unverified') {
      // t-896: no hook, no retry evidence either way (Codex, Kimi, or any provider we do
      // not verify) — the OLD behaviour treated this exactly like 'submitted' (fell into
      // the final `else` below) and typed the NEXT nudge straight on top of whatever this
      // one left behind if the Enter was actually absorbed. Hold it, synchronously, before
      // anything async can race a second write in, then poll for the generic "draft
      // consumed" evidence (submitVerify's floor for a provider with no hook) up to a
      // bounded timeout — never indefinitely: an unconditional hold would make a
      // no-verification provider's delivery never complete, worse than the bug this fixes.
      if (agentId) {
        workerWake.noteUnsubmitted(agentId);
        try { liveWebContents()?.send('pty:automation-draft', ptyId); } catch { /* window gone */ }
      }
      log('deliver-unsubmitted', { outcome: r.outcome, enters: r.enters });
      // t-2138: Codex/Kimi record the start of every turn; that record is the positive evidence
      // the screen floor cannot give (Codex echoes our text into its transcript after a real submit).
      const root = hive.root();
      // Jim's F3: both bridges register UserPromptSubmit and it does fire (lateVia:'hook' 33×
      // Codex, 75× Kimi) — taken as evidence HERE rather than by flipping shouldVerifySubmit,
      // which would route a missed hook into the forever-Enter retry (t-2021): it is too sparse
      // for that (33 hooks against ~700 Codex deliveries). Claude never reaches this branch.
      const engineEvidence = agentId && root && (provider === 'codex' || provider === 'kimi')
        ? () => workerWake.lastPromptSubmit(agentId) >= since || engineTurnStartedSince(provider, join(root, 'agents', agentId), since)
        : undefined;
      void awaitDraftConsumed(() => screenText(ptyManager.tail(ptyId)), text, {
        sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
        ...(engineEvidence ? { evidence: engineEvidence } : {}),
        // Jim's F2: the nudge's own id marker, never the constant 16-char tail every nudge shares.
        ...(provider !== 'claude' && marker ? { marker } : {})
      }).then(({ consumed, ms }) => {
        if (!agentId) return;
        workerWake.settleUnverifiedHold(agentId);
        if (consumed) {
          workerWake.noteUnverifiedSettled(agentId);
          // t-951: "the draft left the box" is not a confirmed delivery — an unpaid Kimi consumes
          // it and prints an error. Not confirmed: the card stays and the book stays unarmed.
          // t-2138: the engine RECORDING a new turn is stronger, but still only proves the prompt
          // was taken, not that the turn succeeded (that is engineHoldsNudge's job, next beat) —
          // so it is logged as its own evidence and the card logic is unchanged.
          resolveTerminalWedgeAsk(agentId, false);
          let engineConfirmed = false;
          try { engineConfirmed = !!engineEvidence && engineEvidence(); } catch { /* no evidence */ }
          workerWake.noteDelivered(agentId);
          availability.clear(agentId, 'terminal');
          log('deliver', { outcome: r.outcome, draftConsumed: true, draftConsumedMs: ms, ...(engineConfirmed ? { engineTurnStarted: true } : {}) });
        } else {
          // t-896: RELEASE, not silence: the queue still moves on (see above), but this is
          // never logged as a real success — holdResolution:'released' is the honest marker
          // phase A2 needs, and 3 unconfirmed releases IN A ROW for the same agent (never one)
          // raises the same "terminal stuck?" alert a genuine block already does.
          const { count, firstAt } = workerWake.noteUnverifiedReleased(agentId);
          log('deliver', { outcome: r.outcome, draftConsumed: false, draftConsumedMs: ms, holdResolution: 'released' });
          if (count >= 3) askAboutTerminalWedge(agentId, 'repeated unverified deliveries with no confirmation', firstAt);
        }
      });
    } else {
      // t-653: it took the text, so the screen is a prompt again: drop the back-off and the mark.
      // resolveTerminalWedgeAsk first: it reads workerWake.blockedState(agentId), which
      // noteDelivered (next) clears — checking after would always see "never blocked".
      if (agentId) { resolveTerminalWedgeAsk(agentId); workerWake.noteDelivered(agentId); availability.clear(agentId, 'terminal'); }
      log('deliver', { outcome: r.outcome, enters: r.enters });
    }
  }, (e: unknown) => {
    console.warn(`[worker-wake] write failed for ${ptyId}: ${e instanceof Error ? e.message : String(e)}`);
  });
}

/** t-653: record a refused delivery. The back-off (shared/deliveryBackoff.ts) slows and then stops
 *  the nudger; a wedge that outlives TERMINAL_BLOCKED_MARK_MS also marks the agent NOT ACCEPTING
 *  (t-620a's field, one layer lower: not "declines work" but "cannot receive it"), dated from the
 *  first refusal so the roster shows how long it has been wedged.
 *  t-951: not for an agent whose delivery the human paused — they already know, the roster says
 *  PAUSED instead, and no card is opened for it. */
function noteBlockedDelivery(agentId: string, reason: string | undefined): void {
  const st = workerWake.noteBlocked(agentId);
  if (control.isAutoDeliveryPaused(agentId)) return;
  // isWedged is the SAME predicate stuckAgent uses, so the roster, t-620a and UNSTICK's detector
  // cannot disagree about whether this agent is wedged (god's correction on t-653).
  if (isWedged(st, Date.now())) {
    availability.mark(agentId, 'terminal', reason ?? 'its terminal is not at a prompt', st.firstAt);
    askAboutTerminalWedge(agentId, reason ?? 'its terminal is not at a prompt', st.firstAt);
    captureAgentScreen(agentId, 'wedged'); // t-2160: same trigger covers a held unsubmitted delivery too
  }
}

/**
 * t-758 root cause #3 (confirmed: research/munder-difflin/t758-root-cause-ryan.md §3):
 * BlockedBackoff stops retrying and AvailabilityBook marks the agent NOT ACCEPTING once a wedge
 * outlives TERMINAL_BLOCKED_MARK_MS, but neither ever told a human — the whole delivery chain has
 * no ASK ME writer, so a wedged terminal was a dead end nobody heard about.
 *
 * t-951: ONE card per AGENT, not per episode. Keying by the episode's `firstAt` gave the human 158
 * cards for one cause (every app restart, compaction or unverified delivery started a new
 * episode). The book (wedgeAsk.ts) remembers which card speaks for the agent: a new episode bumps
 * that card's counter ("N times since …") and reopens it if it was closed, without a second
 * humanQA entry; only a CONFIRMED delivery since the card (resolveTerminalWedgeAsk) — or the human
 * resuming the agent — lets a later wedge open a new one. A paused agent gets nothing: the human
 * answered or dismissed this card, which is what paused it. Never types into the menu it is
 * reporting — it only ever writes what the app already refused to touch.
 */
function askAboutTerminalWedge(agentId: string, reason: string, firstAt: number): void {
  if (control.isAutoDeliveryPaused(agentId)) return;
  const name = hive.registry().agents[agentId]?.name ?? agentId;
  const plan = wedgeAsks.plan(agentId, firstAt, () => adoptableWedgeCard(agentId));
  if (plan.kind === 'same') return; // this episode is already on the card: no ledger write
  const text = wedgeCardText(name, agentId, reason, plan.entry);
  if (plan.kind === 'update' && hive.patchTask(plan.entry.cardId, { ...text, status: 'blocked' })) return;
  // A new card — or the book's card is gone from the ledger (god removed it): write it again under
  // the SAME id, so it is still one card.
  hive.addTask({
    id: plan.entry.cardId,
    ...text,
    status: 'blocked',
    dependsOn: [],
    priority: 2,
    createdAt: new Date().toISOString(),
    humanQA: [{
      q: `**${name}'s terminal looks stuck, and the app has stopped trying to type into it.**\n\n`
        + `- What it saw: \`${reason}\`\n`
        + `- Since: ${new Date(plan.entry.since).toISOString()}\n`
        + `- Open ${name}'s tab, resolve whatever is on screen (answer the prompt, close the dialog, or restart the agent).\n`
        + '- Answering or dismissing this pauses automatic delivery to it until you press "Resume" on the agent; '
        + 'if it happens again meanwhile, this same card counts it instead of a new one opening.',
      askedAt: new Date().toISOString()
    }]
  });
}

/** t-951: the cards written before the book existed. The first time the book meets an agent, the
 *  newest of its wedge cards whose question is still OPEN becomes the agent's card (and the others
 *  are counted on it), so the pile does not grow by one more. Read once per agent, at a wedge. */
function adoptableWedgeCard(agentId: string): AdoptableCard | null {
  const ledger = hive.tasksShared() as { tasks?: HiveTask[] };
  let count = 0;
  let since = Infinity;
  let newest: { id: string; at: number } | null = null;
  for (const t of Array.isArray(ledger?.tasks) ? ledger.tasks : []) {
    if (!t?.id?.startsWith(WEDGE_CARD_PREFIX) || wedgeCardAgent(t.id) !== agentId) continue;
    const at = Number(t.id.slice(t.id.lastIndexOf('-') + 1));
    count++;
    since = Math.min(since, at);
    // t-2006: the floor's one open-ask rule (shared/humanQA), instead of a
    // fourth hand-rolled copy. Two things this fixes here: an entry with no `q`
    // at all used to count as an open question, and a card that reached `done`
    // used to keep its ask open for ever (god's decision: done closes them).
    // The `blocked` filter stays — the wedge pile is only ever about blocked
    // cards — and it is kept OUTSIDE hasOpenAsk so the two rules stay legible.
    const open = t.status === 'blocked' && hasOpenAsk(t);
    if (open && (!newest || at > newest.at)) newest = { id: t.id, at };
  }
  return newest ? { cardId: newest.id, count, since } : null;
}

/** The other half of askAboutTerminalWedge: once delivery succeeds again for this agent, resolve
 *  any wedge card still open for it — "preserve queued work, clear/resolve it when delivery
 *  readiness returns" (t-758). Idempotent: nothing open is a silent no-op.
 *
 *  t-951: only a CONFIRMED delivery counts (`confirmed`: a verified submit, or a hook that settled
 *  a late one). "The draft left the box" is what an unpaid Kimi does while printing an error, and
 *  treating it as recovery is how one cause became 158 cards. A confirmed one re-arms the book
 *  (the next wedge is a new story, with its own card) and closes the book's card.
 *
 *  t-802 N2 (Jim's review): this ran on EVERY successful delivery — `hive.tasks()` is a fresh
 *  parse of the whole ledger (2.4 MB), ~2,947/day on main's own line alone (once every ~30s).
 *  Almost every call has no episode to resolve at all, so: (1) skip entirely when
 *  `workerWake.blockedState(agentId)` is null — an agent never blocked cannot have an open wedge
 *  card, no parse needed. MUST be checked here, before the caller's `noteDelivered` clears that
 *  same state (the caller now calls this FIRST for exactly that reason). (2) When a state DOES
 *  exist, scan `tasksShared()` (t-514's ledger, cached per tasks.json CHANGE, not per call) rather
 *  than the fresh-parse `tasks()` — only `patchTask` (necessarily a fresh write) touches the
 *  always-current ledger, and only when a matching blocked card is actually found. The book's
 *  re-arm is in memory, so it adds no parse to the common case either. */
function resolveTerminalWedgeAsk(agentId: string, confirmed = true): void {
  if (!confirmed) return;
  const rearmed = wedgeAsks.rearm(agentId);
  // After a restart the back-off is empty but the book is not: its card is still closed here.
  if (!rearmed && !workerWake.blockedState(agentId)) return;
  const ledger = hive.tasksShared() as { tasks?: HiveTask[] };
  const prefix = `ask-terminal-wedge-${agentId}-`;
  for (const t of Array.isArray(ledger?.tasks) ? ledger.tasks : []) {
    if ((t?.id === rearmed || (t?.id?.startsWith(prefix) && wedgeCardAgent(t.id) === agentId)) && t.status === 'blocked') hive.patchTask(t.id, { status: 'done' });
  }
}

/** t-951: the book behind askAboutTerminalWedge. Local state (like askme-notified.json): which card
 *  speaks for each agent and whether it is re-armed; ids and timestamps only. */
const wedgeAsks = new WedgeAskBook({
  load: () => {
    try { return JSON.parse(readFileSync(join(app.getPath('userData'), 'terminal-wedge-asks.json'), 'utf8')) as unknown; }
    catch { return null; }
  },
  save: (state) => writeFileSync(join(app.getPath('userData'), 'terminal-wedge-asks.json'), JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
});

function sanitizePauseInfo(raw: unknown): Record<string, DeliveryPauseInfo> {
  const out: Record<string, DeliveryPauseInfo> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const r = v as { reason?: unknown; since?: unknown } | null;
    if (r && isDeliveryPauseReason(r.reason) && typeof r.since === 'number' && Number.isFinite(r.since)) {
      out[id] = { reason: r.reason, since: r.since };
    }
  }
  return out;
}

/** t-951: after a restart, the pauses come back with their reason and start (the flags themselves
 *  were just restored by replaceAutoDeliveryPauses), and the roster reads PAUSED again. */
function restoreDeliveryPauseInfo(): void {
  const cfg = readConfig();
  const info = sanitizePauseInfo(cfg.autoDeliveryPauseInfo);
  for (const id of cfg.autoDeliveryPausedAgents ?? []) {
    const i = Object.hasOwn(info, id) ? info[id] : undefined;
    if (i) control.pauseAutoDelivery(id, true, i);
    availability.mark(id, 'paused', DELIVERY_PAUSE_TEXT[i?.reason ?? 'human'], i?.since ?? Date.now());
  }
}

/**
 * t-951 (2)/(3): pause or resume automatic delivery to ONE agent, with its reason and start. The
 * watchdog (WorkerWakeWatchdog.screenReady) and the renderer queue already honour the flag; this
 * adds what the human sees: the roster's PAUSED (availability source 'paused', which outranks the
 * 'terminal' mark it replaces) and the agent strip's reason and date. Persisted like the flag.
 * Resuming is the explicit reactivation: the back-off is dropped so the watchdog tries again, and
 * the book is re-armed, so if the screen is still refusing the human gets ONE fresh card.
 */
function setDeliveryPause(agentId: string, on: boolean, reason: DeliveryPauseReason): void {
  const cfg = readConfig();
  const list = new Set(cfg.autoDeliveryPausedAgents ?? []);
  const info = sanitizePauseInfo(cfg.autoDeliveryPauseInfo);
  if (on) {
    // Already paused: keep the original reason and start — the second answer is not a new pause.
    const keep = list.has(agentId) && Object.hasOwn(info, agentId) ? info[agentId] : { reason, since: Date.now() };
    list.add(agentId);
    info[agentId] = keep;
    control.pauseAutoDelivery(agentId, true, keep);
    availability.clear(agentId, 'terminal');
    availability.mark(agentId, 'paused', DELIVERY_PAUSE_TEXT[keep.reason], keep.since);
  } else {
    list.delete(agentId);
    delete info[agentId];
    control.pauseAutoDelivery(agentId, false);
    availability.clear(agentId, 'paused');
    workerWake.noteDelivered(agentId);
    wedgeAsks.rearm(agentId);
    // The renderer's queue keeps its own back-off: tell it, so a head it gave up on is retried too.
    try { liveWebContents()?.send('control:deliveryResumed', agentId); } catch { /* window gone */ }
  }
  writeConfig({ autoDeliveryPausedAgents: Array.from(list).sort(), autoDeliveryPauseInfo: info });
  try { hive.appendLog({ kind: 'delivery-pause', agentId, paused: on, reason: on ? info[agentId].reason : reason }); } catch { /* hive off */ }
}

/** Main-process inbox-wake beat (issue #151, fix A): the renderer's idle nudge
 *  (useHive.ts) is the only path that wakes a worker parked on an undrained
 *  inbox — and it lives on a setInterval in the renderer, which a throttled or
 *  occluded window stops honoring. This beat is the renderer-INDEPENDENT fallback:
 *  it gathers live-worker facts (PTY quiescence, inbox depth, control flags) and
 *  lets WorkerWakeWatchdog.decide apply the exact renderer guards (idle-only,
 *  post-boot-grace, not paused/halted, no pending HITL, cooldown), then types the
 *  same nudge the renderer would have. God is never a candidate (its heartbeat
 *  path already re-engages it). */
/**
 * t-797: answer the machine that asked.
 *
 * Follows the mould the floor already has for "a card reached done, tell someone" —
 * pollSlackDoneTasks and pollWebhookDoneTasks — rather than inventing a third shape: read the
 * ledger, filter by an origin marker on the card, and keep a persisted mark-on-success set so a
 * restart cannot send a second answer for one piece of work.
 *
 * Two passes, because they answer different questions:
 *  - a card in `doing` with an assignee starts the spend window (see remoteTaskMeter for why the
 *    window cannot start at card creation);
 *  - a card in `done` gets the response.
 */
/** R4: the identity fields an acceptance record carries, as the poller needs them. */
interface RemoteTaskFactsLike { workflowId?: string; projectId?: string; baseCommit?: string }

/** Ryan H2: one poll at a time. Two overlapping 20s ticks were each free to build and send their
 *  own answer for the same card, which is how "duplicate" became "two DIFFERENT answers". */
let remoteResponsePolling = false;

async function pollRemoteTaskResponses(): Promise<void> {
  const link = teamLink, meter = teamTaskMeter, delivery = teamDelivery;
  if (!link || !meter || !delivery || !hive.enabled()) return;
  if (remoteResponsePolling) return;
  remoteResponsePolling = true;
  try { await pollRemoteTaskResponsesOnce(link, meter, delivery); }
  finally { remoteResponsePolling = false; }
}

/**
 * t-803: everything the artifact step needs, assembled where the app's collaborators live.
 *
 * It is built HERE rather than inside the poller so the poller gains exactly ONE new free name
 * (`sendCandidateArtifact`). t-797's production harness evaluates the poller's source with a fixed
 * injection list, so every extra free variable breaks it with `X is not defined` — the t-778 shape
 * met head on, and the reason this is a deps builder instead of a dozen inlined lines.
 */
function remoteArtifactDeps(
  peer: { pubkey: string; fingerprint: string },
  address: { host: string; port: number },
  selfTeamId: string,
  destinationTeam: string,
  project: string,
  correlationId: string,
  delivery: { nextSequence: () => number }
): Parameters<typeof sendCandidateArtifact>[0] {
  return {
    git: realGit,
    bundlePath: () => join(app.getPath('userData'), `t803-out-${randomTeamMessageId()}.bundle`),
    readBundle: (p) => readFileSync(p),
    removeBundle: (p) => rmSync(p, { force: true }),
    registeredRepos: () => readConfig().registeredRepos ?? [],
    resolveRepo: (projectId, repos) => resolveProjectRepo({ git: realGit }, projectId, repos),
    maxBytes: MAX_TRANSFER_BYTES,
    log: (event) => hive.appendLog(event as never),
    send: ({ bytes, file, transferId }) => sendOutboundArtifact({
      host: address.host, port: address.port, peerPublicKey: peer.pubkey,
      privateKeyPem: loadOrCreateTeamKey(app.getPath('userData')).privateKeyPem,
      originTeam: selfTeamId, destinationTeam, contentType: 'bundle',
      project, correlationId, transferId, files: [file], bytes,
      fileAllowed: (entry) => entry === file,
      liveGates: () => {
        // Consent and STOP are LIVE operator state, re-read here rather than snapshotted: the send
        // is an async boundary and the operator may have revoked in the middle of it.
        const live = readConfig().teams, livePeer = teamLink?.listPeers()[destinationTeam];
        const identityCurrent = !!livePeer && livePeer.fingerprint === peer.fingerprint;
        return { artifactTransfer: identityCurrent && live?.peerComm === true && live.artifactTransfer === true,
          codeTransfer: identityCurrent && live?.codeTransfer === true,
          codeConsent: identityCurrent && livePeer?.codeTransferConsent === true,
          emergencyStop: !identityCurrent || live?.emergencyStop === true };
      },
      nextSequence: () => delivery.nextSequence(), signal: teamLinkAbort?.signal
    })
  };
}

async function pollRemoteTaskResponsesOnce(
  link: NonNullable<typeof teamLink>, meter: NonNullable<typeof teamTaskMeter>,
  delivery: NonNullable<typeof teamDelivery>
): Promise<void> {
  const cfg = readConfig().teams;
  if (cfg?.enabled !== true) return;

  let tasks: HiveTask[];
  try {
    const ledger = hive.tasks() as { tasks?: HiveTask[] };
    tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
  } catch { return; } // unreadable ledger → skip this tick, same as the other pollers

  const self = link.ensureSelf();
  // R4 (Ryan b): a meter whose stored history did not load is NOT a machine that has answered
  // nobody — it is a machine that cannot tell. Re-answering work already ACKed on the strength of
  // an empty list read out of a corrupt file is the same "absence of evidence as evidence" this
  // whole card has been removing.
  if (!meter.healthy()) {
    hive.appendLog({ kind: 'team-task-answer-held', reason: 'the response history could not be read; not resending anything until it is repaired' });
    return;
  }
  for (const task of tasks) {
    const origin = task.teamTask;
    if (!origin?.correlationId) continue; // not a remote card — nobody else's business

    // R4S-2 (Jim): the card still chose WHICH correlation it answered. The acceptance record is
    // looked up by the card's own marker, so ANY local card carrying team Y's marker — set to
    // done — hijacked Y's report. Closing "the card may not say we accepted something" and "the
    // card may not say whose work it was" still left "the card may not pick which work it IS".
    //
    // The card id is derived from the correlation at creation, so it is the one part of the card
    // that cannot be re-pointed without becoming a different card.
    if (task.id !== remoteTaskCardId(origin.correlationId)) {
      hive.appendLog({ kind: 'team-task-answer-refused', team_id: origin.originTeam,
        correlation_id: origin.correlationId, card_id: task.id,
        reason: 'this card is not the card that correlation created' });
      continue;
    }

    // Pass 1: work has started. The earliest moment we can name an agent AND say this card is
    // being worked, which is what makes the later delta about this card rather than the wait.
    if (task.status === 'doing' && task.assignee) {
      // Ryan R2 (3): A -> B -> A ends where it started, so comparing the baseline agent to the
      // FINAL assignee passes while B's work happened inside the window and never entered A's
      // counter — a number that is measured, plausible and short. Drift is noticed as it happens
      // and is sticky: a window that has drifted can never become measurable again.
      const existing = meter.baseline(origin.correlationId);
      if (existing && existing.agentId !== task.assignee) meter.noteAssigneeDrift(origin.correlationId);
      const sample = usageProvider.getAgentUsage(task.assignee);
      meter.noteStarted(origin.correlationId, {
        agentId: task.assignee,
        tokens: sample ? usageTokens(sample) : null,
        // A provider with no price table reports usd 0 meaning UNKNOWN (t-797 costBasis). Keep
        // that as null so the delta can say 'unmeasured' instead of claiming a free card.
        usd: sample && sample.costBasis !== 'none' ? sample.usd : null,
        startedAt: Date.now()
      });
      continue;
    }

    if (task.status !== 'done' || meter.hasResponded(origin.correlationId)) continue;

    // Ryan H1 (SECURITY). The first version passed `acceptedThisCorrelation: true` as a literal,
    // reasoning that the card only exists because the gate accepted. That reasoning is about the
    // WRITER and ignores every other writer: tasks.json is edited by agents through the ordinary
    // ledger tool, so a FABRICATED marker on any card made this machine sign and send a
    // task_response for a request it never received. Authority comes from the main-owned record.
    // After t-776 R3 the authoritative record of what this machine accepted is `teamAccepted` —
    // written where the inbound gate admits the request, carrying a digest of the accepted bytes.
    // t-797 kept its own copy in the meter; two records of one fact is one more thing that can
    // disagree, and the record that decides authority should be the one the gate writes.
    const accepted = teamAccepted?.get(origin.correlationId) ?? null;
    if (!accepted) continue;
    // Work whose card was never materialized is not finished work, whatever the ledger says.
    if (!accepted.materialized) continue;

    // R4 (Ryan a): the response's IDENTITY comes from the durable acceptance record, never from
    // the card. `teamTask` is an ordinary card field that any agent can edit through the ledger
    // tool, and the workflow inside it was being SIGNED — so an edited card made this machine put
    // its signature on a workflow it had never accepted, and the requester's settlement then
    // failed against a workflow it had never heard of. The card is allowed to say what happened
    // (its result); it is not allowed to say WHOSE work it was.
    const truth = accepted.facts as RemoteTaskFactsLike | undefined;
    if (!truth?.workflowId || !truth.projectId) {
      hive.appendLog({ kind: 'team-task-answer-refused', team_id: accepted.originTeam,
        correlation_id: origin.correlationId, reason: 'the acceptance record carries no usable identity' });
      continue;
    }
    const identity = { correlationId: origin.correlationId, originTeam: accepted.originTeam,
      workflowId: truth.workflowId, projectId: truth.projectId, baseCommit: truth.baseCommit ?? '' };
    // …and the card must not be able to redirect an answer we owe to someone else.
    if (accepted.originTeam !== origin.originTeam) {
      hive.appendLog({ kind: 'team-task-answer-refused', team_id: origin.originTeam,
        correlation_id: origin.correlationId, reason: 'card names a different origin than the accepted request' });
      continue;
    }

    if (!taskResponseAllowed({ layerCurrent: teamLink === link, emergencyStop: cfg?.emergencyStop === true,
      peerComm: cfg?.peerComm === true, acceptedThisCorrelation: true })) continue;

    const peer = link.listPeers()[accepted.originTeam];
    const address = peer?.addresses?.[0];
    if (!peer || !address) continue; // unpaired or unreachable — retry next tick, never drop the mark

    // Ryan H2 / R2 (2): build the answer ONCE, SIGN it, and put the signed envelope on disk
    // BEFORE anything goes out. Two rules the R2 version broke:
    //   - nothing is sent that is not stored. It sent first and saved after, so a failed save left
    //     a response the peer had seen and this machine had no memory of.
    //   - a retry sends the STORED BYTES, not a reconstruction. Re-minting meant a new message id,
    //     sequence and signature every time: the peer received a different document each retry,
    //     and nothing downstream could tell they were one answer.
    let envelope = meter.pending(origin.correlationId) as TeamEnvelope | null;
    if (!envelope) {
      const baseline = meter.baseline(origin.correlationId);
      const sameAgent = !!baseline && !baseline.drifted
        && !!task.assignee && baseline.agentId === task.assignee;
      const after = sameAgent ? usageProvider.getAgentUsage(baseline!.agentId) : null;
      const measured = spendBetween(
        sameAgent ? baseline : null,
        after ? { tokens: usageTokens(after), usd: after.costBasis !== 'none' ? after.usd : null } : null,
        baseline ? Date.now() - baseline.startedAt : 0
      );
      // Ryan H4: an unmeasured window must not settle the reservation at zero, which would hand
      // back the entire ceiling as if the work had been free.
      const payload = buildRemoteTaskResponse(task as never, settlementSpend(measured, accepted.ceiling));
      if (!payload) continue;

      // t-803: send what this card actually COMMITTED, and reference it in the same signed
      // response. Before this, `artifacts: []` meant a remote code task returned prose and C11 —
      // fully wired on A — had nothing to converge.
      //
      // It happens HERE, before the envelope is signed and stored, because the response must
      // carry the transfer's id and digest: a claim minted after signing could not be inside the
      // signature. Ryan H2's rule still holds — nothing is sent that is not stored — and it is why
      // the transfer id is DERIVED FROM THE CORRELATION rather than random: if the response fails
      // to persist, the next tick re-sends the same transfer, and C6's receiver acks an id it
      // already holds instead of taking a second copy of the same bytes.
      // t-803 B1 (first-pass): the repo and base come from `identity` — the DURABLE acceptance
      // record — and never from `task.teamTask`, which is a card field any agent on this floor can
      // edit through the ledger tool (the R4 note above says exactly that about this same object).
      // With the card in charge, re-pointing `teamTask.projectId` at another REGISTERED repo made
      // B bundle that repo's history and send it to the peer; A's join refused it, but the bytes
      // had already left. Same rule as the signed identity beside it: authority from the durable
      // record, never from the card.
      const convergence = await sendCandidateArtifact(
        remoteArtifactDeps(peer, address, self.team_id, accepted.originTeam,
          identity.projectId, identity.correlationId, delivery), identity);
      // The convergence block rides on the payload without changing t-797's type: the C11 receive
      // path already reads `envelope.payload.convergence` (see the `joinConvergence` call in
      // `onEnvelope`), and the envelope payload is the open record the wire carries.
      // `verification` gains what C11 requires and keeps what t-797 put there.
      const answered: RemoteTaskResponsePayload = convergence
        ? { ...payload, convergence, verification: convergenceVerification(payload.verification,
            [`bundle:${convergence.artifacts[0].transfer_digest.slice(0, 12)}`]) } as RemoteTaskResponsePayload
        : payload;
      try {
        const unsigned = unsignedTaskResponse({ origin: identity, selfTeamId: self.team_id, payload: answered,
          messageId: randomTeamMessageId(), seq: delivery.nextSequence(), now: Date.now(),
          features: [...teamEnvelopeFeatures] });
        envelope = signTeamEnvelope(unsigned as never, loadOrCreateTeamKey(app.getPath('userData')).privateKeyPem, teamEnvelopeFeatures);
      } catch (e) {
        hive.appendLog({ kind: 'team-task-answer-failed', team_id: origin.originTeam,
          correlation_id: origin.correlationId, error: e instanceof Error ? e.message : String(e) });
        continue;
      }
      if (!meter.rememberPending(origin.correlationId, envelope)) {
        // Not on disk, so it does not go out. Next tick tries again from the top.
        hive.appendLog({ kind: 'team-task-answer-unsaved', team_id: origin.originTeam,
          correlation_id: origin.correlationId, reason: 'the signed response could not be persisted, so it was not sent' });
        continue;
      }
    }

    try {
      const reply = await requestEnvelope(address.host, address.port, envelope, peer.pubkey, teamLinkAbort?.signal);
      if (reply.kind === 'ack') {
        // Mark ONLY on a confirmed ack, and only if the mark itself persisted: an unacked — or
        // unrecorded — send would strand the requester's reservation permanently.
        if (meter.noteResponded(origin.correlationId)) {
          hive.appendLog({ kind: 'team-task-answered', team_id: origin.originTeam,
            correlation_id: origin.correlationId,
            spend_basis: (envelope.payload as { verification?: { spend_basis?: string } }).verification?.spend_basis ?? 'unmeasured' });
        } else {
          // The peer has the answer but we could not record that. The stored bytes stay pending, so
          // the next tick resends the SAME document rather than minting a second one.
          hive.appendLog({ kind: 'team-task-answer-unrecorded', team_id: origin.originTeam,
            correlation_id: origin.correlationId, reason: 'delivery could not be recorded; the same bytes will be resent' });
        }
      } else {
        // t-799 widened this reply union: a peer may now answer `artifact_request`, which carries
        // no `reason`. Narrow rather than reach for a field that is not there — and say which reply
        // actually arrived, because "bounced" for an artifact_request would be a false report of
        // what the peer did.
        hive.appendLog({ kind: 'team-task-answer-bounced', team_id: origin.originTeam,
          correlation_id: origin.correlationId,
          reason: reply.kind === 'bounce' ? (reply.reason ?? 'bounced') : `unexpected reply to a task answer: ${reply.kind}` });
      }
    } catch (e) {
      hive.appendLog({ kind: 'team-task-answer-failed', team_id: origin.originTeam,
        correlation_id: origin.correlationId, error: e instanceof Error ? e.message : String(e) });
    }
  }
}

/**
 * t-792 (D1): how long ago this agent was last seen doing ANYTHING, in seconds.
 *
 * `u` is the usage sample, and it is Claude-Code-only: OTel export, or the
 * `~/.claude/projects` transcript. A Codex worker has neither, so `u` is always
 * undefined for one and the row read "no activity yet" while it was mid-turn.
 *
 * The fallback is the hook bridge, which every provider here has: a hook arriving is
 * proof the agent was alive at that moment. It is NOT a usage sample and never fills in
 * tokens or cost — it answers only the activity question, which is the one that made god
 * unable to tell a working Codex worker from a starved one.
 *
 * Still null when neither source has anything: "I do not know" stays distinguishable from
 * "active 0 seconds ago".
 */
function lastActiveSecAgo(usageTs: number | undefined, agentId: string, now: number): number | null {
  return activitySecAgo(usageTs, hookServer.lastHook(agentId), now);
}

/** t-2160 (on demand): god drops `hive/agents/<id>/screen.request` to ask for that agent's
 *  screen right now — answered within SCREEN_REQUEST_POLL_MS (well inside the "~2s" ask),
 *  rate-limited the same as every other trigger (captureAgentScreen's own on-demand gate). */
const SCREEN_REQUEST_POLL_MS = 1_500;
function runScreenRequestBeat(): void {
  if (!hive.enabled()) return;
  const hiveRoot = hive.root();
  if (!hiveRoot) return;
  const reg = hive.registry();
  for (const id of Object.keys(reg.agents)) {
    const reqPath = join(hiveRoot, 'agents', id, 'screen.request');
    if (!existsSync(reqPath)) continue;
    try { unlinkSync(reqPath); } catch { /* best-effort; a capture still runs below */ }
    captureAgentScreen(id, 'on-demand');
  }
}

function runWorkerWakeBeat(): void {
  if (!hive.enabled()) return;
  const reg = hive.registry();
  if (!reg?.agents || !reg.godId) return;
  const now = Date.now();
  // t-792 (B): who is holding an open card. Read ONCE per beat — tasks() hits the
  // ledger on disk, and doing it per agent would re-read it for every worker on the
  // floor every few seconds for a fact that cannot change between two of them.
  // t-2159 F10b: tasksShared(), not tasks() -- this read is read-only (no writeTasks
  // follows it), so it can use the mtime-cached reader tasksShared() already provides
  // for exactly this kind of caller, instead of a full fresh parse of a 377 KB ledger
  // on every 15 s wake beat regardless of whether the file actually changed.
  const assignedDoing = new Set<string>();
  try {
    const ledger = hive.tasksShared() as { tasks?: Array<{ status?: string; assignee?: string }> };
    for (const task of ledger?.tasks ?? []) {
      if (task?.status === 'doing' && task.assignee) assignedDoing.add(task.assignee);
    }
  } catch { /* no ledger, or unreadable: nobody is assigned, and the mail path is unaffected */ }
  const facts: WorkerWakeFacts[] = [];
  for (const [agentId, a] of Object.entries(reg.agents)) {
    if (agentId === reg.godId || a?.archived) continue;
    const ptyId = ptyForAgent(agentId);
    if (!ptyId) continue;
    const snap = control.snapshot(agentId);
    const inbox = hive.inbox(agentId);
    facts.push({
      agentId,
      isGod: agentId === reg.godId,
      ptyId,
      lastOutputAt: ptyManager.lastOutputAt(ptyId) ?? 0,
      inboxCount: inbox.length,
      // t-2138: the pending set's identity feeds the repeat count (observability) and, for
      // Codex/Kimi, the back-off too (same ids ⇒ longer wait).
      // t-2159 F1c: inboxKey is now tracked for EVERY provider, including Claude, so the same
      // 'inbox-holding' signal surfaces a stuck Claude session too (Jim P3: an id-less message
      // is keyed on what identifies it, so it still counts). backoffOnRepeat stays Codex/Kimi
      // only — the human's rule that the Claude connector's nudge PACING does not change: a
      // Claude worker keeps the exact 60 s cadence it has today regardless of repeats.
      inboxKey: inbox.map((m) => m.id || `${m.from ?? ''}@${m.created_at ?? ''}:${m.subject ?? ''}`).sort().join('|'),
      backoffOnRepeat: inferAgentProvider(undefined, a?.provider) !== 'claude',
      assignedDoing: assignedDoing.has(agentId),
      autoDeliveryPaused: snap.autoDeliveryPaused,
      paused: snap.paused,
      halted: snap.halted,
      // t-2159 F1a: same book runBreakerBeat already marks (index.ts:~1718-1719) and the
      // fleet snapshot already reads (line ~1867) -- the wake beat just never asked it.
      // t-2160a: OR the screen-classified reason -- the human's extension: pacing for EVERY
      // provider, Claude included, driven by what the screen says, not only the breaker ladder
      // (which Codex/Kimi have no equivalent of at all).
      notAcceptingWork: (() => {
        const u = resolveAvailability(availability.marksFor(agentId), !!a?.onHold);
        return (!!u && (u.source === 'breaker' || u.source === 'budget')) || screenCapture.isBlocked(agentId, now);
      })()
    });
  }
  for (const agentId of workerWake.decide(facts, now)) {
    const ptyId = ptyForAgent(agentId);
    if (!ptyId) continue;
    // Re-read at delivery time, not from the facts snapshot: the agent may have
    // drained the mail during the beat, and a nudge naming ids it already filed
    // is the exact staleness #187 exists to stop.
    const ids = hive.inbox(agentId).map((m) => m.id).filter(Boolean);
    if (!ids.length) { console.log(`[worker-wake] ${agentId} drained before delivery, skipping`); continue; }
    if (engineHoldsNudge(agentId, reg.agents[agentId]?.provider, now)) continue;
    // t-2138 (Jim's F5): ONE signal when an agent keeps the same mail through repeated nudges
    // (andy held one id through ~5,000). The back-off has slowed it to ~30 min by the 6th repeat;
    // logged once per pending set (the count only passes 6 once before new mail resets it).
    if (workerWake.repeatNudges(agentId) === WORKER_WAKE_HOLDING_REPEATS) {
      try { hive.appendLog({ kind: 'inbox-holding', agentId, ids, repeats: WORKER_WAKE_HOLDING_REPEATS }); } catch { /* never blocks */ }
    }
    console.log(`[worker-wake] nudging ${agentId} on ${ptyId} (${ids.length} pending)`);
    nudgeWorker(ptyId, reg.agents[agentId]?.provider, ids, agentId);
  }
  // t-792 (B): the second reason — an open card and a quiet terminal. Disjoint from the
  // mail pass by construction (decideAssigned requires an empty inbox), so a worker is
  // never typed into twice in one beat.
  for (const agentId of workerWake.decideAssigned(facts, now)) {
    const ptyId = ptyForAgent(agentId);
    if (!ptyId) continue;
    // Re-read at delivery time, same rule as the mail pass and for the mirrored reason:
    // if mail landed during the beat, the mail nudge is the better one and the next beat
    // will send it. Never send "continue your card" to a worker that now has unread mail.
    if (hive.inbox(agentId).length > 0) { console.log(`[worker-wake] ${agentId} got mail during the beat, leaving it to the mail pass`); continue; }
    if (engineHoldsNudge(agentId, reg.agents[agentId]?.provider, now)) continue;
    console.log(`[worker-wake] nudging ${agentId} on ${ptyId} (holds a card in doing)`);
    nudgeWorker(ptyId, reg.agents[agentId]?.provider, [], agentId, WORKER_WAKE_ASSIGNED_NUDGE);
  }
}

/** t-2004: how often the archiver looks. Six hours, not six minutes: the policy
 *  is measured in DAYS, so a tighter cadence cannot archive anything a later one
 *  would miss — it would only re-walk a 2 MB ledger for nothing. A run that
 *  archives nothing writes no file and makes no commit, so the cost of a tick on
 *  a settled floor is one parse (and on the first tick after a restart, the parse
 *  the renderer's poll was about to do anyway). */
const TASK_ARCHIVE_BEAT_MS = 6 * 60 * 60_000;
let taskArchiveTimer: ReturnType<typeof setInterval> | null = null;

/** One archiving pass, honouring the config. Never throws: this runs on a timer
 *  beside the fleet snapshot and the breaker beat, and a maintenance chore must
 *  not be able to take an always-on beat down with it. */
function runTaskArchiveBeat(): void {
  try {
    const c = readConfig();
    if (c.taskArchiveEnabled === false) return;
    if (!hive.enabled()) return;
    const r = hive.archiveDoneTasks({ days: c.taskArchiveDays });
    if (r.archived > 0) {
      console.log(`[task-archive] moved ${r.archived} done card(s) to ${TASK_ARCHIVE_FILE}; ${r.remaining} left on the board`);
    }
  } catch (e) {
    console.error('[task-archive]', e);
  }
}

/** (Re)arm the always-on beats (decoupled from the optional heartbeat): the live
 *  fleet snapshot Michael reads (~8s) + the breaker/cost-ledger beat (~30s).
 *  Guarded (clear-then-set) so a re-bootstrap (changeHome recovery) OR a
 *  powerMonitor resume can't stack duplicate timers — these are setInterval
 *  handles that freeze during true system sleep and must be re-armed on wake. */
function armAlwaysOnBeats(): void {
  if (fleetTimer) clearInterval(fleetTimer);
  runNamedBeat('fleetSnapshot', writeFleetSnapshot);
  fleetTimer = setInterval(() => runNamedBeat('fleetSnapshot', writeFleetSnapshot), 8_000);
  if (breakerBeatTimer) clearInterval(breakerBeatTimer);
  breakerBeatTimer = setInterval(() => { try { runNamedBeat('breakerBeat', () => timedIpc('runBreakerBeat', () => runBreakerBeat(300_000))); } catch (e) { console.error('[breaker beat]', e); } }, 30_000);
  // t-776 R3: pay any card debts from a failed ledger write, now and on a cadence. Guarded
  // clear-then-set like its neighbours so a re-bootstrap cannot stack a second one.
  if (teamOwedCardsTimer) clearInterval(teamOwedCardsTimer);
  try { runNamedBeat('owedCards', payOwedCards); } catch (e) { console.error('[owed cards]', e); }
  teamOwedCardsTimer = setInterval(() => { try { runNamedBeat('owedCards', payOwedCards); } catch (e) { console.error('[owed cards]', e); } }, 30_000);
  // t-797: answer the machines that asked. Guarded clear-then-set like its neighbours, so a
  // re-bootstrap or a powerMonitor resume cannot stack a second one and double-send.
  if (remoteResponseTimer) clearInterval(remoteResponseTimer);
  remoteResponseTimer = setInterval(() => { void pollRemoteTaskResponses().catch((e) => console.error('[remote-task response]', e)); }, 20_000);
  if (workerWakeTimer) clearInterval(workerWakeTimer);
  workerWakeTimer = setInterval(() => { try { runNamedBeat('workerWake', runWorkerWakeBeat); } catch (e) { console.error('[worker-wake beat]', e); } }, WORKER_WAKE_POLL_MS);
  runNamedBeat('workerWake', runWorkerWakeBeat); // catch-up on arm — power-resume re-arms and drains the backlog
  // t-2004: card archiving. Guarded clear-then-set like its neighbours, and run
  // ON ARM so a floor that was left big overnight is trimmed at startup rather
  // than six hours into the session.
  if (taskArchiveTimer) clearInterval(taskArchiveTimer);
  runNamedBeat('taskArchive', runTaskArchiveBeat);
  taskArchiveTimer = setInterval(() => runNamedBeat('taskArchive', runTaskArchiveBeat), TASK_ARCHIVE_BEAT_MS);
  // t-2160: god's on-demand screen.request, answered within ~2s.
  if (screenRequestTimer) clearInterval(screenRequestTimer);
  screenRequestTimer = setInterval(() => runNamedBeat('screenRequest', runScreenRequestBeat), SCREEN_REQUEST_POLL_MS);
}

/** When we last observed the machine suspend OR lock, and which one — so a resume can report
 *  how long we were out, AND (Jim, PR #7) tell a real sleep from a mere screen lock: a laptop
 *  that sat locked for 20 minutes never froze a single timer, so reporting it to god as "the
 *  machine slept" would be a false alarm. Cleared the instant a resume/unlock-screen reads
 *  it, so the SECOND of a resume+unlock-screen pair fired for the SAME episode (waking a
 *  laptop unlocks its screen too) reads null, logs awayMs:null, and sends nothing — not a
 *  duplicate notification for one sleep. */
let lastAway: { at: number; kind: 'suspend' | 'lock-screen' } | null = null;
/** Single pending post-resume PTY health check, so overlapping resume+unlock
 *  events collapse to ONE check (the latest) instead of stacking. */
let resumeHealthTimer: NodeJS.Timeout | null = null;

/** After the machine wakes, probe each live PTY for liveness and surface any that
 *  didn't survive. macOS can wedge a child `claude` process/socket across a long
 *  sleep while node-pty still holds the fd (its exit event never fired) — so a
 *  dead PTY can linger in our list. `process.kill(pid, 0)` is a pure existence
 *  probe (signal 0 never touches the process); ESRCH means the process is gone.
 *  We only LOG + NOTIFY here (no auto-kill/respawn — true revive is renderer-owned
 *  via pty:spawn) and emit `power:resume` as the integration point for the
 *  follow-on renderer auto-revive card. */
function healthCheckPtys(reason: string, awayMs: number | null): void {
  const ptys = ptyManager.list();
  const dead: string[] = [];
  for (const p of ptys) {
    if (typeof p.pid === 'number' && p.pid > 0) {
      try { process.kill(p.pid, 0); }   // liveness probe only — never kills
      catch { dead.push(p.id); }        // ESRCH: process gone but PTY still registered
    }
  }
  const away = awayMs != null ? ` (away ~${Math.round(awayMs / 1000)}s)` : '';
  if (dead.length) {
    console.warn(`[power] ${reason}${away}: ${dead.length}/${ptys.length} PTY(s) look wedged (process gone):`, dead.join(', '));
    breakerToast(mainT('mainUi.restartTitle'), dead.length === 1 ? mainT('mainUi.restartBodyOne') : mainT('mainUi.restartBodyMany', { n: dead.length }));
  } else {
    console.log(`[power] ${reason}${away}: ${ptys.length} PTY(s) healthy`);
  }
  // Single integration point for the (separate) renderer auto-revive card: it can
  // listen for 'power:resume' and respawn the `dead` PTYs with --resume.
  try { liveWebContents()?.send('power:resume', { reason, awayMs, dead, total: ptys.length }); } catch { /* window gone */ }
}

/** Re-arm everything that runs on a frozen libuv timer after the machine slept,
 *  and surface any PTY that didn't survive. macOS pauses setTimeout/setInterval
 *  during true system sleep (the monotonic clock halts) — on wake they resume
 *  where they paused, shifted by the whole sleep, so missions due during sleep
 *  never fired and never replay. We rebuild the scheduler (syncMissions reuses its
 *  remaining=max(0,…) semantics → each overdue mission fires exactly ONCE then
 *  re-settles, never N replays), re-arm the always-on beats, re-evaluate the
 *  power blocker, then — after a short grace for PTYs to wake their pipes —
 *  health-check the terminals. Idempotent: overlapping resume+unlock events
 *  collapse safely (clear-then-arm everywhere; at most one catch-up fire). */
function onSystemResume(reason: string): void {
  console.log(`[power] ${reason} — re-arming scheduler, beats, router, keep-awake`);
  try { syncMissions(); } catch (e) { console.error('[power] syncMissions on resume', e); }
  // Same freeze, same catch-up: the context timers honour elapsed-time-since-last-
  // run, so a compact/clear that came due while the machine slept fires ONCE here
  // rather than being lost or replayed N times.
  try { syncContextTriggers(); } catch (e) { console.error('[power] syncContextTriggers on resume', e); }
  try { armAlwaysOnBeats(); } catch (e) { console.error('[power] armAlwaysOnBeats on resume', e); }
  // The hive message router (outbox→inbox drain) is a setInterval that freezes
  // during true system sleep exactly like the beats above — but it was the one
  // always-on timer never re-armed on wake. Symptom: after a long sleep the
  // scheduler→god path recovered (it injects straight into god's inbox), while
  // every agent's outbox silently stopped draining, so god→worker and
  // worker↔worker mail piled up undelivered. Re-arm the poll loop (clear-then-set,
  // idempotent) and immediately drain the backlog that accrued while we were out
  // instead of waiting for the first post-wake tick. The renderer's idle inbox-wake
  // nudge (useHive.ts) then wakes each parked recipient once its mail lands.
  try {
    hive.stopRouter();
    hive.startRouter(1500, (fn) => runNamedBeat('router', fn));
    const drained = runNamedBeat('router', () => hive.routeOnce());
    if (drained > 0) console.log(`[power] ${reason} — flushed ${drained} queued hive message(s)`);
  } catch (e) { console.error('[power] router re-arm on resume', e); }
  try { syncKeepAwake(); } catch (e) { console.error('[power] syncKeepAwake on resume', e); }
  // Jim (PR #7): read-and-clear, so a resume+unlock-screen pair for the SAME episode
  // (waking a laptop unlocks its screen too) only reports the gap once — the second event
  // of the pair finds lastAway already null.
  const away = lastAway;
  lastAway = null;
  const awayMs = away != null ? Date.now() - away.at : null;
  // t-2159 F2a: the floor's own record of the gap -- before this, suspend/resume went
  // only to console.log, so a long sleep read as an unexplained hole in the log (our
  // ~6h gap, 08:02-13:24Z, surfaced only as god's turn dying mid-response).
  try { hive.appendLog({ kind: 'system-resume', reason, awayMs }); } catch { /* never blocks */ }
  // Jim (PR #7): only a REAL suspend is worth telling god — a screen lock freezes nothing
  // (no timer, no PTY, no turn is affected by it), so reporting one as "the machine slept"
  // would be a false alarm every time the human steps away with the screen locked.
  if (away != null && awayMs != null && away.kind === 'suspend' && awayMs >= SYSTEM_RESUME_NOTIFY_MS) {
    try { hive.send({ to: 'god', act: 'inform', subject: 'Machine slept', body: sleepResumeMessage(awayMs) }, 'power'); }
    catch (e) { console.error('[power] notify god on resume', e); }
  }
  // Give PTYs a beat to resume their pipes before judging them wedged; reset any
  // pending check so a resume quickly followed by unlock runs the probe just once.
  if (resumeHealthTimer) clearTimeout(resumeHealthTimer);
  resumeHealthTimer = setTimeout(() => {
    resumeHealthTimer = null;
    healthCheckPtys(reason, awayMs);
  }, 15_000);
}

app.whenReady().then(() => {
  if (!gotInstanceLock) return; // t-2131: the losing start only shows its dialog (above) and exits
  // t-552 / t-552b: register the OS quit signals HERE, inside whenReady — NOT at
  // module top level. Electron/Chromium installs its own SIGTERM/SIGHUP handler
  // during startup that turns the signal into an internal app.quit() and never
  // delivers it to Node, so a top-level process.on(...) (t-552's first cut) is
  // overwritten and never fires: a `kill -TERM` fell through to before-quit's
  // live-PTY prompt and hung until the OS SIGKILLed us, dropping agents without a
  // clean close (restart #33 — proven with a real-Electron fixture). libuv only
  // (re)installs its signal handler on a 0→1 listener transition, so making this
  // the SOLE registration AFTER Chromium is ready lets libuv own the sigaction and
  // Node actually see the signal. onQuit runs the same teardownAndQuit as "kill
  // all & quit" (sets allowQuit → before-quit short-circuits, no prompt); the
  // user-initiated quits (menu, window, Cmd-Q) never reach onQuit and still ask.
  // Windows has no these signals, so this registers nothing there.
  installQuitSignals({
    platform: process.platform,
    onQuit: (sig) => {
      console.log(`[quit] ${sig} → orderly teardown`);
      exitLog.setInitiator('signal', sig);
      teardownAndQuit();
    }
  });

  // Realtime Michael mic-gate hygiene (rt-8 / Pam rt-10 nit): the voice session
  // opens the mic permission gate by persisting realtimeVoiceEnabled=true and
  // closes it on disconnect — but a hard crash/reload mid-session skips that
  // teardown, leaving the flag stuck true so the gate would boot PRE-OPEN with no
  // live session. Force it closed at startup (a real session re-opens it via
  // setMicGate(true)); macOS TCC stays a second gate regardless.
  if (readConfig().realtimeVoiceEnabled) writeConfig({ realtimeVoiceEnabled: false });

  // Anonymous product analytics (PostHog) — the full contract lives in
  // TELEMETRY.md. No-op unless a build-time key was injected (official releases
  // only), and gated on DO_NOT_TRACK + the telemetryEnabled config (opt-out).
  analytics.init({
    stateDir: app.getPath('userData'),
    appVersion: app.getVersion(),
    enabled: readConfig().telemetryEnabled !== false
  });

  // A cold-start deep link (Windows/Linux) rides in on OUR argv.
  const startupHireLink = process.argv.find((a) => a.startsWith('munderdifflin://'));
  if (startupHireLink) void handleHireLink(startupHireLink);

  // Hand every spawned agent the path to the Slack reply discovery file via the
  // inherited env (pty merges process.env). The path is stable whether or not the
  // server is running; the FILE only exists while it is, so the helper degrades
  // to "endpoint not running" cleanly. NO secret is in the env — only the path.
  process.env.MD_SLACK_REPLY_CONFIG = slackReplyConfigPath();
  // Open the durable store first — createWindow() reads the saved window bounds.
  // Guarded: a DB failure (e.g. a bad native build) must degrade to defaults,
  // never block app startup.
  try { persist.open(); } catch (e) { console.error('[db] open failed:', e); }
  // t-753: the transcript usage index keeps its parsed totals in userData (a restart re-reads only what grew) and parses
  // in the background; when it has caught up, the samples that read "no data yet" are pushed.
  try {
    configureUsageIndex({
      cachePath: join(app.getPath('userData'), 'transcript-usage-cache.json'),
      appVersion: app.getVersion(),
      onSettled: republishFallbackUsage
    });
  } catch (e) { console.error('[usage-index] configure failed:', e); }
  // Auto-update from GitHub releases (packaged builds only; gated on the
  // `autoUpdate` config flag). Download-in-background + restart-to-apply toast;
  // never restarts on its own. Falls back to a notify-only releases/latest
  // check where native updating isn't possible (win-portable, dev-ish builds).
  initAutoUpdater(() => liveWebContents());
  // t-560: look at the home BEFORE the bootstrap, which recreates a deleted hive; the
  // renderer's startup decision (open it or the picker) reads this, never the rebuilt one.
  // Bootstrap the hive (if harnessHome is configured) and start the message router.
  startupHomeProbe = probeHive(readConfig().harnessHome);
  bootstrapHiveServices();
  // Survive sleep/lock. macOS freezes libuv timers during true system sleep, so a
  // locked/idle/slept Mac stops firing schedules and can wedge PTYs. On wake we
  // re-arm the scheduler (catching up missed missions ONCE) + beats + keep-awake,
  // then health-check terminals. App-lifetime listeners — powerMonitor outlives
  // every window, so there is nothing to tear down on quit.
  powerMonitor.on('resume', () => onSystemResume('resume'));
  powerMonitor.on('unlock-screen', () => onSystemResume('unlock-screen'));
  // t-2159 F2a: log.jsonl's own record that the gap even happened (paired with the
  // 'system-resume' event onSystemResume writes once the gap's length is known).
  powerMonitor.on('suspend', () => {
    lastAway = { at: Date.now(), kind: 'suspend' };
    console.log('[power] suspend — system sleeping');
    try { hive.appendLog({ kind: 'system-suspend', reason: 'suspend' }); } catch { /* never blocks */ }
  });
  powerMonitor.on('lock-screen', () => {
    lastAway = { at: Date.now(), kind: 'lock-screen' };
    console.log('[power] lock-screen');
    try { hive.appendLog({ kind: 'system-suspend', reason: 'lock-screen' }); } catch { /* never blocks */ }
  });
  // Multi-window floors (opt-in): install the menu carrying "New Floor". When
  // off, the app keeps Electron's default menu — zero behavior change.
  if (readConfig().multiWindow) installAppMenu();
  createWindow();
  // t-589: the Stapler puck (off by default); everything about it lives in ./stapler.
  initStapler({
    appWindows: () => [...allWindows].sort((a, b) => Number(b === mainWindow) - Number(a === mainWindow)),
    hiveRoot: () => hive.root(),
    godName: () => { const reg = hive.registry(); return resolveGodName(reg.agents[reg.godId ?? 'god']?.name); },
    isDev,
    getKv: (k) => persist.getKv(k),
    setKv: (k, v) => persist.setKv(k, v)
  });
  // Auto-start the Slack webhook server when configured. Best-effort: a tunnel
  // failure (offline) is logged, not fatal. The tunnel URL is ephemeral and
  // changes per restart, so the user re-pastes it via Settings → Start.
  const slackCfg = readConfig();
  if (slackCfg.slackEnabled && slackCfg.slackSigningSecret) {
    void startSlackServer().then((r) => {
      if (!r.ok) console.error('[slack] auto-start failed:', r.error);
      else console.log('[slack] webhook listening', r.url ? `(tunnel: ${r.url})` : '(no tunnel)');
    });
  }
  // Auto-start the generic webhook only for endpoints the user has explicitly
  // enabled (each with its own secret) — never a default-on public surface.
  // Opt-in, like Slack; an install with no enabled endpoint opens no tunnel.
  if (enabledWebhookEndpoints().length > 0) {
    void startWebhookServer().then((r) => {
      if (!r.ok) console.error('[webhook] auto-start failed:', r.error);
      else console.log('[webhook] listening', r.url ? `(tunnel: ${r.url})` : '(no tunnel)');
    });
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// before-quit covers Cmd-Q / dock-quit; the per-window close handler covers
// the red close button. Both routes hit the same warning UX.
app.on('before-quit', (e) => {
  if (allowQuit) return;
  const count = ptyManager.list().length;
  if (count === 0) return;
  e.preventDefault();
  if (mainWindow) {
    mainWindow.focus();
    mainWindow.webContents.send('app:closeRequested', { ptyCount: count });
  }
});

// Every window loads the config once at start-up, so tell them all when a
// setting is saved — a floor left out would keep showing what it opened with.
onConfigWritten((config) => {
  // t-787: redacted through the SAME function `config:get` uses. This broadcast was the wider
  // hole of the two — it fires on every save, to every window, for the life of the session.
  const safe = redactConfig(config);
  for (const w of allWindows) {
    if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
    w.webContents.send('config:changed', safe);
  }
});

app.on('window-all-closed', () => {
  // t-570 guard: losing the last window while agents run is NOT a quit. Both fork
  // deaths and the live 0.4.6's (t-569) were this path: a window lost without a
  // user close (a renderer/GPU death, a programmatic destroy) ran teardownAndQuit
  // and killed the floor. An explicit quit (the confirm button, Closing Time, an OS
  // signal, a relaunch — each sets allowQuit first) and a floor with no live PTYs
  // still tear down exactly as before; macOS keeps its no-window life.
  const livePtys = ptyManager.list().length;
  const d = windowGuard.onAllClosed({ platform: process.platform, allowQuit, livePtys });
  exitLog.windowAllClosed({ allowQuit, livePtys, action: d.action, reason: d.reason, lastLoss: lastWindowLoss });
  if (d.action === 'recreate') {
    createWindow();
    exitLog.windowRecovery({ how: 'recreate', trigger: lastWindowLoss ?? 'window-lost', attempt: d.attempt, adopted: lastAdopted });
    return;
  }
  if (d.action === 'ask') {
    exitLog.windowRecovery({ how: 'ask', trigger: lastWindowLoss ?? 'window-lost', attempt: d.attempt });
    askAfterRepeatedWindowLoss(null);
    return;
  }
  if (d.action !== 'teardown') return;
  // Full teardown, not a bare killAll: this path must also stop the proxy
  // sidecars and helper servers — on Windows a child is NOT killed when its
  // parent exits, so anything skipped here outlives the app.
  exitLog.setInitiator('window-all-closed');
  teardownAndQuit();
});

/** Past the recovery cap: say so and let the user choose — never a silent kill.
 *  Only an explicit "Quit" answer tears the floor down. */
function askAfterRepeatedWindowLoss(win: BrowserWindow | null): void {
  const n = ptyManager.list().length;
  void dialog.showMessageBox({
    type: 'warning',
    buttons: [win ? mainT('mainUi.reloadWindow') : mainT('mainUi.reopenWindow'), n === 1 ? mainT('mainUi.quitStopOne') : mainT('mainUi.quitStopMany', { n })],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    message: mainT('mainUi.windowLostMessage'),
    detail: mainT('mainUi.windowLostDetail', { n: windowGuard.recentRecoveries() })
  }).then(({ response }) => {
    if (response === 1) { exitLog.setInitiator('user', 'window-lost-quit'); teardownAndQuit(); return; }
    if (win && !win.isDestroyed()) {
      exitLog.windowRecovery({ how: 'reload', trigger: 'user-choice', attempt: 0 });
      win.webContents.reload();
      return;
    }
    createWindow();
    exitLog.windowRecovery({ how: 'recreate', trigger: 'user-choice', attempt: 0, adopted: lastAdopted });
  }).catch(() => {
    // The dialog itself failed: keep the agents and bring a window back anyway.
    if (!win || win.isDestroyed()) createWindow();
  });
}

// Final analytics flush (session_ended + drain the send queue), bounded so a
// hung network can never wedge quit: preventDefault ONCE, race the flush
// against a short timeout, then exit hard.
//
// finish MUST be app.exit(), not a re-entrant app.quit(): when the quit was
// initiated while a window was still open (the "kill all & quit" confirm path
// calls teardownAndQuit → app.quit() and the window closes DURING that quit),
// Electron is left with its internal is-quitting state set after this
// preventDefault, and the later app.quit() is silently a no-op — no before-quit,
// no will-quit, no quit; the main process idles forever with zero windows. On
// Windows that stranded the whole Electron process group (main + GPU + network
// service) after every agents-running quit. By this point teardown has already
// run and the flush has finished or timed out, so an unconditional exit is
// exactly what's left to do.
let analyticsFlushed = false;
app.on('will-quit', (e) => {
  if (analyticsFlushed) return;
  analyticsFlushed = true;
  e.preventDefault();
  const finish = (): void => app.exit(0);
  Promise.race([
    analytics.endSession(),
    new Promise<void>((r) => setTimeout(r, 1200))
  ]).then(finish, finish);
});
