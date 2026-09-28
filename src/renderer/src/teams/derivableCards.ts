/**
 * t-895 — which local cards the peer card's "Offload a task…" button may offer.
 *
 * WHY A SEAM AND NOT `parseTasks`: the kanban's own reader lives in `TasksKanban.tsx`, and
 * importing it here would drag the board, the Pro layouts and the markdown preview into the
 * sidebar for three fields. This reads the same ledger shape (`{ tasks: [...] }`) and keeps only
 * `id`, `title` and `status`, which is all a picker needs.
 *
 * WHAT IS LEFT OUT, and why only that: a `done` card. Offloading finished work is not a refusal
 * the operator can act on, it is a mistake with no sentence attached.
 *
 * WHAT IS DELIBERATELY KEPT IN: a card waiting on a human answer. `describeOffload` refuses it
 * under `human-qa` — "This card is waiting on an answer from you. Answer it first." — which is a
 * sentence that names the fix, and the operator can act on it from here. That is the opposite of
 * `offerablePeers`, which hides peers without orchestration consent: consent is a property of the
 * OTHER machine that this operator cannot change from this screen, so offering it would be
 * offering a dead end. A card of ours is not a dead end.
 */

export interface DerivableCard { id: string; title: string; status: string }

export function derivableCards(raw: unknown): DerivableCard[] {
  const list = (raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks))
    ? (raw as { tasks: unknown[] }).tasks
    : [];
  const cards: DerivableCard[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const card = entry as Record<string, unknown>;
    const id = typeof card.id === 'string' ? card.id.trim() : '';
    // No id, nothing to propose: `describeOffload` builds the proposal id from the card id, so a
    // card we cannot name is a proposal that cannot exist.
    if (!id) continue;
    const status = typeof card.status === 'string' ? card.status : 'todo';
    if (status === 'done') continue;
    cards.push({ id, title: typeof card.title === 'string' && card.title.trim() ? card.title : id, status });
  }
  return cards;
}
