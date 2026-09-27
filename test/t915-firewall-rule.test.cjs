'use strict';

/**
 * t-915 (A of t-914): the Windows Defender Firewall rule for LAN Teams.
 *
 * Three pieces that must agree, pinned without building an installer (t-742 style):
 *   - build/installer.nsh adds the rule on install and deletes it on uninstall;
 *   - src/main/teamlink/firewall.ts measures it on every Teams start (netsh exit code + protocol/port
 *     VALUES, never localized labels) and repairs it with ONE elevation;
 *   - the sidebar says so and offers the button (src/renderer/src/teams/firewallNotice.ts).
 * If the rule name drifts between installer and app, the app re-adds rules the uninstaller never
 * removes; if the port drifts from DEFAULT_PORT, the installer opens a port nothing listens on.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const yaml = require('js-yaml');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const NSH = path.join(ROOT, 'build', 'installer.nsh');
const fw = loadTs('src/main/teamlink/firewall.ts');
const { DEFAULT_PORT } = loadTs('src/main/teamlink/discovery.ts');
const { firewallNotice } = loadTs('src/renderer/src/teams/firewallNotice.ts');

const nshCode = () => fs.readFileSync(NSH, 'utf8').split('\n').filter((l) => !/^\s*;/.test(l)).join('\n');
function macroBody(src, name) {
  const m = src.match(new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`));
  assert.ok(m, `installer.nsh defines !macro ${name}`);
  return m[1];
}

// ---- installer --------------------------------------------------------------------------------

test('electron-builder.yml includes build/installer.nsh in the NSIS target', () => {
  const cfg = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
  assert.equal(cfg.nsis.include, 'build/installer.nsh');
  assert.ok(cfg.win.target.some((t) => t.target === 'nsis'), 'the include only matters while nsis is a Windows target');
});

test('installer adds UDP + TCP on DEFAULT_PORT, inbound allow, Private+Domain, scoped to the installed exe, under the app\'s rule name', () => {
  const install = macroBody(nshCode(), 'customInstall');
  const adds = install.split('\n').filter((l) => /advfirewall firewall add rule/.test(l));
  assert.equal(adds.length, 2, 'exactly one add per protocol');
  for (const proto of ['UDP', 'TCP']) {
    const line = adds.find((l) => l.includes(`protocol=${proto} `));
    assert.ok(line, `an add rule for ${proto}`);
    assert.ok(line.includes(`name="${fw.FIREWALL_RULE_NAME}"`), `${proto}: rule name equals FIREWALL_RULE_NAME`);
    assert.ok(line.includes(`localport=${DEFAULT_PORT} `), `${proto}: port equals discovery DEFAULT_PORT`);
    assert.ok(/ dir=in action=allow /.test(line), `${proto}: inbound allow`);
    assert.ok(/ profile=private,domain'/.test(line), `${proto}: Private+Domain only, never Public`);
    assert.ok(line.includes('program="$INSTDIR\\${APP_EXECUTABLE_FILENAME}"'), `${proto}: scoped to the installed exe`);
    assert.ok(line.includes('nsExec::ExecToLog'), `${proto}: nsExec, so a non-elevated install cannot abort on it`);
  }
  const del = install.indexOf('mspcFirewallDelete'), firstAdd = install.indexOf('add rule');
  assert.ok(del >= 0 && del < firstAdd, 'install deletes the old rule before adding, so a reinstall never stacks a second pair');
});

test('uninstaller deletes the rule by the same name', () => {
  const src = nshCode();
  assert.ok(macroBody(src, 'customUnInstall').includes('mspcFirewallDelete'));
  assert.ok(macroBody(src, 'mspcFirewallDelete').includes(`delete rule name="${fw.FIREWALL_RULE_NAME}"`));
});

test('the runtime repair creates the same rule the installer does (name, port, profiles, both protocols)', () => {
  const [del, udp, tcp] = fw.ruleCommands('C:\\x\\app.exe', DEFAULT_PORT);
  assert.deepEqual(del, ['advfirewall', 'firewall', 'delete', 'rule', `name=${fw.FIREWALL_RULE_NAME}`]);
  for (const [cmd, proto] of [[udp, 'UDP'], [tcp, 'TCP']]) {
    assert.ok(cmd.includes(`protocol=${proto}`) && cmd.includes(`localport=${DEFAULT_PORT}`) && cmd.includes('profile=private,domain')
      && cmd.includes('dir=in') && cmd.includes('action=allow') && cmd.includes('program=C:\\x\\app.exe'));
  }
});

// Compiles the include with the makensis electron-builder itself downloaded, when this machine has it
// (a dev box that ran dist:win). Skipped elsewhere: the pins above do not need it.
const NSIS_CACHE = path.join(os.homedir(), '.cache', 'electron-builder', 'nsis-3.0.4.1');
const makensisDir = (() => { try { return fs.readdirSync(NSIS_CACHE).map((d) => path.join(NSIS_CACHE, d)); } catch { return []; } })()
  .find((d) => fs.existsSync(path.join(d, 'linux', 'makensis')));
test('installer.nsh compiles under electron-builder\'s makensis', { skip: !makensisDir || process.platform !== 'linux' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't915-nsis-'));
  try {
    fs.writeFileSync(path.join(tmp, 'stub.nsi'), [
      'Unicode true', '!define APP_EXECUTABLE_FILENAME "Michael Scott Paper Company.exe"', `!include "${NSH}"`,
      `OutFile "${path.join(tmp, 'out.exe')}"`, 'Section', '  !insertmacro customInstall', 'SectionEnd',
      'Section "Uninstall"', '  !insertmacro customUnInstall', 'SectionEnd', ''].join('\n'));
    execFileSync(path.join(makensisDir, 'linux', 'makensis'), ['-V1', path.join(tmp, 'stub.nsi')],
      { env: { ...process.env, NSISDIR: makensisDir }, stdio: 'pipe' });
    assert.ok(fs.statSync(path.join(tmp, 'out.exe')).size > 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---- detection --------------------------------------------------------------------------------

const block = (labels, proto, port) => [
  `${labels.name}:                            ${fw.FIREWALL_RULE_NAME}`,
  '----------------------------------------------------------------------',
  `${labels.enabled}:                              ${labels.yes}`,
  `${labels.profiles}:                             Domain,Private`,
  `${labels.grouping}:`,
  `${labels.protocol}:                             ${proto}`,
  `${labels.localPort}:                            ${port}`,
  `${labels.remotePort}:                           ${labels.any}`,
  `${labels.action}:                               ${labels.allow}`
].join('\r\n');
const EN = { name: 'Rule Name', enabled: 'Enabled', yes: 'Yes', profiles: 'Profiles', grouping: 'Grouping', protocol: 'Protocol',
  localPort: 'LocalPort', remotePort: 'RemotePort', any: 'Any', action: 'Action', allow: 'Allow' };
const ES = { name: 'Nombre de regla', enabled: 'Habilitada', yes: 'Sí', profiles: 'Perfiles', grouping: 'Agrupación', protocol: 'Protocolo',
  localPort: 'PuertoLocal', remotePort: 'PuertoRemoto', any: 'Cualquiera', action: 'Acción', allow: 'Permitir' };
const show = (...blocks) => '\r\n' + blocks.join('\r\n\r\n') + '\r\nOk.\r\n\r\n';

test('both rules present -> ok, in English AND on a Spanish Windows (labels are never read)', () => {
  for (const L of [EN, ES]) {
    assert.deepEqual(fw.parseNetshShowRule(0, show(block(L, 'UDP', 53318), block(L, 'TCP', 53318)), 53318), { udp: true, tcp: true });
  }
});

test('non-zero exit (netsh: "No rules match", in any language) -> nothing, whatever stdout says', () => {
  assert.deepEqual(fw.parseNetshShowRule(1, show(block(EN, 'UDP', 53318), block(EN, 'TCP', 53318)), 53318), { udp: false, tcp: false });
  assert.deepEqual(fw.parseNetshShowRule(null, '', 53318), { udp: false, tcp: false });
});

test('half a rule, a stale port, or a blanket "Any" port is missing, not ok', () => {
  assert.equal(fw.firewallStatusFrom(fw.parseNetshShowRule(0, show(block(EN, 'UDP', 53318)), 53318)), 'missing');
  assert.equal(fw.firewallStatusFrom(fw.parseNetshShowRule(0, show(block(EN, 'UDP', 53318), block(EN, 'TCP', 53318)), 53400)), 'missing');
  assert.equal(fw.firewallStatusFrom(fw.parseNetshShowRule(0, show(block(EN, 'UDP', 'Any'), block(EN, 'TCP', 'Any')), 53318)), 'missing');
  assert.equal(fw.firewallStatusFrom(fw.parseNetshShowRule(0, show(block(EN, 'UDP', '53000-54000'), block(EN, 'TCP', '1,53318')), 53318)), 'ok');
  // Only netsh's own port formats count: a value Number() would still coerce (hex, padded range) is not a port list.
  assert.equal(fw.firewallStatusFrom(fw.parseNetshShowRule(0, show(block(EN, 'UDP', '0xCFE6'), block(EN, 'TCP', '53000 - 54000')), 53222)), 'missing');
});

const fakeRun = (script) => {
  const calls = [];
  const run = async (file, args) => { calls.push([file, args]); return script(file, args, calls.length); };
  return { run, calls };
};

test('sin regla -> pide: netsh finds nothing, the sidebar shows the reason and the button', async () => {
  const { run, calls } = fakeRun(() => ({ code: 1, stdout: '\r\nNo rules match the specified criteria.\r\n' }));
  const status = await fw.checkFirewall(run, 53318);
  assert.equal(status, 'missing');
  assert.deepEqual(calls, [['netsh', ['advfirewall', 'firewall', 'show', 'rule', `name="${fw.FIREWALL_RULE_NAME}"`]]],
    'the check is read-only, one netsh call, name quoted the way netsh documents it');
  assert.deepEqual(firewallNotice({ status, port: 53318 }), { kind: 'missing', port: 53318 });
});

test('rule present, netsh unavailable, or not on Windows -> the sidebar says nothing', async () => {
  const ok = fakeRun(() => ({ code: 0, stdout: show(block(EN, 'UDP', 53318), block(EN, 'TCP', 53318)) }));
  assert.equal(await fw.checkFirewall(ok.run, 53318), 'ok');
  assert.equal(firewallNotice({ status: 'ok', port: 53318 }), null);
  const broken = fakeRun(() => { throw new Error('spawn netsh ENOENT'); });
  assert.equal(await fw.checkFirewall(broken.run, 53318), 'unknown');
  assert.equal(firewallNotice({ status: 'unknown', port: 53318 }), null);
  assert.equal(firewallNotice(undefined), null);
});

test('after a declined or failed repair the button stays on offer, with the reason; while running it is disabled', () => {
  assert.deepEqual(firewallNotice({ status: 'missing', port: 1, repair: 'declined' }), { kind: 'declined', port: 1 });
  assert.deepEqual(firewallNotice({ status: 'missing', port: 1, repair: 'failed' }), { kind: 'failed', port: 1 });
  assert.deepEqual(firewallNotice({ status: 'unknown', port: 1, repair: 'running' }), { kind: 'running', port: 1 });
});

// ---- repair -----------------------------------------------------------------------------------

const decode = (args) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

test('repair is ONE elevation running delete + UDP + TCP, and success is re-measured, not assumed', async () => {
  const { run, calls } = fakeRun((file) => (file === 'powershell.exe' ? { code: 0, stdout: '' }
    : { code: 0, stdout: show(block(EN, 'UDP', 53318), block(EN, 'TCP', 53318)) }));
  const program = 'C:\\Users\\a b\\AppData\\Local\\Programs\\Michael Scott Paper Company\\Michael Scott Paper Company.exe';
  assert.equal(await fw.repairFirewall(run, program, 53318), 'ok');
  assert.equal(calls.length, 2, 'one elevated call, then one read-only check');
  const script = decode(calls[0][1]);
  assert.equal(script.match(/Start-Process/g).length, 1, 'a single UAC prompt');
  assert.ok(script.includes('-Verb RunAs') && script.includes('-Wait'));
  assert.ok(script.includes(`name="${fw.FIREWALL_RULE_NAME}"`));
  assert.ok(script.includes(`program="${program}"`), 'a path with spaces reaches netsh quoted');
  assert.match(script, /delete rule [^&]*>nul 2>&1 & netsh [^&]*protocol=UDP[^&]* && netsh [^&]*protocol=TCP/);
  assert.equal(calls[1][0], 'netsh');
});

test('declined UAC -> declined with no further calls; exit 0 but rule still missing -> failed', async () => {
  const declined = fakeRun(() => ({ code: 1223, stdout: '' }));
  assert.equal(await fw.repairFirewall(declined.run, null, 53318), 'declined');
  assert.equal(declined.calls.length, 1);
  const lied = fakeRun((file) => (file === 'powershell.exe' ? { code: 0, stdout: '' } : { code: 1, stdout: '' }));
  assert.equal(await fw.repairFirewall(lied.run, null, 53318), 'failed');
});

test('portable build and unquotable paths get a port-only rule instead of a program path that will not match', () => {
  assert.equal(fw.ruleProgramFor('C:\\Temp\\x\\app.exe', { PORTABLE_EXECUTABLE_FILE: 'D:\\MSPC-portable.exe' }), null);
  assert.equal(fw.ruleProgramFor('C:\\100%\\app.exe', {}), null);
  assert.equal(fw.ruleProgramFor('C:\\ok\\app.exe', {}), 'C:\\ok\\app.exe');
  assert.ok(!fw.elevatedRepairScript(null, 53318).includes('program='));
});

test('a single quote in the program path cannot break out of the PowerShell string', () => {
  const script = fw.elevatedRepairScript("C:\\O'Brien\\app.exe", 53318);
  assert.ok(script.includes("O''Brien"));
});
