import { useEffect, useState, type CSSProperties } from 'react';
import { keepLegacyWrapper, accountChangeStartsNewSession, ACCOUNT_DEFAULT } from '@shared/claudeProfiles';
import { shownAccountLabel } from '@/i18n/shownAccountLabel';
import { roleForHiveSpawn } from '@shared/agentRole';
import { useTranslation } from 'react-i18next';
import { PixelPanel } from './PixelPanel';
import { PixelButton } from './PixelButton';
import { SpritePortrait } from './SpritePortrait';
import { ProviderLogo } from './ProviderLogo';
import { useStore, type Agent } from '@/store/store';
import { pickableCast } from '@/scene/office/pickableCast';
import type { AgentCharacterName } from '@/scene/office/characterNames';
import { type AccentColorName } from '@/design/tokens';
import {
  type AgentProvider,
  type HarnessConfig,
  AGENT_PROVIDER_PRESETS,
  buildSpawnCommand,
  modelsForProvider,
  visibleModels,
  inferAgentProvider,
  providerPreset,
  isClaudeProvider,
  tokenizeCommand
} from '@/store/config';
import { useAppSkin } from '@/design/skin';
import { OlderModelsToggle } from './OlderModelsToggle';
import { resetTerminal } from './terminalPool';

const ACCENTS: AccentColorName[] = ['coral', 'mint', 'sky', 'lemon', 'lilac', 'peach'];

export interface EditAgentModalProps {
  agent: Agent;
  onClose: () => void;
}

/**
 * Compact post-hire editor for Identity / Engine / Briefing. Mirrors the Add
 * Agent fields that matter after spawn; save only patches the durable roster
 * via updateAgent (engine changes apply on the next restart).
 */
export function EditAgentModal({ agent, onClose }: EditAgentModalProps) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const updateAgent = useStore((s) => s.updateAgent);
  const [config, setConfig] = useState<HarnessConfig | null>(null);

  const [name, setName] = useState(agent.name);
  const [showOlderModels, setShowOlderModels] = useState(false); // t-937: older models folded by default
  const [character, setCharacter] = useState<AgentCharacterName>(agent.character);
  // The ACTIVE theme's cast (t-499), as in AddAgentModal.
  const castList = pickableCast(useStore((s) => s.officeTheme));
  const [accent, setAccent] = useState<AccentColorName>(agent.accent);
  const [provider, setProvider] = useState<AgentProvider>(
    inferAgentProvider(agent.command, agent.provider)
  );
  const [model, setModel] = useState<string | undefined>(agent.model);
  const [account, setAccount] = useState<string | undefined>(agent.account);
  // Codex accounts (t-676): picker options are account dir names from the
  // filesystem (the registry IS the fs), loaded once.
  const [codexAccountNames, setCodexAccountNames] = useState<string[]>([]);
  // t-948: each account's name (alias) and the identity its login recorded, for the option text.
  const [codexAccountInfo, setCodexAccountInfo] = useState<Record<string, { label?: string; identity?: string }>>({});
  useEffect(() => {
    window.cth.codexAccountsList()
      .then((list) => {
        const named = list.filter((a) => a.name !== 'default');
        setCodexAccountNames(named.map((a) => a.name));
        // 'default' (~/.codex) is kept too: it is the picker's no-id option, and it can be named.
        setCodexAccountInfo(Object.fromEntries(list.map((a) => [a.name, { label: a.label, identity: a.identity }])));
      })
      .catch(() => { setCodexAccountNames([]); setCodexAccountInfo({}); });
  }, []);
  const [description, setDescription] = useState(agent.description);
  const [goal, setGoal] = useState(agent.goal ?? '');
  // t-2116 (kev5): the account the live PROCESS was actually spawned with (registry.json,
  // written at spawn time — hive.ts's registeredAccount), as distinct from `agent.account`
  // (the roster's own record, which a save can change before any restart happens). Loaded
  // once; good enough for a modal that is itself the point where a mismatch gets resolved.
  const [runningAccount, setRunningAccount] = useState<string | undefined>(undefined);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);

  useEffect(() => {
    void window.cth.getConfig().then(setConfig).catch(() => setConfig(null));
  }, []);

  // Keep form in sync when the selected agent changes while the modal is open.
  useEffect(() => {
    setName(agent.name);
    setCharacter(agent.character);
    setAccent(agent.accent);
    setProvider(inferAgentProvider(agent.command, agent.provider));
    setModel(agent.model);
    setAccount(agent.account);
    setDescription(agent.description);
    setGoal(agent.goal ?? '');
    setRestartError(null);
    void window.cth.hiveRegistry().then((reg) => setRunningAccount(reg.agents[agent.id]?.account)).catch(() => { /* noop */ });
  }, [agent.id]);

  const pickProvider = (id: AgentProvider) => {
    setProvider(id);
    // t-676: account ids live in per-provider namespaces (Claude profile ids vs
    // codex account dir names) — a selection from one family is meaningless in
    // the other, so a family switch resets the picker.
    const family = (p: AgentProvider): 'claude' | 'codex' | null =>
      (isClaudeProvider(p) ? 'claude' : p === 'codex' ? 'codex' : null);
    if (family(id) !== family(provider)) setAccount(undefined);
    if (!config) {
      setModel(undefined);
      return;
    }
    const nextModel = isClaudeProvider(id) ? config.defaultModel : config.providerDefaultModels?.[id];
    setModel(nextModel);
  };

  const preset = providerPreset(provider);

  // t-2116 (kev5): the actual restart, used only when `save` decides to run it (a live
  // Claude agent whose account just changed and the human confirmed "restart now"). Mirrors
  // CommandCenterPanel's restartWithModel for the account-change case specifically — no
  // resume (an account change always starts a new session, same gate `save` already checked),
  // no terminal-pool col/row refit (xterm re-fits on its own next render): kill the old pty,
  // re-arm the terminal for new input, spawn fresh with the new account explicit.
  const restartOnAccount = async (newCommand: string | undefined, newProvider: AgentProvider): Promise<{ ok: boolean; error?: string }> => {
    if (!agent.ptyId || !newCommand) return { ok: true };
    setRestarting(true);
    setRestartError(null);
    try {
      const killed = await window.cth.killPty(agent.ptyId);
      if (!killed.ok && !/^no pty:/.test(killed.error ?? '')) {
        return { ok: false, error: killed.error };
      }
      resetTerminal(agent.ptyId);
      const [exe, ...args] = tokenizeCommand(newCommand.trim());
      const res = await window.cth.spawnPty({
        id: agent.ptyId,
        cwd: agent.cwd,
        command: exe,
        args,
        provider: newProvider,
        hive: { id: agent.id, name: agent.name, cwd: agent.cwd, provider: newProvider, isGod: agent.isGod, isAssistant: agent.isAssistant, role: roleForHiveSpawn(agent) },
        resume: false,
        requireResume: false,
        account: account ?? null
      });
      return res.ok ? { ok: true } : { ok: false, error: res.error };
    } finally {
      setRestarting(false);
    }
  };

  const save = () => {
    const trimmedName = name.trim() || agent.name;
    const trimmedDescription = description.trim() || 'a fresh harness';
    const trimmedGoal = goal.trim();
    const command = config
      ? keepLegacyWrapper(agent.command, buildSpawnCommand(config, model, provider))
      : agent.command;

    const patch = {
      name: trimmedName,
      character,
      accent,
      provider,
      model,
      account,
      command,
      description: trimmedDescription,
      goal: trimmedGoal || undefined
    };

    // Claude-only (t-480): changing the account starts a NEW session — transcripts live
    // inside the config dir, so --resume cannot cross accounts. Codex (t-676) needs no
    // confirm: an account change takes effect at the NEXT SPAWN (the isolated CODEX_HOME's
    // auth.json link is re-made per spawn), so the running session is untouched until it
    // restarts on its own.
    const crossesAccount = !!config && isClaudeProvider(provider) && accountChangeStartsNewSession(config, agent.account, account);
    if (crossesAccount && agent.ptyId) {
      // t-2116 (kev5): a LIVE agent gets persist-AND-restart on confirm, not just a warning
      // that it will apply "next restart" — the human already tried that by hand and it kept
      // reverting (kev3/(e)). Declining aborts the WHOLE save, same as the old confirm did:
      // the human asked "is this safe", not "save everything except the account."
      const label = shownAccountLabel(accountLabelFor(account), t);
      if (!window.confirm(t('editAgent.confirmRestartOnAccount', { name: agent.name, account: label }))) return;
      updateAgent(agent.id, patch);
      // Stay open through the restart: closing immediately would hide restartErrorNote on a
      // failure, leaving the human with no idea the restart they just confirmed never happened.
      void restartOnAccount(command, provider).then((res) => {
        if (!res.ok) { setRestartError(res.error ?? t('commandCenter.restartFailed')); return; }
        void window.cth.hiveRegistry().then((reg) => setRunningAccount(reg.agents[agent.id]?.account)).catch(() => { /* noop */ });
        onClose();
      });
      return;
    }
    if (crossesAccount) {
      // Not live (archived/never spawned) — nothing to restart; the old "applies on next
      // restart" warning is still accurate here.
      if (!window.confirm(t('editAgent.confirmAccountChange', { name: agent.name }))) return;
    }

    updateAgent(agent.id, patch);
    onClose();
  };

  // t-558: each block of the form is built once; Office lays them out exactly as before, and Pro
  // places the same blocks, in the same DOM (and keyboard) order, on its own grid below.
  const identitySection = (
            <Section label={t('addAgent.sections.identity.label')} hint={t('addAgent.sections.identity.hint')}>
              <Row label={t('addAgent.name')}>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('addAgent.namePlaceholder')}
                  style={inputStyle}
                  autoFocus
                />
              </Row>

              <Row label={t('addAgent.character')}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {castList.map((c) => {
                    const active = character === c.name;
                    return (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() => { setCharacter(c.name); setName(c.displayName); }}
                        title={t(c.blurbKey, { ...c.blurbVars })}
                        style={{
                          padding: 4,
                          background: active ? `var(--cth-${accent}-light)` : 'var(--cth-cream-100)',
                          boxShadow: active
                            ? 'inset 0 0 0 1.5px var(--cth-ink-500)'
                            : 'inset 0 0 0 1px var(--cth-ink-100)',
                          cursor: 'pointer', border: 'none', width: 52,
                          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2
                        }}
                      >
                        <div style={{
                          width: 40, height: 48,
                          display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
                          overflow: 'hidden'
                        }}>
                          <SpritePortrait character={c.name} scale={1.5} />
                        </div>
                        <span style={{ fontSize: 10, color: 'var(--cth-ink-700)' }}>{c.displayName}</span>
                      </button>
                    );
                  })}
                </div>
              </Row>

              <Row label={t('addAgent.color')}>
                <div style={{ display: 'flex', gap: 6 }}>
                  {ACCENTS.map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => setAccent(a)}
                      title={a}
                      style={{
                        width: 28, height: 28,
                        background: `var(--cth-${a})`,
                        boxShadow: accent === a
                          ? 'inset 0 0 0 1.5px var(--cth-ink-500), 0 0 0 2px var(--cth-ink-900)'
                          : 'inset 0 0 0 1px var(--cth-ink-300)',
                        cursor: 'pointer', border: 'none'
                      }}
                    />
                  ))}
                </div>
              </Row>
            </Section>
  );
  const providerRow = (
              <Row label={t('addAgent.provider')}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {AGENT_PROVIDER_PRESETS.map((p) => {
                    const active = provider === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => pickProvider(p.id)}
                        title={p.labelKey ? t(p.labelKey) : p.label}
                        style={{
                          padding: '3px 8px 1px',
                          background: active ? `var(--cth-${accent}-light)` : 'var(--cth-cream-100)',
                          boxShadow: active
                            ? 'inset 0 0 0 1.5px var(--cth-ink-500)'
                            : 'inset 0 0 0 1px var(--cth-ink-100)',
                          fontFamily: 'var(--cth-font-ui)', fontSize: 12,
                          color: 'var(--cth-ink-900)', cursor: 'pointer', border: 'none',
                          display: 'inline-flex', alignItems: 'center', gap: 6
                        }}
                      >
                        <ProviderLogo provider={p.id} size={14} />
                        {p.labelKey ? t(p.labelKey) : p.label}
                      </button>
                    );
                  })}
                </div>
              </Row>
  );
  const modelRow = preset.supportsModel && (
                <Row label={t('addAgent.model')}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(() => {
                      const known = modelsForProvider(provider);
                      const listed = model && !known.some((m) => m.id === model)
                        ? [...known, { id: model, label: t('editAgent.modelCurrent', { model }) }]
                        : known;
                      return visibleModels(listed, model, showOlderModels).shown;
                    })().map((m) => {
                      const active = (model ?? '') === (m.id ?? '');
                      return (
                        <button
                          key={m.label}
                          type="button"
                          onClick={() => setModel(m.id)}
                          title={m.id ?? t('addAgent.cliDefaultModel')}
                          style={{
                            padding: '3px 8px 1px',
                            background: active ? `var(--cth-${accent}-light)` : 'var(--cth-cream-100)',
                            boxShadow: active
                              ? 'inset 0 0 0 1.5px var(--cth-ink-500)'
                              : 'inset 0 0 0 1px var(--cth-ink-100)',
                            fontFamily: 'var(--cth-font-ui)', fontSize: 12,
                            color: 'var(--cth-ink-900)', cursor: 'pointer', border: 'none'
                          }}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                    <OlderModelsToggle
                      open={showOlderModels}
                      hidden={visibleModels(modelsForProvider(provider), model, showOlderModels).hidden}
                      hasOlder={modelsForProvider(provider).some((m) => m.legacy === true)}
                      onToggle={() => setShowOlderModels((v) => !v)}
                    />
                  </div>
                </Row>
  );
  // Account picker's disabled state (t-480 claude / t-676 codex): zero accounts
  // in the family — render the row disabled, not hidden. Options live inline in
  // the row: the CLI's own login first ("Cuenta 1" for Claude, the global
  // ~/.codex for Codex), then the named accounts (profiles from config, codex
  // dirs from the fs).
  const accountPickerDisabled = provider === 'codex' ? codexAccountNames.length === 0 : (config?.claudeProfiles ?? []).length === 0;
  const accountRow = (isClaudeProvider(provider) || provider === 'codex') && (
                <Row label={t('addAgent.account')}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {(provider === 'codex'
                      ? [{ id: undefined, label: codexAccountInfo.default?.label ?? t('addAgent.accountDefaultCodex'), identity: codexAccountInfo.default?.identity }, ...codexAccountNames.map((n) => ({ id: n, label: codexAccountInfo[n]?.label ?? n, identity: codexAccountInfo[n]?.identity }))]
                      // t-2116: an explicit sentinel, not undefined — see ACCOUNT_DEFAULT's
                      // doc comment. Picking this must never fall back to defaultClaudeProfileId.
                      : [{ id: ACCOUNT_DEFAULT, label: t('addAgent.accountDefault') }, ...(config?.claudeProfiles ?? [])]
                    ).map((p) => {
                      // t-2116: `undefined` (a legacy agent that pre-dates ACCOUNT_DEFAULT, or
                      // codex's own "default" option, which still uses `undefined`) and the
                      // Claude picker's explicit ACCOUNT_DEFAULT sentinel must highlight the
                      // SAME button, or a never-yet-re-saved agent shows nothing selected.
                      const active = (account ?? ACCOUNT_DEFAULT) === (p.id ?? ACCOUNT_DEFAULT);
                      return (
                        <button
                          key={p.id ?? '__default__'}
                          type="button"
                          disabled={accountPickerDisabled}
                          onClick={() => setAccount(p.id)}
                          className="cth-hoverable"
                          style={{
                            padding: '3px 8px 1px',
                            background: active ? `var(--cth-${accent}-light)` : 'var(--cth-cream-100)',
                            boxShadow: active
                              ? 'inset 0 0 0 1.5px var(--cth-ink-500)'
                              : 'inset 0 0 0 1px var(--cth-ink-100)',
                            fontFamily: 'var(--cth-font-ui)', fontSize: 12,
                            color: accountPickerDisabled ? 'var(--cth-ink-300)' : 'var(--cth-ink-900)',
                            cursor: accountPickerDisabled ? 'default' : 'pointer',
                            border: 'none',
                            opacity: accountPickerDisabled ? 0.6 : 1
                          }}
                        >
                          {shownAccountLabel(p, t)}
                        </button>
                      );
                    })}
                  </div>
                </Row>
  );
  // t-2116 (kev5): resolve a Claude account id (or undefined) to the picker's {label}
  // shape, for shownAccountLabel — shared by the mismatch note below and save()'s restart
  // confirm. A function declaration (hoisted), not a const: save() above closes over it
  // before this line runs, same as every other helper here does.
  function accountLabelFor(id: string | undefined): { id?: string; label: string } {
    return id ? (config?.claudeProfiles ?? []).find((p) => p.id === id) ?? { label: t('addAgent.accountDefault') } : { label: t('addAgent.accountDefault') };
  }
  // t-2116 (kev5): the account the PROCESS is actually running (registry.json at spawn
  // time) vs the roster's own record — a mismatch means an edit never got applied (an
  // old manual save before this card, or a declined restart-now below). Compared against
  // `agent.account` (the roster), not the in-progress picker `account`, on purpose: this is
  // "is there already a pending mismatch", independent of whatever the human is editing now.
  const accountMismatch = isClaudeProvider(provider) && !!agent.ptyId
    && (runningAccount ?? ACCOUNT_DEFAULT) !== (agent.account ?? ACCOUNT_DEFAULT);
  const accountMismatchNote = accountMismatch && (
              <span style={{ fontSize: 12, color: 'var(--cth-coral)', lineHeight: '16px' }}>
                {t('editAgent.accountMismatch', { running: shownAccountLabel(accountLabelFor(runningAccount), t) })}
              </span>
  );
  const restartErrorNote = restartError && (
              <span style={{ fontSize: 12, color: 'var(--cth-coral)', lineHeight: '16px' }}>{restartError}</span>
  );
  const engineNote = (
              <span style={{ fontSize: 12, color: 'var(--cth-ink-500)', lineHeight: '16px' }}>
                {t('editAgent.engineNote')}
              </span>
  );
  const briefingSection = (
            <Section label={t('addAgent.sections.briefing.label')} hint={t('addAgent.sections.briefing.hint')}>
              <Row label={t('addAgent.description')}>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('editAgent.descriptionPlaceholder')}
                  style={inputStyle}
                />
              </Row>

              <Row label={t('addAgent.goal')}>
                <textarea
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder={t('addAgent.goalPlaceholder')}
                  rows={4}
                  style={{ ...inputStyle, fontFamily: 'var(--cth-font-ui)', resize: 'vertical', minHeight: 200 }}
                />
              </Row>
            </Section>
  );

  // t-482 (0.5.2 parity, Jim's G7): under Pro, Edit shows the agent's Workspace as it is today, READ-ONLY: text in
  // Row labels, no control (nothing to focus, nothing that save sends). The project, the folder it runs in (its
  // worktree when isolated) and git isolation. Changing them is a later, separate step: a folder only applies on
  // the next respawn, like the engine. Office's dialog (shared) does not draw it.
  const workspaceSection = (
            <Section label={t('addAgent.sections.workspace.label')} hint={t('editAgent.workspaceHint')}>
              <Row label={t('addAgent.project')}>
                <span data-workspace-project style={readOnlyValue}>{agent.project}</span>
              </Row>
              <Row label={t('editAgent.runsIn')}>
                <span data-workspace-cwd style={{ ...readOnlyValue, fontFamily: 'var(--cth-font-mono)', fontSize: 13, overflowWrap: 'anywhere' }}>{agent.cwd}</span>
              </Row>
              <Row label={t('addAgent.gitIsolation')}>
                <span data-workspace-isolation={agent.worktreePath ? 'on' : 'off'} style={readOnlyValue}>
                  {agent.worktreePath ? t('editAgent.isolationOn') : t('editAgent.isolationOff')}
                </span>
              </Row>
            </Section>
  );

  // t-558 (Nicolás's markup): under Pro, MODEL, ACCOUNT and the engine note sit in the right
  // column, level with PROVIDER, so the dialog scrolls less. In a narrow window the grid is
  // one column, in the same order, so nothing is cut off. Office keeps its layout exactly.
  const viewportWidth = useViewportWidth();
  const proLayout = skin === 'professional' ? (viewportWidth >= PRO_TWO_COLUMN_MIN_VW ? 'two' : 'one') : null;
  const proColumns = proLayout === 'two' ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)';
  const at = (column: string, row: string): CSSProperties =>
    proLayout === 'two' ? { gridColumn: column, gridRow: row, minWidth: 0 } : { gridColumn: '1', minWidth: 0 };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0,
        background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.6)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 500
      }}
    >
      {/* Same box as Add Agent (940 / 95vw / min(720px, 80vh), gap 12). They are
          the two halves of one job — describe an agent — and a tall narrow
          dialog next to a wide one reads as two unrelated screens. Kept in step
          with AddAgentModal's column by test/edit-agent-twin.test.cjs (t-468 #9). */}
      <div onClick={(e) => e.stopPropagation()} style={{ width: 940, maxWidth: '95vw' }}>
        <PixelPanel variant="dialog" title={t('editAgent.title')} style={{ padding: 16 }} noPadding>
          <div style={{
            display: 'flex', flexDirection: 'column', gap: 12,
            padding: 16, height: 'min(720px, 80vh)', overflowY: 'auto'
          }}>
            {/* Two columns so the extra width is used rather than padded.
                Identity and Engine are short field lists; Briefing is free
                text and takes the taller side. minHeight keeps the dialog from
                collapsing into a wide thin strip on a small form. */}
            {/* flexShrink 0 (t-479): the column above has a fixed height, and an
                explicit minHeight replaces a flex item's "never smaller than its
                content" minimum — so when the fields outgrew the frame this grid
                shrank to 260px, its content spilled out, and the footer's cancel
                was drawn over the engine restart note (Nicolás's 0.4.6
                screenshot). Now the grid keeps its height and the column scrolls. */}
            {proLayout ? (
              <div data-edit-layout={proLayout} style={{
                display: 'grid', gridTemplateColumns: proColumns,
                columnGap: 16, rowGap: 10, alignItems: 'start', minHeight: 260, flexShrink: 0
              }}>
                <div style={at('1', '1')}>{identitySection}</div>
                <div style={{ ...at('1 / -1', '2'), marginTop: 4 }}>
                  <SectionHeader label={t('addAgent.sections.engine.label')} hint={t('editAgent.engineHint')} />
                </div>
                <div style={at('1', '3')}>{providerRow}</div>
                <div data-edit-engine-right style={{ ...at('2', '3'), display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {modelRow}
                  {accountRow}
                  {accountMismatchNote}
                  {restartErrorNote}
                  {engineNote}
                </div>
                <div style={at('2', '1')}>{briefingSection}</div>
                <div data-edit-workspace-cell style={{ ...at('1 / -1', '4'), marginTop: 4 }}>{workspaceSection}</div>
              </div>
            ) : (
            <div style={{
              display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 16, alignItems: 'start', minHeight: 260, flexShrink: 0
            }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
            {identitySection}

            <Section label={t('addAgent.sections.engine.label')} hint={t('editAgent.engineHint')}>
              {providerRow}

              {modelRow}

              {accountRow}

              {accountMismatchNote}

              {restartErrorNote}

              {engineNote}
            </Section>

              </div>
              <div style={{ minWidth: 0 }}>
            {briefingSection}
              </div>
            </div>
            )}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 'auto' }}>
              <PixelButton variant="ghost" size="md" disabled={restarting} onClick={onClose}>{t('common.cancel')}</PixelButton>
              <div style={{ flex: 1 }} />
              <PixelButton variant="primary" size="md" disabled={restarting} onClick={save}>
                {restarting ? t('common.restarting') : t('editAgent.saveChanges')}
              </PixelButton>
            </div>
          </div>
        </PixelPanel>
      </div>
    </div>
  );
}

/** t-482: a read-only value in Edit's Workspace section (text, not a control). */
const readOnlyValue: CSSProperties = { fontFamily: 'var(--cth-font-ui)', fontSize: 14, color: 'var(--cth-ink-900)', padding: '2px 0' };

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '6px 8px 4px',
  background: 'var(--cth-paper-100)',
  border: 'none',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
  fontFamily: 'var(--cth-font-ui)',
  fontSize: 16,
  color: 'var(--cth-ink-900)',
  outline: 'none',
  boxSizing: 'border-box'
};

function Section({
  label,
  hint,
  children
}: {
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <SectionHeader label={label} hint={hint} />
      {children}
    </div>
  );
}

/** t-558: a section's label + hint on their own (the Pro engine header spans both columns). */
function SectionHeader({ label, hint }: { label: string; hint: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
      <span style={{
        fontFamily: 'var(--cth-font-display)',
        fontSize: 9, lineHeight: '12px',
        color: 'var(--cth-ink-900)',
        textTransform: 'uppercase'
      }}>{label}</span>
      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{hint}</span>
    </div>
  );
}

/** t-558: below this viewport width the Pro layout is one column (a 400-600px window). */
export const PRO_TWO_COLUMN_MIN_VW = 720;

function useViewportWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{
        fontFamily: 'var(--cth-font-display)',
        fontSize: 8, lineHeight: '12px',
        color: 'var(--cth-ink-700)',
        textTransform: 'uppercase'
      }}>{label}</span>
      {children}
    </label>
  );
}
