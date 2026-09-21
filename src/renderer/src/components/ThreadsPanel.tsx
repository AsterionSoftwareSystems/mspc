import { useEffect, useMemo, useRef, useState } from 'react';
import { whenVisible } from '@/hooks/whenVisible';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { useRtl } from '@/i18n/useDirection';
import { groupThreads, orderOf, stableThreadOrder, type HiveMessage } from './threadsOrder';
import { replyOutcome, clearSubmitted, type HiveSendReply } from './threadsReply';

/**
 * Human-readable threaded view of an agent's hive inbox. Groups messages by
 * `conversation`, renders each as a collapsible thread, and lets the human reply
 * inline (sent as the "human" sender via window.cth.hiveSend).
 */
export interface ThreadsPanelProps {
  agentId: string;
}

const ACT_COLOR: Record<string, string> = {
  request: 'var(--cth-peach)', inform: 'var(--cth-sky)', propose: 'var(--cth-lilac)',
  query: 'var(--cth-lemon)', agree: 'var(--cth-mint)', refuse: 'var(--cth-coral)', done: 'var(--cth-mint)'
};

export function ThreadsPanel({ agentId }: ThreadsPanelProps) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const [messages, setMessages] = useState<HiveMessage[]>([]);
  const [openThreads, setOpenThreads] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // Per-conversation, because one thread's send failing says nothing about another's.
  const [replyNotes, setReplyNotes] = useState<Record<string, string>>({});
  // t-669 fix (2): once a conversation has been rendered, its position is
  // frozen (see threadsOrder.ts) — this ref carries that position across
  // polls without forcing a re-render just to remember it.
  const previousOrderRef = useRef<string[]>([]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const inbox = await window.cth.hiveInbox(agentId);
        if (alive) setMessages(inbox);
      } catch { /* keep last good state */ }
    };
    load();
    const timer = setInterval(whenVisible(load), 3000); // t-516 C2
    return () => { alive = false; clearInterval(timer); };
  }, [agentId]);

  // Switching agents starts a fresh thread order — nothing from a different
  // agent's inbox should pin a position here.
  useEffect(() => {
    previousOrderRef.current = [];
  }, [agentId]);

  const threads = useMemo(() => {
    const fresh = groupThreads(messages, t('threads.noSubject'));
    const stabilized = stableThreadOrder(fresh, previousOrderRef.current);
    previousOrderRef.current = orderOf(stabilized);
    return stabilized;
  }, [messages, t]);

  /**
   * t-774 (1): `hiveSend` RESOLVES `{ ok: false }` on a refusal — it does not throw — so
   * the unconditional clear below it erased the reply on exactly the runs where it had
   * not been sent. The decision of what may clear a draft is in threadsReply.ts; both
   * failure shapes (a refusal that came back as a value, a bridge that rejected) land on
   * the same one, because to the person who typed it they are the same event.
   */
  const sendReply = async (last: HiveMessage) => {
    const raw = drafts[last.conversation] ?? '';
    const body = raw.trim();
    if (!body) return;
    let reply: HiveSendReply | null = null;
    try {
      reply = await window.cth.hiveSend({
        to: last.from, act: 'inform', conversation: last.conversation,
        in_reply_to: last.id, subject: 'Re: ' + last.subject, body
      }, 'human');
    } catch { /* a lost call is a failed send, handled as one below */ }
    const outcome = replyOutcome(reply, t('threads.replyFailed'));
    // Ryan H1: a failure writes NO draft state at all. Anything else — even writing back
    // what was read before the await — would overwrite edits made while the send was in
    // flight, here and in every other conversation.
    if (outcome.sent) setDrafts(clearSubmitted(last.conversation, raw));
    setReplyNotes(n => ({ ...n, [last.conversation]: outcome.note }));
  };

  if (threads.length === 0) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'var(--cth-paper-200)' }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--cth-ink-700)', textAlign: 'center', maxWidth: 280 }}>
          {t('threads.empty')}
        </p>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 'var(--cth-space-3)', background: 'var(--cth-paper-200)', display: 'flex', flexDirection: 'column', gap: 'var(--cth-space-3)' }}>
      {threads.map(thread => {
        const open = openThreads[thread.conversation] ?? true;
        const last = thread.messages[thread.messages.length - 1];
        return (
          <PixelPanel key={thread.conversation} variant="default" noPadding>
            <button
              onClick={() => setOpenThreads(s => ({ ...s, [thread.conversation]: !open }))}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
                padding: '6px 10px', border: 'none', cursor: 'pointer', background: 'var(--cth-cream-200)',
                fontFamily: 'var(--cth-font-display)', fontSize: 'var(--cth-text-display-sm)',
                lineHeight: '14px', color: 'var(--cth-ink-900)', boxShadow: 'inset 0 -1px 0 var(--cth-ink-900)'
              }}
            >
              <span style={{ width: 12, flexShrink: 0 }}>{open ? '▾' : '▸'}</span>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {thread.subject.toUpperCase()}
              </span>
              <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{thread.messages.length}</span>
            </button>

            {open && (
              <div style={{ padding: '8px 10px 10px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {thread.messages.map(m => {
                  const isExp = expanded[m.id];
                  const long = m.body.length > 120;
                  const shown = isExp || !long ? m.body : m.body.slice(0, 120) + '…';
                  return (
                    <div key={m.id} style={{ borderLeft: '2px solid var(--cth-ink-100)', paddingLeft: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 13, fontWeight: 700, color: 'var(--cth-ink-900)' }}>{m.from}</span>
                        <span style={{
                          fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px', padding: '0 6px',
                          background: 'var(--cth-cream-100)', boxShadow: `inset 0 0 0 1px ${ACT_COLOR[m.act] ?? 'var(--cth-ink-300)'}`,
                          color: 'var(--cth-ink-900)'
                        }}>{m.act}</span>
                        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--cth-ink-500)' }}>
                          {new Date(m.created_at).toLocaleString()}
                        </span>
                      </div>
                      <div dir={rtl ? 'auto' : undefined} style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 13, lineHeight: '18px', color: 'var(--cth-ink-700)', marginTop: 2, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                        {shown}
                        {long && (
                          <button
                            onClick={() => setExpanded(s => ({ ...s, [m.id]: !isExp }))}
                            style={{ marginLeft: 6, border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--cth-sky)', fontFamily: 'var(--cth-font-ui)', fontSize: 12, padding: 0 }}
                          >{isExp ? t('threads.less') : t('threads.more')}</button>
                        )}
                      </div>
                    </div>
                  );
                })}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                  <textarea
                    dir={rtl ? 'auto' : undefined}
                    value={drafts[thread.conversation] ?? ''}
                    onChange={e => setDrafts(d => ({ ...d, [thread.conversation]: e.target.value }))}
                    placeholder={t('threads.replyPlaceholder', { name: last.from })}
                    rows={2}
                    style={{
                      resize: 'vertical', width: '100%', boxSizing: 'border-box', padding: '6px 8px',
                      fontFamily: 'var(--cth-font-ui)', fontSize: 13, lineHeight: '18px',
                      color: 'var(--cth-ink-900)', background: 'var(--cth-cream-50)',
                      border: 'none', boxShadow: 'inset 0 0 0 2px var(--cth-ink-700)'
                    }}
                  />
                  {/* t-774 (1): the reply is still in the box above — this says why it is
                      still there. A note returned and drawn nowhere is what Ryan caught in
                      t-771, so it has a place in the markup and a hook to find it by. */}
                  {replyNotes[thread.conversation] && (
                    <div data-thread-reply-note style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-coral)', fontFamily: 'var(--cth-font-ui)' }}>
                      {replyNotes[thread.conversation]}
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <PixelButton size="sm" onClick={() => sendReply(last)} disabled={!(drafts[thread.conversation] ?? '').trim()}>
                      {t('threads.send')}
                    </PixelButton>
                  </div>
                </div>
              </div>
            )}
          </PixelPanel>
        );
      })}
    </div>
  );
}
