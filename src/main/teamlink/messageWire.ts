/**
 * t-916 TIP 2 — a plain message between paired teams.
 *
 * THE HOLE THIS FILLS, measured in t-912 against the shipped 0.4.658: the only thing that ever
 * crossed the wire between two paired machines was a fully-formed `task_request`. The route
 * extension bails with `if (!peer || !task) return false`, and `task` comes from
 * `parseTaskRouteMetadata`, which requires the body to be JSON carrying a complete `team_task`
 * (workflow_id, card, verification, budget ceiling, deadline…). A message a person typed is not
 * that, so it fell through to the core's unknown-recipient path and the operator was told the peer
 * **did not exist** — about a peer that was paired, consenting and seen minutes earlier. Ten days of
 * one machine's log contained zero envelopes and zero `michael@` recipients: not one send had ever
 * been able to leave.
 *
 * So this module answers the two questions a plain message needs, and keeps them pure so they are
 * testable without a socket, a screen or a signing key:
 *
 *   - `parseTeamAddress`: is `<agent>@<team_id>` well formed, and which team is it for?
 *   - `buildMessagePayload`: what goes on the wire, within the envelope's own limits.
 *
 * WHAT IS DELIBERATELY NOT HERE: signing, queueing and the gates. Those belong to the caller that
 * already owns them for task requests — this file decides, it does not transport.
 */

/**
 * Matches the reserved remote namespace the core recognises: `<agent>@<team_id>`.
 *
 * The halves are `*` and not `+` on purpose. With `+`, `@team` and `agent@` fail the match and
 * collapse into `not-a-team-address` — and the two named reasons below become UNREACHABLE, which is
 * dead code wearing the clothes of a feature (the same shape as t-898's unreachable summary rule).
 * Keeping them matchable means a typo gets the sentence it deserves: `kelly` is simply not ours to
 * route, while `@team` is an address someone got wrong and should be told about.
 */
const ADDRESS = /^([^@\s]*)@([^@\s]*)$/;

export type TeamAddressParse =
  | { ok: true; agent: string; team: string }
  | { ok: false; reason: 'not-a-team-address' | 'agent-empty' | 'team-empty' };

/**
 * Split an address a person typed. The failures are NAMED rather than collapsed into one, because
 * each one wants a different sentence: a local id is not an error at all (it is simply not for us),
 * while `@team` or `agent@` is a typo worth saying out loud.
 */
export function parseTeamAddress(raw: string): TeamAddressParse {
  const trimmed = String(raw ?? '').trim();
  const m = ADDRESS.exec(trimmed);
  if (!m) return { ok: false, reason: 'not-a-team-address' };
  const agent = m[1].trim(), team = m[2].trim();
  if (!agent) return { ok: false, reason: 'agent-empty' };
  if (!team) return { ok: false, reason: 'team-empty' };
  return { ok: true, agent, team };
}

/** The reason a message could not be sent. Every one of these reaches the sender as words. */
export type MessageRefusal =
  | 'not-a-team-address'   // not `<agent>@<team>` — not ours to route
  | 'agent-empty'
  | 'team-empty'
  | 'unknown-team'         // the id is well formed but nobody is paired under it
  | 'no-consent'           // paired, but this peer may not be talked to
  | 'comm-off'             // a local switch is off
  | 'emergency-stop'
  | 'body-too-large'
  | 'rate-limited';

export interface MessagePayload {
  from: string;
  to: string;
  subject: string;
  body: string;
  conversation: string;
}

/**
 * The envelope's own per-string ceiling (`MAX_STRING_BYTES`) is 16 KiB; this is the same number,
 * duplicated for the process-boundary reason the other teamlink constants are duplicated, and pinned
 * against the real one by the test. Refusing here rather than at `signEnvelope` matters: a body
 * rejected after signing has already consumed a sequence number and a queue slot.
 */
export const MAX_MESSAGE_BODY_BYTES = 16 * 1024;

/**
 * t-916 2g: the `project` a plain message rides under.
 *
 * The envelope requires a PROJECT_ID-shaped string and a message belongs to no repository, so it
 * gets a constant, honest one rather than an empty string — empty is what made every signature
 * fail (Ryan's H1). A named constant instead of a literal at the call site so the value the wire
 * carries is greppable from both ends.
 */
export const TEAM_MESSAGE_PROJECT = 'teams-message';

/** How many messages one peer may be sent per window, so a loop cannot flood a paired machine. */
export const MESSAGE_RATE_PER_PEER = 30;
export const MESSAGE_RATE_WINDOW_MS = 60_000;

export type MessageBuild =
  | { ok: true; payload: MessagePayload }
  | { ok: false; reason: MessageRefusal };

/**
 * Build what goes on the wire. `from` is stamped with OUR team so the receiving floor can show
 * provenance without trusting the body, and `conversation` is carried through so a reply threads
 * where a human expects it.
 */
export function buildMessagePayload(args: {
  fromAgent: string;
  selfTeam: string;
  to: string;
  subject?: string;
  body: string;
  conversation?: string;
}): MessageBuild {
  const target = parseTeamAddress(args.to);
  if (!target.ok) return { ok: false, reason: target.reason };
  if (Buffer.byteLength(args.body, 'utf8') > MAX_MESSAGE_BODY_BYTES) {
    return { ok: false, reason: 'body-too-large' };
  }
  return { ok: true, payload: {
    from: `${args.fromAgent}@${args.selfTeam}`,
    to: `${target.agent}@${target.team}`,
    subject: args.subject ?? '',
    body: args.body,
    conversation: args.conversation && args.conversation.trim() ? args.conversation.trim() : 'teams'
  } };
}

/**
 * A fixed-window counter per peer. Deliberately not a sliding window: the point is a cheap ceiling
 * on a runaway sender, and a fixed window cannot be starved by its own bookkeeping. `now` is a
 * parameter so the rule is testable without waiting a minute.
 */
export class MessageRate {
  private windows = new Map<string, { startedAt: number; count: number }>();

  constructor(
    private readonly limit = MESSAGE_RATE_PER_PEER,
    private readonly windowMs = MESSAGE_RATE_WINDOW_MS
  ) {}

  /** True when this send is allowed, and counts it. False means refuse with `rate-limited`. */
  take(team: string, now: number): boolean {
    const current = this.windows.get(team);
    if (!current || now - current.startedAt >= this.windowMs) {
      this.windows.set(team, { startedAt: now, count: 1 });
      return true;
    }
    if (current.count >= this.limit) return false;
    current.count += 1;
    return true;
  }

  /** Forget a peer entirely — used when a peer is unpaired, so a new pairing starts clean. */
  forget(team: string): void {
    this.windows.delete(team);
  }
}

/** The copy key for a refusal. Split out so the mapping is pinnable without rendering anything. */
export function messageRefusalKey(reason: MessageRefusal): string {
  switch (reason) {
    case 'not-a-team-address': return 'teams.sendNotTeamAddress';
    case 'agent-empty': return 'teams.sendAgentEmpty';
    case 'team-empty': return 'teams.sendTeamEmpty';
    case 'unknown-team': return 'teams.sendUnknownTeam';
    case 'no-consent': return 'teams.sendNoConsent';
    case 'comm-off': return 'teams.sendCommOff';
    case 'emergency-stop': return 'teams.sendEmergencyStop';
    case 'body-too-large': return 'teams.sendBodyTooLarge';
    case 'rate-limited': return 'teams.sendRateLimited';
  }
}


/**
 * t-916 2g (Kelly's reading note) — a bounded memory of envelopes already delivered.
 *
 * The first version was a plain `Set` with a comment claiming it was "bounded by the rate ceiling".
 * That was wrong and she caught it: the ceiling bounds the RATE, not the total, so at 30/min/peer
 * the set grows by roughly 43k keys per peer per day and never shrinks while the layer lives. A
 * comment asserting a bound that does not exist is worse than no comment, because it stops the
 * next reader from checking.
 *
 * A cap with oldest-first eviction is the right shape rather than a time window: what this
 * defends against is a RETRY, which follows its original by seconds, so the useful memory is
 * "recent" and not "long". Evicting the oldest key can only ever re-admit an envelope old enough
 * that `CAP` newer ones arrived from that peer in the meantime — by then a duplicate delivery is
 * indistinguishable from a genuine resend of stale content, and both are rare.
 */
export const SEEN_ENVELOPE_CAP = 512;

export class RecentEnvelopes {
  private readonly order: string[] = [];
  private readonly keys = new Set<string>();

  constructor(private readonly cap = SEEN_ENVELOPE_CAP, seed: readonly string[] = []) {
    for (const key of seed) this.add(key);
  }

  /** Oldest first, so it can be written and re-seeded in the same order. */
  list(): string[] { return [...this.order]; }

  has(key: string): boolean { return this.keys.has(key); }

  add(key: string): void {
    if (this.keys.has(key)) return;
    this.keys.add(key);
    this.order.push(key);
    while (this.order.length > this.cap) {
      const oldest = this.order.shift();
      if (oldest !== undefined) this.keys.delete(oldest);
    }
  }

  /** For tests and for anyone wondering whether the bound is real. */
  get size(): number { return this.keys.size; }
}


/**
 * t-916 2i (Ryan's R3, first half) — the delivered-envelope memory, across a layer restart.
 *
 * Measured by him: the ids lived only in memory, so restarting the layer and letting the peer retry
 * wrote a SECOND file for an envelope already delivered. A dedupe that forgets is a dedupe that
 * does not hold the only promise it makes.
 *
 * Kept as a plain id list rather than anything richer, and pruned to the same cap the in-memory set
 * uses: this file exists to answer one boolean about recent envelopes, and every field it does not
 * carry is a field that cannot go stale or leak. No bodies, no subjects, no addresses — a duplicate
 * check needs none of them.
 */
export interface SeenEnvelopeFile { ids: string[] }

/** Parse defensively: an unreadable or hand-edited file must degrade to "remember nothing", never
 *  throw on a delivery path. Forgetting risks one duplicate; throwing loses the message. */
export function parseSeenEnvelopes(raw: unknown, cap = SEEN_ENVELOPE_CAP): string[] {
  const file = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as { ids?: unknown } : null;
  const ids = Array.isArray(file?.ids) ? file.ids : [];
  const clean = ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < 200);
  return clean.slice(Math.max(0, clean.length - cap));   // keep the NEWEST, drop the oldest
}

/** What to write back, pruned. Newest last, so `slice` above keeps the right end. */
export function serializeSeenEnvelopes(ids: readonly string[], cap = SEEN_ENVELOPE_CAP): SeenEnvelopeFile {
  return { ids: ids.slice(Math.max(0, ids.length - cap)) };
}
