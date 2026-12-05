// t-2138 (E): several Codex accounts working together. Pure decisions + the wiring pins.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { lastRateLimits, exhausted, defaultAccountOrder, effectiveOrder, pickAccount } = loadTs('src/shared/codexPool.ts');
const { EngineErrorGate } = loadTs('src/main/engineTurns.ts');

// The token_count shape from ryan's rollout (codex 0.154, plan "prolite").
const tc = (ts, used, plan, resets = 1793889339) => JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: {},
  rate_limits: { limit_id: 'codex', primary: { used_percent: used, window_minutes: 10080, resets_at: resets }, secondary: null, plan_type: plan } } });

test('windows come from the newest rate_limits in the rollout', () => {
  const w = lastRateLimits([tc('2026-11-01T00:00:00Z', 1, 'prolite'), '{"torn', tc('2026-11-02T00:00:00Z', 42, 'prolite')]);
  assert.equal(w.planType, 'prolite');
  assert.equal(w.primary.usedPercent, 42);
  assert.equal(w.primary.resetsAt, 1793889339000);
  assert.equal(w.secondary, null);
  assert.equal(lastRateLimits(['{}']), null);
});

test('exhausted: 100% before reset, or a recorded usage-limit error; unknown is NOT exhausted', () => {
  const now = 1_000_000;
  assert.deepEqual(exhausted(undefined, now), { out: false, until: null });
  const full = { account: 'p', planType: 'plus', primary: { usedPercent: 100, windowMinutes: 300, resetsAt: now + 5000 }, secondary: null, at: 0 };
  assert.deepEqual(exhausted(full, now), { out: true, until: now + 5000 });
  assert.equal(exhausted(full, now + 6000).out, false, 'reset passed');
  assert.deepEqual(exhausted({ ...full, primary: null, exhaustedUntil: now + 9 }, now), { out: true, until: now + 9 });
});

test('order: Pro first, then Plus (the human default); a saved order wins; new accounts appended', () => {
  const W = new Map([['plus1', { planType: 'plus' }], ['pro1', { planType: 'pro' }], ['lite', { planType: 'prolite' }]]);
  assert.deepEqual(defaultAccountOrder(['plus1', 'default', 'lite', 'pro1'], W), ['pro1', 'lite', 'plus1', 'default']);
  assert.deepEqual(effectiveOrder(['plus1', 'gone'], ['plus1', 'pro1', 'new'], W), ['plus1', 'pro1', 'new']);
});

test('pick: next logged-in account with headroom; none → earliest reset of the pool', () => {
  const now = 1_000;
  const order = ['pro1', 'plus1', 'plus2'];
  const W = new Map([['plus1', { account: 'plus1', planType: 'plus', primary: { usedPercent: 100, windowMinutes: 300, resetsAt: now + 500 }, secondary: null, at: 0 }]]);
  assert.deepEqual(pickAccount('pro1', order, new Set(['pro1', 'plus1', 'plus2']), W, now), { kind: 'move', to: 'plus2' });
  assert.deepEqual(pickAccount('pro1', order, new Set(['pro1', 'plus1']), W, now), { kind: 'none', earliestReset: now + 500 }, 'plus2 not logged in');
  const W2 = new Map([...W, ['pro1', { account: 'pro1', planType: 'pro', primary: null, secondary: null, at: 0, exhaustedUntil: now + 200 }]]);
  assert.deepEqual(pickAccount('pro1', order, new Set(['pro1', 'plus1']), W2, now), { kind: 'none', earliestReset: now + 200 });
});

test('after a move the old account error no longer holds the respawned agent', () => {
  const g = new EngineErrorGate();
  const t = { ok: false, at: 5000, cls: 'quota', message: 'usage limit', resetAt: 99_999 };
  assert.equal(g.check('ryan', t, 6000).hold, true);
  g.clearBefore('ryan', 6000);
  assert.equal(g.check('ryan', t, 6001).hold, false);
  assert.equal(g.check('ryan', { ...t, at: 7000 }, 7001).hold, true, 'a NEW failure on the new account holds again');
});

test('wiring: Codex only, same safety refusals as UNSTICK, renderer resumes under the new account', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(src, /provider === 'codex' && g\.turn\.cls === 'quota' && codexPoolMove\(agentId, g\.turn, now\)\) return true;/);
  const mv = src.slice(src.indexOf('function codexPoolMove('), src.indexOf("ipcMain.handle('codex:pool'"));
  assert.match(mv, /snap\.paused \|\| snap\.halted \|\| restartPorts\.isWorker\(ptyId\) \|\| restartPorts\.hasWorktree\(ptyId\)\) return false;/);
  assert.ok(mv.indexOf('forceStop') < mv.indexOf("'agent:codexAccountMove'"), 'stop, then ask the renderer to respawn');
  const hook = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  assert.match(hook, /updateAgent\(e\.agentId, \{ account: e\.account === 'default' \? undefined : e\.account \}\);\n\s*void revive\(e\.ptyId,/);
});
