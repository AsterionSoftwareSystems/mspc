/**
 * Lifetime cost, recovered from `cost-ledger.jsonl`.
 *
 * WHY THIS EXISTS
 * ───────────────
 * `AgentUsageSample.usd` is a CUMULATIVE-SINCE-PROCESS-START counter, not a
 * lifetime one. `TelemetryCollector` accumulates into in-memory maps
 * (`sessions` / `agentSessions`), so an app restart rebuilds them empty and the
 * counter restarts at ~0 under the SAME `session_id` (the agent resumes; only
 * our accumulator forgot). Every consumer that reads the LAST value therefore
 * understates spend for any agent that has been through a restart.
 *
 * Measured on a live ledger with dozens of such resets, the last value hid
 * 59% of real spend. The shortfall scales with how often the app is restarted,
 * so a long-running floor is affected worse than a fresh one.
 *
 * THE RECOVERY
 * ────────────
 * The ledger keeps every line, so the pre-reset peaks are still on disk. Within
 * one (agent, session) the counter only ever climbs, so a DECREASE is the reset
 * signature and nothing else. Lifetime is then:
 *
 *     sum(peak of each closed segment) + peak of the open segment
 *
 * Any decrease counts, with only a float-noise epsilon. A dollar threshold was
 * considered and rejected: real restarts routinely drop from well under a
 * dollar straight to zero, so any threshold big enough to be worth having
 * silently misses them. A cumulative counter has no legitimate reason to go
 * down, so the magic number bought nothing and cost coverage.
 *
 * COST / SHAPE
 * ────────────
 * The ledger is append-only and grows without bound, so on an established
 * floor a full fold takes long enough that it must NOT land on the Electron
 * main thread. Folding is therefore async and INCREMENTAL: each pass reads only
 * the bytes appended since the last one and keeps the running segment state.
 * Steady-state cost per pass is a few hundred bytes regardless of ledger size.
 *
 * ROTATION (t-530)
 * ───────────────
 * The ledger rolls into numbered archives that are never pruned
 * (jsonlRotate.ts). The fold reads `.1` … `.n` oldest first, then the active
 * file, with ONE running segment state, so a reset that spans a rotation is
 * still seen and lifetime spend is the fold of every row ever written. A
 * rotation keeps the inode of the file being read, which is how the fold tells
 * it apart from a truncation or a replaced file (those start clean).
 *
 * Read-only: this module never writes to the ledger.
 */

import { createReadStream, statSync } from 'fs';
import { jsonlArchiveNumbers, jsonlArchivePath } from './jsonlRotate';

/** Per (agent, session) fold state: closed segments plus the open one. */
interface Segment {
  /** Sum of the peaks of every segment already closed by a reset. */
  committed: number;
  /** High-water mark of the segment currently open. */
  peak: number;
}

/** Float noise guard. Real resets drop by cents at minimum, so anything below
 *  this is arithmetic dust rather than a restart. */
const EPS = 1e-9;

/** Cap per pass so a cold start cannot stall behind one enormous read. The
 *  fold simply resumes on the next call. */
const MAX_BYTES_PER_PASS = 8 * 1024 * 1024;

export class CostLedgerTotals {
  /** Bytes already folded of the file being read (an archive or the active file). */
  private offset = 0;
  /** t-530c: the archive numbers already folded to their end, in the order read. */
  private folded: number[] = [];
  /** Inode of the file `offset` points into; null before its first byte. */
  private ino: number | null = null;
  /** Trailing partial line, kept as BYTES so a multi-byte character split
   *  across a read boundary is never decoded in half. */
  private tail: Buffer = Buffer.alloc(0);
  /** `agentId \t sessionId` → fold state. */
  private readonly seg = new Map<string, Segment>();
  /** agentId → lifetime usd. Recomputed after each pass. */
  private totals = new Map<string, number>();
  /** One pass at a time; a timer must never stack folds on itself. */
  private folding = false;
  /** True once a full pass has completed, so callers can tell "no spend" from
   *  "not read yet" instead of reporting a confident $0. */
  private warm = false;
  /** True when the last pass ended at the end of the ACTIVE file. `warm` stays
   *  true through a later catch-up (the totals only grow), so refreshFully
   *  cannot use it to know it is done. */
  private caughtUp = false;

  /** Lifetime usd for one agent, or null when the ledger has not been folded
   *  yet. Null rather than 0 so a caller never publishes a cold zero as fact. */
  usdFor(agentId: string): number | null {
    if (!this.warm) return null;
    return this.totals.get(agentId) ?? 0;
  }

  /** Every agent's lifetime usd. Empty until the first pass completes. */
  all(): Map<string, number> {
    return new Map(this.totals);
  }

  /** Has at least one full pass completed? */
  get ready(): boolean {
    return this.warm;
  }

  /** True lifetime spend across every agent in the ledger. */
  floorTotal(): number {
    let t = 0;
    for (const v of this.totals.values()) t += v;
    return t;
  }

  /**
   * Fold whatever has been appended since the last pass. Returns immediately;
   * the work happens off the caller's stack. Safe to call from a timer and
   * never throws (a ledger we cannot read just leaves the last good totals in
   * place, same contract as the other best-effort writers here).
   */
  refresh(ledgerPath: string): Promise<void> {
    if (this.folding) return Promise.resolve();
    this.folding = true;
    return this.fold(ledgerPath)
      .catch(() => { /* keep last good totals */ })
      .finally(() => { this.folding = false; });
  }

  /** Fold repeatedly until caught up to EOF. Convenience for callers that want
   *  the number now rather than over the next few timer ticks. */
  async refreshFully(ledgerPath: string): Promise<void> {
    for (let i = 0; i < 4096; i++) {
      await this.refresh(ledgerPath);
      if (this.caughtUp) return;
    }
  }

  private async fold(ledgerPath: string): Promise<void> {
    // t-530c: follow the archive numbers that EXIST, ascending. A gap left by an
    // archive deleted by hand is skipped; rotation never refills it.
    const numbers = jsonlArchiveNumbers(ledgerPath);
    const present = new Set(numbers);
    // Start clean when an archive we folded is gone (deleted by hand), or when one
    // OLDER than what we already read appears (t-530e: restored by hand), so the
    // lifetime total never skips it.
    const lastFolded = this.folded.length ? this.folded[this.folded.length - 1] : 0;
    const foldedSet = new Set(this.folded);
    if (this.folded.some((n) => !present.has(n)) || numbers.some((n) => n < lastFolded && !foldedSet.has(n))) this.reset();
    const doneThrough = this.folded.length ? this.folded[this.folded.length - 1] : 0;
    const nextArchive = numbers.find((n) => n > doneThrough);
    const file = nextArchive !== undefined ? jsonlArchivePath(ledgerPath, nextArchive) : ledgerPath;

    let size: number;
    let ino: number;
    try { ({ size, ino } = statSync(file)); } catch { return; }

    // Truncated, or replaced by another file, underneath us: the offset no
    // longer points into what we were reading, so every segment we hold is
    // suspect. Start clean, from the oldest archive. A rotation is NOT this
    // case: the file we were reading became the next archive with the same
    // inode, and the fold continues it at the same offset.
    if (size < this.offset || (this.ino !== null && ino !== this.ino)) {
      this.reset();
      return this.fold(ledgerPath);
    }
    if (size === this.offset) {
      if (file !== ledgerPath) { this.nextFile(nextArchive as number); return this.fold(ledgerPath); }
      this.caughtUp = true;
      this.warm = true;
      return;
    }

    const end = Math.min(size, this.offset + MAX_BYTES_PER_PASS) - 1;
    const from = this.offset;
    this.ino = ino;

    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(file, { start: from, end });
      stream.on('data', (chunk: string | Buffer) => {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        this.consume(buf);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve());
    });

    this.offset = end + 1;
    this.recompute();
    // A capped pass is still behind; the next one resumes here.
    if (this.offset < size) { this.caughtUp = false; return; }
    // An archive read to its end: go on to the next file in the chain.
    if (file !== ledgerPath) { this.nextFile(nextArchive as number); return this.fold(ledgerPath); }
    // Only "warm" once we have caught up to the end of the ACTIVE file.
    this.caughtUp = true;
    this.warm = true;
  }

  /** The archive being read is finished. A partial line left at its end was
   *  torn by a crash and nothing will ever complete it, so it is dropped rather
   *  than glued onto the first row of the next file. */
  private nextFile(n: number): void {
    this.tail = Buffer.alloc(0);
    this.folded.push(n);
    this.offset = 0;
    this.ino = null;
  }

  /** Fold one buffer, holding back any incomplete trailing line. */
  private consume(chunk: Buffer): void {
    const buf = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk;
    const cut = buf.lastIndexOf(0x0a); // '\n'
    if (cut === -1) { this.tail = buf; return; }
    this.tail = buf.subarray(cut + 1);
    for (const line of buf.subarray(0, cut).toString('utf8').split('\n')) {
      if (line) this.foldLine(line);
    }
  }

  private foldLine(line: string): void {
    let row: { agent_id?: string; session_id?: string; usd?: number };
    try { row = JSON.parse(line); } catch { return; } // half-written tail line
    if (!row || typeof row.agent_id !== 'string') return;
    const usd = typeof row.usd === 'number' && Number.isFinite(row.usd) ? row.usd : 0;

    const key = `${row.agent_id}\t${row.session_id ?? ''}`;
    let s = this.seg.get(key);
    if (!s) { s = { committed: 0, peak: 0 }; this.seg.set(key, s); }

    if (usd < s.peak - EPS) {
      // Counter went backwards: the previous segment ended at its peak.
      s.committed += s.peak;
      s.peak = usd;
    } else if (usd > s.peak) {
      s.peak = usd;
    }
  }

  private recompute(): void {
    const next = new Map<string, number>();
    for (const [key, s] of this.seg) {
      const agentId = key.slice(0, key.indexOf('\t'));
      next.set(agentId, (next.get(agentId) ?? 0) + s.committed + s.peak);
    }
    this.totals = next;
  }

  private reset(): void {
    this.offset = 0;
    this.folded = [];
    this.ino = null;
    this.caughtUp = false;
    this.tail = Buffer.alloc(0);
    this.seg.clear();
    this.totals = new Map();
    this.warm = false;
  }
}

/**
 * One-shot fold of a ledger already in memory. Used by tests and by any caller
 * that wants the number without holding an incremental reader.
 */
export function lifetimeUsdFromLedger(text: string): Map<string, number> {
  const t = new CostLedgerTotals();
  // Reuse the exact same fold path so the two can never disagree.
  (t as unknown as { consume(b: Buffer): void }).consume(Buffer.from(text.endsWith('\n') ? text : `${text}\n`));
  (t as unknown as { recompute(): void }).recompute();
  return t.all();
}
