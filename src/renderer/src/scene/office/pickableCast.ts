// The characters the Add / Edit agent pickers offer (t-499): the ACTIVE theme's
// cast, so a Knight Rider floor can hire Devon or Bonnie. Office and Brooklyn 99
// (which borrows the office cast) keep offering exactly the 15 they always did.

import { getTheme, type ThemeId } from './themeRegistry';
import type { AgentCharacterName } from './characterNames';

export interface PickableMember { name: AgentCharacterName; displayName: string; blurb: string }

export function pickableCast(theme: ThemeId | undefined): PickableMember[] {
  return Object.values(getTheme(theme ?? 'office').cast.byName) as PickableMember[];
}

export function defaultCharacterFor(theme: ThemeId | undefined): AgentCharacterName {
  return getTheme(theme ?? 'office').cast.defaultCharacter as AgentCharacterName;
}
