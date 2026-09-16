/**
 * t-590: the agents' status captions, shown in the UI language.
 *
 * The captions an agent carries in `action` ('starting up', 'thinking', 'idle', …)
 * and the default `description` ('a fresh harness') are STORED in English, on
 * purpose: src/shared/agentRole.ts matches those exact English strings to keep
 * run-state out of the hive `role`, and the roster files persist them. So they
 * are never translated where they are written — only here, where they are SHOWN.
 *
 * Anything that is not one of these captions — a description the user wrote, a
 * concrete tool action like "edit App.tsx" — is shown exactly as written.
 */
import type { TFunction } from 'i18next';

/** Stored English caption → its key. The English of every key equals the stored
 *  string (except `waiting on god`, which now names the orchestrator). */
const CAPTIONS: Record<string, string> = {
  'starting up': 'captions.startingUp',
  'a fresh harness': 'captions.freshHarness',
  'idle': 'captions.idle',
  'thinking': 'captions.thinking',
  'resumed': 'captions.resumed',
  'awaiting': 'captions.awaiting',
  'waiting on you': 'captions.waitingOnYou',
  'waiting on god': 'captions.waitingOnGod',
  'running the floor': 'captions.runningTheFloor',
  'compacting context': 'captions.compacting',
  'reading inbox': 'captions.readingInbox',
  'restoring': 'captions.restoring',
  'worktree gone — using base repo': 'captions.worktreeGone',
  'session not found — fresh start': 'captions.sessionNotFound',
  'on standby': 'captions.standby',
  'standby': 'captions.standby',
  'paused': 'captions.paused',
  'working': 'captions.working',
  'archived': 'captions.archived',
  'reconnecting…': 'captions.reconnecting',
  'recreating terminal…': 'captions.recreatingTerminal',
  'continuing…': 'captions.continuing',
  'revived after sleep': 'captions.revivedAfterSleep',
  // t-590 S11: an imported agent with no folder yet. floorPackage's applyFloorMerge stores the id; the sentence
  // it stored before is still in rosters saved then, so it maps to the same key.
  'imported-no-folder': 'captions.importedNoFolder',
  'imported — pick a folder': 'captions.importedNoFolder',
};

/** The stored captions this table knows, for tests and callers that need the list. */
export const KNOWN_CAPTIONS: readonly string[] = Object.keys(CAPTIONS);

/** A stored caption in the UI language; anything else exactly as written. */
export function displayCaption(text: string | null | undefined, t: TFunction): string {
  const raw = text ?? '';
  const v = raw.trim();
  const key = CAPTIONS[v];
  if (key) return t(key);
  // useHive writes `using <tool>` on every PreToolUse; the tool name is technical.
  const using = /^using (.+)$/.exec(v);
  if (using) return t('captions.using', { tool: using[1] });
  return raw;
}

/** t-634: is the caption about to be shown the agent's DISK-DERIVED profile
 *  (the fleet.json `profile` string t-620b computes for an agent with no
 *  written role)? Callers render that caption in italic/caption style so a
 *  derived role never reads as a written one; a written role, a stored
 *  caption and a repo basename all render as written. The profile is
 *  server-generated English and never a stored caption, so identity against
 *  the `profile` field is the whole test. */
export function isDerivedProfileCaption(shown: string | null | undefined, profile: string | null | undefined): boolean {
  return typeof shown === 'string' && shown.length > 0 && shown === profile;
}
