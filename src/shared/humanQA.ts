/**
 * t-2006 — the ONE rule for "does this card still have an open ask for the human".
 *
 * WHY IT IS ONE FUNCTION NOW. The same three-clause test lived in four places —
 * `TasksKanban.openQuestion`, `teamlink/offloadRequest.isOpenAsk`,
 * `index.adoptableWedgeCard` and `taskArchive.hasOpenHumanQA` — and they had
 * already drifted twice. `offloadRequest`'s own header records the last drift
 * (`!('a' in entry)` disagreed with the board, so a card the floor was showing
 * as waiting on the human could be shipped to another machine) and says the copy
 * exists because "main cannot import a renderer module". That reason does not
 * survive putting the rule in `src/shared`, which is what this module is: main,
 * the renderer and the archiver all import the same function, so there is
 * nothing left to drift.
 *
 * THE DECISION THIS ENCODES (god, t-2006, 2026-10-08): **a card in `done` has no
 * open asks.** Before, a done card with an ask that was never answered or
 * dismissed counted as open for ever — measured on the live ledger, 146 of 525
 * done cards — which meant t-2004's archiver held them on the board permanently,
 * not for a week. The product already had the precedent on its own books:
 * `main/wedgeAsk.ts` reads `status === 'done'` as the human saying "I know, stop
 * asking", i.e. a dismissal. This generalises that one site's rule to all of
 * them instead of leaving the product disagreeing with itself.
 *
 * HISTORY IS NEVER ALTERED. Nothing here writes. `humanQA` entries keep every
 * byte they had — the asks a done card collected stay on the card, readable for
 * ever. What changed is only how they are READ. That matters because the
 * alternative implementation of the same decision — stamping `dismissedAt` on
 * those 146 cards' entries — would have rewritten the human's own history to
 * say they dismissed something they never saw.
 */

/** One `humanQA` entry as it sits on disk: an ask, maybe an answer, maybe a dismissal. */
export interface AskEntry {
  q?: unknown;
  a?: unknown;
  askedAt?: unknown;
  answeredAt?: unknown;
  dismissedAt?: unknown;
}

/** The shape every caller has in common. `status` is read, never required: a
 *  caller holding only `{ humanQA }` still gets the entry-level rule. */
export interface AskCard {
  status?: unknown;
  humanQA?: unknown;
}

/**
 * Is THIS ENTRY an ask the human has neither answered nor dismissed?
 *
 * `!e.a` and not `!('a' in e)`: an entry with `a: ''` is unanswered, and reading
 * it as answered is the exact drift that let a card still showing on ASK ME be
 * offloaded (offloadRequest's N2). `dismissedAt` closes an ask as firmly as an
 * answer — the human said "not this one" — and on the live ledger it is the
 * commonest closure by far (100 dismissed against 16 answered).
 *
 * The `typeof e.q === 'string'` clause is load-bearing, not decoration: the
 * ledger is hand-written, and an entry with no question is not a question.
 */
export function isOpenAskEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const e = entry as AskEntry;
  return typeof e.q === 'string' && !e.a && !e.dismissedAt;
}

/** Is the card finished? The one status that closes its asks (see the header). */
export function isDoneCard(card: AskCard | null | undefined): boolean {
  return card?.status === 'done';
}

/**
 * The card's currently open ask, or `undefined`.
 *
 * NEWEST FIRST, because `TasksKanban.openQuestion` has always walked the array
 * backwards and the ASK ME board shows the latest thing the human was asked.
 * A done card has none, by the decision above.
 */
export function openAskOf<T extends AskEntry = AskEntry>(card: AskCard | null | undefined): T | undefined {
  if (!card || isDoneCard(card)) return undefined;
  const qa = card.humanQA;
  if (!Array.isArray(qa)) return undefined;
  for (let i = qa.length - 1; i >= 0; i--) {
    if (isOpenAskEntry(qa[i])) return qa[i] as T;
  }
  return undefined;
}

/** Does the card have any open ask? The card-level rule, for every gate that
 *  only needs the yes/no (archiving, offload safety, the wedge-card pile). */
export function hasOpenAsk(card: AskCard | null | undefined): boolean {
  return openAskOf(card) !== undefined;
}
