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
  /**
   * Ryan R2 (3): the card passed through a DIFFERENT assignee at some point in the window.
   *
   * Comparing the baseline agent to the assignee at the end is not enough — A→B→A ends where it
   * started, so the comparison passes while B's work happened inside the window and never appears
   * in A's counter. The result is a number that is measured, plausible, and short. Once the window
   * has drifted it can never become measurable again, so this is sticky.
   */
  drifted?: boolean;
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

  /**
   * R4 (Ryan b): did the stored history load cleanly?
   *
   * A corrupt or unreadable meter loads as EMPTY, and an empty `responded` list is
   * indistinguishable from "we have never answered anyone" — so after a corruption the machine
   * would cheerfully re-answer work it had already answered and been ACKed for. An empty history
   * is not evidence of nothing having happened; it is the absence of evidence. Fail closed.
   *
   * A file that does not exist yet is a genuine empty history, not a damaged one.
   */
  private loadedCleanly = true;
  healthy(): boolean { return this.loadedCleanly; }

  private load(): MeterState {
    try {
      // A file that does not exist yet is a genuine empty history, not damage.
      if (!existsSync(this.file)) return empty();
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as MeterState;

      // R4S-1 (Jim). My health flag was DEAD CODE: the pre-existing early return for a malformed
      // shape sat ABOVE it and returned empty() without ever setting it. So only a JSON.parse
      // THROW marked the history as unreadable, and `{}`, `{"version":2}`, `null`, or a partial
      // write that happens to close its braces all loaded as "healthy, and we have answered
      // nobody" — which re-answers work already ACKed.
      //
      // That is the same mistake one level in from the one this flag exists to fix: I separated
      // "corrupt" from "empty" and then let "malformed but parseable" quietly rejoin "empty".
      // A file that EXISTS and is not a valid v1 meter is damage, whatever shape the damage took.
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1
        || typeof parsed.baselines !== 'object' || parsed.baselines === null) {
        this.loadedCleanly = false;
        return empty();
      }
      return { version: 1, baselines: parsed.baselines ?? {}, accepted: parsed.accepted ?? {},
        responded: Array.isArray(parsed.responded) ? parsed.responded : [], pending: parsed.pending ?? {} };
    } catch { this.loadedCleanly = false; return empty(); } // an unreadable meter loses measurements, never correctness
  }

  /**
   * Ryan R2 (2): this used to swallow the failure and return void, so every caller believed it had
   * persisted. A meter that cannot persist still must not take the response path down — but it has
   * to SAY SO, because the difference between "saved" and "not saved" is the difference between a
   * response that can be honoured after a restart and one that vanishes with the process.
   */
  private save(): boolean {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp-${process.pid}`;
      writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(temp, this.file); // temp + rename: a crash leaves the old file or the new one
      return true;
    } catch { return false; }
  }

  /** First sighting of work starting. Deliberately idempotent: re-baselining a card already in
   *  flight would silently shorten its window and under-report the spend. */
  noteStarted(correlationId: string, baseline: MeterBaseline): boolean {
    if (this.state.baselines[correlationId]) return true;
    this.state.baselines[correlationId] = baseline;
    if (this.save()) return true;
    delete this.state.baselines[correlationId]; // memory must not claim what disk did not keep
    return false;
  }

  /** Ryan R2 (3): the card is being worked by someone other than the baseline agent. Sticky. */
  noteAssigneeDrift(correlationId: string): void {
    const baseline = this.state.baselines[correlationId];
    if (!baseline || baseline.drifted) return;
    baseline.drifted = true;
    if (!this.save()) baseline.drifted = false;
  }

  baseline(correlationId: string): MeterBaseline | null {
    return this.state.baselines[correlationId] ?? null;
  }



  /** Ryan H2: remember the exact answer, so a retransmission is the SAME answer and not a second,
   *  differently-measured one. */
  /**
   * Ryan R2 (2): what is remembered is the SIGNED ENVELOPE, not the payload.
   *
   * "Persisted and retransmitted verbatim" was not true of the envelope: each retry minted a new
   * message id, a new sequence and a new signature, so the peer received a different document
   * every time and nothing downstream could recognise them as one answer. And it returned void, so
   * a failed save was invisible — the response went out having never been stored, and the next
   * attempt rebuilt a DIFFERENT one.
   *
   * Returns false when the disk refused. Nothing may be sent on a false.
   */
  rememberPending(correlationId: string, envelope: unknown): boolean {
    const previous = this.state.pending[correlationId];
    this.state.pending[correlationId] = envelope;
    if (this.save()) return true;
    if (previous === undefined) delete this.state.pending[correlationId];
    else this.state.pending[correlationId] = previous;
    return false;
  }

  pending(correlationId: string): unknown | null {
    return this.state.pending[correlationId] ?? null;
  }

  /** Exactly-once delivery, the same mark-on-success rule the Slack done-notifier uses. */
  hasResponded(correlationId: string): boolean {
    return this.state.responded.includes(correlationId);
  }

  noteResponded(correlationId: string): boolean {
    if (this.state.responded.includes(correlationId)) return true;
    this.state.responded.push(correlationId);
    delete this.state.baselines[correlationId]; // the window is closed; keeping it invites a second one
    const keptPending = this.state.pending[correlationId];
    delete this.state.pending[correlationId];   // and the answer has landed; nothing left to resend
    if (this.save()) return true;
    // The disk refused, so this machine has NOT durably recorded the answer as delivered. Roll
    // back rather than pretend: the next tick resends the same stored bytes, which the peer can
    // recognise, instead of losing the pending answer to a save that never happened.
    this.state.responded = this.state.responded.filter((id) => id !== correlationId);
    if (keptPending !== undefined) this.state.pending[correlationId] = keptPending;
    return false;
  }
}

/** Where the meter lives, beside the other teamlink stores. */
export const remoteTaskMeterPath = (statusRoot: string): string => join(statusRoot, 'remote-task-meter.json');
