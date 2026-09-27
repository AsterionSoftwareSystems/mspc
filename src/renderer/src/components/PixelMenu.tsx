import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export interface PixelMenuItem {
  key: string;
  label: ReactNode;
  onSelect: () => void;
  title?: string;
}

interface PixelMenuTriggerBind {
  onClick: () => void;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
}

/** A small trigger + dropdown, factored out of the hand-rolled click-outside/Esc
 *  pairs already duplicated in RealtimeMichaelToggle.tsx and MessageQueueComposer.tsx
 *  (t-877, following t875-console-gap-jim.md's 3b/M1). The trigger is a render prop
 *  so a caller keeps full control of what the button looks like (icon-only, label,
 *  variant) while this component owns open state, outside-click dismissal, Escape,
 *  and the aria-haspopup/aria-expanded contract. */
export function PixelMenu({
  trigger,
  items,
  align = 'right'
}: {
  trigger: (bind: PixelMenuTriggerBind) => ReactNode;
  items: PixelMenuItem[];
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (ev: MouseEvent): void => {
      if (!ref.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <span ref={ref} style={{ position: 'relative', display: 'inline-flex' }}>
      {trigger({ onClick: () => setOpen((o) => !o), 'aria-haspopup': 'menu', 'aria-expanded': open })}
      {open && (
        <div role="menu" style={{ ...menuStyle, [align]: 0 }}>
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              title={item.title}
              onClick={() => { setOpen(false); item.onSelect(); }}
              style={itemStyle}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

const menuStyle: CSSProperties = {
  position: 'absolute', top: 'calc(100% + 4px)', zIndex: 5, minWidth: 120,
  display: 'flex', flexDirection: 'column', padding: 4,
  background: 'var(--cth-cream-100)', boxShadow: '0 0 0 1px var(--cth-ink-300)', borderRadius: 6
};
const itemStyle: CSSProperties = {
  padding: '6px 10px', border: 'none', background: 'transparent', textAlign: 'left',
  fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer', borderRadius: 4
};
