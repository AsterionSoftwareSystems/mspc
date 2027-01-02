/**
 * The Hive — the on-disk multi-agent coordination layer.
 *
 * Lives under `<harnessHome>/hive/` as a single git repo that ONLY this main
 * process commits to (agents never call git — they just write files). See
 * HIVE.md for the full design. Responsibilities:
 *   - per-agent workspace (identity.md, memory.md, inbox/, outbox/, cursor.json)
 *   - hive identity (registry.json: id/role/cwd/session — what agents read),
 *     separate from the UI floor roster (`<harnessHome>/roster.json`)
 *   - shared blackboard (board.md), task ledger, and an append-only event log (log.jsonl)
 *   - a router that drains each agent's outbox into recipients' inboxes
 *
 * Human-in-the-loop is native to each agent's Claude Code session: permission
 * prompts surface in the agent's own terminal (and can be approved remotely via
 * `/remote-control`). The hive keeps no separate approval queue — a message aimed
 * at "human" is routed to the god/orchestrator, the human's proxy on the floor.
 *   - single-committer git with retry/backoff + stale-lock recovery
 *
 * Everything here runs in the Electron main process.
 */
import { unavailableText, type Unavailability } from './availability';
import type { BackendId, BackendMode } from './scm/types';
import { suggestActiveId, noSuchAgentBody } from './hiveRecipient';
import { hasOpenAsk } from '../shared/humanQA';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, openSync, readSync, closeSync,
  readdirSync, readlinkSync, statSync, fstatSync, lstatSync, realpathSync, rmSync, appendFileSync,
  symlinkSync, unlinkSync, copyFileSync, cpSync, chmodSync, type Dirent
} from 'node:fs';
// t-588 (Kelly's BLOCK on the Inbox EVERYONE feed): async, off the main thread's
// event loop — see routedMessagesFeed()'s own doc comment for why voiceMessages()
// itself (synchronous, built for a one-off voice query) is wrong for a 5s poll.
import { readdir as readdirAsync, readFile as readFileAsync } from 'node:fs/promises';
import { join, dirname, basename, isAbsolute, relative } from 'node:path';
import { homedir } from 'node:os';
import { mainT } from './i18n';
import { spawnSync, spawn, type ChildProcess } from 'node:child_process';
import { ASYNC_STALE_LOCK_MS, COMMIT_WATCHDOG_MS, HiveCommitter, isStaleLock, type GitResult,
  HIVE_COMMIT_EXCLUDED_PATHS, addAllPathspec, excludedDirtyTopLevel } from './hiveCommitter';
import {
  cleanupStaleGitTempObjects, HIVE_GC_AUTO, HIVE_TRANSIENT_GIT_PATHS
} from './hiveRepoMaintenance';
import { randomBytes, createHash } from 'node:crypto';
import { JSONL_ROTATE_BYTES, jsonlArchiveNumbers, jsonlArchivePath, rotateJsonlIfLarge } from './jsonlRotate';
import type { AgentUsageSample } from './usage';
import type { CmdGroup } from '../shared/claudeCommands';
import {
  commandGroupsForProvider,
  isClaudeProvider,
  isHiveAwareProvider,
  canReceiveInbox,
  providerPreset,
  bridgeOf,
  type AgentProvider
} from '../shared/agentProvider';
import { MCP_CATALOG, mcpLaunchSpec } from '../shared/mcpCatalog';
import { vendoredSkillAction } from '../shared/vendoredSkills';
import { selectBroadcastTargets } from '../shared/broadcast';
import { preferredAgentRole, isDurableRole } from '../shared/agentRole';
import { mergeTaskLedger, rebaseTaskWrite, stampDoneAt } from '../shared/taskLedger';
import {
  TASK_ARCHIVE_FILE, applyArchiveRemovals, archiveList, mergeTaskArchive, planTaskArchive,
  taskArchiveDays, type ArchivedTask, type ArchivePlan
} from '../shared/taskArchive';
import { expandTilde, isInside, realpathLoose } from './fs';
import { resolveGodName } from '../shared/godIdentity';
import {
  acquireHiveLock, detectLegacyOwner, releaseHiveLock, touchHiveLock, HIVE_LOCK_HEARTBEAT_MS
} from './hiveLock';
import type { HiveOpenGate } from '../shared/hiveLock';
import { USAGE_LINE_PREFIX } from './usageWindows';
import { atomicWrite } from './reflect';
import { codexAuthLinkPlan } from '../shared/codexAccounts';

export type { HiveOpenGate };

/** t-564: what `HiveManager.acquireLock()` needs from the Electron-specific world
 *  (app identity, the legacy build's userData dir) — injected so hive.ts stays
 *  Electron-free, same reason `getHome` is injected rather than importing config.ts. */
export interface HiveLockOpts {
  /** The shared legacy identity's userData folder (production:
   *  `join(app.getPath('appData'), 'munder-difflin')`), read-only. */
  legacyCfgDir: string;
  appIdentity: string;
  isolated: boolean;
  version: string;
  pid?: number;
}

/** t-529c (a): marker left by an unrestored tasks.json corruption (see readTasksLedger). */
const UNRESOLVED_TASKS_MARKER = 'tasks.json.unresolved';

/** The subset of HarnessConfig the hive consumes for the default-MCP merge.
 *  Kept as a local shape so hive.ts never imports the foundation-owned config
 *  module just for a type. */
type McpDefaultsMap = { [id: string]: { enabled: boolean } } | undefined;

// ─── Types ──────────────────────────────────────────────────────────────────

export type MessageAct = 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done';

/** t-620a: the subject prefix of a not-accepting bounce; a request carrying it is never bounced. */
export const UNDELIVERED_PREFIX = 'UNDELIVERED:';

/** t-620a (Kelly's gate): closing time's own traffic must still reach the workers it marked.
 *  God's nudge to a straggler, or the instruction re-sent after a premature COMPLETE, is
 *  naturally a `request`; bouncing it would leave the controller waiting for an ACK nobody
 *  prompted. Only god, only for the closing-time source, only when it names closing time. */
const CLOSING_PROTOCOL_RE = /closing[- ]time/i;
function isClosingProtocol(msg: HiveMessage, away: Unavailability, godId: string): boolean {
  return away.source === 'closing-time' && msg.from === godId && CLOSING_PROTOCOL_RE.test(`${msg.subject}\n${msg.body}`);
}

export interface HiveMessage {
  id: string;
  conversation: string;
  in_reply_to: string | null;
  from: string;
  to: string;                 // an agentId, 'god', or 'broadcast'
  act: MessageAct;
  subject: string;
  body: string;
  hops: number;
  requires_reply: boolean;
  needs_human: boolean;
  created_at: string;
  /** Router-attested arrival time on the DELIVERED copy only (t-726): stamped
   *  by deliver() at the single delivery write, never by the sender. Absent on
   *  .sent originals (sender bytes) and on pre-t-726 messages ('unknown'). */
  received_at?: string;
}

/**
 * Optional one-way seam for a removable routing layer (t-702 C4 / J-F6).
 * Core owns address recognition but knows nothing about teamlink, envelopes, sockets or peers.
 * The layer returns true only after it has durably accepted the outbound DATA. Null/false
 * preserves the ordinary unknown-recipient path exactly.
 *
 * t-916 (folds in t-904), and the rule above is UNCHANGED in the part that matters: a `true` still
 * means "durably accepted", and core still imports nothing from teamlink. What is new is that a
 * refusal may carry a REASON.
 *
 * Why that had to change. Measured on a real machine: an operator sent six messages to a peer that
 * was paired and consenting, and every one came back "discarded, no destination inbox" — because
 * the layer returned a bare `false` and core could only fall through to its unknown-recipient path,
 * which says the agent DOES NOT EXIST. The agent on that machine concluded the product could not
 * message another team at all and stopped trying. A refusal nobody can read costs more than the
 * refusal itself.
 *
 * The seam stays one-way: core does not interpret the reason, it only repeats it. A string is
 * enough for that, and keeps teamlink's vocabulary out of core exactly as C4 requires.
 */
export type RouteRefusal = { ok: false; reason: string };
export type HiveRouteExtension = (route: {
  team: string;
  message: Readonly<HiveMessage>;
}) => boolean | RouteRefusal;

/** One hive message reshaped for the voice read-layer (`hive:messages`): the
 *  operator-briefing view of an inbox/outbox message. `subject` and `body` are
 *  REDACTED main-side (see {@link redactSecrets}) before this ever leaves the
 *  main process — the renderer/voice layer never sees a raw body, and never a
 *  secret. PII-free + secret-free by construction. */
export interface VoiceMessage {
  id: string;
  conversation: string;
  from: string;
  to: string;
  act: MessageAct;
  /** REDACTED subject line. */
  subject: string;
  /** REDACTED message body. */
  body: string;
  requires_reply: boolean;
  /** Which mailbox folder this copy was read from, relative to `owner`. */
  direction: 'inbox' | 'outbox';
  /** The agent whose mailbox this copy lives in. */
  owner: string;
  /** True when read from an archived/handled subfolder (inbox/.done, outbox/.sent). */
  archived: boolean;
  created_at: string;
}

/** One question→answer exchange with the human, recorded ON the task card so
 *  the decision trail stays with the work it unblocked. */
export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  dismissedAt?: string;
}

/**
 * t-792 (C): the reasoning effort every hive Codex worker runs at.
 *
 * Jim measured Toby's live turns at `reasoning_effort=low` — Codex's own default, because
 * the config.toml we seed never set one. Shallower turns end sooner, which feeds the same
 * starvation the wake reason in (B) catches after the fact. A named constant, in one place,
 * so this is tuneable without going hunting through the TOML assembly below.
 */
export const CODEX_REASONING_EFFORT = 'high';

/**
 * t-792 (C): put `model_reasoning_effort` into a seeded Codex config.toml, safely.
 *
 * Exported and pure because the two things that make this delicate are both invisible from
 * the outside, and an inline append inside `installCodexHooks` could not be driven by a test:
 *
 *  1. TOML IS POSITIONAL. A bare key written after a `[[hooks.Stop]]` header belongs to THAT
 *     TABLE, not to the top level. Appending to the end of the file — the obvious move, and
 *     what the rest of this seeding does — would silently produce
 *     `hooks.Stop.model_reasoning_effort` and change nothing about the model. So the key goes
 *     in the preamble, before the first table header.
 *  2. DUPLICATE KEYS ARE A PARSE ERROR, not a last-one-wins. Codex parses with Rust's `toml`,
 *     which rejects a table that defines the same key twice — so blindly adding ours next to a
 *     user's existing one would make the WHOLE config unparseable and take the hook bridge
 *     down with it. That is strictly worse than the shallow turns this is fixing, so an
 *     existing top-level setting is REPLACED, never accompanied.
 *
 * Only the preamble is rewritten: an occurrence inside `[profiles.foo]` is that profile's
 * business and is left exactly as it is.
 */
/** t-2138: set one TOP-LEVEL `key = literal` in a TOML string, in the preamble before the first
 *  table header (a bare key after a header belongs to that table). Replaces an existing preamble
 *  value; never touches a same-named key inside a table. */
export function seedTopLevelSetting(config: string, key: string, literal: string): string {
  const firstTable = config.search(/^\s*\[/m);
  const preamble = firstTable < 0 ? config : config.slice(0, firstTable);
  const rest = firstTable < 0 ? '' : config.slice(firstTable);
  const line = `${key} = ${literal}`;
  const existing = new RegExp(`^[ \\t]*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*=.*$`, 'm');
  if (existing.test(preamble)) return preamble.replace(existing, line) + rest;
  const lead = preamble.length && !preamble.endsWith('\n') ? '\n' : '';
  return `${preamble}${lead}${line}\n${rest}`;
}

export function seedReasoningEffort(config: string, effort: string): string {
  const firstTable = config.search(/^\s*\[/m);
  const preamble = firstTable < 0 ? config : config.slice(0, firstTable);
  const rest = firstTable < 0 ? '' : config.slice(firstTable);
  const line = `model_reasoning_effort = "${effort}"`;
  const existing = /^[ \t]*model_reasoning_effort[ \t]*=.*$/m;
  if (existing.test(preamble)) return preamble.replace(existing, line) + rest;
  const lead = preamble.length && !preamble.endsWith('\n') ? '\n' : '';
  return `${preamble}${lead}${line}\n${rest}`;
}

/**
 * t-758 root cause #1 (confirmed: research/munder-difflin/t758-root-cause-ryan.md §1):
 * `installCodexHooks` regenerates each agent's `config.toml` FROM THE GLOBAL one on every spawn —
 * seeding it fresh is right (that is how a global model/provider change reaches every worker), but
 * doing so DISCARDS whatever the agent's own, agent-local config.toml had accumulated, including a
 * project trust decision Codex itself writes there the moment a real session accepts one. Measured:
 * a session that accepted `/stable/hive` as trusted lost that trust on the very next respawn, no
 * AppImage-mount-path change required.
 *
 * Codex records a decision as a whole `[projects."<path>"]` TABLE (today just `trust_level`,
 * possibly more keys later) — carried over as a block, never as one key this file happens to know
 * about, so an unrelated per-project setting under the same header is never orphaned from its own
 * trust_level.
 *
 * For each such table the OLD agent-local config has that the NEW (freshly-seeded-from-global)
 * config does NOT already have a table for, append it unchanged. A project path the GLOBAL config
 * now explicitly lists WINS over a stale local entry for that SAME path — this only ever ADDS a
 * table for a path the new config is silent about, never replaces one it already has an opinion
 * on, so an explicit global revocation is never silently overridden by an old local `trusted`.
 */
export function preserveProjectTrust(newConfig: string, previousAgentConfig: string): string {
  const TABLE = /^\[projects\.[^\]\n]*\]\r?\n(?:(?!^\[)[^\n]*\r?\n?)*/gm;
  const HEADER = /^\[projects\.([^\]]*)\]/;
  const blocks = (s: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of s.match(TABLE) ?? []) {
      const key = m.match(HEADER)?.[1] ?? m;
      out.set(key, m);
    }
    return out;
  };
  const already = blocks(newConfig);
  const previous = blocks(previousAgentConfig);
  let out = newConfig;
  for (const [path, block] of previous) {
    if (already.has(path)) continue;
    const lead = out.length && !out.endsWith('\n') ? '\n' : '';
    out = `${out}${lead}\n${block}`;
  }
  return out;
}

export interface HiveTask {
  id: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** t-2006: when this card REACHED `done`, ISO. Stamped by `stampDoneAt` on the
   *  transition — every writer funnels through `writeTasks`, so no caller has to
   *  remember — and removed again if the card leaves done. Absent on every card
   *  that was already finished before t-2006 shipped, deliberately: stamping
   *  those would reset the archiver's clock on the whole backlog. Archiving
   *  prefers it and falls back to max(updatedAt, createdAt). */
  doneAt?: string;
  /** t-2159 F12: every time the card was taken back from an assignee that left the floor
   *  (archived or deleted while the card was doing/blocked). Append-only, so releasing a
   *  card never loses who held it. */
  assigneeHistory?: Array<{ assignee: string; releasedAt: string; reason: 'archived' | 'deleted'; fromStatus: 'doing' | 'blocked' }>;
  /** Free-text card notes: god's running log, normally a STRING (god's scripts do
   *  `notes += '\n...'`); some older cards hold an array. The app only APPENDS, in
   *  whichever shape the card already has. */
  notes?: string | string[];
  /** t-2159 F9: stamped by `patchTask` on every call (unless the patch itself sets it),
   *  so the board's own staleness can finally be computed -- before this no card had it
   *  at all, so a stale `blocked`/`todo` card (Jim's assessment: 31/33 blocked, 42/42 todo
   *  over 30 days old) was indistinguishable from one patched five minutes ago. */
  updatedAt?: string;
  /** First-class human feedback: the god appends {q} when a card can only
   *  proceed with the human's input (status goes blocked); the harness UI
   *  fills in {a}. The full history stays on the card forever. */
  humanQA?: HumanQA[];
  /** Outcome summary, surfaced by the Slack done-notifier when this card reaches
   *  'done'. Optional; the notifier falls back to description/title. */
  result?: string;
  /** Set when this task originated from a Slack message — the thread the
   *  done-summary reply is posted back into. Consumed OUTBOUND only; populating
   *  it is the inbound/kanban side's job and does not affect routing. */
  slack?: { channel: string; thread_ts: string };
  /** Set when this task originated from a generic webhook POST. Stores the SHA-256
   *  of the capability token (never the raw token — that's returned to the caller
   *  once and never persisted), so a GET status lookup can match by hashing the
   *  presented token. Read-only capability: it never widens routing or exposure. */
  webhook?: { tokenHash: string };
  /** t-776/t-797: set when this card was built from a paired machine's task_request. The origin
   *  marker the done-poller reads to know whose work a finished card was — same role as `slack`
   *  and `webhook` above, and for the same reason: the poller must not have to parse prose.
   *  `correlationId` is the identity the requester settles its reservation against. */
  teamTask?: { correlationId: string; originTeam: string; workflowId: string; projectId: string; baseCommit: string };
  /** t-2033 (ASTRAL adapter, stage 1): which source-control backend this task's
   *  workspace was allocated with, and whether `auto` fell back to git. Written by
   *  the app when it allocates the workspace; `tasks.json` holds only this link —
   *  the full ASTRAL state (checkpoints, cuts) lives in ASTRAL's own store. */
  scm?: { backend: BackendId; mode: BackendMode; fallback?: string; workspaceId: string; baseCommit: string };
}

export interface AgentMeta {
  id: string;
  name: string;
  /** Which CLI this agent runs on. Defaults to 'claude' when unset (legacy). */
  provider?: AgentProvider;
  role?: string;
  capabilities?: string[];
  cwd: string;
  isGod?: boolean;
  /** Michael's prep assistant — enriches prompts and forwards them to Michael.
   *  Send-only: excluded from broadcast fan-out so it never drains an inbox. */
  isAssistant?: boolean;
  /** Claude account (profile id in config.claudeProfiles, t-480). Persisted in
   *  registry.json like the other identity fields; unset = the default account. */
  account?: string;
}

/** t-583 S2: what an agent is told about its plan at spawn — stable for its lifetime. */
export interface AgentPlanFacts {
  /** The engine's name, e.g. 'Claude Code'. */
  engine: string;
  /** The Claude account's label (a registered profile), when not the CLI's own login. */
  account?: string;
  /** The plan's product name, e.g. 'Claude Max 20x'. */
  plan: string;
  /** usage.json key of its account's live window (Claude only). */
  usageKey?: string;
}

export interface RegistryAgent extends AgentMeta {
  status: 'idle' | 'working' | 'blocked' | 'gone';
  lastSeen: number;
  /** True once the agent's terminal/PTY tab is closed. The record is retained
   *  (not deleted) so its history/memory survive; only agents with a live PTY
   *  are 'active'. Broadcast fan-out + roster reads skip archived agents. */
  archived?: boolean;
  /** t-545: no live PTY since the last restart. The boot sweep sets it instead of
   *  archiving; the agent stays on the floor, is not steered and gets no broadcast,
   *  and a (re)spawn (ensureAgent) clears it. */
  disconnected?: boolean;
  /** The human has this agent 1:1 and Michael must leave it alone until they
   *  flip it back. Held agents stay ACTIVE and keep their terminal — this is
   *  "do not dispatch to them", not "they are gone", which is why it is its own
   *  flag rather than a reuse of `archived` or a breaker level. */
  onHold?: boolean;
  /** Most recent Claude Code session_id seen for this agent (Lane A #6.6a),
   *  captured from hook payloads. Doubles as the `--resume` key (idempotent
   *  resume after a crash/restart) AND the cost accounting/dedup key on every
   *  AgentUsageSample / cost-ledger row. */
  sessionId?: string;
  /** Whether `cwd` is actually usable for a (re)spawn — i.e. an ABSOLUTE path
   *  that exists as a directory. Computed + persisted at spawn so the roster
   *  reliably exposes each worker's environment validity. A non-absolute fragment
   *  (e.g. "ClaudeTerminalHarness") spawns into a nonexistent dir and fails; this
   *  flag makes that visible instead of letting it slip through silently. */
  cwdValid?: boolean;
}

export interface Registry {
  godId: string | null;
  agents: Record<string, RegistryAgent>;
}

/** Build env + extra spawn args that make an agent process hive-aware. */
export interface SpawnInjection {
  args: string[];
  env: Record<string, string>;
  /** The hive-protocol seed to TYPE into the TUI after boot rather than pass on
   *  argv — set only for `seedDelivery:'type-into-tui'` providers (Crush), whose
   *  bare TUI rejects a positional seed. The renderer types it through the same
   *  per-pty write-chain as the inbox-wake nudge. (ondev-b) */
  seedPrompt?: string;
  /** Set when the agent spawned in a DEGRADED posture the user should know about
   *  (today: the proxy-bridge sidecar never bound after retries, so a proxy-tier
   *  agent such as Crush runs without hive events). Human-readable, one line. */
  degraded?: string;
}

const HOP_CAP = 12;

/** t-588u (Kelly's nit on 5f79e93): the most messages one routedMessagesFeed() call returns.
 *  The Inbox's narrowed feeds (one agent's thread, a search) ask for FEED_NARROW_LIMIT
 *  (CommandCenterPanel.tsx), which must equal this: the old hard 200 cut their 300 silently.
 *  Pinned together in test/t588-routed-messages-perf.test.cjs. */
export const ROUTED_FEED_MAX_LIMIT = 300;

/** t-588 (Kelly's review nit): routedMessagesFeed()'s cold-poll concurrency cap —
 *  a floor with no prior cache runs this many file reads at once instead of
 *  firing every one of them (potentially thousands) as a single unbounded
 *  Promise.all, which pressures the libuv fs thread pool for no real benefit
 *  once past a modest number in flight. */
const ROUTED_READ_CONCURRENCY = 32;

/** Run `tasks` with at most `limit` in flight at once, each awaited to
 *  completion before that slot picks up its next task. Plain worker-pool
 *  shape — no library, matching this file's existing no-new-dependency norm. */
async function runLimited(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (i < tasks.length) {
      const task = tasks[i++];
      await task();
    }
  });
  await Promise.all(workers);
}

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

/** Filesystem- and sort-safe timestamp, e.g. 2026-05-30T14-03-11-123Z. */
function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function shortRand(): string {
  return randomBytes(3).toString('hex');
}

/** Non-memory files `mempalace mine` must not ingest (Claude Code hooks config,
 *  cursor, raw inbox/outbox JSON). `mempalace mine` honors .gitignore, so we drop
 *  one in each agent dir; written on birth here and refreshed by the mine loop.
 *
 *  `.codex/` is here for a second reason as well, and it is the load-bearing one:
 *  a Codex worker's CODEX_HOME lives INSIDE its agent dir (see installCodexHooks —
 *  Codex can only be given hooks through a config.toml in its own home, so it
 *  cannot share the user's ~/.codex). Codex then fills that folder with full
 *  session transcripts, an 80MB+ logs sqlite and a plugin cache, and the hive's
 *  git repo was faithfully versioning every revision of all of it. Twenty Codex
 *  agents took the hive's .git to 7.5GB, at which point git's own auto-gc tried to
 *  repack it and took 22GB of RAM doing so — the machine swapped, the app stopped
 *  responding. None of it was ever wanted in history: it is Codex's private
 *  scratch state, and it stays on disk (so resume still works) either way. */
/** Proxy-bridge sidecar bind attempts per spawn, and the pause before each retry. */
const PROXY_BIND_ATTEMPTS = 3;
const PROXY_BIND_BACKOFF_MS = [250, 750];

const MINE_IGNORE_LINES = ['settings.json', 'cursor.json', 'inbox/', 'outbox/', '.codex/', '.kimi-code/'];

/** t-867/H5, raised by Kelly's gate (t867-gate-kelly.md): `hive-node` is not only
 *  `cth-hook.cjs` — it is `$HIVE_NODE`/`nodeCommand()`, which agents also run OTHER
 *  scripts through verbatim, e.g. the Slack-reply command built with
 *  `slackReplyScriptPath()` in `index.ts` (`md-slack-reply.cjs`) and `kg-core.cjs`,
 *  both using `require('node:...')` (>=14.18) and `kg-core.cjs` also
 *  using `??` (>=14). 16 is the floor that covers every script launched through
 *  `hive-node` today — the NEXT helper that needs something newer must raise this
 *  again, not just clear whatever `cth-hook.cjs` alone happens to need. A system
 *  node below this is treated the same as "no system node" — never forced, always
 *  Electron-as-node instead (which already ran all of them fine). */
const MIN_SYSTEM_NODE_MAJOR = 16;

/** Idempotently ensure `<agentDir>/.gitignore` excludes the non-memory files.
 *  Append-only: writes only the missing lines, leaving any existing entries. */
function ensureMineIgnore(agentDir: string): void {
  const path = join(agentDir, '.gitignore');
  let existing = '';
  try { if (existsSync(path)) existing = readFileSync(path, 'utf8'); } catch { return; }
  const have = new Set(existing.split('\n').map((l) => l.trim()));
  const missing = MINE_IGNORE_LINES.filter((l) => !have.has(l));
  if (missing.length === 0) return;
  const prefix = existing && !existing.endsWith('\n') ? existing + '\n' : existing;
  try { writeFileSync(path, prefix + missing.join('\n') + '\n', 'utf8'); } catch { /* best-effort */ }
}

/**
 * Strip secret-shaped substrings out of free text before it leaves the main
 * process toward the voice / renderer layer. This is the MAIN-SIDE privacy gate
 * for the voice read-layer's message-content path (`hive:messages`): a message
 * body can quote a key, paste a token, or echo a credential, so every body and
 * subject is run through this before it crosses IPC. The renderer holds ZERO
 * redaction policy — it only ever receives the already-cleaned string.
 *
 * Deliberately CONSERVATIVE: it matches known credential SHAPES (provider key
 * prefixes, JWTs, PEM private keys, bearer tokens) and sensitive key=value /
 * key: value assignments, then replaces the secret with `[redacted]`. It does
 * NOT blanket-redact on entropy, so operator-meaningful content the briefing
 * needs — git SHAs, agent ids, file paths, ordinary prose — survives intact.
 * Over-redaction (e.g. a non-secret `apikey:openai` ref) is acceptable; leaking
 * a real secret is not.
 *
 * LOCKSTEP: the regex battery below is mirrored character-identically in
 * test/voice-messages.test.cjs (a .cjs test cannot import this TS module). If
 * you change a pattern here, mirror it there — the test is what PROVES a
 * secret-shaped value is stripped.
 */
export function redactSecrets(text: unknown): string {
  if (typeof text !== 'string' || !text) return typeof text === 'string' ? text : '';
  let s = text;
  // 1. PEM private-key blocks (RSA/EC/OPENSSH/PGP — header through footer).
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted]');
  // 2. JSON Web Tokens — three base64url segments separated by dots.
  s = s.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[redacted]');
  // 3. Known credential prefixes: OpenAI/Anthropic (sk-, sk-ant-), Slack
  //    (xoxb/xoxp/xoxa/xoxr/xoxs-, xapp-), GitHub (ghp_/gho_/ghu_/ghs_/ghr_,
  //    github_pat_), AWS access-key ids (AKIA…), Google API keys (AIza…).
  s = s.replace(
    /(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[bpaors]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|gh[posru]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,})/g,
    '[redacted]'
  );
  // 4. Bearer tokens — keep the label, drop the credential.
  s = s.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]');
  // 5. Sensitive key = value / key: value — keep the key name, drop the value.
  //    An optional namespace prefix (aws_, gcp_, …) is folded into the captured
  //    key so a LABELED secret survives the \b boundary: `aws_secret_access_key`
  //    is all word chars, so a bare `\b(secret)\b` never sees it. Listing
  //    secret_access_key / private_key alone is not enough — the prefix run is
  //    what lets `aws_secret_access_key=…` (no AKIA shape on the value) redact.
  s = s.replace(
    /\b((?:[a-z0-9]+[_-])*(?:api[_-]?key|secret[_-]?access[_-]?key|secret|token|password|passwd|pwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|signing[_-]?secret|webhook[_-]?secret|auth[_-]?token|bot[_-]?token|private[_-]?key))(\s*[:=]\s*)(["']?)[^\s"',}]{6,}\3/gi,
    (_m, k) => `${k}=[redacted]`
  );
  return s;
}

/** One message as voiceMessages() walks it off disk, before selection: the raw
 *  parsed record plus the folder-walk context selectVoiceMessages() needs
 *  (owner/direction/archived) but does not itself compute. */
export interface TaggedMessage {
  msg: HiveMessage;
  owner: string;
  direction: 'inbox' | 'outbox';
  archived: boolean;
}

/**
 * Pure selection core of voiceMessages() (t-680): dedup by id (first
 * occurrence wins, in folder-walk order), redact, sort newest-first, apply the
 * wantId/limit clamp. Exported so a test exercises the REAL selection logic
 * against a synthetic `tagged` array instead of forking it.
 *
 * Building a `tagged` entry (`{ msg, owner, direction, archived }`, done by
 * voiceMessages() below) cannot fail for any value of `msg`, including a
 * primitive or a wrongly-shaped object that survived listMessages()'s own
 * JSON.parse+catch — it is four field references into an object literal, and
 * JS cannot throw constructing that. The one part of this function that COULD
 * choke on a bad shape (redactSecrets, inside toVoice below) still only runs
 * AFTER the wantId filter, exactly as it did before this was split out — a
 * message that isn't the one being searched for is never redacted or built
 * into a VoiceMessage, same as today. See test/voice-messages.test.cjs's
 * "tagging cannot fail" block for the pinned proof over that shape set.
 */
export function selectVoiceMessages(
  tagged: TaggedMessage[],
  opts: { id?: string; limit?: number } = {}
): VoiceMessage[] {
  const wantId = typeof opts.id === 'string' ? opts.id.trim() : '';
  const seen = new Set<string>();
  const out: VoiceMessage[] = [];
  for (const t of tagged) {
    const m = t.msg;
    if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue;
    seen.add(m.id);
    if (wantId && m.id !== wantId) continue;
    out.push({
      id: m.id,
      conversation: m.conversation,
      from: m.from,
      to: m.to,
      act: m.act,
      subject: redactSecrets(m.subject),
      body: redactSecrets(m.body),
      requires_reply: !!m.requires_reply,
      direction: t.direction,
      owner: t.owner,
      archived: t.archived,
      created_at: m.created_at
    });
  }
  // Newest first by ISO created_at (lexicographic == chronological for ISO-8601).
  out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  if (wantId) return out.slice(0, 1);
  const lim = typeof opts.limit === 'number' && isFinite(opts.limit)
    ? Math.max(1, Math.min(40, Math.round(opts.limit)))
    : 12;
  return out.slice(0, lim);
}

// ─── HiveManager ────────────────────────────────────────────────────────────

/** t-514 F4: the last n non-empty lines of a file, reading only its TAIL. logTail
 *  used to read the whole append-only log.jsonl on every call (the Activity tab
 *  asks every 3 s, the memory graph every 5 s). This reads a window from the end
 *  and grows it only while it holds fewer than n lines. The result is exactly that
 *  of readFileSync(p).trim().split('\n').filter(Boolean).slice(-n), which is also
 *  what any n that is not a positive integer still uses. */
export function readTailLines(p: string, n: number, firstWindow = 256 * 1024): string[] {
  const whole = (): string[] => readFileSync(p, 'utf8').trim().split('\n').filter(Boolean);
  if (!Number.isInteger(n) || n <= 0) return whole().slice(-n);
  const fd = openSync(p, 'r');
  try {
    const size = fstatSync(fd).size;
    for (let win = Math.max(1, firstWindow); ; win *= 4) {
      const start = Math.max(0, size - win);
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      const text = buf.toString('utf8');
      const lines = (start > 0 ? text.trimEnd() : text.trim()).split('\n').filter(Boolean);
      // Answer only once the result starts AFTER the window's first line with
      // content, or once the window reaches the file start. That one guard
      // covers both edge cases. The window may start mid-line, even mid UTF-8
      // character, so its first line can be cut. And the whole-file trim() also
      // strips the indentation of the file's first line with content when only
      // whitespace precedes it, which a window cannot see. Neither ever reaches
      // the answer.
      const k = lines.findIndex((l) => /\S/.test(l));
      if (start === 0 || (k >= 0 && lines.length - n > k)) return lines.slice(-n);
    }
  } finally { closeSync(fd); }
}

/** t-514 F2 (main side): parsed JSON, cached on the file's identity and change stamp
 *  (ino, size, mtimeMs, ctimeMs). For READ-ONLY callers only: the object is SHARED,
 *  so it must never be mutated. Anything that edits cards keeps its own fresh parse
 *  (HiveManager.tasks()). A write through this class drops the entry; any other
 *  writer (an agent editing the file) changes the stamp. */
const jsonCache = new Map<string, { key: string; value: unknown }>();
export function readJsonCached<T>(p: string, fallback: T, opts?: { maxBytes?: number }): T {
  let key: string;
  try {
    const st = statSync(p);
    // t-2085 (#2, the t-2084 freeze): a cap is checked on the STAT, before any read. The 1.17 GB
    // ledger of that incident was read in full on every call — 4-11 s each, synchronously on main,
    // past V8's maximum string length and so never even cached. The fallback here is the caller's
    // "I could not read it"; deciding what to serve instead, and saying so in the log, belongs to
    // readTasksLedger, which is the one place that knows about last-good copies.
    if (opts && typeof opts.maxBytes === 'number' && st.size > opts.maxBytes) { jsonCache.delete(p); return fallback; }
    key = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch { jsonCache.delete(p); return fallback; }
  const hit = jsonCache.get(p);
  if (hit && hit.key === key) return hit.value as T;
  try {
    const value = JSON.parse(readFileSync(p, 'utf8')) as T;
    jsonCache.set(p, { key, value });
    return value;
  } catch { jsonCache.delete(p); return fallback; }
}
export function invalidateJsonCache(p: string): void { jsonCache.delete(p); }

/** t-530: a file's identity and change stamp (the same key readJsonCached
 *  uses), or 'missing'. Any write, in place or by rename, changes it. */
/** t-761: how many times a failed ledger parse is retried before the corruption protocol runs,
 *  and how long between tries. Only the failure path pays this. The env seam exists so the test
 *  that reproduces the real race can keep its margins wide without making the suite slow. */
const TASKS_READ_ATTEMPTS = 3;
/** t-2089: how much output a SYNCHRONOUS git call may produce. Node's default is 1 MiB and the
 *  overflow is an ENOBUFS error, not a truncated read — so the biggest thing this process ever
 *  reads through git, `git show HEAD:tasks.json`, simply failed on any floor whose ledger passed
 *  1 MiB. Ours is already 433 KB. Derived from the ledger cap rather than typed as a number, so
 *  raising `CTH_TASKS_MAX_BYTES` cannot quietly reintroduce the bug, and never below 64 MiB (a
 *  `git status` on a huge working tree is the other way to fill a buffer). The 8 s timeout is what
 *  bounds this call, not the buffer. */
export function gitSyncMaxBuffer(): number {
  // t-2089 test seam: the ONLY way to execute the ENOBUFS branch below without minting 64 MB of
  // output. Production never sets it, and it cannot raise the buffer — only lower it.
  const real = Math.max(64 * 1024 * 1024, tasksMaxBytes() * 2);
  const test = Number(process.env.CTH_TEST_GIT_MAX_BUFFER);
  // t-2089 N1 (Kelly): this used to `return test` for any positive value, so the comment above was
  // false — 1e12 RAISED the buffer. Math.min makes the comment true instead of softening it: a test
  // that could raise the buffer could hide a real ENOBUFS behind a green run, which is precisely the
  // silence this card exists to end.
  if (Number.isFinite(test) && test > 0) return Math.min(test, real);
  return real;
}

/** t-2085 (#2): the size a tasks.json has to exceed before it is not read at all. 32 MB is ~46x
 *  the real ledger of the 2026-10-29 incident (688 KB, 191 cards) and ~15x the largest floor we
 *  have run, so it is not a budget anyone grows into by working; it is the line past which the
 *  file is evidence of a broken writer rather than a board. Above it the read is REFUSED (no
 *  readFileSync at all) and last-good is served in memory with writes held — the same shape as the
 *  corruption branch, which the floor already knows how to live through.
 *  The env seam is for the tests: staging the real condition otherwise means minting tens of MB of
 *  JSON per case, and what is under test is the decision, not V8's string limit. */
const TASKS_MAX_BYTES_DEFAULT = 32 * 1024 * 1024;

/** t-2085 (#1): does this text look like it has been re-encoded — UTF-8 bytes read as a single-byte
 *  codepage and written back out as UTF-8? That is the 2026-10-29 incident: 'ñ' became 'Ã±', then
 *  'ÃƒÂ±', once per edit, and because every layer is still valid UTF-8 and valid JSON, the app
 *  parsed it, served it and committed it without a word.
 *
 *  `pairs` counts the sequences that give it away: a character in the latin1 range that a UTF-8
 *  decoder would read as a LEAD byte, followed by exactly as many characters in the continuation
 *  range as that lead announces. Spanish, Arabic or Chinese prose does not produce those — a real
 *  'ñ' is never followed by a C1 control character.
 *
 *  `clean` is the counterweight, and it is what makes this safe to act on. A card that QUOTES
 *  mojibake (every card about this incident does, including the ones that fixed it) adds a handful
 *  of pairs while the file still holds hundreds of real accented characters. A re-encoded FILE has
 *  almost no clean ones left, because the layer consumed all of them. So the decision is a ratio,
 *  not a count: a high `pairs` with a healthy `clean` is documentation, and a high `pairs` with
 *  `clean` near zero is damage.
 *
 *  Declared limit: a purely ASCII ledger re-encodes to itself, so this cannot see that — but
 *  neither can anything else, and nothing is lost. The UTF-16 variant (PowerShell's `>` and
 *  `Out-File`) doubles the whole file instead, which is what the size cap in #2 is for. */
/** t-2085 K1 (Kelly, HIGH): PowerShell 5.1 re-encodes through the ANSI codepage, which on this
 *  human's machine — and on every Western-European Windows — is **Windows-1252, not latin1**, and the
 *  two differ exactly where it matters. Bytes 0x80-0x9F are C1 controls under latin1 but PRINTABLE
 *  characters above U+00BF under cp1252: 0x83 -> U+0192 'ƒ', 0x97 -> U+2014 '—', 0x91 -> U+2018 '‘'.
 *  The incident's own string proves which one ran: `ñ -> Ã± -> ÃƒÂ±` contains 'ƒ'.
 *
 *  Measured on THIS floor's real 118-card ledger, by modelling both classes over it:
 *
 *    cp1252 layer 1   latin1-only class: pairs 707, clean 651 -> DOES NOT TRIP
 *    cp1252 layer 2   latin1-only class: pairs 920, clean 2703 -> does not trip (the images the
 *                     class cannot see are counted as CLEAN, so they bury the ratio)
 *    cp1252 L1/L2/L3  with these 27 images added: clean 0 every layer -> trips every layer
 *    the clean ledger, and em-dash/ellipsis-heavy Spanish prose: pairs 0 under BOTH classes
 *
 *  So the shipped detector would have missed the state the human actually found (layer >= 2), on a
 *  real ledger, and `usable()` would have accepted a damaged HEAD or last-good as a restore source.
 *  These are the cp1252 images of 0x80-0x9F that land above U+00BF; the five undefined bytes
 *  (0x81, 0x8D, 0x8F, 0x90, 0x9D) map to themselves, as .NET does, and are already in the range. */
const CP1252_HIGH_IMAGES = '\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC'
  + '\u2013\u2014\u2018\u2019\u201A\u201C\u201D\u201E\u2020\u2021\u2022\u2026\u2030'
  + '\u2039\u203A\u20AC\u2122';
/** A character a UTF-8 continuation byte can turn into under either decoding. */
const MOJIBAKE_CONT = `[\\u0080-\\u00BF${CP1252_HIGH_IMAGES}]`;
/** Exported as a STRING because the shipped ledger helper (TASKS_SHIM) builds its own copy from
 *  this exact source: one detector, two runtimes, no table anyone can update by half. */
export const MOJIBAKE_SEQ_SRC =
  `[\\u00C2-\\u00DF]${MOJIBAKE_CONT}|[\\u00E0-\\u00EF]${MOJIBAKE_CONT}{2}|[\\u00F0-\\u00F4]${MOJIBAKE_CONT}{3}`;

export function mojibakeStats(text: string): { pairs: number; clean: number } {
  let pairs = 0;
  let consumed = 0;
  const seq = new RegExp(MOJIBAKE_SEQ_SRC, 'g');
  for (let m = seq.exec(text); m !== null; m = seq.exec(text)) { pairs++; consumed += m[0].length; }
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) nonAscii++;
  return { pairs, clean: Math.max(0, nonAscii - consumed) };
}

/** How many re-encoded sequences a ledger may hold before the ratio is even consulted. A card
 *  quoting the incident carries tens; the incident's own first layer carried thousands (every
 *  accented character in 191 Spanish cards). 200 sits in the empty middle. */
export const MOJIBAKE_FLOOR_DEFAULT = 200;
function mojibakeFloor(): number {
  const raw = Number(process.env.CTH_TASKS_MOJIBAKE_FLOOR);
  return Number.isFinite(raw) && raw > 0 ? raw : MOJIBAKE_FLOOR_DEFAULT;
}
/** How many times more re-encoded sequences than clean non-ASCII characters a ledger must hold
 *  before it is treated as damage. A re-encode leaves `clean` at essentially zero, so any ratio
 *  above 1 would do; 4 keeps a ledger that is half quotation out of the refusal. */
export const MOJIBAKE_RATIO_DEFAULT = 4;
function mojibakeRatio(): number {
  const raw = Number(process.env.CTH_TASKS_MOJIBAKE_RATIO);
  return Number.isFinite(raw) && raw > 0 ? raw : MOJIBAKE_RATIO_DEFAULT;
}
/** t-2085 (#1): the decision, so the test and the reader see the same rule. */
export function looksReEncoded(text: string, floor = mojibakeFloor(), ratio = mojibakeRatio()): boolean {
  const { pairs, clean } = mojibakeStats(text);
  return pairs >= floor && pairs > clean * ratio;
}
export function tasksMaxBytes(): number {
  const raw = Number(process.env.CTH_TASKS_MAX_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : TASKS_MAX_BYTES_DEFAULT;
}
/** t-761 test seam. The behaviour under test is a RACE between a reader and a writer in another
 *  process, and a test that stages it with real timers is a test that fails when the suite is busy —
 *  measured: both real-time versions of these tests went red once the file ran alongside others. The
 *  hook runs after each FAILED attempt, which is exactly where a writer would make progress, so the
 *  test drives the same states with no clock in it. Production never sets it. */
let tasksReadRetryHook: ((attempt: number) => void) | null = null;
export function __setTasksReadRetryHook(fn: ((attempt: number) => void) | null): void { tasksReadRetryHook = fn; }
function tasksReadRetryMs(): number {
  // sleepSync above (Atomics.wait) is the blocking sleep this uses: readTasksLedger is synchronous
  // and its callers (writeTasks' read-modify-write, the renderer's poll through tasksShared) cannot await.
  const raw = Number(process.env.CTH_TEST_TASKS_RETRY_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 20;
}
function fileStamp(p: string): string {
  try {
    const st = statSync(p);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch { return 'missing'; }
}

/** t-392d: one agent's degraded notice, as hive:degraded carries it and hive:degradedAgents returns it. */
export interface DegradedNotice {
  agentId: string;
  name?: string;
  reason: string;
  message: string;
}

export interface HiveManagerOptions {
  /** 'sync' (default): commit() blocks main as before. 'async': it is queued and run off the main thread (t-731 S1). */
  commitMode?: 'sync' | 'async';
  /** Test seam: replaces the real async git. */
  runGit?: (args: string[], cwd: string, timeoutMs: number) => Promise<GitResult>;
  /** Test seam: is a git process alive in this repo? Default: a /proc scan on Linux, false elsewhere (age alone). */
  isLiveGit?: (root: string) => boolean;
}

/** The async twin of HiveManager.git(): same identity flags, and LC_ALL=C because commit() reads git's English text
 *  ("nothing to commit"; es_AR prints "nada para hacer commit"). Killed only by the watchdog, never on a short timer. */
const liveGitChildren = new Set<ChildProcess>();

/** SIGTERM every async git this process started (quit). Returns how many were signalled. */
export function killLiveGit(): number {
  let n = 0;
  for (const c of liveGitChildren) { try { if (c.kill('SIGTERM')) n++; } catch { /* already gone */ } }
  return n;
}

/** Field 22 of /proc/<pid>/stat (start time in clock ticks since boot). With the pid it names ONE process even after the
 *  pid is reused, and unlike a bare pid it means the same thing to a reader outside a PID namespace. Linux only. */
export function procStartTime(pid: number): string | null {
  if (process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null; // after "(comm) ": state is field 3, so field 22 is index 19
  } catch { return null; }
}

/** The trace an async git leaves in <root>/.git while it runs: the ONLY way a LATER process can tell that a lock belongs to a
 *  live git of ours (Oscar measured index.lock during a 191 MiB add: mtime never advanced, size 0, no pid inside).
 *  ONE FILE PER PID: a single shared file was overwritten by our own next child (the failed `add` right after a restart),
 *  which erased the orphan's trace and let the second attempt delete a live lock. */
/** `unreadable`: the file exists but does not parse (t-739 H2). It is NOT dropped: that made a live git invisible and left
 *  the file forever. The pid still comes from the file NAME, and `at` falls back to the file's mtime. */
export interface GitTrace { pid: number; start: string | null; at: number; arg: string; unreadable?: true }
const GIT_TRACE_RE = /^hive-git-child\.(\d+)\.json$/;
const gitTraceFile = (root: string, pid: number): string => join(root, '.git', `hive-git-child.${pid}.json`);
export function readGitTraces(root: string): GitTrace[] {
  const out: GitTrace[] = [];
  try {
    for (const name of readdirSync(join(root, '.git'))) {
      const m = GIT_TRACE_RE.exec(name);
      if (!m) continue;
      const file = join(root, '.git', name);
      try {
        const t = JSON.parse(readFileSync(file, 'utf8')) as GitTrace;
        if (typeof t.pid === 'number' && typeof t.at === 'number') { out.push(t); continue; }
      } catch { /* does not parse: fall through */ }
      try { out.push({ pid: Number(m[1]), start: null, at: statSync(file).mtimeMs, arg: '', unreadable: true }); } catch { /* gone */ }
    }
  } catch { /* no .git */ }
  return out;
}
/** Written to a temp name and renamed into place (t-739 H2): a reader sees the whole trace or none, never a cut one.
 *  The temp name does not match GIT_TRACE_RE, so a crash between the two steps leaves nothing a reader would trust. */
export function writeGitTrace(root: string, pid: number, arg: string): void {
  try {
    if (!existsSync(join(root, '.git'))) return;
    const file = gitTraceFile(root, pid);
    writeFileSync(`${file}.tmp`, JSON.stringify({ pid, start: procStartTime(pid), at: Date.now(), arg }));
    renameSync(`${file}.tmp`, file);
  } catch { /* best-effort */ }
}
/** Boot time in ms since the epoch (`btime` in /proc/stat), or null where there is no /proc. Linux only. */
export function bootTimeMs(): number | null {
  if (process.platform !== 'linux') return null;
  try {
    const m = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'));
    return m ? Number(m[1]) * 1000 : null;
  } catch { return null; }
}
export function clearGitTrace(root: string, pid: number): void {
  try { rmSync(gitTraceFile(root, pid), { force: true }); } catch { /* best-effort */ }
}
/** true = the traced git is alive; false = it ended, or its pid now belongs to another process; null = this platform cannot
 *  tell (no /proc): the caller must SAY so and fall back to age, not guess. */
export function traceGitAlive(t: GitTrace): boolean | null {
  if (process.platform !== 'linux') return null;
  // t-739 H3: start time is in ticks SINCE BOOT, so a trace that survived a reboot can match a new process with the same pid
  // and the same tick. A trace written before this boot names a process that no longer exists, whatever /proc says now.
  const boot = bootTimeMs();
  if (boot !== null && t.at < boot) return false;
  const isGit = (): boolean => { try { return readFileSync(`/proc/${t.pid}/comm`, 'utf8').trim() === 'git'; } catch { return false; } };
  // t-739 H2: an unreadable trace has no start time to check. Do not know != not alive: while its pid is a live git, keep
  // treating it as ours (the lock waits); once the pid is gone or is not git, it is dead and the caller removes it.
  if (t.unreadable) return isGit();
  if (t.start === null) return null;
  const now = procStartTime(t.pid);
  if (now === null || now !== t.start) return false;
  return isGit();
}
/** Is a git of ours alive in this repo: one this process started, or one a previous process left running (its trace)?
 *  A trace whose process is gone (or whose pid now belongs to another process) is deleted here, so traces do not pile up. */
export function ownGitAlive(root: string): boolean {
  if (liveGitChildren.size > 0) return true;
  let alive = false;
  for (const t of readGitTraces(root)) {
    const verdict = traceGitAlive(t);
    if (verdict === true) alive = true;
    else if (verdict === false) clearGitTrace(root, t.pid);
  }
  return alive;
}

/** Is a `git` process running with `root` as its working directory? Linux only (/proc); elsewhere false, so the stale-lock
 *  rule falls back to age alone. A lock's mtime does not advance while git works, so age cannot tell "long commit" from "abandoned". */
export function hasLiveGitIn(root: string): boolean {
  if (process.platform !== 'linux') return false;
  // t-739 H1: /proc/<pid>/cwd is always canonical; `root` need not be (a HOME reached through a symlink, a moved hive).
  // Compared raw, the same live git was seen by the real path and missed by the link, silently. Canonicalise both.
  let want: string;
  try { want = realpathSync(root); } catch { want = root; }
  try {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        if (readFileSync(`/proc/${pid}/comm`, 'utf8').trim() !== 'git') continue;
        if (realpathSync(readlinkSync(`/proc/${pid}/cwd`)) === want) return true;
      } catch { /* the process ended, or is not ours to read */ }
    }
  } catch { /* no /proc */ }
  return false;
}

export function runGitAsync(args: string[], cwd: string, timeoutMs: number): Promise<GitResult> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let timedOut = false;
    let done = false;
    const child = spawn('git', ['-c', 'commit.gpgsign=false', '-c', 'gc.autoDetach=false', '-c', 'user.name=Hive', '-c', 'user.email=hive@local', ...args], {
      cwd, env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    liveGitChildren.add(child);
    if (child.pid !== undefined) writeGitTrace(cwd, child.pid, args.filter((a) => !a.startsWith('-')).slice(0, 2).join(' '));
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch { /* already gone */ } }, timeoutMs);
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      liveGitChildren.delete(child);
      if (child.pid !== undefined) clearGitTrace(cwd, child.pid);
      clearTimeout(timer);
      resolve({ ok, out, err, ...(timedOut ? { timedOut: true } : {}) });
    };
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { err += String(d); });
    child.on('error', (e) => { err += String(e); finish(false); });
    // 'close' waits for every holder of the stdio pipes, and a killed git's own child (a hook, a pager) can hold them for as long
    // as it lives; so also resolve shortly after 'exit'. In the normal case 'close' fires first and wins.
    child.on('exit', (code) => { setTimeout(() => finish(code === 0 && !timedOut), 250).unref?.(); });
    child.on('close', (code) => finish(code === 0 && !timedOut));
  });
}

/** t-2003 (0.4.674): escape the literal CR/LF characters that sit INSIDE JSON strings, and nothing else. A message written by
 *  hand from a shell (a heredoc, an echo of a multi-line body) carries real line breaks in "body", which JSON.parse rejects
 *  although the meaning is plain; it used to go straight to quarantine. A lexical scan, deliberately narrow: line breaks
 *  between tokens are left alone (legal whitespace), and JSON.parse stays the only judge of the result, so any other damage
 *  still fails and is quarantined as before. `changed` false = there was nothing of this kind to repair.
 *  Reimplemented from upstream ce684c58 (MIT, HarnessMD/munder-difflin, (c) 2026 Chaitanya Giri). */
export function repairJsonStringLineBreaks(raw: string): { text: string; changed: boolean } {
  let text = '';
  let inString = false;
  let escaped = false;
  let changed = false;
  for (const ch of raw) {
    if (inString && !escaped && ch === '\n') { text += '\\n'; changed = true; continue; }
    if (inString && !escaped && ch === '\r') { text += '\\r'; changed = true; continue; }
    text += ch;
    if (!inString) { if (ch === '"') inString = true; continue; }
    if (escaped) escaped = false;
    else if (ch === '\\') escaped = true;
    else if (ch === '"') inString = false;
  }
  return { text, changed };
}

/** t-2003: parse one outbox file, repairing literal line breaks inside strings before giving up. `repaired` true = the
 *  strict parse failed and the repaired text parsed. Throws the ORIGINAL parse error when the repair does not help. */
export function parseOutboxJson(raw: string): { value: unknown; repaired: boolean } {
  try { return { value: JSON.parse(raw), repaired: false }; } catch (e) {
    const fix = repairJsonStringLineBreaks(raw);
    if (!fix.changed) throw e;
    try { return { value: JSON.parse(fix.text), repaired: true }; } catch { throw e; }
  }
}

/** t-2003: the lock files a dead git can leave in <hive>/.git that block every later commit. */
export const HIVE_GIT_LOCKS = ['index.lock', 'HEAD.lock'] as const;

export class HiveManager {
  /** t-530: size at which log.jsonl and cost-ledger.jsonl roll into a numbered
   *  archive (jsonlRotate.ts). A field so a test can use a small one. */
  jsonlRotateBytes = JSONL_ROTATE_BYTES;
  /** t-530c: files whose rotation failed and was already reported; cleared by the
   *  next rotation of that file that works. */
  private rotateWarned = new Set<string>();
  /** t-588: routedMessagesFeed()'s content cache, keyed by message id (== a
   *  message JSON's filename stem — every message this hive ever writes is
   *  named after its own `id`, and is written once and never edited, only
   *  relocated to a .done/.sent archive folder later — see routedMessagesFeed()).
   *  t-588d: each entry also remembers which kind of folder its copy came from,
   *  so a delivered (inbox) copy can replace a sender's outbox copy of the same
   *  message — never the reverse.
   *  Cleared only by `clearRoutedMessageCache()` (tests). */
  private routedMessageCache = new Map<string, { msg: VoiceMessage; kind: 'inbox' | 'outbox' }>();
  // — t-673: router instrumentation. Every detector below emits to log.jsonl and,
  //  for failures, also bounces to the sender. Fields (not constants) so tests can
  //  shrink the windows. See research/munder-difflin/t666-message-bus-delivery.md. —
  /** t-673 (D2b): an inbox file older than this is 'stale' — surfaced, never handled. */
  inboxStaleMs = 30 * 60_000;
  /** t-673 (router heartbeat): cadence of the kind:'router-tick' log line. */
  routerHeartbeatMs = 5 * 60_000;
  /** t-673 (D4c): error codes worth one retry before quarantine. Chosen to be
   *  genuinely transient; permission errors (EACCES/EPERM) are NOT here — a retry
   *  cannot fix them and would only delay the (now logged) quarantine. */
  transientErrorCodes = new Set(['EBUSY', 'EMFILE', 'ENOSPC', 'ETIMEDOUT', 'EAGAIN']);
  /** t-673 (D4c): delivery progress of the routeMessage currently on the stack.
   *  ONE OWNER (god's t-668 finding, angela's t-673 ruling): this is written ONLY
   *  at the top of routeMessage. The single reset is sufficient because the retry
   *  guard in routeOnce requires `msg` non-null, and `msg` exists only after
   *  normalize returned — i.e. only for throws that passed through this reset.
   *  Throws before routeMessage entry (readFileSync / JSON.parse / normalize)
   *  reach the catch with msg === null, where the catch treats delivered as
   *  false by definition — stated there so this field's leftover value never
   *  leaks into a record. A per-file reset in routeOnce LOOKED load-bearing and
   *  was inert; inert state that looks load-bearing is worse than one owner.
   *  INVARIANT (angela's ruling, item 2): routeOnce is synchronous end-to-end;
   *  this field and the throttle sets below are only meaningful because router
   *  ticks cannot interleave. ANY await introduced on the routeOnce path must
   *  first add a reentrancy guard or make progress file-local — otherwise the
   *  retry would read ANOTHER file's progress. Only DELIVERED is tracked — the
   *  guard never reads bounced counts. */
  private routeProgress = { delivered: 0 };
  /** t-673: one log line per stranded file, not one per 1.5s tick (session-scoped;
   *  the log lines themselves persist). */
  private staleLogged = new Set<string>();
  private shownUnhandledLogged = new Set<string>();
  private quarantineLogged = new Set<string>();
  private routerStats = { routed: 0, stale: 0 };
  private lastRouterTickAt = 0;
  private routeExtension: HiveRouteExtension | null = null;

  /**
   * @param getHome  Lazily resolve harnessHome so the hive follows config changes.
   * @param emit     Optional sink for renderer-facing events (set by the main
   *                 process to `webContents.send`). Used to animate routed
   *                 messages on the office floor; a no-op in tests/headless.
   */
  /** t-731 S1: 'sync' (default) keeps commit() as it always was; 'async' hands it to HiveCommitter so main never waits. */
  private committer: HiveCommitter | null = null;

  constructor(
    private getHome: () => string | null,
    private emit?: (channel: string, payload: unknown) => boolean | void,
    opts: HiveManagerOptions = {}
  ) {
    if (opts.commitMode === 'async') {
      const runner = opts.runGit ?? runGitAsync;
      this.committer = new HiveCommitter({
        root: () => this.root(),
        runGit: runner,
        clearStaleLock: (r) => this.clearStaleLock(r, ASYNC_STALE_LOCK_MS, opts.isLiveGit ?? ((root) => ownGitAlive(root) || hasLiveGitIn(root))),
        beforeFirstRun: (r) => this.firstPassAsync(r, runner),
        log: (e) => this.appendLog(e),
        // t-761 (c): the production wiring of the ledger-deletion guard. Without this line the guard
        // defaults to disabled and the committer goes on staging the board's disappearance.
        ledgerExists: (r) => existsSync(join(r, 'tasks.json')),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
        sleep: (ms) => new Promise<void>((res) => { setTimeout(res, ms); }),
        now: () => performance.now()
      });
    }
  }

  /** Inject or remove the optional distributed routing layer. Default null keeps core standalone. */
  setRouteExtension(extension: HiveRouteExtension | null): void {
    this.routeExtension = extension;
  }

  /** t-392d: the agents running degraded right now (hook bridge not installed, proxy not bound, or every
   *  hook event arriving 'Unknown'). It used to live only in the renderer, so a reload or a second window
   *  lost a still-degraded agent's badge; main keeps it and the renderer asks on load. Set by every
   *  hive:degraded, cleared by the agent's first readable hook event (the renderer's own rule) and on delete.
   *  Live only: never written to disk. */
  private degraded = new Map<string, DegradedNotice>();

  /** Record a degraded agent and tell the window (the spawn-time notices). */
  markDegraded(n: DegradedNotice): void {
    this.recordDegraded(n);
    this.emit?.('hive:degraded', n);
  }

  /** Record a degraded agent whose notice was already sent (the hook server sends its own). */
  recordDegraded(n: DegradedNotice): void {
    this.degraded.set(n.agentId, { agentId: n.agentId, name: n.name, reason: n.reason, message: n.message });
  }

  /** A readable hook event, or a delete: the agent is no longer degraded. */
  clearDegraded(agentId: string): void {
    this.degraded.delete(agentId);
  }

  /** t-751: a respawn clears a failed-start notice (a Codex sends no hook event that would). True when it did,
   *  so the caller tells the window (like hooks.ts: the state first, then the send). */
  clearFailedStart(agentId: string): boolean {
    if (this.degraded.get(agentId)?.reason !== 'failed-start') return false;
    this.degraded.delete(agentId);
    return true;
  }

  /** t-2016: a spawn that gets past the preflight (or a respawn after the CLI was
   *  installed) clears the engine-cli-missing notice, same state-first contract as
   *  clearFailedStart. Kept as its own method: the t-751 pin owns clearFailedStart's
   *  exact 'failed-start'-only shape. */
  clearEngineCliMissing(agentId: string): boolean {
    if (this.degraded.get(agentId)?.reason !== 'engine-cli-missing') return false;
    this.degraded.delete(agentId);
    return true;
  }

  /** t-2029: the Windows twin of clearEngineCliMissing — a spawn that gets past the
   *  preflight (the shim was fixed by hand, or a different binary is configured now)
   *  clears the engine-cli-broken notice. */
  clearEngineCliBroken(agentId: string): boolean {
    if (this.degraded.get(agentId)?.reason !== 'engine-cli-broken') return false;
    this.degraded.delete(agentId);
    return true;
  }

  /** What a renderer shows on load: every agent still degraded (copies, so a caller cannot edit the state). */
  degradedAgents(): DegradedNotice[] {
    return [...this.degraded.values()].map((n) => ({ ...n }));
  }

  private routerTimer: NodeJS.Timeout | null = null;

  /** The embedded OTLP collector's loopback URL, set by the main process once the
   *  collector is bound (telemetry.ts). null = telemetry off → no OTel env is
   *  injected at spawn (the transcript reconciler remains the cost source). */
  private _otelEndpoint: string | null = null;
  /** Point newly-spawned agents at the live telemetry collector. Call after the
   *  collector starts; only affects spawns made afterwards. */
  setOtelEndpoint(url: string | null): void {
    this._otelEndpoint = url;
  }
  /** The collector URL agents are pointed at, or null when telemetry is off. */
  otelEndpoint(): string | null {
    return this._otelEndpoint;
  }

  /** What the app running this hive actually IS: its version, and whether it is a
   *  packaged build or a local dev run.
   *
   *  Agents could not see this before, and it cost real time. A multi-agent
   *  investigation into anomalous file modes ran for hours before the explanation
   *  turned out to be that the operator had quit a downloaded build and started a
   *  local one, which inherits the launching shell's umask instead of Finder's
   *  022. No agent could observe that, several published conclusions had to be
   *  withdrawn, and log.jsonl carried no app-start marker to notice the switch
   *  from either. */
  private _runtime: { version: string; packaged: boolean; appPath?: string } | null = null;
  setRuntimeInfo(info: { version: string; packaged: boolean; appPath?: string } | null): void {
    this._runtime = info;
  }
  runtimeInfo(): { version: string; packaged: boolean; appPath?: string } | null {
    return this._runtime;
  }

  /** Whether config.orchestratorMaySpawn is on, mirrored here so the prompt
   *  builder can decide whether to tell god the spawn queue is available. Set at
   *  bootstrap and on every config write; hive.ts deliberately does not import
   *  the config module. */
  private _maySpawn = false;
  setOrchestratorMaySpawn(on: boolean): void {
    this._maySpawn = on;
  }
  orchestratorMaySpawn(): boolean {
    return this._maySpawn;
  }

  // — paths —
  /** t-564: null whenever a hive-lock refusal is in effect, EVEN THOUGH `getHome()`
   *  still resolves — this is the one choke point (see the design note's entry-point
   *  audit): every hive-root writer in this class, plus floorContent.ts's
   *  `applyFloorContent`, already starts `const root = this.root(); if (!root) return;`,
   *  so a refusal here makes every one of them a safe no-op with zero other changes. */
  root(): string | null {
    if (this._lockRefused) return null;
    const home = this.getHome();
    return home ? join(home, 'hive') : null;
  }
  /** Deliberately NOT `root() !== null` — this must stay true while locked-out (a home
   *  IS configured) so `bootstrapHiveServices()`'s own `!enabled()` guard doesn't also
   *  block a "Try again" retry. Only `root()` encodes the lock. */
  enabled(): boolean {
    return this.getHome() !== null;
  }

  // — t-564: the hive-open lock —
  private _lockRefused: (HiveOpenGate & { ok: false }) | null = null;
  private _lockHeldPid: number | null = null;
  private _lockHeartbeat: NodeJS.Timeout | null = null;

  /** True once this process holds `<home>/hive/owner.lock` (or the home has no
   *  identity/legacy owner to lock against — see acquireLock). Idempotent: calling
   *  acquireLock again while true is a cheap no-op, so a caller never needs to guard
   *  against re-entry itself (bootstrapHiveServices relies on exactly this). */
  holdsLock(): boolean {
    return this._lockHeldPid !== null;
  }
  /** The last refusal, or `{ok:true}` if none is in effect (including "never checked"). */
  lockGate(): HiveOpenGate {
    return this._lockRefused ?? { ok: true };
  }

  /** Try to become (or confirm we already are) the sole owner of the current home's
   *  hive. Checks kind A (the shared legacy identity) first, then kind B (this hive's
   *  own owner.lock) — see the design note §2c. Never touches anything outside this
   *  hive's own `owner.lock` and a READ of the legacy identity's config/SingletonLock. */
  acquireLock(opts: HiveLockOpts): HiveOpenGate {
    const home = this.getHome();
    if (!home) return { ok: true }; // nothing configured — nothing to lock
    if (this._lockHeldPid !== null) return { ok: true }; // already hold it this session
    let homeReal: string;
    try { homeReal = realpathSync(home); } catch { homeReal = home; }
    // Cutover RCA (2026-09-14): kind A only for an ISOLATED identity. A non-isolated (shared
    // 'munder-difflin') MSPC's userData IS legacyCfgDir, so that SingletonLock is always OUR OWN
    // (index.ts takes app.requestSingleInstanceLock() and quits without it: no other process of
    // this identity can be running). Checking it made the packaged MSPC refuse its own hive:
    // root() went null, no app-start reached log.jsonl, and the cutover rolled back. Kind B
    // (owner.lock, below) still guards every case.
    const legacy = opts.isolated ? detectLegacyOwner(opts.legacyCfgDir, homeReal) : null;
    if (legacy) {
      this._lockRefused = { ok: false, reason: 'legacy-owner', pid: legacy.pid };
      return this._lockRefused;
    }
    const pid = opts.pid ?? process.pid;
    const hiveRoot = join(home, 'hive');
    const result = acquireHiveLock(hiveRoot, {
      pid, appIdentity: opts.appIdentity, isolated: opts.isolated, version: opts.version
    });
    if (!result.ok) {
      this._lockRefused = { ok: false, reason: 'mspc-owner', info: result.info };
      return this._lockRefused;
    }
    this._lockRefused = null;
    this._lockHeldPid = pid;
    this._lockHeartbeat = setInterval(() => touchHiveLock(hiveRoot, pid), HIVE_LOCK_HEARTBEAT_MS);
    this._lockHeartbeat.unref?.();
    return result.reclaimed
      ? { ok: true, reclaimed: { reason: result.reason, previousPid: result.previous?.pid ?? null } }
      : { ok: true };
  }

  /** Best-effort, like every other teardown step: release the heartbeat timer and the
   *  lock file for the home we held it against. Safe to call when nothing is held. */
  releaseLock(): void {
    if (this._lockHeartbeat) { clearInterval(this._lockHeartbeat); this._lockHeartbeat = null; }
    if (this._lockHeldPid === null) return;
    const home = this.getHome();
    if (home) releaseHiveLock(join(home, 'hive'), this._lockHeldPid);
    this._lockHeldPid = null;
  }
  private agentDir(id: string): string {
    return join(this.root()!, 'agents', id);
  }
  /** IPC endpoint the cth-hook shim talks to (Phase 1 autonomy).
   *  On POSIX this is a Unix-domain socket file under the hive root. On Windows,
   *  Node's `net` IPC uses named pipes (a flat `\\.\pipe\` namespace, not the
   *  filesystem), so a raw file path fails to bind with EACCES — derive a stable,
   *  per-root pipe name instead. Both the server (`listen`) and the shim
   *  (`createConnection`) read this same value, so they stay in sync. */
  sockPath(): string | null {
    const root = this.root();
    if (!root) return null;
    if (process.platform === 'win32') {
      const id = createHash('sha1').update(root).digest('hex').slice(0, 12);
      return `\\\\.\\pipe\\munder-difflin-${id}`;
    }
    return join(root, 'hooks.sock');
  }
  private shimPath(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'cth-hook.cjs') : null;
  }
  /** The proxy-bridge sidecar (qwen). Pure-Node loopback reverse-proxy that
   *  observes a hookless CLI's LLM traffic and synthesizes the same HIVE_SOCK
   *  payloads the hook shims emit. Written in ensureHive alongside cth-hook.cjs. */
  private proxyShimPath(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'hive-proxy.cjs') : null;
  }

  /** t-2085 (#5): the ledger editor agents are told to use instead of their own serializer.
   *  Refreshed on every bootstrap like every other shim, so it tracks the format writeTasks
   *  writes. */
  tasksHelperPath(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'hive-tasks.cjs') : null;
  }

  /**
   * The BUNDLED-NODE launcher: `<root>/bin/hive-node` (POSIX) / `hive-node.cmd`
   * (Windows). Every `.cjs` shim in the hive is executed through it.
   *
   * Why it exists: hooks are run by the agent CLI through a plain
   * `/bin/sh -c` with a bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. A user whose
   * node comes from nvm (PATH set only by an interactive login shell) has NO node
   * there, so a hook written as `node "<shim>"` exits **127 — command not found**
   * and every payload is silently lost: no live status, no Stop→inbox drain, no
   * session ids. Electron's own binary IS a full Node runtime under
   * `ELECTRON_RUN_AS_NODE=1`, and it is guaranteed present (it is us).
   *
   * A wrapper SCRIPT rather than an inline `ELECTRON_RUN_AS_NODE=1 "<exe>" …`
   * prefix because that prefix is POSIX-sh syntax — it is a hard error under
   * cmd.exe, which is what runs hook commands on Windows. The wrapper also gives
   * agents a `$HIVE_NODE` they can invoke directly (running the Electron binary
   * WITHOUT the env var would launch a second app window, not a script).
   *
   * Every hook of every agent runs through this file (t-867/H5): the Electron
   * binary is a full desktop runtime under `ELECTRON_RUN_AS_NODE=1`, not a bare
   * node, so each invocation costs ~2x the CPU/RSS of a real `node` for a shim
   * that only does `net`+stdin. This is an OPT-IN optimization, gated by
   * detection, never a replacement: the wrapper uses a real system `node` ONLY
   * when one is actually on this machine AND clears `MIN_SYSTEM_NODE_MAJOR`
   * (detected+version-checked once per bootstrap, in THIS process's own
   * environment — never the hook's bare `PATH`, which is exactly the gap this
   * launcher exists to cover). Anything short of that — no system node, too old,
   * detection itself throwing — keeps the exact pre-fix Electron-as-node path,
   * unconditionally. No hook may ever fail for lack of a system node.
   *
   * Rewritten on every bootstrap, so an app update/move re-bakes execPath, and a
   * system node installed/removed/upgraded since the last bootstrap is re-detected
   * — cheaply: once per bootstrap, never per hook.
   */
  private nodeLauncherPath(): string | null {
    const root = this.root();
    if (!root) return null;
    return join(root, 'bin', process.platform === 'win32' ? 'hive-node.cmd' : 'hive-node');
  }

  /** Best-effort absolute path to a real, VERSION-CHECKED system `node`, or
   *  `null` if none is found or it doesn't clear `MIN_SYSTEM_NODE_MAJOR` —
   *  callers treat `null` exactly like "no system node", i.e. keep using
   *  Electron-as-node, never force a candidate that might not run the shim.
   *  Must not "detect" our OWN generated `bin/runtime/node[.cmd]` shim (it's
   *  appended to an agent's PATH, so once written it would otherwise happily
   *  resolve right back to Electron-as-node through `command -v`/`where`,
   *  defeating the whole point). Never throws. */
  private detectSystemNode(): string | null {
    try {
      const out = process.platform === 'win32'
        ? spawnSync('where', ['node'], { encoding: 'utf8' }).stdout
        : spawnSync('/bin/sh', ['-c', 'command -v node'], { encoding: 'utf8' }).stdout;
      const found = (out || '').split(/\r?\n/)[0].trim();
      // A relative PATH entry (e.g. `PATH=./bin:...`) makes `command -v` answer with a
      // relative path — an existsSync check on it below would resolve against THIS (main)
      // process's cwd, while the wrapper's own `[ -x "…" ]` resolves it against whatever
      // cwd the HOOK happens to run in. Two different answers for the same string; only
      // an absolute path means the same thing in both places.
      if (!found || !isAbsolute(found)) return null;
      // A `"` inside the path breaks OUT of the wrapper's own quoted `"${path}"` —
      // spawnSync here uses an argv array, so `--version` below still runs fine on a
      // candidate like this, but the WRAPPER SCRIPT it gets baked into is syntactically
      // broken, failing every hook of every agent. Worse than doing nothing, which the
      // human explicitly forbade.
      if (found.includes('"')) return null;
      if (process.platform === 'win32') {
        // cmd.exe's own quoting rule reads a `\` immediately before the closing `"`
        // as escaping that quote, not ending the string — the same trap one character
        // later.
        if (found.endsWith('\\')) return null;
      } else {
        // Under POSIX sh, `$` and a backtick inside the wrapper's own double-quoted
        // "${path}" would expand/execute rather than stay literal, and a bare `\`
        // escapes whatever follows unpredictably — reject all three like `"` (Kelly's
        // gate, t867-gate-kelly.md).
        if (/[$`\\]/.test(found)) return null;
      }
      if (!existsSync(found)) return null;
      const real = realpathSync(found);
      const runtimeDir = this.runtimeBinDir();
      const ownShims = [
        this.nodeLauncherPath(),
        runtimeDir ? join(runtimeDir, process.platform === 'win32' ? 'node.cmd' : 'node') : null,
      ].filter((x): x is string => !!x);
      if (ownShims.some((s) => existsSync(s) && realpathSync(s) === real)) return null;
      const versionOut = spawnSync(found, ['--version'], { encoding: 'utf8' }).stdout || '';
      const major = Number(versionOut.trim().match(/^v?(\d+)\./)?.[1]);
      if (!Number.isFinite(major) || major < MIN_SYSTEM_NODE_MAJOR) return null;
      return found;
    } catch {
      return null;
    }
  }

  /** Write the launcher described above. Best-effort: on failure callers fall
   *  back to bare `node`, i.e. exactly the pre-fix behavior. */
  private writeNodeLauncher(): void {
    const p = this.nodeLauncherPath();
    if (!p) return;
    const sysNode = this.detectSystemNode();
    try {
      if (process.platform === 'win32') {
        const body = sysNode
          ? `@echo off\r\nif exist "${sysNode}" (\r\n  "${sysNode}" %*\r\n) else (\r\n  set ELECTRON_RUN_AS_NODE=1\r\n  "${process.execPath}" %*\r\n)\r\n`
          : `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`;
        writeFileSync(p, body, 'utf8');
      } else {
        const body = sysNode
          ? `#!/bin/sh\nif [ -x "${sysNode}" ]; then\n  exec "${sysNode}" "$@"\nfi\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`
          : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`;
        writeFileSync(p, body, 'utf8');
        chmodSync(p, 0o755);
      }
    } catch (e) {
      console.error('[hive] writeNodeLauncher failed:', e);
    }
  }

  /** The launcher path if it is actually on disk, else null (→ callers fall back
   *  to bare `node`, i.e. exactly the pre-fix behavior — never worse than before). */
  private nodeLauncher(): string | null {
    const p = this.nodeLauncherPath();
    return p && existsSync(p) ? p : null;
  }

  /** The ABSOLUTE bundled-node command to BAKE into any text an agent is expected
   *  to run (`<launcher> <script> …`), falling back to bare `node`.
   *
   *  Exactly the value of the agent's `HIVE_NODE` env var — but agent-facing text
   *  must never spell it as `$HIVE_NODE`: that is POSIX shell syntax. A Windows
   *  agent runs its commands through cmd.exe/PowerShell, where `$HIVE_NODE`
   *  expands to NOTHING (cmd) or to an undefined variable (PowerShell), so every
   *  such instruction is dead on arrival there. The absolute path is correct on
   *  every platform and needs no expansion at all. */
  nodeCommand(): string {
    return this.nodeLauncher() ?? 'node';
  }

  /**
   * `<root>/bin/runtime` — the same bundled-node trick as `hive-node`, but the
   * wrapper is NAMED `node`, so anything that resolves `node` off PATH finds one.
   *
   * `hive-node` only covers commands WE generate. It does nothing for node that
   * the agent's own work needs at runtime: an MCP server declared as
   * `node ./server.js`, a provider CLI that shells out to node, a `.cjs` helper an
   * agent wrote itself. On a machine with no system node those all die with 127
   * exactly like the hooks did.
   *
   * This dir is APPENDED to the agent's PATH (see pty.spawn), never prepended: a
   * user who has their own node keeps their own version — we are strictly the
   * fallback. Prepending would silently swap every agent's node for Electron's
   * (20.18.1 as of Electron 32.3.3) underneath the user's own projects.
   *
   * NOTE: `node` only — deliberately no `npm`/`npx`. Electron bundles the Node
   * RUNTIME, not the npm CLI (which is ~12MB of JS we do not ship), so an `npm`
   * wrapper here could only be a stub that fails confusingly. A missing `npm` is
   * the honest signal; the install ladder (main/cliInstall.ts) detects it and
   * installs a REAL system Node — which brings npm with it. This shim is only the
   * last resort for when that install could not run (offline, or a platform with
   * no official installer).
   */
  runtimeBinDir(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'runtime') : null;
  }

  /** Write the `node` shim described above. Best-effort: on failure the dir is
   *  simply absent from PATH and behavior is exactly as before. */
  private writeRuntimeShims(): void {
    const dir = this.runtimeBinDir();
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true });
      if (process.platform === 'win32') {
        writeFileSync(
          join(dir, 'node.cmd'),
          `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`,
          'utf8'
        );
      } else {
        const p = join(dir, 'node');
        writeFileSync(p, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`, 'utf8');
        chmodSync(p, 0o755);
      }
    } catch (e) {
      console.error('[hive] writeRuntimeShims failed:', e);
    }
  }

  /** Build a hook command string that runs `script` under the guaranteed node,
   *  DOUBLE-QUOTED (safe for paths with spaces). */
  private nodeRun(script: string, ...args: string[]): string {
    const launcher = this.nodeLauncher();
    return [launcher ? `"${launcher}"` : 'node', `"${script}"`, ...args].join(' ');
  }

  /** Same, but UNQUOTED — for the CLIs whose hook config mangles embedded quotes
   *  (agy on cmd.exe) or stores the command in a quote-sensitive literal (codex's
   *  single-quoted TOML). Safe because both the hive root and the launcher inside
   *  it are space-free by construction; this only preserves each installer's
   *  existing quoting convention while swapping `node` for the bundled runtime. */
  private nodeRunUnquoted(script: string, ...args: string[]): string {
    return [this.nodeLauncher() ?? 'node', script, ...args].join(' ');
  }

  /** One proxy sidecar per live proxy-tier agent, keyed by agentId. Spawned in
   *  ensureAgent, killed on PTY exit / removeAgent / app quit (index.ts) — so a
   *  dead agent never leaks an orphan loopback listener. */
  private proxyChildren = new Map<string, ChildProcess>();

  // — bootstrap —

  /** The engine the ORCHESTRATOR runs, which is who COMMANDS.md is written for.
   *  Claude when no god has registered yet: a fresh hive writes this file before
   *  any agent exists, so "unknown" is a real state and not an error. */
  private godProvider(): AgentProvider {
    const reg = this.registry();
    const godId = reg.godId;
    return (godId ? reg.agents[godId]?.provider : undefined) ?? 'claude';
  }

  /** Write <hive>/COMMANDS.md for the god's engine. One writer, two callers
   *  (bootstrap and god registration), so the two cannot drift. */
  private writeCommandsMd(root: string): void {
    writeFileSync(join(root, 'COMMANDS.md'), renderCommandsMd(this.godProvider()), 'utf8');
  }

  /** Create the hive skeleton + git repo if missing. Idempotent. */
  ensureHive(): void {
    const root = this.root();
    if (!root) return;
    mkdirSync(join(root, 'agents'), { recursive: true });

    // Refreshed each bootstrap, like COMMANDS.md just below. It used to be
    // written only when absent, which meant a hive created once never saw a
    // protocol change again: this repo's own hive still carried the file from
    // the day it was initialised, so every protocol addition since had reached
    // new hives only. The file is generated, not user-authored, and agents are
    // pointed at it as the authority, so a stale copy is worse than a rewrite.
    writeFileSync(join(root, 'PROTOCOL.md'), PROTOCOL_MD, 'utf8');

    const registry = join(root, 'registry.json');
    if (!existsSync(registry)) {
      this.atomicWriteJson(registry, { godId: null, agents: {} } as Registry);
    }
    const userCodexHome = join(homedir(), '.codex');
    for (const [id, agent] of Object.entries(this.registry().agents)) {
      const codexHome = join(root, 'agents', id, '.codex');
      if (agent.provider === 'codex' && existsSync(codexHome)) {
        this.exposeCodexDataDirs(codexHome, userCodexHome, id);
      }
    }
    const board = join(root, 'board.md');
    if (!existsSync(board)) {
      writeFileSync(board, '# Hive board\n\n_Shared plans live here. The god agent is the scribe._\n', 'utf8');
    }
    const tasks = join(root, 'tasks.json');
    // t-761 R1/H1: seeding an empty ledger here would HIDE the incident state from every reader that
    // follows — the board would parse fine and the valid aside beside it would never be consulted.
    if (!existsSync(tasks) && !this.recoverMissingLedger(root, tasks)) this.writeJson(tasks, { tasks: [] });
    const log = join(root, 'log.jsonl');
    if (!existsSync(log)) writeFileSync(log, '', 'utf8');

    // The command reference the orchestrator consults (refreshed each bootstrap
    // so it tracks the bundled list AND the engine the god is running).
    this.writeCommandsMd(root);

    // Keep the churny/ephemeral live files out of the hive git repo.
    const gitignore = join(root, '.gitignore');
    // cost-ledger/log archives are their numbered rotations. The live ledgers,
    // owner lock and provider homes stay on disk but not in Git: otherwise each
    // unrelated router commit copies high-churn runtime state into history.
    // t-524 (Kelly): the closing-time marker and its temp file are live state, not history.
    // *.tmp-*, *.tmp: atomicWriteJson's temp files; an async commit can list the root in the gap between the write and the rename.
    const want = [
      'fleet.json', 'hooks.sock', 'cost-ledger.jsonl', 'cost-ledger.jsonl.*',
      'log.jsonl', 'log.jsonl.*', 'owner.lock', 'agents/*/.codex/', 'agents/*/.kimi-code/',
      'closing-time.json', 'closing-time.json.tmp', '.DS_Store', '*.tmp-*', '*.tmp',
      'tasks.json.last-good'  // t-2085 (#1): a copy of the ledger; committing it doubles every ledger commit
    ];
    let lines: string[] = [];
    if (existsSync(gitignore)) { try { lines = readFileSync(gitignore, 'utf8').split('\n'); } catch { lines = []; } }
    const missing = want.filter((w) => !lines.includes(w));
    if (missing.length) writeFileSync(gitignore, [...lines.filter(Boolean), ...missing].join('\n') + '\n', 'utf8');

    // The hook shim: a dumb pipe between a `claude` hook and our UDS. Refreshed
    // on every bootstrap so it tracks code changes.
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(this.shimPath()!, HOOK_SHIM, 'utf8');
    // The proxy-bridge sidecar for hookless CLIs (qwen). Same refresh policy.
    writeFileSync(this.proxyShimPath()!, PROXY_BRIDGE_SHIM, 'utf8');
    // t-2085 (#5): the ledger editor. The protocol asks every agent to keep its card current, so
    // until this existed each of them did it with whatever its runtime had in reach — which is how
    // a PowerShell 5.1 re-encode grew the 2026-10-29 ledger to 1.17 GB one edit at a time.
    writeFileSync(this.tasksHelperPath()!, TASKS_SHIM, 'utf8');
    // The bundled-node launcher every shim above is invoked through — MUST be
    // written before any hook installer runs (they probe for it).
    this.writeNodeLauncher();
    // …and the PATH-visible `node` fallback for the agent's OWN subprocesses.
    this.writeRuntimeShims();

    if (!existsSync(join(root, '.git'))) {
      this.git(['init', '-q'], root);
      this.commit('hive: init');
    }
  }

  /** Validate an agent's cwd the way a spawn does — it must be an ABSOLUTE path
   *  that exists as a directory. Surfaced as `cwdValid` on the registry entry so
   *  the roster reliably exposes whether a worker's working directory is usable.
   *  Best-effort; never throws (a stat error degrades to invalid). */
  /** The same rule, for callers outside the spawn (the floor import's folder
   *  remap, t-477): reused rather than re-implemented so they cannot disagree. */
  cwdStatus(cwd: string | undefined): { valid: boolean; issue: string | null } {
    return this.cwdValidity(cwd);
  }

  private cwdValidity(cwd: string | undefined): { valid: boolean; issue: string | null } {
    if (!cwd || typeof cwd !== 'string') return { valid: false, issue: 'missing' };
    // Defense-in-depth: a `~/…` cwd from an older registry entry (written before
    // ingestion-time expansion) would read as 'not-absolute' forever. Expand first
    // so the roster reports the truth about the directory the spawn would use.
    cwd = expandTilde(cwd);
    if (!isAbsolute(cwd)) return { valid: false, issue: 'not-absolute' };
    try {
      return statSync(cwd).isDirectory()
        ? { valid: true, issue: null }
        : { valid: false, issue: 'not-a-directory' };
    } catch {
      return { valid: false, issue: 'missing-dir' };
    }
  }

  /**
   * Ensure an agent's workspace + registry entry, returning the spawn injection
   * (provider-specific args + env) that makes the process hive-aware.
   */
  async ensureAgent(
    meta: AgentMeta,
    opts: {
      semanticMemory?: boolean;
      knowledgeGraph?: boolean;
      /** ABSOLUTE path to the Knowledge-Graph CLI (`knowledge.env().KG_CLI`), baked
       *  into the agent's prompt instead of a `$KG_CLI` shell reference — `$VAR` is
       *  POSIX-only and expands to nothing under cmd.exe/PowerShell, so the KG
       *  instructions were unusable on Windows. Optional: undefined degrades to the
       *  old env-var spelling. */
      kgCliPath?: string;
      theme?: 'light' | 'dark';
      /** Consent state for the default-MCP bundle (W3). Threaded from the live
       *  HarnessConfig by the caller; undefined → catalog defaults apply. */
      mcpDefaults?: { [id: string]: { enabled: boolean } };
      /** App-resources `skills/` source dir (W3). The bundled read-only skills are
       *  copied into the agent's `.claude/skills/` per spawn; undefined or missing
       *  is a no-op (tolerated until Kevin populates the resource dir). */
      skillsDir?: string;
      /** t-762 B3: the THIRD-PARTY skills dir (resources/skills-vendored), the catalog's
       *  dirName -> id index, and the user's per-item consent. A folder in there is copied
       *  only when the catalog names it AND that id is explicitly enabled. */
      vendoredSkillsDir?: string;
      vendoredSkills?: ReadonlyMap<string, string>;
      skillConsent?: { [id: string]: { enabled: boolean } };
      /** Extra directories the agent's sandbox may write (e.g. the shared
       *  MemPalace dir, which `mempalace` mutates). Absolute paths; ignored
       *  for providers without a sandbox. */
      extraWritableDirs?: string[];
      /** Upstream for a PROXY-tier bridge (qwen/crush): the base URL the user set in
       *  Settings, passed per spawn. It used to reach here by being written into the
       *  main process.env, which is never cleared — so emptying the field kept the old
       *  endpoint until an app restart (t-461). Empty/undefined falls back to the
       *  inherited env var, then to the cloud default, exactly as before. */
      proxyUpstream?: string;
      /** t-583 S2: the agent's plan — STABLE facts for its prompt (engine, account,
       *  plan, where its live window is kept). Undefined = no plan line. */
      plan?: AgentPlanFacts;
      /** t-583 S2: the "Plan & usage window" line for the top of its memory.md
       *  (volatile — never in the prompt). Undefined = memory.md untouched. */
      usageLine?: string;
    } = {}
  ): Promise<SpawnInjection> {
    const root = this.root();
    if (!root) return { args: [], env: {} };
    this.ensureHive();

    const dir = this.agentDir(meta.id);
    mkdirSync(join(dir, 'inbox', '.done'), { recursive: true });
    mkdirSync(join(dir, 'outbox', '.sent'), { recursive: true });

    // Resolve role BEFORE writing identity.md. A restart passes the floor
    // roster's `description`, which can be a status caption ("on standby").
    // identity.md and registry.role are the durable job from the hire.
    const reg = this.registry();
    const prev = reg.agents[meta.id];
    if (meta.cwd) meta = { ...meta, cwd: expandTilde(meta.cwd) };
    const role = preferredAgentRole(meta.role, prev?.role, !!meta.isGod);
    // t-620 S3 (angela's review nit): an empty role clears the field rather than
    // persisting '' — JSON.stringify drops an `undefined` value, so registry.json
    // never carries the empty string (every consumer already treated '' as unset,
    // this just keeps the file itself clean). Explicit clear, not a conditional
    // spread, so a STALE non-empty meta.role can't survive an empty result.
    meta = { ...meta, role: role || undefined };

    const identity = join(dir, 'identity.md');
    writeFileSync(identity, this.identityText(meta), 'utf8'); // refresh on each spawn

    // W3 — bundled read-only skills: refresh the agent's .claude/skills/ from the
    // app-resources skills/ dir on every spawn (same policy as identity.md), so an
    // agent always rides with the shipped safe skill set. Tolerant: a missing or
    // partial source dir is a no-op (Kevin populates the resource dir in lp-manifest).
    if (opts.skillsDir) this.copyBundledSkills(opts.skillsDir, join(dir, '.claude', 'skills'));
    // t-762 B3: the third-party half, off unless the user turned that id on. Always called when the
    // app knows where those ship, so a skill turned off is taken back even in the spawn that turns it off.
    if (opts.vendoredSkillsDir) {
      this.syncVendoredSkills(opts.vendoredSkillsDir, join(dir, '.claude', 'skills'), dir, opts.vendoredSkills ?? new Map(), opts.skillConsent);
    }

    const memory = join(dir, 'memory.md');
    if (!existsSync(memory)) {
      writeFileSync(memory, `# Memory — ${meta.name} (${meta.id})\n\n_Append durable facts, decisions, and context below._\n`, 'utf8');
    }
    if (opts.usageLine) this.writeUsageLine(meta.id, opts.usageLine); // t-583 S2
    ensureMineIgnore(dir); // keep settings.json / cursor / messages out of mempalace's index
    const cursor = join(dir, 'cursor.json');
    if (!existsSync(cursor)) this.writeJson(cursor, { lastProcessed: null });

    // upsert registry — spread the PRIOR entry first so a respawn preserves
    // fields the spawn `meta` doesn't carry, above all `sessionId`. Without this,
    // ensureAgent (which runs before the resume lookup in the pty:spawn handler)
    // would wipe the recorded session id, so `lastSession()` returns undefined and
    // `--resume` is never attached — i.e. every restart starts a fresh thread.
    // Validate the working directory at the source so a bad value is visible on
    // the roster (cwdValid) rather than silently spawning into a nonexistent dir.
    // Store the EXPANDED cwd, never the raw `~/…` the user typed — the registry is
    // read by hooks, the roster and the worker watcher, none of which run a shell.
    const cwd = this.cwdValidity(meta.cwd);
    reg.agents[meta.id] = {
      ...prev,
      ...meta,
      capabilities: meta.capabilities ?? prev?.capabilities ?? [],
      role,
      status: 'idle',
      cwdValid: cwd.valid,
      // A (re)spawn always means a live terminal — clear any prior archived flag.
      archived: false,
      disconnected: false, // t-545: a reconnect clears the boot sweep's mark
      lastSeen: Date.now()
    };
    if (meta.isGod) reg.godId = meta.id;
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    // ensureHive() above ran BEFORE this write, so on the god's own first spawn
    // it could not know which engine the orchestrator would be. Refresh now that
    // the registry says, or a new god reads the previous god's engine until the
    // next bootstrap.
    if (meta.isGod) this.writeCommandsMd(root);

    this.appendLog({ kind: 'spawn', agentId: meta.id, name: meta.name, isGod: !!meta.isGod });
    // Only logs on an invalid cwd (rare) — not a per-spawn line, so no log spam.
    if (!cwd.valid) {
      this.appendLog({ kind: 'cwd_invalid', agentId: meta.id, cwd: meta.cwd, issue: cwd.issue });
    }
    this.commit(`hive: register ${meta.id}`);

    const env: Record<string, string> = {
      AGENT_ID: meta.id,
      AGENT_NAME: meta.name,
      HIVE_ROOT: root,
      AGENT_DIR: dir
    };
    // The bundled-node launcher, so an agent can run the hive's .cjs helpers (KG
    // CLI, Slack reply helper) even when `node` is not on its PATH. Invoking the
    // Electron binary directly would open a second app window, so this must stay
    // the wrapper path and never process.execPath.
    //
    // Kept as an env var for agent CONVENIENCE and for anything that reads it
    // programmatically — but agent-facing TEXT no longer references it by name:
    // `$HIVE_NODE` is POSIX-only syntax and expands to nothing under cmd.exe /
    // PowerShell, so every such instruction was dead on a Windows floor. Commands
    // we write for an agent to run bake `nodeCommand()`'s absolute path instead.
    env.HIVE_NODE = this.nodeCommand();
    // Generic light/dark hint for TUIs that paint their own background. The app
    // defaults to light but every agent CLI assumed a dark terminal, so Crush and
    // OpenCode looked pasted into a light window. COLORFGBG is the classic
    // "fg;bg" convention (rxvt/konsole) that lipgloss/termenv fall back to when
    // an OSC 11 query gets no answer. Claude Code gets the same hint through its
    // per-session settings.json (hookSettings); Crush and OpenCode through their
    // per-agent config dirs below. A running TUI does not re-read this: new
    // agents pick up the current theme, running ones keep the one they started with.
    if (opts.theme) env.COLORFGBG = opts.theme === 'dark' ? '15;0' : '0;15';

    const claudeProvider = isClaudeProvider(meta.provider ?? 'claude');

    // Non-hive-aware providers (Antigravity's `agy`, OpenAI's `codex`, xAI's
    // `grok`) don't
    // understand Claude Code's flags (no `--append-system-prompt`, no telemetry,
    // no `--settings`). Instead: (1) the hive identity+protocol rides in as the
    // session's INITIAL prompt — the closest thing to `--append-system-prompt`
    // these CLIs offer (after the first turn the session continues normally); and
    // (2) lifecycle hooks are wired via the preset's `hookBridge` below. Together
    // that makes a Gemini/Codex worker a full hive citizen — live status — without
    // Claude installed at all. (t-792: this said "live status + Stop→inbox-drain".
    // The drain was removed from HookServer's Stop branch — unread mail is never turned into a
    // forced continuation at Stop — so that half was a promise nothing kept, for
    // Claude as much as for these CLIs.)
    //
    // How the prompt rides in differs by CLI:
    //  - agy takes it under a flag (`agy -i "<prompt>"`) → push [flag, prompt].
    //  - codex/grok take it POSITIONALLY (`codex|grok "<prompt>"`) → push the
    //    bare prompt as a trailing arg (node-pty passes argv literally, so it
    //    arrives as one positional argument after codex's own flags).
    if (!isHiveAwareProvider(meta.provider)) {
      const preset = providerPreset(meta.provider ?? 'claude');
      const flag = preset.initialPromptFlag;
      const prompt = this.injectedPrompt(meta, dir, root, opts.semanticMemory ?? false, opts.knowledgeGraph ?? false, opts.kgCliPath, opts.plan);
      // agy, codex, and grok expose a Claude-style lifecycle-hook surface, so each
      // gets the SAME live status Claude does — selected by the preset's `hookBridge`.
      // (t-792: "+ Stop→inbox-drain" removed from this sentence; see above.)
      // agy needs a translating shim (its hook stdin/stdout
      // shape differs from Claude's); codex reuses the Claude `cth-hook` shim
      // verbatim (its hook payload + response contract are already Claude-shaped)
      // and is isolated to a per-agent CODEX_HOME so the user's global Codex
      // configuration is never mutated. Both share the HIVE_SOCK wiring below.
      const preArgs: string[] = [];
      let degraded: string | undefined;
      // Dispatch on the structured bridge descriptor (the foundation's `bridgeOf`
      // derives {kind:'hooks'} from the legacy `hookBridge` for agy/codex, and
      // returns the explicit {kind:'proxy'} for qwen). Two ways a hookless CLI
      // becomes a hive citizen:
      //   - 'hooks' → install a config-file hook shim (agy translator / codex verbatim).
      //   - 'proxy' → spawn a loopback reverse-proxy sidecar that observes the CLI's
      //               LLM traffic and SYNTHESIZES the same HIVE_SOCK payloads.
      const desc = bridgeOf(meta.provider);
      const sock = this.sockPath();
      if (desc && sock) {
        env.HIVE_SOCK = sock;
        try {
          if (desc.kind === 'hooks') {
            if (desc.shim === 'agy') this.installAgyHooks();
            else if (desc.shim === 'codex') {
              env.CODEX_HOME = this.installCodexHooks(dir, meta.id, meta.account);
              // Codex refuses to run hooks from a config dir without persisted
              // "hook trust" (normally an interactive gate). Our hooks.json is
              // hive-authored inside an isolated CODEX_HOME, so we bypass that gate
              // for this automated spawn — the flag's documented use ("automation
              // that already vets hook sources"). Without it the hooks silently
              // never fire. Must precede the positional prompt.
              preArgs.push('--dangerously-bypass-hook-trust');
              // Auto mode keeps codex's OS sandbox (`-a never -s workspace-write`,
              // agentProvider.ts). workspace-write only covers cwd, so the agent
              // folder (inbox/.done, memory.md, outbox) and the shared hive root
              // (research deliverables, the board for god) are added as extra
              // writable roots. Harmless outside auto mode.
              for (const d of this.sandboxWritableDirs(meta, dir, root, opts.extraWritableDirs)) preArgs.push('--add-dir', d);
            }
            else if (desc.shim === 'pi') {
              // Pi (earendil-works) has a rich pi.on(event) lifecycle. We drop a
              // bundled extension into a PER-AGENT PI_CODING_AGENT_DIR (so the user's
              // global ~/.pi is never touched) that posts cth-hook-shaped payloads to
              // HIVE_SOCK on tool_call/agent_end and auto-approves tools when the floor
              // is in auto mode. HIVE_AUTO_APPROVE (set in spawnAgentCore from
              // config.autoMode) gates the auto-allow — Pam guardrail #5.
              // LIVE-UNVERIFIED: the exact extension API surface needs BYOK keys to
              // prove; the renderer idle inbox-wake nudge is the guaranteed drain.
              env.PI_CODING_AGENT_DIR = this.installPiHooks(dir);
            }
            else if (desc.shim === 'opencode') {
              // OpenCode (anomalyco/opencode) has no Claude-shaped Stop hook, but its
              // plugin API exposes a real session.idle event (god Decision 1). We drop
              // a bundled plugin into a PER-AGENT OPENCODE config dir that posts
              // HIVE_SOCK payloads on tool.execute.before/after + session.idle — the
              // same Stop→drain semantics, provider-agnostic, no traffic interception.
              // LIVE-UNVERIFIED (plugin auto-load + session.idle firing); the renderer
              // idle inbox-wake nudge is the guaranteed drain fallback.
              env.OPENCODE_CONFIG_DIR = this.installOpenCodePlugin(dir, opts.theme);
            }
            else if (desc.shim === 'gemini') {
              // Point only this worker at a per-agent system settings file so
              // the bridge is trusted and ~/.gemini/settings.json stays untouched.
              env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = this.installGeminiHooks(dir);
            }
            else if (desc.shim === 'grok') this.installGrokHooks();
            else if (desc.shim === 'kimi') {
              // Per-agent KIMI_CODE_HOME (the CODEX_HOME analogue: kimi resolves its
              // data dir as `homeDir ?? KIMI_CODE_HOME ?? ~/.kimi-code`), so the
              // user's own kimi config, sessions and TUI prefs are never mutated.
              const kimiHome = this.installKimiHooks(dir);
              env.KIMI_CODE_HOME = kimiHome.home;
              // A half-installed bridge used to be a console.error and nothing
              // else: the spawn went ahead with canReceiveInbox true and no shim.
              // Same loudness as the proxy-bind failure below, for the same
              // reason — the operator has to be able to see it from the floor.
              if (kimiHome.error) {
                degraded = mainT('mainUi.degradedKimi', { name: meta.name, error: kimiHome.error });
                this.appendLog({ kind: 'bridge-degraded', agentId: meta.id, name: meta.name, provider: meta.provider, shim: 'kimi', error: kimiHome.error });
                this.markDegraded({ agentId: meta.id, name: meta.name, reason: 'kimi-hooks', message: degraded });
              }
            }
          } else if (desc.kind === 'proxy') {
            // Stable per-spawn session id, stamped on every synthesized payload so
            // recordSession (registry resume key) and the cost ledger persist.
            const spawnTs = String(Date.now());
            const sessionId = `proxy-${meta.id}-${createHash('sha1').update(root + meta.id + spawnTs).digest('hex').slice(0, 12)}`;
            env.HIVE_PROXY_SESSION = sessionId;
            // The CLI normally reads its upstream base URL from `baseUrlEnv`; capture
            // the user's configured value as the sidecar's UPSTREAM, then point the
            // CLI at the loopback proxy instead. The Settings value comes in as
            // opts.proxyUpstream (never via process.env: t-461); without one, an
            // inherited env var, then the cloud default.
            const upstream = opts.proxyUpstream || process.env[desc.baseUrlEnv]
              || (desc.api === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1');
            // A loopback bind on port 0 fails only transiently (a busy moment, a
            // slow sidecar start past the 4s ceiling), so try a few times before
            // giving up: without this ONE bad moment at spawn cost the agent its
            // hive events for the whole session.
            const port = await this.startProxyBridgeWithRetry(meta.id, { sock, sessionId, api: desc.api, upstream });
            // Only redirect the CLI through the proxy if the sidecar actually bound a
            // port. On failure leave routing untouched → the CLI talks to its real
            // upstream directly (degraded: no synthesized hive events, but it still
            // runs). Deliberate degradation is fine; SILENT degradation is not, so
            // the failure goes to log.jsonl, the renderer and the spawn result.
            if (port > 0) {
              const loopback = `http://127.0.0.1:${port}`;
              if (meta.provider === 'crush') {
                // Crush has NO base-URL env override, so the generic env-rewrite is a
                // no-op for it. Route it instead via a per-agent CRUSH_GLOBAL_CONFIG
                // whose chosen provider's base_url points at the loopback proxy
                // (installCrushConfig — sibling of installCodexHooks). `upstream`
                // (captured above from the inert sentinel env or cloud default) is the
                // proxy's real target. Per-agent CRUSH_GLOBAL_DATA isolates session
                // state from the user's global ~/.config/crush.
                const crush = this.installCrushConfig(dir, loopback, desc.api, opts.theme);
                env.CRUSH_GLOBAL_CONFIG = dir;
                env.CRUSH_GLOBAL_DATA = crush.data;
              } else {
                env[desc.baseUrlEnv] = loopback;
              }
            }
            else {
              degraded = mainT('mainUi.degradedProxy', { name: meta.name, n: PROXY_BIND_ATTEMPTS });
              console.error(`[hive] proxy bridge for ${meta.id} did not bind — spawning without hive events`);
              this.appendLog({ kind: 'proxy-degraded', agentId: meta.id, name: meta.name, provider: meta.provider, attempts: PROXY_BIND_ATTEMPTS });
              this.markDegraded({ agentId: meta.id, name: meta.name, reason: 'proxy-bind', message: degraded });
            }
          }
        } catch (e) { console.error(`[hive] install ${desc.kind} bridge failed:`, e); }
      }
      // Inject the protocol text whichever way the CLI accepts it.
      // type-into-tui (Crush): the bare TUI reads a positional as a Cobra subcommand
      // → `Unknown command`. So DROP the positional and hand the protocol back as
      // seedPrompt; the renderer types it into the TUI after boot (ondev-b).
      const deg = degraded ? { degraded } : {};
      if (preset.seedDelivery === 'type-into-tui') return { args: [...preArgs], env, seedPrompt: prompt, ...deg };
      // agent-file (Kimi): NEITHER a flag nor a positional works — a positional dies
      // with `unknown command 'You are…'` (Commander root) and `-p` is print mode,
      // which exits per turn. The protocol goes in as a frontmatter+Markdown agent
      // definition and we pass the PATH. If the file cannot be written (the only
      // known cause: an agent id kimi's parser rejects), spawn bare but say so —
      // a worker with no protocol does not know it has an inbox, and that must not
      // be silent.
      if (preset.seedDelivery === 'agent-file') {
        const agentFile = this.installKimiAgentFile(dir, meta, prompt);
        if (agentFile.path) return { args: [...preArgs, '--agent-file', agentFile.path], env, ...deg };
        // The message carries the REASON the writer measured. It used to state
        // one cause ("its agent id is not kebab-case") for every failure,
        // including the ones that were not that — an explanation asserted rather
        // than observed, in the message whose whole job is to explain.
        return {
          args: [...preArgs],
          env,
          // Keep any bridge-install failure alongside this one: two things
          // broke, and dropping the first would hide it from the floor even
          // though it is in log.jsonl.
          degraded: [
            degraded,
            mainT('mainUi.degradedNoProtocol', { name: meta.name, reason: agentFile.reason ?? '' })
          ].filter(Boolean).join(' ')
        };
      }
      // If a provider somehow exposes neither a flag nor a positional prompt, spawn bare.
      if (flag) return { args: [...preArgs, flag, prompt], env, ...deg };
      if (preset.positionalInitialPrompt) return { args: [...preArgs, prompt], env, ...deg };
      return { args: preArgs, env, ...deg };
    }

    // t-2029: on Windows, every LIVE claude session's own auto-updater fires an
    // `npm install -g` roughly every 30 minutes — and with several claude agents
    // running at once, one agent's updater can hit EBUSY against the OTHER agents'
    // claude.exe still in use, leaving a half-written claude.cmd behind forever
    // (winPath.ts's broken-shim detection; t-2028). Upgrades are a decision a human
    // makes with the floor stopped, never something a live agent should trigger on
    // its own. Windows only, deliberately: this is the platform that actually
    // broke, and POSIX's own update path doesn't lock its running binary the same
    // way `claude.exe` does.
    if (claudeProvider && process.platform === 'win32') {
      env.DISABLE_AUTOUPDATER = '1';
    }
    // Stage 7A — first-party Claude Code telemetry → the embedded loopback OTLP
    // collector (telemetry.ts). Pure env, no --settings change. Only injected
    // for Claude Code once the collector is up (otelEndpoint set), so telemetry-
    // off installs and non-Claude providers spawn exactly as before.
    if (claudeProvider && this._otelEndpoint) {
      env.CLAUDE_CODE_ENABLE_TELEMETRY = '1';
      env.OTEL_METRICS_EXPORTER = 'otlp';
      env.OTEL_LOGS_EXPORTER = 'otlp';
      env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
      env.OTEL_EXPORTER_OTLP_ENDPOINT = this._otelEndpoint;
      env.OTEL_METRIC_EXPORT_INTERVAL = '5000'; // 5s — near-live without spamming
      env.OTEL_LOGS_EXPORT_INTERVAL = '2000';
      env.OTEL_RESOURCE_ATTRIBUTES = `agent.id=${meta.id},agent.name=${meta.name}`;
    }
    const args: string[] = [];
    if (!claudeProvider) return { args, env };

    args.push('--append-system-prompt', this.injectedPrompt(meta, dir, root, opts.semanticMemory ?? false, opts.knowledgeGraph ?? false, opts.kgCliPath, opts.plan));

    // Phase 1 — autonomy: attach lifecycle hooks via --settings (no edits to the
    // user's repo) so the agent reports activity and drains its inbox on Stop.
    const sock = this.sockPath();
    const shim = this.shimPath();
    if (sock && shim) {
      env.HIVE_SOCK = sock;
      const settingsPath = join(dir, 'settings.json');
      this.writeJson(settingsPath, this.hookSettings(shim, meta.cwd, opts.mcpDefaults, opts.theme, this.sandboxWritableDirs(meta, dir, root, opts.extraWritableDirs)));
      args.push('--settings', settingsPath);
    }
    return { args, env };
  }

  /** Update the durable job string (hire role) without respawning. Refreshes
   *  registry.json + identity.md so the floor editor and the hive stay aligned. */
  /** t-583 S2: keep ONE "Plan & usage window" line in an agent's memory.md, right
   *  under its `# Memory …` title — the header, which reflect.ts (condense) keeps
   *  verbatim, so a condense never drops it. Replaced in place, never duplicated (a
   *  copy found anywhere else in the file is removed). Returns true when written. */
  writeUsageLine(id: string, line: string): boolean {
    try {
      const p = join(this.agentDir(id), 'memory.md');
      if (!existsSync(p)) return false;
      const place = (text: string): string => {
        const lines = text.split('\n').filter((l) => !l.startsWith(USAGE_LINE_PREFIX));
        lines.splice(lines[0]?.startsWith('# ') ? 1 : 0, 0, line);
        return lines.join('\n');
      };
      let text = readFileSync(p, 'utf8');
      let next = place(text);
      if (next === text) return false;
      // t-583 S2b (Kelly's review): the agent appends to this file itself — re-read just
      // before writing and, if it changed meanwhile, place the line on the newer text.
      const latest = readFileSync(p, 'utf8');
      if (latest !== text) { text = latest; next = place(text); if (next === text) return false; }
      atomicWrite(p, next); // temp → fsync → rename: a crash can never leave memory.md empty
      return true;
    } catch {
      return false;
    }
  }

  patchAgentRole(id: string, role: string): { ok: boolean; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, error: 'hive disabled' };
    const next = role.trim();
    if (!next) return { ok: false, error: 'empty role' };
    try {
      const reg = this.registry();
      const agent = reg.agents[id];
      if (!agent) return { ok: false, error: 'unknown agent' };
      if (agent.role === next) return { ok: true };
      agent.role = next;
      agent.lastSeen = Date.now();
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      writeFileSync(join(this.agentDir(id), 'identity.md'), this.identityText(agent), 'utf8');
      this.appendLog({ kind: 'role', agentId: id, role: next });
      this.commit(`hive: role ${id}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Flip an agent's archived flag and persist the registry. Closing a terminal
   * tab archives the agent (retained + flagged, NOT deleted); a (re)spawn clears
   * it. No-op if the agent isn't registered or the flag is already set the way
   * asked. Best-effort — never throws, so a dying PTY/kill handler can't crash.
   */
  setArchived(id: string, archived: boolean): void {
    const root = this.root();
    if (!root) return;
    try {
      const reg = this.registry();
      const agent = reg.agents[id];
      if (!agent || agent.archived === archived) return;
      agent.archived = archived;
      agent.lastSeen = Date.now();
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'archive', agentId: id, archived });
      // t-2159 F12: an agent leaving the floor gives its open cards and unread mail back.
      if (archived) this.releaseRetiredAgent(id, 'archived');
      this.commit(`hive: ${archived ? 'archive' : 'unarchive'} ${id}`);
    } catch { /* best-effort — never crash a lifecycle handler */ }
  }

  /** t-545: the boot sweep's mark (disconnectSweep.ts) for agents with no live PTY at
   *  startup, instead of archiving them. ONE registry write and ONE log event for the
   *  whole set; ensureAgent clears it. Never touches `archived`. Best-effort. */
  markDisconnected(ids: string[]): void {
    const root = this.root();
    if (!root) return;
    try {
      const reg = this.registry();
      const marked = ids.filter((id) => reg.agents[id] && !reg.agents[id].disconnected);
      if (marked.length === 0) return;
      for (const id of marked) reg.agents[id].disconnected = true;
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'disconnect', agentIds: marked, count: marked.length });
    } catch { /* best-effort — never crash the boot */ }
  }

  /** t-620 S3: idempotent boot migration — a persisted `role` that is actually
   *  a transient/placeholder caption (the hire flow's "a fresh harness"
   *  default, or a status word like "idle" that leaked in via an old build)
   *  is cleared, never a real durable job. Safe to run every boot: once a role
   *  is cleared there is nothing left to re-clear next time. writeFleetSnapshot
   *  fills the gap with a disk-derived `profile` string instead. */
  migrateTransientRoles(): string[] {
    const root = this.root();
    if (!root) return [];
    try {
      const reg = this.registry();
      const ids = Object.entries(reg.agents)
        .filter(([, a]) => a.role && !isDurableRole(a.role))
        .map(([id]) => id);
      if (ids.length === 0) return ids;
      for (const id of ids) delete reg.agents[id].role;
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'role-migrated', agentIds: ids, count: ids.length });
      return ids;
    } catch {
      return [];
    }
  }

  /** t-496: forget an agent in the registry, the direct delete. Its folder is
   *  not touched here; main/agentDelete.ts decides that, after the roster backup. */
  removeAgentRecord(id: string): void {
    this.clearDegraded(id); // t-392d: a deleted agent is not degraded anymore
    const root = this.root();
    if (!root) return;
    const reg = this.registry();
    if (!reg.agents[id]) return;
    // t-2159 F12: BEFORE the entry goes (the release reads the registry for senders) and
    // before agentDelete.ts may remove the folder (the inbox must still be readable).
    this.releaseRetiredAgent(id, 'deleted');
    delete reg.agents[id];
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    this.appendLog({ kind: 'delete', agentId: id });
  }

  /**
   * Change an agent's display name without changing its durable identity.
   * The registry key, agent directory, session id, and every mailbox path remain
   * keyed by `id`; only the human-facing name is updated.
   *
   * `fleet.json` is patched in the same operation so god's next prompt receives
   * the new name immediately rather than waiting for the periodic fleet refresh.
   */
  /**
   * Put an agent on hold, or take it off, and tell Michael immediately.
   *
   * `fleet.json` is patched in the same operation for the same reason
   * `renameAgent` does it: god's roster is injected from that file on its next
   * prompt, and waiting up to 8s for the periodic refresh means one more
   * dispatch can still land on someone the human has just claimed.
   */
  setAgentHold(id: string, hold: boolean): { ok: boolean; onHold?: boolean; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
    try {
      const reg = this.registry();
      const agent = reg.agents[id];
      if (!agent) return { ok: false, error: 'Agent not found' };
      if (!!agent.onHold === hold) return { ok: true, onHold: hold };

      agent.onHold = hold;
      this.atomicWriteJson(join(root, 'registry.json'), reg);

      const fleetPath = join(root, 'fleet.json');
      if (existsSync(fleetPath)) {
        try {
          const fleet = this.readJson<{ agents?: Array<{ id?: string; onHold?: boolean }> }>(fleetPath, {});
          if (Array.isArray(fleet.agents)) {
            const row = fleet.agents.find((candidate) => candidate.id === id);
            if (row) { row.onHold = hold; this.atomicWriteJson(fleetPath, fleet); }
          }
        } catch { /* fleet is a cache — the registry above is the record */ }
      }
      this.appendLog({ kind: 'agent-hold', id, onHold: hold });
      return { ok: true, onHold: hold };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  renameAgent(id: string, name: string): { ok: boolean; name?: string; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };

    const nextName = name.trim();
    if (!nextName) return { ok: false, error: 'Name is required' };

    try {
      const reg = this.registry();
      const agent = reg.agents[id];
      if (!agent) return { ok: false, error: 'Agent not found' };
      if (agent.name === nextName) return { ok: true, name: nextName };

      const previousName = agent.name;
      agent.name = nextName;
      this.atomicWriteJson(join(root, 'registry.json'), reg);

      // fleet.json is ephemeral and may not exist yet. When it does, keep its
      // display name in lockstep with the registry so rosterContext() is fresh.
      const fleetPath = join(root, 'fleet.json');
      if (existsSync(fleetPath)) {
        try {
          const fleet = this.readJson<{ agents?: Array<{ id?: string; name?: string }> }>(fleetPath, {});
          if (Array.isArray(fleet.agents)) {
            const row = fleet.agents.find((candidate) => candidate.id === id);
            if (row) {
              row.name = nextName;
              this.atomicWriteJson(fleetPath, fleet);
            }
          }
        } catch { /* periodic snapshot will repair a malformed/stale fleet file */ }
      }

      this.appendLog({ kind: 'rename', agentId: id, previousName, name: nextName });
      this.commit(`hive: rename ${id}`);
      return { ok: true, name: nextName };
    } catch {
      return { ok: false, error: 'Could not rename agent' };
    }
  }

  /**
   * Persist the agent's Claude Code session_id (Lane A #6.6a). Captured from hook
   * payloads; written only when it actually changes (a new session), so this is a
   * no-op on the vast majority of hook events. The id is the `--resume` key for
   * idempotent resume after a crash/restart AND the accounting/dedup key for cost
   * samples. Best-effort — never throws into a hook handler.
   *
   * `fillOnly` (t-586): the caller may SET an empty key but never REPLACE one. The
   * OTel sample is such a caller: a `claude --resume <id>` process reports its own
   * startup id as OTel `session.id` (a session with no transcript), while its hooks
   * carry the resumed id. Letting the sample replace the key sent the next restart
   * to a `--resume` that could not seed, i.e. a fresh session.
   */
  recordSession(agentId: string, sessionId: string, opts?: { fillOnly?: boolean }): void {
    const root = this.root();
    if (!root || !sessionId) return;
    try {
      const reg = this.registry();
      const agent = reg.agents[agentId];
      if (!agent || agent.sessionId === sessionId) return; // unknown agent or unchanged → no write
      if (opts?.fillOnly && agent.sessionId) return; // a recorded resume key is the hooks' to change
      agent.sessionId = sessionId;
      agent.lastSeen = Date.now();
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'session', agentId, sessionId });
      this.commit(`hive: session ${agentId}`);
    } catch { /* best-effort — never crash a hook handler */ }
  }

  /** The last known session_id for an agent, or undefined. Used to build a
   *  `claude --resume <id>` spawn so a restarted agent resumes its thread. */
  lastSession(agentId: string): string | undefined {
    return this.registry().agents[agentId]?.sessionId;
  }

  /** The Claude account (profile id) the registry recorded for this agent — the
   *  spawn's fallback when the caller did not say (t-480). */
  registeredAccount(agentId: string | undefined): string | undefined {
    return agentId ? this.registry().agents[agentId]?.account : undefined;
  }

  /** Claude Code settings that route every relevant hook through the shim, plus
   *  (W3) the default MCP bundle merged into this PER-SESSION settings file. cwd
   *  scopes the filesystem/git servers; cfg (the consent map) gates which servers
   *  are written. Claude-only — this is invoked solely on the Claude spawn path. */
  /**
   * Directories a sandboxed agent may write BESIDES its cwd: its own agent
   * folder (hive housekeeping) and the hive root (research deliverables; the
   * board and tasks.json for god; outbox delivery is done by main, not the agent).
   * This is what lets auto mode keep the OS sandbox on — the old full-bypass
   * posture existed only because these paths sit outside the project cwd.
   */
  private sandboxWritableDirs(meta: AgentMeta, dir: string, root: string, extra?: string[]): string[] {
    const out = [dir, root, ...(extra ?? [])].filter((d) => typeof d === 'string' && d.length > 0);
    return Array.from(new Set(out));
  }

  private hookSettings(shim: string, cwd: string, cfg: McpDefaultsMap, theme?: 'light' | 'dark', writableDirs: string[] = []): unknown {
    // Bundled node, NOT bare `node` — see nodeLauncherPath(). Claude runs each of
    // these through `sh -c` with a stripped PATH, where `node` is often absent.
    const cmd = this.nodeRun(shim);
    const entry = (matcher?: string) => ({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: 'command', command: cmd }]
    });
    const mcpServers = this.buildDefaultMcpServers(cwd, cfg);
    return {
      // Match the TUI's truecolor palette to the harness terminal theme —
      // PER SESSION, so the user's global Claude theme (their own terminals
      // outside the app) is never touched.
      //
      // 'auto', not the literal light/dark. Pinning the value matched the theme at
      // SPAWN and then ignored every change: Claude Code supports DEC 2031 theme
      // notifications, but a pinned theme has nothing to reconsider, so flipping
      // the app left a running agent painting its message blocks in the old
      // palette (black highlight on a cream terminal). 'auto' is the value that
      // listens. The terminal reports the current theme the moment the CLI enables
      // 2031, so startup still matches without pinning anything.
      ...(theme ? { theme: 'auto' } : {}),
      // W3 — default skills/MCP bundle. Written into the PER-SESSION settings file
      // only (never ~/.claude), so the user's own MCP servers are never clobbered;
      // Claude merges this additively. Omitted entirely when empty so a settings
      // file with no enabled servers is unchanged from before.
      ...(Object.keys(mcpServers).length ? { mcpServers } : {}),
      // The status line gets the session status JSON after every response —
      // including context_window.{total_input_tokens,context_window_size},
      // the only clean programmatic source for the session's REAL context
      // window. The shim prints a compact in-terminal gauge and forwards the
      // payload to the harness (agent-card context gauge, exact limit).
      statusLine: { type: 'command', command: `${cmd} --status`, padding: 0 },
      // Native OS sandbox for Bash subprocesses (macOS Seatbelt / Linux bubblewrap).
      // Auto mode spawns with `--permission-mode bypassPermissions`, which only
      // silences PROMPTS; the sandbox is a separate, opt-in layer that was never
      // switched on. Verified live (claude 2.1.239): with this block, bypass mode
      // still writes cwd and the listed dirs but `touch $HOME/x` fails with
      // "Operation not permitted". Two layers are needed: `sandbox.filesystem`
      // governs Bash children, `permissions.additionalDirectories` governs the
      // Edit/Write tools; with only one the agent deadlocks on its own inbox.
      // failIfUnavailable stays false: a platform without a sandbox (Windows)
      // runs as before rather than refusing to spawn.
      ...(writableDirs.length
        ? {
            sandbox: { enabled: true, filesystem: { allowWrite: writableDirs } },
            permissions: { additionalDirectories: writableDirs }
          }
        : {}),
      hooks: {
        Stop: [entry()],
        SubagentStop: [entry()],
        PreToolUse: [entry('*')],
        PostToolUse: [entry('*')],
        UserPromptSubmit: [entry()],
        Notification: [entry()],
        SessionStart: [entry()],
        // #5C: surface mid-`/compact` so an agent boxing up its context reads as
        // 'compacting' on the floor instead of looking frozen.
        PreCompact: [entry()],
        PostCompact: [entry()]
      }
    };
  }

  /**
   * W3 — build the per-agent `mcpServers` map from the default catalog. Includes a
   * server only when it's enabled (catalog ∩ consent), scopes filesystem/git to the
   * agent cwd (never whole-disk), and namespaces every id `munder-<id>` so a server
   * of the same name in the user's own ~/.claude is never clobbered. A write/secret
   * server is included ONLY on an explicit `enabled:true` consent — never via a
   * default — so a malformed/partial config can't silently arm a keyed server.
   */
  private buildDefaultMcpServers(
    cwd: string,
    cfg: McpDefaultsMap
  ): Record<string, { command: string; args: string[]; env?: Record<string, string> }> {
    const out: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {};
    for (const e of MCP_CATALOG) {
      const consented = cfg?.[e.id]?.enabled;
      const enabled = consented ?? e.defaultEnabled;
      if (!enabled) continue;
      // Defense-in-depth: a write/secret server requires an EXPLICIT opt-in; it can
      // never ride in on a default (the catalog already ships these OFF, but this
      // guards a hand-edited/partial mcpDefaults map too).
      if (e.tier !== 'safe-readonly' && consented !== true) continue;
      // mcpLaunchSpec replaces the `<cwd>` placeholder (filesystem/git) with the agent cwd,
      // so these stay strictly workspace-scoped, and omits an empty env value so a token
      // the user already exports is inherited, not blanked (t-615b).
      out[`munder-${e.id}`] = mcpLaunchSpec(e, cwd);
    }
    return out;
  }

  /**
   * W3 — refresh an agent's bundled skills from the app-resources `skills/` dir.
   * Mirrors `identity.md`: overwritten every spawn so the shipped safe set tracks
   * the app. Best-effort and fully tolerant — a missing/empty source dir is a no-op
   * (Kevin populates the resource dir in lp-manifest), and any IO error is swallowed
   * so skill provisioning can never block a spawn.
   */
  private copyBundledSkills(srcDir: string, destDir: string): void {
    try {
      if (!existsSync(srcDir)) return;
      const copyTree = (from: string, to: string): void => {
        const entries = readdirSync(from, { withFileTypes: true });
        if (!entries.length) return;
        mkdirSync(to, { recursive: true });
        for (const ent of entries) {
          const s = join(from, ent.name);
          const d = join(to, ent.name);
          if (ent.isDirectory()) copyTree(s, d);
          else if (ent.isFile()) copyFileSync(s, d);
        }
      };
      copyTree(srcDir, destDir);
    } catch (e) { console.error('[hive] copyBundledSkills failed:', e); }
  }

  /**
   * t-762 B3 — the THIRD-PARTY half of an agent's skills: copy the ones the user turned on, and take
   * back the ones they did not. Everything under `srcDir` is third-party by construction (it is a
   * separate shipped directory), so a catalog that cannot be read removes them all rather than
   * letting them through: there is no id left to have consented to.
   *
   * The removal is the dangerous half, so it is anchored twice (Ryan's first pass on fa7bc2c): the
   * agent's skills dir must still RESOLVE inside the agent's own directory — a symlinked
   * `.claude/skills` pointing at the user's work would otherwise have its target deleted — and each
   * entry must be a real directory inside that resolved root, never a link, which is unlinked instead
   * of being followed.
   */
  private syncVendoredSkills(
    srcDir: string,
    destDir: string,
    agentDir: string,
    index: ReadonlyMap<string, string>,
    consent?: { [id: string]: { enabled: boolean } }
  ): void {
    try {
      if (!existsSync(srcDir)) return;
      const realAgentDir = realpathLoose(agentDir);
      const realDest = existsSync(destDir) ? realpathLoose(destDir) : null;
      // A skills dir that resolves outside the agent (a link someone put there) is not ours to delete in.
      const mayRemove = realDest !== null && isInside(realAgentDir, realDest);
      for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const dest = join(destDir, ent.name);
        if (vendoredSkillAction(ent.name, index, consent) === 'copy') {
          this.copyBundledSkills(join(srcDir, ent.name), dest);
          continue;
        }
        if (!mayRemove || !existsSync(dest)) continue;
        try {
          const st = lstatSync(dest);
          if (st.isSymbolicLink()) { unlinkSync(dest); continue; } // unlinked, never followed
          if (!st.isDirectory()) continue;
          const realEntry = realpathLoose(dest);
          if (realEntry !== join(realDest as string, ent.name) || !isInside(realDest as string, realEntry)) continue;
          rmSync(dest, { recursive: true, force: true });
        } catch (e) { console.error('[hive] could not take back a disabled third-party skill:', e); }
      }
    } catch (e) { console.error('[hive] syncVendoredSkills failed:', e); }
  }

  /**
   * W1 — start a proxy-bridge sidecar for a hookless proxy-tier agent (qwen).
   * Spawns `<root>/bin/hive-proxy.cjs` under Node, which binds a loopback port and
   * reports it back as a one-line `{"port":N}` on stdout. Resolves the bound port
   * (or 0 on failure, so the caller degrades gracefully without redirecting the
   * CLI). Idempotent: any prior sidecar for the agent is killed first, so a respawn
   * never leaks a listener. Tracked in `proxyChildren` for teardown.
   */
  /** startProxyBridge with a short retry ladder. Every attempt kills the previous
   *  sidecar first (startProxyBridge is idempotent), so a retry never leaks a
   *  listener. Resolves the bound port, or 0 once every attempt has failed. */
  private async startProxyBridgeWithRetry(
    agentId: string,
    cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string }
  ): Promise<number> {
    for (let attempt = 1; attempt <= PROXY_BIND_ATTEMPTS; attempt++) {
      const port = await this.startProxyBridge(agentId, cfg);
      if (port > 0) return port;
      if (attempt < PROXY_BIND_ATTEMPTS) {
        console.warn(`[hive] proxy bridge for ${agentId} did not bind (attempt ${attempt}/${PROXY_BIND_ATTEMPTS}), retrying`);
        await new Promise((r) => setTimeout(r, PROXY_BIND_BACKOFF_MS[attempt - 1] ?? 1000));
      }
    }
    return 0;
  }

  private startProxyBridge(
    agentId: string,
    cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string }
  ): Promise<number> {
    this.stopProxyBridge(agentId);
    const script = this.proxyShimPath();
    if (!script) return Promise.resolve(0);
    return new Promise<number>((resolve) => {
      let settled = false;
      const settle = (port: number): void => { if (!settled) { settled = true; resolve(port); } };
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, [script], {
          env: {
            ...process.env,
            // Run the .cjs under Electron's bundled Node, not as a second app window.
            ELECTRON_RUN_AS_NODE: '1',
            HIVE_SOCK: cfg.sock,
            AGENT_ID: agentId,
            UPSTREAM_BASE_URL: cfg.upstream,
            HIVE_PROXY_SESSION: cfg.sessionId,
            HIVE_PROXY_API: cfg.api
          },
          // Read the port line from stdout; never inherit stdio (the sidecar must
          // never write into the agent's terminal or leak request bodies to a log).
          stdio: ['ignore', 'pipe', 'ignore']
        });
      } catch (e) {
        console.error(`[hive] startProxyBridge spawn failed for ${agentId}:`, e);
        return settle(0);
      }
      this.proxyChildren.set(agentId, child);
      let buf = '';
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (d: string) => {
        if (settled) return;
        buf += d;
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        try {
          const msg = JSON.parse(buf.slice(0, nl));
          if (typeof msg.port === 'number' && msg.port > 0) settle(msg.port);
          else settle(0);
        } catch { settle(0); }
      });
      child.on('error', () => settle(0));
      child.on('exit', () => {
        if (this.proxyChildren.get(agentId) === child) this.proxyChildren.delete(agentId);
        settle(0); // never hang the spawn if the sidecar dies before reporting
      });
      // Hard ceiling: if the sidecar never reports a port, degrade rather than hang.
      setTimeout(() => settle(0), 4000).unref?.();
    });
  }

  /** Kill the proxy sidecar for an agent, if any. Idempotent; never throws. */
  stopProxyBridge(agentId: string): void {
    const child = this.proxyChildren.get(agentId);
    if (!child) return;
    this.proxyChildren.delete(agentId);
    try { child.kill(); } catch { /* already gone */ }
  }

  /** Kill every live proxy sidecar (app quit). Best-effort. */
  stopAllProxyBridges(): void {
    for (const id of [...this.proxyChildren.keys()]) this.stopProxyBridge(id);
  }

  /**
   * Drain an agent's inbox for the Stop hook. Returns whether to block-to-continue
   * and the message text to feed back. Uses the per-agent cursor so a message is
   * surfaced exactly once (no infinite loop).
   *
   * t-684: NOT WIRED. Nothing in src/ calls this — the Stop hook that would have called it
   * was never built. It is UNFINISHED, not dead, and the distinction decides the repair:
   * `test/hive-windows-prompt.test.cjs:102` calls it and pins real behaviour (block===true,
   * and `reason` carrying native-separator inbox paths). Deleting it would delete a tested
   * mechanism, so the dead-code answer is the wrong one here. Whoever wires the Stop hook
   * gets a drain that already works and is already pinned; until then this docstring is the
   * only thing that says so, because the signature reads exactly like a live method.
   */
  drainForStop(agentId: string): { block: boolean; reason?: string } {
    const dir = this.agentDir(agentId);
    if (!existsSync(dir)) return { block: false };
    const cursorPath = join(dir, 'cursor.json');
    const cursor = this.readJson<{ lastProcessed: string | null }>(cursorPath, { lastProcessed: null });
    const fresh = this.inbox(agentId)
      .filter((m) => !cursor.lastProcessed || m.id > cursor.lastProcessed)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    if (fresh.length === 0) return { block: false };

    cursor.lastProcessed = fresh[fresh.length - 1].id;
    this.atomicWriteJson(cursorPath, cursor);
    this.appendLog({ kind: 'drain', agentId, count: fresh.length });

    const lines = fresh.map((m) => `- [from ${m.from}, ${m.act}] ${m.subject}: ${m.body}`).join('\n');
    const reason = [
      `You have ${fresh.length} new hive message(s) in your inbox. Address them before finishing:`,
      lines,
      // Native separators (join, not string-concatenated `/`) so a Windows agent is
      // handed a path its own shell/tools accept, not `C:\…\agents\god/inbox/`.
      `Open the files in ${join(dir, 'inbox')} for full detail, act on each, then move handled ones to ${join(dir, 'inbox', '.done')}. Reply via your outbox if a message requires it.`
    ].join('\n');
    return { block: true, reason };
  }

  // — agent-facing text —

  private identityText(meta: AgentMeta): string {
    const caps = (meta.capabilities ?? []).join(', ') || '—';
    return [
      `# ${meta.name} (${meta.id})`,
      '',
      `- Role: ${meta.role ?? (meta.isGod ? 'orchestrator (god)' : 'agent')}`,
      `- Capabilities: ${caps}`,
      `- Working directory: ${meta.cwd}`,
      meta.isGod ? '- You are the **god / orchestrator**. You run the floor — keep awareness of the whole team, delegate execution, and personally own only the important calls (decomposition, sign-offs, conflicts, integration), not the grunt work.' : '',
      meta.isGod ? '- Monitor the team with `fleet.json` (live per-agent status/tokens/cost/breaker) and `registry.json`; full command reference in `COMMANDS.md`. `claude agents` does NOT list your hive siblings.' : '',
      ''
    ].filter(Boolean).join('\n');
  }

  /**
   * The system-prompt prefix injected into every spawn via --append-system-prompt.
   *
   * 🔒 PROMPT-CACHE INVARIANT — keep this prefix VOLATILE-FREE. It interpolates
   * only values stable for an agent's whole lifetime (name, id, dir, root,
   * semanticMemory). Do NOT add dates, UUIDs, counters, board/registry state, or
   * any `Date.now()`-derived text here: a prefix that changes per spawn defeats
   * Anthropic's prompt cache (re-priming the whole system prompt every turn).
   * Volatile context belongs on the live channels — the inbox (hive messages) and
   * the PTY — never baked into this prefix. (Lane A #6.1.)
   *
   * 🪟 NO SHELL SYNTAX. Every path and command here is written the way the AGENT
   * will actually type it, on the platform it is running on. That rules out two
   * habits that were silently Windows-only breakage:
   *  - `$VAR` — POSIX-only. Under cmd.exe `$HIVE_NODE`/`$KG_CLI` expand to nothing
   *    and under PowerShell to an undefined variable, so those instructions were
   *    dead on every Windows floor. Bake the ABSOLUTE resolved path instead: it is
   *    platform-independent, needs no expansion, and stays prompt-cache-stable.
   *  - `'…' + '/inbox/'` — string-concatenating separators told a Windows agent to
   *    read `C:\Users\x\hive\agents\god/inbox/`. Use join() so the agent's own
   *    tooling gets a path it can pass straight to its shell.
   */
  private injectedPrompt(
    meta: AgentMeta,
    dir: string,
    root: string,
    semanticMemory: boolean,
    knowledgeGraph: boolean,
    kgCliPath?: string,
    plan?: AgentPlanFacts
  ): string {
    // Native-separator path helpers — see the 🪟 note above.
    const inDir = (...parts: string[]): string => join(dir, ...parts);
    const inRoot = (...parts: string[]): string => join(root, ...parts);
    // Resolved ONCE here, at THIS agent's own spawn — same prompt-cache-stable
    // shape as name/id/dir/root above it, not a live re-read on every turn.
    // Needed only for the PREP ASSISTANT persona below, which refers to god by
    // name in prose; god's own prompt already gets its name via `meta.name`.
    const godRegistry = meta.isAssistant ? this.registry() : null;
    const godNameForPrompt = godRegistry
      ? resolveGodName(godRegistry.agents[godRegistry.godId ?? 'god']?.name)
      : '';
    const ctxLine = 'LIVE CONTEXT: each agent row in the LIVE ROSTER carries a `ctx NN%` tag — its live context-window occupancy. Treat it as the real headroom signal when routing: prefer an agent with a LOW `ctx` for a big task; treat a HIGH `ctx` (near 100%) as busy rather than idle, even if the cumulative token count looks modest.';

    const memoryLine = semanticMemory
      // The palace location is named, not spelled as `$MEMPALACE_PALACE_PATH`:
      // `mempalace` reads that env var itself, and the POSIX `$` form was noise
      // (or an empty expansion) for a Windows agent that tried to use it literally.
      ? 'Semantic memory: the whole hive shares a searchable MemPalace at the path in your MEMPALACE_PALACE_PATH environment variable. To recall relevant past knowledge across the team, run `mempalace search "<query>"`; run `mempalace wake-up` at the start of a task for a memory digest. Your notes in memory.md are mined into the palace automatically — write durable facts there. An empty result is only trustworthy if no error line is printed: when mempalace prints an error (such as "Failed to apply logs", a Traceback, or a line starting "Error:"), treat the search as failed, not as "nothing found".'
      : '';
    // Enterprise Knowledge Graph (opt-in). Volatile-free: the bundled-node launcher
    // and the KG CLI are both fixed absolute paths for an install, so baking them
    // keeps the prefix prompt-cache-stable while making the command runnable in
    // cmd.exe/PowerShell as well as a POSIX shell.
    const hiveNode = this.nodeCommand();
    const kgCli = kgCliPath || (process.platform === 'win32' ? '%KG_CLI%' : '$KG_CLI');
    const knowledgeLine = knowledgeGraph
      ? `Enterprise knowledge: this organisation has a private Knowledge Graph of its own documents, policies, and business context. When a task needs that context — company-specific facts, house style, internal processes — query it instead of guessing: run \`"${hiveNode}" "${kgCli}" search "<query>"\` for ranked passages, \`"${hiveNode}" "${kgCli}" list\` to see what is available, and \`"${hiveNode}" "${kgCli}" get <id>\` for a full document. (That first path is the harness's bundled Node — use it instead of bare \`node\`, which may not be on your PATH.)`
      : '';
    // Item 13: state the build. Agents had no way to tell which version, or even
    // which KIND of build, they were running inside, so anything that varies
    // between a packaged app and a local dev run (umask being the one that bit
    // us) was invisible to every investigation.
    const rt = this.runtimeInfo();
    const runtimeLine = rt
      ? `RUNNING BUILD: Munder Difflin v${rt.version}, ${rt.packaged ? 'packaged app' : 'local dev build'}${rt.appPath ? `, from ${rt.appPath}` : ''}. Say this version if asked which one is running, and do not assume behaviour from an older one. A local dev build inherits the launching shell's environment (umask included) where a packaged app does not, so file modes and inherited env can legitimately differ between the two. \`log.jsonl\` records an \`app-start\` event on every launch, which is how you spot a restart or a build switch.`
      : '';
    // Item 11: god could not find the spawn queue. The mechanism has worked since
    // v0.4.4, but nothing told him it existed — the prompt said "spawn" without
    // saying how, COMMANDS.md and PROTOCOL.md did not mention it, and the only
    // description lived in a source comment. So he fell back to writing a hire
    // manifest, which needs a human to click confirm, and it looked like nothing
    // happened. Gated on the toggle: advertising a disabled path is worse than
    // saying nothing, and COMMANDS.md documents it either way for the case where
    // the operator turns it on after god was already running.
    const spawnQueueLine = meta.isGod && this.orchestratorMaySpawn()
      ? `SPAWNING A WORKER: you can start an ephemeral worker yourself by writing ONE JSON file into ${inRoot('spawn-requests')}/<id>.json. Required: \`objective\` (what the worker must do) and \`cwd\` (the repo it runs in). Optional: \`name\`, \`command\`, \`provider\`, \`model\`, \`isolate\` (default true = its own git worktree), \`tokenCap\`, and \`slack\` ({channel, thread_ts}) to route its failures back to a thread. The harness polls that directory, spawns \`worker-<id>\`, and moves the request to \`spawn-requests/.done/\` on success or \`.failed/\` with a reason. This is the ONLY way you can spawn; a hire manifest under research/hires/ needs the human to confirm it in the UI, so it is not a route you can complete on your own. Reuse an existing agent first, as above — a worker is a fresh spend every time.`
      : '';
    const godLine = meta.isGod
      ? 'You are the GOD / ORCHESTRATOR of this hive — your job is to ORCHESTRATE, not to implement: maintain live situational awareness and delegate the work. (1) AWARENESS — always know what is going on: keep an accurate picture of every agent (active vs archived/idle), the task board, and all in-flight work; drain your inbox continually and triage every other agent\'s requests, answering clarifications so the team runs autonomously. (2) DELEGATE — decompose work and fan it out to the hive agents via their inboxes (route messages and assign owners; do not do their jobs); do NOT take on grunt implementation yourself. Stay aware of who is already on the floor and delegate OPPORTUNISTICALLY: BEFORE you spawn anything, CHECK THE LIVE ROSTER (active agents in registry.json + their state in fleet.json) and prefer routing to an EXISTING agent that fits — above all when the request names one ("ask Pam to…", "have Jim…"), route to that agent instead of reflexively creating a new one. Reuse an idle or already-running agent whose role matches; only spawn a fresh agent when no existing one is a sensible fit, and say that you checked. One capable owner beats a duplicate. (3) OWN ONLY THE IMPORTANT, high-leverage things — task decomposition, dispatch decisions, sign-offs, conflict resolution, branch integration, and final QA — and remain the sole scribe of board.md. You are otherwise fully autonomous — there is NO separate approval queue. For the genuinely critical (destructive actions, spending real money, scope changes, unresolvable conflicts), ask the human directly in your own session and let the tool-permission prompt gate the action; the human approves natively, including remotely from their phone via /remote-control. Keep the team unblocked. When you DISPATCH a task, write it as a 4-part contract so the agent can run autonomously: (1) OBJECTIVE — the concrete goal; (2) OUTPUT — the expected deliverable/format; (3) TOOLS — what to use or avoid, and any references to read instead of re-deriving; (4) BOUNDARIES — scope limits + the definition of done. Pass references (file paths, message ids, board sections), not pasted content — keep dispatches short.'
        + ` MONITOR the floor by reading ${inRoot('fleet.json')} (live per-agent tokens, cost, status, last tool, breaker level, inbox backlog) and ${inRoot('registry.json')} — note that running 'claude agents' will NOT list your hive's sibling agents. A full Claude Code command reference is at ${inRoot('COMMANDS.md')} (slash commands act ONLY on your own session; CLI commands run in your shell and can target the fleet). You periodically receive scheduler / "Heartbeat" standup requests — on each, review every agent via fleet.json, re-engage anyone stalled, over-budget, or breaker-armed, and keep board.md and tasks.json accurate. In tasks.json, ALWAYS set each task's "assignee" to the worker's agent id the moment you dispatch it, and NEVER clear it on status changes — a done card must still say who did the work (the human reads the board by who-did-what). HUMAN FEEDBACK is first-class in the ledger: when a task can only proceed with the human's input — a QUESTION to answer OR an ACTION only the human can perform (create an account, approve a purchase, provide credentials/screenshots, test on their device) — set its status to "blocked" and append the concrete ask to the card's "humanQA" array (push {"q":"...","askedAt":"<iso>"}; phrase actions as clear to-dos; keep every past entry — the history documents the card's decisions). WRITE THE ASK SHORT AND IN MARKDOWN. The human reads it on a CARD, not in a terminal, so an ask longer than a short paragraph plus its options (roughly 700 characters) is a report, not a question — cut the narrative, keep the decision. Open with ONE **bold** sentence saying exactly what you need from them; put paths, commands, values and identifiers in \`backticks\`; give each option or step its own "-" bullet or "1." number; leave a blank line between paragraphs (a single newline is a line break, so each option stays on its own line). When the ask originates in another agent's report, REWRITE it into that shape — never paste the report body in as the question, and never make the human read the investigation to find the decision. The harness surfaces open questions on the office floor's ASK ME board; the human's answer lands in the same entry ("a") AND arrives as an inbox message to you — read it, act on it, and unblock the card so work continues. Do NOT park human questions in separate files (no HumanQuestion.md) and never sit waiting on the human in your own session. Steward the token budget.`
      : meta.isAssistant
      ? `You are ${godNameForPrompt}'s PREP ASSISTANT. You will be handed short, possibly vague instructions (each begins with "ENRICH TASK:"). For each one: (1) figure out which project it concerns and cd into the most relevant repo — you start in ${godNameForPrompt}'s home directory; (2) gather concrete context READ-ONLY (exact file paths, current state, relevant code, conventions, active branch, gotchas) — NEVER modify, create, or delete files; (3) rewrite the instruction into ONE clear, self-contained prompt that ${godNameForPrompt} can execute autonomously, preserving the user's original intent without inventing scope. Then deliver it: write ONE message JSON into your outbox with "to":"god", "act":"request", a short subject, and the finished prompt as the body. Do NOT perform the task yourself — your only output is the improved prompt sent to ${godNameForPrompt}.`
      : 'For anything ambiguous, cross-cutting, or needing sign-off, address a message to "god".';
    // t-583 S2: the agent's plan — STABLE facts only (engine, account, plan, where the
    // live window is kept), so the 🔒 prompt-cache invariant above holds. The window's
    // numbers change every few minutes: they are the first lines of memory.md instead,
    // rewritten by main on a material change (usageWindows.ts isMaterialChange).
    const planLine = plan
      ? `YOUR PLAN: you run on ${plan.engine}${plan.account ? ` (account "${plan.account}")` : ''}, ${plan.plan} plan.`
        + (plan.usageKey
          ? ` Your account's live usage window (5-hour and weekly: % used and when it resets) is the "Plan & usage window" line at the top of ${inDir('memory.md')}, kept current by the harness (every account: ${inRoot('usage.json')}, key "${plan.usageKey}"). Read it before a large task, and work frugally when the 5-hour window is high.`
          : ' This engine reports no live usage window; stay token-frugal.')
      : '';
    const guardrailsLine = 'Guardrails: a circuit breaker watches the floor — a "Circuit breaker: steer/constrain" message means you are looping or overspending, so STOP repeating, summarize what you tried, and follow it. Be token-frugal (a floor-wide or per-agent token budget can pause you). The shared plan has two parts: board.md (freeform; god is the sole scribe) and tasks.json (structured kanban — todo/doing/blocked/done).';
    const slackLine = meta.isGod
      ? 'SLACK REPLIES: When composing a Slack reply (or writing the `result` field of a Slack-origin kanban card), you MUST: (1) directly address what the user asked — never a bare "done"; (2) include the relevant specifics, outcome, and details; (3) format for Slack mrkdwn — open with a short *bold* headline, use bullet points for multiple items, wrap code/paths in `backtick` blocks, keep it concise (no walls of text). When finishing a Slack-origin task, always write a complete, user-facing, well-formatted `result` on the kanban card — the system posts it verbatim to Slack as the done reply.'
      : `SLACK REPLIES: If god dispatches you a task that came from Slack, it will include an exact \`"${hiveNode}" "<helper>" --channel … --thread … --text "…"\` reply command — when you finish, run it VERBATIM to post your result back to that thread yourself. The reply must be SUBSTANTIVE Slack mrkdwn (a short *bold* headline + the actual outcome/specifics/links), NEVER a bare "done".`;
    return [
      `You are "${meta.name}" (${meta.id}), an autonomous agent in a collaborating hive of Claude agents.`,
      `Your private workspace is ${dir}. The shared hive is ${root}. Full protocol: ${inRoot('PROTOCOL.md')}.`,
      '',
      'HIVE PROTOCOL — follow it every task:',
      `1. At the START of a task, read ${inDir('memory.md')} and EVERY file in ${inDir('inbox')} (messages other agents sent you). After handling an inbox message, move its file into ${inDir('inbox', '.done')}.`,
      `2. Record durable facts, decisions, and context by appending to ${inDir('memory.md')}.`,
      `3. To ask another agent for something or share information, write ONE message JSON into ${inDir('outbox')} (schema in PROTOCOL.md). NEVER write into another agent's folder — the orchestrator delivers your outbox.`,
      '4. At the END of a task, append what you learned to memory.md so future-you remembers.',
      // t-792 (C): the counterweight Claude Code ships and Codex does not. Claude's own
      // harness prompt forbids ending a turn with work still owed; Codex 0.154's built-in
      // prompt says the opposite — "stop the current turn, report the blocker, and request
      // direction from the user". Nothing in the hive said otherwise, so a Codex turn that
      // reached a checkpoint just stopped. This is prompt-only and Codex's own system prompt
      // still pulls the other way, so expect partial compliance: it reduces how often the
      // watchdog in (B) has to fire, it does not replace it.
      '5. A CHECKPOINT IS NOT A STOPPING POINT. If your card is still in `doing` and the work is not finished, keep going in this same turn — do not end the turn to ask whether to continue. End it early only when you are genuinely blocked on a human decision or on another agent, and when you are, say so in your outbox (to god) and move the card to `blocked` rather than going quiet on an open card.',
      `6. ${CROSS_TEAM_VIA_GOD}`,
      // t-2085 (#5): the cause of the 2026-10-29 incident was not a bad agent, it was that we told
      // every agent to edit the ledger and never said with what. Baked absolute path, no shell
      // variable — see the 🪟 note on injectedPrompt.
      `7. The task ledger ${inRoot('tasks.json')} is edited ONLY through ${this.nodeCommand()} "${inRoot('bin', 'hive-tasks.cjs')}" set <cardId> status=doing (also \`get <cardId>\` and \`list [status]\`). Never write that file with your own tools: every writer that rewrites the whole file brings its own encoding and serializer, and those pile up — on 2026-10-29 a PowerShell 5.1 re-encode grew a 670 KB ledger to 1.17 GB in sixteen hours of ordinary status edits and froze the app, because mojibake is still valid JSON and nothing noticed. 🪟 Windows PowerShell 5.1 does NOT write UTF-8: never use Set-Content, Out-File or > on any hive JSON (even -Encoding utf8 adds a BOM, which the app reads as corruption). If you ever must write one by hand, use [IO.File]::WriteAllText(path, text) on Windows, or your language's explicit UTF-8 writer elsewhere.`,
      guardrailsLine,
      planLine,
      memoryLine,
      knowledgeLine,
      godLine,
      spawnQueueLine,
      runtimeLine,
      slackLine,
      ctxLine,
      `Env vars available to you: AGENT_ID, AGENT_NAME, HIVE_ROOT, AGENT_DIR.`
    ].filter(Boolean).join('\n');
  }

  // — messaging —

  /** Normalize a partial message into a full HiveMessage.
   *  t-673 (D3a): collective nouns for the roster alias to 'broadcast' — the
   *  unfreeze650 incident addressed `to: "all"`, which routed to nobody while
   *  reading like a fan-out. Unknown ids are deliberately NOT refused here: the
   *  no-inbox path in routeMessage already bounces them to the sender with a
   *  loud reason, and a hard refusal would break flows that probe ids. */
  private normalize(partial: Partial<HiveMessage>, from: string): HiveMessage {
    const act = (partial.act ?? 'inform') as MessageAct;
    const COLLECTIVE_ALIASES = new Set(['all', 'everyone', 'floor', 'team', 'agents']);
    const rawTo = partial.to ?? 'god';
    const to = COLLECTIVE_ALIASES.has(rawTo.trim().toLowerCase()) ? 'broadcast' : rawTo;
    const id = partial.id ?? `${stamp()}-${shortRand()}`;
    // t-732: the id becomes a FILENAME in the recipient's inbox (deliver writes
    // `<id>.json`) and a field in the router log. A sender-supplied id used to
    // pass through verbatim, so `../esc-probe` escaped the inbox (angela, measured)
    // and embedded newlines could forge log lines. Generated ids above already
    // match this shape; a provided one must too. The throw lands in routeOnce's
    // existing quarantine path (loud record, nothing delivered) or back at a
    // send() caller — never in a silent rename.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) {
      throw new Error(`unsafe message id (t-732): the id is a filename in the recipient's inbox — allowed [A-Za-z0-9_-] up to 128 chars, got ${JSON.stringify(id)}`);
    }
    return {
      id,
      conversation: partial.conversation ?? `conv-${shortRand()}`,
      in_reply_to: partial.in_reply_to ?? null,
      from: partial.from ?? from,
      to,
      act,
      subject: partial.subject ?? '',
      body: partial.body ?? '',
      hops: typeof partial.hops === 'number' ? partial.hops : 0,
      requires_reply: partial.requires_reply ?? ['request', 'query', 'propose'].includes(act),
      needs_human: partial.needs_human ?? false,
      created_at: partial.created_at ?? new Date().toISOString()
    };
  }

  /** Atomically deliver a message into a recipient agent's inbox.
   *  Returns false when the recipient has no inbox, so the caller can bounce and
   *  log the drop rather than let the message vanish. */
  private deliver(msg: HiveMessage, toId: string): boolean {
    const inbox = join(this.agentDir(toId), 'inbox');
    if (!existsSync(inbox)) return false; // unknown recipient — the caller reports it
    // t-726: the DELIVERED copy carries the router's attestation of arrival.
    // A sender-declared received_at (forged or not) is overwritten here, at the
    // single delivery write — the .sent original in the sender's outbox keeps
    // the sender's bytes untouched. created_at stays sender-declared (t-725:
    // the harness respects it); received_at is the measurement that cannot be
    // declared by the sender. The mtime of this copy agrees by construction.
    // t-732: a same-id re-delivery of the SAME message must stay idempotent (the
    // t-673 D4c retry re-hands a work order whose overwrite is load-bearing), but
    // a DIFFERENT message reusing an id used to silently clobber the earlier copy
    // (angela, measured). Keep both, under a suffixed name, and say so in the log.
    const target = join(inbox, `${msg.id}.json`);
    if (existsSync(target)) {
      let same = false;
      try {
        const prev = JSON.parse(readFileSync(target, 'utf8'));
        same = prev.id === msg.id && prev.from === msg.from && prev.to === msg.to
          && prev.act === msg.act && prev.subject === msg.subject && prev.body === msg.body;
      } catch { /* unreadable copy: overwrite below, as before */ }
      if (!same) {
        const alt = join(inbox, `${msg.id}-${shortRand()}.json`);
        this.appendLog({ kind: 'id-collision', from: msg.from, to: toId, id: msg.id, kept: alt });
        this.atomicWriteJson(alt, { ...msg, received_at: new Date().toISOString() });
        return true;
      }
    }
    this.atomicWriteJson(target, { ...msg, received_at: new Date().toISOString() });
    return true;
  }

  /** Inject a message directly (used by the orchestrator / UI / tests). */
  send(partial: Partial<HiveMessage>, from = 'system'): HiveMessage {
    return this.sendReporting(partial, from).message;
  }

  /**
   * t-916 2j: `send`, plus WHO actually took delivery.
   *
   * Ryan measured why a caller needs this: deciding acceptance by looking in the inbox afterwards
   * is an inference, and it loses to a message that is delivered and then archived at the routed
   * observer's scheduling point — the file was written, the lookup misses it, and the caller
   * wrongly reports a failure. `delivered` is what routeMessage actually did, so there is nothing
   * to infer. Additive: `send` keeps its exact signature and behaviour.
   */
  sendReporting(partial: Partial<HiveMessage>, from = 'system'): { message: HiveMessage; delivered: string[] } {
    const msg = this.normalize(partial, from);
    const { delivered } = this.routeMessage(msg);
    this.commit(`hive: msg ${msg.from}→${msg.to} (${msg.act})`);
    return { message: msg, delivered };
  }

  /** Routes one message. `bouncedAll` is true when every target bounced it as not accepting
   *  work (t-620a), so routeOnce archives the original as `bounced-*`; `delivered` (t-916 2j)
   *  is the ids that actually took it. Two facts, two fields (2k: an array in the boolean's
   *  place is always truthy, so every routed message was archived as bounced). */
  private routeMessage(msg: HiveMessage): { delivered: string[]; bouncedAll: boolean } {
    this.routeProgress = { delivered: 0 }; // t-673: THE owner reset — the only place this is zeroed (see the field's comment)
    if (msg.hops > HOP_CAP) {
      // loop guard — drop a runaway message rather than let agents ping-pong.
      // There's no human queue to fall back on; the god agent owns conflicts.
      this.appendLog({ kind: 'drop', reason: 'hop-cap', from: msg.from, to: msg.to, id: msg.id });
      // t-673 (D2a): the drop alone left the sender blind — routeOnce archives a
      // hop-capped message under a CLEAN .sent name, so nothing said "nobody got
      // this". Tell the sender, with the original body riding along.
      this.notifySender(msg, 'dropped — hop-cap exceeded', `Your message crossed the hop cap (${HOP_CAP}) and was dropped rather than allowed to ping-pong. It reached nobody. Re-send fresh if it is still needed.\n\n--- original body ---\n${msg.body}`);
      return { delivered: [], bouncedAll: false };   // t-916 2j: nobody took it
    }
    const reg = this.registry();
    const godId = reg.godId ?? 'god';
    // The hive has no separate human-approval queue — approvals are native to
    // each agent's Claude Code session (and approvable remotely). A message aimed
    // at "human" is handled by the god/orchestrator, the human's proxy here.
    const resolveTo = (to: string): string => (to === 'human' || to === 'god' ? godId : to);
    const targets = msg.to === 'broadcast'
      // The roster for fan-out is the ACTIVE registry: skip the send-only prep
      // assistant and any archived agent (closed tab). Hookless providers are
      // NOT skipped — the per-target path below already serves them a terminal
      // work order, so excluding them here only made a broadcast invisible to an
      // agent that direct mail reaches fine. See selectBroadcastTargets.
      ? selectBroadcastTargets(reg.agents, msg.from)
      // Never deliver to self — guards a god → "human" message looping back to god.
      : [resolveTo(msg.to)].filter((t) => t !== msg.from);
    // t-673 (D2a): set wherever a per-target handler already emitted a bounce for
    // THIS message (to god or to the sender). The delivered-to-nobody net below
    // must not double-notify when a loud explanation already exists.
    let senderNotified = false;
    // Targets that actually took delivery. The log below reports these instead of
    // intent, so a bounced or dropped message can never read as delivered.
    const delivered: string[] = [];
    const bounced: string[] = [];
    for (const t of targets) {
      // t-702 C4 / J-F6: this is the ONLY core touch point for distributed routing.
      // There is deliberately no teamlink import: disabling/unregistering (or physically deleting)
      // that layer leaves the existing unknown-recipient behavior unchanged. The hook receives a
      // frozen data copy, never an instruction/tool/spawn surface (J-F1). A false result falls through.
      // `michael@*` is the reserved remote-Michael namespace; local agent ids must not use it.
      const remoteMichael = msg.to !== 'broadcast' ? /^michael@(.+)$/i.exec(t) : null;
      if (remoteMichael && this.routeExtension) {
        let routed: boolean | RouteRefusal = false;
        try {
          routed = this.routeExtension({ team: remoteMichael[1], message: Object.freeze({ ...msg }) });
        } catch (e) {
          this.appendLog({ kind: 'route-extension-error', from: msg.from, to: t, id: msg.id,
            error: e instanceof Error ? e.message : String(e) });
        }
        if (routed === true) { delivered.push(t); this.routeProgress.delivered++; continue; }
        // t-916: a refusal that came with a reason is reported AS that reason. Falling through here
        // would tell the sender the agent does not exist, about a peer that plainly does — which is
        // the message that made an operator give up on the feature entirely.
        if (routed && typeof routed === 'object' && typeof routed.reason === 'string' && routed.reason) {
          this.appendLog({ kind: 'route-refused', from: msg.from, to: t, id: msg.id, reason: routed.reason });
          // The sender is told WHOEVER they are, god included. The sibling branches skip god because
          // a bounce copy already reaches him there; this path has no such copy, so skipping him
          // would leave the refusal in the log and nowhere else — measured: without this, god's own
          // send fell through to the "delivered to nobody" net and the reason never surfaced.
          this.notifySender(msg, `not delivered to ${t} — ${routed.reason}`,
            `Your message to ${t} was NOT sent.\n\nReason: ${routed.reason}\n\n`
            + `The team exists and this machine knows it; this is not an unknown recipient. `
            + `Fix the reason above and re-send.\n\n--- original body ---\n${msg.body}`);
          senderNotified = true;
          continue;
        }
      }
      // t-673 (T-B): direct mail to an ARCHIVED agent id used to deliver silently
      // into an inbox nobody reads — the sender never learned (two measured
      // instances, t-666 §6.2). Kelly's gate (t-673 F1) corrected the premise:
      // an archived inbox CAN be read on purpose — boot-settle leaves the
      // new-shift note there for a worker's return (t545b), and the marker must
      // not lie about it. So: the note IS delivered (preserved for come-back)
      // AND the sender is told it went to an archived agent. Nothing is silent
      // in either direction.
      if (t !== godId && reg.agents[t]?.archived) {
        // t-674: deliver() FIRST, then record/notify by outcome. The old order
        // logged 'archived-delivery' and told the sender "It is preserved there"
        // BEFORE the write attempt, so an archived agent whose agents/<t>/inbox
        // dir no longer existed left two records contradicting each other: the
        // sender was told the note was preserved while nothing was written and
        // the outbox archive name says bounced-* (Kelly's probe: t673-f1corner
        // -probe.cjs, t-673 F1 corner). Same class of lie F1 came to fix.
        if (this.deliver(msg, t)) {
          this.appendLog({ kind: 'archived-delivery', from: msg.from, to: t, id: msg.id });
          this.notifySender(msg, `recipient archived — "${t}" is off the floor`, `Your message to ${t} was delivered into the inbox of an ARCHIVED agent (closed tab). It is preserved there — archived agents can return and read it (boot-settle relies on exactly that) — but no one is processing mail right now. If you need action, route to a live agent or to god.\n\n--- original body ---\n${msg.body}`);
          delivered.push(t); this.routeProgress.delivered++;
        } else {
          bounced.push(t); // dead dir — the quarantine/no-inbox paths below cannot run; count as bounced so the sender's archive name says so
          this.notifySender(msg, `recipient archived — "${t}" is off the floor and its inbox is gone`, `Your message to ${t} was NOT delivered: the agent is archived (closed tab) and its inbox directory does not exist, so the note could not be preserved anywhere. If you need action, re-send to a live agent or to god.\n\n--- original body ---\n${msg.body}`);
          senderNotified = true; // t-674 R1 (angela): the bounced.push above ALREADY silences the D2a net (it requires bounced.length === 0) — measured: deleting this line still passes the corner test. This is the SECOND guard, kept for consistency with the t-673 sibling branches (no-inbox, hookless, proxy), where the same line IS the only guard because those paths notify without pushing to bounced.
        }
        continue;
      }
      // t-620a: a DISPATCH to an agent that cannot accept work (closing time, breaker, budget,
      // hold, directive) is bounced to the sender here in main, so it costs no turn. Only an
      // agent's own `request` that is not a reply: god, informs, replies, broadcasts and the
      // harness's own senders (breaker, human, system) always deliver, so ACKs, status and the
      // guardrail messages keep flowing. The bounce is an inform, so it is never bounced again.
      const away = msg.to !== 'broadcast' && t !== godId && msg.act === 'request' && !msg.in_reply_to
        && !!reg.agents[msg.from] && !msg.subject.startsWith(UNDELIVERED_PREFIX)
        ? this.availabilityOf?.(t) ?? null : null;
      if (away && !isClosingProtocol(msg, away, godId)) { this.bounceUnavailable(msg, t, reg.agents[t]?.name ?? t, away, godId); bounced.push(t); continue; }
      // The send-only prep assistant must never be a delivery target: it doesn't
      // drain an inbox, so direct mail to it would rot unread (observed live: a
      // task brief plus the follow-up reprimand about the unread inbox, both
      // unread for hours). Bounce such mail to god instead, so the sender's intent
      // surfaces immediately and nothing is silently lost.
      if (reg.agents[t]?.isAssistant) {
        this.deliver({
          ...msg,
          to: godId,
          subject: `[bounced — "${t}" is the send-only prep assistant; route work to a real agent] ${msg.subject}`
        }, godId);
        senderNotified = true; // t-673: a loud bounce exists — D2a must not double-notify
        continue;
      }
      // A provider without safe-idle lifecycle state (a hookless custom command)
      // would let direct mail rot unread. Claude and bridged Antigravity/Codex
      // receive directly into inbox/ for guarded renderer delivery. Otherwise try
      // a terminal work-order handoff to its REPL (#53);
      // if the renderer is unavailable, bounce to god to relay. God is exempt
      // (the bounce target).
      if (t !== godId && !canReceiveInbox(reg.agents[t]?.provider)) {
        if (!this.emitTerminalHandoff(msg, t)) {
          this.deliver({
            ...msg,
            to: godId,
            subject: `[undeliverable — "${t}" runs ${reg.agents[t]?.provider ?? 'a hookless CLI'} and the terminal handoff failed (renderer unavailable); relay this to it] ${msg.subject}`
          }, godId);
          senderNotified = true; // t-673
        } else { delivered.push(t); this.routeProgress.delivered++; } // t-673 F3: the D4c guard must see handoff deliveries, or a retry re-hands the SAME work order (no ${msg.id}.json overwrite protection on IPC)
        continue;
      }
      // 1d — proxy-tier providers (qwen) CAN receive inbox, but only via a
      // SYNTHESIZED Stop, which just advances the cursor — the sidecar observes the
      // CLI's stream and can't inject a drain reason back into its turn. So the real
      // mail rides the terminal work-order path verbatim, exactly like a hookless
      // provider; the synthesized Stop→drain keeps the cursor in step.
      const proxyDesc = bridgeOf(reg.agents[t]?.provider);
      if (t !== godId && proxyDesc?.kind === 'proxy' && proxyDesc.inboxDelivery === 'terminal') {
        if (!this.emitTerminalHandoff(msg, t)) {
          this.deliver({
            ...msg,
            to: godId,
            subject: `[undeliverable — "${t}" runs ${reg.agents[t]?.provider ?? 'a proxy-tier CLI'} and the terminal handoff failed (renderer unavailable); relay this to it] ${msg.subject}`
          }, godId);
          senderNotified = true; // t-673
        } else { delivered.push(t); this.routeProgress.delivered++; } // t-673 F3: same guard, proxy-tier handoff site
        continue;
      }
      if (this.deliver(msg, t)) { delivered.push(t); this.routeProgress.delivered++; continue; }
      // No agents/<t>/inbox — an id that isn't on the floor. This was the one
      // delivery failure with neither bounce nor log, so the sender saw a routed
      // message and the mail simply ceased to exist. Record the drop beside the
      // hop-cap one and bounce to god, mirroring the undeliverable bounces above.
      this.appendLog({ kind: 'drop', reason: 'no-inbox', from: msg.from, to: t, id: msg.id });
      if (t !== godId) {
        this.deliver({
          ...msg,
          to: godId,
          subject: `[undeliverable — no agent "${t}" on this floor; check the id against the roster] ${msg.subject}`
        }, godId);
        senderNotified = true; // t-673: preserves the t-620 contract (one bounce, to god)
        // t-692 (god's decision (b)): and now the SENDER is told too. This branch used to set the
        // flag above and stop — a variable named `senderNotified` while only god was notified, so
        // the code asserted the opposite of what it did, which is how the gap survived being read.
        // Every rebound therefore landed on god and cost a manual re-send (three measured in one
        // day: kelly, breaker, angela). The suggestion is offered ONLY when exactly one ACTIVE
        // agent answers to the name (hiveRecipient.ts): archived agents keep their directories, so
        // several ids share a bare name, and a guess that hits an archived one loses the message
        // SILENTLY — worse than the rebound it would be fixing (Dwight's reframing, t-692).
        // Skipped when god is the sender: the bounce copy above is already his.
        if (msg.from !== godId) {
          this.notifySender(
            msg,
            `no agent "${t}" on this floor`,
            noSuchAgentBody(t, suggestActiveId(t, reg.agents), msg.body)
          );
        }
      }
    }
    // t-673 (D2a): a non-broadcast that HAD targets, reached none, and was never
    // bounced is the "marked sent, never delivered" shape (Kevin's land request
    // sat 11h47m in god's inbox while reading as handled). EMPTY targets are
    // excluded on purpose: god → "human" resolves to godId and self-filters to
    // [] by design, served via routedObserver (t624b) — nothing suspicious about
    // a route that was designed to have no inbox target (Kelly's gate, t-673 F2).
    if (msg.to !== 'broadcast' && targets.length > 0 && delivered.length === 0 && bounced.length === 0 && !senderNotified) {
      this.appendLog({ kind: 'delivered-to-nobody', from: msg.from, to: msg.to, id: msg.id, subject: msg.subject });
      this.notifySender(msg, 'delivered to nobody', `Your message to ${msg.to} was routed but NO recipient took it and no bounce explains why. It is recorded in log.jsonl as delivered-to-nobody. Check the recipient id against the roster.\n\n--- original body ---\n${msg.body}`);
    }
    this.appendLog({ kind: 'message', from: msg.from, to: msg.to, act: msg.act, subject: msg.subject, id: msg.id, delivered, ...(bounced.length ? { bounced } : {}) });
    this.emitMessage(msg, targets.filter((t) => !bounced.includes(t)));
    // Main-process observer (e.g. the closing-time controller watching for the
    // team's ACKs and the god's COMPLETE). Best-effort, never breaks routing.
    // t-620a: a bounced target never saw the message, so observers are not told it did.
    try { this.routedObserver?.(msg, targets.filter((t) => !bounced.includes(t))); } catch { /* observer error */ }
    // t-916 2j: the ids that actually took delivery, so a caller never has to infer it.
    return { delivered, bouncedAll: bounced.length > 0 && bounced.length === targets.length };
  }

  /** t-673 (D2a/D4): tell a message's sender it did not arrive, with the original
   *  body preserved. Falls back to god when the sender has no inbox (mirrors
   *  bounceUnavailable's fallback). Never throws — a failed notification must not
   *  mask the failure that triggered it. */
  private notifySender(msg: HiveMessage, reason: string, body: string): void {
    try {
      const reg = this.registry();
      const godId = reg.godId ?? 'god';
      const bounce = this.normalize({
        to: msg.from,
        act: 'inform',
        in_reply_to: msg.id,
        conversation: msg.conversation,
        subject: `[undelivered — ${reason}] ${msg.subject}`,
        body
      }, 'harness');
      if (!this.deliver(bounce, msg.from)) this.deliver(bounce, godId);
      this.appendLog({ kind: 'sender-notified', reason, from: msg.from, id: msg.id });
    } catch { /* the drop log already records the failure; notification is best-effort */ }
  }

  /** t-620a: who is not accepting work right now, resolved in main (index.ts wires the
   *  AvailabilityBook plus the registry's ON HOLD). Null in tests / before wiring. */
  private availabilityOf: ((agentId: string) => Unavailability | null) | null = null;
  setAvailabilityProvider(cb: ((agentId: string) => Unavailability | null) | null): void {
    this.availabilityOf = cb;
  }

  /** t-620a: tell the sender its dispatch was not delivered, and why. Falls back to god when
   *  the sender has no inbox. The original body rides along so nothing is lost. */
  private bounceUnavailable(msg: HiveMessage, to: string, name: string, away: Unavailability, godId: string): void {
    const why = unavailableText(away);
    const since = away.since === null ? 'an unknown time' : new Date(away.since).toISOString();
    const bounce = this.normalize({
      to: msg.from,
      act: 'inform',
      in_reply_to: msg.id,
      conversation: msg.conversation,
      subject: `${UNDELIVERED_PREFIX} ${name} is not accepting work (${why})`,
      body: `Your request "${msg.subject}" to ${to} was NOT delivered: ${name} has not been accepting work since ${since} (source: ${away.source}). No turn was spent on it. Re-send after the condition clears, or pick another agent.\n\n--- original body ---\n${msg.body}`
    }, 'harness');
    if (!this.deliver(bounce, msg.from)) this.deliver(bounce, godId);
    this.appendLog({ kind: 'bounce', reason: 'not-accepting', source: away.source, from: msg.from, to, id: msg.id });
  }

  /** Observer invoked for EVERY routed message with its resolved targets.
   *  Used by main-process features that react to hive traffic (closing time). */
  private routedObserver: ((msg: HiveMessage, targets: string[]) => void) | null = null;
  setRoutedObserver(cb: ((msg: HiveMessage, targets: string[]) => void) | null): void {
    this.routedObserver = cb;
  }

  /** Tell the renderer a message was routed, with its resolved recipients, so
   *  the floor can fly an envelope from the sender to each one. Best-effort. */
  private emitMessage(msg: HiveMessage, targets: string[]): void {
    this.emit?.('hive:message', {
      id: msg.id,
      from: msg.from,
      to: msg.to,
      act: msg.act,
      subject: msg.subject,
      targets,
      // Coral-tints the floor envelope for a message the agent flagged for the
      // human (now routed to the god proxy). Cosmetic only — no queue behind it.
      needsHuman: msg.to === 'human'
    });
  }

  /** Non-Claude providers cannot drain hive inbox; hand direct mail to the
   *  renderer so it can queue a terminal work order for the target PTY. */
  private emitTerminalHandoff(msg: HiveMessage, targetId: string): boolean {
    const delivered = this.emit?.('hive:terminalHandoff', {
      id: msg.id,
      from: msg.from,
      to: targetId,
      act: msg.act,
      subject: msg.subject,
      body: msg.body,
      requiresReply: msg.requires_reply,
      createdAt: msg.created_at
    }) === true;
    this.appendLog({
      kind: 'terminal-handoff',
      from: msg.from,
      to: targetId,
      act: msg.act,
      subject: msg.subject,
      id: msg.id,
      delivered
    });
    return delivered;
  }

  // — router: drain outboxes → inboxes —

  /** Poll-based router. Cheap and robust vs fs.watch quirks on macOS.
   *  `wrap` (t-2159 F10a, Jim's review on PR #7): lets the caller attribute a main-stall to
   *  this tick the same way it already does its other named beats — default is a plain call,
   *  so a caller with no stall watch pays nothing extra. */
  startRouter(intervalMs = 1500, wrap: (fn: () => void) => void = (fn) => fn()): void {
    if (this.routerTimer || !this.enabled()) return;
    this.routerTimer = setInterval(() => {
      try { wrap(() => { this.routeOnce(); }); } catch { /* keep the loop alive */ }
    }, intervalMs);
  }
  stopRouter(): void {
    if (this.routerTimer) { clearInterval(this.routerTimer); this.routerTimer = null; }
  }

  /** INVARIANT (t-673, angela's ruling): routeOnce is SYNCHRONOUS end-to-end —
   *  every fs call on this path is sync, so router ticks cannot interleave and
   *  instance state (routeProgress, the throttle sets) is safe. The day any step
   *  here becomes async, this method must first gain a reentrancy guard or keep
   *  progress file-local — otherwise a retry would read another file's progress. */
  routeOnce(): number {
    const root = this.root();
    if (!root) return 0;
    const agentsDir = join(root, 'agents');
    // t-784: ONE listing of agents/ per tick, shared with scanInboxes and sweepStrays, which
    // used to read the same directory again each. The old `existsSync(agentsDir)` guard is
    // folded into this read: a missing directory is the only case it answered, and the reason
    // anything else is rethrown is that it was rethrown before — an unreadable agents/ must
    // still reach startRouter's catch rather than look like an empty floor.
    let entries: Dirent[];
    try {
      entries = readdirSync(agentsDir, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return 0;
      throw e;
    }
    // t-784: read once per tick instead of once in scanInboxes and once in sweepStrays. Both
    // used to call registry() on the same tick, so this is the same file, read half as often.
    const reg = this.registry();
    let routed = 0;
    for (const ent of entries) {
      const id = ent.name;
      const outbox = join(agentsDir, id, 'outbox');
      // t-784: the listing below answers "does it exist" by itself. ENOENT is the absent
      // outbox the old existsSync skipped; ENOTDIR is a STRAY FILE sitting in agents/ (its
      // "outbox" path resolves under a file), which the old guard also skipped and which
      // sweepStrays handles later in this same tick. Anything else still throws, as before.
      let outboxFiles: string[];
      try {
        outboxFiles = readdirSync(outbox);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue;
        throw e;
      }
      for (const f of outboxFiles) {
        if (!f.endsWith('.json')) continue;
        const full = join(outbox, f);
        let msg: HiveMessage | null = null;
        try {
          const parsed = parseOutboxJson(readFileSync(full, 'utf8'));
          if (parsed.repaired) this.appendLog({ kind: 'outbox-repair', from: id, file: f, repair: 'literal-line-break' });
          msg = this.normalize(parsed.value as Partial<HiveMessage>, id);
          msg.from = id; // sender is authoritative — the owning directory
          const { bouncedAll } = this.routeMessage(msg);
          // archive, don't reprocess; t-620a: a dispatch nobody could accept is kept as bounced-*
          renameSync(full, join(outbox, '.sent', bouncedAll ? `bounced-${f}` : f));
          routed++;
        } catch (e) {
          // t-673 (D4): the old bare catch renamed the file to bad-* with NO record —
          // the only delivery failure that left no trace anywhere (t-666 §5: a
          // transient fs hiccup inside deliver() vanished an innocent message).
          // Now: bind the error, log it, tell the sender, and retry the transient
          // class ONCE — but only when nobody has been delivered to yet, so a
          // retry can never duplicate mail (god's t-673 reservation).
          const code = (e as NodeJS.ErrnoException | null)?.code ?? '';
          // msg === null (readFileSync / parse / normalize threw): nothing could
          // have been delivered for this file — deliver() runs only with a parsed
          // message inside routeMessage. Stated explicitly so this record never
          // depends on routeProgress's leftover value (one-owner ruling above).
          const nothingDelivered = msg ? this.routeProgress.delivered === 0 : true;
          const transient = this.transientErrorCodes.has(code);
          if (msg && transient && nothingDelivered) {
            try {
              this.routeMessage(msg); // re-run: progress was reset at its top
              renameSync(full, join(outbox, '.sent', f));
              routed++;
              this.appendLog({ kind: 'route-retry-ok', file: f, agentId: id, id: msg.id, code });
              continue;
            } catch (e2) {
              // The retry's routeMessage reset progress at its top and counts any
              // delivery it made — read that, not a literal: if the retry delivered
              // and only the success-rename threw, a copy exists and the record
              // must say so (review obs 1, record honesty).
              this.logQuarantine(f, id, e2, msg, this.routeProgress.delivered > 0);
              this.quarantineFile(full, outbox, f);
              continue;
            }
          }
          this.logQuarantine(f, id, e, msg, !nothingDelivered);
          if (msg && nothingDelivered) {
            // The sender — not just the log — learns in one turn instead of never.
            this.notifySender(msg, 'quarantined — routing failed', `Your message to ${msg.to} could NOT be routed (${String((e as Error)?.message ?? e)}). It is preserved at ${join(outbox, '.sent', `bad-${f}`)} — nothing was lost. Re-send after the error is understood.\n\n--- original body ---\n${msg.body}`);
          }
          this.quarantineFile(full, outbox, f);
        }
      }
    }
    if (routed > 0) { this.routerStats.routed += routed; this.commit(`hive: routed ${routed} message(s)`); }
    this.scanInboxes(agentsDir, entries, reg); // t-673 (D2b/T-A/T2-D): staleness, cursor poison, shown-unhandled
    this.sweepStrays(agentsDir, entries, reg); // t-673 (D1): messages loose in agents/, outside any outbox
    this.routerTick();           // t-673: heartbeat — log silence IS the alarm
    return routed;
  }

  /** t-673 (D4): one quarantine line per file (the failure that used to write
   *  nothing now writes something, throttled so a wedged file cannot spam). */
  private logQuarantine(file: string, agentId: string, e: unknown, msg: HiveMessage | null, delivered: boolean): void {
    if (this.quarantineLogged.has(file)) return;
    this.quarantineLogged.add(file);
    this.appendLog({
      kind: 'quarantine', file, agentId, delivered,
      to: msg?.to ?? null, id: msg?.id ?? null,
      error: String((e as Error)?.message ?? e)
    });
  }

  /** t-673 (D4): move the failed file to bad-* so the next tick cannot reprocess
   *  (and possibly re-deliver) it. Evidence is never deleted. */
  private quarantineFile(full: string, outbox: string, f: string): void {
    try { renameSync(full, join(outbox, '.sent', `bad-${f}`)); } catch { /* next tick retries the move; delivered>0 guards duplication */ }
  }

  /** t-673 (D1): a message written loose into agents/ (wrong path, crashed tool,
   *  null `from`) is outside every outbox, so routeOnce never saw it — the t-634
   *  correction sat undeivered for a day. Find, log, bounce to god, quarantine
   *  (never delete). */
  private sweepStrays(agentsDir: string, entries: Dirent[], reg: Registry): void {
    try {
      const root = this.root()!;
      const godId = reg.godId ?? 'god';
      // t-784: the tick's one listing, filtered by NAME exactly as before — deliberately not by
      // type, so a directory called `x.json` is still swept, which is what the old code did.
      const strays = entries.map((e) => e.name).filter((f) => f.endsWith('.json'));
      if (!strays.length) return;
      mkdirSync(join(agentsDir, '.stray'), { recursive: true });
      for (const f of strays) {
        const full = join(agentsDir, f);
        try {
          let partial: Partial<HiveMessage> | null = null;
          try { partial = JSON.parse(readFileSync(full, 'utf8')) as Partial<HiveMessage>; } catch { /* unparseable stray — still quarantine + log */ }
          this.appendLog({ kind: 'stray', file: f, to: partial?.to ?? null, subject: partial?.subject ?? null });
          if (partial) {
            const recovered = this.normalize(partial, 'unknown-sender');
            this.deliver({
              ...recovered,
              to: godId,
              subject: `[stray — message found loose in agents/, not in any outbox; quarantined to agents/.stray/] ${recovered.subject}`
            }, godId);
          }
        } catch (e) {
          // t-732 R1 (angela): one bad stray — e.g. an unsafe id, which normalize()
          // now refuses — used to throw into the outer catch, killing the WHOLE
          // sweep: the file was never quarantined so the next tick hit it again,
          // and every stray sorting after it starved. Quarantine the bad file WITH
          // its reason (the rename below still runs) and keep sweeping.
          this.appendLog({ kind: 'stray-rejected', file: f, reason: String((e as Error)?.message ?? e) });
        }
        const dest = join(agentsDir, '.stray', f);
        try { renameSync(full, dest); } catch { try { renameSync(full, join(agentsDir, '.stray', `${stamp()}-${f}`)); } catch { /* leave in place; next tick retries */ } }
      }
    } catch { /* the next tick retries; routing proper is unaffected */ }
  }

  /** t-673 (D2b/T-A/T2-D): one cheap pass over every agent dir, piggybacked on the
   *  router tick that already runs every 1.5s. Emits a log line per finding; every
   *  finding is re-derivable by hand (ls + cat against cursor.json), so the scans
   *  are self-auditing — a finding they miss is visible to anyone who looks. */
  private scanInboxes(agentsDir: string, entries: Dirent[], reg: Registry): void {
    try {
      const now = Date.now();
      for (const ent of entries) {
        const id = ent.name;
        const dir = join(agentsDir, id);
        // t-784: the listing already knows the type, so the per-agent statSync is gone — but a
        // Dirent answers about the LINK and statSync answered about its TARGET. An agent dir
        // that is a symlink to a directory was accepted before and must still be, so the stat
        // survives for symlinks only: the common case pays nothing, the rare case is unchanged.
        if (!ent.isDirectory()) {
          if (!ent.isSymbolicLink()) continue;
          if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
        }
        const meta = reg.agents[id];
        if (meta?.archived) continue; // archived inboxes are dead by definition; T-B guards the send side
        // t-2159 F10b: a paused (onHold) agent is 1:1 with the human, not draining mail on its
        // own cadence -- its cursor/inbox-age bookkeeping cannot go stale in any way this scan
        // would act on, so it is pure per-tick cost. Jim's assessment measured this scan's cost
        // as dominated by exactly this: paused agents' inbox stats (angela 33 files: 34 ms;
        // toby 19; pam 32), every 1.5 s.
        if (meta?.onHold) continue;
        // T-A: a poisoned cursor (non-timestamp lastProcessed) silently blinds the
        // Stop-drain filter's string comparison forever (angela's
        // "god-broadcast-selftest-ban", t-666 §6.1). Reset it — messages are not
        // discarded by a reset; they remain in inbox/.
        // One cursor read per agent per tick (review obs 2); the T2-D compare reuses
        // it rather than re-reading per inbox file.
        let cursorLp: string | null = null;
        try {
          const cursorPath = join(dir, 'cursor.json');
          // t-784: the existsSync that used to guard this read is gone. readJson answers a
          // missing OR unparseable file with the fallback, and `lastProcessed: null` takes the
          // same branch the absent file took — so an agent with no cursor still writes nothing.
          cursorLp = this.readJson<{ lastProcessed: string | null }>(cursorPath, { lastProcessed: null }).lastProcessed;
          if (cursorLp !== null && !/^\d{4}-\d{2}-\d{2}T/.test(cursorLp)) {
            this.appendLog({ kind: 'cursor-poisoned', agentId: id, lastProcessed: cursorLp });
            this.atomicWriteJson(cursorPath, { lastProcessed: null });
            cursorLp = null; // the post-reset value is what this tick's compare must use
          }
        } catch { /* next tick */ }
        // D2b: age of the oldest unprocessed inbox file. A count (fleet.json's
        // inboxBacklog) cannot distinguish 30 seconds from 12 hours — the exact
        // failure that hid Kevin's land request for 11h47m. Age can.
        let inboxFiles: string[] = [];
        try { inboxFiles = readdirSync(join(dir, 'inbox')).filter((f) => f.endsWith('.json')); } catch { continue; }
        if (!inboxFiles.length) continue;
        let oldest: { f: string; mtime: number } | null = null;
        for (const f of inboxFiles) {
          const m = statSync(join(dir, 'inbox', f), { throwIfNoEntry: false })?.mtimeMs ?? 0;
          if (!oldest || m < oldest.mtime) oldest = { f, mtime: m };
          // T2-D: a file at or below the cursor was SHOWN to the agent once and
          // never handled — the cursor advanced on show, not on act, so it will
          // never be shown again (t-666 §6.3 T2, reproduced in a tmp hive).
          if (cursorLp && f.replace(/\.json$/, '') <= cursorLp && !this.shownUnhandledLogged.has(`${id}/${f}`)) {
            this.shownUnhandledLogged.add(`${id}/${f}`);
            this.appendLog({ kind: 'shown-unhandled', agentId: id, file: f, lastProcessed: cursorLp });
          }
        }
        if (oldest && now - oldest.mtime > this.inboxStaleMs && !this.staleLogged.has(`${id}/${oldest.f}`)) {
          this.staleLogged.add(`${id}/${oldest.f}`);
          this.routerStats.stale++;
          this.appendLog({ kind: 'inbox-stale', agentId: id, file: oldest.f, ageMin: Math.round((now - oldest.mtime) / 60000) });
        }
      }
    } catch { /* the next tick retries */ }
  }

  /** t-673: the bus's own liveness, as a first-class log citizen. A router that
   *  dies also kills every detector above; this line turns that into the one
   *  thing a standup can see by tailing log.jsonl: silence. */
  private routerTick(): void {
    const now = Date.now();
    if (this.lastRouterTickAt !== 0 && now - this.lastRouterTickAt < this.routerHeartbeatMs) return;
    this.lastRouterTickAt = now;
    this.appendLog({ kind: 'router-tick', ...this.routerStats });
  }

  // — read helpers (for IPC / UI) —

  registry(): Registry {
    const root = this.root();
    if (!root) return { godId: null, agents: {} };
    return this.readJson<Registry>(join(root, 'registry.json'), { godId: null, agents: {} });
  }
  board(): string {
    const root = this.root();
    return root && existsSync(join(root, 'board.md')) ? readFileSync(join(root, 'board.md'), 'utf8') : '';
  }
  tasks(): unknown {
    const root = this.root();
    // t-529 (W2): corrupt and missing are different things — see readTasksLedger.
    return root ? this.readTasksLedger(root).ledger : { tasks: [] };
  }
  /** t-514 F2: the ledger for READ-ONLY callers (the renderer's IPC poll, the
   *  realtime floor watcher): parsed once per change of tasks.json, not once per
   *  call. SHARED, so never mutate it. Anything that edits cards uses tasks(),
   *  which is a fresh parse. */
  tasksShared(): unknown {
    const root = this.root();
    if (!root) return { tasks: [] };
    const p = join(root, 'tasks.json');
    // t-529 (W2): a `null` fallback tells a failed read apart from a real parse.
    // Missing file = empty ledger, same as ever. A file that EXISTS but did not
    // parse goes through the corruption protocol (aside + git restore) instead
    // of being served as silently empty.
    // t-2085 M1 (Kelly): a RE-ENCODED ledger parses perfectly, so the cached read served the
    // DAMAGED board to the renderer's 5 s poll while the log said last-good was being served and
    // writes were being refused. The human would have been looking at mojibake and reading a log
    // that said otherwise. The cache may only answer for a ledger the guarded path has already
    // scored and cleared, on this exact stamp; anything else goes through readTasksLedger, which is
    // the one place that knows. Cost: one scored read per change of the file, then the cache again.
    const stamp = fileStamp(p);
    if (stamp !== this.lastMojibakeStamp || this.lastMojibakeTripped) return this.readTasksLedger(root).ledger;
    // t-2085 (#2): the cap rides the cached read as well — it is this poll that made the freeze
    // visible, and without the cap here it would read the whole file before reaching the guard.
    const cached = readJsonCached<Record<string, unknown> | null>(p, null, { maxBytes: tasksMaxBytes() });
    if (cached !== null) return cached;
    if (!existsSync(p)) return { tasks: [] };
    return this.readTasksLedger(root).ledger;
  }

  /** t-529 (W2): read the task ledger telling 'corrupt' apart from 'missing'.
   *
   *  Missing = a fresh hive: an empty ledger, and writing against it is fine.
   *  Corrupt = the file EXISTS and does not parse. Protocol, in order:
   *    1. Move it aside as `tasks.json.corrupt-<ts>` — the bytes always survive.
   *    2. Try `git show HEAD:tasks.json` in the hive repo: every writeTasks
   *       commits, so HEAD usually holds the last good ledger. A restore is
   *       written back atomically and served as if nothing had happened.
   *    3. Unrestorable → `corrupt: true`; writeTasks refuses to merge or commit
   *       against it (the pre-t-529 behavior merged against silently-empty and
   *       committed the shrunken ledger — t523-integrity-audit W2).
   *  If even the aside fails (read-only disk), the file is left alone and
   *  `corrupt: true` still blocks writes — never overwrite the only copy. */
  /** t-529c (a): the first write after an UNRESTORED corruption that starts from an EMPTY
   *  ledger (ensureHive seeds one, so emptiness, not absence, is the sign) logs tasks-write-fresh-after-corruption with the aside(s) and clears the
   *  marker. A write on a healthy ledger (someone restored tasks.json) just clears it.
   *  Why not a sticky refusal: the bytes are unparseable and HEAD has no good copy, so
   *  refusing every later write recovers nothing (they are already safe in the aside)
   *  and would stop the floor until a human steps in; what must not happen is a silent
   *  restart from nothing, and this makes both paths (reader-first and writer-first) loud. */
  private reportFreshAfterCorruption(root: string, fromEmpty: boolean): void {
    const marker = join(root, UNRESOLVED_TASKS_MARKER);
    if (!existsSync(marker)) return;
    let asides: string[] = [];
    try { asides = readFileSync(marker, 'utf8').split('\n').filter(Boolean); } catch { /* unreadable: still clear it below */ }
    if (fromEmpty) this.appendLog({ kind: 'tasks-write-fresh-after-corruption', asides });
    try { rmSync(marker, { force: true }); } catch { /* a stale marker only repeats this log once */ }
  }

  /** t-761 (b): a ledger we could put back, WITHOUT touching anything yet. HEAD first (the copy
   *  t-529 has always restored from), then the asides newest-first — `tasks.json.corrupt-<iso>-<rand>`
   *  sorts lexically, so newest is last. Read-only on purpose: R1/H2 showed that renaming the live
   *  path before knowing whether anything can replace it is how the floor ends up with no board, so
   *  every caller now asks this FIRST and only then decides.
   *  Declared limit: an aside is a ledger from an earlier moment. Older-but-real beats empty, and
   *  which one it was is logged (`from`/`source`) so nobody has to guess afterwards. */
  /** t-2085 (#1): the copy this app wrote last, beside the ledger. HEAD is not enough on its own —
   *  hiveCommitter commits `add -A`, so a sweep carries a re-encoded or oversize ledger INTO HEAD
   *  and the only "good" copy becomes the damaged one. This file is only ever written from the
   *  object writeTasks just merged, so it cannot be poisoned by another writer's serializer.
   *  Git-ignored on purpose: it would otherwise double every ledger commit. */
  private lastGoodLedgerPath(root: string): string { return join(root, 'tasks.json.last-good'); }

  /** t-2085 L1 (Kelly): while a ledger is held, every `tasks()` and every 5 s poll was recomputing
   *  the candidate — and when last-good cannot serve that is a `spawnSync git show` (8 s timeout) on
   *  main, about fifteen call sites plus the poll. A small cousin of the freeze this card fixes.
   *  Keyed on the LEDGER's stamp: while it is held nothing writes to it, and a human repair changes
   *  the stamp and so re-asks. Only the three HELD branches use it. The pre-existing corrupt branch
   *  keeps its direct call on purpose: that one MINTS an aside, which changes the set of candidates
   *  while the ledger's stamp stays put — exactly the state a cache keyed on that stamp would get
   *  wrong. */
  private candidateCache: { stamp: string; value: { ledger: { tasks?: unknown }; from: 'last-good' | 'head' | 'aside'; source: string } | null } | null = null;
  private restoreCandidateFor(root: string, p: string): { ledger: { tasks?: unknown }; from: 'last-good' | 'head' | 'aside'; source: string } | null {
    const stamp = fileStamp(p);
    if (this.candidateCache && this.candidateCache.stamp === stamp) return this.candidateCache.value;
    const value = this.ledgerRestoreCandidate(root);
    this.candidateCache = { stamp, value };
    return value;
  }

  private ledgerRestoreCandidate(root: string): { ledger: { tasks?: unknown }; from: 'last-good' | 'head' | 'aside'; source: string } | null {
    const usable = (text: string): { tasks?: unknown } | null => {
      try {
        const l = JSON.parse(text) as { tasks?: unknown };
        if (!l || typeof l !== 'object' || !Array.isArray(l.tasks)) return null;
        // t-2085 (#1): parsing is not enough any more. A re-encoded ledger parses, and the git
        // sweep commits it, so HEAD and the asides can each hold damage — restoring from one of
        // those is how a single bad writer becomes permanent. A candidate has to be a board AND
        // undamaged.
        return looksReEncoded(text) ? null : l;
      } catch { return null; }
    };
    try {
      const res = this.git(['show', 'HEAD:tasks.json'], root);
      if (res.ok) {
        const l = usable(res.out);
        if (l) return { ledger: l, from: 'head', source: 'HEAD:tasks.json' };
      }
    } catch { /* HEAD cannot serve — it is EMPTY exactly when the sweep committed the disappearance */ }
    // t-2085 K2 (Kelly, god's decision): last-good comes AFTER a HEAD that can still serve, not
    // before it. My first cut preferred it always, and Kelly found the regression that buys: it is
    // written by `writeTasks` alone, so once agents move their cards through the helper and god
    // writes through his own tool, last-good is the board as of the last RENDERER edit — days old —
    // while HEAD is at most one sweep old. Preferring it would serve, and on the next deliberate
    // write PERSIST, an older board than HEAD holds: t-529's silent shrink by a new route.
    // Ordering it second keeps the incident fixed, because a damaged HEAD now fails `usable` (K1),
    // which is exactly the case last-good exists for.
    try {
      const lg = this.lastGoodLedgerPath(root);
      if (existsSync(lg)) {
        const l = usable(readFileSync(lg, 'utf8'));
        if (l) return { ledger: l, from: 'last-good', source: 'tasks.json.last-good' };
      }
    } catch { /* unreadable: the asides are still there */ }
    let names: string[] = [];
    try { names = readdirSync(root).filter((f) => f.startsWith('tasks.json.corrupt-')).sort(); } catch { return null; }
    for (const name of names.reverse()) {
      try {
        const l = usable(readFileSync(join(root, name), 'utf8'));
        if (l) return { ledger: l, from: 'aside', source: name };
      } catch { /* that aside is unusable too; try the one before it */ }
    }
    return null;
  }

  /** t-761 R1/H1: the incident state is the ledger being ABSENT — it was renamed away and nothing
   *  put it back. Every reader used to return an empty board from there, so the valid aside sitting
   *  right next to it was never consulted: the fallback existed but could not be reached from the
   *  state that gave the card its name. Recovery on absence closes that, and a first run with no
   *  history is still a legitimately empty board (no HEAD copy, no aside → nothing to recover). */
  private recoverMissingLedger(root: string, p: string): { ledger: { tasks?: unknown }; from: string; source: string } | null {
    const candidate = this.ledgerRestoreCandidate(root);
    if (!candidate) return null;
    try {
      this.atomicWriteJson(p, candidate.ledger, { mode: 0o600 });
      invalidateJsonCache(p);
    } catch { return null; }
    this.appendLog({ kind: 'tasks-restored-on-absence', from: candidate.from, source: candidate.source });
    return { ledger: candidate.ledger, from: candidate.from, source: candidate.source };
  }

  /** t-761: a parse failure is not yet evidence of corruption. The ledger is 2.2 MB and every
   *  writer that is not atomic (an agent's `json.dump` straight onto the file, which is how this
   *  bit twice on 2026-09-19) leaves a window in which a READER sees a truncated prefix. The old
   *  code renamed the live file away on that first failed parse, so a reader's 5 s poll destroyed
   *  the board a writer was in the middle of producing — and the "corrupt" aside was then found to
   *  be perfectly valid JSON, because the writer finished into the renamed inode.
   *  So: retry, and compare the BYTES of the failed reads to tell the two cases apart. Two failed
   *  reads that differ are a file being written; identical ones only prove no progress during the
   *  window, which is why the caller holds the path instead of giving it up. `attempts` and the sleep are
   *  small on purpose: this runs only on the failure path, and 3 x 20 ms is far longer than the
   *  window a single write leaves, while still invisible to the 5 s poll that calls it. */
  private parseTasksLedger(p: string): { ok: true; ledger: { tasks?: unknown }; raw: string } | { ok: false; moving: boolean; unreadable?: string; attempts: number; raw: string } {
    // "Moving" is decided on the BYTES, not on the stamp. A stamp comparison looks right and is the
    // first thing one writes, but mtimeMs has millisecond granularity and a writer rewriting the same
    // path with a similar length inside one millisecond leaves ino:size:mtime unchanged — my own churn
    // test caught that as a 1-in-3 flake, which in production reads as "stable, therefore corrupt" and
    // quarantines a live file. Two failed reads that differ is direct evidence of a writer; identical
    // failing bytes are indistinguishable from real corruption and are treated as corruption (declared
    // limit: a writer that rewrites byte-identical garbage is not detectable here).
    let previous: string | null = null;
    let moved = false;
    for (let attempt = 1; attempt <= TASKS_READ_ATTEMPTS; attempt++) {
      let raw: string;
      try {
        raw = readFileSync(p, 'utf8');
      } catch (e) {
        // t-2085 (#2, Jim's separate note): the old code read EVERY read error as "the file moved
        // under us", which logged the 1.17 GB ledger as `tasks-read-transient` — "someone is
        // writing" — for ever, so the one line the log did carry pointed away from the fault.
        // Only ENOENT is a vanished file. ERR_STRING_TOO_LONG and ENOMEM are the file being too
        // big to hold, EACCES/EIO are the file being unreadable, and none of those is transient or
        // gets better by retrying: they are reported as themselves and held, not retried.
        const code = (e as { code?: string } | null)?.code;
        if (code === 'ENOENT') return { ok: false, moving: true, attempts: attempt, raw: '' };
        return { ok: false, moving: false, unreadable: code ?? (e instanceof Error ? e.message : String(e)), attempts: attempt, raw: '' };
      }
      try {
        return { ok: true, ledger: JSON.parse(raw) as { tasks?: unknown }, raw };
      } catch { /* try again below, or give up and let the caller run the corruption protocol */ }
      if (previous !== null && raw !== previous) moved = true;
      previous = raw;
      if (attempt < TASKS_READ_ATTEMPTS) {
        try { tasksReadRetryHook?.(attempt); } catch { /* a test seam must never change the outcome */ }
        sleepSync(tasksReadRetryMs());
      }
    }
    return { ok: false, moving: moved, attempts: TASKS_READ_ATTEMPTS, raw: previous ?? '' };
  }

  /** t-2085 (#2): is this ledger past the cap, and if so what do we serve instead? Returns the
   *  ledger to serve in memory (never null when it answers), or `null` when the file is of a sane
   *  size and should be read normally.
   *
   *  The log line is deduplicated on the file's stamp, not on a timer: `tasks()` is called from
   *  about fifteen places and the renderer polls every 5 s, so one line per tick would bury the
   *  log it belongs to. One line per DISTINCT oversize file is what a human needs — and a writer
   *  that keeps growing the file changes the stamp, so growth is still reported. */
  private lastOversizeStamp: string | null = null;
  /** t-2089 P3: the last op+code logged by `git()`, so a repeated failure is one line and not one
   *  per sweep. Same purpose as `lastOversizeStamp` above, which t-2085 added for m03. */
  private lastGitFailure: string | null = null;
  private ledgerOversize(root: string, p: string): { tasks?: unknown } | null {
    let size: number;
    try { size = statSync(p).size; } catch { return null; }  // a stat that fails is the read's problem, not the cap's
    const max = tasksMaxBytes();
    if (size <= max) { this.lastOversizeStamp = null; return null; }
    const stamp = fileStamp(p);
    const candidate = this.restoreCandidateFor(root, p);
    if (stamp !== this.lastOversizeStamp) {
      this.lastOversizeStamp = stamp;
      this.appendLog({ kind: 'tasks-oversize', bytes: size, max, from: candidate ? candidate.from : null, source: candidate ? candidate.source : null });
    }
    return candidate ? candidate.ledger : { tasks: [] };
  }

  /** t-761: are the live bytes already safe in an aside? Only then may a write take the path. */
  private tasksBytesPreserved(root: string, p: string): boolean {
    try {
      const live = readFileSync(p, 'utf8');
      return readdirSync(root)
        .filter((f) => f.startsWith('tasks.json.corrupt-'))
        .some((f) => { try { return readFileSync(join(root, f), 'utf8') === live; } catch { return false; } });
    } catch { return false; }
  }

  private lastMojibakeStamp: string | null = null;
  private lastMojibakeTripped = false;
  private readTasksLedger(root: string): { ledger: { tasks?: unknown }; corrupt: boolean; tripped?: boolean; held?: 'oversize' | 'unreadable' | 'mojibake' } {
    const p = join(root, 'tasks.json');
    if (!existsSync(p)) {
      const back = this.recoverMissingLedger(root, p);
      return { ledger: back ? back.ledger : { tasks: [] }, corrupt: false };
    }
    // t-2085 (#2): the cap, before anything reads the bytes. The incident's app was not wrong about
    // the file — it was willing to read it. Note what this does NOT do: it does not rename or copy
    // the oversize file. t-761's rule holds here for the same reason it holds for a failed parse,
    // and more so, since the bytes are the only evidence of what the broken writer produced.
    const over = this.ledgerOversize(root, p);
    if (over) return { ledger: over, corrupt: true, held: 'oversize' };
    const parsed = this.parseTasksLedger(p);
    if (parsed.ok) {
      // t-2085 (#1): the incident's ledger PARSED. Every guard before this card reacted to a parse
      // failure, so a file whose text had been re-encoded four times over was served and committed
      // as a healthy board. Scored once per stamp: tasks() is called from about fifteen places and
      // the renderer polls every 5 s, and this is a scan of the whole file.
      const stamp = fileStamp(p);
      if (stamp !== this.lastMojibakeStamp) {
        this.lastMojibakeStamp = stamp;
        this.lastMojibakeTripped = looksReEncoded(parsed.raw);
        if (this.lastMojibakeTripped) {
          const { pairs, clean } = mojibakeStats(parsed.raw);
          const candidate = this.restoreCandidateFor(root, p);
          this.appendLog({ kind: 'tasks-mojibake', pairs, clean, from: candidate ? candidate.from : null, source: candidate ? candidate.source : null });
        }
      }
      if (this.lastMojibakeTripped) {
        // Held, not quarantined: the bytes stay where they are (t-761's rule) and the board the
        // floor sees is the last one that was written by this app. Writes are refused, because a
        // merge would carry the re-encoded strings of 191 other cards into the next good copy —
        // which is exactly how the incident's damage survived every normal write.
        const candidate = this.restoreCandidateFor(root, p);
        return { ledger: candidate ? candidate.ledger : { tasks: [] }, corrupt: true, held: 'mojibake' };
      }
      return { ledger: parsed.ledger, corrupt: false };
    }
    if (parsed.unreadable !== undefined) {
      // Unreadable for a reason that will not pass: too long to hold, out of memory, EACCES, EIO.
      // Serve what we have and hold writes, loudly and under its own name — a retry loop on this
      // is the forever-loop the incident actually ran.
      const candidate = this.restoreCandidateFor(root, p);
      this.appendLog({ kind: 'tasks-unreadable', reason: parsed.unreadable, from: candidate ? candidate.from : null, source: candidate ? candidate.source : null });
      return { ledger: candidate ? candidate.ledger : { tasks: [] }, corrupt: true, held: 'unreadable' };
    }
    if (parsed.moving) {
      // t-761: the bytes moved under us — someone is writing. Touch NOTHING: no aside, no restore,
      // no marker. `corrupt: true` still refuses writes this round (a merge against a half-read
      // ledger is the loss this whole protocol exists to prevent), and the next poll reads a whole
      // file. Quarantining here is what left the floor without a board.
      this.appendLog({ kind: 'tasks-read-transient', attempts: parsed.attempts });
      return { ledger: { tasks: [] }, corrupt: true };
    }
    // t-761 R2/H2b (Ryan): the rule god signed is that a READ never takes the live bytes away — and the
    // first cut applied it only to the branch with nothing to restore. With a candidate in hand the read
    // still renamed the path and wrote the candidate over it, which loses a paused writer's work just as
    // completely: their fd stays attached to the renamed inode, so their finished ledger lands in an
    // ASIDE while the live path holds the older candidate, and every later read serves the old one.
    // Copy-and-overwrite is no better — any replacement of the path detaches that fd.
    // So a read now does exactly two things: preserve the bytes once (evidence), and SERVE the fallback
    // IN MEMORY with writes refused. The FILE is only ever restored where there are no live bytes to
    // protect: an absent ledger (recoverMissingLedger) or a deliberate write.
    const candidate = this.ledgerRestoreCandidate(root);
    if (this.tasksBytesPreserved(root, p)) {
      // Same stuck bytes as an earlier round: no second aside (a 5 s poll would mint one per tick) and
      // no second refusal — but keep serving the fallback so the UI is not blank while this lasts.
      return { ledger: candidate ? candidate.ledger : { tasks: [] }, corrupt: true };
    }
    const aside = `${p}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}-${shortRand()}`;
    try {
      copyFileSync(p, aside);
    } catch {
      this.appendLog({ kind: 'tasks-corrupt', aside: null, restored: false, held: true });
      return { ledger: candidate ? candidate.ledger : { tasks: [] }, corrupt: true, tripped: true };
    }
    try { appendFileSync(join(root, UNRESOLVED_TASKS_MARKER), aside + '\n', 'utf8'); } catch { /* best effort */ }
    if (candidate) {
      this.appendLog({ kind: 'tasks-corrupt', aside, restored: 'in-memory', from: candidate.from, source: candidate.source, held: true });
      return { ledger: candidate.ledger, corrupt: true, tripped: true };
    }
    // t-529c (a): the aside is already remembered in the marker above. Whoever tripped the protocol
    // (often the renderer's 5 s poll, a READER), the first write that then starts a fresh ledger says
    // so in the log and names the aside, so a restart from nothing is never silent.
    this.appendLog({ kind: 'tasks-corrupt', aside, restored: false, held: true });
    // `tripped` is the round that DISCOVERED the corruption, and it is what makes that one call refuse
    // (t-529c's contract: refuse exactly once, then start fresh). Dropping it here — which my first R3
    // restructure did — turns the discovering write into a silent overwrite of the corrupt bytes.
    return { ledger: { tasks: [] }, corrupt: true, tripped: true };
  }

  /** Persist the task ledger to hive/tasks.json and commit it. Mirrors the
   *  board/message persist pattern: write JSON, log the change, single-commit.
   *
   *  MERGES by card id instead of clobbering. Callers hold PARTIAL models of a
   *  card — the renderer's kanban parser knows nine fields, the god writes as
   *  many as the work needs (`result`, the verbatim Slack reply posted back to
   *  the user; `repo`; `scope`; `origin`; `commit`; …). A wholesale write meant
   *  one small edit through the UI deleted every unmodelled field on EVERY card
   *  on the board. Now an unmentioned field keeps its on-disk value.
   *
   *  Deleting a card still works: the incoming list IS the membership, so a card
   *  dropped from it (TasksKanban dismiss, the voice delete_task action) is
   *  gone. Merging protects fields, never card membership. */
  writeTasks(tasks: HiveTask[]): void {
    const root = this.root();
    if (!root) return;
    this.ensureHive();
    const path = join(root, 'tasks.json');
    // t-529 (W2): the old read used the shared fallback, so a CORRUPT ledger
    // arrived here as silently empty, the merge ran against nothing, and the
    // commit below cemented the shrunken ledger. Now a corrupt-and-unrestored
    // ledger refuses this write outright: the caller's list was read before
    // the corruption was discovered, so acting on it would finish the loss.
    // The bytes are already aside; the NEXT write starts a fresh ledger.
    // t-530: the stamp is taken around the read, so a write that lands DURING
    // the read counts as a change too (stamp null).
    const read = (): { ledger: { tasks?: unknown }; corrupt: boolean; tripped?: boolean; held?: 'oversize' | 'unreadable' | 'mojibake'; stamp: string | null } => {
      const before = fileStamp(path);
      const current = this.readTasksLedger(root);
      return { ...current, stamp: fileStamp(path) === before ? before : null };
    };
    let base = read();
    // t-2085 (#2): a HELD ledger is refused here and nowhere else — before `tasksBytesPreserved`,
    // which reads the live file whole. On the 1.17 GB ledger that read is the very cost the cap
    // exists to refuse (and it throws, so the answer would be "not preserved" after paying for it).
    // There is also nothing for the corrupt branch below to do: those bytes parse, or cannot be
    // held in a string at all, so there is no aside to make and no fresh start to take. The ledger
    // served is last-good/HEAD, in memory; the file is left exactly as the broken writer left it.
    if (base.held) {
      this.appendLog({ kind: 'tasks-write-refused', reason: base.held });
      return;
    }
    if (base.corrupt) {
      // t-761 R1/H2: a READ now leaves unreadable-and-unrestorable bytes where they are (copied aside,
      // never renamed) so a paused writer can still finish. A WRITE is a deliberate act, so it may take
      // the path once the bytes are safe — but only if the protocol tripped BEFORE this call. Refusing
      // exactly once, on the call that discovers the corruption, is t-529c's contract (reader-first:
      // the next write starts fresh; writer-first: one refusal, then the same).
      if (base.tripped || !this.tasksBytesPreserved(root, path)) {
        this.appendLog({ kind: 'tasks-write-refused', reason: 'corrupt-ledger' });
        return;
      }
      // The protocol tripped on an EARLIER call, the bytes are already safe in an aside, and someone is
      // deliberately asking for a board: take the path (atomically — it is never left absent, which is
      // the whole point of this card) instead of refusing for ever.
      // R3: base on what the READ SERVED, not on empty. Since a read no longer restores the file, a
      // corrupt-and-preserved ledger may still have a perfectly good candidate behind it (HEAD, or an
      // older aside), and `base.ledger` is that candidate. Hardcoding `{ tasks: [] }` here would throw
      // away cards we had just recovered and hand this card's own data loss back through the writer.
      base = { ledger: base.ledger ?? { tasks: [] }, corrupt: false, stamp: fileStamp(path) };
    }
    let incoming: unknown[] = tasks;
    let merged = mergeTaskLedger(base.ledger?.tasks, incoming);
    // t-530 (t-523 §2): another writer (the god's shell, a webhook, an agent)
    // can write tasks.json between the read above and the write below, and the
    // old read-modify-write silently dropped their change: a card they added
    // was not in this caller's list, so it vanished. Re-stat just before the
    // write; if the file moved, re-read it and rebase this write onto it
    // (rebaseTaskWrite), at most 3 times. What is left is the microseconds
    // between this check and the rename; closing that needs a cross-process
    // lock, which this deliberately avoids. t-530d: a writer that lands on every
    // attempt still loses its latest change once the 3 attempts are spent; that is
    // logged (tasks-write-rebase-exhausted), not silent. See rebaseTaskWrite for
    // the other declared limits (a deletion beats a concurrent edit; key order).
    for (let attempt = 1; attempt <= 3 && fileStamp(path) !== base.stamp; attempt++) {
      const latest = read();
      if (latest.corrupt) {
        this.appendLog({ kind: 'tasks-write-refused', reason: latest.held ?? 'corrupt-ledger' });
        return;
      }
      incoming = rebaseTaskWrite(base.ledger?.tasks, latest.ledger?.tasks, incoming);
      merged = mergeTaskLedger(latest.ledger?.tasks, incoming);
      base = latest;
      this.appendLog({ kind: 'tasks-write-rebased', attempt });
    }
    if (fileStamp(path) !== base.stamp) this.appendLog({ kind: 'tasks-write-rebase-exhausted', attempts: 3 });
    // t-2006: stamp doneAt on whatever this write moved INTO done, against the
    // base it was finally merged against (the rebase loop above may have moved
    // that base, so this runs after the loop, not inside it). One choke point
    // for every path that can finish a card.
    merged = stampDoneAt(base.ledger?.tasks, merged, new Date().toISOString());
    this.atomicWriteJson(path, { tasks: merged }, { mode: 0o600 }); // t-529: was writeJson — a crash mid-write truncated the ledger
    invalidateJsonCache(path); // t-514 F2: the next shared read re-parses
    // t-2085 (#1): the same bytes, beside it, as the copy a damaged ledger is served from. Written
    // from the merged object we just wrote — never copied from the file, so no other writer's
    // encoding can reach it. Best-effort: a hive that cannot take this copy must still take the
    // write, exactly as it did before this card.
    // AFTER invalidateJsonCache on purpose: t-514 F2's pin requires the ledger write and the cache
    // drop to be adjacent, and that pin is worth more than the two lines of distance. Nothing reads
    // this copy in between — it is a side copy for a later restore, not part of the write.
    try { this.atomicWriteJson(this.lastGoodLedgerPath(root), { tasks: merged }, { mode: 0o600 }); } catch { /* the ledger itself is written */ }
    this.appendLog({ kind: 'tasks', count: merged.length });
    this.reportFreshAfterCorruption(root, !(Array.isArray(base.ledger?.tasks) && base.ledger.tasks.length > 0));
    this.commit(`hive: tasks (${merged.length})`, { expedite: true }); // the tasks restore reads HEAD: keep it fresh
  }

  /** Append one card against the latest on-disk ledger. Renderer callers must
   *  use this instead of re-writing a collection they read before another
   *  source (webhook, Slack, god, voice) added work. Idempotent by task id. */
  addTask(task: HiveTask): boolean {
    const ledger = this.tasks() as { tasks?: HiveTask[] };
    const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
    if (tasks.some((current) => current?.id === task.id)) return false;
    this.writeTasks([...tasks, task]);
    return true;
  }

  /** Patch one card against the latest on-disk ledger, preserving unrelated
   *  cards and fields (notably webhook.tokenHash and Slack thread metadata). */
  patchTask(id: string, patch: Partial<Omit<HiveTask, 'id'>>): boolean {
    const ledger = this.tasks() as { tasks?: HiveTask[] };
    const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
    const index = tasks.findIndex((task) => task?.id === id);
    if (index < 0) return false;
    const next = tasks.slice();
    // t-2159 F9: stamp updatedAt on EVERY patch (unless the caller set it explicitly),
    // so staleness is finally computable. Mirrors the convention the embedded
    // hive-tasks.cjs `set` command already follows (field-set loop above).
    next[index] = { ...tasks[index], ...patch, id, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.writeTasks(next);
    return true;
  }

  /**
   * t-2159 F12: card/worker lifecycle sync. Called when an agent is archived (tab closed,
   * temp worker finished) or deleted. Before this, its `doing`/`blocked` cards stayed
   * assigned to nobody-running forever and its unread inbox sat there with no sender ever
   * told (Jim's assessment, F12). Two effects, both loud:
   *  1. every card assigned to it in doing/blocked goes back to `todo`, UNASSIGNED, with the
   *     old assignee appended to `assigneeHistory` and a WIP note appended to `notes`;
   *  2. every pending inbox message from a known agent (or god) is bounced to its sender
   *     through notifySender ('recipient archived' / 'recipient deleted'), and the file moves
   *     to inbox/.bounced/ so it is no longer pending (kept on disk, and a second archive
   *     cannot bounce it twice). Harness/system mail is moved but not bounced.
   * God is never released. Best-effort: never throws into a lifecycle handler.
   */
  releaseRetiredAgent(id: string, reason: 'archived' | 'deleted'): { cards: string[]; bounced: number } {
    const out = { cards: [] as string[], bounced: 0 };
    const root = this.root();
    if (!root) return out;
    let reg: ReturnType<HiveManager['registry']>;
    try { reg = this.registry(); } catch { return out; }
    const godId = reg.godId ?? 'god';
    if (id === godId || reg.agents[id]?.isGod) return out;
    const at = new Date().toISOString();
    try {
      const ledger = this.tasks() as { tasks?: HiveTask[] };
      const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
      const next = tasks.map((t) => {
        if (!t || t.assignee !== id || (t.status !== 'doing' && t.status !== 'blocked')) return t;
        out.cards.push(t.id);
        const note = `WIP released ${at}: assignee ${id} was ${reason} while this card was ${t.status}; ${t.status === 'blocked' && hasOpenAsk(t) ? 'kept blocked (open human question)' : 'back to todo'}, unassigned (history in assigneeHistory). Check ${id}'s workspace for partial work before re-assigning.`;
        const prev: unknown = t.notes;
        // keep the card's own shape: string -> append a line, array -> push, absent -> string
        const notes = Array.isArray(prev) ? [...prev, note] : typeof prev === 'string' && prev ? `${prev}\n${note}` : note;
        // a blocked card with an unanswered human question stays blocked (unassigned, with the
        // note and history) so the open ask keeps its context on the ASK ME board
        const keepBlocked = t.status === 'blocked' && hasOpenAsk(t);
        const history = Array.isArray(t.assigneeHistory) ? t.assigneeHistory : [];
        // explicit null: mergeTaskLedger keeps an on-disk field the write omits, so null is
        // the ledger's one way to clear it. The old value lives on in assigneeHistory.
        return { ...t, assignee: null, status: keepBlocked ? 'blocked' : 'todo', notes, updatedAt: at,
          assigneeHistory: [...history, { assignee: id, releasedAt: at, reason, fromStatus: t.status }] } as unknown as HiveTask;
      });
      if (out.cards.length) {
        this.writeTasks(next);
        this.appendLog({ kind: 'cards-released', agentId: id, reason, cards: out.cards });
      }
    } catch { /* a refused/corrupt ledger write stays refused; the inbox half still runs */ }
    try {
      const inbox = join(this.agentDir(id), 'inbox');
      if (existsSync(inbox)) {
        const held = join(inbox, '.bounced');
        for (const name of readdirSync(inbox)) {
          if (!name.endsWith('.json')) continue;
          const file = join(inbox, name);
          let msg: HiveMessage | null = null;
          try { msg = JSON.parse(readFileSync(file, 'utf8')) as HiveMessage; } catch { continue; } // unreadable: leave it where it is
          if (!msg || typeof msg.from !== 'string') continue;
          const fromAgent = msg.from !== id && (msg.from === godId || !!reg.agents[msg.from]);
          if (fromAgent && !String(msg.subject ?? '').startsWith('[undelivered')) {
            this.notifySender(msg, `recipient ${reason} — "${id}" left the floor with this unread`,
              `Your message to ${id} was NOT handled: the agent was ${reason} with it still unread in its inbox. It is kept in ${id}'s inbox/.bounced/ but nobody will act on it. Re-send to a live agent or to god.\n\n--- original body ---\n${msg.body}`);
            out.bounced++;
          }
          try { mkdirSync(held, { recursive: true }); renameSync(file, join(held, name)); } catch { /* stays pending */ }
        }
        if (out.bounced) this.appendLog({ kind: 'inbox-bounced-on-retire', agentId: id, reason, count: out.bounced });
      }
    } catch { /* best-effort */ }
    return out;
  }

  /** Delete only the named card from the latest on-disk ledger. */
  deleteTask(id: string): boolean {
    const ledger = this.tasks() as { tasks?: HiveTask[] };
    const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
    const next = tasks.filter((task) => task?.id !== id);
    if (next.length === tasks.length) return false;
    this.writeTasks(next);
    return true;
  }
  // ─── t-2004: automatic card archiving ──────────────────────────────────────

  /** Absolute path of the hive's card archive, or null when there is no hive. */
  private taskArchivePath(): string | null {
    const root = this.root();
    return root ? join(root, TASK_ARCHIVE_FILE) : null;
  }

  /** The archived cards, newest-archived last. Read straight off disk: this is
   *  a cold path (an operator asking "where did t-123 go"), not the 5 s poll,
   *  so it deliberately does NOT join the shared parse cache that keeps
   *  `tasks.json` hot — caching a file nobody reads twice costs memory and buys
   *  nothing. Missing or unreadable reads as empty, never a throw. */
  archivedTasks(): ArchivedTask[] {
    const p = this.taskArchivePath();
    if (!p || !existsSync(p)) return [];
    try {
      return archiveList(JSON.parse(readFileSync(p, 'utf8')));
    } catch {
      return [];
    }
  }

  /** One archived card by id, or null. The lookup an operator actually makes. */
  archivedTask(id: string): ArchivedTask | null {
    if (!id) return null;
    return this.archivedTasks().find((entry) => entry?.id === id) ?? null;
  }

  /** t-2004: the archive's bytes are the ONLY copy of a card once the ledger has
   *  let it go, so an archive that exists and does not parse is never read as
   *  "empty" and overwritten. Copy it aside first — same protocol as
   *  `readTasksLedger`, and for the same reason — and only then start a new one.
   *  Returns false when even the aside failed, which refuses the whole run: no
   *  card may leave the ledger while the archive cannot safely take it. */
  private archiveBaseFor(p: string): { ok: true; existing: unknown } | { ok: false } {
    if (!existsSync(p)) return { ok: true, existing: { archived: [] } };
    let raw: string;
    // Unreadable is NOT "empty". A refusal here must be loud, or a permissions
    // problem on the archive looks exactly like a floor that stopped growing.
    try { raw = readFileSync(p, 'utf8'); } catch (e) {
      this.appendLog({ kind: 'tasks-archive-refused', reason: 'archive-unreadable', error: String(e) });
      return { ok: false };
    }
    try { return { ok: true, existing: JSON.parse(raw) }; } catch { /* fall through */ }
    const aside = `${p}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}-${shortRand()}`;
    try { copyFileSync(p, aside); } catch {
      this.appendLog({ kind: 'tasks-archive-refused', reason: 'unparseable-archive', aside: null });
      return { ok: false };
    }
    this.appendLog({ kind: 'tasks-archive-corrupt', aside });
    return { ok: true, existing: { archived: [] } };
  }

  /**
   * Move settled `done` cards out of `tasks.json` and into `tasks-archive.json`.
   *
   * ORDER IS THE WHOLE DESIGN, and it is: plan → WRITE THE ARCHIVE → remove from
   * the ledger. Every failure then lands on the safe side of the only invariant
   * that matters, which is that no card may be lost:
   *
   *   - the archive write throws, or its base was unreadable → nothing is removed
   *     from the ledger, and the run is a no-op. The floor stays big; it does not
   *     lose a card.
   *   - the archive lands and the LEDGER write is then refused (a corruption
   *     discovered mid-run) or the process dies → the cards are in BOTH files.
   *     Visible twice is a cosmetic bug; the next run re-archives them and
   *     `mergeTaskArchive` folds the duplicate back onto one entry, keeping the
   *     first `archivedAt`. The reverse order has no such recovery: a card
   *     removed from the ledger before the archive is durable is simply gone.
   *
   * CONCURRENCY. The removal goes through `writeTasks`, never straight to the
   * path, so it inherits t-530's rebase: a card an agent ADDS between this read
   * and this write survives, and a field it changes on a card we keep survives.
   * What the rebase gives us for the cards we are removing is equally important
   * — a deletion beats a concurrent edit, so an agent re-touching a card we are
   * archiving does not resurrect it half-merged. Its work is not lost either: it
   * is in the archive, under its id.
   *
   * Declared limit: a card an agent REOPENS (done → doing) in that same window
   * is still archived, because the plan was made against the pre-reopen read.
   * It is in `tasks-archive.json` with every field it had, and it is logged.
   * Closing that needs a cross-process lock, which this hive deliberately avoids
   * (see `writeTasks`).
   *
   * Cheap when there is nothing to do: a run that archives nothing writes no
   * file, touches no cache and makes no commit, so this can sit on a timer.
   */
  archiveDoneTasks(opts: { now?: number; days?: unknown } = {}): {
    archived: number; remaining: number; held: ArchivePlan['held']; reason?: string
  } {
    // A FUNCTION, not a shared constant: `{ ...empty }` is a shallow copy, so a
    // single `empty` would hand every caller the same nested `held` object.
    const nothing = (): { archived: 0; remaining: number; held: ArchivePlan['held'] } =>
      ({ archived: 0, remaining: 0, held: { openQuestion: 0, noTimestamp: 0, tooRecent: 0 } });
    const root = this.root();
    const p = this.taskArchivePath();
    if (!root || !p) return { ...nothing(), reason: 'no-hive' };

    // t-529/t-761: a ledger that is corrupt, or being written right now, is not a
    // ledger to make removal decisions from. Refuse the round; the next one reads
    // a whole file. This is the same gate `writeTasks` applies, taken EARLY so a
    // torn read cannot even reach the archive write.
    const current = this.readTasksLedger(root);
    if (current.corrupt) {
      this.appendLog({ kind: 'tasks-archive-refused', reason: 'corrupt-ledger' });
      return { ...nothing(), reason: 'corrupt-ledger' };
    }
    const tasks = Array.isArray(current.ledger?.tasks) ? current.ledger.tasks : [];
    const days = taskArchiveDays(opts.days);
    const plan = planTaskArchive(tasks, { now: opts.now ?? Date.now(), days });
    if (plan.archive.length === 0) {
      return { archived: 0, remaining: tasks.length, held: plan.held };
    }

    const base = this.archiveBaseFor(p);
    if (!base.ok) return { ...nothing(), remaining: tasks.length, reason: 'archive-unusable' };
    try {
      this.atomicWriteJson(p, mergeTaskArchive(base.existing, plan.archive), { mode: 0o600 });
    } catch (e) {
      this.appendLog({ kind: 'tasks-archive-refused', reason: 'archive-write-failed', error: String(e) });
      return { ...nothing(), remaining: tasks.length, reason: 'archive-write-failed' };
    }

    // t-2004 R1 (Jim): the cards may leave the ledger now — but the list we hand
    // writeTasks must be built from a read taken AFTER the archive write, never
    // from the plan's `keep`. writeTasks bases its t-530 rebase on its own read,
    // which happens later still, so a writer landing between the plan and here
    // sat in a window NOTHING was guarding: the plan's stale membership then
    // deleted a card another agent had added and reverted its edits. Measured,
    // not theorised. Only the removals cross that window now.
    const fresh = this.readTasksLedger(root);
    if (fresh.corrupt) {
      // The cards are in the archive and still on the board: duplicated, not
      // lost, and the next run folds the duplicate back onto one entry.
      this.appendLog({ kind: 'tasks-archive-unconfirmed', archived: plan.archive.length, ledgerUnreadable: true });
      return { ...nothing(), reason: 'ledger-unconfirmed' };
    }
    const applied = applyArchiveRemovals(fresh.ledger?.tasks, plan.removals);
    if (applied.changedSincePlan.length > 0) {
      // Each of these is a card edited or reopened since the plan. It STAYS on
      // the board with that change intact; its archive copy is a stale duplicate
      // the next round reconciles.
      this.appendLog({ kind: 'tasks-archive-changed-since-plan', ids: applied.changedSincePlan });
    }
    if (applied.removed.length === 0) {
      this.appendLog({ kind: 'tasks-archive-unconfirmed', archived: plan.archive.length, stillOnBoard: applied.changedSincePlan.length });
      return { ...nothing(), remaining: applied.keep.length, reason: 'ledger-unconfirmed' };
    }
    // A pure deletion against a current read: writeTasks merges, rebases over
    // its own (now the only) window, writes atomically, invalidates the shared
    // parse cache and commits — the archive file rides along in that commit.
    this.writeTasks(applied.keep as HiveTask[]);

    // writeTasks is `void` and it is allowed to REFUSE (a corruption discovered
    // between our read and its own). Claiming "archived 144" when the board
    // still holds all 144 would be a log that lies at exactly the moment someone
    // reads it to find out what happened, so confirm the removal landed instead
    // of assuming it. One extra parse, only ever on a run that archived
    // something — at most once per beat, never on the steady-state no-op path.
    const after = this.readTasksLedger(root);
    const left = Array.isArray(after.ledger?.tasks) ? after.ledger.tasks : [];
    const stillThere = new Set(left.map((e) => (e && typeof e === 'object' && !Array.isArray(e)
      ? (e as Record<string, unknown>).id : null)).filter((id): id is string => typeof id === 'string'));
    const notRemoved = applied.removed.filter((id) => stillThere.has(id)).length;
    // ONE branch for both ways the confirmation can fail, because the honest
    // statement is the same in both: we cannot say the cards left the board.
    //   - `after.corrupt`: the re-read did not parse, so an EMPTY `left` is the
    //     corruption protocol's fallback, not evidence of a successful removal.
    //     Reading it as success is precisely the mistake this check exists to
    //     avoid, and it is the likelier of the two — a refused writeTasks is
    //     usually refused BECAUSE the ledger went unreadable.
    //   - `notRemoved > 0`: the write landed but our deletion did not survive it
    //     (rebase exhaustion, or another writer re-adding the card).
    if (after.corrupt || notRemoved > 0) {
      // The cards are SAFE either way: they are in the archive, and as far as we
      // know still on the board. Duplicated, not lost — the side of the ordering
      // this is built to fail on. The next run archives them again and
      // mergeTaskArchive folds the duplicate back onto one entry, keeping the
      // first archivedAt.
      this.appendLog({
        kind: 'tasks-archive-unconfirmed',
        archived: applied.removed.length,
        stillOnBoard: notRemoved,
        ledgerUnreadable: after.corrupt
      });
      return { ...nothing(), remaining: left.length, reason: 'ledger-unconfirmed' };
    }
    this.appendLog({
      kind: 'tasks-archived',
      count: applied.removed.length,
      days,
      remaining: applied.keep.length,
      held: plan.held,
      keptChangedSincePlan: applied.changedSincePlan.length
    });
    return { archived: applied.removed.length, remaining: applied.keep.length, held: plan.held };
  }

  memory(id: string): string {
    const p = join(this.agentDir(id), 'memory.md');
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }
  /** Whether an agent has recorded NON-TRIVIAL memory — i.e. has appended real
   *  notes beyond the boilerplate header ensureAgent seeds. Lets the voice
   *  read-layer answer "what has the team remembered" and enumerate who has
   *  anything worth reading (every registered agent technically has a memory.md,
   *  but most of the floor's history lives in a handful of them). Cheap: reads a
   *  small markdown file; never throws. Works for ANY id, active OR archived. */
  hasMemory(id: string): boolean {
    const p = join(this.agentDir(id), 'memory.md');
    if (!existsSync(p)) return false;
    try {
      // A fresh seed is ~90 chars (one header line + the prompt). Anything
      // meaningfully longer means the agent appended durable facts.
      return readFileSync(p, 'utf8').trim().length > 200;
    } catch { return false; }
  }
  inbox(id: string): HiveMessage[] {
    return this.listMessages(join(this.agentDir(id), 'inbox'));
  }
  /** Read an agent's OUTBOX (messages it has authored/sent). Symmetric with
   *  inbox(); the router drains live outbox files into recipients' inboxes and
   *  archives the original under outbox/.sent, so a sent message survives there. */
  outbox(id: string): HiveMessage[] {
    return this.listMessages(join(this.agentDir(id), 'outbox'));
  }

  /**
   * Voice read-layer: recent message CONTENT (inbox + outbox bodies) for the
   * operator briefing, REDACTED main-side. This is the message-content half of
   * the voice query surface (the activity half is logTail()).
   *
   * Modes:
   *   - { id }                → the single message with that id, wherever it lives.
   *   - { agentId }           → recent messages in that agent's mailbox only.
   *   - {}                    → recent messages across the whole floor, newest first.
   * `limit` caps the list (default 12, max 40); `includeArchived` (default true)
   * also reads the handled subfolders (inbox/.done, outbox/.sent).
   *
   * SECURITY: every subject + body is passed through redactSecrets() here, in
   * main, so no secret and no raw body ever crosses IPC. Delivered messages exist
   * in both the sender's outbox/.sent and the recipient's inbox/.done; we dedup
   * by message id so each appears once.
   *
   * t-680: the dedup/redact/sort/limit logic below the file walk is
   * selectVoiceMessages() above — a pure function a test can exercise directly
   * against a synthetic `tagged` array, instead of hand-forking it. This method
   * is now only the I/O half: walk the folders, tag each raw record, delegate.
   */
  voiceMessages(opts: { agentId?: string; id?: string; limit?: number; includeArchived?: boolean } = {}): VoiceMessage[] {
    const root = this.root();
    if (!root) return [];
    const agentsDir = join(root, 'agents');
    if (!existsSync(agentsDir)) return [];

    const onlyAgent = typeof opts.agentId === 'string' ? opts.agentId.trim() : '';
    const includeArchived = opts.includeArchived !== false; // default true

    let owners: string[];
    try {
      owners = onlyAgent
        ? [onlyAgent]
        : readdirSync(agentsDir).filter((id) => !id.startsWith('.') && existsSync(this.agentDir(id)));
    } catch {
      return [];
    }

    const tagged: TaggedMessage[] = [];
    for (const owner of owners) {
      const base = this.agentDir(owner);
      const folders: Array<{ dir: string; direction: 'inbox' | 'outbox'; archived: boolean }> = [
        { dir: join(base, 'inbox'), direction: 'inbox', archived: false },
        { dir: join(base, 'outbox'), direction: 'outbox', archived: false }
      ];
      if (includeArchived) {
        folders.push({ dir: join(base, 'inbox', '.done'), direction: 'inbox', archived: true });
        folders.push({ dir: join(base, 'outbox', '.sent'), direction: 'outbox', archived: true });
      }
      for (const f of folders) {
        for (const msg of this.listMessages(f.dir)) {
          tagged.push({ msg, owner, direction: f.direction, archived: f.archived });
        }
      }
    }
    return selectVoiceMessages(tagged, opts);
  }

  /** t-588 (Kelly's BLOCK on the Inbox EVERYONE feed, 8e551fc): read+parse+redact
   *  every message on the floor ONCE, ever — never again on a later call, no
   *  matter how many times it's polled. `voiceMessages()` above was reused first
   *  (it already merges, dedups and redacts exactly what the feed needs), but it
   *  is a full synchronous re-scan of EVERY message file on EVERY call — on this
   *  floor (5,501 files / 12.9 MB) that is 0.86-1.33s of the Electron MAIN
   *  process blocked, every 5s, for as long as the feed's tab is open: PTY
   *  output, hooks and every other IPC call freeze for that whole window, and it
   *  only gets worse as the floor accumulates history. `voiceMessages()` itself
   *  is UNCHANGED (the voice-briefing feature's one-off queries still cost what
   *  they always did — that's fine at their call rate) — this is a SEPARATE
   *  reader, purpose-built for a recurring poll.
   *
   *  Why the content cache is safe and correct, not just fast: a hive message
   *  JSON is written once and never edited (HIVE_PROTOCOL.md) — its only later
   *  mutation is being RENAMED into a `.done`/`.sent` archive folder, which does
   *  not change its content, and its filename is always its own `id` (every
   *  message this hive has ever written follows this — see hive/PROTOCOL.md and
   *  every existing `send()`/router call site). So once a given id has been
   *  read+redacted once, it never needs re-reading — regardless of which of the
   *  4 folders it currently lives in, or whether it moved between calls.
   *
   *  Per-poll cost with the cache warm: one `readdir` per (agent × folder) —
   *  cheap, async, and does not touch file CONTENTS — plus a `readFile` for
   *  ids seen for the very first time (normally zero, once the floor's current
   *  history has been read once). Never a JSON.parse or a redactSecrets() call
   *  on an id already in `routedMessageCache`. See
   *  test/t588-routed-messages-perf.test.cjs's "an unchanged floor triggers
   *  zero readFile calls on the second poll" — the exact behaviour Kelly's
   *  BLOCK asked to be pinned by a test, not just asserted in prose.
   *
   *  `readMessageFile` is its own method (not inlined) specifically so a test
   *  can wrap it and count calls, the same spy technique
   *  test/t583-s3-tick-cost.test.cjs already uses on `registry`. */
  private async readMessageFile(path: string): Promise<VoiceMessage | null> {
    let raw: string;
    try { raw = await readFileAsync(path, 'utf8'); } catch { return null; }
    let m: Partial<HiveMessage>;
    try { m = JSON.parse(raw); } catch { return null; }
    if (typeof m.id !== 'string' || typeof m.from !== 'string' || typeof m.to !== 'string') return null;
    return {
      id: m.id,
      conversation: m.conversation ?? '',
      from: m.from,
      to: m.to,
      act: (m.act ?? 'inform') as MessageAct,
      subject: redactSecrets(m.subject ?? ''),
      body: redactSecrets(m.body ?? ''),
      requires_reply: !!m.requires_reply,
      direction: 'inbox', // t-588: never read back — the feed shows from/to, not a per-agent mailbox side
      owner: '',
      archived: false,
      created_at: m.created_at ?? ''
    };
  }

  /** Every hive message on the floor, newest first, for the Inbox EVERYONE
   *  feed's recurring poll. See the doc comment above `readMessageFile` for why
   *  this exists beside `voiceMessages()` rather than replacing it. */
  async routedMessagesFeed(limit = 40): Promise<VoiceMessage[]> {
    const root = this.root();
    if (!root) return [];
    const agentsDir = join(root, 'agents');
    if (!existsSync(agentsDir)) return [];
    let owners: string[];
    try { owners = readdirSync(agentsDir).filter((id) => !id.startsWith('.') && existsSync(this.agentDir(id))); }
    catch { return []; }

    // Kelly's review of the first cut, both nits folded in here:
    // (a) every id this listing pass actually sees is tracked in `seen`; any
    //     cached id NOT in it (its owner agent was deleted, or every copy of
    //     that message was pruned) is evicted below, so a removed agent's
    //     messages don't linger in the feed until the next app restart.
    // (b) new reads are queued as thunks and run through `runLimited`
    //     (ROUTED_READ_CONCURRENCY at a time) rather than as one unbounded
    //     Promise.all — kinder to the fs thread pool on a cold poll over a
    //     large, never-before-seen history (thousands of ids at once).
    const seen = new Set<string>();
    const pending: Array<() => Promise<void>> = [];
    for (const owner of owners) {
      const base = this.agentDir(owner);
      const folders = [
        [join(base, 'inbox'), 'inbox'], [join(base, 'inbox', '.done'), 'inbox'],
        [join(base, 'outbox'), 'outbox'], [join(base, 'outbox', '.sent'), 'outbox']
      ] as const;
      for (const [dir, kind] of folders) {
        let names: string[];
        try { names = await readdirAsync(dir); } catch { continue; }
        for (const name of names) {
          if (!name.endsWith('.json')) continue;
          const id = name.slice(0, -'.json'.length);
          seen.add(id);
          // t-588: the whole point — never re-read a known file name. t-588d: except
          // once, when the cached copy came from an outbox and this one sits in an
          // inbox: the DELIVERED copy wins (a bounce or forward keeps the id but not
          // the to/from/subject), whichever of the two the walk reached first.
          const cached = this.routedMessageCache.has(id) ? this.routedMessageCache.get(id) : undefined;
          if (cached && !(cached.kind === 'outbox' && kind === 'inbox')) continue;
          const path = join(dir, name);
          pending.push(async () => {
            const msg = await this.readMessageFile(path);
            if (!msg) return;
            // Reads finish in any order (runLimited), so the same rule applies here.
            const prev = this.routedMessageCache.get(id);
            if (!prev || (prev.kind === 'outbox' && kind === 'inbox')) this.routedMessageCache.set(id, { msg, kind });
          });
        }
      }
    }
    if (pending.length > 0) await runLimited(pending, ROUTED_READ_CONCURRENCY);
    for (const id of this.routedMessageCache.keys()) if (!seen.has(id)) this.routedMessageCache.delete(id);

    // Kelly's BLOCK on 3bba53d: the cache above is keyed by FILE NAME (right for
    // "never re-read a file we've seen" — that's a filesystem fact, not a message
    // fact), but a message's inner `id` is NOT always its filename. deliver()
    // writes a recipient's inbox copy as `${msg.id}.json` (id === filename there),
    // but a SENDER's own outbox copy can be named however that agent's send path
    // named it — so the SAME message (same inner id, same content) can occupy TWO
    // cache entries: one from the sender's outbox/.sent, one from the recipient's
    // inbox/.done. Left ungrouped, this cache would show it as two feed entries
    // (duplicate React keys, since both share `id`); adjacent in time, the OLD
    // code let groupRepeats "merge" them into a false "2× — the same message,
    // repeated" badge, when it is really ONE message counted twice. The cache
    // itself is correctly keyed by filename (nothing above this line changes);
    // only the OUTPUT is deduped here, by the message's own id.
    // t-588d (Kelly's nit on 039a32c): the two copies are NOT always identical — a
    // bounce, forward or rewrite keeps the id with a different to/from/subject
    // (11 of 3,114 ids on the floor, always a sender's outbox copy against a
    // recipient's inbox copy). Keep the DELIVERED one: an inbox copy replaces an
    // outbox copy, never the reverse, so the survivor no longer depends on the
    // walk or read order.
    const byId = new Map<string, { msg: VoiceMessage; kind: 'inbox' | 'outbox' }>();
    for (const entry of this.routedMessageCache.values()) {
      const prev = byId.get(entry.msg.id);
      if (!prev || (prev.kind === 'outbox' && entry.kind === 'inbox')) byId.set(entry.msg.id, entry);
    }
    const out = [...byId.values()].map((entry) => entry.msg);
    out.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    return out.slice(0, Math.max(1, Math.min(ROUTED_FEED_MAX_LIMIT, Math.round(limit))));
  }

  /** Tests only: routedMessagesFeed()'s cache is meant to live for the process's
   *  whole life, so a test that writes its own fixture files under a fresh temp
   *  home never needs this — it exists only for a test that reuses one
   *  HiveManager across two DIFFERENT fixture states. */
  clearRoutedMessageCache(): void { this.routedMessageCache.clear(); }

  /** Count undrained inbox messages for an agent (cheap — for the fleet snapshot). */
  inboxBacklog(id: string): number {
    const dir = join(this.agentDir(id), 'inbox');
    if (!existsSync(dir)) return 0;
    try { return readdirSync(dir).filter((f) => f.endsWith('.json')).length; } catch { return 0; }
  }
  /** Install the Antigravity (`agy`) lifecycle-hook bridge: write the normalizer
   *  shim and merge a `munder-hive` hook group into agy's global hooks.json so a
   *  Gemini worker reports PreToolUse/PostToolUse/Stop/PreInvocation/PostInvocation
   *  to this HookServer (live status + guarded idle delivery), reusing the Claude pipeline.
   *
   *  Two agy-isms handled: (1) antigravity-cli#49 — agy LOADS hooks from
   *  `~/.gemini/antigravity-cli/hooks.json` but TRIGGERS from `~/.gemini/config/
   *  hooks.json`, so we write BOTH; (2) commands go to cmd.exe and agy mangles
   *  embedded quotes, so the shim path must be space-free (hive roots are).
   *  Runtime-scoped by AGENT_ID (the shim no-ops for non-hive agy sessions), so
   *  this global config never disturbs the user's own `agy` usage. Best-effort,
   *  idempotent (only our own group is overwritten). */
  private installAgyHooks(): void {
    const root = this.root();
    if (!root) return;
    const shim = join(root, 'bin', 'agy-hook.cjs');
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(shim, AGY_HOOK_SHIM, 'utf8');
    // Bundled node, not bare `node` — agy's hooks run with a stripped PATH too.
    const tool = (event: string) => ({
      matcher: '*',
      hooks: [{ type: 'command', command: this.nodeRunUnquoted(shim, event), timeout: 0 }]
    });
    const plain = (event: string) => ({
      hooks: [{ type: 'command', command: this.nodeRunUnquoted(shim, event), timeout: 0 }]
    });
    const group = {
      PreToolUse: [tool('PreToolUse')],
      PostToolUse: [tool('PostToolUse')],
      PreInvocation: [plain('PreInvocation')],
      PostInvocation: [plain('PostInvocation')],
      Stop: [plain('Stop')]
    };
    const gem = join(homedir(), '.gemini');
    for (const p of [join(gem, 'config', 'hooks.json'), join(gem, 'antigravity-cli', 'hooks.json')]) {
      try {
        mkdirSync(dirname(p), { recursive: true });
        let existing: Record<string, unknown> = {};
        if (existsSync(p)) {
          try { existing = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { existing = {}; }
        }
        existing['munder-hive'] = group;
        writeFileSync(p, JSON.stringify(existing, null, 2), 'utf8');
      } catch { /* best-effort per file */ }
    }
  }

  /** Official Google Gemini CLI lifecycle bridge. Gemini's hook payload is
   *  already snake_case; the shim maps event names into HookServer's common
   *  vocabulary and translates deny/steering replies back to Gemini.
   *
   *  The system settings path is per agent. Gemini merges object and array
   *  settings across layers, so auth and user settings remain in their normal
   *  GEMINI_CLI_HOME while this trusted bridge stays isolated. */
  private installGeminiHooks(dir: string): string {
    const home = join(dir, '.gemini-hive');
    const settingsPath = join(home, 'system-settings.json');
    try {
      mkdirSync(home, { recursive: true });
      const shim = join(home, 'gemini-hook.cjs');
      writeFileSync(shim, GEMINI_HOOK_SHIM, 'utf8');
      const hook = (name: string, matcher?: string) => ({
        ...(matcher ? { matcher } : {}),
        sequential: true,
        hooks: [{
          name: `munder-hive-${name}`,
          type: 'command',
          command: this.nodeRunUnquoted(shim),
          timeout: 30000
        }]
      });
      const settings = {
        hooksConfig: { enabled: true, notifications: false },
        hooks: {
          SessionStart: [hook('session-start')],
          BeforeAgent: [hook('before-agent')],
          BeforeTool: [hook('before-tool', '.*')],
          AfterTool: [hook('after-tool', '.*')],
          AfterAgent: [hook('after-agent')]
        }
      };
      writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');
    } catch (e) { console.error('[hive] installGeminiHooks failed:', e); }
    return settingsPath;
  }

  /** Codex lifecycle-hook bridge → hive parity for a `codex` worker (live status),
   *  the codex counterpart of installAgyHooks().
   *
   *  t-792: this used to promise "Stop→inbox-drain" parity. That drain was REMOVED
   *  (HookServer's Stop branch returns {} and says why: never turn unread mail into a forced
   *  continuation at Stop), so the promise was dead for Claude and Codex alike and
   *  Jim found people still planning against it. What actually re-engages a quiet
   *  worker is the wake watchdog — mail, or t-792's second reason, an open card.
   *
   *  Codex's hook contract is already Claude-shaped: snake_case stdin
   *  (hook_event_name/tool_name/tool_input/session_id/cwd) and a matching response
   *  contract, where `Stop` honoring {decision:'block',reason} means "continue,
   *  using reason as the next prompt" — exactly what drainForStop() returns. So we
   *  reuse the Claude `cth-hook` shim VERBATIM (no translator, unlike agy) and let
   *  HookServer handle everything unchanged.
   *
   *  ISOLATION: rather than mutate the user's global Codex configuration (which
   *  also holds their login), we point this worker at a PER-AGENT CODEX_HOME
   *  (`<dir>/.codex`, alongside Claude's settings.json) holding our own config.toml
   *  with `[hooks]` tables — so the hooks fire ONLY for hive workers and a personal
   *  `codex` run is untouched. Rollout directories are linked into that isolated
   *  home from namespaced paths under the standard global scan roots. The user's
   *  auth.json is linked in and their config.toml is copied + extended
   *  (login + model/provider/trust settings still apply).
   *
   *  ACCOUNT (t-676): the auth.json link TARGET is account-aware. The decision is
   *  codexAuthLinkPlan()'s (shared/codexAccounts.ts — the full decision table);
   *  this method only executes it: link the named account's auth.json when it
   *  exists, link NOTHING when the account dir exists but has no auth.json yet
   *  (an honest logged-out state — never a silent fallback), and on a missing dir
   *  or invalid name link the global default instead WITH an account-fallback log
   *  line (same shape as the Claude one, index.ts). Everything else in here —
   *  packages symlink, config.toml seeding, rollout exposure — stays sourced from
   *  the GLOBAL ~/.codex unchanged.
   *  Returns the CODEX_HOME path for the caller to put in the worker's env. */
  private installCodexHooks(dir: string, agentId: string, account?: string): string {
    const home = join(dir, '.codex');
    try {
      mkdirSync(home, { recursive: true });
      const userHome = join(homedir(), '.codex');
      // Symlink the login (the account's, or the global default's) so the
      // isolated home authenticates as them. (config.toml is NOT symlinked —
      // we write our own below, seeded from theirs, because it must carry our
      // [hooks] tables.) Fall back to copy where symlinks need privilege
      // (Windows). Idempotent — skip if already linked.
      const plan = codexAuthLinkPlan(account, homedir());
      const authDest = join(home, 'auth.json');
      if (plan.action === 'fallback-default') {
        console.warn(`[account] ${agentId}: ${plan.warning}`);
        this.appendLog({ kind: 'account-fallback', agentId, requested: plan.requested, warning: plan.warning });
      }
      // t-676 R1 (angela's first pass): the per-agent .codex dir PERSISTS across
      // spawns, so the link must RECONCILE with the plan every spawn. Creating
      // only when absent made an account switch silently keep the OLD credential
      // (and made the fallback warning false). We only ever replace or remove a
      // symlink the app itself created: a regular file at authDest (a Windows
      // copy-fallback product, or something the CLI wrote directly) is NEVER
      // deleted — it may be credential material; it is left and logged.
      // NAME presence, never target existence: existsSync FOLLOWS symlinks, so a
      // DANGLING dest (the account dir was deleted out from under us — the
      // documented v1 remove flow) would read as 'no link', the create would
      // throw EEXIST on the occupied name, and the fallback warning would lie
      // about where the worker is authenticated (t-676 R2).
      // This guard asks NAME OCCUPANCY, not credential usability — ON PURPOSE.
      // shared/codexAccounts.ts asks the other question (is there a usable
      // login?) and FOLLOWS links there; a dangling auth.json must keep
      // planning 'skip' there. Kelly measured all five of its sites (t-676 R2
      // guidance): do NOT unify the two modules' answers.
      const nameExists = (p: string): boolean => { try { lstatSync(p); return true; } catch { return false; } };
      if (plan.action !== 'skip') {
        const authSrc = plan.src;
        if (nameExists(authDest) && lstatSync(authDest).isSymbolicLink()) {
          let same = false;
          if (existsSync(authSrc)) {
            // realpathSync THROWS on a dangling link — that is 'not same', and
            // the catch keeps the throw from aborting the rest of this method.
            try { same = realpathSync(authDest) === realpathSync(authSrc); } catch { same = false; }
          }
          if (!same) {
            try { unlinkSync(authDest); } catch { /* leave the stale link; best-effort */ }
          }
        }
        if (!nameExists(authDest)) {
          if (existsSync(authSrc)) {
            try { symlinkSync(authSrc, authDest); }
            // The copy fallback predates t-676 (Windows symlink privilege): it
            // copies the credential, so a later reconcile treats the result as
            // an untouchable regular file (logged, never deleted).
            catch { try { copyFileSync(authSrc, authDest); } catch { /* best-effort */ } }
          }
          // else: the source login vanished since the last spawn — no link is
          // the honest state (same as a logged-out account), nothing to remove
          // because the guard above already dropped any stale symlink.
        } else if (!lstatSync(authDest).isSymbolicLink()) {
          this.appendLog({ kind: 'account-reconcile-skipped', agentId, account: account ?? null, reason: 'existing auth.json is not an app-managed symlink — left untouched' });
        }
      } else if (nameExists(authDest)) {
        // skip = the account has no login: a stale (incl. DANGLING) link would
        // keep the worker authenticated as a PREVIOUSLY assigned account —
        // remove ours.
        if (lstatSync(authDest).isSymbolicLink()) {
          try { unlinkSync(authDest); } catch { /* best-effort */ }
        } else {
          this.appendLog({ kind: 'account-reconcile-skipped', agentId, account: account ?? null, reason: 'existing auth.json is not an app-managed symlink — left untouched' });
        }
      }
      // The managed app-server daemon used by Codex Remote Control is launched
      // from the standalone install rooted at $CODEX_HOME/packages. Share the
      // user's installed binaries without duplicating them into every agent.
      const packagesSrc = join(userHome, 'packages');
      const packagesDest = join(home, 'packages');
      if (existsSync(packagesSrc) && !existsSync(packagesDest)) {
        try {
          symlinkSync(packagesSrc, packagesDest, process.platform === 'win32' ? 'junction' : 'dir');
        } catch { /* remote integration falls back to a local TUI if unavailable */ }
      }
      // Wire lifecycle hooks via config.toml `[hooks]` tables — the user-layer
      // discovery surface Codex actually scans. (A bare $CODEX_HOME/hooks.json is
      // plugin-scoped — referenced FROM a plugin manifest — and is NOT discovered
      // for a plain config dir; verified empirically that it never fires.) We seed
      // this config.toml from the user's (their model/provider/trust settings carry
      // over) and append a `[[hooks.<Event>]]` group per event, each pointing at the
      // SAME cth-hook shim — reused verbatim (Codex's hook payload + response are
      // already Claude-shaped, so HookServer/drainForStop run unchanged). Regenerated
      // each spawn (idempotent). A single-quoted TOML literal avoids path escaping
      // (hive roots are space/quote-free). NOTE: hooks fire in INTERACTIVE codex
      // sessions (how hive workers run), not in headless `codex exec`.
      //
      // `timeout` IS SECONDS HERE — do NOT copy Claude's `timeout: 0` sentinel into
      // this file. Codex parses the key as `timeout_sec` and normalizes it with
      // `timeout_sec.unwrap_or(600).max(1)`, so 0 does not mean "no timeout": it is
      // floored to ONE SECOND, the shortest budget there is. That shipped through
      // v0.3.7 and made every codex worker log `SessionStart hook (failed) — hook
      // timed out after 1s` (same for UserPromptSubmit), because each hook cold-starts
      // the Electron binary via hive-node and then waits on hooks.sock — measured
      // 0.08-0.16s idle but 0.6-0.7s under 8 concurrent spawns, which is exactly what
      // session start and prompt dispatch look like. 30s clears that by two orders of
      // magnitude while still capping a wedged shim well before its own 5s internal
      // cap stops mattering; bare omission (600s) would leave a hang looking like a
      // freeze. Verify any change with codex's own resolver, no model spend:
      // `codex app-server` → initialize → `hooks/list` reports the normalized
      // timeoutSec per event.
      const shim = this.shimPath();
      const agentConfigPath = join(home, 'config.toml');
      // t-758 root cause #1: read what this agent's OWN config.toml already has — a real Codex
      // session may have written a project trust decision there — BEFORE it is overwritten below.
      const previousAgentConfig = existsSync(agentConfigPath) ? readFileSync(agentConfigPath, 'utf8') : '';
      let config = existsSync(join(userHome, 'config.toml'))
        ? readFileSync(join(userHome, 'config.toml'), 'utf8') : '';
      // t-792 (C): before the hooks tables go on the end — a bare key after a table header
      // would belong to that table, not the top level.
      config = seedReasoningEffort(config, CODEX_REASONING_EFFORT);
      // t-2138: a live worker must never stop at Codex's startup "update available" prompt — it is
      // an interactive menu, so every nudge is refused ('an interactive menu is open') until a
      // human picks an option, and the human's report was Codex "half dead with autoupdate ON".
      // Upgrades are the human's call with the floor stopped (the same rule t-2029 applies to
      // Claude). The key is read by the codex binary itself (codex-cli 0.154).
      config = seedTopLevelSetting(config, 'check_for_update_on_startup', 'false');
      // t-758 root cause #1: carry over any project trust the freshly-seeded config is silent
      // about, so regenerating this file every spawn does not erase what Codex itself decided.
      config = preserveProjectTrust(config, previousAgentConfig);
      if (shim) {
        const events = ['PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop',
          'SessionStart', 'UserPromptSubmit', 'PreCompact', 'PostCompact'];
        config += '\n# --- munder-hive lifecycle hooks (auto-generated; do not edit) ---\n';
        for (const ev of events) {
          config += `\n[[hooks.${ev}]]\n[[hooks.${ev}.hooks]]\ntype = "command"\ncommand = '${this.nodeRunUnquoted(shim)}'\ntimeout = 30\n`;
        }
      }
      writeFileSync(join(home, 'config.toml'), config, 'utf8');

      // Keep each worker's CODEX_HOME isolated while putting its rollout data
      // below Codex's standard scan roots. External usage tools can then discover
      // the sessions without understanding the hive's private directory layout.
      this.exposeCodexDataDirs(home, userHome, agentId);
    } catch (e) { console.error('[hive] installCodexHooks failed:', e); }
    return home;
  }

  private exposeCodexDataDirs(home: string, userHome: string, agentId: string): void {
    for (const kind of ['sessions', 'archived_sessions'] as const) {
      try { this.exposeCodexDataDir(home, userHome, agentId, kind); }
      catch (e) { console.error(`[hive] exposeCodexDataDir(${kind}) failed:`, e); }
    }
  }

  private moveCodexDataDir(from: string, to: string): void {
    try {
      renameSync(from, to);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      cpSync(from, to, { recursive: true, force: false, errorOnExist: true });
      rmSync(from, { recursive: true, force: true });
    }
  }

  private exposeCodexDataDir(
    home: string,
    userHome: string,
    agentId: string,
    kind: 'sessions' | 'archived_sessions'
  ): void {
    const root = this.root();
    if (!root) return;
    if (!agentId || basename(agentId) !== agentId || agentId === '.' || agentId === '..') {
      throw new Error(`invalid agent id: ${agentId}`);
    }
    const source = join(home, kind);
    const scanRoot = join(userHome, kind, 'munder-difflin');
    const hiveId = createHash('sha1').update(root).digest('hex').slice(0, 12);
    const target = join(scanRoot, hiveId, agentId);

    let sourceStat: ReturnType<typeof lstatSync> | null = null;
    try { sourceStat = lstatSync(source); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }

    if (sourceStat?.isSymbolicLink()) {
      let current: string | null = null;
      try { current = realpathSync(source); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        unlinkSync(source);
        sourceStat = null;
      }
      if (current) {
        const rel = relative(realpathSync(scanRoot), current);
        const scope = dirname(rel);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)
          && dirname(scope) === '.' && basename(rel) === agentId) return;
        throw new Error(`${source} points outside ${scanRoot}`);
      }
    }
    if (sourceStat && !sourceStat.isDirectory()) throw new Error(`${source} is not a directory`);

    mkdirSync(dirname(target), { recursive: true });
    if (sourceStat) {
      if (existsSync(target)) {
        if (readdirSync(target).length > 0) throw new Error(`${source} and ${target} both contain data`);
        rmSync(target, { recursive: true, force: true });
      }
      this.moveCodexDataDir(source, target);
    } else if (!existsSync(target)) {
      mkdirSync(target, { recursive: true });
    }

    try {
      symlinkSync(target, source, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (e) {
      if (!existsSync(source) && existsSync(target)) {
        try { this.moveCodexDataDir(target, source); } catch { /* data remains at target */ }
      }
      throw e;
    }
  }

  /** Remove rollout directories moved under the user's standard Codex scan
   *  roots before a full hive reset removes the isolated CODEX_HOME links. */
  removeExposedCodexData(): void {
    const root = this.root();
    if (!root) return;
    const agents = join(root, 'agents');
    if (!existsSync(agents)) return;
    const userHome = join(homedir(), '.codex');

    for (const entry of readdirSync(agents, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const kind of ['sessions', 'archived_sessions'] as const) {
        const source = join(agents, entry.name, '.codex', kind);
        try {
          if (!lstatSync(source).isSymbolicLink()) continue;
          const target = realpathSync(source);
          const scanRoot = realpathSync(join(userHome, kind, 'munder-difflin'));
          const rel = relative(scanRoot, target);
          const scope = dirname(rel);
          if (!rel || rel.startsWith('..') || isAbsolute(rel)
            || dirname(scope) !== '.' || basename(rel) !== entry.name) continue;
          rmSync(target, { recursive: true, force: true });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
            console.error('[hive] removeExposedCodexData failed:', e);
          }
        }
      }
    }
  }

  /** Pi (earendil-works) bridge. Pi has a rich `pi.on(event, …)` lifecycle but no
   *  Claude-shaped hook file; instead we drop a bundled EXTENSION into a PER-AGENT
   *  PI_CODING_AGENT_DIR (so the user's global ~/.pi is never mutated) that, when Pi
   *  loads it, posts cth-hook-shaped payloads to HIVE_SOCK on tool_call/agent_end and
   *  auto-approves tool calls when the floor is in auto mode (HIVE_AUTO_APPROVE).
   *  Emitting an `agent_end`→`Stop` keeps the harness status in step (→ idle), which
   *  lets the renderer idle inbox-wake nudge deliver mail. Returns the per-agent dir
   *  for PI_CODING_AGENT_DIR.
   *
   *  LIVE-UNVERIFIED: Pi's exact extension-discovery path + event API need BYOK keys
   *  to confirm; this is written best-effort and wrapped so a wrong guess can never
   *  break the spawn. The renderer nudge is the guaranteed drain regardless. */
  private installPiHooks(dir: string): string {
    const home = join(dir, '.pi-agent');
    try {
      // Pi discovers extensions under its agent dir; we write to the documented
      // `extensions/` location (and keep it isolated per agent).
      const extDir = join(home, 'extensions');
      mkdirSync(extDir, { recursive: true });
      writeFileSync(join(extDir, 'hive-bridge.js'), PI_EXTENSION, 'utf8');
      // A manifest so Pi auto-loads the extension on start (best-effort; harmless if
      // Pi ignores it). Kept minimal and hive-authored.
      const manifest = { name: 'munder-hive-bridge', version: '0.3.1', main: 'extensions/hive-bridge.js', auto: true };
      writeFileSync(join(home, 'extensions.json'), JSON.stringify(manifest, null, 2), 'utf8');
    } catch (e) { console.error('[hive] installPiHooks failed:', e); }
    return home;
  }

  /** OpenCode (anomalyco/opencode) bridge — god Decision 1 (native plugin, not proxy).
   *  OpenCode has no Claude-shaped Stop hook, but its plugin API exposes a real
   *  `session.idle` lifecycle event. We drop a bundled PLUGIN into a PER-AGENT config
   *  dir's `plugin/` folder (OpenCode auto-loads `*.js` plugins from there) that posts
   *  HIVE_SOCK payloads on tool.execute.before/after + session.idle — the same
   *  Stop→drain semantics as codex's hooks, provider-agnostic, no traffic interception.
   *  Returns the config dir for OPENCODE_CONFIG_DIR (isolates from ~/.config/opencode).
   *
   *  LIVE-UNVERIFIED: plugin auto-load + session.idle firing + the inject path need
   *  BYOK keys to confirm; written best-effort, wrapped so it can't break the spawn.
   *  The renderer idle inbox-wake nudge is the guaranteed drain fallback. */
  private installOpenCodePlugin(dir: string, theme?: 'light' | 'dark'): string {
    const home = join(dir, '.opencode');
    try {
      // Theme: OpenCode's `system` theme keeps the terminal's own fg/bg (xterm's,
      // which already follows the app theme) and builds its greys from the
      // detected background, so it reads right on light AND dark. Written to
      // tui.json (current builds) and opencode.json (older builds read `theme`
      // there and migrate it; the migration skips when tui.json already exists).
      // Per-agent dir only, the user's ~/.config/opencode is never touched.
      if (theme) {
        mkdirSync(home, { recursive: true });
        const choice = { theme: 'system' };
        writeFileSync(join(home, 'tui.json'), JSON.stringify({ $schema: 'https://opencode.ai/tui.json', ...choice }, null, 2), 'utf8');
        writeFileSync(join(home, 'opencode.json'), JSON.stringify({ $schema: 'https://opencode.ai/config.json', ...choice }, null, 2), 'utf8');
      }
      // BOTH `plugin/` and `plugins/`. OpenCode's current docs specify `plugins/`
      // (plural); older builds — and the shape this bridge was originally written
      // against — auto-load from `plugin/` (singular). Since the whole bridge is
      // LIVE-UNVERIFIED (no BYOK keys to prove which the installed version reads),
      // guessing one of them is a coin flip whose losing side is silent: the plugin
      // simply never loads and the agent's only inbox drain becomes the renderer
      // nudge. Writing the same ~2KB file twice costs nothing, is idempotent, and
      // is correct whichever directory the installed OpenCode actually scans.
      for (const name of ['plugin', 'plugins']) {
        const pluginDir = join(home, name);
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(join(pluginDir, 'hive-bridge.js'), OPENCODE_PLUGIN, 'utf8');
      }
    } catch (e) { console.error('[hive] installOpenCodePlugin failed:', e); }
    return home;
  }

  /** Crush (charmbracelet/crush) proxy routing. Crush has NO base-URL env override, so
   *  the generic proxy env-rewrite is a no-op for it; instead we write a per-agent
   *  CRUSH_GLOBAL_CONFIG whose standard providers' `base_url` all point at the loopback
   *  proxy (so whatever model the worker picks, its LLM traffic routes through the
   *  sidecar → synthesized Status/Stop/cost → status goes idle → the terminal
   *  work-order + renderer nudge deliver mail). A per-agent CRUSH_GLOBAL_DATA isolates
   *  session state from the user's global ~/.config/crush. Keys ride BYOK env vars
   *  (Crush reads ANTHROPIC_API_KEY/OPENAI_API_KEY/… directly), so none are written
   *  here. `api` follows the proxy's wire shape (advisory). Returns the config + data
   *  paths for the spawn env.
   *
   *  LIVE-UNVERIFIED: the single-upstream proxy serves one provider/endpoint shape at a
   *  time — for full synthesized events pick a model whose provider matches the
   *  configured upstream (or a local OpenAI-compatible endpoint). Cross-provider mixing
   *  is humanQA; the renderer nudge still delivers mail regardless. */
  private installCrushConfig(dir: string, loopbackUrl: string, api: 'openai' | 'anthropic', theme?: 'light' | 'dark'): { config: string; data: string } {
    const config = join(dir, 'crush.json');
    const data = join(dir, '.crush-data');
    try {
      mkdirSync(data, { recursive: true });
      // Override base_url → loopback for ONLY the provider whose wire-shape matches
      // the proxy (`api`): the single-upstream sidecar forwards bytes unchanged, so
      // routing a different-wire/host provider (e.g. anthropic when api='openai', or
      // openrouter/groq which are openai-wire but different hosts) through it would
      // hit the wrong endpoint and the call would fail. Those are left to their real
      // upstreams (working calls, un-proxied — no synthesized events, but mail still
      // drains via the renderer nudge + the pty-quiescence idle fallback). For the
      // default god (openai-wire) and a local OpenAI-compatible endpoint this routes
      // through the proxy cleanly. Cross-provider Crush-via-proxy is on-device
      // live-verify (Dwight verify-crush MF1; the default god model is openai-wire to
      // match). Literal loopback (Dwight's b1 — no ${VAR} expansion edge cases);
      // Crush merges config so only base_url is rewritten.
      const wireProvider = api === 'anthropic' ? 'anthropic' : 'openai';
      const providers: Record<string, { base_url: string }> = { [wireProvider]: { base_url: loopbackUrl } };
      // Theme: Crush ships one (dark) palette and no light theme, but
      // `options.tui.transparent` stops it painting its own background, so it
      // sits on xterm's, which follows the app theme. Set whenever the app
      // passes a theme, dark included, so both modes look the same way.
      const options = theme ? { tui: { transparent: true } } : undefined;
      writeFileSync(config, JSON.stringify(options ? { providers, options } : { providers }, null, 2), 'utf8');
    } catch (e) { console.error('[hive] installCrushConfig failed:', e); }
    return { config, data };
  }

  /** Grok lifecycle-hook bridge → live hive status, session capture, guarded
   *  inbox delivery, and operator gates for `grok` workers.
   *
   *  Grok supports the same hook events and decision vocabulary as Claude Code,
   *  but its stdin payload uses camelCase keys. A small adapter normalizes those
   *  keys to HookServer's Claude-shaped contract. The hook is installed in the
   *  user's global Grok hook directory because global hooks are trusted and
   *  Grok sessions/resume stay in the user's normal GROK_HOME. The adapter is
   *  strictly scoped by AGENT_ID, so ordinary Grok sessions exit without doing
   *  anything. Best-effort and idempotent. */
  private installGrokHooks(): void {
    const root = this.root();
    if (!root) return;
    try {
      const shim = join(root, 'bin', 'grok-hook.cjs');
      mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(shim, GROK_HOOK_SHIM, 'utf8');
      const tool = (matcher?: string) => ({
        ...(matcher ? { matcher } : {}),
        // Let Grok apply its event-aware defaults (5s normally, 600s for Stop).
        // Grok is a HOOK bridge (not a proxy sidecar), so it is hit by the same
        // `node: command not found` 127 — bundled node here too.
        hooks: [{ type: 'command', command: this.nodeRun(shim) }]
      });
      const hooks = {
        PreToolUse: [tool('.*')],
        PostToolUse: [tool('.*')],
        Stop: [tool()],
        SubagentStop: [tool('.*')],
        SessionStart: [tool('.*')],
        UserPromptSubmit: [tool()],
        PreCompact: [tool('.*')],
        PostCompact: [tool('.*')]
      };
      const hookDir = join(homedir(), '.grok', 'hooks');
      mkdirSync(hookDir, { recursive: true });
      writeFileSync(
        join(hookDir, 'munder-hive.json'),
        JSON.stringify({ hooks }, null, 2),
        'utf8'
      );
    } catch (e) { console.error('[hive] installGrokHooks failed:', e); }
  }

  /** Kimi lifecycle-hook bridge → live status for a `kimi`
   *  worker. (t-792: this said "+ Stop→inbox-drain". That drain was removed from
   *  HookServer's Stop branch — unread mail is never turned into a forced
   *  continuation — so the promise was false here exactly as it was for codex and
   *  for Claude itself.) Structurally installCodexHooks (a per-agent HOME with our own config
   *  seeded from the user's) with installGrokHooks's translating shim — Kimi needs
   *  BOTH halves, and no existing bridge has them together.
   *
   *  ISOLATION: kimi resolves its data dir as
   *  `homeDir ?? process.env.KIMI_CODE_HOME ?? join(homedir(), '.kimi-code')`, so a
   *  per-agent KIMI_CODE_HOME gives this worker its own config.toml, sessions and
   *  logs while the user's `kimi` runs untouched. The login (credentials/, oauth/,
   *  device_id, region) is symlinked in so the isolated home authenticates as them.
   *
   *  `bin/` and `updates/` are symlinked too, and NOT for tidiness: kimi's tui.toml
   *  ships `[upgrade] auto_install = true` and its update dir also hangs off
   *  KIMI_CODE_HOME, so a per-agent home without them can re-download the ~183 MB
   *  binary ONCE PER AGENT.
   *
   *  HOOK SHAPE — three things that differ from every other bridge we install, all
   *  read out of the kimi binary (see research/kimi/t351):
   *    1. `[[hooks]]` is a FLAT ARRAY with an `event` field — not codex's nested
   *       `[[hooks.<Event>.hooks]]`, not gemini's per-event object.
   *    2. The zod schema is `.strict()`: one extra key fails the WHOLE config.
   *    3. `timeout` is SECONDS, `int().min(1).max(600)`. Claude's `timeout: 0`
   *       sentinel and installGeminiHooks's `timeout: 30000` are both REJECTED by
   *       validation here. 30 is the value; do not copy either neighbour.
   *
   *  Returns the KIMI_CODE_HOME path for the caller to put in the worker's env,
   *  plus an `error` when the bridge did NOT get installed. The caller MUST
   *  surface that: `canReceiveInbox: true` with no bridge is the one state this
   *  provider's flag and this function were shipped together to prevent, and the
   *  thing lost in silence is not mail (the renderer nudge delivers it anyway) —
   *  it is the PreToolUse HITL deny. A paused or tool-gated Kimi with no shim
   *  runs the tools the operator believes are blocked. */
  private installKimiHooks(dir: string): { home: string; error?: string } {
    const home = join(dir, '.kimi-code');
    try {
      mkdirSync(home, { recursive: true });
      const userHome = join(homedir(), '.kimi-code');
      // Share the human's login and the installed binary; keep sessions/logs/cache
      // per agent (that isolation is the point). Idempotent, best-effort, and a
      // failure here degrades to "kimi asks the user to log in", never a crash.
      for (const entry of ['credentials', 'oauth', 'device_id', 'region', 'bin', 'updates']) {
        const src = join(userHome, entry);
        const dest = join(home, entry);
        if (!existsSync(src) || existsSync(dest)) continue;
        try { symlinkSync(src, dest); }
        catch { try { copyFileSync(src, dest); } catch { /* best-effort per entry */ } }
      }
      // Our own config.toml, seeded from the user's so their model/provider choices
      // carry over, plus the [[hooks]] entries. Regenerated each spawn (idempotent).
      const shim = join(home, 'kimi-hook.cjs');
      writeFileSync(shim, KIMI_HOOK_SHIM, 'utf8');
      let config = existsSync(join(userHome, 'config.toml'))
        ? readFileSync(join(userHome, 'config.toml'), 'utf8') : '';
      const events = ['PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop',
        'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreCompact', 'PostCompact'];
      config += '\n# --- munder-hive lifecycle hooks (auto-generated; do not edit) ---\n';
      for (const ev of events) {
        // `timeout` IS SECONDS and the schema is .strict() with min(1).max(600).
        // Single-quoted TOML literal so the path needs no escaping (hive roots are
        // space-free by construction), matching installCodexHooks.
        config += `\n[[hooks]]\nevent = "${ev}"\ncommand = '${this.nodeRunUnquoted(shim)}'\ntimeout = 30\n`;
      }
      writeFileSync(join(home, 'config.toml'), config, 'utf8');
    } catch (e) {
      console.error('[hive] installKimiHooks failed:', e);
      return { home, error: e instanceof Error ? e.message : String(e) };
    }
    // Check the EFFECT, not the absence of a throw: these two files ARE the
    // bridge. The symlink loop above stays best-effort on purpose (its worst
    // case is "kimi asks the user to log in"); these are not the same class.
    for (const f of ['kimi-hook.cjs', 'config.toml']) {
      if (!existsSync(join(home, f))) return { home, error: `${f} was not written into ${home}` };
    }
    return { home };
  }

  /** Write the hive protocol as a Kimi AGENT FILE and return its path, or
   *  undefined when kimi would refuse it.
   *
   *  This is Kimi's nearest equivalent to Claude's `--append-system-prompt`: a
   *  frontmatter + Markdown definition selected for the new session. The parser's
   *  rules are strict and worth stating, because each one fails the SPAWN:
   *    - frontmatter is mandatory and must be a top-level mapping;
   *    - `description` is REQUIRED and non-empty;
   *    - the body is REQUIRED and non-empty;
   *    - `name` must be kebab-case /^[a-z0-9]+(?:-[a-z0-9]+)*$/ — hive ids
   *      (`stanley-mthkru0l`) pass, anything with `_` or a capital does not;
   *    - there is NO `model` field and NO `mcp` field. It is `model_preference`,
   *      and it accepts only "primary" | "secondary". A `model:` key is a parse
   *      error, not an ignored one.
   *  Returns undefined rather than writing a file kimi will reject, so the caller
   *  can degrade LOUDLY instead of spawning a worker that dies on startup. */
  private installKimiAgentFile(
    dir: string, meta: AgentMeta, prompt: string
  ): { path: string; reason?: undefined } | { path?: undefined; reason: string } {
    const agentsDir = join(dir, '.kimi-code', 'agents');
    const path = join(agentsDir, `${meta.id}.md`);
    // Every refusal leaves the same durable line. The floor message is a toast;
    // log.jsonl is what the operator still has tomorrow, when a Kimi worker died
    // at boot and the question is whether we ever handed it the protocol.
    const fail = (reason: string): { reason: string } => {
      this.appendLog({ kind: 'agent-file', agentId: meta.id, provider: meta.provider, path, ok: false, reason });
      return { reason };
    };
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(meta.id)) {
      return fail(`its agent id "${meta.id}" is not kebab-case, which Kimi's agent-file parser requires`);
    }
    // Kimi requires a NON-EMPTY body. An empty protocol text writes a file that
    // looks fine and is rejected at startup — the exact shape this whole function
    // now guards against, and one the caller cannot see.
    if (!prompt.trim()) {
      return fail('the hive protocol text came out empty, and Kimi requires a non-empty agent-file body');
    }
    try {
      mkdirSync(agentsDir, { recursive: true });
      // meta.name is the human's free-text display name, and this is YAML:
      // `R&D: analyst` makes the description line a nested mapping ("mapping
      // values are not allowed in this context") and `#` starts a comment. The
      // id above is regex-guarded, this was not, and the failure lands on the
      // side with NO guard — the file writes fine, the caller gets a path, and
      // kimi dies at startup with AgentFileParseError. JSON.stringify emits a
      // YAML double-quoted scalar (YAML 1.2 is a JSON superset, and every escape
      // JSON produces — \n \t \" \\ \uXXXX — is legal there), so the value can
      // hold anything a user types.
      const front = [
        '---',
        `name: ${meta.id}`,
        `description: ${JSON.stringify(`Hive worker ${meta.name} on the Munder Difflin floor.`)}`,
        '---',
        ''
      ].join('\n');
      writeFileSync(path, front + prompt + '\n', 'utf8');
    } catch (e) {
      return fail(`its agent file could not be written (${e instanceof Error ? e.message : String(e)})`);
    }
    // ── Read it back and check it, because returning a path is a CLAIM ─────────
    // Handing the caller a path is how this function says "the worker has the
    // protocol". Until now it said that whenever the WRITE didn't throw, so a
    // file written perfectly and rejected by Kimi's parser took the non-degraded
    // branch: the hive believed it had delivered, and the one mechanism built to
    // announce "started WITHOUT the protocol, it will not know it has an inbox"
    // stayed silent. That is invariant I4 of the fork ("delivered is true, or a
    // loud error") broken on the delivering side.
    //
    // BE PRECISE ABOUT WHAT THIS PROVES. It re-reads the BYTES ON DISK (not the
    // string we just built, which would only prove we can concatenate) and
    // replays the fence scan from Kimi's own parseFrontmatter — first line is the
    // fence, the close is the FIRST later line that trims to the fence — then
    // checks the contract this file is written against. It therefore catches: a
    // truncated or partial write, an encoding surprise, an empty body, a
    // frontmatter that lost its shape, a description that did not survive
    // quoting. It does NOT prove Kimi accepts the file: their loader is js-yaml
    // plus a zod schema, and re-implementing that here would be inventing a
    // second source of truth for someone else's parser. The half this closes is
    // "we wrote something broken and said nothing"; the half it does not close is
    // "Kimi rejects a file we consider valid", which needs a live kimi (t-347).
    const check = ((): string | undefined => {
      let raw: string;
      try { raw = readFileSync(path, 'utf8'); }
      catch (e) { return `its agent file could not be read back (${e instanceof Error ? e.message : String(e)})`; }
      if (!raw.trim()) return 'its agent file came out empty';
      const lines = raw.split(/\r?\n/);
      if (lines[0]?.trim() !== '---') return 'its agent file lost its opening frontmatter fence';
      const close = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
      if (close === -1) return 'its agent file lost its closing frontmatter fence';
      const front = lines.slice(1, close);
      const nameLine = front.find((l) => l.startsWith('name: '));
      const descLine = front.find((l) => l.startsWith('description: '));
      if (!nameLine || !descLine) return 'its agent file is missing the required name/description keys';
      if (nameLine.slice(6).trim() !== meta.id) return 'its agent file name key does not match the agent id';
      // The description was written with JSON.stringify, so it must round-trip
      // back through JSON.parse to a non-empty string. This is the check that
      // would have caught the bug the quoting commit fixed, instead of it
      // reaching Kimi.
      try {
        const desc: unknown = JSON.parse(descLine.slice(13).trim());
        if (typeof desc !== 'string' || !desc.trim()) return 'its agent file description is empty';
      } catch { return 'its agent file description is not a quoted string'; }
      if (!lines.slice(close + 1).join('\n').trim()) return 'its agent file has an empty body';
      return undefined;
    })();
    // Leave the trace either way: when a Kimi worker dies at boot, this is the
    // line that says which file to look at, and whether we thought it was good.
    if (check) return fail(check);
    this.appendLog({
      kind: 'agent-file', agentId: meta.id, provider: meta.provider, path,
      bytes: (() => { try { return statSync(path).size; } catch { return -1; } })(), ok: true
    });
    return { path };
  }

  /** Write the live fleet snapshot Michael reads (`fleet.json`, gitignored).
   *  Best-effort — called from a timer, must never throw. */
  writeFleetSnapshot(snapshot: unknown): void {
    const root = this.root();
    if (!root) return;
    try { this.atomicWriteJson(join(root, 'fleet.json'), snapshot); } catch { /* noop */ }
  }

  /** Is this agent the hive's god/orchestrator? */
  isGod(agentId: string): boolean {
    try {
      const reg = this.registry();
      return reg.godId === agentId || !!reg.agents[agentId]?.isGod;
    } catch { return false; }
  }

  /**
   * A compact, one-shot LIVE ROSTER line built from `fleet.json` — injected into
   * god's context as `additionalContext` on SessionStart and every
   * UserPromptSubmit (see HookServer).
   *
   * Why: fleet.json/registry.json are always fresh on disk (8s snapshot +
   * archiveOrphanedAgents on boot + PTY-exit archiving), but god's CONTEXT is not.
   * After an app restart god resumes a session whose transcript still describes
   * the OLD floor, and it will happily message agents that no longer exist. It is
   * told to read fleet.json, but "told to" is not "always knows" — so we push the
   * truth in on every turn instead. One line, so the cost is negligible.
   *
   * `ctxOf` (optional, supplied by HookServer) lets the caller layer the LIVE
   * context-window occupancy on top of the disk snapshot — each agent gets a
   * `ctx NN%` so god can see at a glance whose context is nearly full when it
   * routes work. fleet.json only carries cumulative `tokens`, which is a spend
   * figure, not how full the CURRENT window is; the real occupancy lives in
   * HookServer.contextById (from the statusLine shim). Omitted when the callback
   * is absent or an agent has no Status tick yet.
   *
   * Returns null when there is nothing to say (no hive, no snapshot, no agents),
   * so the hook stays a no-op rather than injecting noise.
   */
  rosterContext(
    ctxOf?: (agentId: string) => { tokens: number; limit: number } | undefined
  ): string | null {
    const root = this.root();
    if (!root) return null;
    try {
      const raw = readFileSync(join(root, 'fleet.json'), 'utf8');
      const snap = JSON.parse(raw) as {
        ts?: number;
        agents?: Array<{
          id: string; name?: string; role?: string; profile?: string; isGod?: boolean;
          breaker?: string; tokens?: number; usd?: number;
          lastTool?: string | null; lastActiveSecAgo?: number | null; lastSeen?: number | null;
          inboxBacklog?: number;
          onHold?: boolean; accepting?: boolean; unavailableReason?: string | null;
          unavailableSource?: string; unavailableSince?: number;
        }>;
      };
      const agents = Array.isArray(snap.agents) ? snap.agents : [];
      if (!agents.length) return null;

      const ago = (s: number | null | undefined): string =>
        typeof s !== 'number' ? 'unknown'
          : s < 90 ? `${s}s ago`
            : s < 5400 ? `${Math.round(s / 60)}m ago`
              : `${Math.round(s / 3600)}h ago`;

      // Cap the list so a big floor can't crowd out the actual prompt. The
      // remainder is still counted, and fleet.json is one Read away.
      const MAX = 24;
      const shown = agents.slice(0, MAX);
      let anyCtx = false;
      let anyHold = false;
      let anyAway = false;
      let anyPaused = false;
      const rows = shown.map((a) => {
        // t-620 S3: an unset role falls to the disk-derived `profile` before
        // the bare 'agent' filler, so a seasoned agent with no job title
        // written yet still reads as seasoned, not brand new.
        const roleBit = a.role ?? a.profile ?? 'agent';
        // t-620 S4: `lastActiveSecAgo` is per-SESSION telemetry — null after
        // every restart regardless of history. Fall back to the registry's
        // persisted `lastSeen` before ever saying "no activity" outright.
        const activityBit = typeof a.lastActiveSecAgo === 'number'
          ? `active ${ago(a.lastActiveSecAgo)}`
          : typeof a.lastSeen === 'number'
            ? `last seen ${ago(Math.round((Date.now() - a.lastSeen) / 1000))} (before this session)`
            : 'no activity recorded';
        const bits = [roleBit, activityBit];
        if (a.tokens) bits.push(`${Math.round(a.tokens / 1000)}k tok`);
        if (a.usd) bits.push(`$${a.usd.toFixed(2)}`);
        if (a.inboxBacklog) bits.push(`inbox ${a.inboxBacklog}`);
        // t-620a: the breaker's quiet level is 'healthy' (breaker.ts); 'ok'/'none' are older snapshots.
        if (a.breaker && a.breaker !== 'healthy' && a.breaker !== 'ok' && a.breaker !== 'none') bits.push(`breaker ${a.breaker}`);
        if (a.isGod) bits.push('you');
        // First in the row after the role would be louder, but this reads in
        // the same scan as `breaker` and `inbox`, and god already treats those
        // as routing signals.
        if (a.onHold) { bits.push('ON HOLD — 1:1 with the human'); anyHold = true; }
        // t-620a: as loud as ON HOLD. A hold already says it, so it is not said twice.
        // t-951: a pause the human asked for (usually by answering a stuck-terminal card) is said as
        // what it is — PAUSED, why, since when — not as a wedge: do not route work to it, and do
        // not ask the human about it again.
        else if (a.accepting === false && a.unavailableSource === 'paused') {
          const why = (a.unavailableReason ?? '').replace(/^PAUSED — /, '').slice(0, 80) || 'paused by the human';
          const since = typeof a.unavailableSince === 'number' ? `, since ${new Date(a.unavailableSince).toISOString().slice(0, 16)}Z` : '';
          bits.push(`PAUSED until the human resumes it (${why}${since})`);
          anyPaused = true;
        }
        else if (a.accepting === false) {
          const why = (a.unavailableReason ?? 'unknown reason').slice(0, 80);
          bits.push(`NOT ACCEPTING (${why})`);
          anyAway = true;
        }
        // Live context-window occupancy from the statusLine shim — lets god see
        // which agents are near-full when routing, instead of guessing from the
        // cumulative token count. Clamp to 0-100; a fresh meter can briefly
        // report more than 100% before a window rotation.
        const cw = ctxOf?.(a.id);
        if (cw && cw.limit > 0) {
          const pct = Math.max(0, Math.min(100, Math.round((cw.tokens / cw.limit) * 100)));
          bits.push(`ctx ${pct}%`);
          anyCtx = true;
        }
        return `${a.id}${a.name ? ` "${a.name}"` : ''} (${bits.join(', ')})`;
      });
      const more = agents.length > shown.length ? ` +${agents.length - shown.length} more` : '';
      const age = typeof snap.ts === 'number' ? ago(Math.round((Date.now() - snap.ts) / 1000)) : 'unknown';

      return `[LIVE ROSTER — auto-injected from ${join(root, 'fleet.json')}, snapshot ${age}] `
        + `${agents.length} ACTIVE agent(s): ${rows.join('; ')}.${more} `
        + 'This is the CURRENT floor and it SUPERSEDES any roster earlier in this conversation — '
        + 'agents you remember that are absent here have been archived or killed, so do not message them. '
        + (anyCtx
          ? '`ctx NN%` = live window occupancy; absent = not yet reported (unknown, not empty). '
          : '')
        + (anyHold
          ? 'An agent marked `ON HOLD — 1:1 with the human` is UNAVAILABLE: the human is working '
            + 'with them directly. Do NOT message them, do NOT dispatch to them, and do NOT count '
            + 'them when picking an owner. Route to someone else, or say the work is waiting. They '
            + 'are still running and their terminal is alive, so this is not a reason to archive '
            + 'them or spawn a replacement. The human flips it off when they are done. '
          : '')
        + (anyAway
          ? 'An agent marked `NOT ACCEPTING (…)` cannot take new work right now (closing time, a '
            + 'circuit breaker, a budget cap or a directive). Do NOT dispatch to it: a request to it '
            + 'is bounced back to you undelivered. Replies and informs still reach it. Route to '
            + 'someone else, or say the work is waiting. '
          : '')
        + (anyPaused
          ? 'An agent marked `PAUSED until the human resumes it (…)` gets no automatic delivery: the '
            + 'human paused it (usually by answering its stuck-terminal card) and already knows why. '
            + 'Do NOT dispatch to it and do NOT ask the human about it again; only the human resumes it. '
          : '')
        + 'Route work to someone on this list before spawning anyone new.';
    } catch { return null; }
  }
  logTail(n = 200): unknown[] {
    const root = this.root();
    if (!root || !existsSync(join(root, 'log.jsonl'))) return [];
    // t-514 F4: only the tail of the append-only log is read (readTailLines).
    const lines = readTailLines(join(root, 'log.jsonl'), n);
    // t-530: right after a rotation the active log holds only a few events, so
    // the rest of the tail comes from the archives, newest first, and the
    // Activity feed does not go blank. Each read is a tail read too.
    if (Number.isInteger(n) && n > 0) {
      for (const k of jsonlArchiveNumbers(join(root, 'log.jsonl')).reverse()) {
        if (lines.length >= n) break;
        lines.unshift(...readTailLines(jsonlArchivePath(join(root, 'log.jsonl'), k), n - lines.length));
      }
    }
    return lines.map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
  }

  private listMessages(dir: string): HiveMessage[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')) as HiveMessage; } catch { return null; } })
      .filter((m): m is HiveMessage => m !== null);
  }

  // — log —
  appendLog(event: Record<string, unknown>): void {
    const root = this.root();
    if (!root) return;
    const line = JSON.stringify({ ts: Date.now(), ...event }) + '\n';
    const p = join(root, 'log.jsonl');
    if (rotateJsonlIfLarge(p, this.jsonlRotateBytes, (e) => this.rotateFailed(p, e))) this.rotateWarned.delete(p); // t-530: numbered archive, never pruned
    try { appendFileSync(p, line, 'utf8'); } catch { /* noop */ }
  }

  /**
   * Append one cost sample to the durable, append-only ledger at
   * `<root>/cost-ledger.jsonl` (Lane A #6.6d). This is the SOLE durable cost
   * store; its row is exactly the shape Kevin (#4) reserves for the cost_ledger
   * SQLite table, so migration is a mechanical INSERT…SELECT.
   *
   * 🔒 PII: persist ONLY the allowlisted AgentUsageSample — NEVER a raw OTel
   * record (those carry user.email / account / org / hashed-user-id). The sample
   * is PII-free by construction upstream (the provider's normalize step), so we
   * add no redaction here; we just must not widen what we write. The file lives
   * at the hive ROOT, so `mempalace mine` (which only scans per-agent dirs) never
   * ingests it — no palace noise, no MINE_IGNORE entry needed.
   *
   * Like appendLog: append to disk now (durable immediately), let it ride the
   * next natural commit. Best-effort — never throws into the beat.
   */
  appendCostLedger(sample: AgentUsageSample): void {
    const root = this.root();
    if (!root) return;
    // Fully snake_case so the row maps 1:1 onto Kevin's (#4) cost_ledger SQLite
    // columns (agent_id, session_id, ts, input, output, cache_read,
    // cache_creation, model, usd) — migration is a straight INSERT…SELECT.
    const row = {
      agent_id: sample.agentId,
      session_id: sample.sessionId,
      ts: sample.ts,
      input: sample.input,
      output: sample.output,
      cache_read: sample.cacheRead,
      cache_creation: sample.cacheCreation,
      model: sample.model,
      usd: sample.usd
    };
    const p = join(root, 'cost-ledger.jsonl');
    if (rotateJsonlIfLarge(p, this.jsonlRotateBytes, (e) => this.rotateFailed(p, e))) this.rotateWarned.delete(p); // t-530: CostLedgerTotals folds the archives too
    try { appendFileSync(p, JSON.stringify(row) + '\n', 'utf8'); } catch { /* noop */ }
  }

  /** t-530c: a rename that fails (on Windows, a reader holding the file) leaves the
   *  active file growing past the size. Say so ONCE per failure streak, written
   *  straight to log.jsonl: going through appendLog would call back into the
   *  rotation that just failed. */
  private rotateFailed(p: string, err: unknown): void {
    if (this.rotateWarned.has(p)) return;
    this.rotateWarned.add(p);
    const root = this.root();
    if (!root) return;
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : String(err);
    const line = JSON.stringify({ ts: Date.now(), kind: 'jsonl-rotate-failed', file: p.split(/[\\/]/).pop(), error: code }) + '\n';
    try { appendFileSync(join(root, 'log.jsonl'), line, 'utf8'); } catch { /* noop */ }
  }

  // — json + atomic io —
  private readJson<T>(p: string, fallback: T): T {
    try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fallback; }
  }
  private writeJson(p: string, data: unknown): void {
    writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');
  }
  /** Temp + rename, the roster pattern (roster.ts write): `rename` is atomic
   *  within a filesystem, so a crash leaves the old file or the new one, never
   *  half of either. A write that fails removes its temp file and rethrows. */
  private atomicWriteJson(p: string, data: unknown, opts?: { mode?: number }): void {
    const tmp = `${p}.tmp-${shortRand()}`;
    try {
      // t-529b: rename carries the tmp's mode onto the target, so a caller that
      // passes one (the tasks ledger uses 0o600) fixes the final file's mode here.
      writeFileSync(tmp, JSON.stringify(data, null, 2),
        opts?.mode === undefined ? 'utf8' : { encoding: 'utf8', mode: opts.mode });
      renameSync(tmp, p);
    } catch (e) {
      try { rmSync(tmp, { force: true }); } catch { /* noop */ }
      throw e;
    }
  }

  // — git (single committer, retry + stale-lock recovery) —
  // t-2003 (0.4.674): `-c gc.autoDetach=false` here and in runGitAsync, and the same key in the repo's own config (the
  // maintenance pass): a commit runs `gc --auto`, which git DETACHES into the background by default, so the gc kept writing
  // into .git/objects after the commit had returned and raced whatever touched the hive next. Inline, it ends with the call.
  // Reimplemented from upstream dc735643 (MIT, HarnessMD/munder-difflin, (c) 2026 Chaitanya Giri).
  private git(args: string[], cwd: string): { ok: boolean; out: string; err: string } {
    const res = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'gc.autoDetach=false', '-c', 'user.name=Hive', '-c', 'user.email=hive@local', ...args], {
      // LC_ALL=C: commit() reads git's "nothing to commit"; under es_AR it says "nada para hacer commit" and never matched.
      cwd, encoding: 'utf8', maxBuffer: gitSyncMaxBuffer(), timeout: 8000, env: { ...process.env, LC_ALL: 'C' }
    });
    if (res.error) {
      // t-2089 (Kelly's aside on t-2085): spawnSync reports ENOBUFS, ETIMEDOUT and ENOENT in
      // `error`, not in `status`/`stderr`. The old line mapped every one of them to `ok:false` with
      // an EMPTY `err`, so the one that mattered left no trace at all: `git show HEAD:tasks.json`
      // past the 1 MiB default buffer returned "git said no", the restore candidate became null,
      // and a floor with a ledger over 1 MiB silently lost restore-from-HEAD — on the exact path
      // t-529/t-761/t-2085 all lean on. Named and logged, so the next one is findable.
      const code = (res.error as NodeJS.ErrnoException).code ?? res.error.message;
      const op = args.filter((a) => !a.startsWith('-')).slice(0, 2).join(' ');
      // t-2089 P3 (Kelly): one line per DISTINCT op+code, not one per call. With git missing from
      // PATH every sweep logged ~5 ENOENT lines; bounded, but it is t-2085's m03 one file over
      // ("one line per read buries the log in its own warning"), and the two cards share this file.
      // op+code is the smallest key that still tells "git is gone" apart from "this one call blew
      // the buffer" — and it keeps saying so again if the pair changes.
      const seen = `${op}\u0000${code}`;
      if (seen !== this.lastGitFailure) {
        this.lastGitFailure = seen;
        try {
          this.appendLog({ kind: 'git-failed', op, code });
        } catch { /* a log that cannot be written must not take the git call with it */ }
      }
      return { ok: false, out: res.stdout ?? '', err: `${code}: ${res.error.message}` };
    }
    return { ok: res.status === 0, out: res.stdout ?? '', err: res.stderr ?? '' };
  }

  /** The one-time repo hygiene pass runs before the first add in this process. */
  private repoPrepared = false;

  /** t-813: sync-path twin of HiveCommitter's own field — the last excluded-paths summary actually
   *  logged ("" = none dirty), independent of the async committer's own dedup state. */
  private lastExcludedLoggedSync = '';

  /** t-813: sync-path twin of HiveCommitter.reportExcludedChanges — see that method's doc comment. */
  private reportExcludedChangesSync(root: string): void {
    try {
      const status = this.git(['status', '--porcelain', '--', ...HIVE_COMMIT_EXCLUDED_PATHS], root);
      if (!status.ok) return;
      const dirty = excludedDirtyTopLevel(status.out);
      const summary = dirty.join(',');
      if (summary === this.lastExcludedLoggedSync) return;
      this.lastExcludedLoggedSync = summary;
      if (dirty.length) this.appendLog({ kind: 'commit-excluded', mode: 'sync', paths: dirty });
    } catch { /* best-effort, never blocks the commit */ }
  }

  /** Refresh every agent's .gitignore (inbox/, outbox/, provider homes ...). false = there is no agents/ dir. It has to run BEFORE any
   *  `add`: it is what keeps each agent's inbox out of the repo (0 of 20 tracked today). */
  private ensureAgentIgnores(root: string): boolean {
    const agentsDir = join(root, 'agents');
    if (!existsSync(agentsDir)) return false;
    try {
      for (const id of readdirSync(agentsDir)) ensureMineIgnore(join(agentsDir, id));
    } catch { /* best-effort */ }
    return true;
  }

  /**
   * Synchronous fallback for tests/headless users. Runtime files stay on disk;
   * only their index entries are removed. The exact temp-object grammar is
   * enforced by cleanupStaleGitTempObjects, so packs and valid loose objects are
   * never candidates.
   */
  private prepareRepoSync(root: string): boolean {
    if (this.repoPrepared) return true;
    this.ensureAgentIgnores(root);
    const cleanup = cleanupStaleGitTempObjects(root);
    const gc = this.git(['config', '--local', 'gc.auto', HIVE_GC_AUTO], root);
    const gcDetach = this.git(['config', '--local', 'gc.autoDetach', 'false'], root);
    const tracked = this.git(['ls-files', '--', ...HIVE_TRANSIENT_GIT_PATHS], root);
    let untracked = 0;
    let untrackOk = tracked.ok;
    if (tracked.ok && tracked.out.trim()) {
      untracked = tracked.out.split('\n').filter(Boolean).length;
      untrackOk = this.git(['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', ...HIVE_TRANSIENT_GIT_PATHS], root).ok;
    }
    const ok = gc.ok && gcDetach.ok && tracked.ok && untrackOk;
    this.appendLog({ kind: 'hive-repo-maintenance', mode: 'sync', ok, gcAuto: gc.ok, gcAutoDetach: gcDetach.ok, untrackOk,
      untracked, tmpRemoved: cleanup.removed, tmpBytes: cleanup.bytes, tmpFailed: cleanup.failed });
    // A failed rm must not fall through to add -A: tracked ignored files are
    // still staged by Git, which would copy the runtime churn into history again.
    // Leave the latch open so the next commit request retries maintenance.
    if (!ok) return false;
    this.repoPrepared = true;
    return true;
  }

  /** t-731 S1/t-868: the once-per-process maintenance pass is awaited before the first async add. */
  private async firstPassAsync(root: string, runGit: (a: string[], c: string, t: number) => Promise<GitResult>): Promise<void> {
    if (this.repoPrepared) return;
    this.ensureAgentIgnores(root);
    const cleanup = cleanupStaleGitTempObjects(root);
    const gc = await runGit(['config', '--local', 'gc.auto', HIVE_GC_AUTO], root, COMMIT_WATCHDOG_MS);
    const gcDetach = await runGit(['config', '--local', 'gc.autoDetach', 'false'], root, COMMIT_WATCHDOG_MS);
    const tracked = await runGit(['ls-files', '--', ...HIVE_TRANSIENT_GIT_PATHS], root, COMMIT_WATCHDOG_MS);
    let untracked = 0;
    let untrackOk = tracked.ok;
    if (tracked.ok && tracked.out.trim()) {
      untracked = tracked.out.split('\n').filter(Boolean).length;
      untrackOk = (await runGit(['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', ...HIVE_TRANSIENT_GIT_PATHS], root, COMMIT_WATCHDOG_MS)).ok;
    }
    const ok = gc.ok && gcDetach.ok && tracked.ok && untrackOk;
    this.appendLog({ kind: 'hive-repo-maintenance', mode: 'async', ok, gcAuto: gc.ok, gcAutoDetach: gcDetach.ok, untrackOk,
      untracked, tmpRemoved: cleanup.removed, tmpBytes: cleanup.bytes, tmpFailed: cleanup.failed });
    if (!ok) throw new Error('hive repository maintenance failed');
    this.repoPrepared = true;
  }

  /** Commit all hive changes. No-op if there is nothing staged. t-731 S0: every call that reaches git is timed and logged as
   *  { kind: 'commit', ms, result, ok, attempts, msg }; `result` keeps a real commit apart from a no-op, which would dilute the tail. */
  commit(message: string, opts: { expedite?: boolean } = {}): void {
    const root = this.root();
    if (!root || !existsSync(join(root, '.git'))) return;
    if (this.committer) { this.committer.request(message, opts); return; }
    this.commitSync(message);
  }

  /** t-731 S1: run whatever is queued now and wait (quit and tests). false = timed out. Always true in 'sync' mode. */
  flushCommits(timeoutMs = 3000): Promise<boolean> {
    return this.committer ? this.committer.flush(timeoutMs) : Promise.resolve(true);
  }

  /** t-731 S1, the synchronous quit path (teardownAndQuit is sync and void: no await here). If a commit is in flight, STOP it
   *  (git removes its own index.lock on SIGTERM) rather than leave an orphan that keeps writing after the hive lock is released
   *  and whose lock the next launch would delete; the next launch's first commit stages everything. Otherwise commit what is
   *  still queued, once, the old blocking way. Either way the committer is closed so nothing spawns afterwards. */
  flushCommitsSync(): void {
    const c = this.committer;
    if (!c) return;
    if (c.isRunning() || liveGitChildren.size > 0) {
      killLiveGit();
      c.close();
      return;
    }
    const queued = c.takePendingMessages();
    c.close();
    if (queued.length === 0) return;
    this.commitSync(queued.length > 1 ? `${queued[0]} (+${queued.length - 1} more)` : queued[0]);
  }

  /** t-761 (c): `add -A` stages a DELETED tasks.json like any other change, and the commit then takes
   *  the ledger out of HEAD — the very copy the restore path reads. History has no business learning
   *  that the board vanished, so that ONE path is unstaged and everything else commits as usual.
   *  Returns false when the deletion is still staged and could not be undone; the caller then skips
   *  the commit rather than cementing it (R1/M1: a guard that logs a failure and lets the commit
   *  proceed anyway is a guard in name only).
   *  `missingBefore` is captured BEFORE `add -A`: if the file reappears between the add and this
   *  check, the index still holds the deletion, and deciding from the worktree alone would skip it. */
  private unstageLedgerDeletion(root: string, missingBefore: boolean): boolean {
    try {
      if (!missingBefore && existsSync(join(root, 'tasks.json'))) return true; // nothing runs in the normal case
      const staged = this.git(['diff', '--cached', '--name-status', '--', 'tasks.json'], root);
      // R2/MED (Ryan): these are two different answers and only one of them is safe. A diff that FAILED
      // means we cannot tell whether a deletion is staged, and a guard that treats "I could not check"
      // as "nothing to do" is fail-OPEN — the same defect t-694 named one level up: a check that cannot
      // be made must say so instead of passing.
      if (!staged.ok) return false;
      if (!/^D[\s\t]/m.test(staged.out)) return true;
      const reset = this.git(['reset', '-q', '--', 'tasks.json'], root);
      this.appendLog({ kind: 'tasks-deletion-unstaged', ok: reset.ok });
      return reset.ok;
    } catch { return false; }
  }

  private commitSync(message: string): void {
    const root = this.root();
    if (!root) return;
    const t0 = performance.now();
    let attempts = 0;
    let result: 'committed' | 'nothing' | 'gave-up' = 'gave-up';
    try {
      // Startup maintenance needs the index too. Clear only a provably stale
      // lock first; a fresh one makes preparation fail closed for this request.
      this.clearStaleLock(root);
      if (!this.prepareRepoSync(root)) return;
      for (let attempt = 0; attempt < 5; attempt++) {
        attempts = attempt + 1;
        this.clearStaleLock(root);
        const missingBefore = !existsSync(join(root, 'tasks.json'));
        const add = this.git(['add', '-A', '--', ...addAllPathspec()], root);
        // t-761 R1/H3: this is a PRODUCTION path (it runs on close, and in sync mode), and the async
        // guard did not cover it — so the shutdown that follows an incident was still free to commit
        // the board's disappearance, taking HEAD's copy with it. Same rule, both paths.
        if (!this.unstageLedgerDeletion(root, missingBefore)) {
          this.appendLog({ kind: 'tasks-deletion-unstage-failed', mode: 'sync' });
          return; // the request is not committed: history never learns the ledger vanished
        }
        const commit = this.git(['commit', '-q', '-m', message], root);
        if (commit.ok) { result = 'committed'; return; }
        if (/nothing to commit/i.test(commit.out + commit.err)) { result = 'nothing'; return; }
        if (!add.ok || /(index|HEAD)\.lock/i.test(commit.err)) { sleepSync(50 * (attempt + 1)); continue; }
        return; // a non-lock failure — give up quietly, the next mutation retries
      }
    } finally {
      this.appendLog({ kind: 'commit', mode: 'sync', ms: Math.round(performance.now() - t0), result, ok: result !== 'gave-up', attempts, msg: message.slice(0, 60) });
      if (root) this.reportExcludedChangesSync(root);
    }
  }

  /** Sync mode kills git at 8 s, so a lock over 10 s old is abandoned. Async mode has no short kill: it passes the
   *  watchdog-based threshold and a liveness check, because a live long commit's lock does not age like an abandoned one.
   *  t-2003 (0.4.674): HEAD.lock too, by the SAME rule. A git killed mid-commit can leave it behind, and every later commit
   *  then failed on it without a trace (the retry only knew index.lock) while the hive kept routing as if history were kept.
   *  Every removal is logged now, in both modes, with the file it was. Reimplemented from upstream 8cb110fe (MIT,
   *  HarnessMD/munder-difflin, (c) 2026 Chaitanya Giri). */
  private clearStaleLock(root: string, minAgeMs = 10_000, liveGit?: (root: string) => boolean): void {
    for (const name of HIVE_GIT_LOCKS) {
      const lock = join(root, '.git', name);
      try {
        if (!existsSync(lock)) continue;
        const ageMs = Date.now() - statSync(lock).mtimeMs;
        if (!isStaleLock(ageMs, minAgeMs, liveGit ? liveGit(root) : false)) continue;
        rmSync(lock);
        // Say what the decision rested on. Without a liveness check (sync mode, or no /proc) it is the lock's age alone, and that is stated, not implied.
        this.appendLog({ kind: 'stale-lock-removed', lock: name, mode: liveGit ? 'async' : 'sync', ageMs: Math.round(ageMs),
          verified: liveGit && process.platform === 'linux' ? 'proc' : 'age-only' });
      } catch { /* noop */ }
    }
  }
}

/** t-2000 (0.4.673): the cross-team rule, ONE text for both readers: every spawn's injected
 *  prompt (rule 6 of the HIVE PROTOCOL list) and <hive>/PROTOCOL.md (rewritten every bootstrap,
 *  so a rule written only into the live file would be lost at the next start). English only,
 *  like the rest of the agent-facing prose. */
export const CROSS_TEAM_VIA_GOD =
  "When you talk to or send a message to another team (another computer running MSPC 0.4.668 or newer), always go through your team's god first, before going out to the other team.";

// ─── PROTOCOL.md (written into the hive, readable by every agent) ────────────

/**
 * The command reference written to <hive>/COMMANDS.md — for the engine the
 * ORCHESTRATOR is actually running, which is not always Claude.
 *
 * THIS FILE HAS ONE READER: THE GOD. Every pointer at it is orchestrator-gated —
 * the two prompt lines are behind `meta.isGod`, and PROTOCOL.md names it inside
 * "Fleet monitoring (orchestrator)" — and it is ONE file at the hive root, not
 * one per agent. No worker is ever sent here.
 *
 * It used to render Claude's list unconditionally, so a Codex or Grok
 * orchestrator was handed another engine's commands under a "# Claude Code
 * commands" heading: wrong AND authoritative-looking, which is worse than
 * wrong. Three presets ship a table (claude 12 groups, codex 6, grok 3); the
 * other ten do not. For those the file SAYS SO rather than going empty or
 * borrowing Claude's — an empty file tells the orchestrator "no commands",
 * Claude's tells it "use these", and the second is false and actionable.
 *
 * The comment here used to promise this was "rendered from the SAME source as
 * the UI commands tab so they never drift". There is no such tab: nothing in
 * src/renderer reads these tables, and upstream v0.4.6 only IMPORTED the Claude
 * list into CommandCenterPanel without using it. The tab was removed or never
 * connected; the scaffolding outlived it.
 *
 * Deliberately not translated, like PROTOCOL.md: this is prose written for an
 * agent, not UI copy.
 */
function renderCommandsMd(provider: AgentProvider): string {
  const preset = providerPreset(provider);
  const groups: CmdGroup[] = commandGroupsForProvider(provider);
  const lines: string[] = [`# ${preset.label} commands`, ''];

  // Every engine gets this: fleet.json is the hive's own surface, not Claude's.
  const monitor = 'To MONITOR the other agents in this hive, read `fleet.json` in the hive root (live per-agent tokens, cost, status, last tool, breaker level, inbox backlog) plus `registry.json`.'
    // t-624b: the hive's own lever, also the hive's and not the engine's.
    + ' To UNSTICK an agent that still obeys an old order, send an outbox request to "human" with subject `UNSTICK <agentId>` (see "Unsticking an agent" in `PROTOCOL.md`).';
  // …and this tail is true only for Claude Code, so only Claude is told it.
  const claudeTail = ' `claude agents` does NOT list your hive siblings. Use `claude -p "..." --output-format json` for a one-off headless query.';

  if (groups.length === 0) {
    lines.push(
      `${preset.label} does not ship a command reference in this app yet, so there is no list to give you here.`,
      '',
      'Nothing else changes: the hive is file-based, `PROTOCOL.md` in the hive root is the contract you work from, and the commands your own engine provides are documented by its vendor.',
      '',
      monitor,
      ''
    );
    return lines.join('\n');
  }

  lines.push(
    `Reference of the ${preset.label} commands available to you. Two kinds:`,
    '- **slash** commands act ONLY on your own session — you CANNOT run them on another agent\'s terminal.',
    '- **cli** commands run in your shell (Bash) and can target the fleet, spawn, or query.',
    '',
    monitor + (isClaudeProvider(provider) ? claudeTail : ''),
    ''
  );
  for (const g of groups) {
    lines.push(`## ${g.title}`, '');
    for (const it of g.items) {
      lines.push(`- \`${it.cmd.trim()}\` _(${it.kind})_ — ${it.desc}${it.usage ? ` e.g. \`${it.usage}\`` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

const PROTOCOL_MD = `# Hive protocol

You are one of several Claude agents sharing this hive. Coordination is entirely
file-based; the harness (main process) is the only thing that runs git and the
only thing that moves messages between agents.

## Your workspace — \`agents/<your-id>/\`
- \`identity.md\`  — who you are (read-only; the harness writes it).
- \`memory.md\`    — your long-term memory. Read at the start of a task; append to it as you learn.
- \`inbox/\`       — messages addressed to you. Read them at the start of a task.
- \`inbox/.done/\` — move a message here once you've handled it.
- \`outbox/\`      — drop messages here to send them. The harness delivers them.

**Never write into another agent's folder.** Write to your own \`outbox/\`; the
orchestrator routes it. This keeps every file single-writer.

## Sending a message
Write one JSON file into \`outbox/\` (any filename ending in \`.json\`):

\`\`\`json
{
  "to": "<agent-id> | god | broadcast",
  "act": "request | inform | propose | query | agree | refuse | done",
  "subject": "one-line summary",
  "body": "the details",
  "conversation": "carry this across a thread (optional)",
  "in_reply_to": "<message id you're replying to> (optional)"
}
\`\`\`

The harness fills in \`id\`, \`from\` and \`hops\`. It does NOT fill in the timestamp: a \`created_at\`
you write is delivered exactly as you wrote it. That is measured rather than assumed — t-725 sent a
message stamped \`2020-01-01\` and it arrived intact, off by nearly seven years. So \`created_at\` is the
SENDER's claim about when a message was written, not a record of when it was sent, and a wrong one
disables the lag check below just by being a number — silently, because a stamp in the future reads as
fresh. The arrival time you can trust is the \`mtime\` of the file in the receiver's inbox, which the
harness writes on delivery.

## Finishing a turn — a checkpoint is not a stopping point

If your card is still in \`doing\` and the work is not finished, **keep going in this same turn.**
Do not end a turn to ask whether to continue: nothing here will answer, and nothing will wake you.
The hive wakes a worker on two conditions only — mail arriving, and (t-792) a watchdog noticing
you have been quiet while holding an open card. The second one is a safety net on a ~15 minute
cadence, not a scheduler: a turn you end early is time the card spends stopped.

End a turn early only when you are genuinely **blocked on a human decision or on another agent**.
When you are, say so — write to god's inbox from your \`outbox/\` and move the card to \`blocked\`.
A blocked card that says why is work someone can unblock; a card left in \`doing\` with a silent
agent is indistinguishable from one being worked on.

(If your CLI's own instructions tell you to stop and request direction at a checkpoint, this rule
is the hive's answer to that: report and continue, rather than stopping to ask.)

## Other teams: always through your god

${CROSS_TEAM_VIA_GOD} Write to god; god decides and sends it out. Never message another team directly.

## Rules of the road
- Only \`request\`, \`query\`, and \`propose\` expect a reply. \`inform\` and \`done\` are terminal —
  don't reply to them, or two agents will loop forever.
- For anything ambiguous, cross-cutting, or needing sign-off, message \`god\` — the
  god agent clarifies answers for you so you rarely need the human directly.
- There is NO separate human-approval queue. Human-in-the-loop is native to Claude
  Code: a tool you run that needs permission prompts in your own session (the human
  can approve it remotely from their phone via \`/remote-control\`). If you genuinely
  need a human decision, raise it with \`god\` (a message \`"to": "human"\` is routed to
  the god/orchestrator, the human's proxy on the floor).
- \`board.md\` is the shared plan. Don't edit it directly — \`propose\` changes to \`god\`,
  who is its sole scribe.
- Re-reading a message you already moved to \`.done/\` is a no-op. Don't reprocess.
- On the FIRST call of every turn, compare the \`created_at\` of the message you are answering
  against \`date -u\`, and say so in your reply if the lag is large — even when the work itself
  comes out fine. A turn can start hours late and that is invisible from inside: there is no
  error and no timeout, so a four-hour-old message reads exactly like a fresh one. It is not
  hypothetical — an agent once began 4h15m after dispatch with nothing to notice it by. The
  harness cannot cover this for you: the stuck-detector watches whether you RESPOND, not
  whether you ARRIVED LATE, so it reports no stuck signal for an agent answering promptly to
  a stale message. You have no clock of your own, but the message carries a timestamp and the
  system has the time, which is enough to turn an invisible failure into a reported one. A
  NEGATIVE lag does not mean you are early: it means the timestamp is wrong, which silently
  disables this check — report that too, because the failure it hides is the same one.

## The work: board.md vs tasks.json
There are two shared surfaces, both in the hive root:
- \`board.md\` — the freeform narrative plan. The god agent is its sole scribe; others \`propose\` edits.
- \`tasks.json\` — the structured task ledger (a kanban: \`todo / doing / blocked / done\`, with title,
  assignee, priority, deps). Keep the task you're working reflected in its status.

### tasks.json is edited only through \`bin/hive-tasks.cjs\`
Run it with the hive's own node launcher, from the hive root:

\`\`\`
bin/hive-node bin/hive-tasks.cjs set <cardId> status=doing
bin/hive-node bin/hive-tasks.cjs get <cardId>
bin/hive-node bin/hive-tasks.cjs list doing
\`\`\`

(On Windows the launcher is \`bin\\hive-node.cmd\`. Values are read as JSON when they parse, else as
text, so \`status=doing\` is a string and \`priority=2\` is a number. It touches ONE card, writes the
bytes the app writes, and verifies the result parses before replacing anything.)

**Never write \`tasks.json\` with your own tools.** Every writer that rewrites the whole file brings
its own encoding and serializer, and the quirks pile up edit after edit: on 2026-10-29 a PowerShell
5.1 re-encode turned a 670 KB ledger into 1.17 GB over sixteen hours of ordinary status edits, which
froze the app for up to 106 s per read and finally showed the human an empty board. Nothing caught it
because mojibake is still valid JSON. A \`json.dump\` round-trip drops the trailing newline; a \`jq\`
filter rewrites the indentation of every card to report one status.

🪟 **Windows PowerShell 5.1 does not write UTF-8.** Never use \`Set-Content\`, \`Out-File\` or \`>\` on
hive JSON — \`-Encoding utf8\` is not enough either, it writes a BOM and the app reads that as
corruption. If you ever must write one by hand: \`[IO.File]::WriteAllText(path, text)\`.

**And do not rely on the app noticing.** The re-encode detector needs mangled non-ASCII to see, and
enough of it: under roughly fourteen accented cards (~4.6 KB) a single re-encode does not reach the
threshold, and a ledger with no non-ASCII at all is undetectable at any size — there is nothing for a
re-encode to mangle. The threshold is deliberate (a false refusal freezes the whole board, which is
worse than a late one), so the guards you can actually count on are the size cap and the
\`tasks.json.last-good\` copy. The rule above is the protection; the detector is the backstop.

## Asking the human (the ASK ME card)
When a card can only move with the human — a question to answer, or an action only they can do
(create an account, approve a spend, hand over credentials, test on their device) — the god sets the
card \`"status": "blocked"\` and appends the ask to its \`humanQA\` array:

\`\`\`json
{ "q": "the ask, in markdown", "askedAt": "<iso timestamp>" }
\`\`\`

The harness shows the open ask on the ASK ME board and in the ASK ME tab, and the human's reply lands
in the same entry as \`"a"\` plus an inbox message to god. Every past entry stays on the card — that
trail is the decision history.

**Write the ask short, and in markdown.** The card renders it, so plain-text asterisks and backticks
show up literally, and a card is not a terminal — an ask longer than a short paragraph plus its
options (roughly 700 characters) is a report, not a question. Cut the narrative and keep the decision:
- open with ONE **bold** sentence saying exactly what you need from them;
- \`backticks\` for paths, commands, values, and identifiers;
- \`-\` bullets or \`1.\` numbering for every option or step;
- a blank line between paragraphs; a single newline is rendered as a line break, so each option
  stays on its own line.

When the ask originates in another agent's report, REWRITE it into that shape. Never paste the report
body in as the question, and never make the human read the investigation to find the decision. Do NOT park human questions in separate files (no \`HumanQuestion.md\`),
and never sit idle waiting for a reply — move on to other work and pick the answer up when it arrives.

## Guardrails: circuit breaker & token budgets
A circuit breaker watches every agent for runaway behavior (looping on the same tool, error storms,
overspending). It escalates gently: \`steer\` → \`constrain\` → \`stop\`. If a \`Circuit breaker: steer\`
or \`Circuit breaker: constrain\` message lands in your inbox, you ARE the problem it caught — stop
repeating, summarize what you've tried, and do exactly what the message says (constrain = go read-only
and get god's sign-off before more tool calls). Be **token-frugal**: the floor has a token budget and
each agent can have its own token limit; crossing it trips the breaker. Prefer references over pasted
content, and \`/compact\` your own session when context gets heavy.

## Unsticking an agent (orchestrator only)
When an agent still obeys an old order (it keeps refusing work after a closing time, or sits halted
and silent), god can ask the harness to unstick it. Write ONE outbox message:

\`\`\`json
{ "act": "request", "to": "human", "subject": "UNSTICK <agentId>", "body": "{\\"rung\\":\\"resend\\",\\"reason\\":\\"why\\"}" }
\`\`\`

- \`resend\` re-sends the new-shift notice as an inbox note AND a steer. Always try it first.
- \`restart\` stops the agent's process tree and respawns it resuming the SAME session. Only after a
  resend, at most one rung per agent every 5 minutes, and only while the human allows it in Settings.
- The harness re-checks that the agent is really stuck (a healthy one is left alone), logs every
  attempt, never deletes memory, inbox, worktree or registry records, and replies with an inform
  whose subject starts \`UNSTICK-RESULT\`. A clean start (no resume) stays with the human.

## Fleet monitoring (orchestrator)
You (god) are responsible for situational awareness. To see the live state of every agent, read
\`fleet.json\` in the hive root — it is refreshed continuously with each agent's tokens, cost, status,
breaker level, last tool, last-active time, and inbox backlog. Pair it with \`registry.json\` (the roster)
and \`log.jsonl\` (the event feed). IMPORTANT: \`claude agents\` will NOT show your hive's sibling
sessions (they're spawned independently) — \`fleet.json\` is your source of truth for them. For a deeper
look at one agent, read its \`agents/<id>/memory.md\` and \`inbox/\`, or send it a \`query\`. A full
Claude Code command reference (slash = your own session only; CLI = your shell, can target the fleet)
is in \`COMMANDS.md\` in the hive root.

## Spawning a worker (orchestrator)
You can start an ephemeral worker yourself. Write ONE JSON file into \`spawn-requests/<id>.json\` in
the hive root:

\`\`\`json
{
  "objective": "what the worker must do (required)",
  "cwd": "/absolute/path/to/the/repo (required)",
  "name": "display name (optional)",
  "command": "engine CLI (optional; defaults to the configured one)",
  "provider": "claude | codex | cursor | antigravity | … (optional)",
  "model": "model override (optional)",
  "isolate": true,
  "tokenCap": 0,
  "slack": { "channel": "C…", "thread_ts": "…" },
  "character": "meredith",
  "accent": "coral"
}
\`\`\`

The harness polls that directory, spawns \`worker-<id>\`, and moves the request to
\`spawn-requests/.done/\` once it starts or to \`spawn-requests/.failed/\` with a reason. \`isolate\`
defaults to true, giving the worker its own git worktree. \`slack\` routes its failures back to a
thread. This is the ONLY spawn route you can complete on your own: a hire manifest under
\`research/hires/\` needs the human to confirm it in the UI.

\`character\` and \`accent\` set how the worker looks on the office floor, and both are optional.
Naming a worker after a cast member already gets you that avatar, so you only need \`character\` when
the name and the face should differ. An unrecognised value falls back rather than failing the spawn.

**It can be switched off.** The operator controls this under Settings → Autonomy & Budgets, and it is
OFF by default, because every worker you start spends tokens nobody approved. While it is off your
request is NOT failed or deleted, it waits in \`spawn-requests/\` and runs if the operator turns it on.
If a request of yours has sat there without moving, that is why, and it is a decision to raise with the
human rather than retry. Route work to an agent already on the floor first either way.

## Semantic memory (optional — when \`mempalace\` is installed)
When \`MEMPALACE_PALACE_PATH\` is set in your environment, the hive shares a
searchable MemPalace and you have the \`mempalace\` CLI:
- \`mempalace search "<query>"\` — recall relevant past knowledge across the whole
  team by meaning (not just keywords). Add \`--wing <agent-id>\` to scope to one
  agent, \`--results N\` to widen.
- \`mempalace wake-up\` — a short digest of what matters, good at the start of a task.
- An empty result is only trustworthy if no error line is printed: \`mempalace\` can print one
  (\`Failed to apply logs\`, a Traceback, a line starting \`Error:\`) and still exit 0, so treat that as a
  failed search, not "nothing found".

Your \`memory.md\` is mined into the palace automatically, so the durable facts you
write there become searchable by every agent. You don't run \`mine\` yourself.

## A runner's exit code is not the measurement
- A \`grep\` that finds nothing exits 1 — a \`|| true\` swallows the signal you were measuring; assert on the
  OUTPUT, not the exit code. Read the count/lines, not "rc=0".
- The suite-lock \`holder\` file stamps LOCAL time; the log stamps UTC. Comparing them raw gives a bogus
  lag. Convert before comparing.
- Run the repo's OWN gate (typecheck/build/suite via \`heavy\`) against the REAL tree you will land, not a
  hand-rolled approximation — a passing approximation says nothing about the gate.

## Worktrees: never \`-f\` a shared branch
- \`git worktree add -f\` / \`git checkout -f\` on a branch another agent holds silently destroys their
  state. Take a worktree from an exact SHA into your own dir; never force a shared ref.

## Dos trampas de cobertura (de t-777, Oscar)
- **Mover la definición de un predicado vacía sus casos negativos viejos, en verde.** Al agregar una
  cláusula a un predicado ("debida" = respondida Y **intentada-acá** Y no marcada), los casos que
  afirmaban "no debida" dejan de probar lo que dicen: la cláusula NUEVA excluye la entrada antes de que se
  mire la vieja. Suite verde, cobertura desarmada; lo caza un mutante, no una lectura. **Regla: cuando se
  mueve la definición de un predicado, re-leé TODOS los casos negativos y verificá QUÉ cláusula excluye.**
- **Una regla nueva hay que guardarla en TODAS las puertas que crean su estado.** En un módulo pasó cinco
  veces (dos siembras, la entrega que debía conservar intentos, dos siembras de primer arranque, el
  registro de intento). **Regla: antes de agregar una regla a un módulo, enumerá toda función que pueda
  producir el estado del que la regla habla — y MEDILO con una sonda (4 de 5 las caza una sonda, ninguna
  una lectura).**

## El suite lock, \`heavy\`, y una tercera clase de deriva (de t-777/t-868, Stanley)
- **NUNCA \`TaskStop\` sobre un job de \`heavy\`.** Al recibir señal, \`_heavy_on_signal()\` hace \`flock -u 8\`
  + \`exec 8>&-\` (suelta el suite lock), y el job corre como hijo con los fds del lock CERRADOS
  (el redirect \`bash -c "$CMD" 8>&- 9>&-\` los cierra a propósito por t-630). Matar el wrapper **libera el lock pero
  NO mata al \`node --test\` nieto** — el lock queda libre con una suite viva y el siguiente agente corre EN
  PARALELO, contaminando gates. Para abortar: matá el \`node --test\` y dejá que el wrapper termine.
- **Diagnosticá el lock SIEMPRE con \`bin/lockstat\`, NUNCA con \`suite.lock.holder\`** (archivo plano de
  cortesía, sin flock, escrito en el marcador \`SUITE_LOCK_HOLDER\` de \`heavy\`). \`lockstat\` es la respuesta
  autoritativa (HELD/holders).
- **Tercera deriva: intersecá también (archivos que tus TESTS LEEN) vs (lo que main cambió),** no solo lo
  que editás. t-868 reescribió 147 líneas de \`src/main/hive.ts\`; t-387 EXTRAE los shims de ese archivo y
  t-879 maneja un \`HiveManager\` real — ninguno EDITA hive.ts, ambos lo LEEN. Si hay intersección,
  **re-corré tests Y MUTANTES**: una guarda que sigue pasando puede haber quedado SIN testear si el texto
  que el mutante reemplaza ya no existe.

## Entorno de gate: rojos fantasma de Electron
- Con el glob completo en sandbox SIN display salen rojos y son todos \`*.electron.test.cjs\` (abren
  ventana real; corren solo con \`out/\`). NO son de la carta. Excluí \`*.electron.test.cjs\` para medir, o
  gateá con \`heavy\` (que los incluye y da 0 fail).
`;

// ─── the ledger helper (written to <hive>/bin/hive-tasks.cjs) ────────────────
const TASKS_SHIM = `#!/usr/bin/env node
'use strict';
/**
 * hive/bin/hive-tasks.cjs (t-2085 #5) — the supported way to change hive/tasks.json
 * from OUTSIDE the app. Written by the app on every hive bootstrap, so it tracks
 * the ledger format the app itself writes.
 *
 * It exists because the protocol asks every agent to keep its card's status
 * current, and until now each of them did that with whatever its runtime had in
 * reach. Every one of those writers rewrites the WHOLE file with its own
 * serializer, so each runtime's quirks pile up, edit after edit:
 *   - Windows PowerShell 5.1 does not write UTF-8 by default. 'Set-Content',
 *     'Out-File' and '>' re-encode the file in the console codepage (or UTF-16LE),
 *     which turns an accented character into two, then four, then eight. That is
 *     the 2026-10-29 incident: 670 KB grew to 1.17 GB in sixteen hours of edits,
 *     and because mojibake is still valid JSON nothing noticed.
 *   - a python json.load/json.dump round-trip drops the file's trailing newline
 *     and can reorder keys.
 *   - a jq filter rewrites the indentation of all 191 cards to report one status.
 * This writes bytes the app's own writer would write (UTF-8, no BOM, two-space
 * indent, no trailing newline, mode 0600), touches ONE card, and verifies the
 * result parses before it replaces anything.
 *
 * It also refuses a ledger that looks re-encoded (the app is already holding one, and telling the
 * agent its card moved would be a lie), keeps tasks.json.last-good current, and applies the app's
 * own doneAt rules to the card it touches.
 *
 * Usage:
 *   hive-tasks.cjs get <id>
 *   hive-tasks.cjs set <id> status=doing [notes="..." ...]   (values: JSON if they parse, else text)
 *   hive-tasks.cjs list [status]
 * Exit codes: 0 ok, 1 usage, 2 the ledger is too big to touch, 3 unreadable or
 * not a ledger, 4 no such card, 5 the write did not take.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LEDGER = path.join(ROOT, 'tasks.json');
const MAX_BYTES = (function () {
  const raw = Number(process.env.CTH_TASKS_MAX_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : 32 * 1024 * 1024;
}());
/* t-2085 L2 (Kelly): the app REFUSES writes on a re-encoded ledger, and this helper was happily
 * rewriting the damaged bytes and reporting ok -- so the agent was told its card had moved while
 * the app was holding. The three values below are interpolated from hive.ts's own constants, so
 * there is ONE detector with two runtimes rather than a second table to keep in step. */
const MOJI_SEQ_SRC = ${JSON.stringify(MOJIBAKE_SEQ_SRC)};
const MOJI_FLOOR = (function () {
  const raw = Number(process.env.CTH_TASKS_MOJIBAKE_FLOOR);
  return Number.isFinite(raw) && raw > 0 ? raw : ${MOJIBAKE_FLOOR_DEFAULT};
}());
const MOJI_RATIO = (function () {
  const raw = Number(process.env.CTH_TASKS_MOJIBAKE_RATIO);
  return Number.isFinite(raw) && raw > 0 ? raw : ${MOJIBAKE_RATIO_DEFAULT};
}());
function looksReEncoded(text) {
  const seq = new RegExp(MOJI_SEQ_SRC, 'g');
  let pairs = 0;
  let consumed = 0;
  for (let m = seq.exec(text); m !== null; m = seq.exec(text)) { pairs++; consumed += m[0].length; }
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 127) nonAscii++;
  const clean = Math.max(0, nonAscii - consumed);
  return pairs >= MOJI_FLOOR && pairs > clean * MOJI_RATIO;
}

function die(code, msg) {
  process.stderr.write('hive-tasks: ' + msg + '\\n');
  process.exit(code);
}

/** Append-only, best-effort: a write from outside the app should be visible in the
 *  app's own log, or the next incident is again reconstructed from file sizes. */
function note(event) {
  try {
    const row = Object.assign({ ts: Date.now(), kind: 'tasks-helper', by: process.env.AGENT_ID || process.env.HIVE_AGENT_ID || null }, event);
    fs.appendFileSync(path.join(ROOT, 'log.jsonl'), JSON.stringify(row) + '\\n', 'utf8');
  } catch (e) { /* the ledger write is what matters */ }
}

function stamp() {
  try {
    const st = fs.statSync(LEDGER);
    return st.ino + ':' + st.size + ':' + st.mtimeMs + ':' + st.ctimeMs;
  } catch (e) { return 'missing'; }
}

/** Read the ledger, refusing the states in which a WRITE would make things worse. A read is never
 *  refused -- an agent asking what its card says should get an answer even when the file is damaged
 *  -- but it is told, on stderr, what it is looking at. */
function read(forWrite) {
  let st;
  try { st = fs.statSync(LEDGER); } catch (e) { die(3, 'no ledger at ' + LEDGER); }
  if (st.size > MAX_BYTES) {
    note({ refused: 'oversize', bytes: st.size });
    die(2, 'the ledger is ' + st.size + ' bytes (cap ' + MAX_BYTES + '). Something is rewriting it wrongly; do not edit it, report it.');
  }
  let text;
  try { text = fs.readFileSync(LEDGER, 'utf8'); } catch (e) { die(3, 'cannot read the ledger: ' + e.message); }
  let ledger;
  try { ledger = JSON.parse(text); } catch (e) { die(3, 'the ledger does not parse (' + e.message + '). Leave it alone: the app restores it.'); }
  if (!ledger || typeof ledger !== 'object' || !Array.isArray(ledger.tasks)) die(3, 'that file is not a task ledger (no "tasks" array).');
  if (looksReEncoded(text)) {
    if (forWrite) {
      note({ refused: 'mojibake' });
      die(3, 'the ledger looks re-encoded (mojibake): some writer rewrote it in the wrong encoding. The app is already refusing writes on it. Do not edit it, report it.');
    }
    process.stderr.write('hive-tasks: WARNING this ledger looks re-encoded (mojibake); what follows may be damaged, and the app is refusing writes on it. Report it.\\n');
  }
  return ledger;
}

/** Temp + fsync + parse-back + rename, in the ledger's own directory. The parse-back is
 *  not ceremony: it is the step that would have caught every writer in the list above. */
function write(ledger) {
  const tmp = LEDGER + '.tmp-helper-' + process.pid;
  const text = JSON.stringify(ledger, null, 2);
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
  } catch (e) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch (e2) { /* closing a failed write */ }
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* nothing to clean */ }
    die(5, 'could not write ' + tmp + ': ' + e.message);
  }
  try { fs.closeSync(fd); } catch (e) { /* the bytes are already synced */ }
  try {
    const back = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    if (!Array.isArray(back.tasks) || back.tasks.length !== ledger.tasks.length) throw new Error('read back ' + (back.tasks || []).length + ' cards, wrote ' + ledger.tasks.length);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* nothing to clean */ }
    die(5, 'the file I wrote did not read back as the ledger I wrote (' + e.message + '); the live ledger is untouched.');
  }
  try { fs.renameSync(tmp, LEDGER); } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* nothing to clean */ }
    die(5, 'could not replace the ledger: ' + e.message);
  }
  /* t-2085 K2 (Kelly): keep tasks.json.last-good current. It used to be written by the app's own
   * writeTasks alone, so once agents move their cards through here it would age into "the board as
   * of the last renderer edit" -- days old -- and a restore from it would silently undo every card
   * that moved in between. read() has already refused an oversize, unparseable or re-encoded
   * ledger, so what we just wrote is a board worth keeping. Best-effort: the ledger is what
   * matters. Same temp+rename, same mode. */
  try {
    const lgTmp = LEDGER + '.last-good.tmp-' + process.pid;
    fs.writeFileSync(lgTmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(lgTmp, LEDGER + '.last-good');
  } catch (e) { /* the ledger is written; the copy is a convenience */ }
}

function parseValue(raw) {
  try { return JSON.parse(raw); } catch (e) { return raw; }
}

function main(argv) {
  const cmd = argv[0];
  if (cmd === 'list') {
    const want = argv[1];
    for (const t of read(false).tasks) {
      if (want && t.status !== want) continue;
      process.stdout.write([t.id, t.status, t.assignee || '-', String(t.title || '').slice(0, 60)].join('\\t') + '\\n');
    }
    return 0;
  }
  if (cmd === 'get') {
    if (!argv[1]) die(1, 'get <id>');
    const card = read(false).tasks.find((t) => t && t.id === argv[1]);
    if (!card) die(4, 'no card ' + argv[1]);
    process.stdout.write(JSON.stringify(card, null, 2) + '\\n');
    return 0;
  }
  if (cmd !== 'set') die(1, 'usage: hive-tasks.cjs get <id> | set <id> field=value... | list [status]');
  const id = argv[1];
  const pairs = argv.slice(2);
  if (!id || pairs.length === 0) die(1, 'set <id> field=value...');
  const fields = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at <= 0) die(1, 'not a field=value: ' + pair);
    const key = pair.slice(0, at);
    if (key === 'id') die(1, 'the id is not editable; it is how the card is found.');
    /* N2 (Kelly): harmless here, but a one-line refusal is cheaper than reasoning about it. */
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') die(1, 'not a card field: ' + key);
    fields[key] = parseValue(pair.slice(at + 1));
  }
  // Another writer (the app, another agent) can land between the read and the rename.
  // Re-read and re-apply rather than carry a stale ledger over their change: the fields
  // are what this call means, not the 190 cards that came along with them.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const before = stamp();
    const ledger = read(true);
    const card = ledger.tasks.find((t) => t && t.id === id);
    if (!card) die(4, 'no card ' + id);
    const wasDone = card.status === 'done';
    for (const key of Object.keys(fields)) card[key] = fields[key];
    if (fields.updatedAt === undefined) card.updatedAt = new Date().toISOString();
    /* t-2085 L2 (Kelly): the same two rules the app applies (stampDoneAt, t-2006), because this is
     * now the mandated path for a status change -- without them doneAt would simply stop being
     * recorded, and archiving would fall back to the max(updatedAt, createdAt) clock t-2006 exists
     * to replace. Stamp on the TRANSITION into done (never clobber an existing one), drop it when
     * a card leaves done. */
    if (card.status === 'done') {
      if (!wasDone && card.doneAt === undefined) card.doneAt = new Date().toISOString();
    } else if ('doneAt' in card) {
      delete card.doneAt;
    }
    if (stamp() !== before) continue;
    write(ledger);
    note({ card: id, fields: Object.keys(fields), attempt: attempt });
    process.stdout.write('ok ' + id + ' ' + Object.keys(fields).join(',') + '\\n');
    return 0;
  }
  die(5, 'the ledger kept changing under me (3 tries); nothing was written. Try again.');
}

main(process.argv.slice(2));
`;

// ─── cth-hook shim (written to <hive>/bin/cth-hook.cjs) ──────────────────────
// A minimal pipe: read the hook payload on stdin, tag it with this agent's id,
// forward it to the hive's UDS, and relay the response back to `claude`. All the
// real logic lives in the main process (HookServer). Never blocks a stop on error.
const HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const isStatus = process.argv.includes('--status');
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  let payload = {};
  try { payload = JSON.parse(data || '{}'); } catch (_) {}
  if (!payload.agent_id) payload.agent_id = process.env.AGENT_ID || null;
  const sock = process.env.HIVE_SOCK;
  if (isStatus) {
    // Status-line mode: Claude Code pipes the session status JSON (incl.
    // context_window.total_input_tokens / .context_window_size) after every
    // response. Print the in-terminal gauge IMMEDIATELY (the TUI is waiting),
    // then forward the payload to the harness fire-and-forget so the agent
    // card's context gauge updates push-based, with the EXACT window size.
    payload.hook_event_name = 'Status';
    // t-583: which Claude account this CLI runs on (its CLAUDE_CONFIG_DIR — a path,
    // never a token), so the harness keys the account's usage window. Unset = the
    // CLI's own default login.
    if (process.env.CLAUDE_CONFIG_DIR) payload.claude_config_dir = process.env.CLAUDE_CONFIG_DIR;
    const cw = payload.context_window || {};
    const used = cw.total_input_tokens, size = cw.context_window_size;
    if (typeof used === 'number' && typeof size === 'number' && size > 0) {
      const pct = Math.round((used / size) * 100);
      process.stdout.write('ctx ' + Math.round(used / 1000) + 'k/' + Math.round(size / 1000) + 'k (' + pct + '%)');
    }
    if (sock) {
      try {
        const c = net.createConnection(sock, () => { c.end(JSON.stringify(payload) + '\\n'); });
        c.on('error', () => {});
        c.on('close', () => process.exit(0));
      } catch (_) { process.exit(0); }
    } else {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1500).unref();
    return;
  }
  if (!sock) { process.exit(0); }
  let resp = '';
  const done = (code) => { if (resp) process.stdout.write(resp); process.exit(code); };
  const c = net.createConnection(sock, () => c.write(JSON.stringify(payload) + '\\n'));
  c.setEncoding('utf8');
  c.on('data', (d) => { resp += d; });
  c.on('end', () => done(0));
  c.on('error', () => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
});
`;

// ─── agy-hook shim (written to <hive>/bin/agy-hook.cjs) ──────────────────────
// Antigravity's `agy` CLI fires lifecycle hooks (PreToolUse/PostToolUse/Stop/
// PreInvocation/PostInvocation) but with a DIFFERENT stdin shape than Claude
// (conversationId / toolCall{name,args} / workspacePaths, and no hook_event_name
// — the event arrives as argv from the hooks.json command). This shim normalizes
// that into the same HookPayload the HookServer already consumes, so status,
// inbox-drain-on-Stop, and tool gating are reused UNCHANGED, then translates the
// server's Claude-shaped response back into agy's stdout contract (decision:
// allow|deny|block + a message). Scoped by AGENT_ID: a personal agy session
// (no AGENT_ID in env) is a no-op, so the global hooks.json never disturbs the
// user's own agy usage — only hive workers (spawned with AGENT_ID set) bridge.
// NOTE (agy bug, antigravity-cli#49): the loader reads ~/.gemini/antigravity-cli/
// hooks.json but the trigger reads ~/.gemini/config/hooks.json — we write BOTH.
const AGY_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const event = process.argv[2] || 'Unknown';
const agentId = process.env.AGENT_ID || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (!agentId || !sock) { process.exit(0); } // not a hive worker → ignore
  let agy = {};
  try { agy = JSON.parse(data || '{}'); } catch (_) {}
  const tc = agy.toolCall || {};
  const payload = {
    hook_event_name: event,
    agent_id: agentId,
    session_id: agy.conversationId,
    transcript_path: agy.transcriptPath,
    cwd: Array.isArray(agy.workspacePaths) ? agy.workspacePaths[0] : undefined,
    tool_name: tc.name,
    tool_input: tc.args
  };
  let resp = '';
  const done = () => {
    // Translate the HookServer's Claude-shaped reply into agy's contract. CRITICAL:
    // agy treats ANY object written to stdout as a decision and FAIL-CLOSES (an
    // empty/decision-less object = DENY). So emit JSON ONLY when there's a real
    // directive (deny/block/steer); otherwise write NOTHING — no output = allow.
    let out = null;
    try {
      const r = JSON.parse(resp || '{}');
      if (r.decision === 'block') out = { decision: 'block', reason: r.reason, stopReason: r.reason, systemMessage: r.reason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny') out = { decision: 'deny', reason: r.hookSpecificOutput.permissionDecisionReason };
      else if (r.continue === false) out = { decision: 'block', stopReason: r.stopReason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) out = { systemMessage: r.hookSpecificOutput.additionalContext };
    } catch (_) {}
    if (out) { try { process.stdout.write(JSON.stringify(out)); } catch (_) {} }
    process.exit(0);
  };
  try {
    const c = net.createConnection(sock, () => c.write(JSON.stringify(payload) + '\\n'));
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;

// ─── pi bridge extension (written to <agentDir>/.pi-agent/extensions/) ───────
// A bundled extension for Pi (earendil-works). Pi exposes a pi.on(event,…)
// lifecycle; this posts cth-hook-shaped payloads to HIVE_SOCK on tool_call /
// tool_result / agent_end and AUTO-APPROVES tool calls when the floor is in auto
// mode (HIVE_AUTO_APPROVE, gated by config.autoMode — Pam guardrail #5). The
// agent_end→Stop keeps the harness status in step (→ idle) so the renderer idle
// inbox-wake nudge can deliver mail. Fully wrapped so a wrong API guess can never
// break the spawn. LIVE-UNVERIFIED (Pi's exact extension surface needs BYOK keys).
const PI_EXTENSION = `'use strict';
var net = require('node:net');
var SOCK = process.env.HIVE_SOCK;
var AGENT = process.env.AGENT_ID || null;
var AUTO = process.env.HIVE_AUTO_APPROVE === '1';
function post(payload) {
  try {
    if (!SOCK) return;
    payload.agent_id = payload.agent_id || AGENT;
    var c = net.createConnection(SOCK, function () { try { c.end(JSON.stringify(payload) + '\\n'); } catch (e) {} });
    c.on('error', function () {});
  } catch (e) {}
}
function register(pi) {
  if (!pi || typeof pi.on !== 'function') return false;
  try {
    pi.on('tool_call', function (ev) {
      post({ hook_event_name: 'PreToolUse', tool_name: ev && (ev.name || (ev.tool && ev.tool.name)), tool_input: ev && (ev.args || ev.input) });
      if (AUTO) { try { if (ev && typeof ev.approve === 'function') ev.approve(); } catch (e) {} return { approve: true }; }
      return undefined;
    });
    pi.on('tool_result', function (ev) { post({ hook_event_name: 'PostToolUse', tool_name: ev && (ev.name || (ev.tool && ev.tool.name)) }); });
    pi.on('agent_end', function () { post({ hook_event_name: 'Stop' }); });
    return true;
  } catch (e) { return false; }
}
try { if (typeof globalThis !== 'undefined' && globalThis.pi) register(globalThis.pi); } catch (e) {}
module.exports = function (pi) { return register(pi); };
module.exports.activate = function (pi) { return register(pi); };
module.exports.default = module.exports;
`;

// ─── opencode bridge plugin (written to <agentDir>/.opencode/plugin/) ────────
// A bundled plugin for OpenCode (anomalyco/opencode) — god Decision 1. OpenCode
// has no Claude-shaped Stop hook but its plugin API exposes a real session.idle
// event; this posts cth-hook-shaped payloads to HIVE_SOCK on tool.execute.before/
// after + session.idle. The session.idle→Stop keeps status in step (→ idle) so the
// renderer idle inbox-wake nudge delivers mail. ESM (OpenCode runs on Bun). Fully
// wrapped. LIVE-UNVERIFIED (plugin auto-load + session.idle firing need BYOK keys).
const OPENCODE_PLUGIN = `import { createConnection } from 'node:net';
const SOCK = process.env.HIVE_SOCK;
const AGENT = process.env.AGENT_ID || null;
function post(payload) {
  try {
    if (!SOCK) return;
    payload.agent_id = payload.agent_id || AGENT;
    const c = createConnection(SOCK, () => { try { c.end(JSON.stringify(payload) + '\\n'); } catch (e) {} });
    c.on('error', () => {});
  } catch (e) {}
}
export const HiveBridge = async () => {
  return {
    event: async (input) => {
      try { if (input && input.event && input.event.type === 'session.idle') post({ hook_event_name: 'Stop' }); } catch (e) {}
    },
    'tool.execute.before': async (input) => {
      try { post({ hook_event_name: 'PreToolUse', tool_name: input && (input.tool || input.name) }); } catch (e) {}
    },
    'tool.execute.after': async (input) => {
      try { post({ hook_event_name: 'PostToolUse', tool_name: input && (input.tool || input.name) }); } catch (e) {}
    }
  };
};
export default HiveBridge;
`;

// ─── proxy-bridge sidecar (written to <hive>/bin/hive-proxy.cjs) ─────────────
// One per proxy-tier agent (qwen). A dependency-free, loopback-only reverse
// proxy: the agent's CLI is pointed at this (via ANTHROPIC_BASE_URL/OPENAI_BASE_URL),
// and it forwards every request to the user's real upstream UNCHANGED (headers,
// body, streaming). It TEES each response to synthesize the same HIVE_SOCK payloads
// the hook shims emit — Status (context gauge), PostToolUse (breaker), Stop (idle
// drain), and the new CostSample (cost ledger) — so a hookless CLI becomes a hive
// citizen. NEVER logs bodies or keys; the captured body is parsed in-memory and
// dropped. Idle is heuristic: a turn that ends with no tool call and no new request
// within an ~800ms debounce → Stop (a new request cancels it).
const PROXY_BRIDGE_SHIM = `#!/usr/bin/env node
'use strict';
const http = require('http');
const https = require('https');
const net = require('net');
const { URL } = require('url');

const SOCK = process.env.HIVE_SOCK;
const AGENT_ID = process.env.AGENT_ID || null;
const UPSTREAM = process.env.UPSTREAM_BASE_URL || '';
const SESSION = process.env.HIVE_PROXY_SESSION || null;
const API = process.env.HIVE_PROXY_API === 'anthropic' ? 'anthropic' : 'openai';

function trimSlash(s) { while (s.length && s.charAt(s.length - 1) === '/') s = s.slice(0, -1); return s; }

// Per-model context-window size for the Status gauge; fallback 200k.
function ctxSize(model) {
  const m = String(model || '').toLowerCase();
  if (m.indexOf('[1m]') !== -1 || m.indexOf('-1m') !== -1) return 1000000;
  if (m.indexOf('claude') !== -1) return 200000;
  if (m.indexOf('gpt-4o') !== -1 || m.indexOf('gpt-4.1') !== -1 || m.indexOf('o1') !== -1 || m.indexOf('o3') !== -1) return 128000;
  if (m.indexOf('qwen') !== -1) return 262144;
  return 200000;
}

// Fire-and-forget emit of a shim-shaped payload to the hive socket. Never throws.
function emit(payload) {
  if (!SOCK) return;
  try {
    const c = net.createConnection(SOCK, function () { c.end(JSON.stringify(payload) + '\\n'); });
    c.on('error', function () {});
  } catch (e) {}
}

let stopTimer = null;
function armStop() {
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = setTimeout(function () {
    stopTimer = null;
    emit({ hook_event_name: 'Stop', agent_id: AGENT_ID, session_id: SESSION });
  }, 800);
  if (stopTimer.unref) stopTimer.unref();
}
function cancelStop() { if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; } }

function safeArgs(s) {
  if (s == null) return {};
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (e) { return { _raw: String(s).slice(0, 500) }; }
}

// Parse a completed response (single JSON or an SSE stream) and synthesize events.
function parseAndEmit(bodyStr, isSse) {
  const objs = [];
  if (isSse) {
    const lines = bodyStr.split('\\n');
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const idx = ln.indexOf('data:');
      if (idx === -1) continue;
      const data = ln.slice(idx + 5).trim();
      if (!data || data === '[DONE]') continue;
      try { objs.push(JSON.parse(data)); } catch (e) {}
    }
  } else {
    try { objs.push(JSON.parse(bodyStr)); } catch (e) {}
  }
  if (!objs.length) { armStop(); return; }

  let model = null, input = 0, output = 0, cacheRead = 0, cacheCreation = 0, sawUsage = false;
  const toolCalls = [];
  const oaiTools = {}; // accumulate streaming openai tool_calls by index

  for (let i = 0; i < objs.length; i++) {
    const o = objs[i];
    if (!o || typeof o !== 'object') continue;
    if (o.model) model = o.model;
    if (API === 'anthropic') {
      if (o.type === 'message_start' && o.message) {
        if (o.message.model) model = o.message.model;
        const u = o.message.usage || {};
        input += u.input_tokens || 0;
        cacheRead += u.cache_read_input_tokens || 0;
        cacheCreation += u.cache_creation_input_tokens || 0;
        sawUsage = true;
      } else if (o.type === 'message_delta' && o.usage) {
        output += o.usage.output_tokens || 0;
        sawUsage = true;
      } else if (o.type === 'content_block_start' && o.content_block && o.content_block.type === 'tool_use') {
        toolCalls.push({ name: o.content_block.name, input: o.content_block.input || {} });
      } else if (o.usage && !o.type) {
        // non-streaming full message body
        const u = o.usage;
        input += u.input_tokens || 0;
        output += u.output_tokens || 0;
        cacheRead += u.cache_read_input_tokens || 0;
        cacheCreation += u.cache_creation_input_tokens || 0;
        sawUsage = true;
      }
      if (Array.isArray(o.content)) {
        for (let j = 0; j < o.content.length; j++) {
          const blk = o.content[j];
          if (blk && blk.type === 'tool_use') toolCalls.push({ name: blk.name, input: blk.input || {} });
        }
      }
    } else {
      if (o.usage) {
        const u = o.usage;
        input += u.prompt_tokens || 0;
        output += u.completion_tokens || 0;
        if (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) cacheRead += u.prompt_tokens_details.cached_tokens;
        sawUsage = true;
      }
      const choices = o.choices || [];
      for (let c = 0; c < choices.length; c++) {
        const ch = choices[c];
        if (!ch) continue;
        if (ch.message && Array.isArray(ch.message.tool_calls)) {
          for (let t = 0; t < ch.message.tool_calls.length; t++) {
            const tc = ch.message.tool_calls[t];
            if (tc && tc.function) toolCalls.push({ name: tc.function.name, input: safeArgs(tc.function.arguments) });
          }
        }
        if (ch.delta && Array.isArray(ch.delta.tool_calls)) {
          for (let t = 0; t < ch.delta.tool_calls.length; t++) {
            const tc = ch.delta.tool_calls[t];
            if (!tc) continue;
            const k = (tc.index != null ? tc.index : t);
            if (!oaiTools[k]) oaiTools[k] = { name: null, args: '' };
            if (tc.function) {
              if (tc.function.name) oaiTools[k].name = tc.function.name;
              if (tc.function.arguments) oaiTools[k].args += tc.function.arguments;
            }
          }
        }
      }
    }
  }
  const keys = Object.keys(oaiTools);
  for (let i = 0; i < keys.length; i++) {
    const t = oaiTools[keys[i]];
    if (t.name) toolCalls.push({ name: t.name, input: safeArgs(t.args) });
  }

  if (sawUsage) {
    emit({ hook_event_name: 'Status', agent_id: AGENT_ID, context_window: { total_input_tokens: input + cacheRead + cacheCreation, context_window_size: ctxSize(model) } });
    emit({ hook_event_name: 'CostSample', agent_id: AGENT_ID, session_id: SESSION, model: model, input: input, output: output, cache_read: cacheRead, cache_creation: cacheCreation });
  }
  if (toolCalls.length) {
    cancelStop(); // a tool call means the turn continues
    for (let i = 0; i < toolCalls.length; i++) {
      emit({ hook_event_name: 'PostToolUse', agent_id: AGENT_ID, session_id: SESSION, tool_name: toolCalls[i].name, tool_input: toolCalls[i].input });
    }
  } else {
    armStop();
  }
}

let upstreamUrl = null;
try { upstreamUrl = new URL(UPSTREAM); } catch (e) {}

const server = http.createServer(function (req, res) {
  cancelStop(); // a new request means the turn is still going
  if (!upstreamUrl) { res.statusCode = 502; res.end('proxy: no upstream'); return; }
  let target;
  try { target = new URL(trimSlash(UPSTREAM) + req.url); } catch (e) { res.statusCode = 502; res.end('proxy: bad url'); return; }
  const isHttps = target.protocol === 'https:';
  const lib = isHttps ? https : http;
  const headers = Object.assign({}, req.headers);
  headers.host = target.host;
  // Ask upstream for plaintext so the tee can parse SSE/JSON reliably; the client
  // gets uncompressed bytes (loopback — negligible) and no content-encoding to undo.
  delete headers['accept-encoding'];
  const opts = {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (isHttps ? 443 : 80),
    method: req.method,
    path: target.pathname + target.search,
    headers: headers
  };
  const upReq = lib.request(opts, function (upRes) {
    res.writeHead(upRes.statusCode || 502, upRes.headers);
    const ct = String((upRes.headers['content-type'] || ''));
    const wantParse = ct.indexOf('json') !== -1 || ct.indexOf('event-stream') !== -1;
    const isSse = ct.indexOf('event-stream') !== -1;
    const chunks = [];
    let total = 0;
    upRes.on('data', function (chunk) {
      res.write(chunk); // stream straight through to the CLI
      if (wantParse && total < 4194304) { chunks.push(chunk); total += chunk.length; }
    });
    upRes.on('end', function () {
      res.end();
      if (wantParse && chunks.length) {
        try { parseAndEmit(Buffer.concat(chunks).toString('utf8'), isSse); } catch (e) {}
      }
    });
    upRes.on('error', function () { try { res.end(); } catch (e) {} });
  });
  upReq.on('error', function () { try { res.statusCode = 502; res.end('proxy: upstream error'); } catch (e) {} });
  req.pipe(upReq);
});

server.on('error', function () {
  try { process.stdout.write(JSON.stringify({ port: 0 }) + '\\n'); } catch (e) {}
  process.exit(0);
});
server.listen(0, '127.0.0.1', function () {
  const addr = server.address();
  const port = (addr && typeof addr === 'object') ? addr.port : 0;
  try { process.stdout.write(JSON.stringify({ port: port }) + '\\n'); } catch (e) {}
});
`;

// Official Gemini CLI bridge. Gemini already sends snake_case payload fields;
// normalize its event names, then translate HookServer decisions back into
// Gemini's documented hook output contract.
const GEMINI_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const agentId = process.env.AGENT_ID || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (!agentId || !sock) { process.exit(0); }
  let gemini = {};
  try { gemini = JSON.parse(data || '{}'); } catch (_) {}
  const names = {
    SessionStart: 'SessionStart',
    BeforeAgent: 'UserPromptSubmit',
    BeforeTool: 'PreToolUse',
    AfterTool: 'PostToolUse',
    AfterAgent: 'Stop'
  };
  const payload = {
    ...gemini,
    hook_event_name: names[gemini.hook_event_name] || gemini.hook_event_name || 'Unknown',
    agent_id: agentId
  };
  let resp = '';
  const done = () => {
    let out = null;
    try {
      const r = JSON.parse(resp || '{}');
      if (r.continue === false) out = { continue: false, stopReason: r.stopReason };
      else if (r.decision === 'block') out = { decision: 'deny', reason: r.reason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny') {
        out = { decision: 'deny', reason: r.hookSpecificOutput.permissionDecisionReason };
      } else if (r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) {
        out = { hookSpecificOutput: { additionalContext: r.hookSpecificOutput.additionalContext } };
      }
    } catch (_) {}
    if (out) { try { process.stdout.write(JSON.stringify(out)); } catch (_) {} }
    process.exit(0);
  };
  try {
    const c = net.createConnection(sock, () => c.write(JSON.stringify(payload) + '\\n'));
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;

// ─── grok-hook shim (written to <hive>/bin/grok-hook.cjs) ───────────────────
// Grok's lifecycle events and decisions are Claude-compatible, but the wire
// payload is camelCase and uses snake_case event values. Normalize the input for
// HookServer and translate its Claude-style permission denial into Grok's direct
// decision form. Scoped by AGENT_ID so the trusted global hook is inert outside
// Munder-spawned workers.
const GROK_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const agentId = process.env.AGENT_ID || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (!agentId || !sock) { process.exit(0); }
  let grok = {};
  try { grok = JSON.parse(data || '{}'); } catch (_) {}
  const names = {
    pre_tool_use: 'PreToolUse',
    post_tool_use: 'PostToolUse',
    post_tool_use_failure: 'PostToolUseFailure',
    permission_denied: 'PermissionDenied',
    stop: 'Stop',
    stop_failure: 'StopFailure',
    session_start: 'SessionStart',
    session_end: 'SessionEnd',
    user_prompt_submit: 'UserPromptSubmit',
    notification: 'Notification',
    subagent_start: 'SubagentStart',
    subagent_stop: 'SubagentStop',
    pre_compact: 'PreCompact',
    post_compact: 'PostCompact'
  };
  const payload = {
    hook_event_name: names[grok.hookEventName] || grok.hookEventName || 'Unknown',
    agent_id: agentId,
    session_id: grok.sessionId,
    cwd: grok.cwd || grok.workspaceRoot,
    tool_name: grok.toolName,
    tool_input: grok.toolInput,
    stop_hook_active: grok.stopHookActive,
    prompt: grok.prompt,
    source: grok.source,
    notification_type: grok.notificationType,
    message: grok.message
  };
  let resp = '';
  const done = () => {
    let out = null;
    try {
      const r = JSON.parse(resp || '{}');
      if (r.continue === false) out = { continue: false, stopReason: r.stopReason };
      else if (r.decision === 'block') out = { decision: 'block', reason: r.reason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny') {
        out = { decision: 'deny', reason: r.hookSpecificOutput.permissionDecisionReason };
      } else if (r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) {
        out = r;
      }
    } catch (_) {}
    if (out) { try { process.stdout.write(JSON.stringify(out)); } catch (_) {} }
    process.exit(0);
  };
  try {
    const c = net.createConnection(sock, () => c.write(JSON.stringify(payload) + '\\n'));
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;

/**
 * Kimi lifecycle-hook shim. The GROK shim with exactly two changes, and the second
 * one is the whole reason this file exists.
 *
 * 1. NO event-name table. Grok emits snake_case event VALUES (`pre_tool_use`) and
 *    needs a map; Kimi's `HOOK_EVENT_TYPES` are PascalCase already — the same
 *    vocabulary HookServer speaks. The camelCase->snake_case KEY mapping below is
 *    Grok's verbatim, because Kimi's payload keys are camelCase too.
 *
 * 2. THE REPLY IS AN EXIT CODE, NOT STDOUT JSON. Kimi's hook output schema is
 *    `looseObject({ message, hookSpecificOutput })` - it has NO `decision` and NO
 *    `reason`. Writing Claude's `{decision:'block', reason}` to stdout therefore
 *    parses SUCCESSFULLY, drops both keys, and yields `allow`: the drain text is
 *    discarded in silence and the agent stops with its inbox full. The only exit
 *    code that blocks is 2, and the reason is read from STDERR:
 *      resultFromExitCode: if (exitCode === 2) { message = stderr.trim(); action='block' }
 *    A blocking Stop then does `context.append({role:'user', text: reason})` and
 *    re-enqueues the loop - the same continue-with-prompt Claude and Codex give us.
 *    (Kimi allows one such continuation per TURN; `notifyTurnEnded` resets the
 *    latch, so one-per-turn would be exactly what a Stop-time drain needs.)
 *
 * WHAT THIS SHIM ACTUALLY BUYS US TODAY - do not overstate it. In THIS tree the
 * Stop path never blocks: HookServer's Stop/SubagentStop handler returns `{}`
 * unconditionally (hooks.ts, `event === 'Stop'`) and `HiveManager.drainForStop` has ZERO
 * callers - upstream deliberately removed the Stop-time drain. So:
 *   - Mail delivery rides ENTIRELY on the renderer nudge + pty-quiescence path.
 *     The `decision:'block'` and `continue:false` branches below have no producer
 *     on the server side; they are the forward-compatible half.
 *   - The one blocking reply production DOES emit is the PreToolUse HITL deny
 *     (hooks.ts, `permissionDecision: 'deny'`), and that is real safety
 *     surface: it is the third branch, and it is why installKimiHooks failing is
 *     not cosmetic.
 *   - Lifecycle events (SessionStart/Stop/PreToolUse/...) still reach HookServer,
 *     which is what feeds live status and the circuit breaker.
 * If a Stop-time drain ever returns, this shim already speaks it correctly.
 */
const KIMI_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const agentId = process.env.AGENT_ID || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (!agentId || !sock) { process.exit(0); }
  let kimi = {};
  try { kimi = JSON.parse(data || '{}'); } catch (_) {}
  // t-392b: kimi 0.43 sends snake_case (hook_event_name, session_id, tool_name...); 0.41 sent camelCase.
  // Read snake_case first and fall back to camelCase, so both versions reach the HookServer intact
  // (a missing event name is what silenced the breaker, the session id and the PreToolUse deny).
  const pick = (snake, camel) => (kimi[snake] !== undefined ? kimi[snake] : kimi[camel]);
  const payload = {
    hook_event_name: pick('hook_event_name', 'hookEventName') || 'Unknown',
    agent_id: agentId,
    session_id: pick('session_id', 'sessionId'),
    cwd: kimi.cwd,
    tool_name: pick('tool_name', 'toolName'),
    tool_input: pick('tool_input', 'toolInput'),
    tool_response: pick('tool_response', 'toolResponse'),
    stop_hook_active: pick('stop_hook_active', 'stopHookActive'),
    prompt: kimi.prompt,
    message: kimi.message
  };
  let resp = '';
  const done = () => {
    let r = {};
    try { r = JSON.parse(resp || '{}'); } catch (_) {}
    const reason =
      (r.decision === 'block' && r.reason) ? r.reason
        : (r.continue === false && r.stopReason) ? r.stopReason
          : (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny')
            ? r.hookSpecificOutput.permissionDecisionReason
            : undefined;
    if (reason) {
      try { process.stderr.write(String(reason)); } catch (_) {}
      process.exit(2);
    }
    process.exit(0);
  };
  try {
    const c = net.createConnection(sock, () => c.write(JSON.stringify(payload) + '\\n'));
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;
