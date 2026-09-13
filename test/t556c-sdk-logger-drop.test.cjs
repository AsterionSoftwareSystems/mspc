'use strict';

/**
 * t-556c (Kelly's residual on 7bba311): the voice SDK's own logger (the line is in @openai/agents-realtime,
 * through agents-core's getLogger: console.warn/error) is untagged, and its error path 'Error parsing tool call item' logs
 * the toolCall, which can carry text dictated to an agent. It joins DROP_TAGS: the line
 * stays in devtools and never reaches the run log.
 *
 * NOT PROVEN: the SDK's real error line in a real window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const R = loadTs('src/main/rendererConsole.ts');

test('the SDK\'s "Error parsing tool call item" line never reaches the run log, whatever the toolCall carries', () => {
  const lines = [];
  const fwd = R.createConsoleForwarder((l) => lines.push(l), () => 1000, () => {});
  const toolCall = JSON.stringify({ name: 'send_message', arguments: JSON.stringify({ to: 'pam', text: 'dictated secret' }) });
  fwd('error', `Error parsing tool call item ${toolCall}`);
  fwd('error', 'Error parsing tool call item [object Object]');
  fwd('warning', 'Error parsing tool call item: SyntaxError in arguments dictated secret');
  fwd('error', 'a normal renderer error');
  assert.deepEqual(lines, ['[renderer:error] a normal renderer error']);
  assert.ok(!lines.join('\n').includes('dictated secret'));
});

test('the voice actions\' tag is still dropped (t-556a fix unchanged)', () => {
  const lines = [];
  const fwd = R.createConsoleForwarder((l) => lines.push(l), () => 1000, () => {});
  fwd('warning', '[realtime-action] verb=send_message rejected: dictated secret');
  assert.deepEqual(lines, []);
  assert.deepEqual([...R.DROP_TAGS].sort(), ['Error parsing tool call item', '[realtime-action]'].sort());
});
