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

// t-940 (god's decision 6): `profile=any`, not Private+Domain. Windows puts a new Ethernet or
// Wi-Fi on PUBLIC, so on the operator's own machine the installer's rule did not apply to the only
// network it had — inbound TCP never arrived and pairing could not close. The app diagnosed it and
// asked the person to re-categorise their network by hand, which is not "open it and use it".
// What this widens is one unauthenticated handshake responder on one port; what is behind it
// discloses only what the multicast announce already broadcasts and grants nothing without both
// operators confirming. See `ruleCommands` in src/main/teamlink/firewall.ts for the full reasoning.
test('installer adds UDP + TCP on DEFAULT_PORT, inbound allow, EVERY profile, scoped to the installed exe, under the app\'s rule name', () => {
  const install = macroBody(nshCode(), 'customInstall');
  const adds = install.split('\n').filter((l) => /advfirewall firewall add rule/.test(l));
  assert.equal(adds.length, 2, 'exactly one add per protocol');
  for (const proto of ['UDP', 'TCP']) {
    const line = adds.find((l) => l.includes(`protocol=${proto} `));
    assert.ok(line, `an add rule for ${proto}`);
    assert.ok(line.includes(`name="${fw.FIREWALL_RULE_NAME}"`), `${proto}: rule name equals FIREWALL_RULE_NAME`);
    assert.ok(line.includes(`localport=${DEFAULT_PORT} `), `${proto}: port equals discovery DEFAULT_PORT`);
    assert.ok(/ dir=in action=allow /.test(line), `${proto}: inbound allow`);
    assert.ok(/ profile=any'/.test(line), `${proto}: every profile — a LAN Windows calls Public is still the LAN`);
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

// t-940 (decision 6): both sides now say `profile=any`. The pairing of installer and repair is the
// point of this test — a repair that creates a different rule from the installer's is how a machine
// ends up with two rules and neither of them right.
test('the runtime repair creates the same rule the installer does (name, port, profiles, both protocols)', () => {
  const [del, udp, tcp] = fw.ruleCommands('C:\\x\\app.exe', DEFAULT_PORT);
  assert.deepEqual(del, ['advfirewall', 'firewall', 'delete', 'rule', `name=${fw.FIREWALL_RULE_NAME}`]);
  for (const [cmd, proto] of [[udp, 'UDP'], [tcp, 'TCP']]) {
    assert.ok(cmd.includes(`protocol=${proto}`) && cmd.includes(`localport=${DEFAULT_PORT}`) && cmd.includes('profile=any')
      && cmd.includes('dir=in') && cmd.includes('action=allow') && cmd.includes('program=C:\\x\\app.exe'));
  }
});

// Compiles the include with the makensis electron-builder itself downloaded, when this machine has it
// (a dev box that ran dist:win). Skipped elsewhere: the pins above do not need it.
const NSIS_CACHE = path.join(os.homedir(), '.cache', 'electron-builder', 'nsis-3.0.4.1');
const makensisDir = (() => { try { return fs.readdirSync(NSIS_CACHE).map((d) => path.join(NSIS_CACHE, d)); } catch { return []; } })()
  .find((d) => fs.existsSync(path.join(d, 'linux', 'makensis')));
test('installer.nsh compiles under electron-builder\'s makensis', { skip: !makensisDir || process.platform !== 'linux' }, (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't915-nsis-'));
  try {
    fs.writeFileSync(path.join(tmp, 'stub.nsi'), [
      'Unicode true', '!define APP_EXECUTABLE_FILENAME "Michael Scott Paper Company.exe"', `!include "${NSH}"`,
      `OutFile "${path.join(tmp, 'out.exe')}"`, 'Section', '  !insertmacro customInstall', 'SectionEnd',
      'Section "Uninstall"', '  !insertmacro customUnInstall', 'SectionEnd', ''].join('\n'));
    try {
      execFileSync(path.join(makensisDir, 'linux', 'makensis'), ['-V1', path.join(tmp, 'stub.nsi')],
        { env: { ...process.env, NSISDIR: makensisDir }, stdio: 'pipe' });
    } catch (e) {
      // Ryan's review sandbox cannot EXECUTE the cached compiler (spawnSync EPERM). That is the
      // environment refusing, not the script failing: say so as a skip, visibly. A compile ERROR
      // (non-zero exit, with makensis' message) still fails.
      if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip(`makensis not executable here (${e.code})`); return; }
      throw e;
    }
    assert.ok(fs.statSync(path.join(tmp, 'out.exe')).size > 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---- detection --------------------------------------------------------------------------------
// One structured PowerShell probe (enum names and raw values, never localized text). Fixtures are
// the JSON it prints. Ryan's t-915 findings are reproduced by name below.

const EXE = 'C:\\Users\\a b\\AppData\\Local\\Programs\\Michael Scott Paper Company\\Michael Scott Paper Company.exe';
const R = (over = {}) => ({ direction: 'Inbound', enabled: 'True', action: 'Allow', profile: 'Domain, Private',
  protocol: 'UDP', localPort: '53318', program: EXE, ...over });
const OURS_BOTH = [R({ protocol: 'UDP' }), R({ protocol: 'TCP' })];
const PRIVATE_LAN = [{ alias: 'Ethernet', category: 'Private' }];
const probe = (over = {}) => ({ oursOk: true, appOk: true, profilesOk: true, ours: [], app: [], profiles: PRIVATE_LAN, ...over });
const evalP = (over, port = 53318, lan = ['Ethernet']) => fw.evaluateFirewall(probe(over), EXE, lan, port);

const fakeRun = (script) => {
  const calls = [];
  const run = async (file, args) => { calls.push([file, args]); return script(file, args, calls.length); };
  return { run, calls };
};
const decode = (args) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
const isElevated = (args) => decode(args).includes('-Verb RunAs');
/** PowerShell answers the probe with `probeOut` (a function of how many probes ran so far); `elevated`
 *  answers any elevated script. */
const windows = ({ probeOut = () => [0, JSON.stringify(probe())], elevated = [0, ''] } = {}) => {
  let n = 0;
  return fakeRun((file, args) => {
    if (isElevated(args)) return { code: elevated[0], stdout: elevated[1] };
    const [code, stdout] = probeOut(n++);
    return { code, stdout };
  });
};
const TARGET = { exe: EXE, lanAliases: ['Ethernet'] };

test('both protocols let in by our rule -> ok; the sidebar says nothing', () => {
  const ev = evalP({ ours: OURS_BOTH });
  assert.equal(ev.status, 'ok');
  assert.equal(firewallNotice({ status: ev.status, publicNetworks: ev.publicNetworks, port: 53318 }), null);
});

test('sin regla -> pide: nothing found, the sidebar shows the reason and the button; the check never elevates', async () => {
  const { run, calls } = windows();
  const ev = await fw.checkFirewall(run, 53318, TARGET);
  assert.equal(ev.status, 'missing');
  assert.equal(calls.length, 1, 'one read-only probe');
  assert.ok(!isElevated(calls[0][1]));
  assert.deepEqual(firewallNotice({ status: ev.status, publicNetworks: ev.publicNetworks, port: 53318 }),
    { rule: 'missing', attempt: null, publicNetworks: [], port: 53318 });
});

test('Ryan H2: our named rule counts only when it is inbound, enabled, Allow, on Private, on the LOCAL port, for THIS exe', () => {
  const both = (over) => [R({ protocol: 'UDP', ...over }), R({ protocol: 'TCP', ...over })];
  assert.equal(evalP({ ours: both({ direction: 'Outbound' }) }).status, 'missing', 'outbound');
  assert.equal(evalP({ ours: both({ program: 'C:\\OLD\\app.exe' }) }).status, 'missing', 'another (stale) exe');
  assert.equal(evalP({ ours: both({ localPort: '80' }) }).status, 'missing', 'remote-port-only: local 80');
  assert.equal(evalP({ ours: both({ enabled: 'False' }) }).status, 'missing', 'disabled');
  assert.equal(evalP({ ours: both({ profile: 'Public' }) }).status, 'missing', 'Public-only while the LAN is Private');
  assert.equal(evalP({ ours: both({ action: 'Block' }) }).status, 'missing', 'a Block under our name is not coverage');
  // Positive controls: case-insensitive path, port-only rule (portable), protocol by number, range.
  assert.equal(evalP({ ours: both({ program: EXE.toUpperCase() }) }).status, 'ok');
  assert.equal(evalP({ ours: both({ program: 'Any' }) }).status, 'ok');
  assert.equal(evalP({ ours: [R({ protocol: '17' }), R({ protocol: '6', localPort: '53000-54000' })] }).status, 'ok');
});

test('Ryan M3: a probe that did not run, failed, or could not read a section is unknown — never "missing"', async () => {
  // Including a PowerShell that PRINTED a well-formed answer and then exited 1: the exit code says the
  // run failed, so what it printed is not a measurement.
  const printedThenFailed = () => [1, JSON.stringify(probe({ ours: OURS_BOTH }))];
  for (const out of [() => { throw new Error('killed'); }, () => [null, ''], () => [1, ''], printedThenFailed, () => [0, 'not json'], () => [0, '{}']]) {
    const { run } = fakeRun((file, args) => { const r = out(); return { code: r[0], stdout: r[1] }; });
    const ev = await fw.checkFirewall(run, 53318, TARGET);
    assert.equal(ev.status, 'unknown');
    assert.equal(firewallNotice({ status: ev.status, publicNetworks: ev.publicNetworks, port: 53318 }), null, 'no diagnosis from no measurement');
  }
  assert.equal(evalP({ oursOk: false }).status, 'unknown', 'our rule could not be read');
  assert.equal(evalP({ appOk: false, ours: OURS_BOTH }).status, 'unknown', 'the exe\'s rules (a possible Block) could not be read');
});

test('probe JSON: every flag and field required; a missing list is not an empty one; PS 5.1 lone objects accepted', () => {
  assert.equal(fw.parseProbe('{}'), null);
  assert.equal(fw.parseProbe(JSON.stringify({ ...probe(), profiles: undefined })), null);
  assert.equal(fw.parseProbe(JSON.stringify({ ...probe(), oursOk: 'true' })), null);
  const { program, ...noProgram } = R();
  assert.equal(fw.parseProbe(JSON.stringify(probe({ ours: [noProgram] }))), null);
  assert.deepEqual(fw.parseProbe(JSON.stringify({ ...probe(), ours: R(), profiles: { alias: 'Wi-Fi', category: 'Public' } })).profiles,
    [{ alias: 'Wi-Fi', category: 'Public' }]);
});

test('the probe script reads each section with ErrorAction Stop, flags it separately, and names the exe and rule once, quoted', () => {
  const script = fw.probeScript("C:\\O'Brien\\app.exe");
  assert.ok(script.includes("$_.Program -eq 'C:\\O''Brien\\app.exe'"));
  assert.ok(script.includes(`$_.DisplayName -eq '${fw.FIREWALL_RULE_NAME.replace(/'/g, "''")}'`));
  for (const flag of ['oursOk', 'appOk', 'profilesOk']) assert.ok(script.includes(`$out.${flag} = $true } catch {}`), flag);
  assert.equal((script.match(/-ErrorAction Stop/g) || []).length, 4);
  assert.ok(!/SilentlyContinue/.test(script), 'a swallowed cmdlet error must not look like an empty answer');
  for (const field of ['direction', 'enabled', 'action', 'profile', 'protocol', 'localPort', 'program']) assert.ok(script.includes(`${field} = `), field);
});

test('an Allow the Windows prompt made for this exe counts per protocol and port, like ours', () => {
  const app = (...rules) => evalP({ app: rules });
  assert.equal(app(R({ protocol: 'UDP', localPort: 'Any', profile: 'Private' })).status, 'partial', 'UDP alone');
  assert.equal(app(R({ protocol: 'UDP', localPort: 'Any' }), R({ protocol: 'TCP', localPort: '80' })).status, 'partial', 'TCP on another port');
  assert.equal(app(R({ protocol: 'TCP', localPort: '80' })).status, 'missing');
  assert.equal(app(R({ protocol: 'UDP', localPort: 'Any' }), R({ protocol: 'TCP', localPort: 'Any' })).status, 'ok', 'what the prompt creates');
  assert.equal(app(R({ protocol: 'Any', localPort: 'Any', profile: 'Public' })).status, 'missing', 'Public-only allow');
  // Mixed: our rule has UDP, the prompt's has TCP — together that IS coverage.
  assert.equal(evalP({ ours: [R({ protocol: 'UDP' })], app: [R({ protocol: 'TCP', localPort: 'Any' })] }).status, 'ok');
  assert.equal(firewallNotice({ status: 'partial', publicNetworks: [], port: 53318 }).rule, 'partial', 'partial gets the repair button');
});

test('a live Block on this exe wins over our rule; a Block on another profile, disabled, outbound or off-port does not', () => {
  // t-940 R2 (Ryan): the Block lookup asks the same question the allows do — does this rule apply
  // to the profiles THIS machine's LAN is on. The fixture's LAN is Private, so a Domain-only Block
  // genuinely does not apply to it, and the old expectation of 'blocked' was over-broad: it came
  // from a fixed ['Private', 'Domain'] list that predated the allows learning to ask. The case that
  // matters and is now right in both directions is below (a Public Block on a Public LAN blocks).
  const blockWith = (over) => evalP({ ours: OURS_BOTH, app: [R({ action: 'Block', protocol: 'Any', localPort: 'Any', ...over })] }).status;
  assert.equal(blockWith({}), 'blocked');
  assert.equal(blockWith({ profile: 'Domain' }), 'ok', 'a Domain rule does not reach a Private network');
  assert.equal(blockWith({ profile: 'Public' }), 'ok');
  assert.equal(blockWith({ profile: 'Any' }), 'blocked', 'and Any reaches every network, including this one');
  assert.equal(blockWith({ enabled: 'False' }), 'ok');
  assert.equal(blockWith({ direction: 'Outbound' }), 'ok');
  assert.equal(blockWith({ protocol: 'TCP', localPort: '80' }), 'ok');
  assert.equal(firewallNotice({ status: 'blocked', publicNetworks: [], port: 1 }).rule, 'blocked');
  // The mirror, so the profile is not simply being ignored: on a DOMAIN network, the Domain-only
  // Block is the one that applies and the Private-only one is not.
  const onDomain = (profile) => fw.evaluateFirewall({ oursOk: true, appOk: true, profilesOk: true,
    ours: OURS_BOTH, app: [R({ action: 'Block', protocol: 'Any', localPort: 'Any', profile })],
    profiles: [{ alias: 'Ethernet', category: 'DomainAuthenticated' }] }, EXE, ['Ethernet'], 53318).status;
  assert.equal(onDomain('Domain'), 'blocked');
  assert.equal(onDomain('Private'), 'ok');
});

/**
 * t-940 (decision 6) reversed the polarity of this one, and the old expectation is the bug.
 *
 * It used to assert that a Public LAN is reported "even when the rule is fine" — but the rule was
 * `profile=private,domain`, so on a Public network it was NOT fine, and calling that state `ok`
 * while printing a paragraph about it is the contradiction the operator lived: the app said the
 * firewall was in order and told them to go and change their network. Now the rule covers every
 * profile, the verdict is measured against the profiles the LAN is actually on, and a Public
 * network is named only while the rules do not reach it.
 */
test('a Public LAN is covered by the rule we create, and named only while it is not', () => {
  const PUBLIC_PROFILES = [{ alias: 'Wi-Fi', category: 'Public' }, { alias: 'VPN', category: 'Public' },
    { alias: 'Ethernet', category: 'DomainAuthenticated' }];
  // OURS_BOTH is the old Private+Domain pair: on a Public Wi-Fi it lets nothing in, and now says so.
  const stale = evalP({ ours: OURS_BOTH, profiles: PUBLIC_PROFILES }, 53318, ['Wi-Fi', 'Ethernet']);
  assert.equal(stale.status, 'missing');
  assert.deepEqual(stale.publicNetworks, ['Wi-Fi'], 'and the network it misses is worth naming');
  // The rule this build creates covers it, so there is nothing left to tell anyone.
  const any = OURS_BOTH.map((r) => ({ ...r, profile: 'Any' }));
  const now = evalP({ ours: any, profiles: PUBLIC_PROFILES }, 53318, ['Wi-Fi', 'Ethernet']);
  assert.equal(now.status, 'ok');
  assert.deepEqual(now.publicNetworks, [], 'no Public paragraph, no "mark as private" button');
  assert.deepEqual(firewallNotice({ status: now.status, publicNetworks: now.publicNetworks, port: 53318 }), null,
    'and with nothing to fix the notice is absent entirely');
  const unread = evalP({ ours: any, profilesOk: false, profiles: [{ alias: 'Wi-Fi', category: 'Public' }] }, 53318, ['Wi-Fi']);
  assert.deepEqual([unread.publicNetworks, unread.probed], [[], false]);
});

test('after a declined or failed attempt the buttons stay on offer, with the reason; while running they are disabled', () => {
  assert.equal(firewallNotice({ status: 'missing', publicNetworks: [], port: 1, repair: 'declined' }).attempt, 'declined');
  assert.equal(firewallNotice({ status: 'blocked', publicNetworks: [], port: 1, repair: 'failed' }).attempt, 'failed');
  assert.equal(firewallNotice({ status: 'ok', publicNetworks: [], port: 1, repair: 'running' }).attempt, 'running');
});

// ---- repair -----------------------------------------------------------------------------------

test('repair is ONE elevation running delete + UDP + TCP, and success is re-measured, not assumed', async () => {
  const { run, calls } = windows({ probeOut: () => [0, JSON.stringify(probe({ ours: OURS_BOTH }))] });
  const res = await fw.repairFirewall(run, EXE, 53318, TARGET);
  assert.equal(res.outcome, 'ok');
  const elevated = calls.filter(([, a]) => isElevated(a));
  assert.equal(elevated.length, 1, 'a single UAC prompt');
  const script = decode(elevated[0][1]);
  assert.equal(script.match(/Start-Process/g).length, 1);
  assert.ok(script.includes('-Wait'));
  assert.ok(script.includes(`name="${fw.FIREWALL_RULE_NAME}"`));
  assert.ok(script.includes(`program="${EXE}"`), 'a path with spaces reaches netsh quoted');
  assert.match(script, /delete rule name="[^"]+" >nul 2>&1 & netsh [^&]*protocol=UDP[^&]* && netsh [^&]*protocol=TCP/);
  assert.ok(!script.includes('name=all'), 'only our own rule is ever deleted');
});

test('god: the app deletes ONLY its own rule, by name — never by exe, by port, or name=all', () => {
  for (const program of [EXE, null]) {
    const deletes = fw.ruleCommands(program, 53318).filter((c) => c.includes('delete'));
    assert.deepEqual(deletes, [['advfirewall', 'firewall', 'delete', 'rule', `name=${fw.FIREWALL_RULE_NAME}`]]);
    assert.ok(!fw.elevatedRepairScript(program, 53318).includes('name=all'));
  }
  const src = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/firewall.ts'), 'utf8');
  assert.equal(src.match(/'delete'/g).length, 1, 'firewall.ts builds exactly one delete command: ours, by name');
  assert.ok(!/name=all/.test(src.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')), 'no name=all anywhere in code');
});

test('blocked -> reported, and no repair button (our allow under a block changes nothing)', () => {
  const tsx = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  assert.ok(tsx.includes("(firewall.rule === 'missing' || firewall.rule === 'partial') && ("), 'the fix button renders for missing/partial only');
  // t-940 (decision 5): the wf.msc walkthrough is gone with every other paragraph in this section.
  // The state is still stated — `blockedTitle`, one line — and the button still does not appear,
  // which is the part that mattered: this app does not delete a rule it did not create.
  assert.ok(tsx.includes('teams.firewall.${firewall.rule}Title'), 'the blocked state is still named');
  assert.equal(tsx.includes("t('teams.firewall.blockedHowTo')"), false);
});

test('declined UAC -> declined, no re-measure; ran but still not ok -> failed; ran and nothing measurable -> unverified', async () => {
  const declined = windows({ elevated: [1223, ''] });
  assert.deepEqual(await fw.repairFirewall(declined.run, null, 53318, TARGET), { outcome: 'declined', after: null });
  assert.equal(declined.calls.length, 1);
  assert.equal((await fw.repairFirewall(windows().run, null, 53318, TARGET)).outcome, 'failed');
  const blind = windows({ probeOut: () => [1, ''] });
  assert.equal((await fw.repairFirewall(blind.run, null, 53318, TARGET)).outcome, 'unverified');
  assert.equal(firewallNotice({ status: 'unknown', publicNetworks: [], port: 1, repair: 'unverified' }).attempt, 'unverified',
    'the honest answer stays on screen even though the status is unknown');
});

test('Ryan H4: "mark private" is ok ONLY when the re-measure SEES the network as Private — whatever the exit code', async () => {
  const seen = (category, alias = "Bob's Wi-Fi") => () => [0, JSON.stringify(probe({ profiles: [{ alias, category }] }))];
  const mark = (probeOut, elevated = [0, '']) => fw.setNetworkPrivate(windows({ probeOut, elevated }).run, "Bob's Wi-Fi", 53318,
    { exe: EXE, lanAliases: ["Bob's Wi-Fi"] });
  assert.equal((await mark(seen('Private'))).outcome, 'ok');
  assert.equal((await mark(seen('Private'), [1, ''])).outcome, 'ok', 'exit 1 superseded only by SEEING it Private');
  assert.equal((await mark(seen('Public'))).outcome, 'failed');
  assert.equal((await mark(seen('DomainAuthenticated'))).outcome, 'failed', 'seen, but not as Private: only Private is success');
  assert.equal((await mark(seen('Private', 'Ethernet'), [1, ''])).outcome, 'unverified', 'another interface is no evidence');
  assert.equal((await mark(() => [0, JSON.stringify(probe({ profiles: [] }))], [1, ''])).outcome, 'unverified', 'empty profile list');
  assert.equal((await mark(() => [0, '{}'], [1, ''])).outcome, 'unverified', '{}');
  assert.equal((await mark(() => [0, JSON.stringify(probe({ profilesOk: false }))])).outcome, 'unverified', 'profiles unread');
  const { calls } = windows();
  const w = windows({ probeOut: seen('Private') });
  await fw.setNetworkPrivate(w.run, "Bob's Wi-Fi", 53318, { exe: EXE, lanAliases: [] });
  const outer = decode(w.calls[0][1]);
  assert.equal(outer.match(/-Verb RunAs/g).length, 1);
  const inner = Buffer.from(outer.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)[1], 'base64').toString('utf16le');
  assert.equal(inner, "Set-NetConnectionProfile -InterfaceAlias 'Bob''s Wi-Fi' -NetworkCategory Private");
  assert.equal(calls.length, 0);
});

test('Ryan M5: a result is published only onto the layer, port and operation that started it', () => {
  const at = { generation: 3, port: 53318, op: 7 };
  assert.equal(fw.settlementIsCurrent(at, { ...at }), true);
  assert.equal(fw.settlementIsCurrent(at, { ...at, port: 53400 }), false, 'port changed');
  assert.equal(fw.settlementIsCurrent(at, { ...at, generation: 4 }), false, 'Teams restarted');
  assert.equal(fw.settlementIsCurrent(at, { ...at, op: 8 }), false, 'another action since');
  // Both IPC handlers go through the one guarded runner, and the elevation lock is not the per-layer view.
  const src = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const handler = (name) => src.slice(src.indexOf(`ipcMain.handle('${name}'`), src.indexOf('});', src.indexOf(`ipcMain.handle('${name}'`)));
  for (const name of ['teams:fixFirewall', 'teams:setNetworkPrivate']) {
    assert.ok(handler(name).includes('return runTeamFirewallAction('), `${name} settles through the guard`);
    assert.ok(!handler(name).includes('settleTeamFirewall('), `${name} never settles directly`);
  }
  const runner = src.slice(src.indexOf('async function runTeamFirewallAction('), src.indexOf('} finally { teamFirewallElevating = false; }'));
  assert.ok(runner.includes('if (teamFirewallSettlementIsCurrent(started, teamFirewallStamp())) settleTeamFirewall('));
  assert.ok(runner.includes('if (teamFirewallElevating'), 'one elevation at a time, across restarts');
  // Ryan's residual on 91adefc35: the stale branch re-measures the current layer — and that refresh
  // is async too. gen1/53318 action -> gen2/53400 -> action ends, refresh(53400) starts -> gen3/53500
  // -> the 53400 refresh must be dropped, not published over gen3.
  const refreshAt = { generation: 2, port: 53400, op: 7 };
  assert.equal(fw.layerIsCurrent(refreshAt, { generation: 3, port: 53500, op: 7 }), false, 'second transition');
  assert.equal(fw.layerIsCurrent(refreshAt, { generation: 3, port: 53400, op: 7 }), false, 'restart on the same port');
  assert.equal(fw.layerIsCurrent(refreshAt, { generation: 2, port: 53401, op: 7 }), false);
  assert.equal(fw.layerIsCurrent(refreshAt, { generation: 2, port: 53400, op: 8 }), true, 'a newer action does not void a same-layer refresh');
  assert.ok(runner.includes('void refreshTeamFirewall(refreshing.port, () => teamFirewallLayerIsCurrent(refreshing, teamFirewallStamp()));'),
    'the stale branch\'s refresh is stamped');
  assert.match(src, /async function refreshTeamFirewall\(port: number, isCurrent: \(\) => boolean\): Promise<void>/,
    'no default isCurrent: every caller must say which layer it measures for');
  for (const call of src.match(/refreshTeamFirewall\([^)]*\)/g).filter((c) => !c.includes('port: number'))) {
    assert.ok(call.includes(','), `every call passes a comparator: ${call}`);
  }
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
