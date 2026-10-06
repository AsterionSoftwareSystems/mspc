/**
 * t-2004 — automatic card archiving, the PURE half (no fs, no git, no clock).
 *
 * WHY: `hive/tasks.json` is read whole, parsed and scanned on paths that run
 * constantly — the renderer's poll (`tasksShared`), the realtime floor watcher,
 * the full-text search, every `writeTasks` read-modify-write, and the corruption
 * protocol's retry loop. Measured on the live hive on 2026-10-06: 595 cards in
 * 2,096,988 bytes, of which 525 are `done`. The cost of a finished card is paid
 * on every one of those reads, for ever. Moving the settled ones out to
 * `tasks-archive.json` — a file nothing on the hot path reads — takes the ledger
 * to 451 cards / ~1.15 MB (-45%) without losing a byte: the archive is a
 * versioned file in the same repo, written BEFORE the cards leave the ledger.
 *
 * Everything here is a pure function over the RAW ledger entries, with `now` and
 * `days` injected, so the policy can be tested without a hive, a clock or a
 * commit — and so `hive.ts` holds only the I/O ordering.
 *
 * THE RAW LEDGER, NOT A DISPLAY MODEL. tasks.json is hand-written: the god
 * appends whatever a card needs (`result`, `notes`, `epic`, `origin`, `deps`,
 * `owner`, `body`, …; 21 distinct keys on done cards in the live ledger). Same
 * rule as `taskLedger.ts`: an entry is carried through as the object it is on
 * disk, never re-serialized from a typed subset, or archiving would quietly
 * drop every field this module does not know about.
 *
 * WHAT IS DELIBERATELY NOT ARCHIVED, and why each guard is there:
 *   - anything not `done` — todo/doing/blocked are live work.
 *   - a card with an OPEN humanQA, by the product's own predicate (see
 *     `hasOpenHumanQA`): the human has been asked something and has neither
 *     answered nor dismissed it. Archiving that hides a live question.
 *   - a card with NO parseable timestamp: age is the whole criterion, so a card
 *     whose age cannot be established is left alone rather than guessed at. 14
 *     of the live ledger's done cards are in this state.
 *   - an entry with no string `id`: there is no key to record it under, and no
 *     way to tell a duplicate from a second copy. Same reasoning as
 *     `mergeTaskLedger` letting id-less entries pass through untouched.
 */

/** One raw ledger entry as it sits on disk — an object of unknown fields. */
type RawTask = Record<string, unknown>;

/** The archive's filename, inside the hive root, next to `tasks.json`. */
export const TASK_ARCHIVE_FILE = 'tasks-archive.json';

/** Days a `done` card must have been idle before it is archived. */
export const DEFAULT_TASK_ARCHIVE_DAYS = 7;

/** A floor of 1 day, so a misconfigured `0` can never archive cards the moment
 *  they are finished (the human still reads a fresh card's `result`), and a
 *  ceiling that is simply "longer than any floor has existed", so a hand-edited
 *  `Infinity` or `1e9` is a disable rather than an overflow. */
export const MIN_TASK_ARCHIVE_DAYS = 1;
export const MAX_TASK_ARCHIVE_DAYS = 3650;

const DAY_MS = 86_400_000;

function isRawTask(value: unknown): value is RawTask {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function idOf(value: unknown): string | null {
  if (!isRawTask(value)) return null;
  return typeof value.id === 'string' && value.id ? value.id : null;
}

/**
 * Clamp the configured retention to something that cannot misfire.
 *
 * Config is a hand-editable JSON file and `writeConfig` passes plain numbers
 * through untouched, so this is the boundary: a string, a NaN, a negative or a
 * fractional day all resolve to the default or the nearest bound instead of
 * reaching the date arithmetic. Rounding is UP (`ceil`), so "0.5 days" errs
 * toward keeping a card rather than archiving it early.
 */
export function taskArchiveDays(value: unknown): number {
  const n = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n)) return DEFAULT_TASK_ARCHIVE_DAYS;
  return Math.min(MAX_TASK_ARCHIVE_DAYS, Math.max(MIN_TASK_ARCHIVE_DAYS, Math.ceil(n)));
}

/**
 * Does this card have a question the human has neither answered nor dismissed?
 *
 * This is the PRODUCT'S predicate, not a new one. The same three-clause test
 * already decides what the ASK ME board shows and what a paired machine may
 * offload, in `renderer/components/TasksKanban.tsx`, `main/index.ts` (the ASK ME
 * payload) and `main/teamlink/offloadRequest.ts`:
 *
 *     typeof e.q === 'string' && !e.a && !e.dismissedAt
 *
 * `dismissedAt` closes an ask as firmly as an answer does — the human said "not
 * this one" — which matters here because it is the commonest closure on the live
 * ledger (100 entries, against 16 answered).
 *
 * DECLARED CONSEQUENCE, measured: 146 of the live ledger's 525 done cards carry
 * an ask that was never answered or dismissed, so this guard holds them back
 * permanently, not for a week. That is the instruction for this card and it is
 * the safe direction, but note the product elsewhere disagrees with itself:
 * `main/wedgeAsk.ts` treats `status === 'done'` as making its own ask dismissed.
 * Reconciling the two (a done card's stale ask being swept, or closed on the
 * done-transition) is a separate decision, not something to settle here.
 */
export function hasOpenHumanQA(card: unknown): boolean {
  if (!isRawTask(card)) return false;
  const qa = card.humanQA;
  if (!Array.isArray(qa)) return false;
  return qa.some((entry) => {
    if (!isRawTask(entry)) return false;
    return typeof entry.q === 'string' && !entry.a && !entry.dismissedAt;
  });
}

/**
 * The most recent moment this card is known to have been touched, in ms, or
 * `null` when nothing on it parses as a date.
 *
 * There is no `doneAt` in the ledger — I looked: the live file's done cards
 * carry `createdAt` (500 of 525) and `updatedAt` (288), and nothing else
 * temporal. So "older than N days" is measured from the LATEST of the two.
 * Taking the max, rather than preferring one, is the conservative choice in both
 * directions: `createdAt` alone would archive a card opened in September and
 * finished this morning, and `updatedAt` alone would archive a card that has
 * only ever had a `createdAt` far too eagerly if the key were ever back-filled.
 *
 * A `doneAt` stamped on the done-transition would be the honest signal and would
 * let this drop the fallback. Adding it means writing to cards outside this
 * card's scope ("archiving only"), so it is a recommendation, not a change here.
 */
export function lastActivityAt(card: unknown): number | null {
  if (!isRawTask(card)) return null;
  let newest: number | null = null;
  for (const key of ['updatedAt', 'createdAt'] as const) {
    const raw = card[key];
    if (typeof raw !== 'string' || !raw) continue;
    const t = Date.parse(raw);
    if (!Number.isFinite(t)) continue;
    if (newest === null || t > newest) newest = t;
  }
  return newest;
}

/** One archived card: the raw entry as it was, plus the two fields the archive adds. */
export type ArchivedTask = RawTask & { archivedAt: string; archiveReason: string };

export interface ArchivePlan {
  /** The ledger as it should be written back — every card not being archived, in order. */
  keep: unknown[];
  /** The cards leaving the ledger, each already stamped. */
  archive: ArchivedTask[];
  /** Why the done cards that are STAYING stayed. Logged, so a floor that is not
   *  shrinking can be explained without re-deriving the policy by hand. */
  held: { openQuestion: number; noTimestamp: number; tooRecent: number };
}

/**
 * Split a raw ledger into what stays and what is archived.
 *
 * `keep` preserves the incoming order and every untouched entry by reference, so
 * feeding it to `writeTasks` is a pure removal: `mergeTaskLedger` sees the same
 * objects it has on disk and no field can be normalized out from under a card.
 *
 * The stamp the archive adds is `archivedAt` (when it left the ledger) and
 * `archiveReason` (the policy that moved it, including the threshold in force at
 * the time — a card archived under a 7-day rule stays explainable after someone
 * sets the rule to 30). The card's own fields are spread FIRST so neither name
 * can be shadowed by a hand-written key of the same name... and, because that
 * ordering means the stamps win, a card that somehow already carries an
 * `archivedAt` gets this run's value, which is the one that is true.
 */
export function planTaskArchive(
  rawTasks: unknown,
  opts: { now: number; days?: unknown }
): ArchivePlan {
  const list = Array.isArray(rawTasks) ? rawTasks : [];
  const days = taskArchiveDays(opts.days);
  const cutoff = opts.now - days * DAY_MS;
  const archivedAt = new Date(opts.now).toISOString();
  const archiveReason = `done for more than ${days} day${days === 1 ? '' : 's'}`;

  const keep: unknown[] = [];
  const archive: ArchivedTask[] = [];
  const held = { openQuestion: 0, noTimestamp: 0, tooRecent: 0 };

  for (const entry of list) {
    const id = idOf(entry);
    // Not a card we can key, or not finished: untouched, always.
    if (!id || !isRawTask(entry) || entry.status !== 'done') { keep.push(entry); continue; }
    if (hasOpenHumanQA(entry)) { held.openQuestion++; keep.push(entry); continue; }
    const touched = lastActivityAt(entry);
    if (touched === null) { held.noTimestamp++; keep.push(entry); continue; }
    // `>` not `>=`: exactly N days old is not yet OLDER than N days.
    if (!(touched < cutoff)) { held.tooRecent++; keep.push(entry); continue; }
    archive.push({ ...entry, archivedAt, archiveReason });
  }
  return { keep, archive, held };
}

/** The archive file's on-disk shape. A named wrapper, like `{ tasks }`, so a
 *  later field (a schema version, a compaction marker) needs no migration. */
export interface TaskArchiveFile { archived: ArchivedTask[] }

/** Read whatever is on disk as an archive list, tolerating an absent or
 *  hand-mangled file. Anything unrecognizable reads as empty — but note that
 *  `appendTaskArchive` is what decides whether that empty reading is allowed to
 *  REPLACE a file, and it never is (see hive.ts). */
export function archiveList(parsed: unknown): ArchivedTask[] {
  if (Array.isArray(parsed)) return parsed.filter(isRawTask) as ArchivedTask[];
  if (isRawTask(parsed) && Array.isArray(parsed.archived)) {
    return parsed.archived.filter(isRawTask) as ArchivedTask[];
  }
  return [];
}

/**
 * Fold freshly-archived cards into the existing archive, keyed by `id`.
 *
 * Oldest first, appended in archive order, so the file reads as a history.
 * A card already in the archive is REPLACED by the new entry (its fields are
 * newer) while keeping the EARLIEST `archivedAt` — the moment it first left the
 * ledger is a fact, and a re-archive must not rewrite it.
 *
 * Re-archiving is not hypothetical: `appendTaskArchive` writes the archive
 * BEFORE the ledger loses the cards, so a refused or crashed ledger write leaves
 * cards in both files on purpose (visible twice beats lost once), and the next
 * run archives them again. That is exactly the path this dedupe exists for.
 */
export function mergeTaskArchive(existing: unknown, incoming: ArchivedTask[]): TaskArchiveFile {
  const out = archiveList(existing).slice();
  const indexById = new Map<string, number>();
  out.forEach((entry, i) => {
    const id = idOf(entry);
    if (id && !indexById.has(id)) indexById.set(id, i);
  });
  for (const entry of incoming) {
    const id = idOf(entry);
    if (id === null) continue; // unkeyable: planTaskArchive never emits one
    const at = indexById.get(id);
    if (at === undefined) {
      indexById.set(id, out.length);
      out.push(entry);
      continue;
    }
    const prior = out[at];
    const firstArchivedAt = typeof prior?.archivedAt === 'string' ? prior.archivedAt : entry.archivedAt;
    out[at] = { ...entry, archivedAt: firstArchivedAt };
  }
  return { archived: out };
}
