/**
 * C5 post-trust capability/status snapshots. Pure main-process code: transport hands this module
 * an already authenticated status payload; it validates the disclosure contract, persists only
 * runtime data, and computes freshness exclusively from the receiver's monotonic clock.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { TeamStatusView } from '../../shared/teamsIpc';

export const STATUS_FEATURE = 'agent-capabilities-v1';
export const STATUS_FRESH_MS = 90_000;
export const STATUS_PUBLISH_MS = 30_000;

export type TeamStatusPayload = Omit<TeamStatusView, 'freshness' | 'received_age_ms'>;
export interface PeerSharingPermissions { shareCapabilities: boolean; shareResources: boolean }
export interface LocalAgentStatusFacts {
  /** Local-only grouping key (profile/account id). It is consumed solely to allocate slot-N. */
  accountKey: string;
  agent_label: string;
  skills: string[];
  provider: string;
  plan_tier: string;
  /** Caller passes availabilityFields(resolveAvailability(...)).accepting — no parallel rule. */
  accepting: boolean;
  quota: TeamStatusPayload['inventory']['accounts'][number]['quota'];
}

interface StoredSnapshot { payload: TeamStatusPayload; receivedAtMonotonic: number | null }
interface StatusState { version: 1; peers: Record<string, StoredSnapshot> }

const TOP_KEYS = ['snapshot_seq', 'measured_at', 'inventory', 'resources', 'projects'] as const;
const INVENTORY_KEYS = ['agents', 'accounts'] as const;
const AGENT_KEYS = ['agent_label', 'skills', 'provider', 'plan_tier', 'account_slot', 'accepting'] as const;
const ACCOUNT_KEYS = ['account_slot', 'provider', 'plan_tier', 'quota'] as const;
const QUOTA_KEYS = ['kind', 'five_hour_used_pct', 'weekly_used_pct', 'resets_at'] as const;
const RESOURCE_KEYS = ['ram_free_pct', 'disk_free_pct', 'cpu_used_pct'] as const;
const PROJECT_KEYS = ['project_id', 'advertised_head'] as const;
const SAFE_LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const TAG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SLOT = /^slot-[a-z0-9][a-z0-9-]{0,31}$/;
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const COMMIT = /^[0-9a-f]{7,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function exact(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
function count(value: unknown, positive = false): value is number {
  return Number.isSafeInteger(value) && (value as number) >= (positive ? 1 : 0);
}
function pct(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}
function optionalPct(value: unknown): boolean { return value === undefined || pct(value); }
function safeLabel(value: unknown): value is string { return typeof value === 'string' && SAFE_LABEL.test(value); }

/** Exact allowlists plus privacy-safe aliases: account ids, emails, paths and arbitrary nested
 *  telemetry have no representable field. Absolute RAM/disk/CPU values are likewise impossible. */
export function validateStatusPayload(value: unknown): value is TeamStatusPayload {
  const top = object(value);
  if (!top || !exact(top, TOP_KEYS) || !count(top.snapshot_seq, true) || !count(top.measured_at)) return false;
  const inventory = object(top.inventory);
  if (!inventory || !exact(inventory, INVENTORY_KEYS) || !Array.isArray(inventory.agents) || !Array.isArray(inventory.accounts)) return false;
  if (inventory.agents.length > 100 || inventory.accounts.length > 100 || !Array.isArray(top.projects) || top.projects.length > 100) return false;
  const slots = new Set<string>();
  for (const raw of inventory.accounts) {
    const account = object(raw); const quota = object(account?.quota);
    if (!account || !exact(account, ACCOUNT_KEYS) || !SLOT.test(String(account.account_slot))
      || !safeLabel(account.provider) || !safeLabel(account.plan_tier) || !quota || !exact(quota, QUOTA_KEYS)) return false;
    if (slots.has(account.account_slot as string)) return false;
    slots.add(account.account_slot as string);
    if (quota.kind === 'unavailable') {
      if (quota.five_hour_used_pct !== undefined || quota.weekly_used_pct !== undefined || quota.resets_at !== undefined) return false;
    } else if (quota.kind === 'measured') {
      if (!optionalPct(quota.five_hour_used_pct) || !optionalPct(quota.weekly_used_pct)
        || (quota.resets_at !== undefined && !count(quota.resets_at))) return false;
    } else return false;
  }
  for (const raw of inventory.agents) {
    const agent = object(raw);
    if (!agent || !exact(agent, AGENT_KEYS) || !safeLabel(agent.agent_label) || !safeLabel(agent.provider)
      || !safeLabel(agent.plan_tier) || !SLOT.test(String(agent.account_slot)) || !slots.has(agent.account_slot as string)
      || typeof agent.accepting !== 'boolean' || !Array.isArray(agent.skills) || agent.skills.length > 100
      || !agent.skills.every((skill) => typeof skill === 'string' && TAG.test(skill))) return false;
  }
  if (top.resources !== undefined) {
    const resources = object(top.resources);
    if (!resources || !exact(resources, RESOURCE_KEYS) || !Object.values(resources).every(pct)) return false;
  }
  for (const raw of top.projects) {
    const project = object(raw);
    if (!project || !exact(project, PROJECT_KEYS) || typeof project.project_id !== 'string' || !PROJECT.test(project.project_id)
      || (project.advertised_head !== undefined && (typeof project.advertised_head !== 'string' || !COMMIT.test(project.advertised_head)))) return false;
  }
  return true;
}

/** Applies the local operator's per-peer disclosure settings. An empty inventory is meaningful:
 *  the peer may receive resource pressure without learning agents/accounts. */
export function statusForPeer(payload: TeamStatusPayload, permissions: PeerSharingPermissions, negotiatedFeatures: ReadonlySet<string>): TeamStatusPayload | null {
  if (!negotiatedFeatures.has(STATUS_FEATURE) || (!permissions.shareCapabilities && !permissions.shareResources)) return null;
  if (!validateStatusPayload(payload)) return null;
  return structuredClone({
    snapshot_seq: payload.snapshot_seq,
    measured_at: payload.measured_at,
    inventory: permissions.shareCapabilities ? payload.inventory : { agents: [], accounts: [] },
    ...(permissions.shareResources && payload.resources ? { resources: payload.resources } : {}),
    projects: permissions.shareCapabilities ? payload.projects : []
  });
}

/** Converts local account identities to opaque slots while retaining one quota per account.
 * Neither `accountKey` nor local agent ids/paths have an output field. */
export function buildLocalStatusPayload(
  snapshotSeq: number,
  measuredAt: number,
  agents: readonly LocalAgentStatusFacts[],
  projects: TeamStatusPayload['projects'] = [],
  resources?: TeamStatusPayload['resources']
): TeamStatusPayload | null {
  const slots = new Map<string, string>();
  const accounts: TeamStatusPayload['inventory']['accounts'] = [];
  const publicAgents = agents.map((agent) => {
    let slot = slots.get(agent.accountKey);
    if (!slot) {
      // Stable across roster reorder/restart, while the private account key itself never leaves.
      // 64 bits makes an accidental slot collision negligible for the <=100-account contract.
      slot = `slot-${createHash('sha256').update(agent.accountKey).digest('hex').slice(0, 16)}`;
      slots.set(agent.accountKey, slot);
      accounts.push({ account_slot: slot, provider: agent.provider, plan_tier: agent.plan_tier, quota: structuredClone(agent.quota) });
    }
    return { agent_label: agent.agent_label, skills: [...agent.skills], provider: agent.provider,
      plan_tier: agent.plan_tier, account_slot: slot, accepting: agent.accepting };
  });
  const payload: TeamStatusPayload = { snapshot_seq: snapshotSeq, measured_at: measuredAt,
    inventory: { agents: publicAgents, accounts }, ...(resources ? { resources: structuredClone(resources) } : {}), projects: structuredClone(projects) };
  return validateStatusPayload(payload) ? payload : null;
}

export class TeamStatusStore {
  private state: StatusState = { version: 1, peers: {} };
  private readonly file: string;

  constructor(private readonly hiveRoot: string, private readonly monotonicNow: () => number = () => performance.now()) {
    const dir = join(hiveRoot, 'team');
    mkdirSync(dir, { recursive: true });
    const ignore = join(dir, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n!.gitignore\n', 'utf8');
    this.file = join(dir, 'status-snapshots.json');
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as StatusState;
      if (parsed.version !== 1 || !object(parsed.peers)) throw new Error('bad status store');
      for (const [teamId, stored] of Object.entries(parsed.peers)) {
        if (UUID.test(teamId) && validateStatusPayload(stored?.payload)) this.state.peers[teamId] = { payload: stored.payload, receivedAtMonotonic: null };
      }
    } catch {
      // Status is a hint, never trust. Preserve corrupt evidence like C2/C3, while failing
      // closed to UNKNOWN; a later save starts from an empty in-memory cache.
      try { renameSync(this.file, `${this.file}.corrupt-${Date.now()}-${randomBytes(3).toString('hex')}`); } catch { /* best effort */ }
      this.state = { version: 1, peers: {} };
    }
  }

  /** Only a strictly newer authenticated snapshot refreshes local freshness. */
  accept(teamId: string, payload: unknown): boolean {
    if (!UUID.test(teamId) || !validateStatusPayload(payload)) return false;
    const previous = this.state.peers[teamId];
    if (previous && payload.snapshot_seq <= previous.payload.snapshot_seq) return false;
    const accepted = structuredClone(payload);
    // A reset timestamp is interpreted only against the producer's measured_at. If the reset
    // supposedly passed but the producer repeated the same percentages, the window is incoherent:
    // degrade that account to unknown rather than manufacturing headroom from our local clock.
    if (previous) {
      const before = new Map(previous.payload.inventory.accounts.map((account) => [account.account_slot, account.quota]));
      for (const account of accepted.inventory.accounts) {
        const old = before.get(account.account_slot);
        const quota = account.quota;
        if (quota.kind === 'measured' && old?.kind === 'measured' && quota.resets_at !== undefined
          && quota.resets_at <= accepted.measured_at
          && quota.five_hour_used_pct === old.five_hour_used_pct && quota.weekly_used_pct === old.weekly_used_pct) {
          account.quota = { kind: 'unavailable' };
        }
      }
    }
    this.state.peers[teamId] = { payload: accepted, receivedAtMonotonic: this.monotonicNow() };
    this.save();
    return true;
  }

  view(teamId: string): TeamStatusView | undefined {
    const stored = this.state.peers[teamId];
    if (!stored) return undefined;
    if (stored.receivedAtMonotonic === null) return { ...structuredClone(stored.payload), freshness: 'unknown' };
    const age = Math.max(0, this.monotonicNow() - stored.receivedAtMonotonic);
    return { ...structuredClone(stored.payload), freshness: age > STATUS_FRESH_MS ? 'stale' : 'fresh', received_age_ms: age };
  }

  /** Capability routing uses fresh structured data only. advertised_head is intentionally absent:
   *  a remote string cannot answer local git ancestry or base existence. */
  canAutoRoute(teamId: string, skill: string): boolean {
    const view = this.view(teamId);
    if (!view || view.freshness !== 'fresh') return false;
    const accounts = new Map(view.inventory.accounts.map((account) => [account.account_slot, account]));
    return view.inventory.agents.some((agent) => {
      if (!agent.accepting || !agent.skills.includes(skill)) return false;
      const quota = accounts.get(agent.account_slot)?.quota;
      return quota?.kind === 'measured' && (quota.five_hour_used_pct === undefined || quota.five_hour_used_pct < 100)
        && (quota.weekly_used_pct === undefined || quota.weekly_used_pct < 100);
    });
  }

  private save(): void {
    const dir = join(this.hiveRoot, 'team');
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    renameSync(tmp, this.file);
  }
}
