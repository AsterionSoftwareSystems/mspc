'use strict';

/**
 * t-580 — the per-agent bar, the fleet header and the breaker count ONE number.
 *
 * (B) src/shared/usageTokens.ts is the only four-kind token formula: the
 *     breaker's tokensOf, the renderer's totalTokens (fleet header, via
 *     fleetTokenTotal) and the per-agent bar all go through it. Pins below go
 *     red if any one side is given its own formula — the half-adoption of 0.5.2's
 *     work-token bar (t-577 G5) would have shown a calm bar on the beat the
 *     breaker trips. What it counts is unchanged (all kinds); changing that is
 *     t-578, a spending-policy decision.
 * (C) the breaker's getAgentUsage falls back to the agent's transcript when it
 *     has no live OTel, but the renderer only ever received live aggregates, so
 *     such an agent's bar read 0 while its cap could trip. snapshot(roster) and
 *     publishFallbackUsage now hand the renderer that same sample.
 *
 * Sandboxes HOME so projectDir() maps into a throwaway dir, never the real
 * ~/.claude/projects (mirrors test/telemetry-session-fallback.test.cjs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
process.env.HOME = FAKE_HOME;
process.env.USERPROFILE = FAKE_HOME;

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const loadTs = require('./load-ts.cjs');
const { usageTokens } = loadTs('src/shared/usageTokens.ts');
const { CircuitBreaker } = loadTs('src/main/breaker.ts');
const { totalTokens, fleetTokenTotal } = loadTs('src/renderer/src/hooks/useTelemetry.ts');
const { TelemetryCollector } = loadTs('src/main/telemetry.ts');
const { projectDir } = loadTs('src/main/transcript.ts');

const SRC = {
  helper: 'src/shared/usageTokens.ts',
  breaker: 'src/main/breaker.ts',
  telemetry: 'src/renderer/src/hooks/useTelemetry.ts',
  panel: 'src/renderer/src/components/CommandCenterPanel.tsx'
};
const real = Object.fromEntries(Object.entries(SRC).map(([k, p]) => [k, read(p)]));

const sample = (over = {}) => ({
  agentId: 'a', sessionId: 's', ts: 1, model: 'm', usd: 0,
  input: 3, output: 5, cacheRead: 1000, cacheCreation: 7, ...over
});

/** Cap trip for one agent on one beat, with the per-agent cap only. */
function tripsAt(cap, s) {
  const cb = new CircuitBreaker(() => ({ agentTokenCaps: { a: cap } }));
  const [d] = cb.tick([{ agentId: 'a', sample: s, progressing: true }], 1_000);
  return d.state;
}

/** The viewOf slice of CommandCenterPanel — where the per-agent bar's number is made. */
function viewOfSlice(panelSrc) {
  const start = panelSrc.indexOf('const viewOf = (a: Agent) => {');
  const end = panelSrc.indexOf('return { agentProvider', start);
  return start >= 0 && end > start ? panelSrc.slice(start, end) : '';
}

/** Every pin that says "one formula, one helper". Returns the names that fail. */
function formulaViolations(src) {
  const bad = [];
  const inline = /\.input\s*\+\s*\w+\.output|\.output\s*\+\s*\w+\.cache/;
  if (!/return s \? s\.input \+ s\.output \+ s\.cacheRead \+ s\.cacheCreation : 0;/.test(src.helper)) bad.push('helper');
  if (!/import \{ usageTokens \} from '\.\.\/shared\/usageTokens';/.test(src.breaker)
    || !/const tokensOf = \(s: AgentUsageSample \| null\): number => usageTokens\(s\);/.test(src.breaker)
    || inline.test(src.breaker)) bad.push('breaker');
  if (!/import \{ usageTokens \} from '@shared\/usageTokens';/.test(src.telemetry)
    || !/export function totalTokens\(s: AgentUsageSample\): number \{\s*return usageTokens\(s\);\s*\}/.test(src.telemetry)
    || inline.test(src.telemetry)) bad.push('renderer-total');
  const view = viewOfSlice(src.panel);
  if (!/const tokens = sample \? totalTokens\(sample\) : 0;/.test(view) || inline.test(view)) bad.push('bar');
  return bad;
}

test('t580 B: usageTokens counts every kind (cacheRead included), 0 when unknown', () => {
  assert.equal(usageTokens(sample()), 1015);
  assert.equal(usageTokens(null), 0);
  assert.equal(usageTokens(undefined), 0);
});

test('t580 B: the breaker trips exactly past usageTokens — cacheRead counts toward the cap', () => {
  const s = sample();
  const n = usageTokens(s);
  const over = tripsAt(n - 1, s);
  assert.equal(over.level, 'steering');
  assert.match(over.reason, new RegExp(`token limit: ${n.toLocaleString()} over`));
  assert.equal(tripsAt(n, s).level, 'healthy', 'at the cap is not over it');
  // work tokens are 15: a cap of 1014 can only be crossed by counting cacheRead
  assert.ok(n - 1 > s.input + s.output + s.cacheCreation);
});

test('t580 B: the bar and the header read the SAME number the breaker compares', () => {
  const s = sample();
  assert.equal(totalTokens(s), usageTokens(s));
  assert.equal(fleetTokenTotal([{ id: 'a' }], { a: s }), usageTokens(s));
});

test('t580 B: pins — breaker, renderer total and bar all go through the one helper', () => {
  assert.deepEqual(formulaViolations(real), []);
});

test('t580 B CONTROL: giving either side its own formula alone turns the pins red', () => {
  const mutate = (key, from, to) => {
    assert.ok(real[key].includes(from), `mutation anchor missing in ${key}`);
    return formulaViolations({ ...real, [key]: real[key].replace(from, to) });
  };
  // the bar alone moves to 0.5.2's work tokens (the t-577 G5 half-adoption)
  assert.deepEqual(mutate('panel', 'const tokens = sample ? totalTokens(sample) : 0;',
    'const tokens = sample ? sample.input + sample.output + sample.cacheCreation : 0;'), ['bar']);
  // the breaker alone gets an inline formula
  assert.deepEqual(mutate('breaker', 'number => usageTokens(s);',
    'number =>\n  s ? s.input + s.output + s.cacheCreation : 0;'), ['breaker']);
  // the renderer total alone gets an inline formula
  assert.deepEqual(mutate('telemetry', 'return usageTokens(s);',
    'return s.input + s.output + s.cacheCreation;'), ['renderer-total']);
  // the helper itself drops cacheRead
  assert.deepEqual(mutate('helper', 's.input + s.output + s.cacheRead + s.cacheCreation',
    's.input + s.output + s.cacheCreation'), ['helper']);
  // and why it matters: on the beat the breaker trips, a work-token bar reads ~1%
  const s = sample();
  const cap = usageTokens(s) - 1;
  assert.equal(tripsAt(cap, s).level, 'steering');
  assert.ok(Math.round(((s.input + s.output + s.cacheCreation) / cap) * 100) <= 2);
});

// ── (C) the transcript fallback reaches the renderer ───────────────────────

function assistantRecord(sessionId, outputTokens) {
  return JSON.stringify({
    type: 'assistant',
    sessionId,
    message: {
      model: 'claude-sonnet-5',
      usage: {
        input_tokens: 100,
        output_tokens: outputTokens,
        cache_read_input_tokens: outputTokens * 50,
        cache_creation_input_tokens: 10
      }
    }
  });
}

/** A collector that knows agent 't' only through its transcript (no live OTel). */
function transcriptOnlyAgent() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
  const dir = projectDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sess-t.jsonl'),
    `${[assistantRecord('sess-t', 400), assistantRecord('sess-t', 600)].join('\n')}\n`);
  const emitted = [];
  const c = new TelemetryCollector({
    emit: (channel, payload) => emitted.push({ channel, payload }),
    resolveCwd: (id) => (id === 't' ? cwd : null),
    resolveSessionId: (id) => (id === 't' ? 'sess-t' : undefined)
  });
  return { c, emitted };
}

test('t580 C CONTROL (pre-fix): live-only snapshot shows no sample, so the bar reads 0 while the cap trips', () => {
  const { c } = transcriptOnlyAgent();
  const breakerSample = c.getAgentUsage('t');
  assert.ok(breakerSample && usageTokens(breakerSample) > 0, 'the breaker sees transcript usage');
  assert.equal(breakerSample.sessionId, '', 'a fallback sample carries no live session id');
  assert.equal(c.snapshot().usage.length, 0, 'no roster → live-only, as before');
  const cb = new CircuitBreaker(() => ({ agentTokenCaps: { t: usageTokens(breakerSample) - 1 } }));
  assert.equal(cb.tick([{ agentId: 't', sample: breakerSample, progressing: true }], 1_000)[0].state.level, 'steering');
});

test('t580 C: snapshot(roster) backfills the SAME number the breaker sees', () => {
  const { c } = transcriptOnlyAgent();
  const breakerSample = c.getAgentUsage('t');
  const { usage } = c.snapshot(['t', 'nobody']);
  assert.equal(usage.length, 1, 'an agent with nothing anywhere adds nothing');
  assert.equal(usage[0].agentId, 't');
  assert.equal(totalTokens(usage[0]), usageTokens(breakerSample));
});

test('t580 C: publishFallbackUsage pushes a fallback sample to the renderer only', () => {
  const { c, emitted } = transcriptOnlyAgent();
  const subs = [];
  c.onAgentUsage((s) => subs.push(s));
  const breakerSample = c.getAgentUsage('t');
  c.publishFallbackUsage(breakerSample);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].channel, 'telemetry:event');
  assert.equal(emitted[0].payload.kind, 'usage');
  assert.equal(totalTokens(emitted[0].payload.sample), usageTokens(breakerSample));
  assert.equal(subs.length, 0, 'usage subscribers (ledger path) never see a fallback sample');
  // a live sample was already pushed by publishUsage; null is nothing
  c.publishFallbackUsage({ ...breakerSample, sessionId: 'live-1' });
  c.publishFallbackUsage(null);
  assert.equal(emitted.length, 1);
});

test('t580 C: pins — the beat mirrors the breaker\'s sample, the snapshot IPC passes the roster, fleet.json stays live-only', () => {
  const telemetrySrc = read('src/main/telemetry.ts');
  assert.match(telemetrySrc, /snapshot\(agentIds: Iterable<string> = \[\]\): TelemetrySnapshot \{/);
  assert.match(telemetrySrc, /if \(seen\.has\(agentId\)\) continue;\s*\n\s*const s = this\.getAgentUsage\(agentId\);/);
  assert.match(telemetrySrc, /publishFallbackUsage\(sample: ProviderUsageSample \| null\): void \{\s*\n\s*if \(!sample \|\| sample\.sessionId\) return;/);
  const index = read('src/main/index.ts');
  const beat = index.match(/const sample = usageProvider\.getAgentUsage\(id\);[\s\S]*?breaker\.tick\(inputs, now\)/);
  assert.ok(beat, 'beat found');
  assert.match(beat[0], /telemetry\.publishFallbackUsage\(sample\);/);
  assert.match(index, /ipcMain\.handle\('telemetry:snapshot', \(\) =>\s*telemetry\.snapshot\(hive\.enabled\(\)\s*\?\s*Object\.entries\(hive\.registry\(\)\.agents\)\.filter\(\(\[, a\]\) => !a\.archived\)\.map\(\(\[id\]\) => id\)\s*:\s*\[\]\)\);/);
  assert.match(index, /const snap = telemetry\.snapshot\(\);\s*\n\s*const usageById/);
});
