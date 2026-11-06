'use strict';

/**
 * The app is often launched from inside a Claude Code session, and the parent
 * session's identity markers used to flow into every agent PTY. One of them
 * (CLAUDE_CODE_CHILD_SESSION) silently disables transcript saving, which broke
 * --resume for every agent of a run — invisible until someone needed a resume.
 * These tests pin the layering rule: inherited env is stripped of the parent's
 * Claude identity by PREFIX, config-not-identity names survive, and per-agent
 * values always win.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { buildPtyEnv } = loadTs('src/main/ptyEnv.ts');

/** The twelve markers dumped from a live Claude Code session in review of the
 *  fix — the original hardcoded list caught only the first five. */
const LIVE_SESSION_MARKERS = {
  CLAUDE_CODE_CHILD_SESSION: 'true',
  CLAUDE_CODE_SESSION_ID: 'abc-123',
  CLAUDE_PID: '4242',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude.sock',
  CLAUDE_CODE_MESSAGING_TOKEN: 'tok',
  CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: '1',
  CLAUDE_EFFORT: 'high',
  CLAUDE_CODE_EXECPATH: '/usr/local/bin/claude',
  CLAUDECODE: '1',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  CLAUDE_REMOTE_CONTROL_SESSION_NAME_PREFIX: 'rc'
};

test('every live-session identity marker is stripped from the inherited env', () => {
  const env = buildPtyEnv({ HOME: '/Users/x', ...LIVE_SESSION_MARKERS }, '/bin', undefined, 'darwin');
  for (const k of Object.keys(LIVE_SESSION_MARKERS)) {
    assert.ok(!(k in env), `${k} must not leak into an agent PTY`);
  }
  assert.equal(env.HOME, '/Users/x');
});

test('markers the CLI has not invented yet are stripped by the prefix rule', () => {
  const env = buildPtyEnv(
    { CLAUDE_CODE_SOME_FUTURE_THING: 'x', CLAUDE_NEXT_YEAR: 'y' },
    '/bin', undefined, 'darwin'
  );
  assert.ok(!('CLAUDE_CODE_SOME_FUTURE_THING' in env));
  assert.ok(!('CLAUDE_NEXT_YEAR' in env));
});

test('operator configuration sharing the prefix survives: config dir, auth, backend', () => {
  const env = buildPtyEnv(
    {
      CLAUDE_CONFIG_DIR: '/Users/x/.claude-alt',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      ...LIVE_SESSION_MARKERS
    },
    '/bin', undefined, 'darwin'
  );
  assert.equal(env.CLAUDE_CONFIG_DIR, '/Users/x/.claude-alt');
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'oauth');
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '1');
  assert.equal(env.CLAUDE_CODE_USE_VERTEX, '1');
  assert.ok(!('CLAUDE_CODE_SESSION_ID' in env), 'keep-list must not weaken the strip');
});

test('names that merely start with CLAUDE are not the prefix and survive', () => {
  const env = buildPtyEnv({ CLAUDES_HOUSE: 'blue', ANTHROPIC_API_KEY: 'k' }, '/bin', undefined, 'darwin');
  assert.equal(env.CLAUDES_HOUSE, 'blue');
  assert.equal(env.ANTHROPIC_API_KEY, 'k');
});

test('per-agent env wins over the strip AND over the defaults', () => {
  const env = buildPtyEnv(
    LIVE_SESSION_MARKERS,
    '/bin',
    { CLAUDE_CODE_SESSION_ID: 'deliberate', TERM: 'vt100', AGENT_ID: 'a1' },
    'darwin'
  );
  // A marker set on purpose by the app (or a future per-agent env feature) is
  // NOT wiped — only the inherited layer is stripped.
  assert.equal(env.CLAUDE_CODE_SESSION_ID, 'deliberate');
  assert.equal(env.TERM, 'vt100');
  assert.equal(env.AGENT_ID, 'a1');
});

test('app defaults land: PATH, terminal identity, color', () => {
  const env = buildPtyEnv({ PATH: '/stale' }, '/resolved/bin', undefined, 'darwin');
  assert.equal(env.PATH, '/resolved/bin');
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.COLORTERM, 'truecolor');
  assert.equal(env.FORCE_COLOR, '1');
});

test('locale: UTF-8 defaults on darwin, the user\'s exported locale wins, win32 untouched', () => {
  const bare = buildPtyEnv({}, '/bin', undefined, 'darwin');
  assert.equal(bare.LANG, 'en_US.UTF-8');
  assert.equal(bare.LC_CTYPE, 'en_US.UTF-8');

  const exported = buildPtyEnv({ LANG: 'es_ES.UTF-8', LC_ALL: 'fr_FR.UTF-8' }, '/bin', undefined, 'linux');
  assert.equal(exported.LANG, 'es_ES.UTF-8');
  assert.equal(exported.LC_CTYPE, 'fr_FR.UTF-8');

  const win = buildPtyEnv({}, 'C:\\bin', undefined, 'win32');
  assert.ok(!('LANG' in win));
  assert.ok(!('LC_CTYPE' in win));
});

test('t-2116 (D2, win32 only): a case-insensitive duplicate of an agentEnv key is dropped from the inherited side', () => {
  // The human's exact box: a Windows `setx Claude_Config_Dir ...` (however it was cased when
  // typed) sits in the inherited env beside our own CLAUDE_CONFIG_DIR. Windows env blocks are
  // case-insensitive, so without this both would survive into this one JS object as two
  // distinct keys, and which one actually wins once Windows merges them is undefined.
  const win = buildPtyEnv(
    { Claude_Config_Dir: '/launcher/.claude-other', PATH: '/old' },
    'C:\\bin',
    { CLAUDE_CONFIG_DIR: '' },
    'win32'
  );
  assert.equal(win.CLAUDE_CONFIG_DIR, '');
  assert.ok(!('Claude_Config_Dir' in win), 'the differently-cased inherited duplicate must not survive alongside it');

  // CONTROL: every other platform keeps env vars genuinely case-sensitive -- a differently
  // cased key is a REAL, different variable there, and must never be dropped.
  const linux = buildPtyEnv(
    { Claude_Config_Dir: '/launcher/.claude-other', PATH: '/old' },
    '/bin',
    { CLAUDE_CONFIG_DIR: '' },
    'linux'
  );
  assert.equal(linux.CLAUDE_CONFIG_DIR, '');
  assert.equal(linux.Claude_Config_Dir, '/launcher/.claude-other', 'linux: a different case is a DIFFERENT variable');

  // CONTROL: an exact-case match (the ordinary account-override case) is untouched by this --
  // it already worked before D2, through the normal "agentEnv spread last" rule.
  const exactMatch = buildPtyEnv(
    { CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/old' },
    'C:\\bin',
    { CLAUDE_CONFIG_DIR: '' },
    'win32'
  );
  assert.equal(exactMatch.CLAUDE_CONFIG_DIR, '');

  // CONTROL: no agentEnv at all -- nothing is dropped, even on win32.
  const noOverride = buildPtyEnv({ Claude_Config_Dir: '/x' }, 'C:\\bin', undefined, 'win32');
  assert.equal(noOverride.Claude_Config_Dir, '/x');
});

test('t-2121 (Jim\'s review, same class as D2, win32 only): the inherited Windows PATH no longer survives beside the one this function sets itself', () => {
  // The live bug D2 left open: D2's old dedup only matched agentEnv (layer 3) keys, so an
  // inherited `Path` (Windows' own casing, from pty.ts spreading process.env into parentEnv)
  // was never checked against `PATH` -- a key THIS function sets unconditionally (layer 2),
  // with or without any agentEnv at all. Both landed in the one JS object as distinct keys;
  // node-pty emits them in object order and Windows' env-block lookup takes the first match,
  // so the agent likely ran on the stale inherited PATH, never `userPath`.
  const win = buildPtyEnv({ Path: 'C:\\old\\stale' }, 'C:\\bin\\new', undefined, 'win32');
  assert.equal(win.PATH, 'C:\\bin\\new', 'the function\'s own PATH is what the agent must see');
  assert.ok(!('Path' in win), 'the differently-cased inherited duplicate must not survive alongside it');

  // CONTROL: every other platform keeps env vars genuinely case-sensitive -- `Path` and `PATH`
  // are two REAL, different variables there, and neither must be dropped.
  const linux = buildPtyEnv({ Path: '/old/stale' }, '/bin/new', undefined, 'linux');
  assert.equal(linux.PATH, '/bin/new');
  assert.equal(linux.Path, '/old/stale', 'linux: a different case is a DIFFERENT variable');

  // CONTROL: an exact-case inherited PATH is untouched by the dedup branch -- the normal
  // "own spread last" rule already overwrites it; this proves the dedup loop is not what
  // produces the right value in the ordinary case.
  const exactCase = buildPtyEnv({ PATH: 'C:\\old\\stale' }, 'C:\\bin\\new', undefined, 'win32');
  assert.equal(exactCase.PATH, 'C:\\bin\\new');

  // The same collision on a key agentEnv ALSO happens to carry (TERM, say) is covered too --
  // `own` is agentEnv's keys unioned with layer 2's, not layer 2 alone.
  const viaAgentEnv = buildPtyEnv({ Term: 'stale-term' }, 'C:\\bin', { TERM: 'from-agent' }, 'win32');
  assert.equal(viaAgentEnv.TERM, 'from-agent');
  assert.ok(!('Term' in viaAgentEnv));
});

// ------------------------------------------------- t-2133 (Jim's review): the `unset` param

/**
 * t-2133 (Jim, 2026-11-19 — F1 reproduces on 2.1.319, AND an empty CLAUDE_CONFIG_DIR is NOT
 * equivalent to unset — the CLI resolves its config dir, credentials and transcripts against
 * the spawn's CWD instead): the explicit-default/no-profile Claude account needs
 * CLAUDE_CONFIG_DIR genuinely absent from the final env on every platform. Excluding it from
 * `agentEnv` only stops THIS function's own layer-3 write; CLAUDE_CONFIG_KEEP (above)
 * deliberately lets an inherited one through otherwise, so an operator export or a Windows
 * `setx` would still win. `unset` is the caller's way to defeat that on purpose, for names it
 * names explicitly -- it does not touch any other CLAUDE* marker's own strip/keep rules.
 */

test('t-2133 (a): unset drops an inherited name that CLAUDE_CONFIG_KEEP would otherwise let through', () => {
  const env = buildPtyEnv(
    { CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/x' },
    '/bin',
    undefined,
    'linux',
    ['CLAUDE_CONFIG_DIR']
  );
  assert.ok(!('CLAUDE_CONFIG_DIR' in env), 'the key must be genuinely absent, not merely falsy');
});

test('t-2133 (a, win32): unset drops a differently-cased inherited variant too (an old setx, cased however the operator typed it)', () => {
  const env = buildPtyEnv(
    { Claude_Config_Dir: 'C:\\launcher\\.claude-other', PATH: 'C:\\x' },
    'C:\\bin',
    undefined,
    'win32',
    ['CLAUDE_CONFIG_DIR']
  );
  assert.ok(!('Claude_Config_Dir' in env), 'win32: case-insensitive match must drop the differently-cased inherited key');
  assert.ok(!('CLAUDE_CONFIG_DIR' in env));
});

test('t-2133 (a, CONTROL): on non-win32, unset only matches the EXACT name -- a different casing is a different variable and survives', () => {
  const env = buildPtyEnv(
    { Claude_Config_Dir: '/launcher/.claude-other', PATH: '/x' },
    '/bin',
    undefined,
    'linux',
    ['CLAUDE_CONFIG_DIR']
  );
  assert.equal(env.Claude_Config_Dir, '/launcher/.claude-other', 'linux: a different case is a DIFFERENT variable, never touched by this unset request');
});

test('t-2133 (b): unset + no matching agentEnv key -- the result has no CLAUDE_CONFIG_DIR at all, never \'\' and never a named default dir', () => {
  const env = buildPtyEnv({ PATH: '/x' }, '/bin', undefined, 'linux', ['CLAUDE_CONFIG_DIR']);
  assert.ok(!('CLAUDE_CONFIG_DIR' in env));
  const envWithInherited = buildPtyEnv(
    { CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/x' },
    '/bin',
    undefined,
    'linux',
    ['CLAUDE_CONFIG_DIR']
  );
  assert.notEqual(envWithInherited.CLAUDE_CONFIG_DIR, '');
  assert.notEqual(envWithInherited.CLAUDE_CONFIG_DIR, '/home/u/.claude');
  assert.ok(!('CLAUDE_CONFIG_DIR' in envWithInherited));
});

test('t-2133 (c, CONTROL reproducing the exact bug Jim found): without `unset`, the inherited key survives untouched -- proves (a)/(b) actually depend on the new parameter, not on some other existing rule', () => {
  const env = buildPtyEnv({ CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/x' }, '/bin', undefined, 'linux');
  assert.equal(env.CLAUDE_CONFIG_DIR, '/launcher/.claude-other', 'CLAUDE_CONFIG_KEEP lets it through when nothing asks to unset it -- this is the mutant-equivalent baseline the tests above must disagree with');
});

test('unset never removes a name agentEnv explicitly sets -- own (layer 2/3) is unaffected by this parameter', () => {
  const env = buildPtyEnv(
    { CLAUDE_CONFIG_DIR: '/launcher/.claude-other', PATH: '/x' },
    '/bin',
    { CLAUDE_CONFIG_DIR: '/a/real/profile' },
    'linux',
    ['CLAUDE_CONFIG_DIR']
  );
  assert.equal(env.CLAUDE_CONFIG_DIR, '/a/real/profile', 'a profile spawn never asks to unset this, but if it somehow did, agentEnv must still win -- unset only ever touches `inherited`');
});
