'use strict';

/**
 * Kimi's command reference moves the engine from "we carry no reference" to a
 * real table. The bar it has to clear is not completeness — it is that every row
 * came from the vendor, because AN INVENTED REFERENCE IS WORSE THAN THE HONEST
 * BLANK IT REPLACES: the blank does not mislead anyone.
 *
 * What a test can and cannot do about that, said plainly:
 *   - It CANNOT verify that kimi accepts these commands. That needs running the
 *     binary, which this floor does not do.
 *   - It CAN verify the table is internally coherent and that it did not quietly
 *     acquire rows from another CLI's habits. The rows most likely to be invented
 *     are the ones another engine has and kimi does not, so those are named.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { KIMI_COMMAND_GROUPS } = loadTs('src/shared/kimiCommands.ts');
const { commandGroupsForProvider } = loadTs('src/shared/agentProvider.ts');
const src = fs.readFileSync(path.join(__dirname, '..', 'src/shared/kimiCommands.ts'), 'utf8');

const items = KIMI_COMMAND_GROUPS.flatMap((g) => g.items);

test('the preset serves this table — a reference nothing reads is a file, not a feature', () => {
  const served = commandGroupsForProvider('kimi');
  assert.ok(served.length > 0, 'kimi still reports no command reference');
  assert.deepEqual(served.map((g) => g.title), KIMI_COMMAND_GROUPS.map((g) => g.title));
});

test('every row is a slash command with a real description, and none is duplicated', () => {
  assert.ok(items.length > 20, `a table this thin is not worth the claim (${items.length} rows)`);
  for (const item of items) {
    assert.match(item.cmd, /^\//, `${item.cmd}: kimi's reference lists slash commands`);
    assert.equal(item.kind, 'slash', `${item.cmd}: no CLI rows were verified in this pass`);
    assert.ok(item.desc.length > 15, `${item.cmd}: the description says nothing`);
    assert.match(item.desc, /\.$/, `${item.cmd}: descriptions are sentences, like every other reference`);
  }
  const cmds = items.map((i) => i.cmd);
  assert.deepEqual([...new Set(cmds)], cmds, 'the same command appears twice');
});

test('the commands another CLI has and kimi does not are ABSENT', () => {
  // The failure mode this file exists to prevent: filling gaps from the shape of
  // Claude's or Grok's reference. `/clear` is the sharpest case — it is what this
  // repo's own providerAutomation entry sends to kimi, and it is NOT on the
  // vendor's reference page; `/new` is the documented way to discard a context.
  const cmds = new Set(items.map((i) => i.cmd));
  for (const foreign of ['/clear', '/resume', '/rewind', '/load', '/always-approve', '/tower']) {
    assert.ok(!cmds.has(foreign), `${foreign} is not on kimi's reference page — where did this row come from?`);
  }
  assert.ok(cmds.has('/new'), 'the documented way to discard a context must be present');
  assert.ok(cmds.has('/compact'), 'and the documented way to compact one');
});

test('/new and /fork are not confused for one another', () => {
  // They are opposites on the vendor page and the repo already had them backwards
  // in prose: /new DISCARDS the context, /fork PRESERVES the history.
  const by = (c) => items.find((i) => i.cmd === c);
  assert.match(by('/new').desc, /discard/i, '/new must say it discards the context');
  assert.match(by('/fork').desc, /preserv/i, '/fork must say it preserves the history');
});

test('the file states where every row came from, and what it left out', () => {
  // A reference without a provenance line is indistinguishable from a guess six
  // months from now. This is the one thing prose CAN be pinned on.
  assert.match(src, /moonshotai\.github\.io\/kimi-code/, 'the source page must be named in the file');
  assert.match(src, /2026-09-11/, 'with the date it was read');
  assert.match(src, /not obtained by running the binary|does not execute it/,
    'and the fact that the binary was never run, since that is the limit of the claim');
  // Comments stripped, for the reason this suite keeps rediscovering: the header
  // above EXPLAINS why there are no cli rows, and naming the thing it refuses to
  // do must not read as doing it. Without this the assertion fails on its own
  // rationale — which it did, on the first run.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /kind: 'cli'/, 'a CLI row appeared without a verified flag reference');
});

test('usage examples exist only where the reference shows an argument form', () => {
  const withUsage = items.filter((i) => i.usage);
  assert.ok(withUsage.length > 0, 'the argument-taking commands lost their usage lines');
  for (const item of withUsage) {
    assert.ok(item.usage.startsWith(item.cmd.split(' ')[0].split(':')[0]),
      `${item.cmd}: the usage line must start with the command it illustrates (${item.usage})`);
  }
});
