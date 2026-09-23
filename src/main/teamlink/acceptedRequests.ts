/**
 * t-776 R3 — what this machine actually accepted, and whether it still owes a card for it.
 *
 * Two highs from Ryan's second pass, and both are consequences of my own H3 fix:
 *
 * H3a. Materializing on `duplicate` treated the MESSAGE ID as the authority. It is not. A signed
 * request that `authorize` REJECTED (remoteTaskIn off) comes back as an identical replay, the
 * pipeline calls it a duplicate, and the card branch materialized it and ACKed — a refusal turned
 * into work simply by being resent. Worse, an ALTERED payload under the same id, after an
 * accepted-but-write-failed delivery, materialized bytes this machine never accepted.
 *
 * So "duplicate" has to mean *duplicate of something THIS MACHINE ACCEPTED, with the SAME BYTES*.
 * That is what this store is: an acceptance record, keyed by correlation, carrying a digest of the
 * payload that was accepted. The id says which conversation; only the digest says which words.
 *
 * H3b. My bounce was supposed to make the sender retry. Ryan checked the real `TeamDeliveryStore`
 * on the sending side: a bounce there is TERMINAL. Heal the disk, restart the app — one send, zero
 * cards, no retry. So the recovery story I wrote did not exist, and "the retry is the retry
 * mechanism" was an assumption about someone else's code that I never verified.
 *
 * Recovery therefore lives HERE, on the receiver, where it does not depend on the sender's
 * behaviour at all: acceptance is recorded durably first, and a card that could not be written is
 * left as a debt this machine retries on its own beat, including after a restart. Once the
 * acceptance is durable the ACK is honest — it says "we have taken responsibility for this", which
 * is true even before the card lands, and it is no longer a receipt for something that has
 * vanished.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface AcceptedRequest {
  originTeam: string;
  /** Digest of the accepted payload. The id names the conversation; this names the words. */
  digest: string;
  /** The requester's reserved ceiling, kept for settlement long after the envelope is gone. */
  ceiling: { tokens: number; usd: number; wall_ms: number } | null;
  acceptedAt: number;
  /** False while this machine still owes a card for work it has already acknowledged. */
  materialized: boolean;
  /**
   * What the card is built from.
   *
   * Kept here rather than re-derived from the envelope, because the debt outlives the delivery:
   * after a restart there is no envelope to go back to, and the whole point of recording the debt
   * is that it can be paid without the sender's help.
   */
  facts: unknown;
}

/**
 * Stable digest of a payload.
 *
 * Keys are sorted so two structurally identical payloads digest the same regardless of key order —
 * otherwise a faithful retransmission that happened to serialize differently would read as altered
 * bytes and be refused forever.
 */
export function payloadDigest(payload: unknown, workflowId?: string): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]));
    }
    return value;
  };
  // R4 (Ryan H3a): the workflow is part of WHICH WORK this is, and it lives in provenance rather
  // than the payload — so a replay carrying the same payload under a different workflow digested
  // identically and slipped through as a faithful duplicate. The digest covers the identity, not
  // just the body.
  return createHash('sha256')
    .update(JSON.stringify({ workflow: workflowId ?? null, payload: canonical(payload) ?? null }))
    .digest('hex');
}

export type MaterializeAct =
  /** Create the card (first acceptance, or a debt we still owe). */
  | { act: 'materialize' }
  /** A faithful replay of work already carded. Ack it; do nothing. */
  | { act: 'already' }
  /** Not ours to act on. Never becomes a card. */
  | { act: 'refuse'; reason: string };

/**
 * The whole of H3a in one pure function, so the rule is readable and testable rather than spread
 * through a callback.
 */
/** The three identity checks, in one place so `accepted` and `duplicate` cannot drift apart. */
function sameWork(record: AcceptedRequest, digest: string, originTeam: string): MaterializeAct | null {
  if (record.originTeam !== originTeam) {
    return { act: 'refuse', reason: 'a request with this correlation was accepted from a different team' };
  }
  if (record.digest !== digest) {
    return { act: 'refuse', reason: 'the payload differs from the one that was accepted' };
  }
  return null;
}

export function materializationDecision(args: {
  outcome: string;
  record: AcceptedRequest | null;
  digest: string;
  originTeam: string;
  /**
   * R4 (Ryan H3b): did the PIPELINE accept this exact message, durably?
   *
   * The pipeline hands back the accepted frame on a duplicate, and that frame is the machine's
   * real record of acceptance — my journal beside it is an index, not the truth. Without this
   * fact, a journal write that failed after the pipeline had already accepted left the request
   * permanently stranded: the sender's bounce is terminal, and every later replay was refused as
   * "never accepted" because the only place we looked was the journal that failed.
   */
  pipelineAccepted: boolean;
  /**
   * R5 (Jim R4-2): the digest the PIPELINE recorded when it accepted this message id, if any.
   *
   * Needed because delivery dedupes on the id alone and never compares payloads, so a duplicate's
   * frame proves only "this id was accepted", not "these bytes were".
   */
  pipelineDigest?: string | null;
}): MaterializeAct {
  // R5 (Jim R4-1). This used to return `materialize` for `accepted` before looking at the record
  // at all, and that was not a shortcut — it was the hole. The real pipeline dedupes on
  // (origin, message_id), so a NEW message id under an EXISTING correlation is never a duplicate:
  // it arrives as `accepted`, walked straight past the identity checks, and the peer was ACKed for
  // work different from the one it sent.
  //
  // I had declared the mutant on this path equivalent. It was not. My reasoning was sound given my
  // test — which stubbed the pipeline into answering `duplicate` for a new message id, something
  // the real one never does. A stub that answers what the system never answers makes a path look
  // safe that the case does not take.
  if (args.outcome === 'accepted') {
    if (!args.record) return { act: 'materialize' };
    return sameWork(args.record, args.digest, args.originTeam)
      ?? (args.record.materialized ? { act: 'already' } : { act: 'materialize' });
  }
  if (args.outcome !== 'duplicate') return { act: 'refuse', reason: 'the request was not accepted' };

  // From here the pipeline is only telling us it has seen this message id before. That alone is
  // not acceptance, and it is not evidence about the bytes.
  if (!args.record) {
    // …unless the pipeline itself holds the acceptance, in which case our journal is what failed
    // and this replay is the chance to repair it.
    if (!args.pipelineAccepted) {
      return { act: 'refuse', reason: 'this request was never accepted by this machine; resending it does not change that' };
    }
    // R5 (Jim R4-2): the frame proves this ID was accepted. Only its digest proves these BYTES
    // were. Without that comparison the repair path materialized whatever arrived last.
    //
    // R6 (god): and a MISSING digest is not a passing one. A frame written by an earlier build
    // carries no digest, and `if (digest && digest !== ours)` let exactly those through — so an
    // upgrade left a window where a changed payload could still be repaired into a card. Same
    // family as everything else here: absent evidence was being read as favourable evidence.
    // An acceptance we cannot compare is an acceptance we cannot honour.
    if (args.pipelineDigest !== args.digest) {
      return { act: 'refuse', reason: args.pipelineDigest
        ? 'the payload differs from the one that was accepted'
        : 'this acceptance predates payload digests, so it cannot be verified; resend the request' };
    }
    return { act: 'materialize' };
  }
  return sameWork(args.record, args.digest, args.originTeam)
    ?? (args.record.materialized ? { act: 'already' } : { act: 'materialize' });
}

interface StoreState { version: 1; accepted: Record<string, AcceptedRequest> }
const empty = (): StoreState => ({ version: 1, accepted: {} });

/** Where it lives, beside the other teamlink stores. */
export const acceptedRequestsPath = (statusRoot: string): string => join(statusRoot, 'accepted-requests.json');

export class AcceptedRequestStore {
  private state: StoreState;
  constructor(private readonly file: string) { this.state = this.load(); }

  private load(): StoreState {
    try {
      if (!existsSync(this.file)) return empty();
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as StoreState;
      if (!parsed || parsed.version !== 1 || typeof parsed.accepted !== 'object') return empty();
      return { version: 1, accepted: parsed.accepted ?? {} };
    } catch {
      // Unreadable means we cannot prove anything was accepted, which is the fail-closed answer:
      // nothing materializes, rather than everything.
      return empty();
    }
  }

  /** Returns false when the record could not be made durable — the caller must NOT ack then. */
  private save(): boolean {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp-${process.pid}`;
      writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(temp, this.file);
      return true;
    } catch { return false; }
  }

  /** Record an acceptance. Idempotent: the FIRST acceptance is the authority on the bytes. */
  record(correlationId: string, entry: AcceptedRequest): boolean {
    if (this.state.accepted[correlationId]) return true;
    this.state.accepted[correlationId] = entry;
    if (this.save()) return true;
    delete this.state.accepted[correlationId]; // in-memory must not claim what disk did not keep
    return false;
  }

  get(correlationId: string): AcceptedRequest | null {
    return this.state.accepted[correlationId] ?? null;
  }

  markMaterialized(correlationId: string): void {
    const entry = this.state.accepted[correlationId];
    if (!entry || entry.materialized) return;
    entry.materialized = true;
    if (!this.save()) entry.materialized = false; // it stays a debt until disk agrees
  }

  /** The debts: accepted work with no card yet. This is the receiver-side recovery list. */
  owing(): Array<{ correlationId: string; entry: AcceptedRequest }> {
    return Object.entries(this.state.accepted)
      .filter(([, entry]) => !entry.materialized)
      .map(([correlationId, entry]) => ({ correlationId, entry }));
  }
}
