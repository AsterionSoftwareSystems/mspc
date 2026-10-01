/**
 * t-951 — ONE "terminal is stuck" card per agent, not one per episode.
 *
 * t-758 keyed the card by the episode's `firstAt`, so every restart of an episode (an app restart,
 * the hourly compaction, an unverified delivery whose draft was "consumed" by a TUI that only
 * printed an error) opened a NEW card for the same cause: the human got 158 cards (angela 39,
 * Andy 108) for one unpaid Kimi subscription. This book is the per-agent memory the ledger alone
 * could not give: which card already speaks for this agent, how many episodes it has absorbed, and
 * whether a CONFIRMED delivery ('submitted') has reached the agent since — the only thing that
 * re-arms it so a later, separate wedge gets a card of its own.
 *
 * Persisted (a restart was one of the ways a new card was born), pure, no electron: index.ts gives
 * it a load/save pair. Holds ids and timestamps only, never screen text.
 */

export const WEDGE_CARD_PREFIX = 'ask-terminal-wedge-';

export interface WedgeAskEntry {
  /** The card that speaks for this agent until a confirmed delivery re-arms the book. */
  cardId: string;
  /** Distinct wedge episodes folded into that card (1 = the one that created it). */
  episodes: number;
  /** When the first of them started (epoch ms) — the card's "since". */
  since: number;
  /** `firstAt` of the latest episode counted: the same episode reported again changes nothing. */
  lastEpisode: number;
  /** A confirmed delivery reached the agent after this card: the next wedge opens a new one. */
  armed: boolean;
}

export type WedgeAskPlan =
  /** The episode this call reports is already on the card: no ledger write at all. */
  | { kind: 'same'; entry: WedgeAskEntry }
  /** No card speaks for this agent (never had one, or a confirmed delivery re-armed it). */
  | { kind: 'create'; entry: WedgeAskEntry }
  /** A new episode, same card: bump its counter instead of opening another. */
  | { kind: 'update'; entry: WedgeAskEntry };

export interface WedgeAskIo {
  load(): unknown;
  save(state: Record<string, WedgeAskEntry>): void;
}

/** A card that already exists in the ledger for this agent, found once when the book has no entry
 *  for it (the cards written before this fix): the newest one, and how many there were. */
export interface AdoptableCard { cardId: string; count: number; since: number }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function validEntry(v: unknown): WedgeAskEntry | null {
  if (!v || typeof v !== 'object') return null;
  const e = v as Record<string, unknown>;
  if (typeof e.cardId !== 'string' || !e.cardId.startsWith(WEDGE_CARD_PREFIX)) return null;
  if (!num(e.episodes) || e.episodes < 1 || !num(e.since) || !num(e.lastEpisode)) return null;
  return { cardId: e.cardId, episodes: Math.floor(e.episodes), since: e.since, lastEpisode: e.lastEpisode, armed: e.armed === true };
}

export class WedgeAskBook {
  private state: Record<string, WedgeAskEntry> | null = null;

  constructor(private readonly io: WedgeAskIo) {}

  /** Lazy: the file is read the first time a wedge or a confirmed delivery needs it. */
  private book(): Record<string, WedgeAskEntry> {
    if (this.state) return this.state;
    const out: Record<string, WedgeAskEntry> = {};
    let raw: unknown = null;
    try { raw = this.io.load(); } catch { /* unreadable = empty: the worst case is one more card */ }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
        const e = validEntry(v);
        if (e && Object.hasOwn(raw as object, id)) out[id] = e;
      }
    }
    this.state = out;
    return out;
  }

  private persist(): void {
    try { this.io.save({ ...this.book() }); } catch (e) {
      console.warn(`[wedge-ask] could not persist: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  entry(agentId: string): WedgeAskEntry | null {
    const b = this.book();
    return Object.hasOwn(b, agentId) ? { ...b[agentId] } : null;
  }

  /**
   * Record a wedge episode for `agentId` that started at `firstAt` and say what the ledger needs.
   * `adopt` is consulted only when the book has never seen this agent, so the cards that pile
   * already holds are folded into the newest of them instead of a 159th being opened.
   */
  plan(agentId: string, firstAt: number, adopt?: () => AdoptableCard | null): WedgeAskPlan {
    const b = this.book();
    const cur = Object.hasOwn(b, agentId) ? b[agentId] : undefined;
    if (cur && !cur.armed) {
      if (cur.lastEpisode === firstAt) return { kind: 'same', entry: { ...cur } };
      const next: WedgeAskEntry = { ...cur, episodes: cur.episodes + 1, lastEpisode: firstAt };
      b[agentId] = next;
      this.persist();
      return { kind: 'update', entry: { ...next } };
    }
    if (!cur && adopt) {
      const found = adopt();
      if (found) {
        const next: WedgeAskEntry = { cardId: found.cardId, episodes: found.count + 1, since: Math.min(found.since, firstAt), lastEpisode: firstAt, armed: false };
        b[agentId] = next;
        this.persist();
        return { kind: 'update', entry: { ...next } };
      }
    }
    const next: WedgeAskEntry = { cardId: `${WEDGE_CARD_PREFIX}${agentId}-${firstAt}`, episodes: 1, since: firstAt, lastEpisode: firstAt, armed: false };
    b[agentId] = next;
    this.persist();
    return { kind: 'create', entry: { ...next } };
  }

  /** A confirmed delivery reached the agent. Returns the card it re-armed (so the caller can close
   *  it), or null when there was nothing to re-arm — the common case, decided without any I/O
   *  beyond the first lazy load. */
  rearm(agentId: string): string | null {
    const b = this.book();
    const cur = Object.hasOwn(b, agentId) ? b[agentId] : undefined;
    if (!cur || cur.armed) return null;
    b[agentId] = { ...cur, armed: true };
    this.persist();
    return cur.cardId;
  }
}

/** The agent a wedge card speaks for: `ask-terminal-wedge-<agentId>-<firstAt>`. Agent ids carry
 *  dashes themselves (`stanley-mthkru0l`), so only the trailing number is the episode. */
export function wedgeCardAgent(cardId: unknown): string | null {
  if (typeof cardId !== 'string' || !cardId.startsWith(WEDGE_CARD_PREFIX)) return null;
  const m = /^(.+)-(\d+)$/.exec(cardId.slice(WEDGE_CARD_PREFIX.length));
  return m ? m[1] : null;
}

/** Whether a renderer patch to a wedge card is the human answering it, or dismissing its question /
 *  closing it by hand — each one is the human saying "I know; stop asking" — or neither (null). */
export function humanWedgeResponse(patch: unknown): 'answered' | 'dismissed' | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const p = patch as { status?: unknown; humanQA?: unknown };
  const qa = Array.isArray(p.humanQA) ? p.humanQA.filter((e): e is Record<string, unknown> => !!e && typeof e === 'object') : [];
  if (qa.some((e) => typeof e.a === 'string' && e.a.trim() !== '')) return 'answered';
  if (p.status === 'done' || qa.some((e) => typeof e.dismissedAt === 'string')) return 'dismissed';
  return null;
}

/** The card's own words for what it has absorbed (t-951 (4)): how many times, since when. */
export function wedgeCardText(name: string, agentId: string, reason: string, entry: WedgeAskEntry): { title: string; description: string } {
  const since = new Date(entry.since).toISOString();
  const times = entry.episodes === 1 ? 'once' : `${entry.episodes} times`;
  return {
    title: entry.episodes === 1
      ? `${name}'s terminal is stuck`
      : `${name}'s terminal is stuck (${entry.episodes} times since ${since})`,
    description: `Delivery to ${name} (${agentId}) has been refused ${times} since ${since}`
      + ` with no confirmed delivery in between. Latest: ${reason}.`
      + ' Answering or dismissing this card pauses automatic delivery to this agent until you resume it'
      + ' (the agent\'s "Resume" button); no further card is opened for it meanwhile.'
  };
}
