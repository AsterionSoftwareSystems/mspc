/**
 * t-511 stage 2 (O3, t510-o3-screen-headers-jim.md §C/§D row 2) — Command
 * Center's "agent block" compacted to a chip (avatar + name + status dot)
 * whenever a tool tab is open, Pro only. Role, description and
 * AgentControlStrip (kept intact, never altered) move into the chip's
 * popover, one click (or Enter/Space) away — nothing is hidden, only
 * relocated. Only ever rendered for the god agent (CommandCenterPanel's
 * only caller), so `agent` here is always Michael.
 *
 * Per Stanley's t-511 plan (stanley-t511-plan-god-001, point B):
 * KnightRiderInfoCard.tsx stays byte-identical as a component, and the SAME
 * `fullscreen && hasKnightRiderCard(character)` rule CommandCenterPanel's own
 * header already uses decides whether this chip's avatar is the KR portrait
 * art or the plain sprite box — this stage relocates WHERE that art shows
 * when a tool tab is open, it does not change WHEN it shows. The full KR
 * card (portrait + name + role) lives in the popover, one click away, never
 * substituted by a sprite.
 *
 * Stanley's t-511 stage 2 review (stanley-t511s2-god-001) found two real
 * access gaps in the FIRST version of this file, both fixed here:
 *  B1) "Michael maneja el piso" (commandCenter.runsTheFloor) disappeared
 *      entirely — neither the chip nor the popover said it, though spec §C
 *      puts it in the popover. Now always rendered there, next to the status.
 *  B2) the status dot's own role="img"/aria-label sits inside a <button> that
 *      ALSO has an aria-label — the button's label wins per the accessible-
 *      name computation, so the dot's own label was never actually reachable
 *      by a screen reader, and the `title` attribute is mouse-only. A test
 *      that rendered the dot BY ITSELF (outside a button) stayed green
 *      despite this. Fixed by (a) putting the status into the button's own
 *      aria-label text, and (b) rendering the FULL PixelBadge pill (with
 *      visible text, not just the dot) in the popover, one click away.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { PixelBadge, labelKeyByStatus } from './PixelBadge';
import { SpritePortrait } from './SpritePortrait';
import { AgentControlStrip } from './AgentControlStrip';
import { KnightRiderInfoCard, hasKnightRiderCard, krCardPortrait } from './KnightRiderInfoCard';
import type { Agent } from '@/store/store';
import { displayCaption } from '@/i18n/captions';

export function AgentChip({ agent, drawn, fullscreen }: { agent: Agent; drawn: string; fullscreen: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // Same gate CommandCenterPanel's own (untouched) header uses for tab='terminal'
  // — the KR card only ever drew in the fullscreen overlay, never docked.
  const showKrArt = fullscreen && hasKnightRiderCard(drawn);
  const krPortrait = showKrArt ? krCardPortrait(drawn) : undefined;
  // B2 fix: the dot's OWN accessible name is unreachable inside a labeled
  // button, so the status goes into the trigger's aria-label text directly —
  // read from the SAME map PixelBadge itself uses, never a re-derived string.
  const statusLabel = t(labelKeyByStatus[agent.status]);

  const toggle = () => {
    if (open) { setOpen(false); return; }
    const rect = triggerRef.current?.getBoundingClientRect();
    setPos(rect ? { left: rect.left, top: rect.bottom + 4 } : null);
    setOpen(true);
  };

  // Esc closes, same pattern as the roster's own note popover (FullscreenTerminal.tsx).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('commandCenter.agentChipAria', { name: agent.name, status: statusLabel })}
        className="cth-hoverable"
        style={{
          display: 'flex', alignItems: 'center', gap: 6, minWidth: 0,
          padding: '2px 8px 2px 2px', border: 'none', cursor: 'pointer',
          background: open ? 'var(--cth-cream-200)' : 'transparent',
          borderRadius: 'var(--cth-radius-control)'
        }}
      >
        <span style={{
          width: 24, height: 24, borderRadius: '50%', overflow: 'hidden', flexShrink: 0,
          background: `var(--cth-${agent.accent}-light)`,
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
          display: 'flex', alignItems: showKrArt ? 'center' : 'flex-end', justifyContent: 'center'
        }}>
          {showKrArt && krPortrait ? (
            <img src={krPortrait} alt="" style={{ height: 24, width: 'auto' }} />
          ) : (
            <SpritePortrait character={agent.character} scale={1} />
          )}
        </span>
        <span style={{
          fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px', color: 'var(--cth-ink-900)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 140
        }}>{agent.name.toUpperCase()}</span>
        <PixelBadge status={agent.status} dot />
      </button>
      {open && pos && createPortal(
        <>
          {/* click-away backdrop, same pattern as SidebarRow's note popover */}
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 449, background: 'transparent' }} />
          <div
            role="dialog"
            aria-label={t('commandCenter.agentChipPopoverAria', { name: agent.name })}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed', left: pos.left, top: pos.top, zIndex: 450,
              width: 288, padding: 10, boxSizing: 'border-box',
              background: 'var(--cth-surface-card)',
              boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline), var(--cth-shadow-overlay)',
              borderRadius: 'var(--cth-radius-md)',
              display: 'flex', flexDirection: 'column', gap: 8
            }}
          >
            {showKrArt ? (
              <KnightRiderInfoCard character={drawn} height={32} />
            ) : agent.description ? (
              <p style={{ margin: 0, fontSize: 12, color: 'var(--cth-ink-700)', fontStyle: 'italic' }}>
                “{displayCaption(agent.description, t)}”
              </p>
            ) : null}
            {/* B1 fix: this line disappeared entirely in the first version of
                the chip — spec §C puts it in the popover, next to the status. */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <PixelBadge status={agent.status} />
              <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>
                {t('commandCenter.runsTheFloor', { name: agent.name })}
              </span>
            </div>
            <AgentControlStrip agentId={agent.id} />
          </div>
        </>,
        document.body
      )}
    </>
  );
}
