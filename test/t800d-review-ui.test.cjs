'use strict';

/**
 * t-800b R1 (Jim) — the execution surface has no default, because a default that passes is worse
 * than no default at all.
 *
 * The field used to start at `/bin/sh -c "true"`. That command always succeeds, so an operator who
 * clicked straight through got a green "isolated run passed" over a stranger's commit while
 * verifying precisely nothing — the ritual t-800a exists to make real would have been a formality
 * by default. Jim caught it on the one line I had already flagged as a placeholder.
 *
 * Driven through the REAL component: the committed TeamsSidebarSection, its own handlers, under a
 * minimal hooks runtime. Put a self-passing default back and these go red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const CMD = loadTs('src/renderer/src/teams/commandLine.ts');

function mount(render) {
  const cells = [];
  let cursor = 0, tree = null, depth = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; run(); }];
    },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { v: { current: initial } }; return cells[i].v; },
    useMemo(factory) { const i = cursor++; if (!(i in cells)) cells[i] = { v: factory() }; return cells[i].v; },
    useCallback: (cb) => cb,
    useEffect() { cursor++; },
    createElement: React.createElement,
    Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  function run() { if (depth > 0) return; depth += 1; try { cursor = 0; tree = render(react); } finally { depth -= 1; } }
  run();
  return { get: () => tree };
}

function component(relative, stubs, react) {
  const file = path.join(ROOT, relative);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (request === 'react') return react;
    // React's own jsx runtime: a hand-rolled `jsx: createElement` drops the children of every
    // keyed element (createElement's third argument is children, not the key), which would make a
    // mapped list look empty and pass for the wrong reason.
    if (request === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (request in stubs) return stubs[request];
    if (request.startsWith('@/') || request.startsWith('@shared/') || request.startsWith('.')) {
      const resolved = request.startsWith('@/') ? path.join('src/renderer/src', request.slice(2))
        : request.startsWith('@shared/') ? path.join('src/shared', request.slice(8))
          : path.join(path.dirname(relative), request);
      return loadTs(/\.(ts|tsx|json)$/.test(resolved) ? resolved : `${resolved}.ts`);
    }
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

function findTag(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) findTag(n, tag, out); return out; }
  if (node.type === tag) out.push(node);
  if (node.props && node.props.children !== undefined) findTag(node.props.children, tag, out);
  return out;
}
const settle = async (turns = 8) => { for (let i = 0; i < turns; i += 1) await Promise.resolve(); };

const CORR = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const TRANSFER = 'abcdabcd-1234-4321-8abc-abcdabcdabcd';

/** The sidebar with one convergence result the operator has already chosen to review. */
function mounted(t) {
  const calls = { approve: [], run: [], incorporate: [] };
  global.window = { cth: {
    teamsReviewOpen: async () => ({ ok: true, review: { correlation_id: CORR, transfer_id: TRANSFER,
      candidate_oid: 'a'.repeat(40), project_id: 'p', peer_team_id: 'team', diff: 'UNTRUSTED REMOTE CONTENT from Stamford\n+work' } }),
    teamsReviewApprove: async (a) => { calls.approve.push(a); return { ok: true }; },
    teamsReviewRun: async (c) => { calls.run.push(c); return { ok: true, stdout: 'out', stderr: '' }; },
    teamsConvergenceIncorporate: async (c) => { calls.incorporate.push(c); return { ok: true, repo: '/repo', branch: 'b', oid: 'a'.repeat(40), alreadyLanded: false } }
  } };
  t.after(() => { delete global.window; });

  const snapshot = { enabled: true, self: { team_id: 'self', codename: 'Quiet Stapler', fingerprint: 'f'.repeat(64), host_name: 'h' },
    peers: [], candidates: [], pending: [],
    convergence: [{ identity: { peer_team_id: 'team', correlation_id: CORR, project_id: 'p', base_oid: 'b'.repeat(40) },
      artifacts: [{ transfer_id: TRANSFER, transfer_digest: 'd'.repeat(64), candidate_oid: 'a'.repeat(40) }],
      verification: { method: 'peer', evidence_refs: [], outcome: 'passed' }, late: false, settled: true, choice: 'review', received_at: 1 }] };

  let Section = null;
  const harness = mount((react) => {
    if (!Section) {
      Section = component('src/renderer/src/components/TeamsSidebarSection.tsx', {
        'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
        '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot, setPairingDialogTeamId: () => {} }) }
      }, react).TeamsSidebarSection;
    }
    return Section();
  });
  return { harness, calls };
}

const argvField = (h) => findTag(h.get(), 'input').find((i) => i.props['data-teams-argv']);
const approveButton = (h) => findTag(h.get(), 'button').find((b) => b.props['data-teams-approve']);
const incorporateButton = (h) => findTag(h.get(), 'button').find((b) => b.props['data-teams-incorporate']);
const openReview = async (h) => {
  const read = findTag(h.get(), 'button').find((b) => b.props.children === 'teams.reviewOpenButton');
  assert.ok(read, 'the Read-the-diff button is on the result row');
  await read.props.onClick();
  await settle();
};

test('t-800b R1: the execution surface starts EMPTY — there is no command that passes by default', async (t) => {
  const { harness } = mounted(t);
  await openReview(harness);

  const field = argvField(harness);
  assert.ok(field, 'the command field is shown with the diff');
  assert.equal(field.props.value, '', 'a default here would be a verification nobody chose');
  // Said as the property that matters, not as a string comparison: whatever the initial value is,
  // it must not be a runnable command.
  assert.deepEqual(CMD.splitCommandLine(field.props.value), [], 'the initial value parses to no argv at all');
});

test('t-800b R1: Approve and Incorporate are refused while no command has been written', async (t) => {
  const { harness, calls } = mounted(t);
  await openReview(harness);

  assert.equal(approveButton(harness).props.disabled, true, 'nothing to verify, nothing to approve');
  assert.equal(incorporateButton(harness).props.disabled, true, 'and certainly nothing to land');

  // Clicking anyway (a disabled button in a test is still a function) must not reach the bridge.
  await approveButton(harness).props.onClick();
  await settle();
  assert.deepEqual(calls.approve, [], 'no approval was sent for an empty surface');
  assert.deepEqual(calls.run, []);
});

test('t-800b R1: once the operator writes a real check, the ritual proceeds with exactly it', async (t) => {
  const { harness, calls } = mounted(t);
  await openReview(harness);

  argvField(harness).props.onChange({ target: { value: 'npm test' } });
  await settle();
  assert.equal(approveButton(harness).props.disabled, false);

  await approveButton(harness).props.onClick();
  await settle();
  assert.equal(calls.approve.length, 1);
  assert.deepEqual(calls.approve[0].argv, ['npm', 'test'], 'the tokens the operator saw are the ones sent');
  assert.equal(calls.approve[0].confirm_candidate_oid, 'a'.repeat(40));
  assert.deepEqual(calls.run, [CORR], 'and only then does it run');
});

test('t-800b R1: whitespace is not a command either', async (t) => {
  const { harness, calls } = mounted(t);
  await openReview(harness);
  argvField(harness).props.onChange({ target: { value: '   ' } });
  await settle();
  assert.equal(approveButton(harness).props.disabled, true);
  await approveButton(harness).props.onClick();
  await settle();
  assert.deepEqual(calls.approve, []);
});
