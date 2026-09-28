'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SECTIONS = [
  ["## A runner's exit code is not the measurement", 'Read the count/lines, not "rc=0".'],
  ['## Worktrees: never `-f` a shared branch', 'never force a shared ref'],
  ['## Dos trampas de cobertura (de t-777, Oscar)', 're-leé TODOS los casos negativos'],
  ['## El suite lock, `heavy`, y una tercera clase de deriva (de t-777/t-868, Stanley)',
    'NUNCA `TaskStop` sobre un job de `heavy`.'],
  ['## Entorno de gate: rojos fantasma de Electron', 'Excluí `*.electron.test.cjs` para medir']
];

const LINE_NUMBER_CITATION = /(?:\blínea\s*~?\d+\b|\bheavy:\d+\b)/i;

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
for (const [heading, contentPin] of SECTIONS) {
  test(`t-892/t-927: PROTOCOL_MD pins heading and content for ${heading}`, () => {
    assert.equal(protocol.split(heading).length - 1, 1, `${heading} is emitted exactly once`);
    const start = protocol.indexOf(heading);
    const next = protocol.indexOf('\n## ', start + heading.length);
    const section = protocol.slice(start, next === -1 ? undefined : next);
    assert.equal(section.split(contentPin).length - 1, 1,
      `${heading} must retain its content pin: ${contentPin}`);
  });
}

test('t-927: PROTOCOL_MD cites heavy by stable markers, never drifting line numbers', () => {
  assert.match('línea ~359', LINE_NUMBER_CITATION, 'the Spanish line-number form is measured');
  assert.match('heavy:298', LINE_NUMBER_CITATION, 'the extensionless file:number form is measured');
  assert.doesNotMatch(protocol, LINE_NUMBER_CITATION);
  assert.match(protocol, /\`_heavy_on_signal\(\)\`/);
  assert.match(protocol, /\`SUITE_LOCK_HOLDER\`/);
  assert.match(protocol, /\`bash -c "\$CMD" 8>&- 9>&-\`/);
});
