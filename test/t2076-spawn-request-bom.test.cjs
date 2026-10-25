'use strict';

/**
 * t-2076 (Wise Tissue report, d16e99): PowerShell's `Set-Content -Encoding utf8`
 * writes a leading BOM (U+FEFF). `JSON.parse` treats it as an invalid character
 * and rejects the whole file, so a spawn-request authored that way archived
 * straight to `.failed` with "unparseable spawn-request" — never reaching the
 * Kimi-binary fix in workerLaunch.ts at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');

test('t-2076: processSpawnRequest strips a leading BOM before JSON.parse', () => {
  const anchor = 'if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);';
  assert.ok(
    SOURCE.includes(anchor),
    'the BOM-strip must sit directly before the parse call in processSpawnRequest -- removing it silently brings back the PowerShell BOM rejection'
  );
  const parseAt = SOURCE.indexOf('raw = JSON.parse(text) as SpawnRequest;');
  const stripAt = SOURCE.indexOf(anchor);
  assert.ok(stripAt >= 0 && parseAt > stripAt, 'the strip must run before the parse, on the same `text` variable');
});

test('t-2076: a leading BOM is stripped, a BOM anywhere else in the file is not', () => {
  const strip = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);
  const body = JSON.stringify({ provider: 'kimi' });
  assert.deepEqual(JSON.parse(strip('﻿' + body)), { provider: 'kimi' }, 'a BOM-prefixed request must parse');
  assert.deepEqual(JSON.parse(strip(body)), { provider: 'kimi' }, 'a request with no BOM is unaffected');
  const withEmbedded = JSON.stringify({ note: 'a﻿b' });
  assert.deepEqual(JSON.parse(strip(withEmbedded)), { note: 'a﻿b' }, 'a BOM mid-file (inside a string value) must round-trip untouched');
});
