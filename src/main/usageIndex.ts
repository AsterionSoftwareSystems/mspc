/**
 * t-753: the transcript usage index. Token totals per Claude Code transcript file, kept warm without
 * ever making the main thread wait for a big parse.
 *
 * Why (t-748, t-752): the startup freeze was a synchronous parse of ~/.claude/projects on the main
 * thread (`telemetry:snapshot`). t-752 made it once per file instead of once per session (209 s -> 41 s),
 * but 41 s of synchronous work is still a freeze. This module removes the rest:
 *
 *  F2  Bounded work per call. `read()` parses at most `syncBudgetBytes` (512 KiB, a few ms) itself; whatever
 *      is left is queued, and a background pump parses it in `sliceBytes` slices (256 KiB, ~10 ms), yielding
 *      to the event loop between slices (a pause about as long as the slice, so at most ~50 % duty). Until a
 *      file is fully parsed its entry holds the totals of the complete lines parsed so far (a consistent
 *      prefix) and `read()` reports `pending: true`; when the queue drains, `onSettled` fires once.
 *  F3  Persistence. Entries are saved to `cachePath` (debounced, atomic tmp + rename) with a fingerprint of
 *      each file's head and of the last bytes it parsed. On the next start a file whose size and mtime are
 *      unchanged is used as is (no read at all); one that changed is validated against its fingerprint and
 *      only its appended tail is parsed; one that shrank or fails the check is parsed from scratch. A cache
 *      written by another app version or another price table is ignored.
 *  F5  The entry cap is an LRU by read call and is never allowed to evict what the current call touched, so
 *      a directory with more files than the cap cannot thrash (the old cap of 2048 insertion-ordered
 *      entries dropped half the cache, and re-parsed it, every beat once one directory outgrew it).
 *
 * Totals are exactly the old ones (test/fixtures/t752-transcript-before.ts is the oracle): the same
 * per-record rule, the same per-file arithmetic order, buckets per string sessionId next to a per-file
 * running total. Plain Node, no electron import; the clock, timers and paths are injectable.
 */

import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { estimateCostUsd, normalizeModel } from './pricing';

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  /** The most-recently-seen model id (normalized), or undefined if no priced record was found. */
  model?: string;
}

export function zeroUsage(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0 };
}

export const SYNC_BUDGET_BYTES = 512 * 1024;
export const SLICE_BYTES = 256 * 1024;
export const YIELD_MS = 2;
export const MAX_ENTRIES = 8192;
export const SAVE_DELAY_MS = 30_000;
/** Bytes fingerprinted at each end of a parsed range. */
const FINGERPRINT_BYTES = 4096;
/** What a fingerprint check costs in sync-budget terms (two small reads). */
const VALIDATE_COST = 2 * FINGERPRINT_BYTES;
const CACHE_FORMAT = 1;
/** A cached file nobody has read for this long is not carried forward (the cache must not grow with every project ever opened). */
export const USED_TTL_MS = 30 * 24 * 3600 * 1000;

interface Fingerprint {
  /** Offset the fingerprint was taken at (bytes parsed at that time). */
  at: number;
  head: string;
  tail: string;
}

interface FileEntry {
  full: string;
  /** Size and mtime the current pass targets. */
  size: number;
  mtimeMs: number;
  /** Bytes parsed so far — always ends on a newline boundary, so a torn trailing line is re-read once the writer completes it. */
  offset: number;
  /** The pass for (size, mtimeMs) has finished (a torn tail counts: it is the same as the old "size+mtime unchanged = cache hit"). */
  done: boolean;
  /** False for an entry loaded from disk until it has been checked against its fingerprint (only needed when the file changed). */
  validated: boolean;
  fp: Fingerprint | null;
  /** Every priced record in the file, in file order: what an unfiltered read sums. */
  all: UsageTotals;
  /** The same records split by their own string `sessionId`; each bucket adds ITS records in file order. A record with no
   *  (or a non-string) sessionId is in `all` only, as the old filter never matched it. */
  bySession: Map<string, UsageTotals>;
  /** Read-call sequence number that last touched this entry (LRU). */
  seen: number;
  /** Wall-clock ms of the last read that touched it (persisted; drives the TTL). */
  usedAt: number;
  queued: boolean;
}

export interface UsageIndexOptions {
  syncBudgetBytes?: number;
  sliceBytes?: number;
  /** Floor of the pause between background slices; the pause is at least as long as the slice took. */
  yieldMs?: number;
  maxEntries?: number;
  /** Where the persistent cache lives; unset = memory only. */
  cachePath?: string;
  /** Part of the cache's identity: a cache written by another version is ignored. */
  appVersion?: string;
  saveDelayMs?: number;
  /** Called once each time the background queue drains. */
  onSettled?: () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

function defaultSetTimer(fn: () => void, ms: number): unknown {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return t;
}

/** The price table's identity, so a cache of costs computed under other prices is never reused. */
function pricingFingerprint(): string {
  const probe = { inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6 };
  return ['claude-opus-4-8', 'claude-sonnet-5', 'claude-haiku-4-5', 'unpriced-model-x'].map((m) => estimateCostUsd(m, probe)).join(',');
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function addRecord(acc: UsageTotals, model: string | undefined, rIn: number, rOut: number, rCacheWrite: number, rCacheRead: number, cost: number): void {
  if (model) acc.model = model;
  acc.inputTokens += rIn;
  acc.outputTokens += rOut;
  acc.cacheWriteTokens += rCacheWrite;
  acc.cacheReadTokens += rCacheRead;
  acc.estimatedCostUsd += cost;
}

/** Parse complete JSONL lines into `entry` (the per-record rule shared with the old implementation). */
function parseUsageLines(text: string, entry: Pick<FileEntry, 'all' | 'bySession'>): void {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rec: {
      type?: unknown;
      sessionId?: unknown;
      message?: { model?: unknown; usage?: Record<string, unknown> };
    };
    try {
      rec = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (rec.type !== 'assistant') continue;
    const u = rec.message?.usage;
    if (!u) continue;
    const model = typeof rec.message?.model === 'string' ? normalizeModel(rec.message.model) : undefined;
    const rIn = num(u.input_tokens);
    const rOut = num(u.output_tokens);
    const rCacheWrite = num(u.cache_creation_input_tokens);
    const rCacheRead = num(u.cache_read_input_tokens);
    // Price THIS record by its own model, then accumulate — so a mixed-model agent (rare) is costed correctly.
    const cost = estimateCostUsd(model, {
      inputTokens: rIn,
      outputTokens: rOut,
      cacheReadTokens: rCacheRead,
      cacheWriteTokens: rCacheWrite
    });
    addRecord(entry.all, model, rIn, rOut, rCacheWrite, rCacheRead, cost);
    if (typeof rec.sessionId === 'string') {
      let bucket = entry.bySession.get(rec.sessionId);
      if (!bucket) { bucket = zeroUsage(); entry.bySession.set(rec.sessionId, bucket); }
      addRecord(bucket, model, rIn, rOut, rCacheWrite, rCacheRead, cost);
    }
  }
}

const sha1 = (b: Buffer): string => createHash('sha1').update(b).digest('hex');

function readRange(fd: number, start: number, len: number): Buffer | null {
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, start + got);
    if (n <= 0) return null;
    got += n;
  }
  return buf;
}

/** Fingerprint of a parsed range [0, at): the first and the last FINGERPRINT_BYTES of it. Null if unreadable. */
function fingerprintAt(fd: number, at: number): Fingerprint | null {
  if (at <= 0) return null;
  const n = Math.min(FINGERPRINT_BYTES, at);
  const head = readRange(fd, 0, n);
  const tail = readRange(fd, at - n, n);
  return head && tail ? { at, head: sha1(head), tail: sha1(tail) } : null;
}

export class UsageIndex {
  private readonly entries = new Map<string, FileEntry>();
  private readonly queue: string[] = [];
  private readonly syncBudgetBytes: number;
  private readonly sliceBytes: number;
  private readonly yieldMs: number;
  private readonly maxEntries: number;
  private readonly cachePath?: string;
  private readonly appVersion: string;
  private readonly saveDelayMs: number;
  private readonly onSettled?: () => void;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;
  private seq = 0;
  private wall = 0;
  private pumpTimer: unknown = null;
  private saveTimer: unknown = null;
  private dirty = false;
  private saving: Promise<void> | null = null;
  private pricing: string | null = null;

  constructor(opts: UsageIndexOptions = {}) {
    this.syncBudgetBytes = opts.syncBudgetBytes ?? SYNC_BUDGET_BYTES;
    this.sliceBytes = opts.sliceBytes ?? SLICE_BYTES;
    this.yieldMs = opts.yieldMs ?? YIELD_MS;
    this.maxEntries = opts.maxEntries ?? MAX_ENTRIES;
    this.cachePath = opts.cachePath;
    this.appVersion = opts.appVersion ?? '';
    this.saveDelayMs = opts.saveDelayMs ?? SAVE_DELAY_MS;
    this.onSettled = opts.onSettled;
    this.now = opts.now ?? (() => performance.now());
    this.setTimer = opts.setTimer ?? defaultSetTimer;
    this.clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
    if (this.cachePath) this.load();
  }

  // ── reading ────────────────────────────────────────────────────────────────────────────────────

  /** Sum the totals of `files` (names in `dir`), optionally of one session. Parses at most syncBudgetBytes itself;
   *  `pending` says some file's totals are not final yet (they cover a consistent prefix of it). */
  read(dir: string, files: readonly string[], sessionId?: string): { totals: UsageTotals; pending: boolean } {
    this.seq++;
    this.wall = Date.now();
    const budget = { left: this.syncBudgetBytes };
    const usage = zeroUsage();
    let lastModel: string | undefined;
    let pending = false;
    for (const file of files) {
      const entry = this.settle(path.join(dir, file), budget);
      if (!entry) continue;
      if (!entry.done) pending = true;
      const totals = sessionId ? entry.bySession.get(sessionId) : entry.all;
      if (!totals) continue;
      usage.inputTokens += totals.inputTokens;
      usage.outputTokens += totals.outputTokens;
      usage.cacheWriteTokens += totals.cacheWriteTokens;
      usage.cacheReadTokens += totals.cacheReadTokens;
      usage.estimatedCostUsd += totals.estimatedCostUsd;
      if (totals.model) lastModel = totals.model;
    }
    if (lastModel) usage.model = lastModel;
    this.evict();
    return { totals: usage, pending };
  }

  /** Nothing queued and nothing in flight. */
  idle(): boolean {
    return this.queue.length === 0 && this.pumpTimer === null;
  }

  size(): number {
    return this.entries.size;
  }

  private settle(full: string, budget: { left: number }): FileEntry | null {
    let st: { size: number; mtimeMs: number };
    try { st = statSync(full); } catch { this.entries.delete(full); return null; }
    let entry = this.entries.get(full);
    if (entry) {
      entry.seen = this.seq;
      entry.usedAt = this.wall;
      if (entry.done && entry.size === st.size && entry.mtimeMs === st.mtimeMs) return entry;
    } else {
      entry = this.blank(full);
      entry.seen = this.seq;
      entry.usedAt = this.wall;
      this.entries.set(full, entry);
    }
    this.advance(entry, st, budget);
    if (!entry.done) this.enqueue(entry);
    return entry;
  }

  private blank(full: string): FileEntry {
    return { full, size: 0, mtimeMs: 0, offset: 0, done: false, validated: true, fp: null, all: zeroUsage(), bySession: new Map(), seen: 0, usedAt: 0, queued: false };
  }

  private reset(entry: FileEntry): void {
    entry.offset = 0;
    entry.fp = null;
    entry.all = zeroUsage();
    entry.bySession = new Map();
    entry.validated = true;
  }

  /** Move `entry` toward (st.size, st.mtimeMs), parsing at most `budget.left` bytes. Sets `done` when it got there. */
  private advance(entry: FileEntry, st: { size: number; mtimeMs: number }, budget: { left: number }): void {
    if (st.size < entry.offset) this.reset(entry); // rewritten smaller: from scratch
    entry.size = st.size;
    entry.mtimeMs = st.mtimeMs;
    entry.done = false;
    if (budget.left <= 0) return; // out of budget: the pump takes it, without an open() per leftover file
    let fd: number;
    try { fd = openSync(entry.full, 'r'); } catch { return; } // unreadable right now: keep what we have, retry next call
    try {
      if (!entry.validated) {
        // A cache loaded from disk: the file changed since (size/mtime differ), so before extending `offset` prove the bytes it
        // covers are still the ones fingerprinted. Without the budget for the check now, leave it to the pump.
        if (budget.left < VALIDATE_COST) return;
        budget.left -= VALIDATE_COST;
        const fp = entry.fp;
        const now = fp && fp.at === entry.offset ? fingerprintAt(fd, entry.offset) : null;
        if (fp && now && now.head === fp.head && now.tail === fp.tail) entry.validated = true;
        else this.reset(entry);
      }
      this.parse(entry, fd, budget);
    } catch {
      // Unreadable right now — keep what we have; totals refresh on the next call.
    } finally { closeSync(fd); }
  }

  private parse(entry: FileEntry, fd: number, budget: { left: number }): void {
    const startOffset = entry.offset;
    for (;;) {
      const remaining = entry.size - entry.offset;
      if (remaining <= 0) { entry.done = true; break; }
      if (budget.left <= 0) break;
      let len = Math.min(remaining, this.sliceBytes);
      let buf = Buffer.allocUnsafe(len);
      let n = readSync(fd, buf, 0, len, entry.offset);
      if (n <= 0) { entry.done = true; break; } // the file shrank under us; the next stat notices
      let nl = buf.lastIndexOf(10, n - 1);
      while (nl < 0 && entry.offset + n < entry.size) {
        // One line longer than the window: widen it until a newline or the target size.
        len = Math.min(entry.size - entry.offset, len * 2);
        buf = Buffer.allocUnsafe(len);
        n = readSync(fd, buf, 0, len, entry.offset);
        if (n <= 0) break;
        nl = buf.lastIndexOf(10, n - 1);
      }
      budget.left -= Math.max(n, 0);
      if (nl < 0) { entry.done = true; break; } // no newline in what is left: a torn tail, counted once its writer finishes it
      // A newline byte is never inside a multi-byte UTF-8 sequence, so splitting here decodes exactly what a whole-file decode would.
      parseUsageLines(buf.toString('utf8', 0, nl + 1), entry);
      entry.offset += nl + 1;
    }
    if (entry.offset !== startOffset) {
      this.dirty = true;
      if (this.cachePath) entry.fp = fingerprintAt(fd, entry.offset);
      this.scheduleSave();
    }
  }

  private evict(): void {
    if (this.entries.size <= this.maxEntries) return;
    // Oldest read first; never an entry the current call touched (a directory larger than the cap must not thrash).
    const victims = [...this.entries.values()].filter((e) => e.seen < this.seq).sort((a, b) => a.seen - b.seen);
    for (const e of victims) {
      if (this.entries.size <= this.maxEntries) break;
      this.entries.delete(e.full);
      e.queued = false;
    }
    if (victims.length) this.dirty = true;
  }

  // ── background pump ────────────────────────────────────────────────────────────────────────────

  private enqueue(entry: FileEntry): void {
    if (!entry.queued) { entry.queued = true; this.queue.push(entry.full); }
    this.armPump(0);
  }

  private armPump(ms: number): void {
    if (this.pumpTimer !== null) return;
    this.pumpTimer = this.setTimer(() => { this.pumpTimer = null; this.pumpOnce(); }, ms);
  }

  /** One slice: at most `sliceBytes` of parsing, then hand the thread back before the next. */
  private pumpOnce(): void {
    const started = this.now();
    const key = this.queue[0];
    if (key === undefined) { this.settled(); return; } // a later read already finished the work
    const entry = this.entries.get(key);
    if (!entry || !entry.queued) {
      this.queue.shift();
    } else {
      let st: { size: number; mtimeMs: number } | null = null;
      try { st = statSync(entry.full); } catch { /* vanished */ }
      if (!st) {
        this.entries.delete(key);
        this.queue.shift();
      } else {
        if (!(entry.done && entry.size === st.size && entry.mtimeMs === st.mtimeMs)) this.advance(entry, st, { left: this.sliceBytes });
        if (entry.done) { entry.queued = false; this.queue.shift(); }
      }
    }
    if (this.queue.length > 0) {
      this.armPump(Math.max(this.yieldMs, this.now() - started));
    } else {
      this.settled();
    }
  }

  private settled(): void {
    try { this.onSettled?.(); } catch { /* a listener must never stop the index */ }
    this.scheduleSave();
  }

  // ── persistence ────────────────────────────────────────────────────────────────────────────────

  private load(): void {
    try {
      const doc = JSON.parse(readFileSync(this.cachePath as string, 'utf8')) as {
        v?: unknown; app?: unknown; pricing?: unknown; files?: Record<string, unknown>;
      };
      if (doc.v !== CACHE_FORMAT || doc.app !== this.appVersion || doc.pricing !== this.pricingId()) return;
      const files = doc.files && typeof doc.files === 'object' ? doc.files : {};
      for (const [full, raw] of Object.entries(files)) {
        const e = this.revive(full, raw);
        if (e) this.entries.set(full, e);
      }
    } catch { /* no cache, or one we cannot read: start cold */ }
  }

  private pricingId(): string {
    return (this.pricing ??= pricingFingerprint());
  }

  private revive(full: string, raw: unknown): FileEntry | null {
    const p = raw as { size?: unknown; mtimeMs?: unknown; used?: unknown; offset?: unknown; done?: unknown; fp?: { at?: unknown; head?: unknown; tail?: unknown }; all?: unknown; by?: Record<string, unknown> } | null;
    if (!p || typeof p !== 'object') return null;
    const { size, mtimeMs, offset } = p;
    if (typeof size !== 'number' || typeof mtimeMs !== 'number' || typeof offset !== 'number' || offset <= 0 || offset > size) return null;
    if (typeof p.used !== 'number' || Date.now() - p.used > USED_TTL_MS) return null; // not read for a month: let it go
    const fp = p.fp;
    if (!fp || typeof fp.at !== 'number' || fp.at !== offset || typeof fp.head !== 'string' || typeof fp.tail !== 'string') return null;
    const all = this.reviveTotals(p.all);
    if (!all) return null;
    const bySession = new Map<string, UsageTotals>();
    for (const [sid, t] of Object.entries(p.by ?? {})) {
      const totals = this.reviveTotals(t);
      if (!totals) return null;
      bySession.set(sid, totals);
    }
    return {
      full, size, mtimeMs, offset, done: p.done === true, validated: false,
      fp: { at: fp.at, head: fp.head, tail: fp.tail }, all, bySession, seen: 0, usedAt: p.used, queued: false
    };
  }

  private reviveTotals(raw: unknown): UsageTotals | null {
    const t = raw as Partial<Record<keyof UsageTotals, unknown>> | null;
    if (!t || typeof t !== 'object') return null;
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, estimatedCostUsd, model } = t;
    if ([inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, estimatedCostUsd].some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
    if (model !== undefined && typeof model !== 'string') return null;
    const out: UsageTotals = {
      inputTokens: inputTokens as number, outputTokens: outputTokens as number, cacheReadTokens: cacheReadTokens as number,
      cacheWriteTokens: cacheWriteTokens as number, estimatedCostUsd: estimatedCostUsd as number
    };
    if (model) out.model = model;
    return out;
  }

  private serialize(): string {
    const files: Record<string, unknown> = {};
    for (const e of this.entries.values()) {
      if (e.offset <= 0 || !e.fp || e.fp.at !== e.offset) continue; // nothing parsed, or no fingerprint to check it by
      const by: Record<string, UsageTotals> = {};
      for (const [sid, t] of e.bySession) by[sid] = t;
      files[e.full] = { size: e.size, mtimeMs: e.mtimeMs, used: e.usedAt, offset: e.offset, done: e.done, fp: e.fp, all: e.all, by };
    }
    return JSON.stringify({ v: CACHE_FORMAT, app: this.appVersion, pricing: this.pricingId(), files });
  }

  private scheduleSave(): void {
    if (!this.cachePath || !this.dirty || this.saveTimer !== null) return;
    this.saveTimer = this.setTimer(() => { this.saveTimer = null; void this.save(); }, this.saveDelayMs);
  }

  /** Write the cache now (atomic tmp + rename). Never rejects. */
  save(): Promise<void> {
    const target = this.cachePath;
    if (!target || !this.dirty) return this.saving ?? Promise.resolve();
    this.dirty = false;
    const tmp = `${target}.tmp`;
    const body = this.serialize();
    const run = async (): Promise<void> => {
      try {
        mkdirSync(path.dirname(target), { recursive: true });
        await writeFile(tmp, body, 'utf8');
        await rename(tmp, target);
      } catch { this.dirty = true; /* try again on the next change */ }
    };
    this.saving = (this.saving ?? Promise.resolve()).then(run);
    return this.saving;
  }

  /** Quit path: stop the background work and write the cache synchronously. */
  close(): void {
    if (this.pumpTimer !== null) { this.clearTimer(this.pumpTimer); this.pumpTimer = null; }
    this.flushSync();
  }

  /** Write the cache synchronously (a pending debounced save is superseded). */
  flushSync(): void {
    if (this.saveTimer !== null) { this.clearTimer(this.saveTimer); this.saveTimer = null; }
    const target = this.cachePath;
    if (!target || !this.dirty) return;
    try {
      mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp`;
      writeFileSync(tmp, this.serialize(), 'utf8');
      renameSync(tmp, target);
      this.dirty = false;
    } catch { /* best-effort: the next start just parses more */ }
  }
}
