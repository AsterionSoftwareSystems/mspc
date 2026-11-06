'use strict';
// t-1048: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the harnesses that rebuild an older panel byte for byte
// (t532-card-tail, t517a-monitor-stat-cards). Same convention as t880-source-edits.cjs: GENERATED
// against the file's main parent (195f0f3b), never retyped.
//
// WHAT THE EDITS ARE: god's own Claude account picker, behind his engine row's Edit — the two new
// imports, the `engineAccount`/`accountCfg` state and their mount-effect seeding, the `account?`
// field on restartWithModel's opts, the spawnPty/updateAgent `account` plumbing, the account
// <Select> itself, and the Apply button's account-change confirm.
//
// t-1048 is the newest edit to this file as of this card, so its undo runs FIRST in both harnesses.
const CCP_EDITS = [
 [
  "import { TerminalZoomControl } from './TerminalZoomControl';\n\n/** Michael's control surface. Shown instead of the plain terminal/files panel\n",
  "import { TerminalZoomControl } from './TerminalZoomControl';\n// t-1048: god's engine-row account picker, same source list and label helper EditAgentModal uses.\nimport { accountChangeStartsNewSession, ACCOUNT_DEFAULT, type ClaudeAccountConfig, type ClaudeProfile } from '@shared/claudeProfiles';\nimport { shownAccountLabel } from '@/i18n/shownAccountLabel';\n\n/** Michael's control surface. Shown instead of the plain terminal/files panel\n"
 ],
 [
  "  const [engineModel, setEngineModel] = useState<string | undefined>(undefined);\n  const [restartErrors, setRestartErrors] = useState<Record<string, string>>({});\n",
  "  const [engineModel, setEngineModel] = useState<string | undefined>(undefined);\n  // t-1048: god's own Claude account, the same field workers already have (`Agent.account`) —\n  // there was never a backend gap, only no control here to set it. Seeded once on mount from\n  // god's own record, the same \"seeded once, Apply is the sync point\" convention engineProvider/\n  // engineModel already use (seeded from config there; account lives on the agent, not config).\n  const [engineAccount, setEngineAccount] = useState<string | undefined>(undefined);\n  // The claudeProfiles list (for the picker's options) and the config shape\n  // accountChangeStartsNewSession needs — fetched once alongside the other engine seeds below.\n  const [accountCfg, setAccountCfg] = useState<ClaudeAccountConfig | undefined>(undefined);\n  const [restartErrors, setRestartErrors] = useState<Record<string, string>>({});\n"
 ],
 [
  "      setEngineModel(c.godModel);\n      setDefaultModel(c.defaultModel);\n    }).catch(() => { /* noop */ });\n",
  "      setEngineModel(c.godModel);\n      setDefaultModel(c.defaultModel);\n      // t-1048: `c` already structurally satisfies ClaudeAccountConfig (claudeProfiles +\n      // defaultClaudeProfileId) — the same object EditAgentModal keeps as its own `config` state.\n      setAccountCfg(c);\n      // Seeded RAW, same as EditAgentModal's own `setAccount(agent.account)` — deliberately\n      // NOT normalized to ACCOUNT_DEFAULT here. accountChangeStartsNewSession resolves\n      // `undefined` (never touched) through fallback()/defaultClaudeProfileId and compares\n      // its configDir against ACCOUNT_DEFAULT's (none); if defaultClaudeProfileId names a\n      // real profile, those two differ even though the human touched nothing, which would\n      // show a bogus \"this starts a new session\" confirm on Apply for an unrelated change\n      // (a model switch, say). The Select below normalizes only for WHICH OPTION DISPLAYS as\n      // selected (`engineAccount ?? ACCOUNT_DEFAULT`), never for what gets compared or saved.\n      setEngineAccount(agents.find((a) => a.isGod)?.account);\n    }).catch(() => { /* noop */ });\n"
 ],
 [
  "      resumeOptional?: boolean;\n    } = {}\n  ) => {\n",
  "      resumeOptional?: boolean;\n      /** t-1048: explicit account override, used for god's engine-row picker.\n       *  `undefined` means \"use `a.account` unchanged\" (every existing caller);\n       *  an explicit `string | undefined` here (distinguished from \"not passed\"\n       *  by `'account' in opts`) lets the caller clear it back to the default. */\n      account?: string;\n    } = {}\n  ) => {\n"
 ],
 [
  "        requireResume: resume,\n        // The agent's own account (t-480); null = explicitly the default.\n        account: a.account ?? null\n      });\n",
  "        requireResume: resume,\n        // The agent's own account (t-480); null = explicitly the default. t-1048: an EXPLICIT\n        // `account` in opts (god's engine-row picker — checked by key presence, not truthiness,\n        // so picking \"default\" there, which passes `account: undefined`, still clears it) wins\n        // over the agent's currently-persisted one; every other existing caller omits the key\n        // entirely and this is unchanged for them.\n        account: ('account' in opts ? opts.account : a.account) ?? null\n      });\n"
 ],
 [
  "        // selected model above, so on a genuine no-change restart this is a no-op.\n        const patch = resume\n          ? {\n              command: command.trim(),\n              provider,\n              model,\n              status: 'idle' as const,\n              action: 'continuing…'\n            }\n          : {\n              command: command.trim(),\n              provider,\n              model,\n              status: 'idle' as const,\n              action: provider === previousProvider ? t('common.restarting') : t('commandCenter.switchingTo', { engine: engineName(providerPreset(provider), t) })\n            };\n        updateAgent(a.id, patch);\n",
  "        // selected model above, so on a genuine no-change restart this is a no-op.\n        // t-1048: persist the account the SAME way `provider`/`model` already are, so the\n        // record stays in sync with what just actually spawned — only when this call named one.\n        const accountPatch = 'account' in opts ? { account: opts.account } : {};\n        const patch = resume\n          ? {\n              command: command.trim(),\n              provider,\n              model,\n              status: 'idle' as const,\n              action: 'continuing…',\n              ...accountPatch\n            }\n          : {\n              command: command.trim(),\n              provider,\n              model,\n              status: 'idle' as const,\n              action: provider === previousProvider ? t('common.restarting') : t('commandCenter.switchingTo', { engine: engineName(providerPreset(provider), t) }),\n              ...accountPatch\n            };\n        updateAgent(a.id, patch);\n"
 ],
 [
  "      </Select>\n      <PixelButton\n        variant=\"secondary\"\n        size=\"sm\"\n        disabled={restarting === a.id}\n        onClick={async () => {\n          const currentProvider = inferAgentProvider(a.command, a.provider);\n          if (engineProvider !== currentProvider) {\n            if (!window.confirm(t('commandCenter.confirmRestartEngine', { name: a.name }))) return;\n          }\n          await window.cth.updateConfig({ godProvider: engineProvider, godModel: engineModel });\n          await restartWithModel(a, engineModel, { provider: engineProvider, resume: false });\n        }}\n      >\n",
  "      </Select>\n      {/* t-1048 (human request, account 1 at 97% weekly, no way to move god to account 2 from\n          the UI): the SAME account picker EditAgentModal already gives every worker\n          (EditAgentModal's `accountRow`, its Claude branch — same default-option shape, same\n          shownAccountLabel, same source list), extended to god. Claude-only on purpose, same as\n          EditAgentModal's own gate (god's spec: no Codex account picker here). */}\n      {isClaudeProvider(engineProvider) && (\n        <Select\n          value={engineAccount ?? ACCOUNT_DEFAULT}\n          disabled={restarting === a.id}\n          onChange={(v) => setEngineAccount(v)}\n        >\n          {/* t-2116 F2 (Jim's review): the default option is the EXPLICIT ACCOUNT_DEFAULT\n              sentinel, the same one Edit/Add already save (EditAgentModal.tsx,\n              AddAgentModal.tsx) — never `undefined`. Picking \"Default\" here used to save\n              `undefined`, indistinguishable from an agent that never named an account at all,\n              so resolveClaudeAccount's fallback() kept re-applying defaultClaudeProfileId on\n              every restart (the human's exact bug). */}\n          {[{ id: ACCOUNT_DEFAULT, label: t('addAgent.accountDefault') },\n            ...(accountCfg?.claudeProfiles ?? [])\n          ].map((p) => (\n            <option key={p.id} value={p.id}>{shownAccountLabel(p, t)}</option>\n          ))}\n        </Select>\n      )}\n      <PixelButton\n        variant=\"secondary\"\n        size=\"sm\"\n        disabled={restarting === a.id}\n        onClick={async () => {\n          const currentProvider = inferAgentProvider(a.command, a.provider);\n          if (engineProvider !== currentProvider) {\n            if (!window.confirm(t('commandCenter.confirmRestartEngine', { name: a.name }))) return;\n          } else if (isClaudeProvider(engineProvider) && accountCfg\n            && accountChangeStartsNewSession(accountCfg, a.account, engineAccount)) {\n            // t-1048: SAME confirm EditAgentModal shows for a worker's account change (a Claude\n            // account change starts a NEW session — --resume cannot cross CLAUDE_CONFIG_DIRs).\n            // god's memory.md persists across that (it is not session state), but the confirm\n            // still has to say a new session is starting, the same way it does for a worker.\n            if (!window.confirm(t('editAgent.confirmAccountChange', { name: a.name }))) return;\n          }\n          await window.cth.updateConfig({ godProvider: engineProvider, godModel: engineModel });\n          await restartWithModel(a, engineModel, { provider: engineProvider, resume: false, account: engineAccount });\n        }}\n      >\n"
 ]
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    const n = s.split(after).length - 1;
    if (n !== 1) {
      throw new Error(
        `t1048-source-edits: expected exactly 1 occurrence of this card's text, found ${n}. `
        + 'A 0 means the edit was changed or reverted without updating this module; a 2 means it '
        + 'was duplicated. Never loosen this into a skip.'
      );
    }
    s = s.split(after).join(before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
