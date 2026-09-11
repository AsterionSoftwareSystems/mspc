import { useEffect, useRef } from 'react';
import { paintCastPortrait, type OfficeCharacterName } from '@/scene/office/cast';
import { paintKnightRiderPortrait } from '@/scene/office/knightRiderCast';
import { isKnightRiderCharacter, type AgentCharacterName } from '@/scene/office/characterNames';
import { PORTRAIT_W, PORTRAIT_H } from '@/scene/office/portraitArt';
import { krCardPortrait } from './KnightRiderInfoCard';

const FRAME_W = PORTRAIT_W;
const FRAME_H = PORTRAIT_H;

export interface SpritePortraitProps {
  character: AgentCharacterName;
  /** Pixels per source pixel. Whole numbers are exact; half-steps (1.5, 2.5)
   *  double every other row, which pixel art survives. The blit runs with
   *  smoothing off, so nothing here is ever interpolated. */
  scale?: number;
  background?: string;
  /** Pro mode (t-499): a Knight Rider character with a card on Nicolás's sheet
   *  shows that art, in the same box, instead of the pixel sprite. Off by
   *  default — chill mode keeps the sprites — and a no-op for everyone else. */
  art?: boolean;
}

/** Static standing portrait of a cast member: an Office character's drawn bust,
 *  or a Knight Rider character's (borrowed Office frames until its sheet lands). */
export function SpritePortrait({
  character,
  scale = 2,
  background = 'transparent',
  art = false
}: SpritePortraitProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cardUrl = art ? krCardPortrait(character) : undefined;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let cancelled = false;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (background !== 'transparent') {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    const paint = isKnightRiderCharacter(character)
      ? paintKnightRiderPortrait(ctx, character, scale)
      : paintCastPortrait(ctx, character as OfficeCharacterName, scale);
    paint.catch(() => { /* asset load race */ });
    return () => { cancelled = true; void cancelled; };
  }, [character, scale, background, cardUrl]);

  // A fractional scale can land on a fractional pixel count; the canvas
  // attributes are integers either way, so round once and use the same number
  // for the backing store and the CSS box (a mismatch is what makes pixel art
  // blurry).
  const w = Math.round(FRAME_W * scale);
  const h = Math.round(FRAME_H * scale);

  if (cardUrl) {
    // Same box as the sprite, so no layout moves; the face is anchored to the
    // top, as the sprite tiles already crop feet rather than faces.
    return (
      <img
        src={cardUrl}
        alt=""
        style={{ width: w, height: h, objectFit: 'cover', objectPosition: 'top', display: 'block', background }}
      />
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={w}
      height={h}
      style={{
        width: w,
        height: h,
        imageRendering: 'pixelated'
      }}
    />
  );
}
