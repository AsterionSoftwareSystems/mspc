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
 * inconclusive hang independently. `headlessWorks` below is the preflight
 * every file in this module's care must run before trusting a headless
 * launch, so that a known failure (crash OR hang OR, belt-and-suspenders, an
 * actual compositor-socket fd somehow still open) turns into a clean,
 * clearly-explained SKIP rather than a 45-second hang, a cryptic failure, or
 * — the thing all of this exists to prevent — quietly falling back to a real
 * display.
 *
 * t-2063 (Jim, 2026-10-24): the hang/crash above IS now solved for a real
 * Electron launch — see `withHeadlessElectronFlags` below. Two things,
 * neither obvious from the flag alone:
 *  1. A FRAMED BrowserWindow crashes Electron's headless Ozone backend (a
 *     null function pointer, PC=0x0, at window creation). `headless-shim.cjs`
 *     forces frame:false on every window an app creates, without touching
 *     app code — loaded with Electron's own `-r`.
 *  2. SwiftShader (bundled in node_modules/electron/dist already) plus
 *     --ozone-override-screen-size give a REAL-sized, WebGL-capable window;
 *     without the screen-size override every window is 1x1.
 * Proven safe with Kelly's fake-compositor probe (ss -xpn on every socket of
 * every spawned Electron process, main/GPU/renderer/utility, against a
 * private FAKE wayland-0 planted specifically to catch a fallback): zero
 * real-display sockets, in 5 repeated runs, even with XDG_SESSION_TYPE=
 * wayland deliberately set as a lure. See
 * research/munder-difflin/t-2063-private-display-jim.md.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { compositorSocketOf } = require('./t2063-compositor-check.cjs');

/** The three that must NEVER reach a spawned process, from any source, full stop. DISPLAY/WAYLAND_DISPLAY are
 *  exactly the ones that made `:1` look safe when it was not. XDG_SESSION_TYPE=wayland is Jim's proven trigger
 *  for Electron's OWN Wayland-fallback probing of $XDG_RUNTIME_DIR/wayland-0 even with WAYLAND_DISPLAY unset
 *  (his LURE test); headlessEnv() never sets it either, but a caller's `extraEnv` previously could, unblocked —
 *  closed here, defensively, even though no current caller does. */
const FORBIDDEN_DISPLAY_VARS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE'];
/** t-2063 (Jim): the other two ride-alongs that hand a spawned process the MEANS to reach a real compositor even
 *  with DISPLAY/WAYLAND_DISPLAY unset — XDG_RUNTIME_DIR names where the socket actually lives (several
 *  libraries construct it as `/run/user/<uid>` themselves when it is simply unset — Kelly's H1 finding, in
 *  hive/bin/heavy, a different script with the same class of gap), and DBUS_SESSION_BUS_ADDRESS is a path to
 *  the session bus a compositor can be reached through. `headlessEnv()` below no longer merely OMITS these —
 *  Jim's proven recipe sets them explicitly, to a private, dead value, which is the ONE env shape actually
 *  verified with the fake-compositor probe (an unset variant was never checked, so it is not assumed equally
 *  safe). A caller (extraEnv) must still never be allowed to set either, to anything — headlessEnv() alone owns
 *  them. */
const PRIVATE_ONLY_DISPLAY_VARS = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
/** Kept for anything that still wants "every variable this module cares about" (the original shape, before
 *  XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS became "private-but-present" instead of "absent"). */
const DISPLAY_VARS = [...FORBIDDEN_DISPLAY_VARS, ...PRIVATE_ONLY_DISPLAY_VARS];

/** `extraEnv` (a caller's own additions) may never set ANY of the four — including the two headlessEnv() itself
 *  now sets, since letting a caller override those would defeat the point of owning them centrally. */
function assertNoDisplayVars(env, label) {
  for (const k of DISPLAY_VARS) {
    if (env && Object.prototype.hasOwnProperty.call(env, k)) {
      throw new Error(`t-2063: refusing to let ${k} reach a spawned process via ${label} — never fall back to a real display`);
    }
  }
}

/** Defence in depth on the FINAL, built env (G3): DISPLAY/WAYLAND_DISPLAY must be absent, full stop.
 *  XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS are now always PRESENT (headlessEnv sets them) — checked instead
 *  against the one thing that actually matters: that they are rooted under this OS's own temp dir, i.e. the
 *  private directory headlessEnv() itself just created, never a real runtime dir or bus address a regression
 *  (or some other code path) might have let through. */
function assertBuiltEnvIsPrivate(env, label) {
  for (const k of FORBIDDEN_DISPLAY_VARS) {
    if (env && Object.prototype.hasOwnProperty.call(env, k)) {
      throw new Error(`t-2063: refusing to let ${k} reach a spawned process via ${label} — never fall back to a real display`);
    }
  }
  const tmp = os.tmpdir();
  const runtimeDir = env?.XDG_RUNTIME_DIR;
  if (!runtimeDir || !runtimeDir.startsWith(tmp)) {
    throw new Error(`t-2063: XDG_RUNTIME_DIR via ${label} is not a private temp dir (${JSON.stringify(runtimeDir)}) — refusing`);
  }
  const bus = env?.DBUS_SESSION_BUS_ADDRESS;
  if (!bus || !bus.startsWith(`unix:path=${tmp}`)) {
    throw new Error(`t-2063: DBUS_SESSION_BUS_ADDRESS via ${label} is not the private dead bus (${JSON.stringify(bus)}) — refusing`);
  }
}

/** A fresh, private, empty XDG_RUNTIME_DIR (mode 0700, Jim's proven shape) and a DEAD DBUS_SESSION_BUS_ADDRESS
 *  (a path nothing listens on, inside that same private dir) — one pair per call, never reused, never the
 *  ambient one. `dirsOut`, when given, gets the created dir pushed onto it (t-2063 N1, Kelly: so a caller can
 *  remove it later — this function itself never does, it does not know when it is safe to). */
function privateRuntimeEnv(dirsOut) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-rt-'));
  fs.chmodSync(dir, 0o700);
  dirsOut?.push(dir);
  return { XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(dir, 'no-bus')}` };
}

/** DISPLAY/WAYLAND_DISPLAY: never, from anywhere. HOME/XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS: always a
 *  FRESH, private value (never the real ones) — Jim's proven env shape, not merely "whatever the ambient
 *  session happens to leave out". PATH/LANG/LC_ALL/LC_CTYPE/TMPDIR: the real ones (locale/temp-dir plumbing
 *  unrelated to the display concern; several fixtures and node-pty need a real TMPDIR/PATH to work at all).
 *  `dirsOut`, when given, collects the two fresh dirs this call made (t-2063 N1, Kelly: a direct caller that
 *  passes nothing is unchanged — this is for spawnHeadless, which knows exactly when its child is done with
 *  them and removes them then; a bare headlessEnv() call on its own, as in a test, leaks the same single pair
 *  it always did, same as before this fix). */
function headlessEnv(extra = {}, dirsOut) {
  const env = {};
  for (const k of ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-home-'));
  dirsOut?.push(home);
  env.HOME = home;
  return { ...env, ...privateRuntimeEnv(dirsOut), ...extra };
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
  const dirs = [];
  const env = headlessEnv(extraEnv, dirs);
  assertBuiltEnvIsPrivate(env, 'the env spawnHeadless built');
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], ...spawnOpts, env });
  // t-2063 N1 (Kelly): headlessEnv()'s two fresh temp dirs are this child's alone -- removed the moment it is
  // done with them (exited, or never even started), not left to accumulate for the rest of a long test run.
  // async, not fs.rmSync: a synchronous recursive removal on EVERY child's exit, with many Electron processes
  // (main+GPU+renderer+utility, across many tests) exiting close together, was measured to perturb this very
  // module's own timing-sensitive probes elsewhere (a combined multi-file run started failing a preflight
  // test that is 100% reliable alone; reverted to confirm, reproduced, fixed by making this non-blocking).
  const cleanup = () => { for (const d of dirs) fs.rm(d, { recursive: true, force: true }, () => { /* best-effort; already gone is fine too */ }); };
  child.once('exit', cleanup);
  child.once('error', cleanup); // spawn itself failed (e.g. ENOENT): 'exit' never fires for a process that never started
  return child;
}

/** t-2063 (Jim): the shim that forces frame:false on every BrowserWindow a headless-launched CJS app creates —
 *  the OTHER half of the crash fix below (a FRAMED window is the actual cause of Electron's PC=0x0 SIGSEGV
 *  under headless Ozone, regardless of GPU flags). Loaded with Electron's own `-r` (Node's --require). */
const HEADLESS_SHIM = path.join(__dirname, 't2063-headless-shim.cjs');

/** t-2063 (Jim): a headless Electron launch needs these to boot a REAL, usable BrowserWindow rather than
 *  crashing (see HEADLESS_SHIM) or running at a 1x1 viewport with no WebGL. SwiftShader is bundled in
 *  node_modules/electron/dist already — nothing to install. Order matters for exactly one reason: `-r` is
 *  Node's own flag and must precede the app's script path in argv, or it is read as an argument TO the script
 *  instead of a Node flag — everything here is meant to go BEFORE `args`, never appended after it. */
/** t-2122: how long a REAL Electron preflight may take to print its readyPattern. It is a LAUNCH budget, not a
 *  hang detector: with a readyPattern the probe returns the moment the landmark appears, so a healthy launch pays
 *  nothing for a large bound. 12s was too tight: measured on this box (8 cores), time to `READY pty=` is ~4s idle,
 *  11-13.5s with 16 busy loops and 17-22s with 32, never a hang. In the full heavy suite (concurrency 2 on a busy floor),
 *  t552b's 12s preflight timed out (k2112 gate), and under T2063_REQUIRE_HEADLESS=1 that is a red. 75s matches the
 *  launch budget the tests already give the real launch (t552b readyTimeoutMs). Every `.electron.test.cjs` caller
 *  uses THIS constant (t2122-electron-probe-budget.test.cjs pins it), so the two can't drift apart again. */
const ELECTRON_PROBE_MS = 75_000;

const HEADLESS_OZONE_FLAGS = ['--ozone-platform=headless', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ozone-override-screen-size=1280,800'];

function withHeadlessElectronFlags(args) {
  return [...HEADLESS_OZONE_FLAGS, '-r', HEADLESS_SHIM, ...args];
}

/** t-2063 (Jim): `spawnHeadless`, specialized for a REAL Electron/AppImage launch — the flags + shim above,
 *  prepended (never appended: see `withHeadlessElectronFlags`). `spawnHeadless` itself stays generic on
 *  purpose: the preflight's own unit tests (t2063-headless-preflight.test.cjs) target plain `node`, which
 *  would reject these as "bad option", and `-r <shim>` would try to `require()` the shim as a real Electron
 *  app, which plain node is not. Every REAL `.electron.test.cjs` file should use this, never `spawnHeadless`
 *  directly, for its actual Electron/AppImage launch. */
function spawnHeadlessElectron(bin, args, extraEnv = {}, spawnOpts = {}) {
  return spawnHeadless(bin, withHeadlessElectronFlags(args), extraEnv, spawnOpts);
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
 *  `electron: true` (Jim's fix) probes the same way a REAL `.electron.test.cjs` file now launches —
 *  withHeadlessElectronFlags, not just a trailing `--ozone-platform=headless` — so the preflight's verdict
 *  actually predicts that launch. Default false: plain `node` (this file's own unit tests) would reject the
 *  extra flags and `-r` would try to load the shim as a real Electron app.
 *  Always kills the probed process before returning.
 *  t-2063 N3 (Kelly): with T2063_REQUIRE_HEADLESS=1 (unset by default — heavy/CI opts in), a failed preflight
 *  THROWS instead of resolving `{ok:false}`, so a caller doing `if (!pre.ok) return t.skip(...)` never gets
 *  the chance to turn it into a quiet skip; the preflight's own rejection fails the test. A recipe regression
 *  (the Ozone/SwiftShader/shim combination stops working here) would otherwise silently bring the 20 tests
 *  this unlocked back to a clean-looking SKIP rather than a loud failure. Left opt-in, not the default: a
 *  machine where headless genuinely cannot work (no SwiftShader shipped, a kernel too old, …) must still be
 *  allowed to skip rather than being forced red for an environment gap this card was never meant to solve. */
async function headlessWorks(bin, probeArgs, opts = {}) {
  const r = await headlessWorksProbe(bin, probeArgs, opts);
  if (!r.ok && process.env.T2063_REQUIRE_HEADLESS === '1') {
    throw new Error(`t-2063: T2063_REQUIRE_HEADLESS=1 — refusing to let this fall through to a skip: ${r.reason}`);
  }
  return r;
}

async function headlessWorksProbe(bin, probeArgs, { probeMs = 6000, expectRunning = false, readyPattern = null, electron = false } = {}) {
  const child = spawnHeadless(bin, electron ? withHeadlessElectronFlags(probeArgs) : [...probeArgs, '--ozone-platform=headless']);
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
  // t-2122: every timer this probe arms is cleared when it returns. A probe that resolves early (readyPattern) used
  // to leave its probeMs timer pending, which kept the caller's process alive for the whole budget after its tests
  // were done (t552b's file ran ~77s for ~48s of tests once the budget became 75s).
  const timers = [];
  const after = (ms, value) => new Promise((r) => { timers.push(setTimeout(() => r(value), ms)); });
  try {
    const early = await Promise.race([
      spawnError,
      exited,
      readyPattern ? ready : new Promise(() => {}),
      after(400, null)
    ]);
    if (early?.spawnError) return { ok: false, reason: `failed to spawn: ${early.spawnError.message}`, out };
    if (early?.ready) return { ok: true, out }; // the real fixture is already up — no need to wait further
    // early?.exited (the fast-exit race) and a null-but-exited compositor check both land here: the race between
    // this check and the 'exit' event is real (a fast probe can finish between the 400ms timer firing and this
    // synchronous check running), so `exited`-ness is read off `child` itself, not off which promise "won".
    // The compositor-socket leak this guards against is an X11/Wayland concern, which does not
    // exist on win32 -- there is no DISPLAY to accidentally inherit there, and /proc (which the
    // check itself needs) never exists either, so it can never answer anything but "unreadable"
    // there (t-2154). checkNoCompositorSocket's own unit test still exercises the function
    // directly with fake inputs on every OS; only this real-probe call site skips it off Linux.
    if (!early?.exited && process.platform === 'linux') {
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
      after(probeMs, { exited: false })
    ]);
    if (outcome.spawnError) return { ok: false, reason: `failed to spawn: ${outcome.spawnError.message}`, out };
    if (outcome.ready) return { ok: true, out };
    if (!outcome.exited) {
      if (expectRunning) {
        const check = process.platform === 'linux' ? checkNoCompositorSocket(child, out) : 'safe';
        if (check !== 'safe' && check !== 'exited') return check;
        if (check === 'exited' && (child.signalCode || (child.exitCode !== null && child.exitCode !== 0))) {
          return { ok: false, reason: `crashed headless (code=${child.exitCode}, signal=${child.signalCode}) — see t-2063`, out };
        }
        return { ok: true, out }; // still running (the expected shape), or exited clean in the gap
      }
      return { ok: false, reason: `no result within ${probeMs}ms: a hang, or a launch starved by load past this budget (see t-2063, t-2122)`, out };
    }
    if (outcome.signal || (outcome.code !== null && outcome.code !== 0)) {
      return { ok: false, reason: `crashed headless (code=${outcome.code}, signal=${outcome.signal}) — see t-2063`, out };
    }
    return { ok: true, out };
  } finally {
    for (const t of timers) clearTimeout(t);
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

module.exports = { ELECTRON_PROBE_MS, headlessEnv, spawnHeadless, spawnHeadlessElectron, withHeadlessElectronFlags, HEADLESS_OZONE_FLAGS, headlessWorks, headlessWorksOnce, resetHeadlessPreflightMemoForTests, DISPLAY_VARS, checkNoCompositorSocket, assertNoDisplayVars, assertBuiltEnvIsPrivate };
