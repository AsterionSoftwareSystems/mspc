// t-615: the MCP catalog launches only packages someone verified exists on its registry.
// The fixture lists them (npm / PyPI / OCI, checked 2026-09-15); a catalog entry that
// names anything else fails here, and so does one of the four dead names the t-614
// research found (a 404 and three deprecated packages).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const FIX = JSON.parse(read('test/fixtures/t615-mcp-verified-packages.json'));
const { MCP_CATALOG, defaultMcpDefaults, isSafeReadonlyMcp } = loadTs('src/shared/mcpCatalog.ts');

/** The registry and package a spec launches. An unknown launcher is an error, not a skip. */
function packageOf({ command, args }) {
  if (command === 'npx') return { registry: 'npm', name: args.find((a) => !a.startsWith('-')) };
  if (command === 'uvx') return { registry: 'pypi', name: args[0] };
  if (command === 'docker') return { registry: 'oci', name: args[args.length - 1] };
  throw new Error(`unknown MCP launcher ${JSON.stringify(command)}`);
}

test('every catalog entry launches a package the fixture verified on its registry', () => {
  const unverified = [];
  for (const e of MCP_CATALOG) {
    const { registry, name } = packageOf(e.spec);
    if (!FIX[registry] || !Object.hasOwn(FIX[registry], name)) unverified.push(`${e.id}: ${registry} ${name}`);
  }
  assert.deepEqual(unverified, []);
});

test('none of the four dead packages is back, anywhere in the catalog source', () => {
  const src = read('src/shared/mcpCatalog.ts').replace(/^\s*(\*|\/\/).*$/gm, '');
  for (const dead of Object.keys(FIX.dead)) assert.ok(!src.includes(dead), `mcpCatalog.ts launches ${dead}`);
  for (const e of MCP_CATALOG) assert.ok(!Object.hasOwn(FIX.dead, packageOf(e.spec).name), e.id);
});

test('the fixture has no stale rows: every verified package is one the catalog launches', () => {
  const used = new Set(MCP_CATALOG.map((e) => { const p = packageOf(e.spec); return `${p.registry} ${p.name}`; }));
  const stale = ['npm', 'pypi', 'oci'].flatMap((r) => Object.keys(FIX[r]).map((n) => `${r} ${n}`)).filter((k) => !used.has(k));
  assert.deepEqual(stale, []);
});

test('the catalog is the eight verified ids: db and email-calendar are gone', () => {
  assert.deepEqual(MCP_CATALOG.map((e) => e.id),
    ['sequential-thinking', 'time', 'fetch', 'context7', 'filesystem', 'git', 'github-token', 'search-with-key']);
  assert.deepEqual(Object.keys(defaultMcpDefaults()), MCP_CATALOG.map((e) => e.id));
  assert.equal(isSafeReadonlyMcp('db'), false);
});

test('the replacements use their official stdio routes, with secrets passed by env name only', () => {
  const byId = Object.fromEntries(MCP_CATALOG.map((e) => [e.id, e]));
  const gh = byId['github-token'].spec;
  assert.deepEqual(gh.args, ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server']);
  assert.deepEqual(gh.env, { GITHUB_PERSONAL_ACCESS_TOKEN: '' });
  const brave = byId['search-with-key'].spec;
  assert.deepEqual(brave.args, ['-y', '@brave/brave-search-mcp-server', '--transport', 'stdio']);
  assert.deepEqual(brave.env, { BRAVE_API_KEY: '' });
  for (const e of MCP_CATALOG) {
    // tier gates consent: only safe-readonly ships ON, and a keyed entry never carries a value
    assert.equal(e.defaultEnabled, e.tier === 'safe-readonly', e.id);
    for (const v of Object.values(e.spec.env ?? {})) assert.equal(v, '', `${e.id} hard-codes a secret`);
    assert.ok(!e.spec.args.some((a) => /=/.test(a) && /TOKEN|KEY|SECRET/i.test(a)), `${e.id} puts a secret in args`);
  }
});

test('the hire schema allows exactly the catalog ids', () => {
  const schema = JSON.parse(read('docs/hires/spec/hire.schema.json'));
  const find = (o) => (o && typeof o === 'object'
    ? (o.mcpServers?.items?.enum ?? Object.values(o).map(find).find(Boolean)) : undefined);
  assert.deepEqual(find(schema), MCP_CATALOG.map((e) => e.id));
});
