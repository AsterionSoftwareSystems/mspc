'use strict';

// Pinned-source tests: index.ts's t-2160 wiring transitively imports electron (same module
// as every other index.ts internal), so these check the literal text, the same convention
// t2016/t545/t554/t524/t752 already use for untestable index.ts internals.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const idx = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');

test('t-2160: imports writeScreenCapture and the shared classifier/book', () => {
  assert.match(idx, /import \{ writeScreenCapture \} from '\.\/screenCapture';/);
  assert.match(idx, /import \{ ScreenCaptureBook, screenAvailabilityField \} from '\.\.\/shared\/screenClassify';/);
});

test('t-2160: captureAgentScreen is rate-limited separately for on-demand vs automatic, and reads the live PTY tail only when no rawTail was supplied', () => {
  const at = idx.indexOf('function captureAgentScreen(');
  assert.ok(at > 0, 'captureAgentScreen is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\nfunction ', at + 10));
  assert.match(body, /const onDemand = trigger === 'on-demand';/);
  assert.match(body, /if \(now - last < \(onDemand \? SCREEN_ON_DEMAND_MIN_GAP_MS : SCREEN_AUTO_CAPTURE_MIN_GAP_MS\)\) return;/);
  assert.match(body, /const text = rawTail \?\? \(\(\) => \{ const ptyId = ptyForAgent\(agentId\); return ptyId \? ptyManager\.tail\(ptyId\) : ''; \}\)\(\);/);
  assert.match(body, /const result = writeScreenCapture\(join\(hiveRoot, 'agents', agentId\), trigger, text, now\);/);
  assert.match(body, /hive\.appendLog\(\{ kind: 'screen-capture', agentId, trigger, reason: result\.reason/);
  assert.match(body, /const avail = screenCapture\.record\(agentId, result, now\);/);
});

test("t-2160: god is told once per login-required episode, via hive.send(to:'god')", () => {
  const at = idx.indexOf('function captureAgentScreen(');
  const body = idx.slice(at, idx.indexOf('\nfunction ', at + 10));
  assert.match(body, /if \(avail\?\.reason === 'login-required'\) \{\s*if \(!loginRequiredNotified\.has\(agentId\)\) \{\s*loginRequiredNotified\.add\(agentId\);/);
  assert.match(body, /hive\.send\(\{ to: 'god', act: 'inform', subject: `\$\{name\}'s screen asks to log in`/);
  assert.match(body, /\} else \{\s*loginRequiredNotified\.delete\(agentId\);\s*\}/);
});

test('t-2160: trigger 1 -- runBreakerBeat captures a screen when the breaker blocks work', () => {
  const at = idx.indexOf('function runBreakerBeat(');
  assert.ok(at > 0, 'runBreakerBeat is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\nfunction ', at + 10));
  assert.match(body, /if \(breakerBlocksWork\(d\.state\.level\)\) \{[\s\S]*?captureAgentScreen\(aid, 'breaker'\);/);
});

test('t-2160: trigger 2 -- noteBlockedDelivery captures a screen for a wedged terminal / unsubmitted delivery', () => {
  const at = idx.indexOf('function noteBlockedDelivery(');
  assert.ok(at > 0, 'noteBlockedDelivery is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\nfunction ', at + 10));
  assert.match(body, /if \(isWedged\(st, Date\.now\(\)\)\) \{[\s\S]*?captureAgentScreen\(agentId, 'wedged'\);/);
});

test('t-2160: trigger 3 -- a natural worker exit captures a screen from the already-read exitTail', () => {
  assert.match(idx, /\} else if \(opts\.naturalExit\) \{[\s\S]*?if \(opts\.exitOutput\) captureAgentScreen\(agentId, 'worker-exit', opts\.exitOutput\);[\s\S]*?quitGuard\.onNaturalExit\(agentId, \{/);
});

test('t-2160: teardown forgets the screen-sourced state for this id, next to the existing breaker.forget', () => {
  assert.match(idx, /breaker\.forget\(agentId\); \} catch \{ \/\* best-effort \*\/ \}[\s\S]*?screenCapture\.forget\(agentId\);\s*\n\s*lastAutoCaptureAt\.delete\(agentId\);\s*\n\s*loginRequiredNotified\.delete\(agentId\);/);
});

test('t-2160: on-demand -- screen.request files are polled, deleted, and trigger a capture', () => {
  const at = idx.indexOf('function runScreenRequestBeat(');
  assert.ok(at > 0, 'runScreenRequestBeat is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\n}', at));
  assert.match(body, /const reqPath = join\(hiveRoot, 'agents', id, 'screen\.request'\);/);
  assert.match(body, /if \(!existsSync\(reqPath\)\) continue;/);
  assert.match(body, /unlinkSync\(reqPath\);/);
  assert.match(body, /captureAgentScreen\(id, 'on-demand'\);/);
  assert.match(idx, /screenRequestTimer = setInterval\(\(\) => runNamedBeat\('screenRequest', runScreenRequestBeat\), SCREEN_REQUEST_POLL_MS\);/);
});

test('t-2160b: fleet.json rows and the availability.json planning view both carry the screen-sourced availability', () => {
  assert.match(idx, /\.\.\.screenAvailabilityField\(screenCapture\.availabilityFor\(id, now\)\)/);
  const at = idx.indexOf('function writeAvailabilityPlanningView(');
  assert.ok(at > 0, 'writeAvailabilityPlanningView is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\nfunction ', at + 10));
  assert.match(body, /\.filter\(\(a\) => a\.availability\?\.availableAt !== undefined\)/);
  assert.match(body, /atomicWrite\(join\(hiveRoot, 'availability\.json'\), JSON\.stringify\(\{ ts: now, agents: planned, usageWindows \}/);
  assert.match(idx, /if \(hiveRoot\) writeAvailabilityPlanningView\(hiveRoot, agents, now\);/);
});

test('t-2160a: the wake watchdog\'s notAcceptingWork also gates on the screen-classified block, for every provider', () => {
  const at = idx.indexOf('notAcceptingWork: (() => {');
  assert.ok(at > 0, 'the notAcceptingWork IIFE is gone from src/main/index.ts');
  const body = idx.slice(at, idx.indexOf('\n      })()', at) + 20);
  assert.match(body, /\|\| screenCapture\.isBlocked\(agentId, now\)/);
});
