// t-615b: the three t-615 follow-ups.
//  (3) an empty catalog env value means "not set here": a token the user already exports
//      survives, instead of being blanked by an explicit '' in the agent's settings;
//  (2) github-token says it needs Docker, and the dormant db / email-calendar rows and
//      locale keys are gone;
//  (1) a hire that lists an id the catalog REMOVED loads with it dropped and a warning;
//      an id that was never in the catalog is still refused whole.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const CAT = loadTs('src/shared/mcpCatalog.ts');
const H = loadTs('src/shared/hire.ts');
const byId = Object.fromEntries(CAT.MCP_CATALOG.map((e) => [e.id, e]));

// How Claude starts a stdio MCP server: the server's `env` is layered over what the
// agent inherited. This is the property the bug broke.
const launchEnv = (inherited, spec) => ({ ...inherited, ...(spec.env ?? {}) });

test('(3) a token the user already exports survives an empty catalog value', () => {
  const shell = { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_from_shell', BRAVE_API_KEY: 'brave_from_shell', PATH: '/usr/bin' };
  const gh = CAT.mcpLaunchSpec(byId['github-token'], '/w');
  const brave = CAT.mcpLaunchSpec(byId['search-with-key'], '/w');
  assert.equal(launchEnv(shell, gh).GITHUB_PERSONAL_ACCESS_TOKEN, 'ghp_from_shell');
  assert.equal(launchEnv(shell, brave).BRAVE_API_KEY, 'brave_from_shell');
  // The bug, pinned as the thing that must never come back: the raw catalog env blanks it.
  assert.equal(launchEnv(shell, byId['github-token'].spec).GITHUB_PERSONAL_ACCESS_TOKEN, '');
  // No written spec carries an empty value, and the docker route still forwards by name only.
  for (const e of CAT.MCP_CATALOG) {
    const s = CAT.mcpLaunchSpec(e, '/w');
    assert.ok(!Object.values(s.env ?? {}).includes(''), `${e.id} writes an empty env value`);
    assert.ok(!s.args.some((a) => /=/.test(a) && /TOKEN|KEY|SECRET/i.test(a)), `${e.id} puts a secret in args`);
  }
  assert.deepEqual(gh.args, ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server']);
});

test('(3) mcpLaunchSpec keeps a real value, drops only the empty ones, and scopes <cwd>', () => {
  const fake = { id: 'x', label: 'x', description: 'x', tier: 'secret', defaultEnabled: false,
    spec: { command: 'npx', args: ['-y', 'pkg', '<cwd>'], env: { SET: 'v', EMPTY: '' } } };
  assert.deepEqual(CAT.mcpLaunchSpec(fake, '/agent/cwd'), { command: 'npx', args: ['-y', 'pkg', '/agent/cwd'], env: { SET: 'v' } });
  const noEnv = CAT.mcpLaunchSpec(byId.filesystem, '/agent/cwd');
  assert.deepEqual(noEnv, { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/agent/cwd'] });
  assert.ok(!('env' in CAT.mcpLaunchSpec(byId['github-token'], '/w')), 'all-empty env is omitted, not {}');
});

test('(3) hive writes each server through mcpLaunchSpec, never the raw catalog env', () => {
  const hive = read('src/main/hive.ts');
  const body = hive.slice(hive.indexOf('private buildDefaultMcpServers('), hive.indexOf('private buildDefaultMcpServers(') + 2500);
  assert.match(body, /out\[`munder-\$\{e\.id\}`\] = mcpLaunchSpec\(e, cwd\);/);
  assert.ok(!hive.includes('e.spec.env'), 'hive.ts still spreads the raw catalog env');
});

test('(2) github-token says it needs Docker, in the catalog and in all four locales', () => {
  assert.match(byId['github-token'].description, /Requires Docker/);
  for (const c of CODES) assert.match(LOC(c).mcpDescriptions.githubToken, /Docker/, c);
});

test('(2) the dormant db / email-calendar rows and keys are gone', () => {
  const ui = read('src/renderer/src/components/McpDefaultsSettings.tsx');
  for (const s of ["db:", "'email-calendar'", 'labelDb', 'labelEmailCalendar', 'mcpDescriptions.db', 'emailCalendar']) {
    assert.ok(!ui.includes(s), `McpDefaultsSettings.tsx still has ${s}`);
  }
  for (const c of CODES) {
    const l = LOC(c);
    assert.deepEqual(Object.keys(l.mcpDefaults).filter((k) => /^label/.test(k)), ['labelWebSearch'], c);
    assert.ok(!('db' in l.mcpDescriptions) && !('emailCalendar' in l.mcpDescriptions), c);
  }
});

const hire = (mcpServers) => H.validateHireManifest({ spec: H.HIRE_SPEC_V1, name: 'Pam', mcpServers });

test('(1) a hire that lists a removed id loads, with the id dropped and a warning', () => {
  const v = hire(['time', 'db', 'email-calendar', 'github-token']);
  assert.equal(v.ok, true);
  assert.deepEqual(v.manifest.mcpServers, ['time', 'github-token']);
  assert.deepEqual(v.warnings.map((w) => [w.code, w.params.entry]), [['mcpRemoved', '"db"'], ['mcpRemoved', '"email-calendar"']]);
  assert.deepEqual(v.consentRequired, ['github-token'], 'the removed ids never reach consent');
  const only = hire(['db']);
  assert.equal(only.ok, true);
  assert.equal(only.manifest.mcpServers, undefined);
  assert.equal(hire(['time']).warnings, undefined, 'a clean hire carries no warnings');
});

test('(1) an id that was never in the catalog is still refused whole', () => {
  for (const list of [['nope'], ['time', 'nope', 'db']]) {
    const v = hire(list);
    assert.equal(v.ok, false, JSON.stringify(list));
    assert.deepEqual(v.errors.map((e) => e.code), ['mcpUnknown']);
  }
  // REMOVED_MCP_IDS never shadows a live id, and it is exactly the two t-615 removed.
  assert.deepEqual([...CAT.REMOVED_MCP_IDS].sort(), ['db', 'email-calendar']);
  for (const id of CAT.REMOVED_MCP_IDS) assert.equal(CAT.mcpCatalogEntry(id), undefined, id);
});

test('(1) importing that hire from disk logs the warning and still loads it', () => {
  const { readHireManifestFiles } = loadTs('src/main/hire.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't615b-hire-'));
  const warned = [];
  const orig = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    const f = path.join(dir, 'pam.json');
    fs.writeFileSync(f, JSON.stringify({ spec: H.HIRE_SPEC_V1, name: 'Pam', mcpServers: ['time', 'db'] }));
    const r = readHireManifestFiles([f]);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.manifests.map((m) => m.mcpServers), [['time']]);
  } finally {
    console.warn = orig;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^\[hire\] .*"db"/);
});
