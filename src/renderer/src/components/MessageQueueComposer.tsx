import { ClipboardEvent, DragEvent, KeyboardEvent, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { PixelButton } from './PixelButton';
import { Icon } from './Icon';
import { useStore, type Agent, type QueuedMessage } from '@/store/store';
import { whenVisible } from '@/hooks/whenVisible';
import { clearTerminalDraft, dismissTerminalPicker, terminalAutomationBlockFor } from './terminalPool';
import type { TerminalAutomationBlock } from './terminalAutomation';
import { freeflowRecorder, useFreeflow } from '@/freeflow/recorder';
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  getTerminalFontSize,
  setTerminalFontSize,
  useTerminalFontSize
} from './terminalFontSize';
import { isComposingKey } from '@shared/imeGuard';
import { useRtl } from '@/i18n/useDirection';
import { holdKeyVariant } from '@/i18n/platformCopy';
import { useAppSkin } from '@/design/skin';

const EMPTY_QUEUE: QueuedMessage[] = [];

/** t-557 S2 (Pro docked): the terminal's zoom control moves here — same look as
 *  PtyTerminalView's zoomBtnStyle, so the − {px} + reads identically wherever it
 *  lands. */
const zoomBtnStyle: CSSProperties = {
  width: 18,
  height: 18,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontFamily: 'var(--cth-font-ui)',
  fontSize: 12,
  lineHeight: 1,
  color: 'var(--cth-ink-700)',
  background: 'var(--cth-paper-100)',
  border: '1px solid var(--cth-ink-300)',
  cursor: 'pointer',
  padding: 0
};

/** t-508 (Pro only): the same 0.5.2 micro-label as the Pro roster's section
 *  headers (FullscreenTerminal's PRO_MICRO_LABEL, sec-01/sec-19), so COLA reads
 *  as the composer card's own label. */
const PRO_MICRO_LABEL: CSSProperties = {
  fontFamily: 'var(--cth-font-ui)', fontSize: 11, fontWeight: 600,
  lineHeight: '16px', letterSpacing: '0.06em', textTransform: 'uppercase',
  color: 'var(--cth-ink-500)'
};

/** t-508 (Pro only): the composer becomes ONE soft card (0.5.2 sec-19, t-505
 *  card tokens): label, queue, field and every action inside the same edge.
 *  Office renders its children bare, so its markup does not change. */
function ComposerCard({ pro, children }: { pro: boolean; children: ReactNode }) {
  const [focused, setFocused] = useState(false);
  if (!pro) return <>{children}</>;
  return (
    <div
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}
      style={{
        display: 'flex', flexDirection: 'column', gap: 6,
        // t-641 #2 (Nicolás): the composer box must line up with the terminal above it.
        // The terminal's xterm host sits at '0 8px' (PtyTerminalView) and this composer's
        // own wrapper already adds 8px, so the card's extra 10px pushed the field's edge
        // to 18px — the mismatch he marked. Vertical padding is unchanged.
        // t-697 (Nicolás): but ZERO side padding put the field's text and the outermost controls
        // (files, Send) exactly ON this card's 1px ring — measured in the real app, inset 0px at both
        // edges, with nothing actually overflowing — which reads as the composer being cut off. Both
        // asks hold at once only by SPLITTING the 8px: the wrapper gives 4 (see MessageQueueComposer's
        // own padding) and the card 4, so the text still starts 8px in, level with the terminal's, and
        // every control sits 4px inside the ring. Keep the two halves summing to the terminal's inset.
        padding: '8px 4px',
        background: 'var(--cth-surface-card)',
        // The field inside drops its own ring, so focus shows on the card: the
        // same 2px ink-700 that .cth-input:focus draws.
        boxShadow: focused ? 'inset 0 0 0 2px var(--cth-ink-700)' : 'inset 0 0 0 1px var(--cth-border-hairline)',
        borderRadius: 'var(--cth-radius-sm)'
      }}
    >{children}</div>
  );
}

/** A file/image attached to the draft. Travels to the agent as a PATH it Reads. */
interface Attachment {
  path: string;
  name: string;
}

// Prepended (only to the enqueued value, never the visible draft) when the

export interface MessageQueueComposerProps {
  agent: Agent;
  /** t-541 (Pro): one control placed beside Send; FullscreenTerminal hands it
   *  "talk" for a focused worker (Nicolás's markup #2, G2). Office never passes it. */
  trailing?: ReactNode;
  /** t-557 S2 (Pro docked): host the terminal's − {px} + font-size control as a
   *  discreet left item in the control row. The docked callers (AgentDetailPanel,
   *  CommandCenterPanel not-fullscreen) pass it, because their terminal hides its
   *  own toolbar; FullscreenTerminal does NOT (its terminal keeps the toolbar
   *  zoom), so the control is never duplicated. Office/Chill never see it. */
  zoomInline?: boolean;
}

/**
 * Lets the user keep messaging an agent whose terminal is mid-run. Typed
 * messages park in a per-agent queue and are submitted to the agent's Claude
 * TUI one-by-one as soon as it goes idle (see useHive's flush loop).
 */
export function MessageQueueComposer({ agent, trailing, zoomInline }: MessageQueueComposerProps) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const skin = useAppSkin();
  const pro = skin === 'professional';
  const queue = useStore((s) => s.messageQueues[agent.id]) ?? EMPTY_QUEUE;
  const enqueueMessage = useStore((s) => s.enqueueMessage);
  const removeQueuedMessage = useStore((s) => s.removeQueuedMessage);
  const releaseQueuedMessage = useStore((s) => s.releaseQueuedMessage);
  const clearQueue = useStore((s) => s.clearQueue);

  // Draft lives in the store, keyed by agent — switching agents remounts this
  // component, and component-local state would silently eat the typed text.
  const text = useStore((s) => s.drafts[agent.id] ?? '');
  const setDraft = useStore((s) => s.setDraft);
  // t-559 S5: an Agents-page Prompt asks THIS agent's composer to take focus, once. The
  // focus waits a frame, so the terminal beside it has attached in the same commit.
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const focusRequest = useStore((s) => s.composerFocusRequest);
  const consumeComposerFocus = useStore((s) => s.consumeComposerFocus);
  useEffect(() => {
    if (!focusRequest || focusRequest.agentId !== agent.id) return;
    const { seq } = focusRequest;
    const raf = requestAnimationFrame(() => {
      composerRef.current?.focus();
      consumeComposerFocus(seq);
    });
    return () => cancelAnimationFrame(raf);
  }, [focusRequest, agent.id, consumeComposerFocus]);
  const setText = (t: string) => setDraft(agent.id, t);

  // Free Flow voice dictation (entry point A). The mic button shows only when the
  // feature is enabled in Settings; a transcript is appended to this draft for
  // review before sending (never auto-sent). When enabled but no Groq key is set,
  // the button stays VISIBLE but DISABLED with a tooltip pointing to Settings
  // (hasGroqKey is boolean presence only — the key value never reaches the store).
  const freeflowEnabled = useStore((s) => s.freeflowEnabled);
  const hasGroqKey = useStore((s) => s.hasGroqKey);
  const ff = useFreeflow();
  const ffMine = ff.targetAgentId === agent.id;
  const ffHint = !freeflowEnabled
    ? null
    : ffMine && ff.status === 'recording'
    ? t('queueComposer.recording')
    : ffMine && ff.status === 'transcribing'
    ? t('queueComposer.transcribing')
    : ff.error && (ffMine || ff.targetAgentId === null)
    ? `${t('queueComposer.voice')}: ${ff.error}`
    : null;

  // The draft box is the terminal's twin — it should read at the same size the
  // agent's output does, at every zoom level.
  const composerFontSize = useTerminalFontSize();
  const composerLineHeight = Math.round(composerFontSize * 1.4);

  // t-557 S2 (Pro docked): the − {px} + control moved off the terminal's toolbar
  // into this composer's row. It writes the SAME shared font size the terminal
  // reads, so the terminal and this box scale together. Keyboard Cmd +/-/0 keeps
  // working through PtyTerminalView's own global listener (mounted right beside
  // this composer), so no second key handler is added here.
  const zoomFont = (delta: number) => setTerminalFontSize(getTerminalFontSize() + delta);
  const resetZoomFont = () => setTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE);
  const showInlineZoom = pro && !!zoomInline;

  const idle = agent.status === 'idle';

  // Only the god/Michael agent gets the delegation toggle. Default OFF.

  // Files/images staged for the next message. Component-local: switching agents
  // remounts this component, so attachments are cleared on tab switch (drafts
  // persist in the store, attachments deliberately don't carry over).
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragOver, setDragOver] = useState(false);

  const addAttachments = (incoming: Attachment[]) =>
    setAttachments((prev) => {
      const seen = new Set(prev.map((a) => a.path));
      const fresh = incoming.filter((a) => a.path && !seen.has(a.path));
      return fresh.length ? [...prev, ...fresh] : prev;
    });

  const removeAttachment = (path: string) =>
    setAttachments((prev) => prev.filter((a) => a.path !== path));

  // '+' button → OS picker (images group + all files).
  const pickFiles = async () => {
    const res = await window.cth.attachFiles();
    if (res.ok) addAttachments(res.files);
  };

  // Drop files onto the composer → resolve each to its absolute path.
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const dropped = Array.from(e.dataTransfer?.files ?? []);
    if (!dropped.length) return;
    const atts = dropped
      .map((f) => ({ path: window.cth.pathForFile(f), name: f.name }))
      .filter((a) => a.path);
    if (atts.length) addAttachments(atts);
  };

  // Paste a screenshot (no path → persist the native clipboard image to a temp
  // file) or paste files copied from the OS file manager (carry a real path).
  const onPaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const hasImage = items.some((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (hasImage) {
      e.preventDefault();
      const res = await window.cth.saveClipboardImage();
      if (res.ok) addAttachments([res.file]);
      return;
    }
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length) {
      const atts = files
        .map((f) => ({ path: window.cth.pathForFile(f), name: f.name }))
        .filter((a) => a.path);
      if (atts.length) {
        e.preventDefault();
        addAttachments(atts);
      }
    }
  };

  const canSend = !!text.trim() || attachments.length > 0;

  const queueIt = () => {
    if (!canSend) return;
    // Prepend an "Attached files:" block using the same path-based convention as
    // the Slack inbound path (useHive.ts) so agents Read the files directly.
    const body = attachments.length
      ? (text.trim()
          ? `${text}\n\nAttached files:\n`
          : 'Attached files:\n') + attachments.map((a) => `- ${a.path} (${a.name})`).join('\n')
      : text;
    enqueueMessage(agent.id, body);
    // Counted HERE, at the composer's submit, and NOT inside enqueueMessage:
    // that store action is also how work orders, Slack inbound, nudges and
    // compact commands reach an agent, and none of those is a person sending a
    // message. Past the isComposingKey guard in onKey, so an IME candidate
    // Enter never counts. (TELEMETRY.md → message_sent)
    void window.cth.trackMessageSent('composer');
    setText('');
    setAttachments([]);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      queueIt();
    }
  };

  // Delivery can be held back by the agent's own terminal (a half-typed draft or
  // an open slash-command picker owns the prompt). That used to be invisible —
  // the hint claimed it was sending while nothing moved — so poll it and say so.
  // Poll whenever something is queued, busy or not: a busy agent is exactly when
  // a user might have half-typed in the terminal above, and it is when the queue
  // is in use — so the hold must be reported then, not only once the agent idles.
  const block = useTerminalBlock(agent.ptyId, queue.length > 0);

  // Floor-wide auto-delivery pause (Command Center switch) also holds the queue.
  // Without saying so — and without the per-row "send now" override — messages
  // look permanently stuck with no explanation and no escape hatch.
  const deliveryPaused = useDeliveryPaused(agent.id, queue.length > 0);

  const statusHint = queue.length === 0
    ? null
    : block === 'draft'
    ? t('queueComposer.heldDraft', { name: agent.name })
    : block === 'picker'
    ? t('queueComposer.heldPicker', { name: agent.name })
    : block === 'exited'
    ? t('queueComposer.heldExited', { name: agent.name })
    : !idle
    ? t('queueComposer.busyQueued', { name: agent.name, count: queue.length })
    : deliveryPaused && !queue[0]?.manual
    ? t('queueComposer.heldFloor')
    : t('queueComposer.sendingOneByOne', { name: agent.name });

  // t-641 #1: resolved ONCE. The inline hint both shows this text and repeats it as its own
  // title (the control row may ellipsize it), and t-521's guard requires the key to appear
  // exactly once in this file — two t() calls would be a real duplicate, not a stale literal.
  const deliveryHint = t('queueComposer.deliveryHint', { name: agent.name });

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); if (!dragOver) setDragOver(true); }}
      onDragLeave={(e) => {
        // Only clear when the cursor actually leaves the composer, not on child enter.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={onDrop}
      style={{
        flexShrink: 0,
        // t-505 stage 2: docked "carta blanca" (t-504 jim §A.5, sec-19) — flush
        // to the bottom edge, so no radius is invented for it (none was
        // measured); background + the top edge's own hairline swap under Pro.
        borderTop: skin === 'professional' ? '1px solid var(--cth-border-hairline)' : '1px solid var(--cth-ink-700)',
        background: skin === 'professional' ? 'var(--cth-surface-card)' : 'var(--cth-cream-100)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        // t-697: under Pro the side 8px is split with ComposerCard (4 here + 4 there) so the card's ring
        // clears the field and its controls while the text stays level with the terminal. Office has no
        // card, so it keeps the whole 8 — its markup does not change.
        padding: pro ? '8px 4px' : 8,
        boxShadow: dragOver ? 'inset 0 0 0 2px var(--cth-lilac)' : undefined
      }}>
      <ComposerCard pro={pro}>
      {dragOver && (
        <span style={{
          fontFamily: 'var(--cth-font-display)', fontSize: 9, lineHeight: '12px',
          color: 'var(--cth-ink-700)', textAlign: 'center'
        }}>{t('queueComposer.dropToAttach')}</span>
      )}
      {/* Header: label, count, status, clear-all */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {/* t-557 S2 (Pro): the "QUEUE" micro-label read as the composer card's own
            title (the "composer" label in Nicolás's markup) — dropped in Pro. The
            count badge, status hint and clear-all below are untouched. Office/Chill
            keep the label (same literals as before → byte-identical). */}
        {!pro && <span style={{
          fontFamily: 'var(--cth-font-display)',
          fontSize: 9, lineHeight: '12px',
          color: 'var(--cth-ink-700)'
        }}>{t('queueComposer.queue')}</span>}
        {queue.length > 0 && (
          <span style={{
            fontSize: 11, padding: '1px 6px 0',
            background: 'var(--cth-cream-200)',
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
            fontFamily: 'var(--cth-font-ui)', color: 'var(--cth-ink-900)'
          }}>{queue.length}</span>
        )}
        {statusHint && (
          <span
            title={deliveryPaused && !queue[0]?.manual
              ? t('queueComposer.pausedTitle')
              : statusHint}
            style={{
              fontSize: 12,
              color: idle ? 'var(--cth-ink-700)' : 'var(--cth-ink-500)',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
            }}
          >{statusHint}</span>
        )}
        {(block === 'draft' || block === 'picker') && agent.ptyId && (
          <button
            onClick={() => {
              // A picker and a draft are unblocked by different keys: Escape
              // closes the picker, Ctrl-U kills the input line. Sending Ctrl-U
              // at a picker leaves it open while telling automation the prompt
              // is free, which is how a queued message ends up typed into a
              // menu and marked delivered.
              if (block === 'picker') { dismissTerminalPicker(agent.ptyId!); return; }
              // Keep whatever was on the prompt — it lands in this composer so
              // the user can send it properly instead of losing it to Ctrl-U.
              const discarded = clearTerminalDraft(agent.ptyId!);
              if (discarded.trim()) setText(text ? `${text}\n${discarded}` : discarded);
            }}
            title={block === 'picker' ? t('queueComposer.closePickerTitle') : t('queueComposer.recoverPromptTitle')}
            className="cth-hoverable"
            style={{
              border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
              fontFamily: 'var(--cth-font-ui)', fontSize: 12,
              color: 'var(--cth-ink-900)', textDecoration: 'underline'
            }}
          >{block === 'picker' ? t('queueComposer.closePicker') : t('queueComposer.recoverPrompt')}</button>
        )}
        {queue.length > 1 && (
          <button
            onClick={() => clearQueue(agent.id)}
            title={t('queueComposer.clearAllTitle')}
            className="cth-hoverable"
            style={{
              marginLeft: 'auto', flexShrink: 0, whiteSpace: 'nowrap',
              border: 'none', background: 'transparent', cursor: 'pointer',
              fontFamily: 'var(--cth-font-ui)', fontSize: 12,
              color: 'var(--cth-ink-500)'
            }}
          >{t('queueComposer.clearAll')}</button>
        )}
      </div>

      {/* Pending list */}
      {queue.length > 0 && (
        <div style={{
          display: 'flex', flexDirection: 'column', gap: 4,
          maxHeight: 280, overflowY: 'auto'
        }}>
          {queue.map((m, i) => (
            <QueuedMessageRow
              key={m.id}
              index={i}
              message={m}
              paused={deliveryPaused}
              onSendNow={() => releaseQueuedMessage(agent.id, m.id)}
              onRemove={() => removeQueuedMessage(agent.id, m.id)}
            />
          ))}
        </div>
      )}

      {/* Free Flow recording / transcription status (entry point A) */}
      {ffHint && (
        <span style={{
          fontSize: 12, lineHeight: '16px',
          color: ff.error && !(ffMine && ff.status !== 'idle') ? 'var(--cth-coral)' : 'var(--cth-ink-500)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
        }}>{ffHint}</span>
      )}

      {/* Attached files/images — chips with a remove 'x', above the textarea. */}
      {attachments.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {attachments.map((a) => (
            <span
              key={a.path}
              title={a.path}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                maxWidth: '100%',
                padding: '2px 4px 2px 6px',
                background: 'var(--cth-cream-200)',
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                fontFamily: 'var(--cth-font-mono)', fontSize: 12, lineHeight: '16px',
                color: 'var(--cth-ink-900)'
              }}
            >
              <Icon name="folder" />
              <span style={{
                overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: 180
              }}>{a.name}</span>
              <button
                onClick={() => removeAttachment(a.path)}
                title={t('queueComposer.removeAttachment')}
                className="cth-hoverable"
                style={{
                  flexShrink: 0, border: 'none', background: 'transparent', cursor: 'pointer',
                  color: 'var(--cth-ink-500)', padding: 0,
                  display: 'inline-flex', alignItems: 'center'
                }}
              >
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Composer — full-width input above a single tidy control bar (cc-ui-polish),
          with file/image attachment chips + paste-to-attach (rich-composer). */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <textarea
          ref={composerRef}
          dir={rtl ? 'auto' : undefined}
          // t-508 (Pro): no ring of its own inside the card; the card shows focus.
          className={pro ? undefined : 'cth-input'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onPaste={onPaste}
          // t-557 S3 (Pro): the compact composer is 3 rows like 0.5.2; Office keeps 5.
          rows={pro ? 3 : 5}
          // t-557 S3 (Pro): "Message for <agent>" IS the field now — the
          // Enter/Shift-Enter hint is folded into the same placeholder, so no
          // separate label line is needed. Office/Chill keep the bare placeholder.
          placeholder={idle
            ? (pro
                ? `${t('queueComposer.messagePlaceholder', { name: agent.name })}. ${t('queueComposer.enterHint')}`
                : t('queueComposer.messagePlaceholder', { name: agent.name }))
            : t('queueComposer.busyPlaceholder', { name: agent.name })}
          style={{
            width: '100%',
            resize: 'vertical',
            // Track the terminal's zoom (Cmd +/- or the terminal's own zoom
            // buttons) instead of a hardcoded 13px. On a large display the
            // terminal text scaled up while this box stayed tiny; box height is
            // derived from the same size so the visible line count is stable.
            minHeight: composerLineHeight * (pro ? 3 : 5) + 14,
            maxHeight: composerLineHeight * 18,
            padding: pro ? '2px 0' : '6px 8px',
            background: pro ? 'transparent' : 'var(--cth-paper-100)',
            border: 'none',
            // Border lives in .cth-input so :focus can change it — an inline
            // boxShadow here would outrank the stylesheet and the focus state
            // would silently never apply.
            fontFamily: 'var(--cth-font-mono)',
            fontSize: composerFontSize, lineHeight: `${composerLineHeight}px`,
            color: 'var(--cth-ink-900)',
            outline: 'none',
            boxSizing: 'border-box'
          }}
        />
        {/* Control bar: Attach + voice + Send aligned right. flexWrap so a
            narrow sidebar wraps the buttons onto a second row instead of
            pushing Send off-screen. Pro (t-508, sec-19): attach + voice sit on
            the card's bottom-left edge and Send on its bottom-right. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, rowGap: 6, flexWrap: 'wrap', minWidth: 0 }}>
          {/* t-557 S2 (Pro docked): the terminal's − {px} + font-size control, as a
              discreet left item ahead of files/voice. Same shared font size + same
              button look as the terminal toolbar it left. */}
          {showInlineZoom && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button
                onClick={() => zoomFont(-1)}
                disabled={composerFontSize <= MIN_TERMINAL_FONT_SIZE}
                title={t('terminal.zoomOut')}
                className="cth-hoverable"
                style={zoomBtnStyle}
              >−</button>
              <button
                onClick={resetZoomFont}
                title={t('terminal.zoomReset')}
                className="cth-hoverable"
                style={{ ...zoomBtnStyle, width: 'auto', padding: '0 4px', minWidth: 28 }}
              >{composerFontSize}px</button>
              <button
                onClick={() => zoomFont(1)}
                disabled={composerFontSize >= MAX_TERMINAL_FONT_SIZE}
                title={t('terminal.zoomIn')}
                className="cth-hoverable"
                style={zoomBtnStyle}
              >+</button>
            </div>
          )}
          {!pro && <span style={{ flex: 1 }} />}
          <PixelButton variant="secondary" size="sm" onClick={pickFiles}>
            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <Icon name="plus" /> {t('queueComposer.files')}
            </span>
          </PixelButton>
          {freeflowEnabled && <FreeFlowButton agentId={agent.id} hasGroqKey={hasGroqKey} />}
          {/* t-641 #1 (Nicolás): the delivery hint used to sit on its own line under the card,
              where the system taskbar clipped it. It is INLINE now, between voice and Send.
              It deliberately does NOT grow: t-508 pins this card's edges by the empty flex
              spacer that follows (files, voice, spacer, send), and that layout invariant is
              not mine to move — so the hint sits BEFORE the spacer and is capped. nowrap +
              ellipsis + minWidth 0 + maxWidth so a long locale shrinks the hint instead of
              squeezing Send in a narrow window; the full text stays in the title. */}
          {pro && (
            <span
              title={deliveryHint}
              style={{
                minWidth: 0, maxWidth: '60%',
                fontSize: 11, lineHeight: '16px', color: 'var(--cth-ink-500)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
              }}
            >{deliveryHint}</span>
          )}
          {pro && <span style={{ flex: 1 }} />}
          {trailing}
          <PixelButton variant="primary" size="sm" onClick={queueIt} disabled={!canSend}>
            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              {t('commandBar.send')} <Icon name="arrow-right" />
            </span>
          </PixelButton>
        </div>
      </div>
      {/* t-521 (sec-19): the card says the queue's rule, Pro only (Office has no fixed hint).
          TRUE of canDeliverToAgent: idle (or a quiet loop) delivers; mid-turn and an open prompt hold.
          t-641 #1: it moved INTO the control row above (inline between voice and Send) — its own
          line here was the last thing on the card, which the system taskbar clipped. */}
      </ComposerCard>
    </div>
  );
}

/** Poll the pty's automation block while there is something waiting on it. The
 * flag lives in the terminal pool (a plain module map, not the store), so there
 * is nothing to subscribe to — a 1s tick while the queue is pending is enough. */
function useTerminalBlock(ptyId: string | undefined, active: boolean): TerminalAutomationBlock {
  const [block, setBlock] = useState<TerminalAutomationBlock>(null);
  useEffect(() => {
    if (!ptyId || !active) { setBlock(null); return; }
    const read = () => setBlock(terminalAutomationBlockFor(ptyId));
    read();
    const iv = setInterval(whenVisible(read), 1000); // t-516 C2
    return () => clearInterval(iv);
  }, [ptyId, active]);
  // 'settling' is a sub-second gap between writes — not worth telling anyone.
  return block === 'settling' ? null : block;
}

/** Poll the floor-wide auto-delivery pause (main-process control state) while
 * this agent has messages waiting. 2s is plenty — the pause flips on human
 * timescales, and the drain re-reads the live snapshot before every send. */
function useDeliveryPaused(agentId: string, active: boolean): boolean {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!active) { setPaused(false); return; }
    let alive = true;
    const read = () => {
      window.cth.controlSnapshot(agentId)
        .then((s) => { if (alive) setPaused(!!s?.autoDeliveryPaused); })
        .catch(() => { /* main not ready — assume not paused */ });
    };
    read();
    const iv = setInterval(whenVisible(read), 2000); // t-516 C2
    return () => { alive = false; clearInterval(iv); };
  }, [agentId, active]);
  return paused;
}

/**
 * One pending queue row. Collapsed it clamps to 2 lines; "see more" expands it
 * in place so a long message can be read without hovering for the tooltip. The
 * toggle only renders when the text actually clips, so short messages stay tidy.
 */
function QueuedMessageRow(
  { index, message, paused, onSendNow, onRemove }: {
    index: number;
    message: QueuedMessage;
    /** Floor-wide auto-delivery is paused — offer the per-message override. */
    paused: boolean;
    onSendNow: () => void;
    onRemove: () => void;
  }
) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Measure against the CLAMPED box, so the toggle survives being expanded (the
  // expanded box never overflows and would otherwise report clipped = false).
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => {
      if (expanded) return;
      setClipped(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    // The panel is resizable — re-measure on width changes, not just text ones.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [message.text, expanded]);

  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: 6,
      padding: '4px 6px',
      background: 'var(--cth-paper-100)',
      boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
    }}>
      <span style={{
        fontFamily: 'var(--cth-font-mono)', fontSize: 12,
        color: 'var(--cth-ink-500)', lineHeight: '18px', flexShrink: 0
      }}>{`${index + 1}.`}</span>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div
          ref={bodyRef}
          dir={rtl ? 'auto' : undefined}
          title={expanded ? undefined : message.text}
          style={{
            fontSize: 12, lineHeight: '18px',
            color: 'var(--cth-ink-900)',
            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
            ...(expanded
              // Cap the expanded body so one long message can't push the rest of
              // the queue out of the list's own 280px scroll area.
              ? { maxHeight: 220, overflowY: 'auto' as const }
              : {
                  display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                  overflow: 'hidden'
                })
          }}
        >{message.text}</div>
        {(clipped || expanded || paused) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {(clipped || expanded) && (
              <button
                onClick={() => setExpanded((e) => !e)}
                title={expanded ? t('queueComposer.collapse') : t('queueComposer.showFull')}
                className="cth-hoverable"
                style={{
                  border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
                  fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px',
                  color: 'var(--cth-ink-500)', textDecoration: 'underline'
                }}
              >{expanded ? t('queueComposer.seeLess') : t('queueComposer.seeMore')}</button>
            )}
            {paused && !message.manual && (
              <button
                onClick={onSendNow}
                title={t('queueComposer.sendNowTitle')}
                className="cth-hoverable"
                style={{
                  border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
                  fontFamily: 'var(--cth-font-ui)', fontSize: 12, lineHeight: '16px',
                  color: 'var(--cth-ink-900)', textDecoration: 'underline'
                }}
              >{t('queueComposer.sendNow')}</button>
            )}
            {paused && message.manual && (
              <span style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)' }}>
                {t('queueComposer.sendingWhenFree')}
              </span>
            )}
          </div>
        )}
      </div>
      <button
        onClick={onRemove}
        title={t('queueComposer.removeFromQueue')}
        className="cth-hoverable"
        style={{
          flexShrink: 0, border: 'none', background: 'transparent',
          cursor: 'pointer',
          color: 'var(--cth-ink-500)', padding: 0,
          display: 'inline-flex', alignItems: 'center'
        }}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}


/**
 * Push-to-talk button for the queue composer. Click to start recording, click
 * again to stop → transcribe → the text is appended to this agent's draft. While
 * another agent is mid-dictation it's disabled (one shared recorder). The actual
 * capture + Groq call live in the freeflow recorder singleton.
 *
 * When no Groq key is configured the button stays visible but disabled, with a
 * tooltip pointing to Settings — it never starts a recording, so getUserMedia and
 * the Groq STT call are never reached (preserving the zero-call-when-unavailable
 * guarantee). `hasGroqKey` is boolean presence only; the key value never gets here.
 */
function FreeFlowButton({ agentId, hasGroqKey }: { agentId: string; hasGroqKey: boolean }) {
  const { t } = useTranslation();
  const ff = useFreeflow();
  const mine = ff.targetAgentId === agentId;
  const recording = ff.status === 'recording' && mine;
  const transcribing = ff.status === 'transcribing' && mine;
  // Block while another agent's clip is recording/uploading (single recorder).
  const busyElsewhere = ff.status !== 'idle' && !mine;
  const noKey = !hasGroqKey;

  const hintRef = useRef<HTMLSpanElement | null>(null);
  const iconRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [hint, setHint] = useState<{ left: number; top: number } | null>(null);
  const hintOpen = hint !== null;

  const HINT_W = 244;
  const HINT_GAP = 8;
  const EST_H = 188;

  const title = noKey
    ? t('queueComposer.ffNoKeyTitle')
    : recording ? t('queueComposer.ffStopTranscribe')
    : transcribing ? t('queueComposer.transcribing')
    : t(`queueComposer.ffTitle${holdKeyVariant()}`);

  /** Same placement rule as RealtimeMichaelToggle's hint: prefer above (the
   *  composer sits low in the panel), flip below only when there is no room, and
   *  clamp both axes so it can never hang off an edge. */
  const toggleHint = (e: ReactMouseEvent): void => {
    e.stopPropagation();
    if (hint) { setHint(null); return; }
    const r = iconRef.current?.getBoundingClientRect();
    if (!r) return;
    const above = r.top - HINT_GAP - EST_H;
    const top = above >= 8 ? above : Math.min(r.bottom + HINT_GAP, window.innerHeight - EST_H - 8);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - HINT_W - 8));
    setHint({ left, top: Math.max(8, top) });
  };

  useEffect(() => {
    if (!hintOpen) return;
    const onDown = (ev: globalThis.MouseEvent): void => {
      const t = ev.target as Node;
      // Portalled, so an inside-click has to be tested against BOTH nodes.
      if (hintRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setHint(null);
    };
    const onKey = (ev: globalThis.KeyboardEvent): void => { if (ev.key === 'Escape') setHint(null); };
    const onReflow = (): void => setHint(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [hintOpen]);

  const openKeySettings = (e: ReactMouseEvent): void => {
    e.stopPropagation();
    setHint(null);
    window.dispatchEvent(new CustomEvent('cth:open-settings', { detail: { section: 'Voice' } }));
  };

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: noKey ? 4 : 0, minWidth: 0 }}>
      {/* Wrap in a (non-disabled) span so the native tooltip still shows on hover
          even when the inner button is disabled — Chromium suppresses tooltips on
          a disabled <button> itself. */}
      <span title={title} style={{ display: 'inline-flex' }}>
        <PixelButton
          variant={recording ? 'destructive' : 'secondary'}
          size="sm"
          onClick={() => { if (noKey) return; freeflowRecorder.toggle(agentId); }}
          disabled={noKey || transcribing || busyElsewhere}
        >
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <Icon name="mic" />
            {transcribing ? '…' : recording ? t('queueComposer.stop') : t('queueComposer.voice')}
          </span>
        </PixelButton>
      </span>

      {/* A missing key is a SETUP STATE, not a failure — the same treatment Talk
          already gets. Without this the button is simply dead on click, and the
          two facts that would make someone act (it is FREE, and there is a
          hold-to-talk shortcut) were written down nowhere in the UI. */}
      {noKey && (
        <span ref={hintRef} style={{ display: 'inline-flex', flexShrink: 0 }}>
          <button
            ref={iconRef}
            type="button"
            aria-label={t('queueComposer.ffHowEnable')}
            aria-expanded={hintOpen}
            onClick={toggleHint}
            className="cth-hoverable"
            style={{
              border: 'none', background: 'none', padding: 0, cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center',
              color: 'var(--cth-ink-500)',
              opacity: hintOpen ? 1 : 0.75
            }}
          >
            <Icon name="info" />
          </button>

          {hint && createPortal(
            <div
              ref={panelRef}
              role="dialog"
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'fixed', left: hint.left, top: hint.top, zIndex: 460,
                width: HINT_W, padding: '10px 12px', boxSizing: 'border-box',
                display: 'flex', flexDirection: 'column', gap: 7,
                background: 'var(--cth-paper-100)',
                boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500), 4px 4px 0 rgba(26,19,32,0.25)',
                fontFamily: 'var(--cth-font-ui)', fontSize: 11, lineHeight: '15px',
                color: 'var(--cth-ink-900)', textAlign: 'left', whiteSpace: 'normal'
              }}
            >
              <span style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 9, letterSpacing: 0.5,
                textTransform: 'uppercase', color: 'var(--cth-ink-500)'
              }}>{t('queueComposer.ffSetupTitle')}</span>

              {/* Lead with the cost, because "add an API key" reads as "this will
                  bill me" and that assumption is what stops people here. */}
              <span>
                {t('queueComposer.ffSetupIntro')}
              </span>

              <ol style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <li>
                  {t('queueComposer.ffCreateKey')}{' '}
                  <a
                    href="https://console.groq.com/keys"
                    onClick={(e) => { e.preventDefault(); void window.cth.openExternal('https://console.groq.com/keys'); }}
                    style={{ color: 'var(--cth-ink-900)' }}
                  >console.groq.com/keys</a>
                </li>
                <li>{t('queueComposer.ffPasteKey')}</li>
                <li>{t(`queueComposer.ffClickOrHold${holdKeyVariant()}`)}</li>
              </ol>

              <span style={{ color: 'var(--cth-ink-500)' }}>
                {t(`queueComposer.ffHoldHint${holdKeyVariant()}`)}
              </span>

              <button
                type="button"
                onClick={openKeySettings}
                className="cth-hoverable"
                style={{
                  border: 'none', background: 'none', padding: 0, cursor: 'pointer',
                  alignSelf: 'flex-start',
                  fontFamily: 'var(--cth-font-ui)', fontSize: 11, lineHeight: '15px',
                  color: 'var(--cth-ink-900)', textDecoration: 'underline'
                }}
              >				{t('realtimeToggle.setItUpNow')}</button>
            </div>,
            document.body
          )}
        </span>
      )}
    </span>
  );
}
