/**
 * Default MCP server catalog (Workstream 3). A dependency-free, importable-by-both
 * (main + renderer) registry of the MCP servers Munder Difflin can wire into each
 * agent's per-session `settings.json`. Keep it free of electron/UI/node imports.
 *
 * Tiers gate consent:
 *   - 'safe-readonly' → no secret, no destructive write OUTSIDE the agent cwd; shipped
 *                       ON by default (`defaultEnabled:true`). `filesystem`/`git` are
 *                       scoped to the agent cwd at merge time (never whole-disk).
 *   - 'write'         → can mutate state beyond the workspace; OFF by default,
 *                       consent-gated.
 *   - 'secret'        → needs an API key / token / connection string; OFF by default,
 *                       consent-gated.
 *
 * The actual merge (catalog ∩ enabled, cwd-scoping of filesystem/git, id namespacing,
 * non-fatal resolution) is Workstream 3's `buildDefaultMcpServers`/`hookSettings`
 * job — this module only declares the entries, their tiers, and the seed defaults.
 *
 * NOTE: several reference servers ship as Python (uvx) rather than npm (npx). The
 * commands below reflect each server's real transport. Workstream 3 makes a server
 * that fails to resolve non-fatal to the agent.
 *
 * t-615: every package/image below was checked against its registry on 2026-09-15
 * (npm view / PyPI / ghcr, read-only) and is pinned by test/t615-mcp-catalog-verified
 * .test.cjs against test/fixtures/t615-mcp-verified-packages.json. A change here that
 * names a package the fixture doesn't list fails that test until someone verifies it.
 * Removed then: `db` (@modelcontextprotocol/server-postgres, archived upstream with no
 * endorsed successor) and `email-calendar` (@modelcontextprotocol/server-gsuite, which
 * never existed on npm — a consent installed a dead server).
 */

export type McpTier = 'safe-readonly' | 'write' | 'secret';

export interface McpCatalogEntry {
  /** Stable catalog id (also the consent key in `config.mcpDefaults`). The merge
   *  step namespaces the written server id (e.g. `munder-<id>`) to avoid clobbering
   *  a user's own `~/.claude` MCP server of the same name. */
  id: string;
  /** Human label for the consent UI. */
  label: string;
  /** One-line description for the consent UI / hire import preview. */
  description: string;
  /** The MCP stdio server launch spec. `filesystem`/`git` carry a placeholder cwd
   *  arg that Workstream 3 replaces with the agent cwd at merge time. */
  spec: {
    command: string;
    args: string[];
    /** Required env (e.g. an API token). Present only on write/secret entries; the
     *  value is supplied via consent, never hard-coded here. */
    env?: Record<string, string>;
  };
  tier: McpTier;
  /** Seed for `config.mcpDefaults[id].enabled`. Always === (tier === 'safe-readonly'). */
  defaultEnabled: boolean;
}

/** The default MCP bundle. Safe/read-only servers are ON; anything that writes
 *  beyond the workspace or needs a secret is OFF until the user consents. */
export const MCP_CATALOG: McpCatalogEntry[] = [
  // ─── Safe, read-only, no-secret — shipped ON ──────────────────────────────
  {
    id: 'sequential-thinking',
    label: 'Sequential Thinking',
    description: 'Structured step-by-step reasoning scratchpad. No I/O, no secrets.',
    spec: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] },
    tier: 'safe-readonly',
    defaultEnabled: true
  },
  {
    id: 'time',
    label: 'Time',
    description: 'Current time and timezone conversions.',
    // Reference time server ships as Python (PyPI `mcp-server-time`).
    spec: { command: 'uvx', args: ['mcp-server-time'] },
    tier: 'safe-readonly',
    defaultEnabled: true
  },
  {
    id: 'fetch',
    label: 'Fetch',
    description: 'Fetch a URL and return its content as markdown (read-only HTTP GET).',
    // Reference fetch server ships as Python (PyPI `mcp-server-fetch`).
    spec: { command: 'uvx', args: ['mcp-server-fetch'] },
    tier: 'safe-readonly',
    defaultEnabled: true
  },
  {
    id: 'context7',
    label: 'Context7 Docs',
    description: 'Up-to-date library/framework documentation lookups.',
    spec: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
    tier: 'safe-readonly',
    defaultEnabled: true
  },
  {
    id: 'filesystem',
    label: 'Filesystem (cwd)',
    description: 'Read/edit files within the agent workspace only (scoped to cwd at spawn).',
    // The trailing arg is the allowed root — Workstream 3 replaces this placeholder
    // with the agent cwd at merge time so it is NEVER whole-disk.
    spec: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '<cwd>'] },
    tier: 'safe-readonly',
    defaultEnabled: true
  },
  {
    id: 'git',
    label: 'Git (cwd)',
    description: 'Inspect git status/log/diff for the workspace repo (scoped to cwd at spawn).',
    // Reference git server ships as Python (PyPI `mcp-server-git`); `--repository <cwd>`
    // is set at merge time.
    spec: { command: 'uvx', args: ['mcp-server-git', '--repository', '<cwd>'] },
    tier: 'safe-readonly',
    defaultEnabled: true
  },

  // ─── Write / secret — shipped OFF, consent-gated ──────────────────────────
  {
    id: 'github-token',
    label: 'GitHub',
    description: 'Read/write GitHub issues, PRs, and repos. Requires Docker and a personal access token.',
    // t-615: @modelcontextprotocol/server-github is deprecated; GitHub's own server
    // (github/github-mcp-server) ships its stdio route as this Docker image, so this
    // entry needs Docker. `-e NAME` passes the token through from env, never in args.
    spec: {
      command: 'docker',
      args: ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '' }
    },
    tier: 'secret',
    defaultEnabled: false
  },
  {
    id: 'search-with-key',
    label: 'Web Search',
    description: 'Keyed web search. Requires a search-provider API key.',
    // t-615: Brave's own server replaced the deprecated @modelcontextprotocol/server-brave-search.
    spec: { command: 'npx', args: ['-y', '@brave/brave-search-mcp-server', '--transport', 'stdio'], env: { BRAVE_API_KEY: '' } },
    tier: 'secret',
    defaultEnabled: false
  }
];

/** t-615b: ids that WERE in the catalog and were removed because their server is gone
 *  upstream (t-615). A hire manifest that still lists one loads with the id dropped
 *  and a warning, instead of being refused whole; an id that was never in the catalog
 *  is still refused. Never re-add an id here that is back in MCP_CATALOG. */
export const REMOVED_MCP_IDS: readonly string[] = [
  'db', //             the reference Postgres server: archived upstream, no endorsed successor
  'email-calendar' //  the Google Workspace server it named never existed on npm
];

/** Whether an id is one the catalog deliberately removed (see REMOVED_MCP_IDS). */
export function isRemovedMcpId(id: string): boolean {
  return REMOVED_MCP_IDS.includes(id);
}

/** t-615b: the launch spec written into an agent's settings for one entry. The `<cwd>`
 *  placeholder becomes the agent cwd, and an env var whose catalog value is '' is
 *  OMITTED rather than written as ''. Claude layers a server's `env` over the
 *  environment it inherits, so an explicit '' would blank a GITHUB_PERSONAL_ACCESS_TOKEN
 *  or BRAVE_API_KEY the user already exports; omitted, the inherited value survives
 *  (and the docker route's bare `-e NAME` forwards it). Secrets still never go in args. */
export function mcpLaunchSpec(
  e: McpCatalogEntry,
  cwd: string
): { command: string; args: string[]; env?: Record<string, string> } {
  const args = e.spec.args.map((a) => (a === '<cwd>' ? cwd : a));
  const env = Object.fromEntries(Object.entries(e.spec.env ?? {}).filter(([, v]) => v !== ''));
  return { command: e.spec.command, args, ...(Object.keys(env).length ? { env } : {}) };
}

/** t-619: every env var name a catalog server reads (its spec.env keys), sorted and unique. A packaged app
 *  started from the desktop menu does not inherit what ~/.bashrc exports, so main re-captures exactly these
 *  names from the user's login shell (shellEnv.userShellEnvVars) and a token set there still reaches the
 *  agents, and through them the MCP servers they launch. A new catalog entry is covered automatically. */
export function mcpEnvNames(): string[] {
  return [...new Set(MCP_CATALOG.flatMap((e) => Object.keys(e.spec.env ?? {})))].sort();
}

/** Look up a catalog entry by id. */
export function mcpCatalogEntry(id: string): McpCatalogEntry | undefined {
  return MCP_CATALOG.find((e) => e.id === id);
}

/** Whether an id is a known safe-readonly server (the only tier a hire manifest may
 *  request without surfacing for human consent — Workstream 3 validation). */
export function isSafeReadonlyMcp(id: string): boolean {
  return mcpCatalogEntry(id)?.tier === 'safe-readonly';
}

/** Seed for `DEFAULTS.mcpDefaults` — derived from the catalog so the two never
 *  drift (safe-readonly ON, write/secret OFF). */
export function defaultMcpDefaults(): Record<string, { enabled: boolean }> {
  const out: Record<string, { enabled: boolean }> = {};
  for (const e of MCP_CATALOG) out[e.id] = { enabled: e.defaultEnabled };
  return out;
}
