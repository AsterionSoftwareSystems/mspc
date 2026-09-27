/**
 * t-915 (A of t-914) — the Windows Defender Firewall rule Teams needs, the way LocalSend does it:
 * the NSIS installer adds it (build/installer.nsh), and every Teams start on Windows checks that it
 * is still there — which is also the ONLY path for the portable build and for a per-user install,
 * because neither ever ran anything elevated.
 *
 * Why this exists: a fresh Windows puts a new LAN on the Public profile or prompts once per exe; a
 * dismissed prompt leaves the app deaf to UDP announces and to the TCP pairing server, and nothing
 * in the app could tell. Two Windows machines then never see each other while each still sees a
 * Linux peer (Linux does the talking), which is exactly what the human reported.
 *
 * Every DECISION here is a pure, exported function; the two effectful entry points take their
 * process runner as an argument, so the tests drive them with canned netsh output.
 *
 * Detection reads netsh's EXIT CODE plus the rule's protocol and port VALUES. It never reads a
 * label: on a Spanish Windows `Protocol:` is `Protocolo:` and `Yes` is `Sí`, but `UDP`, `TCP` and
 * `53318` are the same in every locale. The cost of that choice: a rule someone DISABLED by hand
 * still reads as present (`Enabled:` is the one field whose value is localized).
 */

/** Must equal the name build/installer.nsh adds and deletes — pinned by test/t915-firewall-rule.test.cjs,
 *  because a rename on one side only would make the app re-add a rule the uninstaller never removes. */
export const FIREWALL_RULE_NAME = 'Michael Scott Paper Company (Teams)';

/** `blocked`: an enabled inbound BLOCK rule names this exe — usually left by dismissing Windows' own
 *  "Allow access" prompt — and a block beats every allow, ours included. */
export type FirewallStatus = 'ok' | 'missing' | 'blocked' | 'unknown';

export interface RuleCoverage { udp: boolean; tcp: boolean }

/** A netsh port value covers `port`: `53318`, `53318,53319`, `53300-53400`. `Any` (any language) does
 *  NOT count — our own rule always names its port, and a blanket rule is not ours to vouch for. */
function portListCovers(value: string, port: number): boolean {
  if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(value)) return false;
  return value.split(',').some((part) => {
    const [lo, hi = lo] = part.split('-').map(Number);
    return port >= lo && port <= hi;
  });
}

/**
 * `netsh advfirewall firewall show rule name="<FIREWALL_RULE_NAME>"` → which protocols the named
 * rules cover on `port`. netsh exits 1 with a (localized) "No rules match" when there is none, so a
 * non-zero exit is "nothing", whatever the text says. Rules are separated by blank lines; within a
 * rule, a line's VALUE is what follows the first colon.
 */
export function parseNetshShowRule(exitCode: number | null, stdout: string, port: number): RuleCoverage {
  const coverage: RuleCoverage = { udp: false, tcp: false };
  if (exitCode !== 0) return coverage;
  for (const block of stdout.split(/\r?\n[ \t]*\r?\n/)) {
    const values = block.split(/\r?\n/)
      .map((line) => { const i = line.indexOf(':'); return i < 0 ? '' : line.slice(i + 1).trim(); })
      .filter(Boolean);
    const proto = values.find((v) => v === 'UDP' || v === 'TCP');
    if (proto && values.some((v) => portListCovers(v, port))) coverage[proto === 'UDP' ? 'udp' : 'tcp'] = true;
  }
  return coverage;
}

export function firewallStatusFrom(coverage: RuleCoverage): FirewallStatus {
  return coverage.udp && coverage.tcp ? 'ok' : 'missing';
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
export function ruleCommands(program: string | null, port: number, clearProgramRules = false): string[][] {
  const base = ['advfirewall', 'firewall'];
  // t-915: a Block rule Windows left for this exe beats our Allow, so re-adding ours alone would
  // "succeed" and change nothing. netsh cannot delete by action, so this clears every INBOUND rule
  // on this exe (the prompt's Allow ones too — ours replaces them). Only with a program path: a
  // port-only (portable) repair has no exe to scope the delete to, and must never delete by port.
  const clear = clearProgramRules && program ? [[...base, 'delete', 'rule', 'name=all', 'dir=in', `program=${program}`]] : [];
  const add = (protocol: 'UDP' | 'TCP'): string[] => [...base, 'add', 'rule', `name=${FIREWALL_RULE_NAME}`, 'dir=in', 'action=allow',
    ...(program ? [`program=${program}`] : []), `protocol=${protocol}`, `localport=${port}`, 'profile=private,domain'];
  return [...clear, [...base, 'delete', 'rule', `name=${FIREWALL_RULE_NAME}`], add('UDP'), add('TCP')];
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
export function elevatedRepairScript(program: string | null, port: number, clearProgramRules = false): string {
  const cmds = ruleCommands(program, port, clearProgramRules).map((args) => ['netsh', ...args.map(cmdArg)].join(' '));
  const [udp, tcp] = cmds.slice(-2);
  const deletes = cmds.slice(0, -2).map((d) => `${d} >nul 2>&1 & `).join('');
  const line = `/d /s /c "${deletes}${udp} && ${tcp}"`;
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
 * The second probe, which netsh cannot answer without reading localized labels. PowerShell's CIM
 * enums print their English NAMES in every locale, so this reads
 *   - every connection profile (interface alias + Public/Private/DomainAuthenticated): a
 *     Private+Domain rule does not apply on a network Windows calls Public, which is the default
 *     for any network it has not been told about;
 *   - every enabled INBOUND rule whose application filter is this exe, with its action, profiles,
 *     protocol and local ports: Windows' own first-listen prompt creates such rules (Allow when
 *     accepted — as good as ours, per protocol — Block when dismissed, which beats ours).
 * Read-only, runs unelevated.
 */
export function probeScript(program: string | null): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$profiles = @(Get-NetConnectionProfile | ForEach-Object { @{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } })",
    '$rules = @()',
    ...(program ? [`$rules = @(Get-NetFirewallApplicationFilter -Program ${psQuote(program)} | Get-NetFirewallRule | Where-Object { [string]$_.Direction -eq 'Inbound' -and [string]$_.Enabled -eq 'True' } | ForEach-Object { $pf = $_ | Get-NetFirewallPortFilter; @{ action = [string]$_.Action; profile = [string]$_.Profile; protocol = [string]$pf.Protocol; localPort = (@($pf.LocalPort) -join ',') } })`] : []),
    '@{ profiles = $profiles; rules = $rules } | ConvertTo-Json -Compress -Depth 4'
  ].join('\n');
}

export interface ProbeResult {
  profiles: Array<{ alias: string; category: string }>;
  rules: Array<{ action: string; profile: string; protocol: string; localPort: string }>;
}

/** ConvertTo-Json output → ProbeResult, or null for anything that is not exactly that shape. A
 *  one-element array may arrive unwrapped (PowerShell 5.1), so both forms are accepted. */
export function parseProbe(stdout: string): ProbeResult | null {
  let raw: unknown;
  try { raw = JSON.parse(stdout.trim()); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const list = (v: unknown): Record<string, unknown>[] | null =>
    v == null ? [] : Array.isArray(v) ? (v.every((x) => x && typeof x === 'object') ? v : null) : typeof v === 'object' ? [v as Record<string, unknown>] : null;
  const o = raw as Record<string, unknown>;
  const profiles = list(o.profiles), rules = list(o.rules);
  if (!profiles || !rules) return null;
  if (!profiles.every((p) => typeof p.alias === 'string' && typeof p.category === 'string')) return null;
  if (!rules.every((r) => ['action', 'profile', 'protocol', 'localPort'].every((k) => typeof r[k] === 'string'))) return null;
  return { profiles: profiles as ProbeResult['profiles'], rules: rules as ProbeResult['rules'] };
}

/** `Any`, or a flags list (`Domain, Private`) naming one of `wanted`. */
const profileIncludes = (profile: string, wanted: string[]): boolean =>
  profile === 'Any' || profile.split(/,\s*/).some((p) => wanted.includes(p));

/** Does this rule's port filter match `proto` on `port`? PowerShell prints the protocol by name
 *  (`TCP`/`UDP`/`Any`), or by number for one it has no name for (6/17). `Any` port is a match
 *  here — unlike netsh's parser above, this is a rule on THIS exe, which is exactly what the
 *  Windows prompt creates. */
function ruleHits(rule: ProbeResult['rules'][number], proto: 'UDP' | 'TCP', port: number): boolean {
  const number = proto === 'UDP' ? '17' : '6';
  const protoOk = rule.protocol === 'Any' || rule.protocol === proto || rule.protocol === number;
  return protoOk && (rule.localPort === 'Any' || portListCovers(rule.localPort, port));
}

export interface FirewallEvaluation {
  status: FirewallStatus;
  publicNetworks: string[];
  /** Whether the PowerShell probe answered. Without it `publicNetworks` is empty for lack of an
   *  answer, not because no network is Public — so nothing may be concluded from it. */
  probed: boolean;
}

/**
 * ONE decision over both probes, per protocol, because that is how Windows matches a packet:
 *   - a Block on this exe wins — but only one that could meet Teams' traffic: a profile other than
 *     Public-only (Public is reported on its own below, and a Public block is what dismissing the
 *     prompt on a Public network leaves) and a protocol/port that is Teams' own;
 *   - otherwise UDP and TCP must each be let in on Private, by our named rule OR by an Allow the
 *     Windows prompt created for this exe — one UDP-only or wrong-port Allow is not coverage.
 * `publicNetworks` is separate on purpose: it is true whatever the rules say, and it is only the
 * networks Teams actually announces on (`lanAliases`) — a Public VPN adapter nobody uses is not the
 * user's problem. With no probe (PowerShell unavailable) the netsh answer stands alone.
 */
export function evaluateFirewall(ours: RuleCoverage | null, probe: ProbeResult | null, lanAliases: string[], port: number): FirewallEvaluation {
  const probed = probe !== null;
  const publicNetworks = (probe?.profiles ?? [])
    .filter((p) => p.category === 'Public' && (lanAliases.length === 0 || lanAliases.includes(p.alias)))
    .map((p) => p.alias);
  const rules = probe?.rules ?? [];
  const blocks = rules.some((r) => r.action === 'Block' && profileIncludes(r.profile, ['Private', 'Domain'])
    && (ruleHits(r, 'UDP', port) || ruleHits(r, 'TCP', port)));
  if (blocks) return { status: 'blocked', publicNetworks, probed };
  if (ours === null && !probed) return { status: 'unknown', publicNetworks, probed };
  const native = (proto: 'UDP' | 'TCP') => rules.some((r) => r.action === 'Allow' && profileIncludes(r.profile, ['Private']) && ruleHits(r, proto, port));
  const coverage = { udp: (ours?.udp ?? false) || native('UDP'), tcp: (ours?.tcp ?? false) || native('TCP') };
  return { status: firewallStatusFrom(coverage), publicNetworks, probed };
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

/** Asks netsh for our rule and PowerShell for profiles + this exe's rules. Either may fail to run;
 *  with neither, the answer is `unknown`, which the UI treats as "say nothing". */
export async function checkFirewall(run: RunProcess, port: number, program: string | null = null, lanAliases: string[] = []): Promise<FirewallEvaluation> {
  let ours: RuleCoverage | null = null;
  try {
    const { code, stdout } = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', cmdArg(`name=${FIREWALL_RULE_NAME}`)]);
    ours = parseNetshShowRule(code, stdout, port);
  } catch { /* netsh unavailable: the probe may still answer */ }
  let probe: ProbeResult | null = null;
  try {
    const { code, stdout } = await run(...powershell(probeScript(program)));
    if (code === 0) probe = parseProbe(stdout);
  } catch { /* PowerShell unavailable: netsh's answer stands alone */ }
  return evaluateFirewall(ours, probe, lanAliases, port);
}

export type RepairOutcome = 'ok' | 'declined' | 'failed';

/** Runs the one elevated repair, then re-measures: the exit code alone is not taken as proof.
 *  `blocked` says whether the last measurement found a Block rule on this exe to clear first. */
export async function repairFirewall(run: RunProcess, program: string | null, port: number,
  opts: { blocked?: boolean; lanAliases?: string[] } = {}): Promise<{ outcome: RepairOutcome; after: FirewallEvaluation | null }> {
  let code: number | null;
  try { ({ code } = await run(...powershell(elevatedRepairScript(program, port, opts.blocked === true)))); }
  catch { return { outcome: 'failed', after: null }; }
  if (code === 1223) return { outcome: 'declined', after: null };
  const after = await checkFirewall(run, port, program, opts.lanAliases ?? []);
  return { outcome: after.status === 'ok' ? 'ok' : 'failed', after };
}

/** "Mark this network as private", elevated once, then re-measured like the rule repair. */
export async function setNetworkPrivate(run: RunProcess, alias: string, port: number, program: string | null,
  lanAliases: string[]): Promise<{ outcome: RepairOutcome; after: FirewallEvaluation | null }> {
  let code: number | null;
  try { ({ code } = await run(...powershell(setPrivateScript(alias)))); }
  catch { return { outcome: 'failed', after: null }; }
  if (code === 1223) return { outcome: 'declined', after: null };
  const after = await checkFirewall(run, port, program, lanAliases);
  // Pam: an unanswered probe also yields an empty list — success needs the probe to have SAID so.
  return { outcome: after.probed && !after.publicNetworks.includes(alias) ? 'ok' : 'failed', after };
}
