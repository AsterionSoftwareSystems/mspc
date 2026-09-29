/**
 * t-915 (A of t-914) — the Windows Defender Firewall rule Teams needs: the NSIS installer adds it
 * (build/installer.nsh), and every Teams start on Windows checks that it is still there — which is
 * also the ONLY path for the portable build and for a per-user install, because neither ever ran
 * anything elevated. (LocalSend was the comparison the human made; per Ryan's t-917 research its
 * installer does NOT add a firewall rule — this is our own addition, not a copy of theirs.)
 *
 * Why this exists: a fresh Windows puts a new LAN on the Public profile or prompts once per exe; a
 * dismissed prompt leaves the app deaf to UDP announces and to the TCP pairing server, and nothing
 * in the app could tell.
 *
 * Every DECISION here is a pure, exported function; the effectful entry points take their process
 * runner as an argument, so the tests drive them with canned probe output.
 *
 * Detection is ONE read-only PowerShell probe whose every field is a CIM enum NAME or a raw value
 * (`Inbound`, `True`, `Allow`, `Domain, Private`, `UDP`, `53318`, a path) — never localized text.
 * Each part reports whether it could be read at all, and a part that could not be read is
 * `unknown`, never "absent" (Ryan, t-915 H2/M3: netsh's labels are localized, so parsing its
 * values without them could not tell inbound from outbound, local from remote port, enabled from
 * disabled, or this exe from another — and a killed query read as "no rule").
 */

/** Must equal the name build/installer.nsh adds and deletes — pinned by test/t915-firewall-rule.test.cjs,
 *  because a rename on one side only would make the app re-add a rule the uninstaller never removes. */
export const FIREWALL_RULE_NAME = 'Michael Scott Paper Company (Teams)';

/** `partial`: UDP or TCP is let in, not both (Teams needs both). `blocked`: an enabled inbound BLOCK
 *  rule names this exe — usually left by dismissing Windows' own "Allow access" prompt — and a block
 *  beats every allow, ours included. It is REPORTED, never deleted: it is not our rule (god, t-915). */
export type FirewallStatus = 'ok' | 'partial' | 'missing' | 'blocked' | 'unknown';

export interface RuleCoverage { udp: boolean; tcp: boolean }

/** A port-filter value covers `port`: `53318`, `53318,53319`, `53300-53400`. `Any` is handled by the
 *  caller; keywords (`RPC`, `PlayToDiscovery`, …) never cover Teams' port. */
function portListCovers(value: string, port: number): boolean {
  if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(value)) return false;
  return value.split(',').some((part) => {
    const [lo, hi = lo] = part.split('-').map(Number);
    return port >= lo && port <= hi;
  });
}

export function firewallStatusFrom(coverage: RuleCoverage): FirewallStatus {
  if (coverage.udp && coverage.tcp) return 'ok';
  return coverage.udp || coverage.tcp ? 'partial' : 'missing';
}

/**
 * Which program the rule is scoped to. The installed exe has a stable path, so it gets a
 * program-scoped rule like the installer's. The portable build runs from a fresh extraction under
 * %TEMP% (electron-builder sets PORTABLE_EXECUTABLE_FILE), so a program path would stop matching on
 * the next launch — that rule is port-only, still limited to Private+Domain. A path with `%` or `"`
 * cannot be passed through cmd.exe intact, so it gets the port-only rule too rather than a broken one.
 */
export function ruleProgramFor(execPath: string, env: Record<string, string | undefined>): string | null {
  if (env.PORTABLE_EXECUTABLE_FILE) return null;
  if (/[%"]/.test(execPath)) return null;
  return execPath;
}

/** The netsh argument lists that (re)create the rule: delete by name first, so a stale port or an old
 *  program path does not linger next to the new rule. Same shape as build/installer.nsh. */
export function ruleCommands(program: string | null, port: number): string[][] {
  const base = ['advfirewall', 'firewall'];
  // god (t-915, on Pam's finding): the ONLY rule this app ever deletes is its own, by name. A Block
  // the person or Windows made for this exe is reported with the way to remove it, not removed.
  // t-940 (god's decision 6): EVERY profile, Public included.
  //
  // The rule was `profile=private,domain`, and Windows puts a brand-new Ethernet or Wi-Fi on
  // PUBLIC by default. So on the operator's own Windows machine the installer's rule did not apply
  // to the only network it was on, inbound TCP never arrived, and the pairing handshake never
  // reached the other side. The app diagnosed it correctly and then asked the person to go and
  // re-categorise their network in Windows Settings — which is precisely the "open it and use it"
  // promise this product is supposed to keep. A LAN app that only works on a network the person has
  // reclassified by hand is a LAN app that does not work.
  //
  // WHAT THIS WIDENS, stated rather than buried: the rule now also admits this exe's ONE port on a
  // network Windows considers untrusted — a cafe, an airport. What is behind that port is the
  // pairing gateway, which discloses the same facts the multicast announce already broadcasts
  // (team_id, pubkey, fingerprint, codename, os, port) and grants nothing without both operators
  // confirming; every envelope past it is signed and checked against a PINNED key. The exposure is
  // one unauthenticated handshake responder, and it is the same one that was already reachable on
  // every Private network. Someone who wants Teams off a given network has the emergency stop and
  // the Teams switch — controls that are on screen, which is more than "change your network type"
  // ever was.
  const add = (protocol: 'UDP' | 'TCP'): string[] => [...base, 'add', 'rule', `name=${FIREWALL_RULE_NAME}`, 'dir=in', 'action=allow',
    ...(program ? [`program=${program}`] : []), `protocol=${protocol}`, `localport=${port}`, 'profile=any'];
  return [[...base, 'delete', 'rule', `name=${FIREWALL_RULE_NAME}`], add('UDP'), add('TCP')];
}

/** cmd.exe/netsh quoting for one netsh argument: `key=value with spaces` → `key="value with spaces"` — the
 *  form netsh's own documentation uses. The runner passes these VERBATIM (windowsVerbatimArguments), so
 *  Node's `"name=a b"` quoting never reaches netsh, which parses its command line itself. */
export function cmdArg(arg: string): string {
  const eq = arg.indexOf('=');
  if (eq < 0 || !/[\s&|<>^()]/.test(arg)) return arg;
  return `${arg.slice(0, eq + 1)}"${arg.slice(eq + 1)}"`;
}

/**
 * ONE elevation for the whole repair: a PowerShell script that starts a single elevated cmd.exe
 * running delete + add UDP + add TCP, waits for it, and exits with its code (1223 when the UAC
 * prompt is declined). Passed as -EncodedCommand, so no layer of quoting sits between this string
 * and PowerShell. No temp .cmd file on purpose: a script in a user-writable directory, run as
 * administrator, is something any process of this user could swap before the prompt is accepted.
 */
export function elevatedRepairScript(program: string | null, port: number): string {
  const [del, udp, tcp] = ruleCommands(program, port).map((args) => ['netsh', ...args.map(cmdArg)].join(' '));
  const line = `/d /s /c "${del} >nul 2>&1 & ${udp} && ${tcp}"`;
  return [
    '$ErrorActionPreference = "Stop"',
    'try {',
    `  $p = Start-Process -FilePath "$env:SystemRoot\\System32\\cmd.exe" -ArgumentList '${line.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
    '  exit $p.ExitCode',
    '} catch { exit 1223 }'
  ].join('\n');
}

/** PowerShell's -EncodedCommand format: base64 of the UTF-16LE script. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/** PowerShell single-quoted literal. */
function psQuote(value: string): string { return `'${value.replace(/'/g, "''")}'`; }

/**
 * The probe. Three sections, each inside its own try/catch with ErrorAction Stop, each reporting
 * whether it was READ (`*Ok`) separately from what it found — so "the query failed" can never be
 * mistaken for "there is nothing":
 *   - `ours`: every rule whose DisplayName is FIREWALL_RULE_NAME (netsh's `name=` is DisplayName);
 *   - `app`: every rule whose application filter is this exe (the Windows prompt's Allow/Block);
 *   - `profiles`: every connection profile (alias + Public/Private/DomainAuthenticated).
 * Rules are described in full — direction, enabled, action, profiles, protocol, LOCAL port,
 * program — and judged in TypeScript (evaluateFirewall), where the tests can reach the judgement.
 * Read-only, runs unelevated.
 */
export function probeScript(exe: string): string {
  const describe = [
    'function Describe($r) {',
    '  $pf = $r | Get-NetFirewallPortFilter; $af = $r | Get-NetFirewallApplicationFilter',
    '  @{ direction = [string]$r.Direction; enabled = [string]$r.Enabled; action = [string]$r.Action; profile = [string]$r.Profile;',
    "     protocol = [string]$pf.Protocol; localPort = (@($pf.LocalPort) -join ','); program = [string]$af.Program }",
    '}'
  ];
  return [
    ...describe,
    '$out = @{ oursOk = $false; appOk = $false; profilesOk = $false; ours = @(); app = @(); profiles = @() }',
    `try { $out.ours = @(Get-NetFirewallRule -ErrorAction Stop | Where-Object { $_.DisplayName -eq ${psQuote(FIREWALL_RULE_NAME)} } | ForEach-Object { Describe $_ }); $out.oursOk = $true } catch {}`,
    `try { $out.app = @(Get-NetFirewallApplicationFilter -ErrorAction Stop | Where-Object { $_.Program -eq ${psQuote(exe)} } | Get-NetFirewallRule -ErrorAction Stop | ForEach-Object { Describe $_ }); $out.appOk = $true } catch {}`,
    "try { $out.profiles = @(Get-NetConnectionProfile -ErrorAction Stop | ForEach-Object { @{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } }); $out.profilesOk = $true } catch {}",
    '$out | ConvertTo-Json -Compress -Depth 4'
  ].join('\n');
}

export interface ProbedRule {
  direction: string; enabled: string; action: string; profile: string; protocol: string; localPort: string; program: string;
}

export interface ProbeResult {
  oursOk: boolean; appOk: boolean; profilesOk: boolean;
  ours: ProbedRule[]; app: ProbedRule[];
  profiles: Array<{ alias: string; category: string }>;
}

const RULE_FIELDS = ['direction', 'enabled', 'action', 'profile', 'protocol', 'localPort', 'program'] as const;

/** ConvertTo-Json output → ProbeResult, or null for anything that is not exactly that shape: every
 *  flag present and boolean, every record carrying every field as a string. A missing list is NOT
 *  read as empty (Ryan H4: `{}` used to parse as "no networks, no rules"). A one-element array may
 *  arrive unwrapped (PowerShell 5.1), so a lone object is accepted as a list of one. */
export function parseProbe(stdout: string): ProbeResult | null {
  let raw: unknown;
  try { raw = JSON.parse(stdout.trim()); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!['oursOk', 'appOk', 'profilesOk'].every((k) => typeof o[k] === 'boolean')) return null;
  const list = (v: unknown): Record<string, unknown>[] | null =>
    Array.isArray(v) ? (v.every((x) => x && typeof x === 'object' && !Array.isArray(x)) ? v : null)
      : v && typeof v === 'object' ? [v as Record<string, unknown>] : null;
  const ours = list(o.ours), app = list(o.app), profiles = list(o.profiles);
  if (!ours || !app || !profiles) return null;
  if (![...ours, ...app].every((r) => RULE_FIELDS.every((k) => typeof r[k] === 'string'))) return null;
  if (!profiles.every((p) => typeof p.alias === 'string' && typeof p.category === 'string')) return null;
  return { oursOk: o.oursOk as boolean, appOk: o.appOk as boolean, profilesOk: o.profilesOk as boolean,
    ours: ours as unknown as ProbedRule[], app: app as unknown as ProbedRule[], profiles: profiles as ProbeResult['profiles'] };
}

/** `Any`, or a flags list (`Domain, Private`) naming one of `wanted`. */
const profileIncludes = (profile: string, wanted: string[]): boolean =>
  profile === 'Any' || profile.split(/,\s*/).some((p) => wanted.includes(p));

/** Does this rule's port filter match `proto` on LOCAL `port`? PowerShell prints the protocol by
 *  name (`TCP`/`UDP`/`Any`), or by number for one it has no name for (6/17). */
function ruleHits(rule: ProbedRule, proto: 'UDP' | 'TCP', port: number): boolean {
  const number = proto === 'UDP' ? '17' : '6';
  const protoOk = rule.protocol === 'Any' || rule.protocol === proto || rule.protocol === number;
  return protoOk && (rule.localPort === 'Any' || portListCovers(rule.localPort, port));
}

/** A rule that could meet Teams' inbound traffic at all: inbound, enabled, on a non-Public-only
 *  profile. (Public is reported on its own; a Private+Domain allow is what we create.) */
const live = (r: ProbedRule, profiles: string[]): boolean =>
  r.direction === 'Inbound' && r.enabled === 'True' && profileIncludes(r.profile, profiles);

/**
 * t-940 — the Windows profile names of the networks Teams actually announces on.
 *
 * The verdict used to be measured against the literal `['Private']`, which was true of the rule we
 * created and not of the machine we created it on: a LAN that Windows calls Public was reported as
 * covered by a rule that does not apply to it. Now the question is the right way round — does the
 * allow cover the profiles this machine's LAN interfaces are on — so an old `private,domain` rule
 * on a Public network reads as `missing` and the repair button says something true.
 */
export function lanProfiles(categories: Record<string, string>, lanAliases: readonly string[]): string[] {
  const names = new Set<string>();
  for (const alias of lanAliases) {
    const category = categories[alias];
    if (category === 'Public') names.add('Public');
    else if (category === 'DomainAuthenticated') names.add('Domain');
    else if (category === 'Private') names.add('Private');
  }
  // Nothing readable about the categories: fall back to the profile our own rule has always been
  // measured on, so a machine whose profiles could not be read is judged exactly as before.
  return names.size > 0 ? [...names] : ['Private'];
}

/** Does one rule cover EVERY profile in `needed`? `Any` covers all of them. */
export function coversProfiles(ruleProfile: string, needed: readonly string[]): boolean {
  if (ruleProfile === 'Any') return true;
  const has = new Set(ruleProfile.split(/,\s*/));
  return needed.every((n) => has.has(n));
}

/** Windows paths compare case-insensitively. `Any` = a rule scoped to no program (our port-only
 *  portable rule), which lets this exe in as well. */
const programCovers = (program: string, exe: string): boolean =>
  program === 'Any' || program.toLowerCase() === exe.toLowerCase();

export interface FirewallEvaluation {
  status: FirewallStatus;
  publicNetworks: string[];
  /** Whether the connection profiles were READ. Without that `publicNetworks` is empty for lack of
   *  an answer, not because no network is Public — so nothing may be concluded from it. */
  probed: boolean;
  /** The category of every profile that was read, by alias — what "mark private" checks itself
   *  against: success means SEEING the network as Private, not failing to see it as Public. */
  categories: Record<string, string>;
}

/**
 * ONE decision, per protocol, because that is how Windows matches a packet:
 *   - a live Block on this exe (inbound, enabled, off Public-only, on Teams' protocol/port) wins;
 *   - otherwise UDP and TCP must each be let in on Private by a live Allow on Teams' LOCAL port that
 *     covers this exe: our named rule, or one the Windows prompt created. One of the two is
 *     `partial` — the repair completes it.
 * Any section that could not be READ makes the rule verdict `unknown` rather than inferring from
 * the part that was: a missing answer is not an empty one (Ryan M3).
 * `publicNetworks` is separate on purpose: it is true whatever the rules say, and it is only the
 * networks Teams actually announces on (`lanAliases`) — a Public VPN adapter nobody uses is not the
 * user's problem. An empty alias list means discovery could not identify a LAN interface; it is not
 * a wildcard for every Windows profile, so the honest result is `unknown` with no Public diagnosis.
 */
export function evaluateFirewall(probe: ProbeResult | null, exe: string, lanAliases: string[], port: number): FirewallEvaluation {
  const profilesRead = probe !== null && probe.profilesOk;
  const profiles = profilesRead ? probe.profiles : [];
  const categories = Object.fromEntries(profiles.map((p) => [p.alias, p.category]));
  const publicNetworks = profiles
    .filter((p) => p.category === 'Public' && lanAliases.includes(p.alias))
    .map((p) => p.alias);
  const base = { publicNetworks, probed: profilesRead, categories };
  if (lanAliases.length === 0) return { status: 'unknown', ...base };
  if (!probe || !probe.oursOk || !probe.appOk) return { status: 'unknown', ...base };
  const app = probe.app.filter((r) => programCovers(r.program, exe));
  // t-940 R2 (Ryan): the BLOCK lookup is measured against the profiles this machine's LAN is on,
  // exactly like the allows below. It was still the literal ['Private', 'Domain'] after t-940
  // taught the allows to ask — and the two answers then disagreed on the same network. He
  // reproduced both directions of that: a Public LAN with our new `Any` allow AND an enabled Block
  // on Public read as `ok`, so the notice vanished over traffic that was being dropped; and a
  // Private-only Block on a Public LAN read as `blocked`, which is the mirror lie. `live` asks
  // whether the rule names ANY of these profiles, which is the right question for a block: one of
  // our networks being blocked is a block.
  const needed = lanProfiles(categories, lanAliases);
  if (app.some((r) => r.action === 'Block' && live(r, needed) && (ruleHits(r, 'UDP', port) || ruleHits(r, 'TCP', port)))) {
    return { status: 'blocked', ...base };
  }
  // t-940: measured against the profiles this machine's LAN is on, not against the profile our own
  // rule happens to name. A Private+Domain allow on a Public Ethernet lets nothing in. (`needed`
  // is computed above the Block check, which asks the same question — R2.)
  const allows = [...probe.ours, ...app].filter((r) => r.action === 'Allow'
    && r.direction === 'Inbound' && r.enabled === 'True' && coversProfiles(r.profile, needed)
    && programCovers(r.program, exe));
  const coverage = { udp: allows.some((r) => ruleHits(r, 'UDP', port)), tcp: allows.some((r) => ruleHits(r, 'TCP', port)) };
  const status = firewallStatusFrom(coverage);
  // t-940: a Public LAN is only worth telling anyone about when the rules do NOT reach it. With the
  // profile=any rule in place that is no longer the case, and the notice — four paragraphs and a
  // "mark this network as private" button asking the person to reconfigure Windows — disappears on
  // its own rather than by being suppressed. When the rule IS missing, the fix is the repair
  // button, which now creates a rule that covers Public too.
  return { status, ...base, publicNetworks: status === 'ok' ? [] : publicNetworks };
}

/** The elevated half of "mark this network as private": one Set-NetConnectionProfile, run by an
 *  elevated PowerShell started from an unelevated one. The inner script travels -EncodedCommand too,
 *  so the alias is quoted exactly once, inside PowerShell. */
export function setPrivateScript(alias: string): string {
  const inner = encodePowerShell(`Set-NetConnectionProfile -InterfaceAlias ${psQuote(alias)} -NetworkCategory Private`);
  return [
    '$ErrorActionPreference = "Stop"',
    'try {',
    `  $p = Start-Process -FilePath "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${inner}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
    '  exit $p.ExitCode',
    '} catch { exit 1223 }'
  ].join('\n');
}

/** Arguments arrive already quoted for Windows (see cmdArg); the runner must not quote them again. */
export type RunProcess = (file: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;

const powershell = (script: string): [string, string[]] =>
  ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(script)]];

/** Where to look: `exe` is the running executable (process.execPath) — what a rule must cover to let
 *  THIS process in — and `lanAliases` the interfaces Teams announces on. */
export interface ProbeTarget { exe: string; lanAliases: string[] }

/** Runs the probe. Not running, a non-zero exit, or anything off-shape is `null` → `unknown`. */
export async function checkFirewall(run: RunProcess, port: number, target: ProbeTarget): Promise<FirewallEvaluation> {
  let probe: ProbeResult | null = null;
  try {
    const { code, stdout } = await run(...powershell(probeScript(target.exe)));
    if (code === 0) probe = parseProbe(stdout);
  } catch { /* PowerShell unavailable: nothing was measured */ }
  return evaluateFirewall(probe, target.exe, target.lanAliases, port);
}

/** `unverified`: Windows ran the action but neither probe could answer afterwards, so the app
 *  cannot say whether it worked — reported as that, never as `ok` (god, t-915). */
export type RepairOutcome = 'ok' | 'declined' | 'failed' | 'unverified';

/** Runs the one elevated repair, then re-measures: the exit code alone is not taken as proof. */
export async function repairFirewall(run: RunProcess, program: string | null, port: number,
  target: ProbeTarget): Promise<{ outcome: RepairOutcome; after: FirewallEvaluation | null }> {
  let code: number | null;
  try { ({ code } = await run(...powershell(elevatedRepairScript(program, port)))); }
  catch { return { outcome: 'failed', after: null }; }
  if (code === 1223) return { outcome: 'declined', after: null };
  const after = await checkFirewall(run, port, target);
  if (after.status === 'unknown') return { outcome: 'unverified', after };
  return { outcome: after.status === 'ok' ? 'ok' : 'failed', after };
}

/** "Mark this network as private", elevated once, then re-measured. `ok` ONLY when the re-measure
 *  SEES `alias` as Private — whatever the elevation's exit code, which is superseded by nothing less
 *  (Ryan H4). Seen and still Public (or anything else) is `failed`; not seen at all — probe failed,
 *  or the network is gone — is `unverified`, because nothing was learned about it. */
export async function setNetworkPrivate(run: RunProcess, alias: string, port: number,
  target: ProbeTarget): Promise<{ outcome: RepairOutcome; after: FirewallEvaluation | null }> {
  let code: number | null;
  try { ({ code } = await run(...powershell(setPrivateScript(alias)))); }
  catch { return { outcome: 'failed', after: null }; }
  if (code === 1223) return { outcome: 'declined', after: null };
  const after = await checkFirewall(run, port, target);
  const category = after.probed ? after.categories[alias] : undefined;
  if (category === undefined) return { outcome: 'unverified', after };
  return { outcome: category === 'Private' ? 'ok' : 'failed', after };
}

/** Ryan M5: an elevated action outlives the layer that started it (a Teams restart, a port change).
 *  Its result may be published only onto the SAME layer, port and operation it measured; anything
 *  else is stale and the current layer is re-measured instead. */
export interface SettleStamp { generation: number; port: number; op: number }
export function settlementIsCurrent(started: SettleStamp, now: SettleStamp): boolean {
  return started.generation === now.generation && started.port === now.port && started.op === now.op;
}

/** The same question for a plain re-measure: same layer and port. (`op` does not matter here — a
 *  newer elevated action publishes its own result, and a refresh of the same layer is still true.) */
export function layerIsCurrent(started: SettleStamp, now: SettleStamp): boolean {
  return started.generation === now.generation && started.port === now.port;
}
