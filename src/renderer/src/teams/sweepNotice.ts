import type { TeamSweepView } from '../../../shared/teamsIpc';

/**
 * t-923 — what the Teams sidebar says about the reach of the last /24 sweep. ONE decision, named
 * once, and deliberately ONE sentence.
 *
 * WHY IT EXISTS: t-921 gave this machine a TCP sweep for the peers multicast never reaches, and
 * `scanPlan` is explicit that a fixed /24 is a DECLARED BOUND and not coverage — an empty result on
 * a wider subnet does not mean nobody is there. All of that honesty went into the `team-sweep` log
 * row, which is not where the person who cannot find their other machine is looking. On screen, a
 * short candidate list still read as the whole truth.
 *
 * WHAT COVERAGE CANNOT SAY (Ryan's M1 on the first cut, and the reason the wording is hedged): the
 * sweep is not the only way a machine reaches this list. Multicast feeds `pairing.onAnnounce`
 * independently of it, so a machine on an interface the cap never looked at can be listed and
 * unscanned at the same time. A line that reads "a machine on another one IS missing from this list"
 * was then false while the list was showing it. Coverage bounds what the SCAN checked; it proves
 * nothing about the list, so every string here says MAY.
 *
 * THE RULE: state the limit, never diagnose. No host counts, no per-interface table, no netmask, no
 * advice — the discovery hint above it already carries the things a person can act on, and a second
 * wall of text there is how a real limit gets skipped. So this returns at most one key, and nothing
 * at all when the sweep had no limit worth saying (or when there has been no sweep, or main is
 * older than the field: an absent `sweep` must stay silent rather than be guessed at).
 *
 * PRECEDENCE, when more than one is true: being cut short wins, because it is the only one that
 * says the scan did not even finish what it planned; then interfaces we never looked at; then the
 * /24 bound, which is the standing limit of every complete sweep.
 */
export interface SweepNotice {
  key: 'teams.sweepInterrupted' | 'teams.sweepSkipped' | 'teams.sweepPartial';
  /** Only for `sweepSkipped`: how many interfaces were swept, out of how many were eligible. */
  vars?: { looked: number; total: number };
}

export function sweepNotice(sweep: TeamSweepView | undefined): SweepNotice | null {
  if (!sweep) return null;
  // A stop switch or a layer teardown cut it short: whatever else was true, the list is short for
  // this reason first, and it is the one a person can undo.
  if (sweep.interrupted) return { key: 'teams.sweepInterrupted' };
  const looked = sweep.interfaces?.length ?? 0;
  const skipped = sweep.skipped?.length ?? 0;
  // "We only looked at three" — the cap in t-917's bounds, visible instead of implied.
  if (skipped > 0) return { key: 'teams.sweepSkipped', vars: { looked, total: looked + skipped } };
  // Nothing to say about a sweep that covered every subnet it swept, even if it found nobody: then
  // "nobody answered" IS the whole truth and the hint above already says what to check.
  if (sweep.partial) return { key: 'teams.sweepPartial' };
  return null;
}

/**
 * t-940 R3 — what the "Search for teams" result line is made of, decided here instead of in JSX.
 *
 * The composition was three conditions inline in the component (`scanNote` present, not a failure,
 * `sweepNotice` non-null), which meant the only way to measure it was to read the source: the line
 * exists solely while the scan note does, and that note is set by an async IPC handler that
 * `renderToStaticMarkup` cannot drive. A source pin says the code is arranged a certain way, not
 * that it behaves a certain way — and this card has already paid twice for that difference.
 *
 * So the decision is a function over two plain values, and the component renders what it returns.
 *
 * THE RULE, and it is the whole reason coverage rides the result at all: a FAILED scan gets no
 * coverage line. `TeamsSnapshot.sweep` describes the last sweep that finished, which on a refused
 * scan is an older one — appending "the last scan covered 254 addresses per interface" to "the
 * scan could not run" would answer a question nobody asked with a fact about a different run.
 */
export interface ScanResultLine {
  /** The note itself, with the leading `!` failure marker stripped. */
  text: string;
  failed: boolean;
  /** The coverage to append, or null: a failure, no note, or a sweep with nothing to confess. */
  coverage: SweepNotice | null;
}

export function scanResultLine(note: string, sweep: SweepNotice | null): ScanResultLine | null {
  if (!note) return null;
  const failed = note.startsWith('!');
  return { text: failed ? note.slice(1) : note, failed, coverage: failed ? null : sweep };
}
