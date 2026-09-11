/**
 * Command reference for Moonshot's Kimi Code CLI (`kimi`).
 *
 * Same shape as the Claude/Codex/Grok references so the Command Center and the
 * generated hive command guide can render provider-native commands.
 *
 * SOURCE, AND WHY IT IS STATED. Every row below is transcribed from the vendor's
 * own slash-command reference — moonshotai.github.io/kimi-code/en/reference/
 * slash-commands, read 2026-09-11 — which is the page the preset already links as
 * docsUrl. Nothing here is inferred from another CLI's habits, and nothing was
 * obtained by running `kimi`: this floor does not execute it. The descriptions
 * follow the vendor's wording; the groups are the vendor's own section headings,
 * so a reader can find any row on that page rather than trusting this file.
 *
 * WHAT IS DELIBERATELY ABSENT:
 *   - No `kind: 'cli'` rows. The other references mix slash commands with flags;
 *     kimi's flags were not checked against a vendor CLI reference in this pass,
 *     and a half-verified flag is the thing this file exists to avoid. The flags
 *     the harness itself depends on (`--auto`, `-p`/`--prompt`, `--agent-file`)
 *     are measured and documented on the preset, where they are load-bearing.
 *   - No invented `usage` examples. `usage` appears only where the reference
 *     itself shows an argument form.
 *   - `/tower` is mentioned elsewhere in the docs bundle but is NOT on the
 *     reference page, so it is not here. The page lists `/swarm` for that.
 *
 * A NOTE FOR WHOEVER TOUCHES providerAutomation.ts NEXT: its kimi entry cites a
 * "Moonshot kimi-cli slash-command reference" whose facts disagree with this page
 * on two points — see the report for t-419. kimi-cli and kimi-code are not the
 * same product, and `kimi` is the binary this preset spawns.
 */
import type { CmdGroup } from './claudeCommands';

export const KIMI_COMMAND_GROUPS: CmdGroup[] = [
  {
    title: 'SESSION',
    items: [
      { cmd: '/new', kind: 'slash', desc: 'Start a fresh session, discarding the current context.' },
      { cmd: '/fork', kind: 'slash', desc: 'Fork a new session from the current one, preserving the full conversation history.' },
      { cmd: '/sessions', kind: 'slash', desc: 'Browse historical sessions and switch to / restore one.' },
      { cmd: '/compact', kind: 'slash', desc: 'Compact the current conversation context to free up token usage.' },
      { cmd: '/undo', kind: 'slash', desc: 'Undo recent prompts from the active context.' },
      { cmd: '/title', kind: 'slash', desc: 'Display or set the current session title (max 200 characters).' },
      { cmd: '/tasks', kind: 'slash', desc: 'Browse the background task list.' },
      { cmd: '/reload', kind: 'slash', desc: 'Reload the current session and apply the latest configuration settings.' },
      { cmd: '/add-dir', kind: 'slash', desc: 'Add an extra workspace directory to the current session.' },
      { cmd: '/init', kind: 'slash', desc: 'Analyze the current codebase and generate AGENTS.md.' },
      { cmd: '/exit', kind: 'slash', desc: 'Exit Kimi Code CLI.' }
    ]
  },
  {
    title: 'MODELS & PERMISSIONS',
    items: [
      { cmd: '/model', kind: 'slash', desc: 'Switch the LLM model used in the current session.' },
      { cmd: '/secondary-model', kind: 'slash', desc: 'Pick the default model for subagents.' },
      { cmd: '/permission', kind: 'slash', desc: 'Select a permission mode.' },
      { cmd: '/yolo', kind: 'slash', desc: 'Open the permission mode list with Ask When Needed preselected.' },
      { cmd: '/auto', kind: 'slash', desc: 'Open the permission mode list with Never Ask preselected.' },
      { cmd: '/provider', kind: 'slash', desc: 'Open the interactive provider manager to view, add, and remove configured providers.' },
      { cmd: '/login', kind: 'slash', desc: 'Select an account or platform and log in: Kimi Code uses OAuth device-code flow; Kimi Platform uses API key login.' },
      { cmd: '/logout', kind: 'slash', desc: 'Clear credentials for the currently selected account.' }
    ]
  },
  {
    title: 'MODES & RUN CONTROL',
    items: [
      { cmd: '/plan', kind: 'slash', desc: 'Toggle Plan mode, or pass on/off explicitly to force the setting.', usage: '/plan on' },
      { cmd: '/plan clear', kind: 'slash', desc: 'Clear the current plan.' },
      { cmd: '/swarm', kind: 'slash', desc: 'Turn swarm mode on or off without sending a prompt.', usage: '/swarm on' },
      { cmd: '/swarm <task>', kind: 'slash', desc: 'Turn swarm mode on, then send a task as a normal prompt.' },
      { cmd: '/btw', kind: 'slash', desc: 'Open a side conversation in a forked sub-agent without affecting the current main-agent turn.' }
    ]
  },
  {
    title: 'AUTONOMOUS GOAL',
    items: [
      { cmd: '/goal', kind: 'slash', desc: 'Start or manage an autonomous goal. With no argument (or `status`), show the current goal, its status, elapsed time, turn count and token count.' },
      { cmd: '/goal pause', kind: 'slash', desc: 'Pause an active goal and keep it.' },
      { cmd: '/goal resume', kind: 'slash', desc: 'Resume a paused or blocked goal.' },
      { cmd: '/goal cancel', kind: 'slash', desc: 'Remove the current goal.' },
      { cmd: '/goal replace <objective>', kind: 'slash', desc: 'Replace the saved goal with a new objective.' },
      { cmd: '/goal next <objective>', kind: 'slash', desc: 'Queue an upcoming goal for this session.' },
      { cmd: '/goal next manage', kind: 'slash', desc: 'Open the upcoming-goal manager.' }
    ]
  },
  {
    title: 'STATUS & DIAGNOSTICS',
    items: [
      { cmd: '/help', kind: 'slash', desc: 'Show keyboard shortcuts and all available commands.' },
      { cmd: '/status', kind: 'slash', desc: 'Show the current session runtime state: version, model, working directory, permission mode, and so on.' },
      { cmd: '/usage', kind: 'slash', desc: 'Show token usage, context consumption, and quota information.' },
      { cmd: '/version', kind: 'slash', desc: 'Display the Kimi Code CLI version number.' },
      { cmd: '/mcp', kind: 'slash', desc: 'List MCP servers and their connection status in the current session.' },
      { cmd: '/plugins', kind: 'slash', desc: 'Open the interactive plugin manager.' },
      { cmd: '/feedback', kind: 'slash', desc: 'Submit feedback with optional diagnostic logs and codebase context.' }
    ]
  },
  {
    title: 'EXPORT & EDITOR',
    items: [
      { cmd: '/copy', kind: 'slash', desc: 'Copy the last assistant message to the clipboard.' },
      { cmd: '/export-md', kind: 'slash', desc: 'Export the current session as a Markdown file.' },
      { cmd: '/export-debug-zip', kind: 'slash', desc: 'Export the current session as a debug ZIP archive.' },
      { cmd: '/web', kind: 'slash', desc: 'Open the current session in the web UI.' },
      { cmd: '/editor', kind: 'slash', desc: 'Configure the external editor launched by Ctrl-G.' },
      { cmd: '/settings', kind: 'slash', desc: 'Open the settings panel inside the TUI.' },
      { cmd: '/theme', kind: 'slash', desc: 'Switch the terminal UI color theme.' },
      { cmd: '/reload-tui', kind: 'slash', desc: 'Reload only the tui.toml UI preferences.' },
      { cmd: '/experiments', kind: 'slash', desc: 'Open the experimental feature panel.' }
    ]
  },
  {
    title: 'SKILLS',
    items: [
      { cmd: '/skill:<name>', kind: 'slash', desc: 'Invoke a registered inline Skill; arguments after the name are passed to it.', usage: '/skill:commit "fix login" patch' },
      { cmd: '/sub-skill', kind: 'slash', desc: 'Discover and reorganize the local skill inventory into hierarchical sub-skill bundles.' },
      { cmd: '/mcp-config', kind: 'slash', desc: 'Configure MCP servers and handle MCP OAuth login.' },
      { cmd: '/update-config', kind: 'slash', desc: 'Inspect or edit config.toml and tui.toml.' },
      { cmd: '/custom-theme', kind: 'slash', desc: 'Create or edit a custom TUI color theme.' },
      { cmd: '/check-kimi-code-docs', kind: 'slash', desc: 'Answer Kimi Code product questions against the official docs.' },
      { cmd: '/import-from-cc-codex', kind: 'slash', desc: 'Import Claude Code and Codex instructions, skills, and MCP settings into Kimi Code.' }
    ]
  }
];
