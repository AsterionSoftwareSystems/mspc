// The characters the Add / Edit agent pickers offer (t-499): the ACTIVE theme's
// cast, so a Knight Rider floor can hire Devon or Bonnie. Office and Brooklyn 99
// (which borrows the office cast) keep offering exactly the 15 they always did.

import { getTheme, type ThemeId } from './themeRegistry';
import { resolveCastCharacter, type AgentCharacterName } from './characterNames';

export interface PickableMember { name: AgentCharacterName; displayName: string; blurbKey: string; blurbVars?: Record<string, string> }

export function pickableCast(theme: ThemeId | undefined): PickableMember[] {
  return Object.values(getTheme(theme ?? 'office').cast.byName) as PickableMember[];
}

export function defaultCharacterFor(theme: ThemeId | undefined): AgentCharacterName {
  return getTheme(theme ?? 'office').cast.defaultCharacter as AgentCharacterName;
}

/** How an agent is DRAWN in Pro mode (t-502). The god, on a theme that names a
 *  god's chair (Knight Rider: Devon), goes through the floor's own rule —
 *  resolveCastCharacter (t-500), not a copy of it: his own character when this
 *  cast has it (a hand pick is kept), else the chair. Everyone else, and every
 *  theme without a godCharacter (Office, Brooklyn 99), is drawn as exactly the
 *  character they have. It only reads; nothing is written onto the agent. */
export function drawnCharacterFor(
  theme: ThemeId | undefined,
  agent: { character: string; isGod?: boolean }
): AgentCharacterName {
  const cast = getTheme(theme ?? 'office').cast;
  if (!agent.isGod || !cast.godCharacter) return agent.character as AgentCharacterName;
  return resolveCastCharacter(cast, agent.character, true) as AgentCharacterName;
}
