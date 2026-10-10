/**
 * Non-destructive edits to the task ledger (`hive/tasks.json`).
 *
 * The ledger is a HAND-WRITTEN file: the god appends whatever fields a card
 * needs — `result` (the verbatim Slack reply posted back to the user), `repo`,
 * `scope`, `origin`, `deliverable`, `commit`, `blockedOn`, `notes` — none of
 * which the renderer's display model knows about. Several UI surfaces write the
 * ledger back after a small edit (answer a question, move a card, dismiss one),
 * and `hive:writeTasks` replaces the file wholesale. So any writer holding a
 * partial model of a card silently DELETED every field it didn't know about,
 * on EVERY card on the board, the moment the user touched one of them.
 *
 * Two rules fix that, and both live here so main and the renderer share them:
 *
 *   - `mergeTaskLedger` — the persistence-side backstop. A card the writer
 *     didn't fully describe keeps the fields it already had on disk.
 *   - `patchTaskInLedger` — the caller-side rule. Edit the RAW ledger entry
 *     rather than re-serializing a display model, so a normalizing parser can't
 *     overwrite a field it coerced (a string `priority` re-emitted as a number).
 *
 * Deletion deliberately still works: a card absent from the incoming list is
 * gone. Merging protects fields, never card membership.
 */

/** One raw ledger entry as it sits on disk — an object of unknown fields. */
type RawTask = Record<string, unknown>;

function isRawTask(value: unknown): value is RawTask {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** t-530e (D3): JSON with object keys sorted at every depth, so two serializations
 *  of the same id-less entry compare equal whatever their key order. */
function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v)
    ? v.map(sort)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]))
      : v;
  return JSON.stringify(sort(value));
}

function idOf(value: unknown): string | null {
  if (!isRawTask(value)) return null;
  return typeof value.id === 'string' && value.id ? value.id : null;
}

/**
 * Fold `incoming` over `existing`, matching cards by `id`.
 *
 * The result is `incoming` — its order, and its membership, so removing a card
 * from the list still deletes it. What survives the fold are the fields on the
 * matching on-disk card that `incoming` does not mention.
 *
 * A field the caller DOES send wins, including an explicit `null` — that's the
 * way to clear one. A shallow merge cannot express "delete this key", and it
 * shouldn't: writers here are partial models, so a missing key means "I don't
 * know about this", never "remove it".
 *
 * Entries without a string `id` (a malformed card the god hand-wrote) pass
 * through untouched — there is no key to merge them on, and dropping them would
 * lose data the same way this function exists to prevent.
 */
export function mergeTaskLedger(existing: unknown, incoming: unknown): unknown[] {
  const incomingList = Array.isArray(incoming) ? incoming : [];
  const existingList = Array.isArray(existing) ? existing : [];
  const byId = new Map<string, RawTask>();
  for (const entry of existingList) {
    const id = idOf(entry);
    if (id && !byId.has(id)) byId.set(id, entry as RawTask);
  }
  return incomingList.map((entry) => {
    const id = idOf(entry);
    if (!id) return entry;
    const prior = byId.get(id);
    return prior ? { ...prior, ...(entry as RawTask) } : entry;
  });
}

/**
 * t-530: rebase a pending write onto a ledger that changed underneath it.
 *
 * `base` is the ledger the write was merged against, `latest` is what is on
 * disk now (another writer landed in between), and `incoming` is this writer's
 * list. mergeTaskLedger alone takes membership from `incoming`, so a card the
 * other writer ADDED would vanish and a card it DELETED would come back. Feed
 * the result to mergeTaskLedger(latest, ·) and both writers' work survives:
 *   - a card that appeared since `base` stays (the other writer added it);
 *   - a card that disappeared since `base` stays gone (the other writer deleted it);
 *   - on a card both hold, a field this writer left as it was in `base` yields to
 *     the other writer's value, and a field this writer changed still wins.
 * A card `base` never had is this writer's own addition and is kept as sent.
 *
 * t-530d/t-530e: entries WITHOUT an id have no key, so they are matched by content,
 * as multisets of canonical JSON (keys sorted, so a re-serialization in another key
 * order is the same entry). A copy the other writer added (in `latest` beyond those
 * in `base`) is carried over, the way mergeTaskLedger lets them pass through; one
 * this writer dropped stays dropped; one this writer kept from `base` but the other
 * writer removed stays removed (D1), as a deletion does for a card.
 *
 * Declared limits:
 * - A card this writer changed and the other writer deleted stays deleted (the
 *   deletion wins).
 * - A field whose value only differs from `base` in key order counts as changed,
 *   so this writer's copy wins, as before t-530.
 * - An id-less entry has no identity (D2). The other writer's edit reads as "removed
 *   + added", so its version survives. If this writer edited the same entry too,
 *   both edited versions stay: nothing says they were one entry.
 */
export function rebaseTaskWrite(base: unknown, latest: unknown, incoming: unknown): unknown[] {
  const baseList = Array.isArray(base) ? base : [];
  const latestList = Array.isArray(latest) ? latest : [];
  const incomingList = Array.isArray(incoming) ? incoming : [];
  const baseById = new Map<string, RawTask>();
  for (const entry of baseList) {
    const id = idOf(entry);
    if (id && !baseById.has(id)) baseById.set(id, entry as RawTask);
  }
  const latestIds = new Set(latestList.map(idOf).filter((id): id is string => id !== null));
  const incomingIds = new Set(incomingList.map(idOf).filter((id): id is string => id !== null));
  const countBy = (list: unknown[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const e of list) {
      if (idOf(e)) continue;
      const k = canonicalJson(e);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const baseLeft = countBy(baseList);
  const latestLeft = countBy(latestList);
  const out: unknown[] = [];
  for (const entry of incomingList) {
    const id = idOf(entry);
    if (!id) {
      // t-530e (D1): an id-less copy this writer kept from base, which the other
      // writer has since removed, stays removed.
      const key = canonicalJson(entry);
      const inBase = baseLeft.get(key) ?? 0;
      if (inBase > 0) {
        baseLeft.set(key, inBase - 1);
        const inLatest = latestLeft.get(key) ?? 0;
        if (inLatest === 0) continue;
        latestLeft.set(key, inLatest - 1);
      }
      out.push(entry);
      continue;
    }
    const prior = baseById.get(id);
    if (!prior) { out.push(entry); continue; }
    if (!latestIds.has(id)) continue; // the other writer deleted it
    const changed: RawTask = { id };
    for (const [key, value] of Object.entries(entry as RawTask)) {
      if (key !== 'id' && JSON.stringify(value) !== JSON.stringify(prior[key])) changed[key] = value;
    }
    out.push(changed);
  }
  // Id-less entries: count the copies base already held, by content; any copy in
  // latest beyond that count is the other writer's addition. (Counting incoming
  // too would count a copy this writer kept twice.)
  const held = new Map<string, number>();
  for (const entry of baseList) {
    if (idOf(entry)) continue;
    const key = canonicalJson(entry);
    held.set(key, (held.get(key) ?? 0) + 1);
  }
  for (const entry of latestList) {
    const id = idOf(entry);
    if (id) {
      if (!baseById.has(id) && !incomingIds.has(id)) out.push(entry);
      continue;
    }
    const key = canonicalJson(entry);
    const n = held.get(key) ?? 0;
    if (n > 0) held.set(key, n - 1); else out.push(entry);
  }
  return out;
}

/**
 * Apply `patch` to one card in a RAW ledger array, leaving every other card —
 * and every other field of the patched card — byte-identical.
 *
 * This is what a UI edit should write. Re-serializing the display model instead
 * feeds the ledger a normalized card: `parseTasks` coerces a hand-written
 * `priority: "high"` to the number `3` and re-emits `dependsOn: []` for a card
 * that spells the key `deps`, and those coercions are real values, so they beat
 * `mergeTaskLedger` and land on disk. Patching the raw entry never produces
 * them in the first place.
 */
export function patchTaskInLedger(
  rawTasks: unknown,
  id: string,
  patch: Record<string, unknown>
): unknown[] {
  const list = Array.isArray(rawTasks) ? rawTasks : [];
  return list.map((entry) => (idOf(entry) === id ? { ...(entry as RawTask), ...patch } : entry));
}

/**
 * t-2006: stamp `doneAt` on the cards this write moves INTO `done`, and clear it
 * from any card that is not done.
 *
 * WHY HERE. "Every app path that moves a card to done" is a long list —
 * `addTask`, `patchTask`, the kanban's drag, the voice action, the Slack and
 * webhook done-observers, the wedge re-arm, a team task's response — and a rule
 * implemented at each of them is a rule that the next path forgets. Every one of
 * those paths ends in `writeTasks`, so the transform lives on that single choke
 * point and is applied to the MERGED result. Ban the mechanism, not the callers.
 *
 * WHY A TRANSITION AND NOT "any done card missing doneAt". The tempting version
 * — stamp every done card that lacks the field — is self-healing and wrong: it
 * would set `doneAt = now` on the hundreds of cards finished weeks ago, and
 * since archiving ages a card from `doneAt` first, every one of them would have
 * its seven-day clock RESET by this change. t-2004 archives 144 cards today;
 * that version would archive none of them. So a card already in `done` on disk
 * is left alone, and keeps being aged by the `max(updatedAt, createdAt)`
 * fallback it has always used. The field fills in going forward, as cards finish.
 *
 * `prior` is the ledger this write was merged against, read by id. A card with
 * NO prior is a card this write is creating: if it arrives already `done` that
 * is a transition into done, so it gets stamped.
 *
 * An incoming `doneAt` is never overwritten — "if absent" — so a caller (or the
 * god, by hand) can record the real completion time and this will not clobber it.
 *
 * CLEARING IS ABSOLUTE, not transitional: ANY non-done card carrying `doneAt`
 * loses it, whether or not it was done a moment ago. A `doneAt` on a card that
 * is not finished is stale by definition, it is the one state that would make
 * archiving age a card by a lie, and absolute clearing is idempotent — a
 * re-opened card cannot keep a stale stamp just because the write that re-opened
 * it went through some other path first.
 */
export function stampDoneAt(prior: unknown, merged: unknown[], nowIso: string): unknown[] {
  const priorStatus = new Map<string, unknown>();
  for (const entry of Array.isArray(prior) ? prior : []) {
    const id = idOf(entry);
    if (id && !priorStatus.has(id)) priorStatus.set(id, (entry as RawTask).status);
  }
  return merged.map((entry) => {
    if (!isRawTask(entry)) return entry;
    const done = entry.status === 'done';
    if (!done) {
      if (!('doneAt' in entry)) return entry;
      const { doneAt: _drop, ...rest } = entry;
      return rest;
    }
    if (entry.doneAt !== undefined) return entry;        // already recorded: never clobber
    const id = idOf(entry);
    // Already done on disk => not a transition => leave it to the age fallback.
    if (id !== null && priorStatus.get(id) === 'done') return entry;
    return { ...entry, doneAt: nowIso };
  });
}
