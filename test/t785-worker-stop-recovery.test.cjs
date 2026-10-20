'use strict';

/**
 * t-785 — THE STOP BUTTON SAID "stopping…" FOREVER WHEN THE STOP DID NOT HAPPEN.
 *
 * `WorkersTab` flipped a local `stopping[workerId]` flag on click and never cleared it. The flag
 * disables the button and swaps its label, so on the happy path nobody notices: the worker dies,
 * the row leaves the next listing, and the flag goes with it. On any FAILURE the row stays, the
 * flag stays true, and the button is disabled and mislabelled until the component is remounted —
 * with the error swallowed by a `.catch()` whose comment said it would be "surfaced by the row
 * vanishing or not".
 *
 * AND THE FAILURE THAT MATTERS DOES NOT REJECT. `workers:stop` RESOLVES `{ ok: false, error }` for
 * every declared refusal — unknown id, no such live worker, a kill that threw — so the old code's
 * `.catch()` could not have seen them even if it had wanted to. Only a handler that throws rejects.
 * That is why these cases assert the EXACT rendered state for BOTH shapes of failure rather than
 * "something went wrong": an assert on the exact value catches a wrong reading of the result in
 * either direction, which is the lesson t-857's gate paid for.
 *
 * WHAT IS PINNED: on rejection and on `ok:false` the button returns to actionable, the error text
 * main sent is shown, a retry works WITHOUT a remount, a success clears the error, and a failure
 * on one worker leaves every other worker's button alone.
 *
 * WHAT IS NOT PINNED, said plainly: no DOM, no CSS, no real Electron IPC. This drives the
 * component's own hooks and reads the element tree it returns, so it measures the component's
 * state machine and not how a browser paints it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** A live worker as `workers:list` reports it. */
const worker = (id, over = {}) => ({
  workerId: id, name: `worker ${id}`, baseBranch: 'main', ageMs: 1000, idleMs: 100,
  tokens: 10, hasSlack: false, releasing: false, ptyAlive: true, ...over
});

/**
 * The component's own hooks, driven by hand: state persists across renders and a setter marks the
 * tree stale, exactly as React's does. Effects run once, so the initial `refresh()` really happens.
 */
function mount(tsxPath, exportName, stubs) {
  const slots = new Map();
  const effectsRun = new Set();
  let cursor = 0;
  const pending = [];
  const react = {
    ...React,
    useState(init) {
      const k = cursor; cursor += 1;
      if (!slots.has(k)) slots.set(k, typeof init === 'function' ? init() : init);
      return [slots.get(k), (next) => {
        slots.set(k, typeof next === 'function' ? next(slots.get(k)) : next);
      }];
    },
    useCallback(fn) { cursor += 1; return fn; },
    useMemo(fn) { cursor += 1; return fn(); },
    useRef(init) {
      const k = `r${cursor}`; cursor += 1;
      if (!slots.has(k)) slots.set(k, { current: init });
      return slots.get(k);
    },
    useEffect(fn) {
      const k = `e${cursor}`; cursor += 1;
      if (!effectsRun.has(k)) { effectsRun.add(k); pending.push(fn); }
    }
  };
  const out = ts.transpileModule(read(tsxPath), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  const resolve = (r) => (r === 'react' ? react : (stubs[r] ?? require(r)));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, resolve);
  const Component = mod.exports[exportName];
  return {
    render() {
      cursor = 0;
      const tree = Component({});
      while (pending.length) { const fn = pending.shift(); fn(); }
      return tree;
    }
  };
}

/** Every element in the tree, flattened — `children` can be a node, an array, or nested arrays. */
function nodes(el, out = []) {
  if (el == null || typeof el !== 'object') return out;
  if (Array.isArray(el)) { for (const c of el) nodes(c, out); return out; }
  out.push(el);
  const kids = el.props && el.props.children;
  if (kids != null) nodes(kids, out);
  return out;
}

/** The stub PixelButton is identified by type, so a button is found however it is nested. */
function buttons(tree, Pixel) { return nodes(tree).filter((n) => n.type === Pixel); }

/** Everything rendered as text, joined — the error line has to be SOMEWHERE in the tree. */
function text(tree) {
  return nodes(tree)
    .flatMap((n) => {
      const kids = n.props && n.props.children;
      const flat = Array.isArray(kids) ? kids : [kids];
      return flat.filter((c) => typeof c === 'string');
    })
    .join(' | ');
}

const flush = () => new Promise((r) => setImmediate(r));

/**
 * A click a PERSON could make: a disabled button swallows it. Calling `onClick` directly would
 * make every "retry" case pass against the stuck button this card exists to fix — the harness
 * would be measuring the handler instead of the UI.
 */
function click(button) {
  if (button.props.disabled) return false;
  button.props.onClick();
  return true;
}

/** One mounted tab over a scripted `workers:list` / `workers:stop` pair. */
function tab(live, stopImpl) {
  const calls = [];
  const Pixel = (p) => React.createElement('button', p);
  global.window = {
    cth: {
      listWorkers: async () => ({ live: live(), preserved: [], maxWorkers: 4 }),
      stopWorker: async (id) => { calls.push(id); return stopImpl(id); },
      // t-2045: the quarantine section's own poll — unrelated to this card's stop-button
      // behaviour, but the component now calls it unconditionally on mount.
      listQuarantine: async () => [],
      confirmDeleteQuarantine: async () => ({ deleted: false, reason: 'not exercised by this test' })
    }
  };
  const stubs = {
    'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? `${k}|${JSON.stringify(o)}` : k) }) },
    '@/store/store': { useStore: (sel) => sel({ agents: [] }) },
    '@/hooks/whenVisible': { whenVisible: (f) => f },
    './PixelButton': { PixelButton: Pixel }
  };
  ticks.length = 0;
  const m = mount('src/renderer/src/components/WorkersTab.tsx', 'WorkersTab', stubs);
  return { m, Pixel, calls };
}

/**
 * The component polls every POLL_MS. Real timers would make the tests racy, so the interval is
 * captured instead of scheduled and `tick()` fires it by hand — the poll is part of the behaviour
 * here (it is what re-reads main's listing), so it has to be drivable, not merely suppressed.
 */
const ticks = [];
const realInterval = global.setInterval;
const realClear = global.clearInterval;
test.before(() => {
  global.setInterval = (fn) => { ticks.push(fn); return 0; };
  global.clearInterval = () => {};
});
test.after(() => { global.setInterval = realInterval; global.clearInterval = realClear; });

async function tick(m) {
  for (const fn of ticks) fn();
  await flush(); await flush();
  return m.render();
}

/* ───────────── 1–2 · the two shapes of failure, both asserted exactly ───────────── */

test('t-785 (1) a stop that REJECTS leaves the button actionable and shows the error', async () => {
  const live = [worker('w1')];
  const { m, Pixel } = tab(() => live, () => { throw new Error('ipc exploded'); });
  m.render(); await flush();
  const before = buttons(m.render(), Pixel)[0];
  assert.equal(before.props.disabled, false, 'precondition: the button starts actionable');

  assert.equal(click(before), true);
  await flush(); await flush();
  const after = buttons(m.render(), Pixel)[0];
  assert.equal(after.props.disabled, false, 'a stop that never happened must not disable the button');
  assert.equal(after.props.children, 'workersTab.stop', 'and must not keep claiming "stopping…"');
  assert.match(text(m.render()), /ipc exploded/, 'the error main produced has to be visible');
});

test('t-785 (2) a stop that RESOLVES { ok: false } does the same — and this is the common one', async () => {
  // `workers:stop` resolves this for every declared refusal (unknown id, no such live worker, a
  // kill that threw). The old `.catch()` could not see it at all.
  const live = [worker('w1')];
  const { m, Pixel } = tab(() => live, () => ({ ok: false, error: 'no such live worker' }));
  m.render(); await flush();
  click(buttons(m.render(), Pixel)[0]);
  await flush(); await flush();

  const after = buttons(m.render(), Pixel)[0];
  assert.equal(after.props.disabled, false);
  assert.equal(after.props.children, 'workersTab.stop');
  assert.match(text(m.render()), /no such live worker/, 'the reason main NAMED must be the one shown');
  assert.doesNotMatch(text(m.render()), /workersTab\.stopFailedUnknown/,
    'and a named reason must NOT come out as the reasonless sentence — the other half of W4');
});

/* ───────────── 3 · retry without a remount ───────────── */

test('t-785 (3) after a failure the same button can be clicked again — no remount', async () => {
  const live = [worker('w1')];
  let attempt = 0;
  const { m, Pixel, calls } = tab(() => live, () => {
    attempt += 1;
    return attempt === 1 ? { ok: false, error: 'busy' } : { ok: true };
  });
  m.render(); await flush();
  assert.equal(click(buttons(m.render(), Pixel)[0]), true);
  await flush(); await flush();
  assert.deepEqual(calls, ['w1'], 'precondition: exactly one attempt so far');

  assert.equal(click(buttons(m.render(), Pixel)[0]), true,
    'the button has to be clickable again — a disabled one swallows the retry');
  await flush(); await flush();
  assert.deepEqual(calls, ['w1', 'w1'], 'the retry must reach main without remounting the tab');
  assert.doesNotMatch(text(m.render()), /busy/, 'and the stale error must be gone once it succeeded');
});

/* ───────────── 4–5 · success must not become the same trap ───────────── */

test('t-785 (4) a stop that SUCCEEDS shows no error, and main owns the "stopping" label', async () => {
  // While main reports `releasing`, the row legitimately reads "stopping…" — that state comes from
  // the listing, which is measured, not from a local flag nobody ever clears.
  let live = [worker('w1')];
  const { m, Pixel } = tab(() => live, () => { live = [worker('w1', { releasing: true })]; return { ok: true }; });
  m.render(); await flush();
  click(buttons(m.render(), Pixel)[0]);
  await flush(); await flush();

  const after = buttons(m.render(), Pixel)[0];
  assert.equal(after.props.disabled, true, 'main says releasing, so the button stays disabled');
  assert.equal(after.props.children, 'workersTab.stoppingEllipsis');
  assert.doesNotMatch(text(m.render()), /workersTab\.stopFailed/, 'a success must not leave an error behind');
});

test('t-785 (5) a worker that main stops REPORTING is simply gone — no orphan state', async () => {
  let live = [worker('w1'), worker('w2')];
  const { m, Pixel } = tab(() => live, () => { live = [worker('w2')]; return { ok: true }; });
  m.render(); await flush();
  click(buttons(m.render(), Pixel)[0]);
  await flush(); await flush();

  const rest = buttons(m.render(), Pixel);
  assert.equal(rest.length, 1, 'only w2 is left');
  assert.equal(rest[0].props.disabled, false, 'and it was never touched');
});

/* ───────────── 6 · the failure is per-worker ───────────── */

test('t-785 (6) one worker failing leaves every other row alone', async () => {
  const live = [worker('w1'), worker('w2')];
  const { m, Pixel } = tab(() => live, (id) => (id === 'w1' ? { ok: false, error: 'w1 is stuck' } : { ok: true }));
  m.render(); await flush();
  click(buttons(m.render(), Pixel)[0]);
  await flush(); await flush();

  const [b1, b2] = buttons(m.render(), Pixel);
  assert.equal(b1.props.disabled, false);
  assert.equal(b2.props.disabled, false, "w2's button must not be disabled by w1's failure");
  assert.equal(b2.props.children, 'workersTab.stop');
  assert.match(text(m.render()), /w1 is stuck/);
});

/* ───────────── 7 · a refusal with no text still says something ───────────── */

test('t-785 (7) `{ ok: false }` with no error text still tells the operator it failed', async () => {
  const live = [worker('w1')];
  const { m, Pixel } = tab(() => live, () => ({ ok: false }));
  m.render(); await flush();
  click(buttons(m.render(), Pixel)[0]);
  await flush(); await flush();

  assert.equal(buttons(m.render(), Pixel)[0].props.disabled, false);
  // The UNKNOWN sentence by name, not by prefix. `workersTab.stopFailed` is a prefix of
  // `workersTab.stopFailedUnknown`, so matching the shorter key accepts BOTH branches and leaves
  // the reasonless one with no executable pin — Kelly's W4, and the same prefix class as t-564's.
  // Both directions are asserted: the unknown sentence is there, and the named one (which this
  // harness renders with its interpolation payload) is not.
  assert.match(text(m.render()), /workersTab\.stopFailedUnknown/,
    'silence from main is still a failure, and it has its OWN sentence');
  assert.doesNotMatch(text(m.render()), /workersTab\.stopFailed\|/,
    'and it must not be the named sentence carrying an undefined reason');
});

/* ───────────── 8 · worker ids REPEAT, so an error must not outlive its worker ───────────── */

test('t-785 (8) a new worker with a REUSED id does not inherit the old one\'s failure', async () => {
  // `workerId` is `worker-<request id>` and main only refuses a duplicate that is live right now,
  // so the same id comes back on a later request. An error map keyed by that id must be pruned to
  // what the listing still carries, or the new worker's row opens already accusing itself.
  let live = [worker('w1')];
  const { m, Pixel } = tab(() => live, () => ({ ok: false, error: 'first life failed' }));
  m.render(); await flush();
  click(buttons(m.render(), Pixel)[0]);
  await flush(); await flush();
  assert.match(text(m.render()), /first life failed/, 'precondition: the failure is on screen');

  live = [];                       // the worker finishes on its own and leaves the listing
  await tick(m);                   // …and the next poll is what notices
  live = [worker('w1')];           // a later request reuses the id
  await tick(m);

  assert.doesNotMatch(text(m.render()), /first life failed/,
    "a fresh worker must not open showing the previous life's error");
  assert.equal(buttons(m.render(), Pixel)[0].props.disabled, false);
});

/* ───────────── 9 · the two strings this card adds ───────────── */

test('t-785 (9) the failure strings exist, and the reason main sent reaches the sentence', () => {
  // SCOPED TO en.json ON PURPOSE. Propagation to the other locales is `locale-parity`'s job — it
  // asserts every locale carries EXACTLY en's key tree, so a key present here is present there or
  // that guard is red. Enumerating the locale directory HERE would make this a repo-wide guard
  // (t-750's manifest) over two keys that belong to this feature, which is the duplication the
  // floor rule exists to prevent. What is adjacent to this card is asserted here; what is
  // tree-wide stays with the guard that owns it.
  const en = JSON.parse(fs.readFileSync(
    path.join(ROOT, 'src/renderer/src/i18n/locales/en.json'), 'utf8'));
  assert.equal(typeof en.workersTab.stopFailed, 'string');
  assert.equal(typeof en.workersTab.stopFailedUnknown, 'string');
  assert.match(en.workersTab.stopFailed, /\{\{error\}\}$/,
    'the reason main sent has to reach the string, and at the END — an error dropped mid-sentence '
    + 'is the t-437 hazard the same way t-815 wrote it');
  assert.doesNotMatch(en.workersTab.stopFailedUnknown, /\{\{/,
    'the reasonless case has nothing to interpolate: it must read as a finished sentence');
});
