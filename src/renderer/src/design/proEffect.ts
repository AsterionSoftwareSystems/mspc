/**
 * t-521 (revives t-492, Stapler gap #7; design from Oscar's parked patch): in the
 * Professional skin, a consequence surface says what WILL happen, in one short
 * line. Every line is a claim about the code, checked against its handler; none
 * promises behaviour that is not there.
 *
 * The pixel skin does not change. This is the ONE gate every effect line goes
 * through, so "Office shows nothing new" is a property of one function, not of
 * each call site remembering to check.
 */
import type { AppSkin } from './skin';

export function showsProEffect(skin: AppSkin): boolean {
  return skin === 'professional';
}
