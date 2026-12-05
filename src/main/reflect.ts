/**
 * MemoryReflector — the missing CONDENSE half of the janitor.
 *
 * The janitor flags an oversized `agents/<id>/memory.md` ("Needs condensing.")
 * but never shrinks it. This service finishes that job: on an in-process timer it
 * finds memory files that crossed a size/section threshold and rewrites them into
 * a bounded 3-region shape — pinned durable facts (never touched), one rolling
 * recursive summary, and the newest K verbatim sections — using a cheap headless
 * `claude -p` (Haiku) summarization of the evicted tail.
 *
 * Why in-process (Electron main), NOT launchd: launchd-spawned shells are blocked
 * by macOS TCC from `~/Documents`; only this process has the folder grant. So the
 * loop lives alongside `memory.start()` — never a cron.
 *
 * Safety is layered so a bad LLM pass can NEVER lose data:
 *   backup-first (lossless cold copy) → verify-don't-trust gate → atomic swap.
 * If any check fails the original file is left byte-for-byte untouched and the
 * only side effect is a `condense-abort` log line. The miner re-indexes the new
 * file automatically on the next tick because its mtime changed (memory.ts).
 *
 * Runs in the Electron main process.
 */
import {
  existsSync, statSync, readdirSync, readFileSync, writeFileSync,
  mkdirSync, copyFileSync, renameSync, openSync, fsyncSync, closeSync
} from 'node:fs';
import { join, dirname } from 'node:path';
import { runHiddenClaude } from './hiddenClaude';

/** Total memory.md budget — mirrors the janitor's CONTEXT_BUDGET_BYTES (128 KB). Exported
 *  (t-2025, Kelly F1/F2): `attemptRotate` (index.ts) checks the CURRENT on-disk memory.md
 *  size against this same number as a durable, boot-safe rotation gate — reusing the one
 *  budget number rather than hand-defining a second one that could drift from it. */
export const BUDGET_BYTES = 131_072;
/** Cheap tail-summarizer (DECIDED by god). The verify gate covers quality. */
const CONDENSE_MODEL = 'claude-haiku-4-5';

/** t-2025 (Kelly F2): reasons that mean the condense PIPELINE is broken for this agent, as
 *  opposed to "this attempt found nothing worth cutting" (not-smaller, nothing-to-evict,
 *  too-small — explicitly excluded) or "a concurrent edit was detected and deferred to"
 *  (concurrent-edit — a transient collision, not evidence anything is wrong, and it
 *  self-resolves on the next attempt once the collision is gone). See
 *  `hasUnresolvedCondenseFailure`'s doc for the reasoning. Kept as an explicit allowlist,
 *  not a denylist, so an unrecognised future reason defaults to NOT blocking. */
const GENUINE_CONDENSE_FAILURE_REASONS = new Set([
  // infra: the pipeline itself could not complete.
  'backup-failed', 'summarize-failed', 'reconcile-failed', 'swap-failed',
  // integrity: the rebuilt text failed verify()'s structural checks.
  'structure-missing-region', 'empty-condensed', 'pinned-line-dropped',
  'pinned-merge-mismatch', 'recent-count-mismatch', 'recent-section-altered'
]);
/** Hard cap so a wedged headless run can't stall the reflect loop. */
const DEFAULT_TIMEOUT_MS = 180_000;

/** The fixed region headings of the bounded memory shape (the stable contract). */
const PINNED_HEADING = '## 📌 Durable facts (pinned — never condensed)';
const CONDENSED_HEADING = '## 🗜 Condensed history';
const RECENT_HEADING = '## Recent';

/** Instruction prefix — kept byte-identical across calls (no dates/ids spliced
 *  in) so Claude Code prompt-caches it; the dynamic content goes in the tail. */
const CONDENSE_SYSTEM = [
  "You are compacting one AI agent's long-term memory file. You will receive:",
  '(A) the current CONDENSED summary, (B) older RECENT sections being evicted,',
  '(C) the PINNED durable-facts block (for context only — do not rewrite it).',
  'Produce STRICT JSON: {"condensed": "<text>", "hoist": ["<line>", ...]}.',
  'RULES:',
  '- "condensed" = a single bounded summary of (A)+(B). Re-summarize (A) together',
  '  with (B) so the result does not grow unbounded. Target <= 1500 words. Preserve',
  '  every decision, root cause, protocol, file path, commit SHA, and numeric result.',
  '  Drop routine standup chatter, resolved blockers, and superseded plans.',
  '- "hoist" = any NEW high-importance durable fact found in (B) that belongs in the',
  '  pinned block and is not already in (C). Lines only; may be empty.',
  '- Output ONLY the JSON object. No prose, no code fence.'
].join('\n');

export interface ReflectSettings {
  enabled: boolean;
  /** How often to scan for oversized memory files. */
  intervalMs: number;
  /** Condense when bytes exceed this percent of BUDGET_BYTES. */
  byteTriggerPct: number;
  /** ...OR when `## ` section count exceeds this (AND bytes > minBytes). */
  sectionTrigger: number;
  /** Newest K verbatim `## ` sections always kept untouched. */
  recentKeep: number;
  /** Never condense a file smaller than this — both a "don't waste an LLM call"
   *  guard and the byte floor for the section-count trigger. */
  minBytes: number;
  /** After a FAILED attempt, do not re-attempt until the file has GROWN by this
   *  many bytes. Retrying unchanged content re-buys the identical failure: in
   *  log.jsonl, 178 of 276 consecutive aborts fired on a file that had not grown
   *  by one byte (median growth between consecutive aborts: 0). */
  retryGrowthBytes: number;
  /** ...UNLESS this long has passed since that failure. The growth gate alone
   *  would starve a file whose failure was TRANSIENT (timeout / no assistant
   *  response — 48 of 194 summarize-failures) and which then stopped growing:
   *  that would be fixing one starvation with another. */
  retryCooldownMs: number;
}

/** A `## ` section: its heading line and the body text beneath it. */
interface Section { heading: string; body: string }

/** A parsed memory.md split into the three regions. `pinned`/`condensed` are null
 *  for legacy (un-structured) files — they're created on first condense. */
interface Parsed {
  header: string;            // the `# Memory …` H1 + any preamble before the first `##`
  pinned: string | null;     // body under the pinned heading (no heading line)
  condensed: string | null;  // body under the condensed heading
  recent: Section[];         // every other `## ` section, in file order (oldest→newest)
}

/** Outcome of one agent's reflect attempt — surfaced to the manual IPC + tests. */
export interface ReflectResult {
  id: string;
  condensed: boolean;        // did we actually rewrite the file?
  reason: string;            // why (skipped/aborted/done), for logging + UI
  oldBytes?: number;
  newBytes?: number;
}

export class MemoryReflector {
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  /** True while a reflectNow() pass is in flight — serializes the loop (a slow
   *  LLM pass must not overlap the next interval tick), mirroring MemoryManager. */
  private reflecting = false;
  /** Per-agent memory of the LAST failed attempt — the size it failed at, why, and
   *  when. The trigger reads it, so a failure is not re-bought on the next tick
   *  against identical content. IN-MEMORY ON PURPOSE (mirrors t-637's notifier):
   *  a restart re-attempts once, which is right for a condition that may have been
   *  fixed while the app was down. */
  private lastAbort = new Map<string, { bytes: number; reason: string; at: number; skipLogged: boolean }>();

  /**
   * @param getHome      Lazily resolve harnessHome so reflection follows config.
   * @param getCommand   The base `claude` command (only its binary name is used).
   * @param getMemoryEnv Extra env (the shared MemPalace path) merged into the call.
   * @param getSettings  Reflect tunables (interval + thresholds), read each tick.
   * @param appendLog    Sink for `condense`/`condense-abort` events (hive log.jsonl).
   */
  constructor(
    private getHome: () => string | null,
    private getCommand: () => string,
    private getMemoryEnv: () => Record<string, string>,
    private getSettings: () => ReflectSettings,
    private appendLog: (event: Record<string, unknown>) => void,
    /** t-2138 (D): a reason NOT to condense this agent at all (null = go ahead). The summarizer is
     *  always a hidden Claude session; for a Codex/Kimi agent on a machine with no usable Claude
     *  login every attempt ended 'hidden session timed out'. Absent = old behaviour exactly. */
    private skipReason?: (id: string) => string | null
  ) {}

  /** t-2138 (D): agents whose skip was already logged (once per agent per reason, not per tick). */
  private skipLogged = new Map<string, string>();

  // — lifecycle (mirrors MemoryManager) —

  start(): void {
    if (this.started) return;
    if (!this.getSettings().enabled) return;
    if (!this.getHome()) return;
    this.started = true;
    // First scan one interval out, not on boot, so launch isn't competing with an
    // LLM call (and a freshly-restored home isn't condensed before it's mined).
    const ms = Math.max(60_000, this.getSettings().intervalMs);
    this.timer = setInterval(() => { void this.reflectNow(); }, ms);
  }

  stop(): void {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.started = false;
  }

  /** t-2025 (Kelly F2): `recordOutcome` puts EVERY non-condensed result into `lastAbort`
   *  — including `not-smaller`, `nothing-to-evict` and `too-small`, which are benign "there
   *  was nothing worth cutting" outcomes, not failures. The ORIGINAL version of this method
   *  treated `lastAbort.has(id)` alone as "blocked", which meant two real floor agents
   *  (jim-mthgxasm 85 KB, oscar-mtwysxdo 204 KB) parked permanently on `not-smaller` would
   *  NEVER pass this gate once the reflector had run once — the pilot would only ever
   *  rotate right after a restart (when `lastAbort` is empty), exactly the unprotected case
   *  F1 is about. Narrowed to reasons that indicate the condense PIPELINE is actually broken
   *  for this agent (an infra failure, or a structural/integrity check failing on the
   *  rebuilt text) — every one of which still leaves the on-disk memory.md UNTOUCHED (every
   *  abort path returns before the atomic write), so this is forward-looking information
   *  ("future growth on this agent may not get bounded") rather than a verdict on the
   *  CURRENT file's trustworthiness — that durable, boot-safe judgment is
   *  `attemptRotate`'s separate on-disk byte-size check (Kelly's suggested fix, index.ts).
   *  An UNKNOWN future reason defaults to NOT blocking — the measured failure mode on this
   *  floor was over-blocking, not under-blocking, so a new reason this set hasn't been
   *  taught about should not silently starve the pilot. */
  hasUnresolvedCondenseFailure(agentId: string): boolean {
    const last = this.lastAbort.get(agentId);
    return !!last && GENUINE_CONDENSE_FAILURE_REASONS.has(last.reason);
  }

  // — scan —

  /** Reflect every agent whose memory crossed a threshold (or just `onlyId`),
   *  one at a time. Serialized via `reflecting` so a slow pass can't overlap the
   *  next tick. Returns the per-agent outcomes (used by the manual IPC + tests). */
  async reflectNow(onlyId?: string): Promise<ReflectResult[]> {
    const home = this.getHome();
    if (!home) return [];
    if (this.reflecting) return [];
    const agentsDir = join(home, 'hive', 'agents');
    if (!existsSync(agentsDir)) return [];
    const settings = this.getSettings();
    let ids: string[];
    try { ids = readdirSync(agentsDir); } catch { return []; }
    if (onlyId) ids = ids.filter((id) => id === onlyId);

    this.reflecting = true;
    const results: ReflectResult[] = [];
    try {
      for (const id of ids) {
        const mem = join(agentsDir, id, 'memory.md');
        if (!existsSync(mem)) continue;
        let bytes = 0;
        let text = '';
        try {
          bytes = statSync(mem).size;
          // A manual single-agent call condenses on demand (skips the trigger);
          // the autonomous loop honors the threshold.
          if (!onlyId && !this.shouldCondense(id, bytes, mem, settings, Date.now())) continue;
          const why = this.skipReason?.(id) ?? null;
          if (why) {
            if (this.skipLogged.get(id) !== why) {
              this.skipLogged.set(id, why);
              try { this.appendLog({ kind: 'condense-skip', agentId: id, reason: why, bytes }); } catch { /* best-effort */ }
            }
            continue;
          }
          this.skipLogged.delete(id);
          text = readFileSync(mem, 'utf8');
        } catch { continue; }
        const result = await this.condense(home, id, mem, text, settings);
        this.recordOutcome(id, result, bytes, Date.now());
        results.push(result);
      }
    } finally {
      this.reflecting = false;
    }
    return results;
  }

  /** The dual trigger (DECIDED): bytes > pct% of budget, OR many-section sprawl
   *  above the byte floor. The floor doubles as the "never burn an LLM call on a
   *  tiny file" guard, so it gates BOTH paths. */
  private shouldCondense(id: string, bytes: number, mem: string, s: ReflectSettings, now: number): boolean {
    if (bytes < s.minBytes) return false;
    if (!this.pastLastFailure(id, bytes, s, now)) return false;
    if (bytes > (BUDGET_BYTES * s.byteTriggerPct) / 100) return true;
    let sections = 0;
    try { sections = countSections(readFileSync(mem, 'utf8')); } catch { return false; }
    return sections > s.sectionTrigger;
  }

  /** OUTCOME-AWARE gate (t-655). The old trigger read bytes and section count ALONE,
   *  so it could not know the previous attempt had failed — and re-bought the same
   *  failure every tick against identical content. Re-attempt only once the file has
   *  grown materially, or the cooldown has expired (the escape hatch for a transient
   *  failure on a file that then stops growing). Fails OPEN: a zero threshold
   *  disables the gate, the safe direction for a guard that could otherwise starve
   *  condensation entirely. */
  private pastLastFailure(id: string, bytes: number, s: ReflectSettings, now: number): boolean {
    const last = this.lastAbort.get(id);
    if (!last) return true;
    const grown = bytes - last.bytes >= (s.retryGrowthBytes ?? 0);
    const cooled = now - last.at >= (s.retryCooldownMs ?? 0);
    if (grown || cooled) return true;
    // Log the suppression ONCE per failure, not once per tick: the saving has to be
    // measurable without replacing an LLM-call storm with a log storm.
    if (!last.skipLogged) {
      last.skipLogged = true;
      this.logSkip(id, bytes, last, s);
    }
    return false;
  }

  private logSkip(
    id: string, bytes: number,
    last: { bytes: number; reason: string; at: number }, s: ReflectSettings
  ): void {
    try {
      this.appendLog({
        kind: 'condense-skip', agentId: id, reason: 'awaiting-growth',
        bytes, sinceBytes: last.bytes, grewBy: bytes - last.bytes,
        needBytes: s.retryGrowthBytes, lastReason: last.reason
      });
    } catch { /* best-effort */ }
  }

  /** Remember a failure so the trigger can gate the next tick; forget it on success.
   *  A manual on-demand run bypasses the GATE by design but still records here, so an
   *  operator-forced failure does not re-open the schedule. */
  private recordOutcome(id: string, r: ReflectResult, observedBytes: number, now: number): void {
    if (r.condensed) { this.lastAbort.delete(id); return; }
    this.lastAbort.set(id, {
      bytes: r.oldBytes ?? observedBytes, reason: r.reason, at: now, skipLogged: false
    });
  }

  // — condense one file —

  private async condense(
    home: string, id: string, mem: string, text: string, s: ReflectSettings
  ): Promise<ReflectResult> {
    const oldBytes = Buffer.byteLength(text, 'utf8');
    const parsed = parseMemory(text);
    // Split recent into KEEP (newest K, verbatim) and EVICT (older — summarized).
    const keepCount = Math.max(1, s.recentKeep);
    const keep = parsed.recent.slice(-keepCount);
    const evict = parsed.recent.slice(0, Math.max(0, parsed.recent.length - keepCount));
    if (evict.length === 0) {
      return { id, condensed: false, reason: 'nothing-to-evict', oldBytes };
    }

    // 1) BACK UP first — a lossless cold copy makes every later step recoverable.
    const stamp = utcStamp();
    const backup = join(home, 'hive', 'backups', stamp, id, 'memory.md');
    try {
      mkdirSync(dirname(backup), { recursive: true });
      copyFileSync(mem, backup);
    } catch (e) {
      this.logAbort(id, 'backup-failed', String(e), { oldBytes });
      return { id, condensed: false, reason: 'backup-failed', oldBytes };
    }

    // 2) SUMMARIZE the (condensed + evicted) tail via headless Haiku.
    let summary: { condensed: string; hoist: string[] };
    try {
      summary = await this.summarize(home, parsed.condensed, evict, parsed.pinned);
    } catch (e) {
      this.logAbort(id, 'summarize-failed', String(e), { oldBytes });
      return { id, condensed: false, reason: 'summarize-failed', oldBytes };
    }

    // 3) REBUILD into the 3-region shape.
    const oldPinnedLines = pinnedLines(parsed.pinned);
    const mergedPinned = mergePinned(oldPinnedLines, summary.hoist);
    const rebuilt = rebuild(parsed.header, mergedPinned, summary.condensed, keep);
    const newBytes = Buffer.byteLength(rebuilt, 'utf8');

    // 4) VERIFY-DON'T-TRUST — reject the rewrite unless every check holds.
    const verdict = verify({
      rebuilt, newBytes, oldBytes, oldPinnedLines, mergedPinned,
      condensed: summary.condensed, keep
    });
    if (!verdict.ok) {
      this.logAbort(id, verdict.reason, undefined, { oldBytes, newBytes });
      return { id, condensed: false, reason: verdict.reason, oldBytes, newBytes };
    }

    // 5) RE-CHECK right before the swap (t-584, Kelly's t-583 S2 note): the read-then-
    //    summarize snapshot (`text`) can't see an append an agent makes DURING the Haiku
    //    call (seconds) — so neither the step-1 backup nor `rebuilt` has it, and writing
    //    `rebuilt` here unconditionally would silently drop it. If the file on disk still
    //    starts with that exact snapshot, whatever comes after is a plain append (the
    //    hive's own "append what you learned" convention) — carry it over verbatim. Any
    //    other change (edited or shrunk mid-file — a real conflict, not a pure append)
    //    aborts with the ORIGINAL FILE UNTOUCHED, same as every other abort path here.
    let finalText = rebuilt;
    let finalBytes = newBytes;
    try {
      const onDisk = readFileSync(mem, 'utf8');
      const reconciled = reconcileAppend(onDisk, text);
      if (!reconciled.ok) {
        this.logAbort(id, 'concurrent-edit', undefined, { oldBytes, newBytes });
        return { id, condensed: false, reason: 'concurrent-edit', oldBytes, newBytes };
      }
      if (reconciled.tail) {
        finalText = rebuilt + reconciled.tail;
        finalBytes = Buffer.byteLength(finalText, 'utf8');
      }
    } catch (e) {
      this.logAbort(id, 'reconcile-failed', String(e), { oldBytes, newBytes });
      return { id, condensed: false, reason: 'reconcile-failed', oldBytes, newBytes };
    }

    // 6) ATOMIC SWAP — write a temp sibling, fsync, rename over the original.
    try {
      atomicWrite(mem, finalText);
    } catch (e) {
      this.logAbort(id, 'swap-failed', String(e), { oldBytes, newBytes: finalBytes });
      return { id, condensed: false, reason: 'swap-failed', oldBytes, newBytes: finalBytes };
    }

    try {
      this.appendLog({
        kind: 'condense', agentId: id, oldBytes, newBytes: finalBytes,
        evicted: evict.length, kept: keep.length, hoisted: summary.hoist.length, backup,
        ...(finalText !== rebuilt ? { appendCarriedBytes: finalBytes - newBytes } : {})
      });
    } catch { /* logging is best-effort */ }
    // The miner re-indexes within its next cycle — mtime changed, no extra wiring.
    return { id, condensed: true, reason: 'condensed', oldBytes, newBytes: finalBytes };
  }

  private logAbort(id: string, reason: string, detail?: string, extra?: Record<string, unknown>): void {
    try { this.appendLog({ kind: 'condense-abort', agentId: id, reason, ...(detail ? { detail } : {}), ...extra }); }
    catch { /* best-effort */ }
  }

  // — the headless LLM call (the only non-deterministic step) —

  private async summarize(
    home: string, condensed: string | null, evict: Section[], pinned: string | null
  ): Promise<{ condensed: string; hoist: string[] }> {
    const evictText = evict.map((s) => `${s.heading}\n${s.body}`).join('\n\n').trim();
    const prompt = [
      CONDENSE_SYSTEM,
      '',
      '--- INPUT ---',
      '(A) CURRENT CONDENSED SUMMARY:',
      condensed?.trim() || '(none yet)',
      '',
      '(B) OLDER SECTIONS BEING EVICTED:',
      evictText || '(none)',
      '',
      '(C) PINNED DURABLE FACTS (context only — do not rewrite):',
      pinned?.trim() || '(none)'
    ].join('\n');

    const result = await runHiddenClaude(prompt, {
      model: CONDENSE_MODEL,
      cwd: home,
      command: this.getCommand(),
      // Pure text transform — must never touch the repo or shell out.
      disallowedTools: ['Edit', 'Write', 'NotebookEdit', 'Bash'],
      env: this.getMemoryEnv(),
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });

    if (!result.ok || !result.text) {
      throw new Error(result.error ?? 'condense: hidden session returned no text');
    }
    const parsed = parseSummary(result.text);
    if (!parsed) throw new Error('condense: response contained no parseable JSON');
    return parsed;
  }
}

// ─── pure helpers (the deterministic, unit-testable half) ────────────────────

/** Count level-2 (`## `) headings — `# ` H1 and `### ` deeper headings excluded. */
export function countSections(text: string): number {
  return (text.match(/^##\s/gm) ?? []).length;
}

/** Split a memory.md into header + the three regions. A legacy flat file (no
 *  pinned/condensed headings) parses with those null and every `## ` section in
 *  `recent`; the structured blocks are created on first condense. */
export function parseMemory(text: string): Parsed {
  const lines = text.split('\n');
  let firstSection = lines.findIndex((l) => /^##\s/.test(l));
  if (firstSection === -1) firstSection = lines.length;
  const header = lines.slice(0, firstSection).join('\n').replace(/\s+$/, '');

  // Carve the remaining lines into `## ` sections (heading + body until next `##`).
  const sections: Section[] = [];
  let cur: Section | null = null;
  for (let i = firstSection; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s/.test(line)) {
      if (cur) sections.push(cur);
      cur = { heading: line, body: '' };
    } else if (cur) {
      cur.body += (cur.body ? '\n' : '') + line;
    }
  }
  if (cur) sections.push(cur);

  let pinned: string | null = null;
  let condensed: string | null = null;
  const recent: Section[] = [];
  for (const s of sections) {
    const h = s.heading.trim();
    if (h.startsWith('## 📌')) pinned = s.body.replace(/\s+$/, '');
    else if (h.startsWith('## 🗜')) condensed = s.body.replace(/\s+$/, '');
    else if (h === RECENT_HEADING) { /* divider — its siblings ARE the recent list */ }
    else recent.push(s);
  }
  return { header, pinned, condensed, recent };
}

/** Non-empty, trimmed lines of the pinned block (the set we must never lose). */
export function pinnedLines(pinned: string | null): string[] {
  if (!pinned) return [];
  return pinned.split('\n').map((l) => l.trim()).filter(Boolean);
}

/** Append hoisted durable facts to the pinned set, skipping any already present. */
export function mergePinned(oldLines: string[], hoist: string[]): string[] {
  const have = new Set(oldLines);
  const out = [...oldLines];
  for (const raw of hoist) {
    const line = (raw ?? '').trim();
    if (line && !have.has(line)) { have.add(line); out.push(line); }
  }
  return out;
}

/** Reassemble the canonical 3-region file. */
export function rebuild(header: string, pinned: string[], condensed: string, keep: Section[]): string {
  const parts: string[] = [];
  if (header.trim()) parts.push(header.trim());
  parts.push(PINNED_HEADING);
  parts.push(pinned.length ? pinned.join('\n') : '_(none yet)_');
  parts.push(CONDENSED_HEADING);
  parts.push(condensed.trim());
  parts.push(RECENT_HEADING);
  for (const s of keep) parts.push(`${s.heading}\n${s.body}`.replace(/\s+$/, ''));
  return parts.join('\n\n') + '\n';
}

/** The verify-don't-trust gate. The rewrite is rejected — original kept verbatim
 *  — unless ALL checks pass. The lossless backup makes a rejection a pure no-op. */
export function verify(args: {
  rebuilt: string; newBytes: number; oldBytes: number;
  oldPinnedLines: string[]; mergedPinned: string[];
  condensed: string; keep: Section[];
}): { ok: true } | { ok: false; reason: string } {
  const { rebuilt, newBytes, oldBytes, oldPinnedLines, mergedPinned, condensed, keep } = args;
  // 6) Valid summary JSON already enforced upstream (parseSummary). Here: structure.
  // 1) Parses back into the 3-region structure.
  const re = parseMemory(rebuilt);
  if (re.pinned === null || re.condensed === null) return { ok: false, reason: 'structure-missing-region' };
  // 4) Non-empty + sane.
  if (newBytes <= 200) return { ok: false, reason: 'too-small' };
  if (!condensed.trim()) return { ok: false, reason: 'empty-condensed' };
  // 3) Actually smaller (a no-op condense is a failure).
  if (!(newBytes < oldBytes * 0.95)) return { ok: false, reason: 'not-smaller' };
  // 2) Pinned preserved: every old pinned line survives (hoist only adds).
  const newPinned = new Set(pinnedLines(re.pinned));
  for (const line of oldPinnedLines) if (!newPinned.has(line)) return { ok: false, reason: 'pinned-line-dropped' };
  for (const line of mergedPinned) if (!newPinned.has(line)) return { ok: false, reason: 'pinned-merge-mismatch' };
  // 5) Recent integrity: the kept newest sections round-trip byte-for-byte.
  if (re.recent.length !== keep.length) return { ok: false, reason: 'recent-count-mismatch' };
  for (let i = 0; i < keep.length; i++) {
    const a = `${keep[i].heading}\n${keep[i].body}`.replace(/\s+$/, '');
    const b = `${re.recent[i].heading}\n${re.recent[i].body}`.replace(/\s+$/, '');
    if (a !== b) return { ok: false, reason: 'recent-section-altered' };
  }
  return { ok: true };
}

/** t-584: does the CURRENT on-disk text still contain `snapshot` as an exact prefix?
 *  Unchanged, or grown by a pure append (the ordinary case — an agent's own memory.md
 *  write always adds to the end), returns the appended tail (empty string when
 *  unchanged) so the caller can carry it over. Anything else — the existing content
 *  was itself edited or the file shrank — is a genuine conflict, not a pure append,
 *  and the caller must abort rather than guess how to merge it. */
export function reconcileAppend(currentDiskText: string, snapshot: string): { ok: true; tail: string } | { ok: false } {
  if (currentDiskText === snapshot) return { ok: true, tail: '' };
  if (currentDiskText.length > snapshot.length && currentDiskText.startsWith(snapshot)) {
    return { ok: true, tail: currentDiskText.slice(snapshot.length) };
  }
  return { ok: false };
}

/** Pull `{condensed, hoist}` out of `claude -p --output-format json` output.
 *  Two layers: the CLI envelope `{result: "<text>"}`, then the model's strict
 *  JSON (tolerating an accidental ```json fence). Returns null on any failure. */
export function parseSummary(stdout: string): { condensed: string; hoist: string[] } | null {
  const raw = stdout.trim();
  if (!raw) return null;
  let inner = raw;
  try {
    const env = JSON.parse(raw) as { result?: unknown; text?: unknown };
    if (typeof env.result === 'string') inner = env.result;
    else if (typeof env.text === 'string') inner = env.text;
  } catch { /* not the CLI envelope — treat stdout itself as the model output */ }
  inner = inner.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const obj = JSON.parse(inner) as { condensed?: unknown; hoist?: unknown };
    if (typeof obj.condensed !== 'string' || !obj.condensed.trim()) return null;
    const hoist = Array.isArray(obj.hoist) ? obj.hoist.filter((x): x is string => typeof x === 'string') : [];
    return { condensed: obj.condensed, hoist };
  } catch { return null; }
}

/** `20260606T110912Z` — matches the janitor's backup-dir stamp format. */
function utcStamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** Write `text` to `path` atomically: temp sibling → fsync → rename over target.
 *  Exported (t-583 S2b, Stanley): hive.ts's writeUsageLine reuses this exact
 *  temp→fsync→rename sequence so an app kill can't leave memory.md empty. */
export function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.tmp-${Math.random().toString(36).slice(2, 10)}`;
  writeFileSync(tmp, text, 'utf8');
  try {
    const fd = openSync(tmp, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch { /* fsync best-effort; rename is the durability guarantee */ }
  renameSync(tmp, path);
}
