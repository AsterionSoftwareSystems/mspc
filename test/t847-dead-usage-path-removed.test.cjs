'use strict';

/**
 * t-847 — the second transcript reader without the account's config dir was dead code, so it was
 * deleted rather than "fixed".
 *
 * t-836 made the telemetry fallback read the agent's own account config dir. Two other readers
 * still called readAgentUsage(cwd) without one — and both were measured to be unreachable:
 * `StubUsageProvider` (usage.ts) was never constructed anywhere, and the `hive:agentUsage` IPC was
 * exposed in preload as `agentUsage` with zero callers in the renderer. Fixing them would have meant
 * changing code nothing runs, under a test measuring nothing. Deleting them removes the defect at
 * its root and leaves no second copy for someone to revive with the bug still inside.
 *
 * These guards measure structure, not text: a comment that names either one does not count, and a
 * registration written any other way still would.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function sourceFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel);
  }
  return out;
}

/** Every string-literal first argument of `<receiver>.<method>(...)` in a file, from its AST. */
function literalChannels(rel, receiver, method) {
  const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (n) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
      && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === receiver
      && n.expression.name.text === method && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) {
      found.push(n.arguments[0].text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

test('t-847: usage.ts no longer offers StubUsageProvider', () => {
  const usage = loadTs('src/main/usage.ts');
  assert.equal('StubUsageProvider' in usage, false, 'the interim stub is gone from the module');
});

test('t-847: no code in src/ constructs, imports or names StubUsageProvider (comments do not count)', () => {
  const users = [];
  for (const rel of sourceFiles('src')) {
    const sf = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isIdentifier(n) && n.text === 'StubUsageProvider') users.push(rel);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  assert.deepEqual([...new Set(users)], [], 'a revived StubUsageProvider would read transcripts without the account config dir');
});

test('t-847: hive:agentUsage is registered by no main handler and invoked by no preload call', () => {
  const handled = literalChannels('src/main/index.ts', 'ipcMain', 'handle');
  const invoked = literalChannels('src/preload/index.ts', 'ipcRenderer', 'invoke');
  // CONTROL: the scan is real — it sees the channels that still exist, so an empty result cannot
  // pass by measuring nothing.
  assert.ok(handled.includes('telemetry:snapshot'), 'sanity: the scan finds a live main handler');
  assert.ok(invoked.length > 20, 'sanity: the scan finds the live preload invokes');
  assert.equal(handled.includes('hive:agentUsage'), false, 'the dead IPC handler is not registered');
  assert.equal(invoked.includes('hive:agentUsage'), false, 'preload does not expose the dead channel');
});
