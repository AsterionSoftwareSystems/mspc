'use strict';

/**
 * t-2063 (god): no test in this repo may open a window on a real display
 * again. `:1`, which every `.electron.test.cjs` file in this repo used to
 * default `DISPLAY` to, turned out to be the human's own live KDE Plasma/
 * Wayland desktop (confirmed via `w`/`loginctl` — not a floor Xvfb). Every
 * env this module builds is an explicit allowlist; `DISPLAY`/
 * `WAYLAND_DISPLAY`/`XDG_RUNTIME_DIR`/`DBUS_SESSION_BUS_ADDRESS` are never
 * inherited from the ambient environment, full stop.
 *
 * `--ozone-platform=headless` was then tried for real, several times, with
 * this exact clean env, against both this app's packaged AppImage and the
 * bare dev `electron` binary used by these test files: the AppImage crashes
 * shortly after boot (repeated crashpad `pread64: Input/output error`,
 * never reaching a renderer); the bare binary against a real test fixture
 * (t570-window-guard-main.cjs) never crashes but hangs indefinitely,
 * producing no output at all. Kelly's own review hit a matching
 * inconclusive hang independently. This is NOT solved — `headlessWorks`
 * below is the preflight every file in this module's care must run before
 * trusting a headless launch, so that known failure (crash OR hang OR,
 * belt-and-suspenders, an actual compositor-socket fd somehow still open)
 * turns into a clean, clearly-explained SKIP rather than a 45-second hang,
 * a cryptic failure, or — the thing all of this exists to prevent — quietly
 * falling back to a real display.
 */

const { spawn } = require('node:child_process');
const { compositorSocketOf } = require('./t2063-compositor-check.cjs');

/** The exact variables a real desktop session sets, and exactly the ones that made `:1` look safe when it was
 *  not (DISPLAY, WAYLAND_DISPLAY) plus the two that would hand a spawned process the means to reach one anyway
 *  (XDG_RUNTIME_DIR — where the Wayland/X11 socket actually lives; DBUS_SESSION_BUS_ADDRESS — a path to the
 *  session bus a compositor can be reached through). Kelly's review, G3: this list is also what `spawnHeadless`
 *  refuses to ever let through, structurally, not just by omission here. */
const DISPLAY_VARS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];

function assertNoDisplayVars(env, label) {
  for (const k of DISPLAY_VARS) {
    if (env && Object.prototype.hasOwnProperty.call(env, k)) {
      throw new Error(`t-2063: refusing to let ${k} reach a spawned process via ${label} — never fall back to a real display`);
    }
  }
}

/** Never DISPLAY/WAYLAND_DISPLAY/XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS —
 *  those are exactly the ones a real desktop session sets, and exactly the
 *  ones that made `:1` look safe when it was not. */
function headlessEnv(extra = {}) {
  const env = {};
  for (const k of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  return { ...env, ...extra };
}

/** G2 (Kelly's review): `compositorSocketOf` returns `null` when it cannot prove isolation — the fd dir or
 *  /proc/<pid>/net/unix was unreadable, OR the pid is already gone. That second case is not a mystery: a process
 *  that exited (crashed, or finished clean) between being spawned and this check running is common with a
 *  fast-exiting probe, and holds no fds at all, compositor or otherwise — there is nothing left TO check, and
 *  refusing a probe for simply having already exited would be wrong. Disambiguated with the child's OWN exit
 *  state, which Node sets synchronously before emitting 'exit' (safe to read here even mid-race with that event).
 *  Returns `'safe'` (no compositor fd, process still running or caller didn't need to know), `'exited'` (the pid
 *  is gone — caller must decide from `child.exitCode`/`child.signalCode` itself, not this check), or a refusal. */
function checkNoCompositorSocket(child, out) {
  const socket = compositorSocketOf(child.pid);
  if (socket === false) return 'safe';
  if (socket !== null) return { ok: false, reason: `compositor socket detected (${socket}) — refusing to trust this as headless`, out };
  if (child.exitCode !== null || child.signalCode !== null) return 'exited';
  return { ok: false, reason: 'compositor socket could not be ruled out (unreadable /proc on a still-running process) — refusing to trust this as headless', out };
}

/** G3 (Kelly's review, blocking): a text-pattern guardian cannot enumerate every JS shape that lets an ambient
 *  display variable reach a spawned process (no `env` option at all — silently inherits everything; `env:
 *  process.env`; a literal `DISPLAY: ':1'` in an object; `Object.assign`; bracket assignment — her 6 planted
 *  shapes, 5 of which the original guardian missed entirely). The fix is structural instead of textual: this is
 *  the ONE function in this repo's tests allowed to build the env for, and launch, a real Electron binary or
 *  AppImage — t2063-no-display-default.test.cjs's guardian fails any OTHER file that does either. It throws
 *  before spawning anything if a display variable is present in `extraEnv` (a caller trying to sneak one in) OR
 *  in the env `headlessEnv` actually built (defence in depth against that allowlist itself regressing) — never a
 *  silent pass-through, matching the exact failure this whole card exists to prevent. */
function spawnHeadless(bin, args, extraEnv = {}, spawnOpts = {}) {
  assertNoDisplayVars(extraEnv, 'extraEnv passed to spawnHeadless');
  const env = headlessEnv(extraEnv);
  assertNoDisplayVars(env, 'the env spawnHeadless built');
  return spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], ...spawnOpts, env });
}

/** Spawns `bin` with `probeArgs` + `--ozone-platform=headless` under
 *  `headlessEnv()`, and decides within `probeMs` whether this app can even
 *  boot headless here at all. Never returns `ok: true` just because nothing
 *  obviously went wrong in the probe window — a hang (the confirmed failure
 *  mode here) looks exactly like "still starting up" until the timeout, so
 *  `ok` only becomes true if the process actually produced a result:
 *   - `readyPattern` (preferred — the most faithful check, since it is the
 *     SAME real fixture + real "I'm up" signal the actual test later
 *     depends on): a match against accumulated stdout+stderr resolves
 *     `ok: true` immediately, without waiting out the rest of `probeMs`.
 *   - exited with code 0.
 *   - still running with no compositor socket AND `expectRunning: true`
 *     (a weaker fallback for a probe with no landmark string to watch for —
 *     prefer `readyPattern` when the real fixture has one).
 *  Always kills the probed process before returning. */
async function headlessWorks(bin, probeArgs, { probeMs = 6000, expectRunning = false, readyPattern = null } = {}) {
  const child = spawnHeadless(bin, [...probeArgs, '--ozone-platform=headless']);
  let out = '';
  let readyResolve;
  const ready = new Promise((resolve) => { readyResolve = resolve; });
  const onOutput = (d) => {
    out += d;
    if (readyPattern && readyPattern.test(out)) readyResolve({ ready: true });
  };
  child.stdout.on('data', onOutput);
  child.stderr.on('data', onOutput);
  // Registered IMMEDIATELY, before any await: 'error' (bin missing/EACCES —
  // Node throws this as an uncaught exception with no listener) and 'exit'
  // (a near-instant process, e.g. a quick smoke probe, can exit before the
  // compositor-socket check below even finishes waiting — a listener
  // attached only AFTER that wait would miss the event entirely, since
  // 'exit' never replays for a late subscriber).
  const spawnError = new Promise((resolve) => child.once('error', (e) => resolve({ spawnError: e })));
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ exited: true, code, signal })));
  try {
    const early = await Promise.race([
      spawnError,
      exited,
      readyPattern ? ready : new Promise(() => {}),
      new Promise((r) => setTimeout(() => r(null), 400))
    ]);
    if (early?.spawnError) return { ok: false, reason: `failed to spawn: ${early.spawnError.message}`, out };
    if (early?.ready) return { ok: true, out }; // the real fixture is already up — no need to wait further
    // early?.exited (the fast-exit race) and a null-but-exited compositor check both land here: the race between
    // this check and the 'exit' event is real (a fast probe can finish between the 400ms timer firing and this
    // synchronous check running), so `exited`-ness is read off `child` itself, not off which promise "won".
    if (!early?.exited) {
      const check = checkNoCompositorSocket(child, out);
      if (check !== 'safe' && check !== 'exited') return check;
    }
    if (early?.exited || child.exitCode !== null || child.signalCode !== null) {
      const code = early?.exited ? early.code : child.exitCode;
      const signal = early?.exited ? early.signal : child.signalCode;
      if (signal || (code !== null && code !== 0)) return { ok: false, reason: `crashed headless (code=${code}, signal=${signal}) — see t-2063`, out };
      return { ok: true, out };
    }
    const outcome = await Promise.race([
      exited,
      spawnError,
      readyPattern ? ready : new Promise(() => {}),
      new Promise((r) => setTimeout(() => r({ exited: false }), probeMs))
    ]);
    if (outcome.spawnError) return { ok: false, reason: `failed to spawn: ${outcome.spawnError.message}`, out };
    if (outcome.ready) return { ok: true, out };
    if (!outcome.exited) {
      if (expectRunning) {
        const check = checkNoCompositorSocket(child, out);
        if (check !== 'safe' && check !== 'exited') return check;
        if (check === 'exited' && (child.signalCode || (child.exitCode !== null && child.exitCode !== 0))) {
          return { ok: false, reason: `crashed headless (code=${child.exitCode}, signal=${child.signalCode}) — see t-2063`, out };
        }
        return { ok: true, out }; // still running (the expected shape), or exited clean in the gap
      }
      return { ok: false, reason: `no result within ${probeMs}ms (confirmed to hang headless here as of 2026-10-23 — see t-2063)`, out };
    }
    if (outcome.signal || (outcome.code !== null && outcome.code !== 0)) {
      return { ok: false, reason: `crashed headless (code=${outcome.code}, signal=${outcome.signal}) — see t-2063`, out };
    }
    return { ok: true, out };
  } finally {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

/** The preflight question is the same for every mode/scenario a given test
 *  FILE runs — asking it once per file (memoized by `bin`), not once per
 *  test, keeps a doomed environment from needlessly waiting out the probe
 *  window N times over. */
const memo = new Map();
function headlessWorksOnce(bin, probeArgs, opts) {
  if (!memo.has(bin)) memo.set(bin, headlessWorks(bin, probeArgs, opts));
  return memo.get(bin);
}

/** Tests only. */
function resetHeadlessPreflightMemoForTests() {
  memo.clear();
}

module.exports = { headlessEnv, spawnHeadless, headlessWorks, headlessWorksOnce, resetHeadlessPreflightMemoForTests, DISPLAY_VARS, checkNoCompositorSocket, assertNoDisplayVars };
