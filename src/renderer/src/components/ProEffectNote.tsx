import type { CSSProperties, ReactNode } from 'react';
import { useAppSkin } from '@/design/skin';
import { showsProEffect } from '@/design/proEffect';

/**
 * One quiet line next to a Professional-skin action: what it does (t-521, from
 * t-492). Renders nothing in the pixel skin.
 */
export function ProEffectNote({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const skin = useAppSkin();
  if (!showsProEffect(skin)) return null;
  return (
    <div style={{ fontSize: 12, lineHeight: '16px', color: 'var(--cth-ink-500)', ...style }}>
      {children}
    </div>
  );
}
