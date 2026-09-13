import { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

export type StatusKind =
  | 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'success' | 'ghost'
  // #5C — richer states driven by real events: PreCompact/PostCompact hooks and
  // the Lane A circuit breaker (#6) respectively.
  | 'compacting' | 'looping'
  // Not an agent state at all — the USER has unsubmitted text on that agent's
  // prompt, which holds its queue. Never stored on the agent (the pty parser
  // would overwrite it); derived at render, see `hasTerminalDraft`. Without it
  // a held queue looked identical to an idle agent doing nothing.
  | 'typing';

export interface PixelBadgeProps {
  status: StatusKind;
  label?: string;
  style?: CSSProperties;
  /** t-557 S2 (Pro): a hover tooltip on the pill — used by AgentDetailPanel's
   *  header to carry the live/dead + pty-id info that left the terminal strip.
   *  Undefined by default, so callers that don't set it render byte-identically. */
  title?: string;
  /** t-511 (O3 agent chip): a plain colour dot, no pill/no text — for a
   *  context where the name sitting right beside it already reads the
   *  identity and only the STATE needs a glance. The usual pill's accessible
   *  text is preserved as this dot's own aria-label/title rather than
   *  dropped. */
  dot?: boolean;
}

const colorByStatus: Record<StatusKind, string> = {
  idle:     'var(--cth-status-idle)',
  thinking: 'var(--cth-status-thinking)',
  working:  'var(--cth-status-working)',
  waiting:  'var(--cth-status-waiting)',
  blocked:  'var(--cth-status-blocked)',
  success:  'var(--cth-status-success)',
  ghost:    'var(--cth-status-ghost)',
  compacting: 'var(--cth-status-compacting)',
  looping:    'var(--cth-status-looping)',
  typing:     'var(--cth-status-typing)'
};

// i18n key per status. "blocked" is reserved for the god agent waiting on YOU,
// so it reads as "needs you"; sub-agents waiting on god/another agent are
// "waiting", which is honest about who they're actually stalled on.
// Exported (t-511 stage 2 B2 fix) so a caller that needs the status TEXT
// outside a PixelBadge itself (the agent chip's aria-label) reads the same
// map rather than re-deriving `badge.${status}` by hand, which could drift.
export const labelKeyByStatus: Record<StatusKind, string> = {
  idle:     'badge.idle',
  thinking: 'badge.thinking',
  working:  'badge.working',
  waiting:  'badge.waiting',
  blocked:  'badge.blocked',
  success:  'badge.success',
  ghost:    'badge.ghost',
  compacting: 'badge.compacting',
  looping:    'badge.looping',
  // Reads as "you are typing", not "the agent is typing" — it is your text
  // sitting on the prompt, and it is why nothing is being delivered.
  typing:     'badge.typing'
};

export function PixelBadge({ status, label, style, dot, title }: PixelBadgeProps) {
  const { t } = useTranslation();
  const key = labelKeyByStatus[status];
  const text = label ?? (key ? t(key) : status);
  if (dot) {
    return (
      <span
        role="img"
        aria-label={text}
        title={text}
        style={{
          display: 'inline-block',
          flexShrink: 0,
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: colorByStatus[status],
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
          ...style
        }}
      />
    );
  }
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        // Same reason as PixelButton: a status chip that shrinks spills its text
        // under the controls beside it instead of holding its own width.
        flexShrink: 0,
        gap: 6,
        padding: '2px 8px 0',
        background: 'var(--cth-cream-100)',
        boxShadow: `inset 0 0 0 1px ${colorByStatus[status]}`,
        // A status pill in Professional (the one place the kit allows a pill);
        // square in Office, as before.
        borderRadius: 'var(--cth-radius-badge)',
        fontFamily: 'var(--cth-font-ui)',
        fontSize: 'var(--cth-text-body-sm)',
        lineHeight: '18px',
        color: 'var(--cth-ink-900)',
        userSelect: 'none',
        ...style
      }}
    >
      <span
        style={{
          width: 8,
          height: 8,
          background: colorByStatus[status],
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
        }}
      />
      {text}
    </span>
  );
}
