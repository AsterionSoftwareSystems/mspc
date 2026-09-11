/**
 * Knight Rider info card (t-499) — Nicolás's own art, in Pro mode (the focus
 * view). An agent whose character is one of the 8 on his sheet shows his
 * portrait with the character's name and role, as the sheet prints them. Anyone
 * else — every Office character, and Stevie, who is not on the sheet — gets
 * nothing from this component, so nothing changes for them. Chill mode (the
 * floor) keeps the sprites; this is never drawn there.
 */
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { KR_CAST_BY_NAME } from '@/scene/office/knightRiderCast';
import { krCardPortraitFor, krCardRole } from '@/scene/office/knightRiderCardArt';

/** Bundled by Vite from assets/cast/knight-rider-cards/ — a SIBLING of the sprite
 *  folder, so the sprite loader's glob never sees these larger images. */
export const KR_CARD_URLS = import.meta.glob('../assets/cast/knight-rider-cards/*-portrait.png', {
  eager: true, query: '?url', import: 'default'
}) as Record<string, string>;

export function krCardPortrait(character: string): string | undefined {
  return krCardPortraitFor(character, KR_CARD_URLS);
}

/** Whether KnightRiderInfoCard draws anything for this character (t-502), so a
 *  caller can put the card in place of something rather than beside it. */
export function hasKnightRiderCard(character: string): boolean {
  return !!krCardPortrait(character) && !!krCardRole(character);
}

const nameStyle: CSSProperties = {
  fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px', color: 'var(--cth-ink-900)'
};
const roleStyle: CSSProperties = {
  fontSize: 10, lineHeight: '12px', letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--cth-ink-500)'
};

export function KnightRiderInfoCard({ character, height = 44 }: { character: string; height?: number }) {
  const { t } = useTranslation();
  const url = krCardPortrait(character);
  const role = krCardRole(character);
  const member = (KR_CAST_BY_NAME as Record<string, { displayName: string } | undefined>)[character];
  if (!url || !role || !member) return null;
  return (
    <div data-kr-card={character} style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, minWidth: 0 }}>
      <img
        src={url}
        alt={t('knightRider.portraitAlt', { name: member.displayName })}
        style={{ height, width: 'auto', display: 'block' }}
      />
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span style={nameStyle}>{member.displayName.toUpperCase()}</span>
        <span style={roleStyle}>{t(`knightRider.roles.${role}`)}</span>
      </div>
    </div>
  );
}
