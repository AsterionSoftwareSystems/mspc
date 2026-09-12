'use strict';

/**
 * t-520 stage 2 (Jim's t520-memory-fusion-jim.md §D.2): the Pro Memory screen's
 * header says "N topics · M agents", as in the 0.5.2 frame sec-05. The screen
 * loads every agent's memory ONCE into one cache; the header's N and the graph's
 * "showing … of M" both come from extractTopics over that same cache, so they
 * cannot disagree. M is the roster length.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const B = loadTs('src/renderer/src/components/memoryGraph/buildGraph.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const AGENTS = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bob' }, { id: 'c', name: 'Cid' }];
const MEM = {
  a: '# Release plan\n- ship the build on friday\n- ## Pricing\nsettled pricing tiers\n## Backups\nnightly backups verified\n',
  b: '# Release plan\n- ship the build on friday\n## Pricing\nsettled pricing tiers\n## Onboarding\nnew hire checklist\n',
  c: '## Backups\nnightly backups verified\n## Onboarding\nnew hire checklist\n## Release plan\nship the build on friday\n'
};

test('COHERENCE: the header topic count is exactly the graph\'s "of M", from the same cache', () => {
  const header = B.topicTotalOf(MEM);
  const graph = B.buildGraph(AGENTS, [], { showTopics: true, memories: MEM });
  assert.ok(header > 0, 'the sample really has topics, so the equality is not 0 === 0');
  assert.equal(header, graph.topicTotal);
  assert.equal(B.DEFAULT_MAX_TOPICS, 24, 'one cap, shared by both');
});

test('the header reads that count and the roster length, and shows nothing until the memories have loaded', () => {
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /\{memoriesLoaded \? t\('commandCenter\.memoryHeader', \{ topics: topicTotalOf\(memories\), agents: agents\.length \}\) : ''\}/);
  assert.match(cc, /import \{ MemoryGraphPanel, topicTotalOf(, topicsOf)? \} from '\.\/MemoryGraphPanel';/); // t-520 s5 adds topicsOf
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).commandCenter.memoryHeader;
  assert.equal(en, '{{topics}} topics · {{agents}} agents', 'the frame\'s "1814 topics · 12 agents"');
});

test('one cache: the screen loads each memory once and hands it to the graph, which then fetches none of its own', () => {
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /Promise\.all\(ids\.map\(\(id\) => window\.cth\.hiveMemory\(id\)/);
  assert.match(cc, /\}, \[agentIds\]\);/, 'reloaded only when the roster changes');
  assert.match(cc, /memories=\{memoriesLoaded \? memories : undefined\}/);
  const mg = read('src/renderer/src/components/MemoryGraphPanel.tsx');
  assert.match(mg, /const memories = externalMemories \?\? ownMemories;/);
  assert.match(mg, /if \(!showTopics \|\| externalMemories\) return;/, 'no load-all when handed the cache');
  assert.match(mg, /if \(!externalMemories && node\.kind === 'agent' && !\(node\.id in memories\)\) fetchMemory\(node\.id\);/, 'no hover fetch either');
});
