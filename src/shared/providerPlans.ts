// The plan each provider account is on (t-583 S1). Nicolás pays for the plans in
// DEFAULT_PROVIDER_PLANS; the brake (S3) and each agent's briefing (S2) follow the
// plan of the account an agent runs on.
//
// Pure on purpose (no fs, no Electron), like shared/claudeProfiles.ts: main, the
// renderer and every test drive the SAME functions.
//
// Plan ids are the only thing persisted (config.providerPlans), keyed per account:
// `claude:<profileId>` / `claude:default` (the CLI's own login) for Claude, whose
// accounts are claudeProfiles (t-480); the provider id for everyone else, which has
// one machine-wide login (shared/providerAccounts.ts).

import type { AgentProvider } from './agentProvider';
import { profileForDir, type ClaudeAccountConfig } from './claudeProfiles';

export interface PlanOption {
  id: string;
  /** Product name, shown as-is in every locale (it is the vendor's name). */
  label: string;
}

/** The official tiers per provider (t-581 Jim, from each vendor's pricing page). */
export const PROVIDER_PLAN_CATALOG: Partial<Record<AgentProvider, PlanOption[]>> = {
  claude: [
    { id: 'pro', label: 'Claude Pro' },
    { id: 'max-5x', label: 'Claude Max 5x' },
    { id: 'max-20x', label: 'Claude Max 20x' }
  ],
  codex: [
    { id: 'chatgpt-plus', label: 'ChatGPT Plus' },
    { id: 'chatgpt-pro', label: 'ChatGPT Pro' }
  ],
  gemini: [
    // "Gemini Plus" is how Nicolás names his plan; Google's own tiers are listed too.
    { id: 'gemini-plus', label: 'Gemini Plus' },
    { id: 'google-ai-pro', label: 'Google AI Pro' },
    { id: 'google-ai-ultra', label: 'Google AI Ultra' }
  ],
  kimi: [
    { id: 'andante', label: 'Kimi Andante' },
    { id: 'moderato', label: 'Kimi Moderato' },
    { id: 'allegretto', label: 'Kimi Allegretto' },
    { id: 'allegro', label: 'Kimi Allegro' }
  ]
};

/** Nicolás's plans (t-583): 2x Claude Max 20x, ChatGPT Plus (Codex), Gemini Plus,
 *  Kimi Allegretto. What every account shows until someone picks another. */
export const DEFAULT_PROVIDER_PLANS: Partial<Record<AgentProvider, string>> = {
  claude: 'max-20x',
  codex: 'chatgpt-plus',
  gemini: 'gemini-plus',
  kimi: 'allegretto'
};

export interface ResolvedPlan {
  id: string;
  label: string;
  /** 'entered' = chosen in Settings; 'default' = DEFAULT_PROVIDER_PLANS. */
  source: 'entered' | 'default';
}

const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The config key of an account's plan. Claude: `claude:<account>` (default =
 *  the CLI's own login); any other provider: its id. */
export function planAccountKey(provider: AgentProvider, claudeAccount?: string): string {
  return provider === 'claude' ? `claude:${claudeAccount || 'default'}` : provider;
}

function providerOfKey(key: string): AgentProvider | undefined {
  if (key.startsWith('claude:')) return PROFILE_ID.test(key.slice(7)) ? 'claude' : undefined;
  return key in PROVIDER_PLAN_CATALOG && key !== 'claude' ? (key as AgentProvider) : undefined;
}

/** Keep only `key → planId` pairs whose key is a valid account key and whose id is
 *  in THAT provider's catalog. Everything else is dropped at the boundary. */
export function sanitizeProviderPlans(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, id] of Object.entries(raw as Record<string, unknown>)) {
    const provider = providerOfKey(key);
    if (!provider || typeof id !== 'string') continue;
    if (!PROVIDER_PLAN_CATALOG[provider]?.some((o) => o.id === id)) continue;
    out[key] = id;
  }
  return out;
}

/** The plan an account is on: the entered one if valid, else the default.
 *  Undefined only for a provider with no catalog. */
export function resolvePlan(
  plans: Record<string, string> | undefined,
  provider: AgentProvider,
  claudeAccount?: string
): ResolvedPlan | undefined {
  const options = PROVIDER_PLAN_CATALOG[provider];
  if (!options) return undefined;
  const entered = sanitizeProviderPlans(plans)[planAccountKey(provider, claudeAccount)];
  const id = entered ?? DEFAULT_PROVIDER_PLANS[provider];
  const option = options.find((o) => o.id === id);
  return option ? { id: option.id, label: option.label, source: entered ? 'entered' : 'default' } : undefined;
}

/** Which Claude account a CLI runs on, from its CLAUDE_CONFIG_DIR: unset = the
 *  CLI's own login ('default'); a registered profile's dir = that profile's id;
 *  any other dir (e.g. an unregistered ~/.claude-alt) = 'unregistered', never
 *  merged into another account. */
export function claudeAccountIdForDir(cfg: ClaudeAccountConfig, configDir: string | undefined): string {
  if (!configDir) return 'default';
  return profileForDir(cfg, configDir)?.id ?? 'unregistered';
}
