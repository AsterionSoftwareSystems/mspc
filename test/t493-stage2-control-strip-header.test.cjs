'use strict';

/**
 * t-493 stage 2 (the Pro "cousin" layout): AgentControlStrip (pause/halt/1:1)
 * visually fuses onto the agent header instead of reading as separate body
 * chrome below it — Professional skin only. The COMPONENT is unchanged logic
 * ("same component, same logic" per the stage-1 plan doc) — it only gained
 * one additive, optional `containerStyle` prop that every existing call site
 * ignores unless it opts in.
 *
 * Source-regex, same reasoning as t493-stage1: these files pull in the
 * pixi/office sprite graph and ERR_REQUIRE_ESM under plain `node --test`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const STRIP = 'src/renderer/src/components/AgentControlStrip.tsx';
const PANEL = 'src/renderer/src/components/AgentDetailPanel.tsx';
const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';

test('AgentControlStrip: containerStyle is additive and optional, spread LAST so it can override but never required', () => {
  const src = read(STRIP);
  assert.match(src, /containerStyle\?: CSSProperties/);
  assert.match(src, /borderBottom: '1px solid var\(--cth-ink-300\)', flexShrink: 0,\s*\n\s*\.\.\.containerStyle/,
    'containerStyle must spread AFTER the Office defaults so it can override them, and must not replace the defaults object itself');
});

test('AgentDetailPanel: Office keeps its OWN unstyled, unmoved AgentControlStrip after the error line', () => {
  const src = read(PANEL);
  assert.match(src, /import \{ useAppSkin \} from '@\/design\/skin';/);
  assert.match(src, /const skin = useAppSkin\(\);/);
  assert.match(src, /\{skin !== 'professional' && isReal && <AgentControlStrip agentId=\{agent\.id\} \/>\}/,
    'Office\'s call site must carry NO containerStyle override');
  // still after the error block in source order — Office's layout is unmoved.
  const errIdx = src.indexOf('{openTerminalError && (');
  const officeStripIdx = src.indexOf("{skin !== 'professional' && isReal && <AgentControlStrip");
  assert.ok(errIdx > 0 && officeStripIdx > errIdx, 'Office\'s strip must stay AFTER the error line, exactly as before');
});

test('AgentDetailPanel: Pro fuses AgentControlStrip onto the header, BEFORE the error line, same background as the header row', () => {
  const src = read(PANEL);
  const i = src.indexOf("{skin === 'professional' && isReal && (");
  assert.ok(i >= 0, 'the Pro-fused render site must exist');
  const block = src.slice(i, src.indexOf('\n      )}', i));
  assert.match(block, /containerStyle=\{\{ background: 'var\(--cth-cream-100\)', borderBottom: '1px solid var\(--cth-ink-700\)' \}\}/);
  const errIdx = src.indexOf('{openTerminalError && (');
  assert.ok(i < errIdx, 'Pro\'s fused strip must render BEFORE the (rare) error line, so nothing can wedge it away from the header');
  // the header's own border moves down to the strip in Pro, so there's no double line
  assert.match(src, /borderBottom: skin === 'professional' \? 'none' : '1px solid var\(--cth-ink-700\)',/);
});

test('FullscreenTerminal: Office keeps AgentControlStrip with NO containerStyle (undefined = its own defaults)', () => {
  const src = read(FS_TERM);
  assert.match(src, /import \{ useAppSkin \} from '@\/design\/skin';/);
  assert.match(src, /const skin = useAppSkin\(\);/);
  // t-541 (Nicolás's markup #2): under Pro the strip's BUTTONS moved into the Header row
  // (buttonsOnly) and its note/steer row is gone, so this standalone mount is Office-only
  // now, and it passes no containerStyle at all (= its own defaults, as before).
  assert.match(src, /\{skin !== 'professional' && \(\s*\n\s*<AgentControlStrip key=\{agent\.id\} agentId=\{agent\.id\} \/>/,
    'Office keeps the whole strip here, with no containerStyle');
});

test('control: exactly two AgentControlStrip mounts exist, one per file, both now skin-aware', () => {
  const panelMounts = (read(PANEL).match(/<AgentControlStrip/g) ?? []).length;
  const fsMounts = (read(FS_TERM).match(/<AgentControlStrip/g) ?? []).length;
  assert.equal(panelMounts, 2, 'AgentDetailPanel must have exactly the Pro-fused site + the Office site');
  // t-541: two sites now, one per skin: Pro's buttons-only strip inside the Header row, and
  // Office's whole strip under it (see the test above).
  assert.equal(fsMounts, 2, 'FullscreenTerminal: the Pro header site + the Office site');
  assert.match(read(FS_TERM), /\{skin === 'professional'\s*\n\s*\? <AgentControlStrip key=\{agent\.id\} agentId=\{agent\.id\} buttonsOnly \/>\s*\n\s*: <RealtimeMichaelToggle \/>\}/,
    'the Pro site is the buttons-only strip, in the Header where "talk" was');
});
