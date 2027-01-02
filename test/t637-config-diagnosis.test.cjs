'use strict';
/**
 * t-637: an invalid claude config file names its cause and fix at once, instead of a silent 600 s wait + auto-archive.
 * The incident: a leaked Claude Code sandbox placeholder, ~/.claude/.config.json (0 bytes, mode 0444). Every file here
 * lives in a fake HOME; the app side only stats and reads (checked unchanged). No claude is ever started.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const G = loadTs('src/shared/claudeConfigGuard.ts');
const N = loadTs('src/main/claudeConfigNotice.ts');
const { gateClaudeConfig } = loadTs('src/main/claudeConfigGate.ts');
const RS = loadTs('src/main/configErrorRestart.ts');
const A = loadTs('src/main/availability.ts');
const SCREEN = 'Configuration error\r\n  1. Exit and fix manually\r\n  2. Reset with default configuration';
const EMPTY = { path: '/h/.claude/.config.json', detail: 'empty', size: 0, mode: '0444' };

/** A fake HOME holding ~/.claude/.config.json with this content and mode (the Dwight case by default); null = no file. */
function fakeHome(t, content = '', mode = 0o444) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t637-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.claude'));
  const p = G.claudeConfigFilePath(undefined, {}, home);
  if (content !== null) { fs.writeFileSync(p, content); fs.chmodSync(p, mode); }
  const snap = () => { const s = fs.statSync(p); return { size: s.size, mode: s.mode, mtimeMs: s.mtimeMs, text: fs.readFileSync(p, 'utf8') }; };
  return { home, p, snap };
}

test("the Dwight case: a 0-byte 0444 legacy .config.json is diagnosed 'empty' with its size and mode, and left exactly as it was", (t) => {
  const h = fakeHome(t);
  // claudeConfigFilePath() always joins with '/', by design, on every platform (t-2154) --
  // path.join here would wrongly expect a backslash on win32.
  assert.ok(h.p.endsWith('.claude/.config.json'));
  const before = h.snap();
  const d = N.diagnoseConfigPath(h.p);
  assert.deepEqual(d, { path: h.p, detail: 'empty', size: 0, mode: '0444' });
  assert.equal(G.configDetailBlocks(d.detail), true);
  assert.deepEqual(h.snap(), before, 'READ ONLY: bytes, size, mode and mtime unchanged');
});

test('every cause is named: missing and ok let claude start; empty, unparsable and unreadable stop it', (t) => {
  assert.equal(N.diagnoseConfigPath(fakeHome(t, null).p).detail, 'missing');
  assert.equal(N.diagnoseConfigPath(fakeHome(t, '{"theme":"dark"}', 0o644).p).detail, 'ok');
  const bad = N.diagnoseConfigPath(fakeHome(t, '{"theme":', 0o600).p);
  // fs.chmodSync(..., 0o600) is a no-op on NTFS, so bad.mode comes back as Windows' own
  // default rather than '0600' -- check detail/size everywhere, mode only where it's real (t-2154).
  if (process.platform === 'win32') assert.deepEqual([bad.detail, bad.size], ['unparsable', 9]);
  else assert.deepEqual([bad.detail, bad.size, bad.mode], ['unparsable', 9, '0600']);
  assert.equal(N.diagnoseConfigPath(fakeHome(t, '  \n', 0o644).p).detail, 'empty', 'whitespace only is empty too');
  // fs.chmodSync(..., 0o000) is also a no-op on NTFS (t-2154), same as the 0o600 case above;
  // process.getuid is undefined on win32, so the root-guard alone would let this run there too.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const locked = N.diagnoseConfigPath(fakeHome(t, '{}', 0o000).p);
    assert.deepEqual([locked.detail, locked.mode], ['unreadable', '0000']);
  }
  for (const [d, blocks] of [['missing', false], ['ok', false], ['empty', true], ['unparsable', true], ['unreadable', true]]) {
    assert.equal(G.configDetailBlocks(d), blocks, d);
  }
});

test('the floor text (badge + toast) names the file, its state, the legacy-before-~/.claude.json rule and the exact fix', (t) => {
  const h = fakeHome(t);
  const s = N.configFloorText('Dwight', N.diagnoseConfigPath(h.p));
  for (const part of ['Dwight', h.p, '0 bytes', 'mode 0444', '~/.claude.json', '"Configuration error"', `rm ${h.p}`, 'never edits or deletes']) {
    assert.ok(s.includes(part), part);
  }
  const u = N.configFloorText('Pam', { path: '/x/.config.json', detail: 'unparsable', size: 3, mode: '0600' });
  assert.ok(u.includes('not valid JSON') && u.includes('mv /x/.config.json /x/.config.json.bak'), u);
  assert.ok(N.configFloorText('Jim', { path: '/y/.config.json', detail: 'unreadable', size: 2, mode: '0000' }).includes('chmod u+r /y/.config.json'));
});

test('the eight new keys exist in all four locales with the same {{vars}}, and keep the rule and claude\'s own words', () => {
  const LOC = (c) => JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${c}.json`), 'utf8')).mainUi;
  const vars = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
  const KEYS = ['configStuckTitle', 'configStuckNotice', 'configDetailEmpty', 'configDetailUnparsable', 'configDetailUnreadable',
    'configFixEmpty', 'configFixUnparsable', 'configFixUnreadable'];
  const en = LOC('en');
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const m = LOC(c);
    for (const k of KEYS) {
      assert.equal(typeof m[k], 'string', `${c}.${k}`);
      assert.equal(vars(m[k]), vars(en[k]), `${c}.${k} vars`);
    }
    assert.ok(m.configStuckNotice.includes('~/.claude.json') && m.configStuckNotice.includes('"Configuration error"'), c);
    assert.ok(m.configFixEmpty.includes('rm {{path}}'), c);
  }
});

function notifier(diag) {
  const calls = { floor: [], cleared: [], god: [], logs: [] };
  const n = new N.ClaudeConfigNotifier({
    diagnose: () => diag.value,
    notifyFloor: (id, d) => calls.floor.push([id, d.detail]),
    clearFloor: (id) => calls.cleared.push(id),
    informGod: (subject, body) => calls.god.push({ subject, body }),
    log: (e) => calls.logs.push(e),
    nameOf: (id) => id.split('-')[0]
  });
  return { n, calls };
}

test('god is told ONCE per config path per episode; each held agent gets its badge once; an OK for the path ends the episode', () => {
  const { n, calls } = notifier({ value: EMPTY });
  assert.equal(n.stuck('dwight-1', EMPTY.path).detail, 'empty');
  n.stuck('pam-1', EMPTY.path);
  n.stuck('dwight-1', EMPTY.path); // the restarter's own 'stuck', after the gate's
  assert.deepEqual(calls.floor, [['dwight-1', 'empty'], ['pam-1', 'empty']]);
  assert.equal(calls.god.length, 1);
  assert.match(calls.god[0].subject, /CLAUDE CONFIG BLOCKS SPAWNS: \/h\/\.claude\/\.config\.json is an EMPTY file/);
  assert.equal(calls.logs.filter((e) => e.kind === 'agent-spawn-config-diagnosis').length, 2);
  assert.deepEqual(n.heldBy(EMPTY.path).sort(), ['dwight-1', 'pam-1']);
  n.ok('dwight-1', EMPTY.path); n.ok('pam-1', EMPTY.path); n.ok('pam-1', EMPTY.path);
  assert.deepEqual(calls.cleared, ['dwight-1', 'pam-1'], 'cleared once each');
  assert.deepEqual(n.heldBy(EMPTY.path), []);
  n.stuck('dwight-1', EMPTY.path);
  assert.equal(calls.god.length, 2, 'a new episode tells god again');
});

test("Kelly's gate: an OK for the PATH, from any agent, ends the episode for every held agent, so the NEXT leak tells god again", () => {
  const { n, calls } = notifier({ value: EMPTY });
  n.stuck('a-1', EMPTY.path);
  n.stuck('b-1', EMPTY.path);
  assert.deepEqual(n.ok('c-1', EMPTY.path).sort(), ['a-1', 'b-1'], 'an unrelated healthy spawn releases the held ones');
  assert.deepEqual(calls.cleared.sort(), ['a-1', 'b-1']);
  assert.deepEqual(n.heldBy(EMPTY.path), []);
  n.stuck('d-1', EMPTY.path);
  assert.equal(calls.god.length, 2, "Kelly's probe: 2 leaks, 2 informs");
  assert.deepEqual(n.ok('x-1', '/other/.config.json'), [], 'another path is another episode');
  assert.deepEqual(n.heldBy(EMPTY.path), ['d-1']);
});

test("Kelly's gate: a held agent torn down any other way (killed, archived, exited) is forgotten; an emptied episode ends, so a later leak re-informs", () => {
  const { n, calls } = notifier({ value: EMPTY });
  n.stuck('a-1', EMPTY.path);
  n.stuck('b-1', EMPTY.path);
  n.forget('a-1');
  assert.deepEqual(n.heldBy(EMPTY.path), ['b-1']);
  assert.equal(calls.god.length, 1, 'b-1 is still held: the same episode');
  n.forget('b-1');
  n.forget('nobody-1');
  assert.deepEqual(n.heldBy(EMPTY.path), []);
  assert.deepEqual(calls.cleared.sort(), ['a-1', 'b-1'], 'their badges go with them');
  n.stuck('d-1', EMPTY.path);
  assert.equal(calls.god.length, 2);
});

test('a file that reads OK by then (a placeholder that came and went) tells nobody; a god send that fails is retried by the next agent', () => {
  const { n, calls } = notifier({ value: { ...EMPTY, detail: 'ok' } });
  assert.equal(n.stuck('dwight-1', EMPTY.path), null);
  assert.deepEqual([calls.floor, calls.god], [[], []]);
  let fail = true;
  const sent = [];
  const n2 = new N.ClaudeConfigNotifier({
    diagnose: () => EMPTY, notifyFloor: () => {}, clearFloor: () => {}, log: () => {}, nameOf: (id) => id,
    informGod: (subject) => { if (fail) throw new Error('inbox not writable'); sent.push(subject); }
  });
  n2.stuck('a-1', EMPTY.path);
  fail = false;
  n2.stuck('b-1', EMPTY.path);
  assert.equal(sent.length, 1, 'the next held agent carries the inform');
});

test("god's inform is English and names the file, state, size/mode, the legacy rule, the fix, the agents, and that the app never edits it", () => {
  const m = N.configGodInform(EMPTY, ['Dwight (dwight-1)']);
  for (const part of ['/h/.claude/.config.json is an EMPTY file (0 bytes, mode 0444)', 'BEFORE ~/.claude.json', '"Configuration error"',
    'rm /h/.claude/.config.json', 'Dwight (dwight-1)', 'never edits, chmods or deletes', 'DISCONNECTED (not archived)']) {
    assert.ok(m.body.includes(part), part);
  }
  assert.match(N.configGodInform({ ...EMPTY, detail: 'unreadable', mode: '0000' }, ['x']).body, /chmod u\+r \/h\/\.claude\/\.config\.json/);
  assert.match(N.configGodInform({ ...EMPTY, detail: 'unparsable', size: 9 }, ['x']).body, /not valid JSON \(9 bytes, mode 0444\)/);
});

test('the gate tells ONCE after 60 s of an invalid file, not before; a file that recovers first tells nobody; onReady when it reads OK', async () => {
  const run = async (readAt, maxWaitMs = 120_000) => {
    let time = 0;
    const ev = [];
    await gateClaudeConfig('/h/.claude/.config.json', {
      readConfig: () => readAt(time), log: () => {}, now: () => time, sleep: async (ms) => { time += ms; }, maxWaitMs,
      onStuck: (s, w) => ev.push(['stuck', s, w]), onReady: () => ev.push(['ready'])
    });
    return ev;
  };
  const E = new Uint8Array(0);
  const GOOD = new TextEncoder().encode('{}');
  const all = await run(() => E);
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].slice(0, 2), ['stuck', 'invalid']);
  assert.ok(all[0][2] >= 60_000 && all[0][2] < 62_000, `told at ${all[0][2]} ms`);
  assert.equal(G.CONFIG_NOTICE_AFTER_MS, 60_000);
  assert.deepEqual(await run((t) => (t < 30_000 ? E : null)), [['ready']], 'gone after 30 s: nobody is told');
  assert.deepEqual(await run(() => GOOD), [['ready']], 'a healthy start clears a stale notice');
  assert.deepEqual((await run((t) => (t < 90_000 ? E : GOOD))).map((e) => e[0]), ['stuck', 'ready'], 'told at a minute, cleared when it reads OK');
});

test("the restarter's moments as events: 'stuck' at its first screen hit, 'ok' at a retry, 'gave-up' just BEFORE the session ends", () => {
  let time = 0;
  let timers = [];
  const clock = {
    now: () => time,
    set: (fn, ms) => { const h = { at: time + ms, fn }; timers.push(h); return h; },
    clear: (h) => { timers = timers.filter((x) => x !== h); },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due); time = due.at; due.fn();
      }
      time = end;
    }
  };
  const cfg = { value: new Uint8Array(0) };
  const order = [];
  const rs = new RS.ConfigErrorRestarter({
    id: 'pty-dwight', configPath: '/h/.claude/.config.json', readConfig: () => cfg.value,
    killProc: () => order.push('kill'), restart: () => order.push('restart'), clearScreen: () => order.push('clear'),
    notice: () => {}, log: () => {}, end: () => order.push('end'), onConfigEvent: (e) => order.push(e),
    now: clock.now, setTimer: clock.set, clearTimer: clock.clear
  });
  rs.onData(SCREEN);
  assert.deepEqual(order, ['stuck', 'kill']);
  cfg.value = null;
  clock.advance(1_500);
  assert.deepEqual(order, ['stuck', 'kill', 'clear', 'ok', 'restart']);
  cfg.value = new Uint8Array(0);
  rs.onData(SCREEN);
  assert.deepEqual(order.slice(5), ['kill'], 'a later hit of the same restarter is not a new stuck');
  clock.advance(11 * 60_000);
  assert.deepEqual(order.slice(-2), ['gave-up', 'end']);
});

test("availability: 'config' reads 'claude config — <why>' and outranks everything but a human's hold", () => {
  const book = new A.AvailabilityBook();
  book.mark('d-1', 'closing-time', '');
  book.mark('d-1', 'breaker', 'constrained: x');
  book.mark('d-1', 'config', '/h/.claude/.config.json is empty');
  assert.deepEqual(A.availabilityFields(A.resolveAvailability(book.marksFor('d-1'), false)),
    { accepting: false, unavailableReason: 'claude config — /h/.claude/.config.json is empty' });
  assert.equal(A.resolveAvailability(book.marksFor('d-1'), true).source, 'hold');
  book.clear('d-1', 'config');
  assert.equal(A.resolveAvailability(book.marksFor('d-1'), false).source, 'closing-time');
});

test('the wiring: the gate hooks ride the pinned one-line call; pty.ts passes the restarter events out; a config give-up disconnects instead of archiving', () => {
  // Raw text: index.ts holds a '/*' inside a string, so the comment stripper would mangle it.
  const raw = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const idx = raw('src/main/index.ts');
  // The gate call stays the ONE pinned line (t593), so the hooks are built just before it.
  assert.match(idx, /const configHooks = configGateHooks\(opts\.hive\?\.id, configPath\);[^\n]*\n\s*await gateClaudeConfig\(configPath, \{ readConfig, log:[^\n]*, \.\.\.configHooks \}\);\n\s*opts\.watchConfigError = true;/);
  assert.match(idx, /function configGateHooks\(agentId: string \| undefined, configPath: string\): \{ onStuck: \(\) => void; onReady: \(\) => void \} \{\s*return \{\s*onStuck: \(\) => \{ if \(agentId\) onClaudeConfigEvent\(agentId, configPath, 'stuck'\); \},\s*onReady: \(\) => \{ if \(agentId\) onClaudeConfigEvent\(agentId, configPath, 'ok'\); \}/);
  assert.match(idx, /ptyManager\.setConfigEventHandler\(\(ptyId, configPath, event\) => \{\s*const agentId = ptyToAgent\.get\(ptyId\);\s*if \(!agentId\) return;\s*if \(event === 'gave-up'\) configGaveUp\.add\(ptyId\);/);
  // t-2160: a screen.txt capture (and its book's forget, same shape as the cleanup a few
  // lines up) now sits between the branch and quitGuard.onNaturalExit — allow it, not just
  // the exact prior adjacency.
  assert.match(idx, /if \(configGaveUp\.delete\(id\)\) \{\s*try \{ hive\.markDisconnected\(\[agentId\]\); \}[^\n]*\n\s*\} else if \(opts\.naturalExit\) \{[\s\S]*?quitGuard\.onNaturalExit\(agentId, \{/);
  assert.match(idx, /informGod: \(subject, body\) => \{ hive\.send\(\{ to: 'god', act: 'inform', subject, body \}, 'harness'\); \}/);
  // t-624b x t-637: UNSTICK's restart asks the same availability mark
  assert.match(idx, /spawnBlocked: \(id\) => \(availability\.marksFor\(id\)\.some\(\(m\) => m\.source === 'config'\) \? 'the claude config is invalid' : null\),/);
  assert.match(raw('src/main/unstick.ts'), /const hold = this\.d\.operatorHold\(agentId\);\n[^\n]*\n\s*const blocked = this\.d\.spawnBlocked\(agentId\);[^\n]*\n\s*if \(blocked\) return refuse\(/);
  assert.match(idx, /hive\.markDegraded\(\{ agentId, name, reason: 'claude-config', message \}\);/);
  // Kelly's gate: an OK releases every held agent's 'config' mark; any other teardown forgets the agent.
  assert.match(idx, /if \(event === 'ok'\) \{[\s\S]{0,200}?for \(const held of configNotifier\.ok\(agentId, configPath\)\) availability\.clear\(held, 'config'\);\s*availability\.clear\(agentId, 'config'\);/);
  assert.match(idx, /if \(!configGaveUp\.has\(id\)\) forgetConfigHold\(agentId\);\n\s*if \(configGaveUp\.delete\(id\)\) \{/);
  assert.match(idx, /function forgetConfigHold\(agentId: string\): void \{\s*configNotifier\.forget\(agentId\);\s*availability\.clear\(agentId, 'config'\);/);
  assert.match(raw('src/main/pty.ts'), /onConfigEvent: \(event\) => \{ try \{ this\.configEventHandler\?\.\(opts\.id, configPath, event\); \}/);
});

test("god's ask: the inform and the floor text never carry the file's CONTENTS, only its path, size, mode and state", (t) => {
  const h = fakeHome(t, '{"oauthAccount":"SECRET-TOKEN-t637"', 0o600);
  const d = N.diagnoseConfigPath(h.p);
  assert.equal(d.detail, 'unparsable');
  assert.deepEqual(Object.keys(d).sort(), ['detail', 'mode', 'path', 'size'], 'the diagnosis holds no text');
  const m = N.configGodInform(d, ['Dwight (dwight-1)']);
  const floor = N.configFloorText('Dwight', d);
  for (const s of [m.subject, m.body, floor]) assert.ok(!s.includes('SECRET-TOKEN') && !s.includes('oauthAccount'), s);
  const logs = [];
  new N.ClaudeConfigNotifier({ diagnose: () => d, notifyFloor: () => {}, clearFloor: () => {}, informGod: () => {}, log: (e) => logs.push(e), nameOf: (id) => id })
    .stuck('dwight-1', h.p);
  assert.ok(!JSON.stringify(logs).includes('SECRET-TOKEN'), 'nor does the log line');
});

test('READ ONLY: none of the config modules can write, chmod, rename or delete a file', () => {
  for (const f of ['src/main/claudeConfigNotice.ts', 'src/main/claudeConfigGate.ts', 'src/main/configErrorRestart.ts', 'src/shared/claudeConfigGuard.ts']) {
    assert.doesNotMatch(code(f), /\b(writeFile|appendFile|unlink|rmSync|chmod|chown|rename|truncate|copyFile|mkdir|openSync)\w*\(/, f);
  }
  const fsImports = code('src/main/claudeConfigNotice.ts').match(/import \{([^}]*)\} from 'node:fs'/)[1];
  assert.deepEqual(fsImports.split(',').map((s) => s.trim()).sort(), ['readFileSync', 'statSync', 'type Stats']);
});
