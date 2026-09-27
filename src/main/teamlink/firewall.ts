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

export type FirewallStatus = 'ok' | 'missing' | 'unknown';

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
export function ruleCommands(program: string | null, port: number): string[][] {
  const base = ['advfirewall', 'firewall'];
  const add = (protocol: 'UDP' | 'TCP'): string[] => [...base, 'add', 'rule', `name=${FIREWALL_RULE_NAME}`, 'dir=in', 'action=allow',
    ...(program ? [`program=${program}`] : []), `protocol=${protocol}`, `localport=${port}`, 'profile=private,domain'];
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

/** Arguments arrive already quoted for Windows (see cmdArg); the runner must not quote them again. */
export type RunProcess = (file: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;

/** Asks netsh; any failure to even run it is `unknown`, which the UI treats as "say nothing". */
export async function checkFirewall(run: RunProcess, port: number): Promise<FirewallStatus> {
  try {
    const { code, stdout } = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', cmdArg(`name=${FIREWALL_RULE_NAME}`)]);
    return firewallStatusFrom(parseNetshShowRule(code, stdout, port));
  } catch { return 'unknown'; }
}

export type RepairOutcome = 'ok' | 'declined' | 'failed';

/** Runs the one elevated repair, then re-measures: the exit code alone is not taken as proof. */
export async function repairFirewall(run: RunProcess, program: string | null, port: number): Promise<RepairOutcome> {
  let code: number | null;
  try {
    ({ code } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-EncodedCommand', encodePowerShell(elevatedRepairScript(program, port))]));
  } catch { return 'failed'; }
  if (code === 1223) return 'declined';
  return (await checkFirewall(run, port)) === 'ok' ? 'ok' : 'failed';
}
