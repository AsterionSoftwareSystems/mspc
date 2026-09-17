/**
 * C2 durable delivery substrate. Pure filesystem/state logic: no sockets, Electron, timers, or
 * renderer imports. A later wiring card supplies connectivity and calls drainPeer; this module
 * owns the crash/restart contract before any transport is activated.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TeamEnvelope } from './envelope';

export const LIVE_RETRY_DELAYS_MS = [30_000, 5 * 60_000, 30 * 60_000] as const;

export type DeliveryStatus = 'queued' | 'sending' | 'acked' | 'bounced' | 'expired' | 'surfaced-failed';
export type InboxStage = 'persisted' | 'classified' | 'policy-checked' | 'accepted' | 'rejected';

export interface OutboxItem {
  envelope: TeamEnvelope;
  peerId: string;
  status: DeliveryStatus;
  waiting: 'ready' | 'offline' | 'live-retry';
  attempts: number;
  nextAttemptAt: number | null;
  lastError?: string;
}

export interface InboxItem { envelope: TeamEnvelope; stage: InboxStage }

interface DeliveryState {
  version: 1;
  nextSeq: number;
  stopped: boolean;
  outbox: OutboxItem[];
  inbox: InboxItem[];
  dedupe: string[];
}

export type SendResult = { kind: 'acked' } | { kind: 'bounced'; reason: string } | { kind: 'no-ack'; error?: string };

const EMPTY: DeliveryState = { version: 1, nextSeq: 1, stopped: false, outbox: [], inbox: [], dedupe: [] };
const TERMINAL = new Set<DeliveryStatus>(['acked', 'bounced', 'expired', 'surfaced-failed']);
const STAGE_ORDER: InboxStage[] = ['persisted', 'classified', 'policy-checked', 'accepted', 'rejected'];

function cloneEmpty(): DeliveryState { return { ...EMPTY, outbox: [], inbox: [], dedupe: [] }; }
function dedupeKey(envelope: TeamEnvelope): string { return `${envelope.origin_team}:${envelope.message_id}`; }

export class TeamDeliveryStore {
  private readonly dir: string;
  private readonly statePath: string;
  private state: DeliveryState;

  constructor(hiveRoot: string, private readonly now: () => number = Date.now) {
    this.dir = join(hiveRoot, 'team');
    this.statePath = join(this.dir, 'delivery-state.json');
    mkdirSync(this.dir, { recursive: true });
    const ignore = join(this.dir, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n!.gitignore\n', 'utf8');
    // A crash before the atomic rename can leave an incomplete writer temp behind. It is never a
    // valid recovery source, and must not poison every later successful save.
    for (const name of readdirSync(this.dir)) {
      if (name.startsWith('delivery-state.json.tmp-')) unlinkSync(join(this.dir, name));
    }
    this.state = this.read();
    // A process can die after persisting `sending` but before receiving/persisting the ack.
    // Restore it as the SAME queued envelope; receiver-side durable dedupe absorbs a resend.
    let repaired = false;
    for (const item of this.state.outbox) {
      if (item.status === 'sending') {
        item.status = 'queued'; item.waiting = 'live-retry'; item.nextAttemptAt = this.now(); repaired = true;
      }
    }
    if (repaired) this.save();
  }

  nextSequence(): number {
    const seq = this.state.nextSeq;
    this.state.nextSeq += 1;
    this.save(); // allocation is durable BEFORE an envelope can use the sequence
    return seq;
  }

  enqueue(envelope: TeamEnvelope): void {
    if (this.state.outbox.some((item) => item.envelope.message_id === envelope.message_id && item.envelope.origin_team === envelope.origin_team)) return;
    if (envelope.seq >= this.state.nextSeq) throw new Error('outbox sequence was not durably allocated');
    if (this.state.outbox.some((item) => item.envelope.origin_team === envelope.origin_team && item.envelope.seq === envelope.seq)) throw new Error('outbox sequence already used');
    this.state.outbox.push({ envelope, peerId: envelope.destination_team, status: 'queued', waiting: 'ready', attempts: 0, nextAttemptAt: null });
    this.save(); // write-before-send
  }

  /** Persist authenticated bytes + dedupe key in ONE atomic state transition. */
  receive(envelope: TeamEnvelope): { duplicate: boolean; item: InboxItem } {
    const key = dedupeKey(envelope);
    const existing = this.state.inbox.find((item) => dedupeKey(item.envelope) === key);
    if (this.state.dedupe.includes(key) || existing) return { duplicate: true, item: existing ?? { envelope, stage: 'accepted' } };
    const item: InboxItem = { envelope, stage: 'persisted' };
    this.state.dedupe.push(key);
    this.state.inbox.push(item);
    this.save();
    return { duplicate: false, item };
  }

  advanceInbox(originTeam: string, messageId: string, stage: InboxStage): void {
    const item = this.state.inbox.find((entry) => entry.envelope.origin_team === originTeam && entry.envelope.message_id === messageId);
    if (!item) throw new Error('inbox item not found');
    if ((item.stage === 'accepted' || item.stage === 'rejected') && stage !== item.stage) throw new Error('inbox terminal stage cannot change');
    if (STAGE_ORDER.indexOf(stage) < STAGE_ORDER.indexOf(item.stage)) throw new Error('inbox stage cannot move backwards');
    item.stage = stage;
    this.save();
  }

  pendingInbox(): InboxItem[] {
    return this.state.inbox.filter((item) => item.stage !== 'accepted' && item.stage !== 'rejected').map((item) => structuredClone(item));
  }

  setStopped(stopped: boolean): void { this.state.stopped = stopped; this.save(); }
  isStopped(): boolean { return this.state.stopped; }

  /** Policy-undeliverable only. Offline and missing-ack states must never call this. */
  expire(originTeam: string, messageId: string, reason: string): void {
    const item = this.state.outbox.find((entry) => entry.envelope.origin_team === originTeam && entry.envelope.message_id === messageId);
    if (!item) throw new Error('outbox item not found');
    if (item.status === 'acked') throw new Error('acked delivery cannot expire');
    item.status = 'expired'; item.nextAttemptAt = null; item.lastError = reason;
    this.save();
  }

  /** Drain strictly by sender sequence. One unacked head blocks later items for that peer. */
  async drainPeer(peerId: string, online: boolean, send: (envelope: TeamEnvelope) => Promise<SendResult>): Promise<void> {
    if (this.state.stopped) return;
    // Another drain owns this peer's FIFO head. Returning for the whole peer also prevents a
    // reentrant drain from skipping that head and sending a queued tail item out of order.
    if (this.state.outbox.some((item) => item.peerId === peerId && item.status === 'sending')) return;
    const queue = this.state.outbox
      // `sending` means another drain currently owns this head. Restart repair above converts only
      // crash-orphaned sends back to queued, so admitting sending here would duplicate an in-flight
      // transmission and burn the retry ladder twice.
      .filter((item) => item.peerId === peerId && item.status !== 'sending' && !TERMINAL.has(item.status))
      .sort((a, b) => a.envelope.seq - b.envelope.seq);
    for (const item of queue) {
      if (!online) {
        item.status = 'queued'; item.waiting = 'offline'; item.nextAttemptAt = null; this.save();
        return; // offline hold is indefinite and FIFO blocks the tail
      }
      if (item.nextAttemptAt !== null && item.nextAttemptAt > this.now()) return;
      item.status = 'sending'; item.waiting = 'ready'; item.attempts += 1; this.save();
      let result: SendResult;
      try { result = await send(structuredClone(item.envelope)); }
      catch (error) { result = { kind: 'no-ack', error: error instanceof Error ? error.message : String(error) }; }
      if (result.kind === 'acked') {
        item.status = 'acked'; item.nextAttemptAt = null; delete item.lastError; this.save();
        continue;
      }
      if (result.kind === 'bounced') {
        item.status = 'bounced'; item.nextAttemptAt = null; item.lastError = result.reason; this.save();
        continue;
      }
      item.lastError = result.error ?? 'ack not received';
      // Initial send + three scheduled retries. The fourth missed ack surfaces failure.
      if (item.attempts > LIVE_RETRY_DELAYS_MS.length) {
        item.status = 'surfaced-failed'; item.waiting = 'live-retry'; item.nextAttemptAt = null; this.save();
      } else {
        item.status = 'queued'; item.waiting = 'live-retry';
        item.nextAttemptAt = this.now() + LIVE_RETRY_DELAYS_MS[item.attempts - 1]; this.save();
      }
      return; // never overtake an unacked FIFO head
    }
  }

  snapshot(): { stopped: boolean; nextSeq: number; outbox: OutboxItem[]; inbox: InboxItem[]; dedupe: string[] } {
    return structuredClone(this.state);
  }

  private read(): DeliveryState {
    if (!existsSync(this.statePath)) return cloneEmpty();
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as DeliveryState;
      if (parsed?.version !== 1 || !Number.isSafeInteger(parsed.nextSeq) || !Array.isArray(parsed.outbox) || !Array.isArray(parsed.inbox) || !Array.isArray(parsed.dedupe)) throw new Error('malformed delivery state');
      return parsed;
    } catch {
      const aside = `${this.statePath}.corrupt-${this.now()}`;
      renameSync(this.statePath, aside);
      return cloneEmpty();
    }
  }

  private save(): void {
    const tmp = `${this.statePath}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    renameSync(tmp, this.statePath);
    // A successful atomic swap leaves no temp siblings; useful invariant for tests/diagnostics.
    if (readdirSync(this.dir).some((name) => name.startsWith('delivery-state.json.tmp-'))) throw new Error('delivery state temp file remained after atomic save');
  }
}
