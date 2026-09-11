// Which characters an agent can be (t-499). Until Knight Rider became a
// selectable theme, `Agent.character` could only be one of the 15 Office names;
// now it can also be one of the Knight Rider roster (8 core + Stevie on the
// bench). Pure — names only, no pixels — so tests load it as is.

import type { OfficeCharacterName } from './cast';
import type { KnightRiderBenchCharacterName, KnightRiderCharacterName } from './knightRiderCast';

export type AgentCharacterName = OfficeCharacterName | KnightRiderCharacterName | KnightRiderBenchCharacterName;

/** The Knight Rider ids, as data. knight-rider-cast / t499 tests pin this against
 *  KNIGHT_RIDER_ALL_CAST, so a roster change cannot leave it behind. */
export const KNIGHT_RIDER_IDS: ReadonlySet<string> = new Set([
  'devon-miles', 'michael-knight', 'bonnie-barstow', 'rc3', 'april-curtis',
  'wilton-knight', 'elliot-sykes', 'chuck-wallyburton', 'stevie'
]);

export function isKnightRiderCharacter(name: string): name is KnightRiderCharacterName | KnightRiderBenchCharacterName {
  return KNIGHT_RIDER_IDS.has(name);
}

/** Which of a cast's characters an agent is drawn as (t-500). The agent's own
 *  character when this cast has it — whatever the user picked is never replaced.
 *  Otherwise the fallback: the cast's `godCharacter` for god when the theme sets
 *  one (Knight Rider: Devon), else `defaultCharacter`, for everyone. */
export function resolveCastCharacter(
  cast: { byName: Readonly<Record<string, unknown>>; defaultCharacter: string; godCharacter?: string },
  character: string,
  isGod: boolean | undefined
): string {
  if (Object.prototype.hasOwnProperty.call(cast.byName, character)) return character;
  if (isGod && cast.godCharacter && Object.prototype.hasOwnProperty.call(cast.byName, cast.godCharacter)) return cast.godCharacter;
  return cast.defaultCharacter;
}
