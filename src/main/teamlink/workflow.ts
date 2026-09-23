/** C9 distributed-work accounting. Remote text remains data; this store owns only durable
 * authority and money/token/wall-clock transitions. It deliberately has no renderer or socket
 * dependency, so every route must pass the same reservation/settlement boundary. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface WorkSpend { tokens: number; usd: number; wall_ms: number }
export interface WorkflowCap extends WorkSpend { bytes: number }
export interface RemoteReservation {
  correlation_id: string;
  ceiling: WorkSpend;
  status: 'reserved' | 'settled';
  settled: WorkSpend | null;
  violation: boolean;
  peer_team_id?: string;
  project_id?: string;
  destination_team_id?: string;
}
export interface WorkflowAccount {
  workflow_id: string;
  cap: WorkflowCap;
  local_spend: WorkflowCap;
  remote_spend: WorkSpend;
  reservations: Record<string, RemoteReservation>;
}
interface WorkflowState { version: 1; workflows: Record<string, WorkflowAccount> }

export type ReserveResult = { ok: true; account: WorkflowAccount } | { ok: false; reason: 'budget-unverifiable' | 'budget-unavailable' | 'duplicate-correlation' };
export type SettleResult = { ok: true; duplicate: boolean; charged: WorkSpend; violation: boolean; account: WorkflowAccount }
  | { ok: false; reason: 'unknown-correlation' | 'invalid-spend' | 'response-binding-mismatch' };

const ZERO = (): WorkflowCap => ({ tokens: 0, usd: 0, wall_ms: 0, bytes: 0 });
const DEFAULT_CAP = (): WorkflowCap => ({ tokens: 2_000_000, usd: 5, wall_ms: 24 * 60 * 60 * 1000, bytes: Number.MAX_SAFE_INTEGER });
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const validSpend = (v: WorkSpend): boolean => finite(v.tokens) && finite(v.usd) && finite(v.wall_ms);
const validCap = (v: WorkflowCap): boolean => validSpend(v) && finite(v.bytes);
function validAccount(v: WorkflowAccount): boolean {
  return !!v && typeof v.workflow_id === 'string' && validCap(v.cap) && validCap(v.local_spend) && validSpend(v.remote_spend)
    && !!v.reservations && typeof v.reservations === 'object' && Object.entries(v.reservations).every(([id, r]) =>
      !!r && r.correlation_id === id && validSpend(r.ceiling) && (r.status === 'reserved' || r.status === 'settled')
      && (r.settled === null || validSpend(r.settled)) && typeof r.violation === 'boolean');
}
const copy = <T>(v: T): T => structuredClone(v);

/**
 * The reserve decision, WITHOUT the write.
 *
 * t-798 (god's delta): the approve handler has to NAME why a dispatch failed, and the absence of a
 * reservation cannot do it — a signing throw leaves exactly the same absence as a refused reserve.
 * Extracted so the dry run and the real thing can never disagree about what "fits" means.
 */
function refuseReserve(account: WorkflowAccount, correlationId: string, ceiling: WorkSpend,
  measurable: { tokens: boolean; usd: boolean }): 'budget-unverifiable' | 'duplicate-correlation' | 'budget-unavailable' | null {
  if (!measurable.tokens || !measurable.usd || !validSpend(ceiling)) return 'budget-unverifiable';
  if (account.reservations[correlationId]) return 'duplicate-correlation';
  const active = Object.values(account.reservations).filter((r) => r.status === 'reserved');
  const used = (key: keyof WorkSpend) => account.local_spend[key] + account.remote_spend[key] + active.reduce((n, r) => n + r.ceiling[key], 0);
  if ((['tokens', 'usd', 'wall_ms'] as const).some((key) => used(key) + ceiling[key] > account.cap[key])) return 'budget-unavailable';
  return null;
}

export class TeamWorkflowStore {
  private readonly dir: string;
  private readonly path: string;
  private readonly blockedPath: string;
  private state: WorkflowState;

  constructor(hiveRoot: string) {
    this.dir = join(hiveRoot, 'team');
    this.path = join(this.dir, 'workflow-state.json');
    this.blockedPath = join(this.dir, 'workflow-state.blocked');
    mkdirSync(this.dir, { recursive: true });
    this.state = this.read();
  }

  create(workflowId: string, cap: WorkflowCap = DEFAULT_CAP()): WorkflowAccount {
    if (this.state.workflows[workflowId]) return copy(this.state.workflows[workflowId]);
    if (![cap.tokens, cap.usd, cap.wall_ms, cap.bytes].every(finite)) throw new Error('invalid workflow cap');
    const account: WorkflowAccount = { workflow_id: workflowId, cap: copy(cap), local_spend: ZERO(), remote_spend: { tokens: 0, usd: 0, wall_ms: 0 }, reservations: {} };
    this.state.workflows[workflowId] = account; this.save(); return copy(account);
  }

  /** The caller must explicitly say both token and USD measurement are available. An unknown
   * subscription quota is not infinite headroom and an unmeasurable run is not a zero-cost run. */
  reserve(workflowId: string, correlationId: string, ceiling: WorkSpend, measurable: { tokens: boolean; usd: boolean },
    binding?: { peer_team_id: string; project_id: string; destination_team_id: string }): ReserveResult {
    if (!this.state.workflows[workflowId]) this.create(workflowId);
    const account = this.state.workflows[workflowId];
    const refusal = refuseReserve(account, correlationId, ceiling, measurable);
    if (refusal) return { ok: false, reason: refusal };
    account.reservations[correlationId] = { correlation_id: correlationId, ceiling: copy(ceiling), status: 'reserved', settled: null, violation: false, ...binding };
    this.save(); return { ok: true, account: copy(account) };
  }

  /**
   * Would this ceiling fit? Asked by the approve handler when a dispatch did not land, so it can
   * say "the workflow cap is below the ceiling you approved" instead of "the reason is not known
   * here". Reads only: a diagnosis must not create an account or move any money.
   */
  wouldReserve(workflowId: string, correlationId: string, ceiling: WorkSpend,
    measurable: { tokens: boolean; usd: boolean }): { ok: true } | { ok: false; reason: 'budget-unverifiable' | 'duplicate-correlation' | 'budget-unavailable' } {
    const account = this.state.workflows[workflowId]
      ?? { workflow_id: workflowId, cap: DEFAULT_CAP(), local_spend: ZERO(), remote_spend: { tokens: 0, usd: 0, wall_ms: 0 }, reservations: {} };
    const refusal = refuseReserve(account, correlationId, ceiling, measurable);
    return refusal ? { ok: false, reason: refusal } : { ok: true };
  }

  /** Settlement identity is correlation_id, never message_id. Late/rejected results use this
   * same path: authenticated receipt is enough to debit, while incorporation remains local. */
  settle(workflowId: string, correlationId: string, actual: WorkSpend,
    binding?: { peer_team_id: string; project_id: string; destination_team_id: string }): SettleResult {
    const account = this.state.workflows[workflowId];
    const reservation = account?.reservations[correlationId];
    if (!account || !reservation) return { ok: false, reason: 'unknown-correlation' };
    if (reservation.peer_team_id && (!binding || reservation.peer_team_id !== binding.peer_team_id
      || reservation.project_id !== binding.project_id || reservation.destination_team_id !== binding.destination_team_id)) {
      return { ok: false, reason: 'response-binding-mismatch' };
    }
    if (!validSpend(actual)) return { ok: false, reason: 'invalid-spend' };
    if (reservation.status === 'settled') return { ok: true, duplicate: true, charged: copy(reservation.settled!), violation: reservation.violation, account: copy(account) };
    const charged: WorkSpend = {
      tokens: Math.min(actual.tokens, reservation.ceiling.tokens),
      usd: Math.min(actual.usd, reservation.ceiling.usd),
      wall_ms: Math.min(actual.wall_ms, reservation.ceiling.wall_ms)
    };
    const violation = (['tokens', 'usd', 'wall_ms'] as const).some((key) => actual[key] > reservation.ceiling[key]);
    reservation.status = 'settled'; reservation.settled = charged; reservation.violation = violation;
    for (const key of ['tokens', 'usd', 'wall_ms'] as const) account.remote_spend[key] += charged[key];
    this.save(); return { ok: true, duplicate: false, charged: copy(charged), violation, account: copy(account) };
  }

  snapshot(workflowId: string): WorkflowAccount | null { return this.state.workflows[workflowId] ? copy(this.state.workflows[workflowId]) : null; }

  private read(): WorkflowState {
    if (existsSync(this.blockedPath)) throw new Error('workflow ledger blocked pending operator recovery');
    if (!existsSync(this.path)) return { version: 1, workflows: {} };
    let raw: string;
    try { raw = readFileSync(this.path, 'utf8'); }
    catch (error) { throw new Error(`workflow ledger unreadable: ${error instanceof Error ? error.message : String(error)}`); }
    try {
      const value = JSON.parse(raw) as WorkflowState;
      if (value?.version !== 1 || !value.workflows || typeof value.workflows !== 'object'
        || !Object.entries(value.workflows).every(([id, account]) => account.workflow_id === id && validAccount(account))) throw new Error('malformed');
      return value;
    } catch {
      writeFileSync(this.blockedPath, 'malformed workflow ledger; operator recovery required\n', 'utf8');
      renameSync(this.path, `${this.path}.corrupt-${Date.now()}`);
      throw new Error('workflow ledger malformed and blocked pending operator recovery');
    }
  }

  private save(): void {
    const tmp = `${this.path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    renameSync(tmp, this.path);
  }
}

export type BaseDecision = { ok: true } | { ok: false; reason: 'base-commit-unknown' | 'base-incompatible' };
export function decideRequestBase(baseExists: boolean, relationshipCompatible: boolean): BaseDecision {
  if (!baseExists) return { ok: false, reason: 'base-commit-unknown' };
  if (!relationshipCompatible) return { ok: false, reason: 'base-incompatible' };
  return { ok: true }; // a local branch being ahead is compatible: work may start at the exact base
}
