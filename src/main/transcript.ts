import { closeSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UsageIndex, type UsageIndexOptions } from './usageIndex';

/** Claude Code's project key: the absolute cwd with EVERY non-alphanumeric
 *  character turned into a dash — the leading slash and any dots included.
 *  /Users/me/app → -Users-me-app, /Users/me/MDv0.3.0 → -Users-me-MDv0-3-0,
 *  C:\Users\me\app → C--Users-me-app.
 *
 *  One rule for every platform. The Windows branch always used it; POSIX had its
 *  own narrower spelling, and that divergence is what broke — see projectDir. */
function projectKey(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** The pre-2026 POSIX key: leading slash DROPPED, only slashes dashed, so dots
 *  survived (/Users/me/MDv0.3.0 → Users-me-MDv0.3.0). Kept solely so transcripts
 *  written before the change stay readable. */
function legacyProjectKey(cwd: string): string {
  return process.platform === 'win32'
    ? projectKey(cwd)
    : cwd.replace(/^\//, '').replaceAll('/', '-');
}

/** t-835: the `projects` root to resolve against — `<configDir>/projects`, where
 *  `configDir` is the CLAUDE_CONFIG_DIR the spawn will actually run the CLI with.
 *  Omitted — every caller that is not the resume path — it falls back to the default
 *  `~/.claude`, which is what this module assumed unconditionally before.
 *
 *  That assumption is the whole of t-833: an agent on a second Claude account runs with
 *  CLAUDE_CONFIG_DIR=~/.claude-alt (`index.ts` puts it in the PTY env), so its transcripts
 *  are written under `~/.claude-alt/projects` — a directory this module never looked in.
 *  The seeder found nothing, `--resume` was never attached, and that agent opened a FRESH
 *  session on EVERY start from the day the account was assigned. Nothing errored, because
 *  here "not found" and "no transcripts yet" are the same answer — the same shape of silent
 *  miss the project-key regression below cost us, for the same reason: one rule, two spellings. */
function projectsRoot(configDir?: string): string {
  const dir = typeof configDir === 'string' && configDir.trim() ? configDir.trim() : path.join(os.homedir(), '.claude');
  return path.join(dir, 'projects');
}

/** Resolve the Claude Code transcript directory for a given working directory:
 *  `<configDir>/projects` keyed by cwd (`~/.claude/projects` when not given).
 *
 *  We used to emit the legacy key unconditionally on POSIX, which silently
 *  stopped matching once Claude Code moved to dashing every non-alphanumeric.
 *  Nothing errored — every caller reads an absent directory as "no transcripts
 *  yet" — so the miss cost months of dead memory condensation (a long run of
 *  `condense-abort`s with zero successes) and a usage reconciler quietly reading
 *  nothing at all.
 *
 *  Prefer the CURRENT spelling; fall back to the legacy one only when it exists
 *  and the current one does not, so pre-change installs stay readable. That order
 *  is not cosmetic: this harness itself created legacy-named directories by
 *  copying transcripts into them, so a fallback-first resolver would keep reading
 *  our own stale copies forever. When neither exists we return the CURRENT
 *  spelling, because callers that go on to create the directory must create the
 *  one Claude Code will actually read. */
export function projectDir(cwd: string, configDir?: string): string {
  const root = projectsRoot(configDir);
  const current = path.join(root, projectKey(cwd));
  if (existsSync(current)) return current;
  // For cwd '/' the legacy key is the empty string, and path.join(root, '')
  // collapses to the projects ROOT — which always exists, so the fallback would
  // hand back a directory holding every project rather than one, and callers
  // would read/seed `~/.claude/projects/<session>.jsonl`. An empty key is not a
  // project name; treat it as no legacy candidate at all.
  const legacyKey = legacyProjectKey(cwd);
  if (!legacyKey) return current;
  const legacy = path.join(root, legacyKey);
  return existsSync(legacy) ? legacy : current;
}

/** Ensure session `<sessionId>.jsonl` exists in `cwd`'s Claude project dir so a
 *  `claude --resume <sessionId>` spawn in that cwd can find it. Claude keys
 *  transcripts by cwd, so a session started elsewhere is invisible until its
 *  `.jsonl` is seeded across.
 *
 *  - Already present in the target project dir → no-op, returns true.
 *  - Found under a DIFFERENT project dir (resumed from another cwd — the Add
 *    Agent "resume session" flow, #2) → copied across, returns true.
 *  - Not found anywhere → returns false, so the caller can fall back to a fresh
 *    session instead of launching a broken `--resume`.
 *
 *  Best-effort: any fs error yields false rather than throwing into the spawn. */
/** A Claude session id is a UUID. Renderer-supplied ids flow into `path.join`, so
 *  reject anything outside this charset before using one as a path component (a
 *  crafted id like `../../x` would otherwise traverse out of the project dirs). */
const VALID_SESSION_ID = /^[A-Za-z0-9_-]+$/;

export function seedSessionTranscript(cwd: string, sessionId: string, configDir?: string): boolean {
  try {
    if (!sessionId || !VALID_SESSION_ID.test(sessionId)) return false;
    // Both halves take the SAME `configDir`, and that is load-bearing rather than tidy:
    // `target` is where we would COPY TO. Teaching only the scan about the config dir
    // would find the transcript under ~/.claude-alt and then `cpSync` it into the default
    // account's project dir — resume still broken, and another account's directory polluted
    // with our file. The lookup root and the seed destination are one decision.
    const root = projectsRoot(configDir);
    const target = path.join(projectDir(cwd, configDir), `${sessionId}.jsonl`);
    if (existsSync(target)) return true;
    if (!existsSync(root)) return false;
    for (const dir of readdirSync(root)) {
      const candidate = path.join(root, dir, `${sessionId}.jsonl`);
      if (existsSync(candidate)) {
        mkdirSync(path.dirname(target), { recursive: true });
        cpSync(candidate, target);
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** t-835: the roots to search when the caller knows about SEVERAL Claude accounts.
 *  Given nothing it is the default root alone, which is the old behaviour exactly.
 *  Given a list it searches precisely that list and nothing else — including or omitting
 *  the default is the CALLER's decision, because only the caller knows whether the id it
 *  holds could have come from the built-in login. */
function projectsRoots(configDirs?: string | readonly string[]): string[] {
  const list = typeof configDirs === 'string' ? [configDirs] : configDirs ?? [];
  const roots = list.filter((d) => typeof d === 'string' && d.trim()).map((d) => projectsRoot(d));
  return roots.length ? [...new Set(roots)] : [projectsRoot(undefined)];
}

/** Resolve a session id to the ORIGINAL working directory it ran in, for the Add
 *  Agent "resume session" auto-fill. The cwd is read from a transcript RECORD
 *  (every line carries a `cwd` field) — deliberately NOT by un-dashing the
 *  project-dir name, which is lossy when the path itself contains dashes. Searches
 *  every `~/.claude/projects/<dir>/<sessionId>.jsonl`; if more than one matches
 *  (shouldn't — session ids are unique UUIDs) the most-recently-modified wins.
 *  Returns the cwd string, or null if not found / unreadable / no cwd record. */
export function resolveSessionCwd(sessionId: string, configDirs?: string | readonly string[]): string | null {
  try {
    if (!sessionId || !VALID_SESSION_ID.test(sessionId)) return null;
    let best: { file: string; mtime: number } | null = null;
    // Across ALL known roots, not just one: the id here was PASTED, so the account it came
    // from is not knowable at this point — there is no agent yet to read a profile from.
    // Most-recently-modified still wins, now between accounts as well as between cwds.
    for (const root of projectsRoots(configDirs)) {
      if (!existsSync(root)) continue;
      for (const dir of readdirSync(root)) {
        const candidate = path.join(root, dir, `${sessionId}.jsonl`);
        try {
          const st = statSync(candidate);
          if (!best || st.mtimeMs > best.mtime) best = { file: candidate, mtime: st.mtimeMs };
        } catch { /* not present in this project dir */ }
      }
    }
    if (!best) return null;
    const text = readFileSync(best.file, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed) as { cwd?: unknown };
        if (typeof rec.cwd === 'string' && rec.cwd) return rec.cwd;
      } catch { /* skip a malformed line */ }
    }
    return null;
  } catch {
    return null;
  }
}

/** t-835: the directories `seedSessionTranscript` looks in, in order, for a session's
 *  transcript. Exported so the resume path can NAME them when it reports falling back to
 *  a fresh session, rather than re-deriving the paths at the call site: a second spelling
 *  of this rule is exactly how the module broke twice (the legacy project key, the config
 *  dir), so the report and the lookup read from one source. */
export function sessionSearchDirs(cwd: string, configDir?: string): string[] {
  return [projectDir(cwd, configDir), projectsRoot(configDir)];
}

/** t-591b: the transcript files in `cwd`'s Claude project dir right now (names). */
export function transcriptFiles(cwd: string): Set<string> {
  try {
    const dir = projectDir(cwd);
    if (!existsSync(dir)) return new Set();
    return new Set(readdirSync(dir).filter((f) => f.endsWith('.jsonl')));
  } catch {
    return new Set();
  }
}

/** t-591b: has a NEW session in `cwd` (a transcript not in `known`) written a user
 *  prompt? This is hiddenClaude's evidence that its automated Enter submitted: the
 *  one-shot session has no hive hooks, but Claude writes the user record the
 *  moment a prompt is submitted. Only files that appeared after the snapshot are
 *  read. A hidden check often shares its cwd with a working agent whose own
 *  transcript is large and full of "user" records (tool results), and reading
 *  that file would be both slow and a false "submitted". Best-effort: an fs error
 *  reads as "not yet". */
export function newTranscriptHasUserPrompt(cwd: string, known: ReadonlySet<string>): boolean {
  try {
    const dir = projectDir(cwd);
    if (!existsSync(dir)) return false;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.jsonl') || known.has(f)) continue;
      let text: string;
      try { text = readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.includes('"user"')) continue;
        try {
          const rec = JSON.parse(trimmed) as { type?: unknown; isMeta?: unknown };
          if (rec.type === 'user' && rec.isMeta !== true) return true;
        } catch { /* a line still being written */ }
      }
    }
    return false;
  } catch {
    return false;
  }
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  /** The most-recently-seen model id (normalized, e.g. `claude-opus-4-8`), or
   *  undefined if no priced record was found. Lets the UI label the row. */
  model?: string;
  /** t-753: true when some transcript is still being parsed in the background, so these totals cover a prefix of it and are
   *  not final. Absent (never `false`) when everything is up to date. */
  pending?: boolean;
}

function zero(): AgentUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0 };
}

export interface ReadUsageOptions {
  /** When set, only transcripts whose records carry this `sessionId` are summed.
   *  This is how the co-located-agents double-count (bug #2) is avoided: two
   *  agents sharing a cwd each filter to their own session instead of summing
   *  every `.jsonl` under the shared project dir. When unset, all are summed
   *  (the legacy behavior, used when the agent's session id isn't yet known). */
  sessionId?: string;
  /** t-836: the Claude config dir the agent's CLI actually runs with (its account profile's
   *  CLAUDE_CONFIG_DIR). Transcripts live under `<configDir>/projects`, so reading the default
   *  `~/.claude` for an agent on a second account finds nothing and reports zero. Unset = the
   *  default login, exactly as before. */
  configDir?: string;
}

/** The process-wide usage index (usageIndex.ts). Memory-only until `configureUsageIndex` gives it a cache file. */
let index = new UsageIndex();

/** t-753: (re)build the process-wide index with a persistent cache and a listener for "the background parse finished".
 *  Called once at startup (index.ts); tests build their own UsageIndex instead. */
export function configureUsageIndex(opts: UsageIndexOptions): void {
  index.close();
  index = new UsageIndex(opts);
}

/** Quit path: stop the background parse and write the cache. */
export function closeUsageIndex(): void {
  index.close();
}

/** Sum real token usage across Claude Code transcripts for `cwd`, pricing each
 *  assistant record by ITS OWN model (fixes cost bug #1 — no more Sonnet for
 *  everyone) via the fallback price table. Optionally filtered to one session
 *  (fixes bug #2). Resilient by design: any unreadable file or malformed line is
 *  skipped, and any unexpected failure yields a zeroed result rather than
 *  throwing into the IPC handler. This is the OFFLINE reconciler / fallback —
 *  the live source is the OTel collector (`telemetry.ts`).
 *
 *  Called from the ~30s breaker/cost beat for every agent without live OTel, so
 *  it must stay cheap on multi-MB transcript dirs, and it runs on the main thread.
 *  Per-file caching means a steady-state call is a readdir + one stat per file (t-752:
 *  a cold call parses each file once however many sessions ask); t-753: a call parses
 *  at most a few hundred KB itself and leaves the rest to a background parse, so a
 *  huge project dir can never freeze the app. `pending: true` says some transcript's
 *  totals are not final yet (they cover a prefix of it); the index calls `onSettled`
 *  when the background parse has caught up. */
export function readAgentUsage(cwd: string, opts: ReadUsageOptions = {}): AgentUsage {
  try {
    const dir = projectDir(cwd, opts.configDir);
    if (!existsSync(dir)) return zero();
    const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    const { totals, pending } = index.read(dir, files, opts.sessionId);
    return pending ? { ...totals, pending: true } : totals;
  } catch {
    return zero();
  }
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** Current context size (tokens) of a live session: the token accounting of the
 *  LAST assistant message in its transcript — input + cache read/write is what
 *  the model just consumed as context, plus its output which joins the context
 *  for the next turn. Tail-reads the file (transcripts grow to many MB), so a
 *  poll stays cheap. Returns null when the transcript is missing/unreadable or
 *  holds no assistant message yet. */
const CONTEXT_TAIL_BYTES = 256 * 1024;

export function readContextTokens(transcriptPath: string): number | null {
  try {
    if (!existsSync(transcriptPath)) return null;
    const fd = openSync(transcriptPath, 'r');
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(size, CONTEXT_TAIL_BYTES);
      if (len === 0) return null;
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      // Scan from the end; the very first chunk line may be cut mid-record and
      // simply fails to parse, which is fine.
      for (let i = lines.length - 1; i >= 0; i--) {
        const trimmed = lines[i].trim();
        if (!trimmed) continue;
        let rec: { type?: unknown; message?: { usage?: Record<string, unknown> } };
        try {
          rec = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (rec.type !== 'assistant') continue;
        const u = rec.message?.usage;
        if (!u) continue;
        return num(u.input_tokens) + num(u.output_tokens)
          + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
      }
      return null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
