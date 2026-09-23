import type { TeamPairTarget, TeamsActionResult } from '../../../shared/teamsIpc';

/** Keeps the Pair button retryable and makes bridge/refresh rejection visible. */
export async function runPairAction(
  target: Extract<TeamPairTarget, { team_id: string }>,
  invoke: (target: TeamPairTarget) => Promise<TeamsActionResult>,
  setBusy: (teamId: string | null) => void,
  setError: (error: string) => void,
  formatError: (error: string) => string
): Promise<boolean> {
  setBusy(target.team_id); setError('');
  try {
    const result = await invoke(target);
    if (!result.ok) { setError(formatError(result.error)); return false; }
    return true;
  } catch (error) {
    setError(formatError(error instanceof Error ? error.message : String(error)));
    return false;
  } finally {
    setBusy(null);
  }
}
