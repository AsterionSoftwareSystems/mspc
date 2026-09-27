'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HEADINGS = [
  "## A runner's exit code is not the measurement",
  '## Worktrees: never `-f` a shared branch',
  '## Dos trampas de cobertura (de t-777, Oscar)',
  '## El suite lock, `heavy`, y una tercera clase de deriva (de t-777/t-868, Stanley)',
  '## Entorno de gate: rojos fantasma de Electron'
];

function protocolMd() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive.ts'), 'utf8');
  const marker = 'const PROTOCOL_MD = `';
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, 'PROTOCOL_MD still exists');
  let end = start + marker.length;
  while (end < source.length) {
    if (source[end] === '\\') end += 2;
    else if (source[end] === '`') break;
    else end += 1;
  }
  assert.ok(end < source.length, 'PROTOCOL_MD template is closed');
  return source.slice(start + marker.length, end).replaceAll('\\`', '`');
}

const protocol = protocolMd();
for (const heading of HEADINGS) {
  test(`t-892: PROTOCOL_MD pins ${heading}`, () => {
    assert.equal(protocol.split(heading).length - 1, 1, `${heading} is emitted exactly once`);
  });
}
