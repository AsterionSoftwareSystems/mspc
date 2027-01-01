// t-392b (Angela's t-392a gap #1, SAFETY): kimi 0.43 sends its hook payloads in snake_case (0.41 sent
// camelCase), and KIMI_HOOK_SHIM read only camelCase, so every Kimi event reached the HookServer as
// 'Unknown': no session id, no breaker signal, and NO PreToolUse deny. The shim now reads snake_case
// first and camelCase as the fallback. These tests run the REAL shim text (the exact string
// installKimiHooks writes to kimi-hook.cjs) against a fake HookServer on a unix socket.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

// t-2138: every test below runs runShim(), which listens on a unix-domain-socket-style path --
// win32 has no such transport (listen() there gives EACCES, not "no such mechanism"), so these
// are parked to the Windows-connector-parity card rather than fixed here.
const SKIP_T2138 = process.platform === 'win32' && 't-2138: POSIX-only connector transport (unix socket / login shell)';

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src/main/hive.ts'), 'utf8');
const START = 'const KIMI_HOOK_SHIM = `';
const at = src.indexOf(START);
const end = src.indexOf('\n`;', at);
const body = src.slice(at + START.length, end + 1);
assert.ok(at >= 0 && end > at && !body.includes('${') && !body.includes('`'), 'KIMI_HOOK_SHIM is a plain template literal');
const SHIM = new Function('return `' + body + '`;')(); // the text installKimiHooks writes, escapes resolved

// a unix socket path must stay short (108 bytes), so keep the directory short
const base = os.tmpdir().length < 60 ? os.tmpdir() : '/tmp';
const dir = fs.mkdtempSync(path.join(base, 't392b-'));
const shimFile = path.join(dir, 'kimi-hook.cjs');
fs.writeFileSync(shimFile, SHIM);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Run the real shim once: kimi's payload on stdin, a fake HookServer answering `reply`. */
function runShim(kimiPayload, reply = {}) {
  return new Promise((resolve, reject) => {
    const sock = path.join(dir, `h${Math.random().toString(36).slice(2, 8)}.sock`);
    let got = '';
    const server = net.createServer((c) => {
      c.setEncoding('utf8');
      c.on('data', (d) => {
        got += d;
        if (got.includes('\n')) c.end(JSON.stringify(reply));
      });
    });
    server.listen(sock, () => {
      const child = spawn(process.execPath, [shimFile], {
        env: { ...process.env, AGENT_ID: 'kimi-agent-1', HIVE_SOCK: sock }
      });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', reject);
      child.on('exit', (code) => {
        server.close();
        resolve({ code, stderr, forwarded: got.trim() ? JSON.parse(got.trim()) : null });
      });
      child.stdin.end(JSON.stringify(kimiPayload));
    });
  });
}

const DENY = {
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'paused by the operator' }
};

test('kimi 0.43 snake_case PreToolUse: event, session and tool reach the HookServer, and a deny blocks the tool', { skip: SKIP_T2138 }, async () => {
  // the snake_case shape Angela captured from a live kimi 0.43.0 session (t392a §1.3), for a tool call
  const r = await runShim({
    hook_event_name: 'PreToolUse', session_id: 'session_fccc0000', cwd: '/w/repo', client_type: 'kimi_code_cli',
    tool_name: 'Shell', tool_input: { command: 'rm -rf build' }
  }, DENY);
  assert.equal(r.forwarded.hook_event_name, 'PreToolUse');
  assert.equal(r.forwarded.agent_id, 'kimi-agent-1');
  assert.equal(r.forwarded.session_id, 'session_fccc0000');
  assert.equal(r.forwarded.cwd, '/w/repo');
  assert.equal(r.forwarded.tool_name, 'Shell');
  assert.deepEqual(r.forwarded.tool_input, { command: 'rm -rf build' });
  assert.equal(r.code, 2, 'kimi blocks on exit 2 + stderr');
  assert.equal(r.stderr, 'paused by the operator');
});

test('kimi 0.43 snake_case lifecycle events carry their session id, response and flags', { skip: SKIP_T2138 }, async () => {
  const s = await runShim({ hook_event_name: 'SessionStart', session_id: 'session_abc', client_type: 'kimi_code_cli' });
  assert.equal(s.forwarded.hook_event_name, 'SessionStart');
  assert.equal(s.forwarded.session_id, 'session_abc');
  assert.equal(s.code, 0);
  const stop = await runShim({ hook_event_name: 'Stop', session_id: 'session_abc', stop_hook_active: false });
  assert.equal(stop.forwarded.hook_event_name, 'Stop');
  assert.equal(stop.forwarded.stop_hook_active, false, 'a false flag is carried, not dropped');
  const post = await runShim({ hook_event_name: 'PostToolUse', session_id: 'session_abc', tool_name: 'ReadFile', tool_response: { ok: true } });
  assert.equal(post.forwarded.tool_name, 'ReadFile');
  assert.deepEqual(post.forwarded.tool_response, { ok: true });
});

test('the kimi 0.41 camelCase shape still works (the fallback), deny included', { skip: SKIP_T2138 }, async () => {
  const r = await runShim({ hookEventName: 'PreToolUse', sessionId: 'session_old', toolName: 'Shell', toolInput: { command: 'ls' } }, DENY);
  assert.equal(r.forwarded.hook_event_name, 'PreToolUse');
  assert.equal(r.forwarded.session_id, 'session_old');
  assert.equal(r.forwarded.tool_name, 'Shell');
  assert.deepEqual(r.forwarded.tool_input, { command: 'ls' });
  assert.equal(r.code, 2);
  assert.equal(r.stderr, 'paused by the operator');
  const stop = await runShim({ hookEventName: 'Stop', sessionId: 'session_old', stopHookActive: true });
  assert.equal(stop.forwarded.stop_hook_active, true);
});

test('snake_case wins over camelCase; an empty payload is still Unknown; an allow exits 0 silently', { skip: SKIP_T2138 }, async () => {
  const both = await runShim({ hook_event_name: 'Stop', hookEventName: 'SessionEnd', session_id: 'new', sessionId: 'old' });
  assert.equal(both.forwarded.hook_event_name, 'Stop');
  assert.equal(both.forwarded.session_id, 'new');
  const empty = await runShim({});
  assert.equal(empty.forwarded.hook_event_name, 'Unknown');
  const allow = await runShim({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'ReadFile' }, {});
  assert.equal(allow.code, 0);
  assert.equal(allow.stderr, '');
});
