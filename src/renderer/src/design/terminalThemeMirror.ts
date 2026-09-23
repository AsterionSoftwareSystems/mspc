/**
 * t-773 phase 2 (pilot) — the `terminalTheme` mirror, and what it is allowed to claim.
 *
 * `App.tsx` and `FullscreenTerminal.tsx` both flip the app theme and then mirror the
 * choice into `config.terminalTheme`, which is what every agent SPAWNED FROM NOW ON gets
 * as its Claude session theme. Both did it as a bare `void window.cth.updateConfig(...)`:
 * a rejection went nowhere, so a mirror that never landed looked exactly like one that
 * did, and the next agent came up in the old palette with nothing said.
 *
 * ─── Why this re-reads instead of trusting the failure ──────────────────────────────
 *
 * `config:update` is fail-closed for the write (measured, phase 2's opening measurement:
 * `persistConfig` throws on every failure it knows about and returns only once the bytes
 * are on disk). So the failure arrives as a REJECTION — and a rejection carries an
 * `Error`, never the config. The refusal therefore tells us that our value did not land
 * and NOTHING about what did: the persisted theme could be the opposite one, or none at
 * all. The only way to learn it is to ask, which is what `read` is for.
 *
 * ─── Three outcomes, and why `unknown` carries no theme ─────────────────────────────
 *
 *   mirrored  the write landed. New agents get `persisted`.
 *   refused   the write did not land AND the re-read told us what is on disk:
 *             a theme, or `'none'` — a MEASURED absence, meaning nothing is persisted
 *             and new agents take the default.
 *   unknown   the write did not land and we could not find out what is. This variant
 *             has NO persisted field at all, so a caller cannot accidentally render an
 *             unknown as if it were a value: an unknown must not share a representation
 *             with a measured one.
 *
 * ─── What case 3 of the equivalence standard reaches here, and what it does not ─────
 *
 * The standard's third case is "lost call / unreadable". `unreadable` is the reachable
 * half and is the `unknown` outcome above. A genuinely LOST call is not reachable on
 * this channel: `ipcRenderer.invoke` rejects when the handler throws or the channel is
 * unregistered, and hangs only if the main process never replies — at which point the
 * whole app is gone, not this one mirror. No timeout is invented here to simulate it.
 */
import type { AppTheme } from './theme';

/** What is persisted, once measured. `'none'` is a measurement, not an absence of one. */
export type PersistedTerminalTheme = AppTheme | 'none';

export type MirrorOutcome =
  | { state: 'mirrored'; persisted: AppTheme }
  | { state: 'refused'; persisted: PersistedTerminalTheme; cause: string }
  | { state: 'unknown'; cause: string };

export interface MirrorDeps {
  /** `window.cth.updateConfig`. Rejects (or throws) when the write did not land. */
  write: (patch: { terminalTheme: AppTheme }) => unknown;
  /** `window.cth.getConfig`. Asked ONLY after a refusal, to learn what is on disk. */
  read: () => unknown;
}

/**
 * The cause is a DIAGNOSTIC, not copy: it is whatever the OS or main said
 * (`EACCES: permission denied, open config.json`), and the locale sentences quote it in
 * parentheses for that reason. So the few causes this module raises itself are written as
 * stable codes rather than English prose — an authored English sentence dropped inside a
 * translated one is the t-590 hole, and it is not one a diagnostic gets an exemption from.
 */
function causeOf(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  const s = typeof e === 'string' ? e : String(e ?? '');
  return s === '' || s === 'undefined' || s === 'null' ? 'unknown' : s;
}

/** Read `terminalTheme` out of a config we just re-read, or `undefined` if that config
 *  cannot be interpreted — a missing config and a config holding a value that is neither
 *  theme are both "we did not find out", never "none is persisted". */
function persistedIn(cfg: unknown): PersistedTerminalTheme | undefined {
  if (!cfg || typeof cfg !== 'object') return undefined;
  const v = (cfg as { terminalTheme?: unknown }).terminalTheme;
  if (v === 'light' || v === 'dark') return v;
  if (v === undefined || v === null) return 'none';
  return undefined;
}

export async function mirrorTerminalTheme(next: AppTheme, deps: MirrorDeps): Promise<MirrorOutcome> {
  let cause: string;
  try {
    await deps.write({ terminalTheme: next });
    return { state: 'mirrored', persisted: next };
  } catch (e) {
    cause = causeOf(e);
  }
  // THE RE-READ. Reached only on a refusal, and its own failure is not the write's
  // failure: whatever it says, the mirror did not land. It decides only WHICH of the
  // two truthful things we are allowed to say.
  try {
    const persisted = persistedIn(await deps.read());
    if (persisted === undefined) return { state: 'unknown', cause };
    return { state: 'refused', persisted, cause };
  } catch {
    return { state: 'unknown', cause };
  }
}

/**
 * The copy key for an outcome, or `undefined` when there is nothing to say.
 *
 * Four flat keys rather than one key with the palette interpolated in: a sentence that
 * has a colour name dropped into the middle of it is the t-437 hazard — it reads as
 * English word order in every locale that does not share it. Each case gets its own
 * whole sentence, and only the `cause` (an error string, not prose) interpolates.
 */
export function mirrorNoticeKey(outcome: MirrorOutcome): string | undefined {
  if (outcome.state === 'mirrored') return undefined;
  if (outcome.state === 'unknown') return 'terminalTheme.mirror.unknown';
  if (outcome.persisted === 'none') return 'terminalTheme.mirror.refusedNone';
  return outcome.persisted === 'dark'
    ? 'terminalTheme.mirror.refusedDark'
    : 'terminalTheme.mirror.refusedLight';
}

/**
 * The real bridge, bound here rather than at the call sites so both of them get the
 * same one — including this: an ABSENT bridge is a failure, not a success. Calling
 * `window.cth?.updateConfig?.(patch)` would return `undefined` and resolve, which is a
 * write that never happened reported as a write that landed. That is the whole defect
 * class this card exists for, so it is refused loudly instead.
 */
export function bridgeDeps(): MirrorDeps {
  const bridge = (): Record<string, unknown> => {
    const cth = (globalThis as { cth?: unknown }).cth
      ?? (globalThis as { window?: { cth?: unknown } }).window?.cth;
    if (!cth || typeof cth !== 'object') throw new Error('bridge-unavailable');
    return cth as Record<string, unknown>;
  };
  const call = (name: string, args: unknown[]): unknown => {
    const fn = bridge()[name];
    if (typeof fn !== 'function') throw new Error(`bridge-unavailable:${name}`);
    return (fn as (...a: unknown[]) => unknown)(...args);
  };
  return {
    write: (patch) => call('updateConfig', [patch]),
    read: () => call('getConfig', [])
  };
}

/**
 * N2 (Jim, phase-2 first-pass) — two quick toggles, and which answer is allowed to win.
 *
 * `mirror()` is fire-and-forget by design: the theme flips locally at once and the config
 * write settles later. So two fast clicks put two writes in flight, and **the one that
 * WINS is the one that resolves last, which is not necessarily the one asked for last.**
 * A slow first write landing after a fast second one would leave the second's result on
 * screen replaced by the first's — a notice describing a request the user has already
 * superseded, or worse, no notice at all because the stale one said `mirrored`.
 *
 * The counter lives here, and not inline in the hook, for the reason this whole card
 * exists: a decision buried in a component is a decision no mutation test can reach.
 */
export interface MirrorSequence {
  /** Take a ticket before starting a write. */
  issue: () => number;
  /** True only if `ticket` is newer than anything that has already settled. */
  accepts: (ticket: number) => boolean;
}

export function createMirrorSequence(): MirrorSequence {
  let issued = 0;
  let settled = 0;
  return {
    issue: () => (issued += 1),
    accepts(ticket: number): boolean {
      // `<=`, not `<`: a ticket that already settled must not be able to settle twice.
      if (ticket <= settled) return false;
      settled = ticket;
      return true;
    }
  };
}
