/**
 * t-777 — THE BREADCRUMB "NOBODY WAS TOLD" HAS TO SURVIVE A RESTART.
 *
 * t-774 split the AskMe answer into its two real steps: the answer is WRITTEN on the card, and
 * then the god is TOLD, which is what unblocks it. When the second step fails the answer is
 * recorded and nobody knows, so the tab keeps a pending notice with a retry. Stanley moved that
 * notice from the tab to the store (level 1), so it survives navigation — and said plainly it did
 * not survive an app restart, because that needs a marker that outlives the process.
 *
 * WHERE THE MARKER LIVES, and why it is NOT on the card. "Did THIS machine tell the god" is local
 * state, not a fact about the card that another machine should believe. Measured rather than
 * assumed: a floor package's export path drops unknown humanQA keys, and its import path REFUSES
 * them (`notAField`) — so a marker on the entry would either be silently dropped or would have to
 * join the shared allowlist and travel. god signed the semantics and chose the cleaner mechanism:
 * the marker never enters `tasks.json` at all. It lives in a sidecar under `userData`, beside
 * `slack-done-notified.json`, which solves the same problem for Slack summaries.
 *
 * THE FAILURE DIRECTION IS CHOSEN, not inherited: if the sidecar is lost (new machine, wiped
 * profile) nothing is marked, so the state reads as "first run" and seeds — the same direction as
 * the migration below. Losing the sidecar loses breadcrumbs; it never invents a notice that was
 * never sent, and it never floods.
 *
 * FOUR TIMES THE SAME SHAPE, so it is written here rather than left for the fifth: every rule in
 * this file governs a state that MORE THAN ONE function can create, and each time the rule was
 * added at one door and forgotten at the other. The seeding (Angela's R1: `markNotified` had to seed
 * too), the `attempted` carry-through (a delivery must not erase everyone else's attempt), and the
 * two first-run seeds, which both had to stop marking as told an entry this machine is still trying
 * to tell. Before adding a rule here, enumerate every function that can produce the state it talks
 * about — and measure it, because all four were found by a probe and none by reading this file.
 *
 * "NEVER INVENTS" NEEDED A SECOND KEY TO BE TRUE (Kelly, in the gate; reproduced against this
 * module). Storing only "I told them" and deriving pending as "answered AND unmarked" cannot tell
 * "answered here and the notify failed" from "the answer arrived some other way" — and the other
 * way is a real product path, not a thought experiment: `floor:applyContent` (the restore/import
 * UI) goes through `taskFrom`, and `a`/`answeredAt` are in FLOOR_TASK_QA_FIELDS, so an imported
 * package can carry answers this machine never handled. They came back as "nobody was told", and
 * a retry would have sent the god a DUPLICATE. So the local ATTEMPT is recorded too, and pending
 * means ANSWERED and ATTEMPTED-HERE and NOT TOLD. An answer that arrives any other way was never
 * attempted here, so it can never be invented into a notice. god chose this over storing the
 * failure instead of the success, because that would have inverted the direction above: a lost
 * sidecar would start SILENCING notices rather than only forgetting breadcrumbs.
 *
 * THE MIGRATION IS PART OF THE DESIGN. Measured on the live ledger before a line was written: 180
 * humanQA entries, 131 of them already answered. "Answered and unmarked = pending" would therefore
 * fire 131 notices on the first run, so the first run SEEDS instead: everything already answered
 * counts as told, because it was — those cards moved on long ago. From then on the sidecar is the
 * authority.
 */

/** Read one of the sidecar's two key lists. Anything that is not a string is not a key. */
function keysOf(value: unknown): Set<string> {
  return new Set((Array.isArray(value) ? value : []).filter((k): k is string => typeof k === 'string'));
}

/** A humanQA entry as this module needs to read it. Exactly the fields the god writes. */
export interface QAEntry { q?: unknown; a?: unknown; askedAt?: unknown; answeredAt?: unknown; dismissedAt?: unknown }
export interface LedgerTask { id?: unknown; title?: unknown; humanQA?: unknown }

/** What the renderer needs to show one pending notice and retry it. */
export interface PendingNotice { id: string; title: string; question: string; answer: string; askedAt: string; index: number }

/** The sidecar's contents. `seeded` is what makes the first run a migration and not a flood. */
export interface NotifiedFile { seeded?: boolean; notified?: unknown; attempted?: unknown }

export interface NotifiedDeps {
  /** The sidecar as parsed JSON, or null when it is absent or unreadable — both mean "first run". */
  read(): NotifiedFile | null;
  /** `attempted` is REQUIRED on purpose: every write replaces the whole file, so a caller that
   *  forgets it erases every other notice's attempt. The type refuses that; case 16 pins what the
   *  list must still CONTAIN. */
  write(next: { seeded: boolean; notified: string[]; attempted: string[] }): void;
  /** The ledger, already parsed. Null when it could not be read. */
  tasks(): { tasks?: unknown } | null;
}

/**
 * One entry's identity. `askedAt` is written by the god once per ask and never changes; the index
 * disambiguates two asks on the same card in the same millisecond.
 *
 * WHY THE KEY IS ENOUGH, and what it rests on: card ids are unique. Checking that before trusting
 * it turned up two pairs that were NOT (`t-058`, `t-562q`, 2026-09-26) — entries on cards sharing
 * an id collapse into one key, and a key cannot separate two things the ledger calls the same
 * thing. Reported rather than worked around, and god fixed it at the root the same day (renamed
 * to `t-058b` / `t-562q2`; 940 cards, 940 unique ids). If duplicate ids ever come back, this key
 * degrades in the UNSAFE direction — one card's mark silencing another's notice — so that is the
 * thing to keep true, here or in whatever writes the ledger.
 */
export function entryKey(cardId: string, askedAt: string, index: number): string {
  return `${cardId}\u0000${askedAt}\u0000${index}`;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Every answered, undismissed entry in the ledger, with its identity. */
function answered(ledger: { tasks?: unknown } | null): Array<PendingNotice & { key: string }> {
  const rows = Array.isArray(ledger?.tasks) ? (ledger?.tasks as LedgerTask[]) : [];
  const out: Array<PendingNotice & { key: string }> = [];
  for (const t of rows) {
    const id = str(t?.id);
    if (!id || !Array.isArray(t?.humanQA)) continue;
    (t.humanQA as QAEntry[]).forEach((e, index) => {
      if (!e || typeof e !== 'object') return;
      const answer = str(e.a);
      if (!answer || str(e.dismissedAt)) return;
      const askedAt = str(e.askedAt);
      out.push({ id, title: str(t.title) || id, question: str(e.q), answer, askedAt, index,
        key: entryKey(id, askedAt, index) });
    });
  }
  return out;
}

/**
 * The notices this machine still owes the god, rebuilt from the ledger and the sidecar — the whole
 * point of the card, since after a restart the store starts empty.
 *
 * FIRST RUN SEEDS AND RETURNS NOTHING. That is the migration, and it is also what makes a lost
 * sidecar harmless.
 */
export function pendingNotices(deps: NotifiedDeps): PendingNotice[] {
  const ledger = deps.tasks();
  const rows = answered(ledger);
  const file = deps.read();
  if (!file || file.seeded !== true) {
    // A ledger that could not be read is NOT an empty ledger: seeding on it would mark nothing and
    // leave the sidecar claiming it had migrated, so the real entries would look pending forever
    // after. Refuse to seed rather than seed a lie.
    if (ledger === null) return [];
    // THE SEED MUST NOT SWALLOW AN ATTEMPT THIS MACHINE IS STILL MAKING. Measured on a brand-new
    // profile: answer a card, the notify fails (the attempt is recorded while `seeded` is still
    // false), restart — and a seed that marked everything answered as told erased the one notice
    // that was genuinely owed. So the migration marks the history told EXCEPT what is still being
    // tried, and those keys stay owed. Third time in this module that a rule needed guarding at its
    // second door (Angela's R1, markNotified's carry-through, this).
    const pending = keysOf(file?.attempted);
    deps.write({
      seeded: true,
      notified: rows.map((r) => r.key).filter((k) => !pending.has(k)),
      attempted: [...pending]
    });
    return rows.filter((r) => pending.has(r.key)).map(({ key: _key, ...notice }) => notice);
  }
  const told = keysOf(file.notified);
  // ATTEMPTED-HERE is the half that keeps this from inventing notices for answers this machine
  // never handled. An imported answer is in `rows` and in no list, and that is exactly the case
  // that must stay silent.
  const tried = keysOf(file.attempted);
  return rows.filter((r) => tried.has(r.key) && !told.has(r.key)).map(({ key: _key, ...notice }) => notice);
}

/**
 * Record that the god was told about this entry. Idempotent: telling twice writes one key, which is
 * what makes the retry button safe to press as often as someone likes.
 *
 * It also PRUNES keys whose entry is no longer in the ledger, so the file stays the size of the
 * open work and a card id that comes back cannot inherit an old mark. Pruning is skipped when the
 * ledger could not be read — a transient read failure must not be mistaken for "every card is
 * gone", which would re-notify everything at once.
 */
export function markNotified(deps: NotifiedDeps, cardId: string, askedAt: string, index: number): void {
  const file = deps.read();
  const ledger = deps.tasks();
  const live = ledger === null ? null : new Set(answered(ledger).map((r) => r.key));
  const had = keysOf(file?.notified);

  // IT CAN BE THE FIRST RUN HERE TOO, and getting that wrong turns this into the flood the seeding
  // exists to prevent (Angela's R1, measured on the real module). A sidecar deleted mid-session is
  // gone for BOTH functions; if the next thing that happens is a retry rather than a mount, writing
  // `seeded: true` with one key in it would tell the next start that everything else answered was
  // never announced — up to 130 invented notices on today's ledger. So the same rule applies:
  // seeding is what a first run does, whichever door it comes through.
  const firstRun = file?.seeded !== true;
  const tried = keysOf(file?.attempted);
  // …and the seeding through THIS door must not swallow an attempt either. Measured: on a new
  // profile, answer A (notify fails, attempt recorded while `seeded` is still false), then answer B
  // whose notify LANDS — this seed marked every live answered key as told, A included, and A's
  // notice was gone forever. Same exclusion as the seed in pendingNotices: the history is told, what
  // is still being tried is not. FOURTH time this rule needed its other door (see the header).
  if (firstRun && live !== null) for (const k of live) if (!tried.has(k)) had.add(k);
  had.add(entryKey(cardId, askedAt, index));   // this one WAS delivered, attempted or not

  const kept = live === null ? [...had] : [...had].filter((k) => live.has(k));
  // THE ATTEMPTS OF EVERY OTHER NOTICE HAVE TO SURVIVE THIS WRITE. Measured before it was written:
  // drop `attempted` here and telling ONE notice erases the attempt of all the others, so they stop
  // being owed — the same shape as Angela's R1, a rule guarded at one of its two doors.
  const triedKept = live === null ? [...tried] : [...tried].filter((k) => live.has(k));
  // A first run that could not read the ledger records the mark but does NOT claim to have
  // migrated: the next start with a readable ledger has to seed, or that same flood arrives late.
  deps.write({ seeded: !firstRun || live !== null, notified: kept, attempted: triedKept });
}

/**
 * Record that THIS machine tried to tell the god about this entry. Written when the answer is saved
 * and BEFORE the notify is awaited: a process killed mid-notify must still leave the attempt, since
 * that restart is the whole reason this file exists.
 *
 * It prunes exactly like `markNotified`, and for the same reason — and it leaves `seeded` and
 * `notified` alone, because recording an attempt is not a migration and is not a delivery.
 */
export function markAttempted(deps: NotifiedDeps, cardId: string, askedAt: string, index: number): void {
  const file = deps.read();
  const ledger = deps.tasks();
  const live = ledger === null ? null : new Set(answered(ledger).map((r) => r.key));
  const tried = keysOf(file?.attempted);
  tried.add(entryKey(cardId, askedAt, index));
  const kept = live === null ? [...tried] : [...tried].filter((k) => live.has(k));
  deps.write({ seeded: file?.seeded === true, notified: [...keysOf(file?.notified)], attempted: kept });
}
