// Floor backup/restore — stage 1: the ROSTER travels; stage 2: a WHITELIST of
// settings travels too, and an import can REPLACE the floor (always after a
// backup of the current one). t-477; design by Jim, D1–D5 approved by Nicolás.
//
// One auditable JSON file. A user can open it and SEE that no secret is in it
// before mailing it to themselves; that is why it is plain JSON, not a zip.
//
// Security, both ends, by construction:
//  - EXPORT is a whitelist copied field by field — never a spread of a real
//    object, because a spread carries whatever that object carries.
//  - IMPORT is untrusted input: size is capped BEFORE parsing, the schema version
//    is a hard gate, a package with a secret-shaped key or value (or a machine
//    path such as a profile's configDir) is REJECTED WHOLE rather than filtered in
//    silence, every accepted field is checked against its catalog, and the result
//    is a NEW object built from known keys only. Nothing is executed.
//  - An agent id becomes a directory name in the hive (agents/<id>/), so its
//    charset is strict.
//
// Pure: no fs, no Electron, no DOM. The file dialogs live in main/floorBackup.ts.

import { isAgentProvider, isGodEligible, type AgentProvider } from './agentProvider';

export const FLOOR_FORMAT = 'msp-floor';
export const FLOOR_SCHEMA_VERSION = 1;
/** Jim §5.2: a stage-1 package is tens of KB; 5 MB is generous and still bounded. */
export const MAX_FLOOR_BYTES = 5 * 1024 * 1024;
const MAX_AGENTS = 1000;

/** The account as it travels: an id and what the user called it. NEVER the
 *  configDir (machine-specific) or anything from inside it (t-480). */
export interface FloorAccount { id: string; label: string }

/** The per-agent whitelist (Jim §1.1, class P). Anything not named here does not
 *  travel — runtime state, PTY ids, sessionId, worktrees, commands. */
export interface FloorAgent {
  id: string;
  name: string;
  character: string;
  accent: string;
  description: string;
  project?: string;
  goal?: string;
  note?: string;
  provider?: AgentProvider;
  model?: string;
  isGod?: boolean;
  isAssistant?: boolean;
  onHold?: boolean;
  /** The source machine's cwd, INFORMATIVE only: it is re-validated on the
   *  target and never used without that check (Jim §3.3). */
  cwdHint?: string;
  account?: FloorAccount;
}

export interface FloorManifest {
  format: typeof FLOOR_FORMAT;
  schemaVersion: number;
  appVersion: string;
  createdAt: string;
  sourcePlatform: string;
  sections: string[];
  counts: { agents: number; archived: number };
}

export interface FloorPackage {
  manifest: FloorManifest;
  floor: { godId?: string; agents: FloorAgent[]; archived: FloorAgent[] };
  /** Stage 2: whitelisted config.json settings (FLOOR_SETTINGS). Absent = none. */
  settings?: FloorSettings;
}

/** The whitelist, as data, so the test can pin it and nothing can add to it by accident. */
export const FLOOR_AGENT_FIELDS = [
  'id', 'name', 'character', 'accent', 'description', 'project', 'goal', 'note',
  'provider', 'model', 'isGod', 'isAssistant', 'onHold', 'cwdHint', 'account'
] as const;

// ─── settings (stage 2 — Jim §1.3, the PORTABLE column) ───────────────────────

type SettingCheck = (v: unknown) => boolean;
const isBool: SettingCheck = (v) => typeof v === 'boolean';
const num = (min: number, max: number): SettingCheck => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const oneOf = (...xs: readonly string[]): SettingCheck => (v) => typeof v === 'string' && xs.includes(v);
const text = (cap: number): SettingCheck => (v) => typeof v === 'string' && v.length > 0 && v.length <= cap;
const providerModels: SettingCheck = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.entries(v as Record<string, unknown>).every(([k, m]) => isAgentProvider(k) && typeof m === 'string' && m.length > 0 && m.length <= 120);

/** The config.json settings a package may carry, each with the check its value
 *  must pass. NOT here, on purpose — and so REJECTED when a package brings them:
 *  - the six secret families (slackSigningSecret, slackBotToken, groqApiKey,
 *    webhookSecret, webhookTriggers[].secret, orgTrigger.apiKey) and integrations;
 *  - claudeProfiles / defaultClaudeProfileId: a profile is a folder on THIS machine;
 *  - machine paths and ports: harnessHome, recentHives, registeredRepos,
 *    providerBaseUrls, knowledgeGraph, slackPort, webhookPort;
 *  - consent and machine state: onboardingComplete, telemetryEnabled, autoUpdate,
 *    strongKeepalive, the *Seeded flags;
 *  - whatever later ends in a spawn or a dispatch (defaultCommand, missions): the
 *    import never executes anything, and those would, later, unread;
 *  - connection switches (slackEnabled, webhookEnabled, realtimeVoiceEnabled): a
 *    connection needs its secret, and that never travels.
 *  appSkin / appTheme are in config.json since D5, so the look travels too. */
export const FLOOR_SETTINGS: Readonly<Record<string, SettingCheck>> = {
  audience: oneOf('technical', 'non-technical'),
  autoMode: isBool,
  orchestratorMaySpawn: isBool,
  defaultModel: text(120),
  // writeConfig refuses a non-eligible god engine; the package must not carry one.
  godProvider: (v) => isAgentProvider(v) && isGodEligible(v),
  godModel: text(120),
  semanticMemory: isBool,
  embeddingModel: oneOf('minilm', 'embeddinggemma'),
  costCapTokens: num(0, 1e13),
  maxTurns: num(0, 1e6),
  maxConcurrentWorkers: num(0, 1000),
  workerIdleTimeoutMinutes: num(0, 1e6),
  defaultWorkerTokenCap: num(0, 1e13),
  notifications: isBool,
  multiWindow: isBool,
  terminalTheme: oneOf('light', 'dark'),
  tvShowOffices: isBool,
  officeTheme: oneOf('office', 'friends', 'brooklyn99', 'siliconvalley', 'got', 'hogwarts', 'knightrider'),
  providerDefaultModels: providerModels,
  freeflowEnabled: isBool,
  freeflowModel: text(120),
  realtimeIdleDisconnectMs: num(0, 86_400_000),
  reflectEnabled: isBool,
  reflectIntervalMs: num(0, 30 * 86_400_000),
  reflectByteTriggerPct: num(0, 100),
  reflectSectionTrigger: num(0, 1e6),
  reflectRecentKeep: num(0, 1e6),
  reflectMinBytes: num(0, 1e9),
  appSkin: oneOf('office', 'professional'),
  appTheme: oneOf('light', 'dark')
};
export const FLOOR_SETTINGS_FIELDS: readonly string[] = Object.keys(FLOOR_SETTINGS);
export type FloorSettings = Record<string, unknown>;

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Copy the whitelisted settings out of a config-shaped object, key by key. A
 *  value that fails its check stays behind — it is never coerced. */
export function pickFloorSettings(source: Readonly<Record<string, unknown>> | null | undefined): FloorSettings {
  const out: FloorSettings = {};
  if (!source || typeof source !== 'object') return out;
  for (const k of FLOOR_SETTINGS_FIELDS) {
    if (!hasOwn(source, k)) continue;
    const v = source[k];
    if (v === undefined || !FLOOR_SETTINGS[k](v)) continue;
    out[k] = k === 'providerDefaultModels'
      ? Object.fromEntries(Object.entries(v as Record<string, string>).filter(([p]) => isAgentProvider(p)))
      : v;
  }
  return out;
}

/** The config patch a Replace writes: the package's settings, whitelisted again. */
export function floorSettingsPatch(pkg: FloorPackage): FloorSettings {
  return pickFloorSettings(pkg.settings);
}

const CAP = { name: 80, description: 2000, project: 200, goal: 4000, note: 4000, model: 120, cwdHint: 1024, label: 80 };

/** A source agent record, as the renderer store holds it. Read field by field. */
export interface FloorSourceAgent {
  id: string; name: string; character: string; accent: string; description: string;
  project?: string; goal?: string; note?: string; provider?: AgentProvider; model?: string;
  isGod?: boolean; isAssistant?: boolean; onHold?: boolean; cwd?: string; account?: string;
}

function str(v: unknown, cap: number): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v.slice(0, cap) : undefined;
}

function pickAgent(a: FloorSourceAgent, labelOf: (id: string) => string | undefined): FloorAgent {
  const out: FloorAgent = {
    id: String(a.id), name: String(a.name).slice(0, CAP.name),
    character: String(a.character), accent: String(a.accent),
    description: String(a.description ?? '').slice(0, CAP.description)
  };
  const project = str(a.project, CAP.project); if (project) out.project = project;
  const goal = str(a.goal, CAP.goal); if (goal) out.goal = goal;
  const note = str(a.note, CAP.note); if (note) out.note = note;
  if (a.provider && isAgentProvider(a.provider)) out.provider = a.provider;
  const model = str(a.model, CAP.model); if (model) out.model = model;
  if (a.isGod === true) out.isGod = true;
  if (a.isAssistant === true) out.isAssistant = true;
  if (a.onHold === true) out.onHold = true;
  const cwdHint = str(a.cwd, CAP.cwdHint); if (cwdHint) out.cwdHint = cwdHint;
  if (a.account) {
    const label = labelOf(a.account);
    out.account = { id: a.account, label: (label ?? a.account).slice(0, CAP.label) };
  }
  return out;
}

/** Build the package from the roster. `profiles` supplies account LABELS only. */
export function buildFloorPackage(input: {
  agents: FloorSourceAgent[];
  archived: FloorSourceAgent[];
  godId?: string;
  appVersion: string;
  platform: string;
  profiles?: ReadonlyArray<{ id: string; label: string }>;
  now?: Date;
  /** Stage 2: the config to take whitelisted settings from (never copied whole). */
  settings?: Readonly<Record<string, unknown>> | null;
  /** The live skin/theme, which win over config's copy of them. */
  appearance?: { appSkin?: unknown; appTheme?: unknown };
}): FloorPackage {
  const labels = new Map((input.profiles ?? []).map((p) => [p.id, p.label]));
  const labelOf = (id: string): string | undefined => labels.get(id);
  const seen = new Set<string>();
  const agents = input.agents.filter((a) => !seen.has(a.id) && seen.add(a.id)).map((a) => pickAgent(a, labelOf));
  const archived = input.archived.filter((a) => !seen.has(a.id) && seen.add(a.id)).map((a) => pickAgent(a, labelOf));
  const settings = pickFloorSettings(input.settings);
  const look = pickFloorSettings({ appSkin: input.appearance?.appSkin, appTheme: input.appearance?.appTheme });
  if (look.appSkin !== undefined) settings.appSkin = look.appSkin;
  if (look.appTheme !== undefined) settings.appTheme = look.appTheme;
  const hasSettings = Object.keys(settings).length > 0;
  return {
    manifest: {
      format: FLOOR_FORMAT,
      schemaVersion: FLOOR_SCHEMA_VERSION,
      appVersion: input.appVersion,
      createdAt: (input.now ?? new Date()).toISOString(),
      sourcePlatform: input.platform,
      sections: hasSettings ? ['floor', 'settings'] : ['floor'],
      counts: { agents: agents.length, archived: archived.length }
    },
    floor: { ...(input.godId ? { godId: input.godId } : {}), agents, archived },
    ...(hasSettings ? { settings } : {})
  };
}

// ─── import ────────────────────────────────────────────────────────────────

/** Key names that carry secrets (the six config families, Jim §1.3) or machine
 *  identity that must never travel (a profile's dir, a resume key). */
const SECRET_KEY = /(secret|token|api[-_]?key|password|passwd|credential|oauth|bearer|private[-_]?key|signing|cookie|session[-_]?id|^auth|auth$|authorization)/i;
const FORBIDDEN_KEY = /^(configDir|claudeProfiles|defaultClaudeProfileId|CLAUDE_CONFIG_DIR|CODEX_HOME|KIMI_CODE_HOME|secretRef|__proto__|prototype|constructor)$/;
/** Whitelisted settings whose NAME trips SECRET_KEY ("token") but whose value is a
 *  number cap, not a credential. Exact names only; their values are still scanned. */
const NOT_A_SECRET = new Set(['costCapTokens', 'defaultWorkerTokenCap']);
/** Values shaped like a live credential, whatever key they hide under. */
const SECRET_VALUE = /(sk-(ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

/** Every path at which the parsed value holds a secret-shaped key or value, or a
 *  forbidden key. Empty = clean. Walks arrays and objects to any depth. */
export function findSecretShapes(v: unknown, at = '$'): string[] {
  const hits: string[] = [];
  if (typeof v === 'string') { if (SECRET_VALUE.test(v)) hits.push(`${at} (a credential-shaped value)`); return hits; }
  if (Array.isArray(v)) { v.forEach((x, i) => hits.push(...findSecretShapes(x, `${at}[${i}]`))); return hits; }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) {
      if ((SECRET_KEY.test(k) && !NOT_A_SECRET.has(k)) || FORBIDDEN_KEY.test(k)) hits.push(`${at}.${k}`);
      hits.push(...findSecretShapes((v as Record<string, unknown>)[k], `${at}.${k}`));
    }
  }
  return hits;
}

export const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface FloorCatalogs {
  characters: ReadonlySet<string>;
  accents: ReadonlySet<string>;
}

export type FloorParse =
  | { ok: true; pkg: FloorPackage }
  | { ok: false; error: string };

function agentFrom(raw: unknown, i: number, cats: FloorCatalogs): FloorAgent | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `agent #${i + 1} is not an object`;
  const r = raw as Record<string, unknown>;
  const where = `agent #${i + 1}`;
  if (typeof r.id !== 'string' || !AGENT_ID_RE.test(r.id) || r.id.includes('..')) return `${where}: its id is not a safe folder name`;
  if (typeof r.name !== 'string' || !r.name.trim()) return `${where} (${r.id}): no name`;
  if (typeof r.character !== 'string' || !cats.characters.has(r.character)) return `${where} (${r.id}): character "${String(r.character)}" is not in this app's cast`;
  if (typeof r.accent !== 'string' || !cats.accents.has(r.accent)) return `${where} (${r.id}): accent "${String(r.accent)}" is not a known colour`;
  if (r.provider !== undefined && !isAgentProvider(r.provider)) return `${where} (${r.id}): engine "${String(r.provider)}" is not one this build knows`;
  for (const b of ['isGod', 'isAssistant', 'onHold'] as const) if (r[b] !== undefined && typeof r[b] !== 'boolean') return `${where} (${r.id}): ${b} is not true/false`;
  let account: FloorAccount | undefined;
  if (r.account !== undefined) {
    const a = r.account as Record<string, unknown>;
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || typeof a.label !== 'string'
      || Object.keys(a).some((k) => k !== 'id' && k !== 'label')) return `${where} (${r.id}): its account must be exactly {id, label}`;
    account = { id: a.id.slice(0, 64), label: a.label.slice(0, CAP.label) };
  }
  // A NEW object from known keys only — never the parsed one.
  return pickAgent({
    id: r.id, name: r.name, character: r.character, accent: r.accent,
    description: typeof r.description === 'string' ? r.description : '',
    project: r.project as string | undefined, goal: r.goal as string | undefined, note: r.note as string | undefined,
    provider: r.provider as AgentProvider | undefined, model: r.model as string | undefined,
    isGod: r.isGod === true, isAssistant: r.isAssistant === true, onHold: r.onHold === true,
    cwd: r.cwdHint as string | undefined, account: account?.id
  }, () => account?.label);
}

/** Parse and validate an untrusted package. `byteLength` is checked BEFORE
 *  JSON.parse so a huge file is never parsed. */
export function parseFloorPackage(text: string, cats: FloorCatalogs, maxBytes = MAX_FLOOR_BYTES): FloorParse {
  if (typeof text !== 'string') return { ok: false, error: 'not a text file' };
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > maxBytes) return { ok: false, error: `the file is ${bytes} bytes; a floor package is at most ${maxBytes}` };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'not valid JSON' }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'not a floor package' };
  const secrets = findSecretShapes(raw);
  if (secrets.length) {
    return { ok: false, error: `REJECTED: the package contains secret-shaped data at ${secrets.slice(0, 5).join(', ')}${secrets.length > 5 ? ` and ${secrets.length - 5} more` : ''}. A floor package never carries secrets; this one was not made by this app's export, or was edited.` };
  }
  const r = raw as Record<string, unknown>;
  const m = r.manifest as Record<string, unknown> | undefined;
  if (!m || m.format !== FLOOR_FORMAT) return { ok: false, error: 'not a floor package (no msp-floor manifest)' };
  if (typeof m.schemaVersion !== 'number' || !Number.isInteger(m.schemaVersion)) return { ok: false, error: 'the package has no schema version' };
  if (m.schemaVersion > FLOOR_SCHEMA_VERSION) return { ok: false, error: `the package is schema v${m.schemaVersion}; this app reads v${FLOOR_SCHEMA_VERSION}. Update the app to import it.` };
  if (m.schemaVersion < 1) return { ok: false, error: 'unknown schema version' };
  const f = r.floor as Record<string, unknown> | undefined;
  if (!f || !Array.isArray(f.agents)) return { ok: false, error: 'the package has no agents list' };
  let settings: FloorSettings | undefined;
  if (r.settings !== undefined) {
    const sv = r.settings;
    if (!sv || typeof sv !== 'object' || Array.isArray(sv)) return { ok: false, error: 'settings is not an object' };
    for (const k of Object.keys(sv)) {
      // An unknown key is refused, not skipped: the whitelist is the schema.
      if (!hasOwn(FLOOR_SETTINGS, k)) return { ok: false, error: `settings.${k} is not a setting a floor package carries` };
      if (!FLOOR_SETTINGS[k]((sv as Record<string, unknown>)[k])) return { ok: false, error: `settings.${k} has a value this app does not accept` };
    }
    settings = pickFloorSettings(sv as Record<string, unknown>);
    if (!Object.keys(settings).length) settings = undefined;
  }
  const archivedRaw = Array.isArray(f.archived) ? f.archived : [];
  if (f.agents.length + archivedRaw.length > MAX_AGENTS) return { ok: false, error: `more than ${MAX_AGENTS} agents` };
  const agents: FloorAgent[] = [];
  const ids = new Set<string>();
  for (const [i, a] of f.agents.entries()) {
    const got = agentFrom(a, i, cats);
    if (typeof got === 'string') return { ok: false, error: got };
    if (ids.has(got.id)) return { ok: false, error: `agent id "${got.id}" appears twice` };
    ids.add(got.id); agents.push(got);
  }
  const archived: FloorAgent[] = [];
  for (const [i, a] of archivedRaw.entries()) {
    const got = agentFrom(a, i, cats);
    if (typeof got === 'string') return { ok: false, error: `archived ${got}` };
    archived.push(got);
  }
  const godId = typeof f.godId === 'string' && AGENT_ID_RE.test(f.godId) ? f.godId : undefined;
  return {
    ok: true,
    pkg: {
      manifest: {
        format: FLOOR_FORMAT, schemaVersion: m.schemaVersion,
        appVersion: typeof m.appVersion === 'string' ? m.appVersion.slice(0, 40) : '?',
        createdAt: typeof m.createdAt === 'string' ? m.createdAt.slice(0, 40) : '',
        sourcePlatform: typeof m.sourcePlatform === 'string' ? m.sourcePlatform.slice(0, 20) : '?',
        sections: settings ? ['floor', 'settings'] : ['floor'],
        counts: { agents: agents.length, archived: archived.length }
      },
      floor: { ...(godId ? { godId } : {}), agents, archived },
      ...(settings ? { settings } : {})
    }
  };
}

// ─── merge plan ────────────────────────────────────────────────────────────

export type EngineBadge = 'installed' | 'installs-on-first-run' | 'not-installable' | 'unknown';

export interface FloorMergeRow {
  agent: FloorAgent;
  action: 'add' | 'skip';
  skipReason?: 'id-exists' | 'god' | 'assistant';
  /** Does the source cwd exist HERE? false = the agent stays unassigned until a folder is picked. */
  cwdValid: boolean;
  engine: EngineBadge;
  installCommand?: string;
  /** 'matched' = a local account with that id exists; 'unknown' = it does not
   *  (the agent imports on the default account and the table says so). */
  account: 'none' | 'matched' | 'unknown';
}

/** What an import WOULD do: agents whose id is in `existingIds` are skipped and
 *  listed; god and the prep assistant are skipped — this floor has its own. Merge
 *  passes every id on the floor; Replace passes only the live ones (the dormant
 *  ones are being replaced). */
export function planFloorMerge(pkg: FloorPackage, here: {
  existingIds: ReadonlySet<string>;
  cwdValid: (cwdHint: string) => boolean;
  engine: (provider: AgentProvider) => { state: EngineBadge; installCommand?: string };
  localAccountIds: ReadonlySet<string>;
}): FloorMergeRow[] {
  return pkg.floor.agents.map((agent) => {
    const skipReason = agent.isGod ? 'god' : agent.isAssistant ? 'assistant' : here.existingIds.has(agent.id) ? 'id-exists' : undefined;
    const eng = here.engine(agent.provider ?? 'claude');
    return {
      agent,
      action: skipReason ? 'skip' : 'add',
      ...(skipReason ? { skipReason } : {}),
      cwdValid: agent.cwdHint ? here.cwdValid(agent.cwdHint) : false,
      engine: eng.state,
      ...(eng.installCommand ? { installCommand: eng.installCommand } : {}),
      account: !agent.account ? 'none' : here.localAccountIds.has(agent.account.id) ? 'matched' : 'unknown'
    } as FloorMergeRow;
  });
}

/** A roster record for an imported agent: dormant (restorable, no PTY), idle,
 *  onHold while it has no folder or its engine cannot be installed from here. */
export interface ImportedRosterAgent {
  id: string; name: string; character: string; accent: string; description: string;
  project: string; tmuxTarget: string; cwd: string; goal?: string; note?: string;
  status: 'idle'; action: string; progress: number;
  provider?: AgentProvider; model?: string; onHold?: boolean; account?: string;
}

/** Turn the approved rows into roster records. `remap[id]` is the folder the user
 *  picked for an agent whose source cwd does not exist here. Nothing for 'skip'. */
export function applyFloorMerge(rows: FloorMergeRow[], remap: Readonly<Record<string, string>>): ImportedRosterAgent[] {
  return rows.filter((r) => r.action === 'add').map((r) => {
    const a = r.agent;
    const cwd = remap[a.id] || (r.cwdValid && a.cwdHint ? a.cwdHint : '');
    const onHold = !cwd || r.engine === 'not-installable' || a.onHold === true;
    return {
      id: a.id, name: a.name, character: a.character, accent: a.accent, description: a.description,
      project: a.project ?? '', tmuxTarget: '', cwd,
      ...(a.goal ? { goal: a.goal } : {}), ...(a.note ? { note: a.note } : {}),
      status: 'idle', action: cwd ? 'imported' : 'imported — pick a folder', progress: 0,
      ...(a.provider ? { provider: a.provider } : {}), ...(a.model ? { model: a.model } : {}),
      ...(onHold ? { onHold: true } : {}),
      ...(r.account === 'matched' && a.account ? { account: a.account.id } : {})
    };
  });
}

// ─── replace (stage 2, D2: merge stays preselected) ─────────────────────────

/** Who keeps a Replace from running: anyone live on the floor who is not god or
 *  the prep assistant. Replace never stops a running agent — it asks for a quiet
 *  floor instead, and the user stops them or merges. */
export function replaceBlockers(live: ReadonlyArray<{ id: string; name?: string; isGod?: boolean; isAssistant?: boolean }>): string[] {
  return live.filter((a) => !a.isGod && !a.isAssistant).map((a) => a.name || a.id);
}

/** The roster slices after a Replace. Nothing is dropped: every dormant agent of
 *  the current floor moves to the archive — except one the package brings back
 *  under the same id, which the imported record supersedes (the pre-restore
 *  backup keeps the old record; that is exactly how restoring a backup brings
 *  those agents back). */
export function replaceRosterSlices<T extends { id: string }>(
  current: { archived: readonly T[]; restorable: readonly T[] },
  incoming: readonly T[],
  liveIds: ReadonlySet<string>,
  toArchived: (a: T) => T
): { archived: T[]; restorable: T[]; added: string[]; archivedIds: string[]; superseded: string[] } {
  const seen = new Set(liveIds);
  const restorable = incoming.filter((a) => !seen.has(a.id) && (seen.add(a.id), true));
  const fresh = new Set(restorable.map((a) => a.id));
  const superseded = [...current.archived, ...current.restorable].filter((a) => fresh.has(a.id)).map((a) => a.id);
  const moved = current.restorable.filter((a) => !fresh.has(a.id));
  const kept = new Set<string>();
  const archived = [...current.archived.filter((a) => !fresh.has(a.id)), ...moved.map(toArchived)]
    .filter((a) => !kept.has(a.id) && (kept.add(a.id), true));
  return { archived, restorable, added: restorable.map((a) => a.id), archivedIds: moved.map((a) => a.id), superseded };
}

export type FloorReplaceResult =
  | { ok: true; backupPath: string }
  | { ok: false; error: string; backupPath?: string };

/** A Replace, in the only safe order: the backup of the CURRENT floor is written
 *  and confirmed first, and nothing changes unless it was. If applying fails after
 *  the backup, its path still comes back — the old floor can be put back. */
export async function runFloorReplace(steps: {
  backup: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  apply: () => void | Promise<void>;
}): Promise<FloorReplaceResult> {
  let b: { ok: boolean; path?: string; error?: string };
  try { b = await steps.backup(); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  if (!b || !b.ok || !b.path) return { ok: false, error: b?.error || 'the backup of the current floor was not written' };
  try { await steps.apply(); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e), backupPath: b.path }; }
  return { ok: true, backupPath: b.path };
}
