/**
 * t-797 — the baseline half of the spend meter.
 *
 * A window delta needs two readings, and WHICH two is the whole question.
 *
 * The obvious choice — sample when the card is created, sample again when it is done — is wrong in
 * a way that is worse than not measuring. A remote card is created on accept and then sits in
 * `todo` until the local floor routes it, which may be hours and several other tasks later. That
 * window's delta is not an imprecise measure of this card; it is a measure of everything the agent
 * did in between, reported as if it were this card. A number like that is worse than `unmeasured`,
 * because it looks like an answer.
 *
 * So the baseline is taken the first time the card is SEEN in `doing` with an assignee — the
 * earliest moment we can name an agent and say work on this card has started. If we never saw that
 * transition (the app restarted mid-card, the poller was not running), there is no baseline and the
 * spend reports `unmeasured`. That is the honest outcome, and t-792 is the reason it is stated
 * plainly rather than filled in with zeros.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface MeterBaseline {
  /** Which agent's usage the readings belong to — a delta across two different agents is noise. */
  agentId: string;
  tokens: number | null;
  usd: number | null;
  /** Epoch ms of the baseline, for wall_ms. */
  startedAt: number;
}

/**
 * Ryan H1 (security) — what this machine ACTUALLY accepted, recorded where a worker cannot edit it.
 *
 * The first version took the card's own `teamTask` marker as proof of acceptance, reasoning that
 * t-776 creates the card only in the accept branch. That reasoning is about the WRITER and ignores
 * every other writer: tasks.json is edited by agents through the ordinary ledger tool, so a
 * fabricated marker on any card makes this machine sign and send a `task_response` for a request
 * it never received. Authority has to come from the main-owned record of what the inbound gate
 * admitted — this file — not from a field anyone on the floor can type.
 *
 * The reserved ceiling is captured here too, because Ryan H4 needs it at settlement time and the
 * envelope that carried it is long gone by then.
 */
export interface AcceptedRequest {
  originTeam: string;
  /** The ceiling the requester reserved, for an unmeasured settlement that must not release it. */
  ceiling: { tokens: number; usd: number; wall_ms: number } | null;
  acceptedAt: number;
}

interface MeterState {
  version: 1;
  baselines: Record<string, MeterBaseline>;
  accepted: Record<string, AcceptedRequest>;
  responded: string[];
  /** Ryan H2: the response bytes, built ONCE. A retransmission must be the SAME answer. */
  pending: Record<string, unknown>;
}

const empty = (): MeterState => ({ version: 1, baselines: {}, accepted: {}, responded: [], pending: {} });

/**
 * Baselines and the already-answered set, in one small file.
 *
 * They live together because they are the same lifecycle: a correlation gets a baseline when work
 * starts and is retired when the answer goes out. Keeping them apart would let one be written and
 * the other lost, and the failure that produces — a response sent twice, or never — is exactly what
 * the responded set exists to prevent.
 */
export class RemoteTaskMeter {
  private state: MeterState;
  constructor(private readonly file: string) {
    this.state = this.load();
  }

  private load(): MeterState {
    try {
      if (!existsSync(this.file)) return empty();
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as MeterState;
      if (!parsed || parsed.version !== 1 || typeof parsed.baselines !== 'object') return empty();
      return { version: 1, baselines: parsed.baselines ?? {}, accepted: parsed.accepted ?? {},
        responded: Array.isArray(parsed.responded) ? parsed.responded : [], pending: parsed.pending ?? {} };
    } catch { return empty(); } // an unreadable meter loses measurements, never correctness
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp-${process.pid}`;
      writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(temp, this.file); // temp + rename: a crash leaves the old file or the new one
    } catch { /* a meter that cannot persist must not take the response path down with it */ }
  }

  /** First sighting of work starting. Deliberately idempotent: re-baselining a card already in
   *  flight would silently shorten its window and under-report the spend. */
  noteStarted(correlationId: string, baseline: MeterBaseline): void {
    if (this.state.baselines[correlationId]) return;
    this.state.baselines[correlationId] = baseline;
    this.save();
  }

  baseline(correlationId: string): MeterBaseline | null {
    return this.state.baselines[correlationId] ?? null;
  }

  /** Ryan H1: the inbound gate admitted this request. Written by main, never by the floor. */
  noteAccepted(correlationId: string, record: AcceptedRequest): void {
    if (this.state.accepted[correlationId]) return; // first acceptance is the authority
    this.state.accepted[correlationId] = record;
    this.save();
  }

  /** The record of acceptance, or null. Null means: we have no evidence we were ever asked. */
  accepted(correlationId: string): AcceptedRequest | null {
    return this.state.accepted[correlationId] ?? null;
  }

  /** Ryan H2: remember the exact answer, so a retransmission is the SAME answer and not a second,
   *  differently-measured one. */
  rememberPending(correlationId: string, payload: unknown): void {
    this.state.pending[correlationId] = payload;
    this.save();
  }

  pending(correlationId: string): unknown | null {
    return this.state.pending[correlationId] ?? null;
  }

  /** Exactly-once delivery, the same mark-on-success rule the Slack done-notifier uses. */
  hasResponded(correlationId: string): boolean {
    return this.state.responded.includes(correlationId);
  }

  noteResponded(correlationId: string): void {
    if (this.state.responded.includes(correlationId)) return;
    this.state.responded.push(correlationId);
    delete this.state.baselines[correlationId]; // the window is closed; keeping it invites a second one
    delete this.state.pending[correlationId];   // and the answer has landed; nothing left to resend
    this.save();
  }
}

/** Where the meter lives, beside the other teamlink stores. */
export const remoteTaskMeterPath = (statusRoot: string): string => join(statusRoot, 'remote-task-meter.json');
