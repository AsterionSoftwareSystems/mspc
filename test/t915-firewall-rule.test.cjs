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
  assert.equal(fw.firewallStatusFrom(fw.parseNetshShowRule(0, show(block(EN, 'UDP', 53318)), 53318)), 'partial');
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
const decode = (args) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
const probeJson = (profiles, rules) => JSON.stringify({ profiles, rules });
const PRIVATE_LAN = [{ alias: 'Ethernet', category: 'Private' }];
const OURS = show(block(EN, 'UDP', 53318), block(EN, 'TCP', 53318));
const NOTHING = '\r\nNo rules match the specified criteria.\r\n';
/** netsh answers `netsh`; PowerShell answers the probe; `elevated` answers any elevated script. */
const windows = ({ netsh = [1, NOTHING], probe = [0, probeJson(PRIVATE_LAN, [])], elevated = [0, ''] } = {}) =>
  fakeRun((file, args) => {
    if (file === 'netsh') return { code: netsh[0], stdout: netsh[1] };
    const script = decode(args);
    if (script.includes('-Verb RunAs')) return { code: elevated[0], stdout: elevated[1] };
    return { code: probe[0], stdout: probe[1] };
  });

test('sin regla -> pide: nothing found, the sidebar shows the reason and the button', async () => {
  const { run, calls } = windows();
  const ev = await fw.checkFirewall(run, 53318, 'C:\\p\\app.exe', ['Ethernet']);
  assert.deepEqual(ev, { status: 'missing', publicNetworks: [], probed: true });
  assert.deepEqual(calls[0], ['netsh', ['advfirewall', 'firewall', 'show', 'rule', `name="${fw.FIREWALL_RULE_NAME}"`]],
    'our rule is read with netsh, name quoted the way netsh documents it');
  assert.ok(!decode(calls[1][1]).includes('RunAs'), 'the check never elevates');
  assert.deepEqual(firewallNotice({ ...ev, port: 53318 }), { rule: 'missing', attempt: null, publicNetworks: [], port: 53318 });
});

test('rule present, or netsh AND PowerShell both unavailable, or not on Windows -> the sidebar says nothing', async () => {
  const ok = windows({ netsh: [0, OURS] });
  const ev = await fw.checkFirewall(ok.run, 53318, 'C:\\p\\app.exe', ['Ethernet']);
  assert.equal(ev.status, 'ok');
  assert.equal(firewallNotice({ ...ev, port: 53318 }), null);
  const broken = fakeRun(() => { throw new Error('spawn ENOENT'); });
  const unknown = await fw.checkFirewall(broken.run, 53318, 'C:\\p\\app.exe', []);
  assert.deepEqual(unknown, { status: 'unknown', publicNetworks: [], probed: false });
  assert.equal(firewallNotice({ ...unknown, port: 53318 }), null);
  // A PowerShell that RAN and failed (non-zero exit, e.g. a cmdlet missing on a trimmed Windows) is
  // also no answer: reading it as "no profiles, no rules" would claim `missing` from nothing.
  const psFailed = fakeRun((file) => { if (file === 'netsh') throw new Error('spawn ENOENT'); return { code: 1, stdout: '{"profiles":[],"rules":[]}' }; });
  assert.equal((await fw.checkFirewall(psFailed.run, 53318, 'C:\\p\\app.exe', [])).status, 'unknown');
  assert.equal(firewallNotice(undefined), null);
});

test('an Allow rule Windows\' own prompt made for this exe (Private or Any) counts as ours; a Public-only one does not', () => {
  const none = { udp: false, tcp: false };
  assert.equal(fw.evaluateFirewall(none, { profiles: [], rules: [{ action: 'Allow', profile: 'Private', protocol: 'Any', localPort: 'Any' }] }, [], 53318).status, 'ok');
  assert.equal(fw.evaluateFirewall(none, { profiles: [], rules: [{ action: 'Allow', profile: 'Domain, Private', protocol: 'Any', localPort: 'Any' }] }, [], 53318).status, 'ok');
  assert.equal(fw.evaluateFirewall(none, { profiles: [], rules: [{ action: 'Allow', profile: 'Any', protocol: 'Any', localPort: 'Any' }] }, [], 53318).status, 'ok');
  assert.equal(fw.evaluateFirewall(none, { profiles: [], rules: [{ action: 'Allow', profile: 'Public', protocol: 'Any', localPort: 'Any' }] }, [], 53318).status, 'missing');
});

test('a Block rule on this exe wins over our rule, exactly as it does in Windows', () => {
  const ev = fw.evaluateFirewall({ udp: true, tcp: true }, { profiles: [], rules: [{ action: 'Allow', profile: 'Any', protocol: 'Any', localPort: 'Any' }, { action: 'Block', profile: 'Private', protocol: 'Any', localPort: 'Any' }] }, [], 53318);
  assert.equal(ev.status, 'blocked');
  assert.equal(firewallNotice({ ...ev, port: 1 }).rule, 'blocked');
});

test('a Public network Teams announces on is reported even when the rule is fine; unrelated Public adapters are not', async () => {
  const { run } = windows({ netsh: [0, OURS], probe: [0, probeJson(
    [{ alias: 'Wi-Fi', category: 'Public' }, { alias: 'VPN', category: 'Public' }, { alias: 'Ethernet', category: 'DomainAuthenticated' }], [])] });
  const ev = await fw.checkFirewall(run, 53318, 'C:\\p\\app.exe', ['Wi-Fi', 'Ethernet']);
  assert.deepEqual(ev, { status: 'ok', publicNetworks: ['Wi-Fi'], probed: true });
  assert.deepEqual(firewallNotice({ ...ev, port: 53318 }), { rule: null, attempt: null, publicNetworks: ['Wi-Fi'], port: 53318 });
});

// ---- Pam's three (partial first pass, 21:11Z) --------------------------------------------------

const rule = (action, profile, protocol, localPort) => ({ action, profile, protocol, localPort });

test('Pam 1: a native Allow counts per protocol and port — UDP-only, or the wrong port, is not coverage', () => {
  const none = { udp: false, tcp: false };
  const ev = (rules) => fw.evaluateFirewall(none, { profiles: [], rules }, [], 53318).status;
  assert.equal(ev([rule('Allow', 'Private', 'UDP', 'Any')]), 'partial', 'UDP alone');
  assert.equal(ev([rule('Allow', 'Private', 'UDP', 'Any'), rule('Allow', 'Private', 'TCP', '80')]), 'partial', 'TCP on another port');
  assert.equal(ev([rule('Allow', 'Private', 'TCP', '80')]), 'missing', 'nothing on Teams\' port');
  assert.deepEqual(firewallNotice({ status: 'partial', publicNetworks: [], port: 53318 }).rule, 'partial', 'partial gets the repair button');
  assert.equal(ev([rule('Allow', 'Private', 'UDP', 'Any'), rule('Allow', 'Private', 'TCP', 'Any')]), 'ok', 'what the Windows prompt creates');
  assert.equal(ev([rule('Allow', 'Private', '17', '53318'), rule('Allow', 'Private', '6', '53000-54000')]), 'ok', 'protocols by number');
  // Mixed: our rule has UDP only, the prompt's rule has TCP — together that IS coverage.
  assert.equal(fw.evaluateFirewall({ udp: true, tcp: false }, { profiles: [], rules: [rule('Allow', 'Private', 'TCP', 'Any')] }, [], 53318).status, 'ok');
});

test('Pam 2: a Public-only Block does not block Teams on Private; an off-port Block is not Teams\' problem', () => {
  const ev = (rules) => fw.evaluateFirewall({ udp: true, tcp: true }, { profiles: [], rules }, [], 53318).status;
  assert.equal(ev([rule('Block', 'Public', 'Any', 'Any')]), 'ok');
  assert.equal(ev([rule('Block', 'Domain, Private', 'UDP', 'Any')]), 'blocked');
  assert.equal(ev([rule('Block', 'Any', 'TCP', '80')]), 'ok', 'a block on a port Teams does not use is not Teams\' problem');
  assert.equal(ev([rule('Block', 'Any', 'TCP', '53318')]), 'blocked');
});

test('Pam 3 / god: "mark private" is `unverified`, not ok, when the re-measure could not see the networks at all', async () => {
  const { run } = fakeRun((file, args) => {
    if (file === 'netsh') throw new Error('spawn ENOENT');
    if (decode(args).includes('-Verb RunAs')) return { code: 1, stdout: '' };
    throw new Error('spawn ENOENT');
  });
  const res = await fw.setNetworkPrivate(run, 'Wi-Fi', 53318, null, ['Wi-Fi']);
  assert.equal(res.outcome, 'unverified');
  assert.equal(res.after.probed, false);
});

test('probe JSON: PowerShell 5.1 unwraps one-element arrays; anything off-shape is no probe at all', () => {
  assert.deepEqual(fw.parseProbe('{"profiles":{"alias":"Wi-Fi","category":"Public"},"rules":null}'),
    { profiles: [{ alias: 'Wi-Fi', category: 'Public' }], rules: [] });
  assert.equal(fw.parseProbe(''), null);
  assert.equal(fw.parseProbe('{"profiles":[{"alias":1,"category":"Public"}],"rules":[]}'), null);
  assert.equal(fw.parseProbe('{"profiles":[],"rules":[{"action":"Block","profile":"Any","protocol":"UDP"}]}'), null);
});

test('the probe script names this exe once, quoted for PowerShell, and reads only enum NAMES', () => {
  const script = fw.probeScript("C:\\O'Brien\\app.exe");
  assert.ok(script.includes("-Program 'C:\\O''Brien\\app.exe'"));
  assert.ok(script.includes('[string]$_.NetworkCategory') && script.includes("[string]$_.Direction -eq 'Inbound'"));
  assert.ok(script.includes('Get-NetFirewallPortFilter') && script.includes('protocol = [string]$pf.Protocol'), 'per-rule protocol and port are read');
  assert.ok(!fw.probeScript(null).includes('Get-NetFirewallApplicationFilter'), 'no exe (portable) -> no per-exe rules');
});

test('after a declined or failed attempt the buttons stay on offer, with the reason; while running they are disabled', () => {
  assert.equal(firewallNotice({ status: 'missing', publicNetworks: [], port: 1, repair: 'declined' }).attempt, 'declined');
  assert.equal(firewallNotice({ status: 'blocked', publicNetworks: [], port: 1, repair: 'failed' }).attempt, 'failed');
  assert.equal(firewallNotice({ status: 'ok', publicNetworks: [], port: 1, repair: 'running' }).attempt, 'running');
});

// ---- repair -----------------------------------------------------------------------------------

test('repair is ONE elevation running delete + UDP + TCP, and success is re-measured, not assumed', async () => {
  let repaired = false;
  const { run, calls } = fakeRun((file, args) => {
    if (file === 'netsh') return { code: repaired ? 0 : 1, stdout: repaired ? OURS : NOTHING };
    if (decode(args).includes('-Verb RunAs')) { repaired = true; return { code: 0, stdout: '' }; }
    return { code: 0, stdout: probeJson(PRIVATE_LAN, []) };
  });
  const program = 'C:\\Users\\a b\\AppData\\Local\\Programs\\Michael Scott Paper Company\\Michael Scott Paper Company.exe';
  const res = await fw.repairFirewall(run, program, 53318, ['Ethernet']);
  assert.equal(res.outcome, 'ok');
  assert.equal(res.after.status, 'ok');
  const elevated = calls.filter(([f, a]) => f !== 'netsh' && decode(a).includes('-Verb RunAs'));
  assert.equal(elevated.length, 1, 'a single UAC prompt');
  const script = decode(elevated[0][1]);
  assert.equal(script.match(/Start-Process/g).length, 1);
  assert.ok(script.includes('-Wait'));
  assert.ok(script.includes(`name="${fw.FIREWALL_RULE_NAME}"`));
  assert.ok(script.includes(`program="${program}"`), 'a path with spaces reaches netsh quoted');
  assert.match(script, /delete rule name="[^"]+" >nul 2>&1 & netsh [^&]*protocol=UDP[^&]* && netsh [^&]*protocol=TCP/);
  assert.ok(!script.includes('name=all'), 'only our own rule is ever deleted');
});

test('god: the app deletes ONLY its own rule, by name — never by exe, by port, or name=all, whatever the status', () => {
  for (const program of ['C:\\p\\app.exe', null]) {
    const cmds = fw.ruleCommands(program, 53318);
    const deletes = cmds.filter((c) => c.includes('delete'));
    assert.deepEqual(deletes, [['advfirewall', 'firewall', 'delete', 'rule', `name=${fw.FIREWALL_RULE_NAME}`]]);
    assert.ok(!fw.elevatedRepairScript(program, 53318).includes('name=all'));
  }
  const src = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/firewall.ts'), 'utf8');
  assert.equal(src.match(/'delete'/g).length, 1, 'firewall.ts builds exactly one delete command: ours, by name');
  assert.ok(!/name=all/.test(src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), 'no name=all anywhere in code');
});

test('blocked -> reported with the way out, and no repair button (our allow under a block changes nothing)', () => {
  assert.deepEqual(firewallNotice({ status: 'blocked', publicNetworks: [], port: 53318 }),
    { rule: 'blocked', attempt: null, publicNetworks: [], port: 53318 });
  const tsx = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  assert.ok(tsx.includes("(firewall.rule === 'missing' || firewall.rule === 'partial') && ("), 'the fix button renders for missing/partial only');
  assert.ok(tsx.includes("t('teams.firewall.blockedHowTo')"));
});

test('declined UAC -> declined with no re-measure; exit 0 but still not ok -> failed', async () => {
  const declined = windows({ elevated: [1223, ''] });
  const d = await fw.repairFirewall(declined.run, null, 53318);
  assert.deepEqual(d, { outcome: 'declined', after: null });
  assert.equal(declined.calls.length, 1);
  const lied = windows({ elevated: [0, ''] });
  assert.equal((await fw.repairFirewall(lied.run, null, 53318)).outcome, 'failed');
  // god: exit 0 and then NOTHING could be measured -> `unverified`, never `ok`, never a guessed `failed`.
  const blind = fakeRun((file, args) => {
    if (file !== 'netsh' && decode(args).includes('-Verb RunAs')) return { code: 0, stdout: '' };
    throw new Error('spawn ENOENT');
  });
  assert.equal((await fw.repairFirewall(blind.run, null, 53318)).outcome, 'unverified');
  assert.equal(firewallNotice({ status: 'unknown', publicNetworks: [], port: 1, repair: 'unverified' }).attempt, 'unverified',
    'the honest answer stays on screen even though the status is unknown');
});

test('mark private: one elevation, alias quoted inside the nested encoded script, success re-measured', async () => {
  let privateNow = false;
  const { run, calls } = fakeRun((file, args) => {
    if (file === 'netsh') return { code: 0, stdout: OURS };
    if (decode(args).includes('-Verb RunAs')) { privateNow = true; return { code: 0, stdout: '' }; }
    return { code: 0, stdout: probeJson([{ alias: "Bob's Wi-Fi", category: privateNow ? 'Private' : 'Public' }], []) };
  });
  const res = await fw.setNetworkPrivate(run, "Bob's Wi-Fi", 53318, null, ["Bob's Wi-Fi"]);
  assert.equal(res.outcome, 'ok');
  assert.deepEqual(res.after.publicNetworks, []);
  const outer = decode(calls[0][1]);
  assert.equal(outer.match(/-Verb RunAs/g).length, 1);
  const inner = Buffer.from(outer.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)[1], 'base64').toString('utf16le');
  assert.equal(inner, "Set-NetConnectionProfile -InterfaceAlias 'Bob''s Wi-Fi' -NetworkCategory Private");
  const still = windows({ netsh: [0, OURS], probe: [0, probeJson([{ alias: 'Wi-Fi', category: 'Public' }], [])] });
  assert.equal((await fw.setNetworkPrivate(still.run, 'Wi-Fi', 53318, null, ['Wi-Fi'])).outcome, 'failed');
});

test('portable build and unquotable paths get a port-only rule instead of a program path that will not match', () => {
  assert.equal(fw.ruleProgramFor('C:\\Temp\\x\\app.exe', { PORTABLE_EXECUTABLE_FILE: 'D:\\MSPC-portable.exe' }), null);
  assert.equal(fw.ruleProgramFor('C:\\100%\\app.exe', {}), null);
  // Jim M6: a `"` would close cmd.exe's quoting mid-path; Windows paths cannot hold one, but the guard is the contract.
  assert.equal(fw.ruleProgramFor('C:\\a"b\\app.exe', {}), null);
  assert.equal(fw.ruleProgramFor('C:\\ok\\app.exe', {}), 'C:\\ok\\app.exe');
  assert.ok(!fw.elevatedRepairScript(null, 53318).includes('program='));
});

test('a single quote in the program path cannot break out of the PowerShell string', () => {
  const script = fw.elevatedRepairScript("C:\\O'Brien\\app.exe", 53318);
  assert.ok(script.includes("O''Brien"));
});
