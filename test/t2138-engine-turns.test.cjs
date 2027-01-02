// t-2138: Codex/Kimi failed turns were invisible to the hive. Fixtures are the engines' real
// record shapes, taken from ryan's Codex rollout and andy's Kimi wire.jsonl on 0.4.676.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { lastCodexTurn, lastKimiTurn, classifyEngineError, parseResetAt, readLastEngineTurn, EngineErrorGate, ENGINE_BLOCK_RECHECK_MS } = loadTs('src/main/engineTurns.ts');

const codexLimit = JSON.stringify({ timestamp: '2026-10-04T04:17:57.890Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'x', last_agent_message: null,
  error: { message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Oct 9th, 2026 7:43 PM.", codex_error_info: 'usage_limit_exceeded' } } });
const codexOk = JSON.stringify({ timestamp: '2026-11-03T02:25:28.325Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'y', last_agent_message: 'done' } });
const kimiQuota = JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 7, reason: 'failed', time: 1790000000000,
  error: { code: 'provider.auth_error', message: "403 You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.", name: 'APIStatusError' } });
const kimiOauthNet = JSON.stringify({ type: 'turn.ended', reason: 'failed', time: 1790000001000,
  error: { code: 'internal', name: 'OAuthConnectionError', message: 'OAuth request to https://auth.kimi.com/api/oauth/token failed: fetch failed: getaddrinfo ENOTFOUND auth.kimi.com' } });
const kimiOk = JSON.stringify({ type: 'turn.ended', agentId: 'main', turnId: 8, reason: 'completed', time: 1790000002000 });

test('Codex: the last task_complete decides, with class and reset time', () => {
  const t = lastCodexTurn([codexOk, codexLimit, '{"torn']);
  assert.equal(t.ok, false);
  assert.equal(t.cls, 'quota');
  assert.equal(t.at, Date.parse('2026-10-04T04:17:57.890Z'));
  assert.equal(t.resetAt, new Date(2026, 9, 9, 19, 43).getTime());
  assert.equal(lastCodexTurn([codexLimit, codexOk]).ok, true);
  assert.equal(lastCodexTurn(['{}']), null);
});

test('Kimi: turn.ended reason failed is classified from its error code', () => {
  assert.equal(lastKimiTurn([kimiOk, kimiQuota]).cls, 'quota');
  assert.equal(lastKimiTurn([kimiOauthNet]).cls, 'connection', 'an OAuth refresh that cannot connect is the network, not the login');
  assert.equal(lastKimiTurn([kimiQuota, kimiOk]).ok, true);
});

test('classifyEngineError covers the shapes seen in the field', () => {
  assert.equal(classifyEngineError({ info: 'cyber_policy' }), 'policy');
  assert.equal(classifyEngineError({ info: 'server_overloaded', message: 'Selected model is at capacity.' }), 'capacity');
  assert.equal(classifyEngineError({ code: 'provider.auth_error', message: '403 Your current subscription does not include this model' }), 'auth');
  assert.equal(classifyEngineError({ code: 'provider.connection_error', message: 'Connection error.' }), 'connection');
  assert.equal(parseResetAt('try again at Dec 1st, 2026 12:05 AM'), new Date(2026, 11, 1, 0, 5).getTime());
  assert.equal(parseResetAt('Your quota will reset when the current 7-day window ends.'), undefined);
});

test('readLastEngineTurn finds the newest record inside the agent engine home', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2138-'));
  const cdir = path.join(dir, '.codex', 'sessions', '2026', '10', '04');
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, 'rollout-a.jsonl'), codexLimit + '\n');
  assert.equal(readLastEngineTurn('codex', dir).cls, 'quota');
  const kdir = path.join(dir, '.kimi-code', 'sessions', 'wd_x', 'session_y', 'agents', 'main');
  fs.mkdirSync(kdir, { recursive: true });
  fs.writeFileSync(path.join(kdir, 'wire.jsonl'), kimiQuota + '\n');
  assert.equal(readLastEngineTurn('kimi', dir).cls, 'quota');
  assert.equal(readLastEngineTurn('claude', dir), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('EngineErrorGate: quota holds until its reset, reports each failure once, success clears', () => {
  const g = new EngineErrorGate();
  const t = lastCodexTurn([codexLimit]);
  const a = g.check('ryan', t, t.at + 1000);
  assert.deepEqual([a.hold, a.fresh], [true, true]);
  const b = g.check('ryan', t, t.at + 2000);
  assert.deepEqual([b.hold, b.fresh], [true, false], 'same failure: still held, not re-reported');
  assert.equal(g.check('ryan', t, t.resetAt + 1).hold, false, 'past the reset: one probe nudge goes through');
  const k = lastKimiTurn([kimiQuota]);
  assert.equal(g.check('andy', k, k.at + ENGINE_BLOCK_RECHECK_MS - 1).hold, true, 'no reset time: 30-min hold');
  assert.equal(g.check('andy', k, k.at + ENGINE_BLOCK_RECHECK_MS).hold, false);
  const n = lastKimiTurn([kimiOauthNet]);
  const c = g.check('andy', n, n.at + 1);
  assert.deepEqual([c.hold, c.fresh], [false, true], 'transient classes are reported but never hold');
  assert.equal(g.check('andy', lastKimiTurn([kimiOk]), 1).hold, false);
});

test('turn-start evidence: Codex task_started / Kimi turn.prompt after the Enter', async () => {
  const { lastTurnStartAt, engineTurnStartedSince } = loadTs('src/main/engineTurns.ts');
  const { awaitDraftConsumed } = loadTs('src/shared/submitVerify.ts');
  const started = JSON.stringify({ timestamp: '2026-10-04T04:17:56.235Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'x' } });
  const kprompt = JSON.stringify({ type: 'turn.prompt', agentId: 'main', time: 1793284441700, input: [] });
  assert.equal(lastTurnStartAt('codex', [codexOk, started]), Date.parse('2026-10-04T04:17:56.235Z'));
  assert.equal(lastTurnStartAt('kimi', [kimiOk, kprompt]), 1793284441700);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2138b-'));
  const cdir = path.join(dir, '.codex', 'sessions', '2026', '10', '04');
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, 'rollout-a.jsonl'), started + '\n');
  const t = Date.parse('2026-10-04T04:17:56.235Z');
  assert.equal(engineTurnStartedSince('codex', dir, t - 500), true);
  assert.equal(engineTurnStartedSince('codex', dir, t + 60_000), false, 'an older turn is not evidence for a new nudge');
  fs.rmSync(dir, { recursive: true, force: true });
  // The screen still shows our text (Codex echoed it into its transcript) — the evidence wins.
  const text = 'You have new hive inbox message(s) — at least: abc. Read your inbox.';
  const sleep = async () => {};
  assert.deepEqual(await awaitDraftConsumed(() => text, text, { sleep, timeoutMs: 300, pollMs: 100 }), { consumed: false, ms: 300 });
  let n = 0;
  const r = await awaitDraftConsumed(() => text, text, { sleep, timeoutMs: 300, pollMs: 100, evidence: () => ++n >= 2 });
  assert.deepEqual(r, { consumed: true, ms: 100 });
  const r2 = await awaitDraftConsumed(() => text, text, { sleep, timeoutMs: 200, pollMs: 100, evidence: () => { throw new Error('io'); } });
  assert.equal(r2.consumed, false, 'a failing evidence read is no evidence');
});

test('Codex worker config: startup update check is off, at the top level only', () => {
  const { seedTopLevelSetting } = loadTs('src/main/hive.ts');
  const user = 'model = "gpt"\n[projects."/a"]\ntrust_level = "trusted"\n';
  const out = seedTopLevelSetting(user, 'check_for_update_on_startup', 'false');
  assert.equal(out, 'model = "gpt"\ncheck_for_update_on_startup = false\n[projects."/a"]\ntrust_level = "trusted"\n');
  assert.equal(seedTopLevelSetting('check_for_update_on_startup = true\n', 'check_for_update_on_startup', 'false'), 'check_for_update_on_startup = false\n');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/hive.ts'), 'utf8');
  assert.match(src, /config = seedTopLevelSetting\(config, 'check_for_update_on_startup', 'false'\);/);
});

test("Jim's F2: an earlier nudge's echo is not this nudge's draft (marker, not the shared tail)", async () => {
  const { awaitDraftConsumed } = loadTs('src/shared/submitVerify.ts');
  const { inboxNudgeText, nudgeMarker } = loadTs('src/shared/hiveNudge.ts');
  const old = inboxNudgeText(['2026-10-04T02-50-59-stan-rater']);
  const now = inboxNudgeText(['2026-10-04T04-19-02-stan-secr']);
  const screen = `› ${old}\n\n  Holding.\n\n› `; // the earlier nudge echoed in the transcript, empty prompt
  const sleep = async () => {};
  const red = await awaitDraftConsumed(() => screen, now, { sleep, timeoutMs: 200, pollMs: 100 });
  assert.equal(red.consumed, false, 'without the marker the shared 16-char tail matches the OLD echo (the defect)');
  const green = await awaitDraftConsumed(() => screen, now, { sleep, timeoutMs: 200, pollMs: 100, marker: nudgeMarker(now) });
  assert.deepEqual(green, { consumed: true, ms: 0 });
  const still = await awaitDraftConsumed(() => `${screen}${now}`, now, { sleep, timeoutMs: 200, pollMs: 100, marker: nudgeMarker(now) });
  assert.equal(still.consumed, false, 'our own ids still on screen: still there');
  const foreign = await awaitDraftConsumed(() => screen, now, { sleep, timeoutMs: 200, pollMs: 100, marker: 'at least: not-in-text.' });
  assert.equal(foreign.consumed, false, 'a marker that is not in the typed text is ignored (falls back to the tail)');
});

test('Claude connector unchanged: verification, cadence and the draft hold stay as they were', () => {
  const { shouldVerifySubmit } = loadTs('src/shared/submitVerify.ts');
  const nudge = 'You have new hive inbox message(s) — at least: x. Read your inbox.';
  assert.equal(shouldVerifySubmit('claude', nudge), true);
  assert.equal(shouldVerifySubmit('codex', nudge), false, 'Codex/Kimi stay off the forever-Enter path');
  assert.equal(shouldVerifySubmit('kimi', nudge), false);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  // t-2159 F1c: inboxKey (the repeat-COUNT signal, observability) is now tracked for every
  // provider, Claude included; backoffOnRepeat -- not inboxKey -- is what is still gated to
  // non-Claude, so only it escalates the actual cooldown. Claude's pacing is unchanged.
  assert.match(src, /backoffOnRepeat: inferAgentProvider\(undefined, a\?\.provider\) !== 'claude',/, 'no back-off (backoffOnRepeat) for Claude workers');
  assert.match(src, /\.\.\.\(provider !== 'claude' && marker \? \{ marker \} : \{\}\)/, 'main: marker only off-Claude');
  assert.match(src, /\(provider === 'codex' \|\| provider === 'kimi'\)\s*\n\s*\? \(\) => workerWake\.lastPromptSubmit/, 'main: evidence only for codex/kimi');
  assert.match(src, /function engineHoldsNudge\(agentId: string, provider: AgentProvider \| undefined, now: number\): boolean \{\n\s*if \(provider !== 'codex' && provider !== 'kimi'\) return false;/, 'engine gate never touches Claude');
  const r = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  assert.match(r, /const draftMarker = inferAgentProvider\(target\.command, target\.provider\) !== 'claude' \? nudgeMarker\(typed\) : undefined;/);
});

test("Jim's P2-a/P3: non-string codex_error_info, same-day reset form", () => {
  const { lastCodexTurn, parseResetAt } = loadTs('src/main/engineTurns.ts');
  const odd = JSON.stringify({ timestamp: '2026-10-04T05:00:00.000Z', type: 'event_msg', payload: { type: 'task_complete', error: { message: "You've hit your usage limit.", codex_error_info: { usage_limit_exceeded: { resets_in: 3600 } } } } });
  const t = lastCodexTurn([codexOk, odd]);
  assert.equal(t.ok, false, 'the newest record wins; it is not skipped as torn');
  assert.equal(t.cls, 'quota');
  const base = new Date(2026, 9, 4, 18, 0).getTime();
  assert.equal(parseResetAt('try again at 7:43 PM.', base), new Date(2026, 9, 4, 19, 43).getTime());
  assert.equal(parseResetAt('try again at 5:10 PM.', base), new Date(2026, 9, 5, 17, 10).getTime(), 'already past today: tomorrow');
  assert.equal(parseResetAt('try again at 7:43 PM.'), undefined, 'no base, no guess');
});

test("Jim's P2-b: the engine hold uses its own question-less card, never the pausing wedge ask", () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const body = src.slice(src.indexOf('function engineHoldsNudge('), src.indexOf('function engineHoldsNudge(') + 1500);
  assert.ok(!body.includes('askAboutTerminalWedge'), 'no wedge ask from the engine gate');
  const card = src.slice(src.indexOf('function noteEngineCard('), src.indexOf('function engineHoldsNudge('));
  assert.ok(!card.includes('humanQA'), 'no question: dismissing it cannot pause delivery');
  assert.match(card, /hive\.patchTask\(id, \{ status: 'done' \}\)/, 'closed by the next successful turn');
});
