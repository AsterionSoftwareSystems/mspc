/**
 * t-588s S1 — Slack messages in the trigger ledger (trigger-history.json), gated like a webhook.
 *
 * Until now a Slack message that reached the hive was pushed live to the renderer and
 * never stored: there was nothing to list and nothing to hold. Here each accepted inbound
 * becomes a `source: 'slack'` row, and `slackMode` (a TriggerMode) decides whether it goes
 * to god now or waits for the operator's Approve. The default is 'allow-all' (god's Q1 on
 * t-588s): nothing changes silently for anyone already using Slack. Every post that reaches
 * a thread becomes an outbound row with the same correlationId (the thread_ts), so the
 * history tab pairs a request with its replies.
 *
 * Pure: the ledger writer and the redactor are handed in, so a test drives the real gate
 * without Electron.
 *
 * PRIVACY: body and title are redacted BEFORE they reach disk. A held message is replayed
 * from the ledger, so an Approved one reaches god redacted (the accepted trade-off). Never
 * stored: the bot token, the signing secret, `url_private`, the raw event. Files are kept
 * as LOCAL path/name/mimetype only.
 */
import { classifyInboundKind, isAutoAllowed, type TriggerHistoryEntry, type TriggerMode } from '../shared/triggers';
import type { TriggerHistoryInput } from './triggerHistory';

/** god's Q1 on t-588s: today's behaviour (every Slack message reaches god) until the user picks strict. */
export const DEFAULT_SLACK_MODE: TriggerMode = 'allow-all';

/** The configured mode, or the default for anything that is not a known mode. */
export function slackModeOf(v: unknown): TriggerMode {
  return v === 'strict' || v === 'allow-all' || v === 'communication-only' ? v : DEFAULT_SLACK_MODE;
}

export interface SlackLedgerDeps {
  /** null = the row did not reach disk (t-588s, Kelly's nit b). */
  append: (input: TriggerHistoryInput) => TriggerHistoryEntry | null;
  redact: (text: string) => string;
}

export interface SlackInboundForLedger {
  text: string;
  channel: string;
  ts: string;
  thread_ts: string;
  /** The sender's Slack user id (god's Q3: the id is the peer in v1; names need users:read). */
  user?: string;
  files?: { path: string; name: string; mimetype: string }[];
}

const titleOf = (s: string): string => (s.length > 80 ? `${s.slice(0, 79)}…` : s);

/**
 * Record one accepted inbound Slack message and say whether it may go to god now.
 * `dispatch: false` means it was held: the row is `pending` and nothing may be sent on.
 * `entry: null` means the row did not reach disk. Held AND unrecorded, the message exists nowhere;
 * it is still never sent on (strict promised nothing reaches the hive unapproved; god on t-588s),
 * so the caller must say so loudly. Allowed, it goes on as usual: the ledger never drops a live message.
 */
export function recordSlackInbound(
  msg: SlackInboundForLedger,
  mode: TriggerMode,
  deps: SlackLedgerDeps
): { entry: TriggerHistoryEntry | null; dispatch: boolean } {
  const body = deps.redact(msg.text);
  const kind = classifyInboundKind(body);
  const dispatch = isAutoAllowed(mode, kind);
  const files = (msg.files ?? []).map((f) => ({ path: f.path, name: f.name, mimetype: f.mimetype }));
  const entry = deps.append({
    source: 'slack',
    sourceId: msg.channel,
    sourceName: `#${msg.channel}`,
    direction: 'inbound',
    peer: msg.user || 'slack',
    title: titleOf(body),
    body,
    kind,
    decision: dispatch ? 'auto-allowed' : 'pending',
    correlationId: msg.thread_ts,
    slack: { channel: msg.channel, thread_ts: msg.thread_ts, ts: msg.ts, ...(files.length > 0 ? { files } : {}) }
  });
  return { entry, dispatch };
}

/** Record one post that REACHED a Slack thread (call it only on ok: true). */
export function recordSlackOutbound(
  post: { channel: string; thread_ts: string; text: string },
  deps: SlackLedgerDeps
): TriggerHistoryEntry | null {
  return deps.append({
    source: 'slack',
    sourceId: post.channel,
    sourceName: `#${post.channel}`,
    direction: 'outbound',
    peer: `#${post.channel}`,
    body: deps.redact(post.text),
    kind: 'communication',
    correlationId: post.thread_ts,
    slack: { channel: post.channel, thread_ts: post.thread_ts }
  });
}

/** What Approve hands back to the ONE Slack dispatch path (the renderer's
 *  slack:incomingMessage listener), rebuilt from a held row. null = not a usable Slack row. */
export function slackReplayOf(entry: TriggerHistoryEntry): SlackInboundForLedger | null {
  if (entry.source !== 'slack' || entry.direction !== 'inbound' || !entry.slack) return null;
  const { channel, thread_ts, ts, files } = entry.slack;
  return { text: entry.body, channel, thread_ts, ts: ts || thread_ts, ...(files && files.length > 0 ? { files } : {}) };
}
