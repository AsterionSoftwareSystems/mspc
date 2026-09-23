/**
 * t-798 — the offload dialog's logic, out of the component so a test can drive it.
 *
 * What the dialog does that could be silently WRONG is not markup: it is which machines are
 * offerable, how free text becomes the lists the classifier judges, and which sentence a refusal
 * gets. Those three live here so they can be driven directly, rather than through a re-created
 * React environment — t-778: a harness that rebuilds the environment of the code under test goes
 * stale without ever failing, and the one in t520-stage3 is a hand-rolled hook shim local to that
 * file. Copying it here would be inheriting that problem, so the seam moves instead (t-771).
 */
import type { TeamOffloadFacts, TeamOffloadRequest, TeamPeerView } from '../../../shared/teamsIpc';

/**
 * Free text to the list the classifier judges. Blank lines are dropped and every entry trimmed,
 * because a boundary of `"  "` is not a boundary — and `classifyOffload` counts entries, so a
 * stray newline would otherwise pass a list off as populated when it says nothing.
 */
export function lines(value: string): string[] {
  return value.split('\n').map((line) => line.trim()).filter(Boolean);
}

/**
 * Only a peer that has CONSENTED to orchestration can be sent work. Offering the others would be
 * offering a button whose only possible outcome is a refusal several layers down, on the far
 * machine — the "gate that refuses for a reason nobody can read" failure, one dialog earlier.
 */
export function offerablePeers(peers: readonly TeamPeerView[] | undefined): TeamPeerView[] {
  return (peers ?? []).filter((p) => p.orchestrationConsent === true);
}

/** The label to show for a machine: its codename, else its team name, else the raw id. */
export function peerLabel(peer: TeamPeerView): string {
  return peer.codename ?? peer.team_name ?? peer.team_id;
}

/**
 * The refusal's own sentence, with a named fallback.
 *
 * `describeOffload` refuses under ten distinct names and they mean genuinely different things to
 * the person standing here: `base-undeterminable` is "your git is broken", `repo-not-registered`
 * is "register this repo first", `human-qa` is "this card is waiting on you". Returning one
 * generic key for all of them is how an operator concludes the feature is simply broken. The
 * fallback exists for a reason that is NOT laziness: main can also answer with a raw exception
 * message (the store throwing), and that must still land on a sentence rather than a blank.
 */
export function refusalKeys(reason: string): string[] {
  return [`teams.offload.refused.${reason}`, 'teams.offload.refused.unknown'];
}

export interface OffloadForm {
  peerId: string;
  repo: string;
  objective: string;
  output: string;
  tools: string;
  boundaries: string;
  acceptance: string;
  evidence: string;
  tokens: string;
  usd: string;
  wallMinutes: string;
  deadlineHours: string;
  facts: TeamOffloadFacts;
}

/**
 * A number typed into a text input — where BLANK IS NOT ZERO.
 *
 * `Number('')` is `0`, and that one JS wart is a real hazard here: an operator who clears the
 * token field would otherwise propose a genuine task with a ceiling of zero, which
 * `describeOffload` accepts (0 is finite and non-negative) rather than refuses. The refusal is
 * the correct outcome, so an empty or whitespace-only field becomes `NaN` and lands on
 * `invalid-request`. Caught by this card's own test, which asserted the behaviour the comment
 * claimed before the code did it.
 */
function typedNumber(value: string): number {
  return value.trim() === '' ? Number.NaN : Number(value);
}

/**
 * The form as the main process will receive it.
 *
 * A field that is not a number stays non-finite ON PURPOSE rather than being coerced to a
 * default: `describeOffload` refuses a non-finite budget as `invalid-request`.
 */
export function buildProposeRequest(cardId: string, form: OffloadForm): TeamOffloadRequest {
  return {
    card_id: cardId,
    destination_team_id: form.peerId,
    repo_path: form.repo,
    description: {
      objective: form.objective.trim(),
      output: form.output.trim(),
      tools: lines(form.tools),
      boundaries: lines(form.boundaries),
      acceptance_criteria: lines(form.acceptance),
      expected_evidence: lines(form.evidence)
    },
    // The tools the work may use ARE the capabilities the far machine must have; keeping them as
    // two independently typed lists would let them disagree with nothing to reconcile them.
    required_capabilities: lines(form.tools),
    remote_budget_ceiling: {
      tokens: typedNumber(form.tokens),
      usd: typedNumber(form.usd),
      wall_ms: typedNumber(form.wallMinutes) * 60_000
    },
    deadline_ms: typedNumber(form.deadlineHours) * 3_600_000,
    facts: form.facts
  };
}
