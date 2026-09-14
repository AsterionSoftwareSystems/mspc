'use strict';

/**
 * KIMI HAD NO INSTALLER, SO THE WIZARD REFUSED TO MOVE ON WITH IT.
 * `classifyEngineAvailability` calls a missing engine with no install command
 * `not-installable`, `engineBlocksOnboarding` returns true for exactly that
 * state, and the message tells the user to go install it themselves.
 *
 * THE PACKAGE NAME WAS NOT GUESSED — and the answer was that there is no package.
 * The vendor's docs page (the one already linked from kimi's own preset,
 * moonshotai.github.io/kimi-code, read 2026-09-11) publishes a shell installer
 * and a PowerShell one, and no `npm install -g` at all. So the field is
 * `nativeInstallCommand` — "a SELF-CONTAINED installer that needs no Node/npm" —
 * and not `installCommand`, which the preset interface documents as the npm rung.
 * Three engines already take that shape for the same reason (claude, opencode,
 * cursor, the last with "Official install is a curl|bash script (not npm)"
 * written next to it).
 *
 * WHAT THIS DOES NOT PROVE: that the script installs a working kimi. That needs
 * running it, and kimi is not to be executed here. What is pinned is that the app
 * now HAS a rung to offer, that it is the vendor's own URL, and that its shape
 * satisfies the constraints the field itself states.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { AGENT_PROVIDER_PRESETS, installInfoForProvider } = loadTs('src/shared/agentProvider.ts');
const { toolCatalog } = loadTs('src/shared/toolCatalog.ts');
const {
  classifyEngineAvailability, engineBlocksOnboarding, engineAvailabilityBadgeKey
} = loadTs('src/shared/engineAvailability.ts');

/** What tools:status reports for an engine that is NOT on this machine. */
const missing = (id, platform = 'linux') => {
  const spec = toolCatalog().find((t) => t.id === `engine:${id}`);
  assert.ok(spec, `${id} must have a catalog row at all`);
  return [{ ...spec, installCommand: platform === 'win32' ? spec.install.win32 : spec.install.posix, found: false, path: null }];
};

test('a missing kimi is now installable, where it used to be a dead end', () => {
  for (const platform of ['linux', 'darwin', 'win32']) {
    const a = classifyEngineAvailability(missing('kimi', platform), 'kimi');
    assert.equal(a.state, 'installs-on-first-run', `${platform}: kimi still classifies as a dead end`);
    assert.equal(engineBlocksOnboarding(a), false, `${platform}: the wizard still refuses to continue with kimi`);
    assert.equal(engineAvailabilityBadgeKey(a), 'engineStatus.installsOnFirstRun');
  }
});

test('the control: an engine with no installer at all still classifies as a dead end', () => {
  // Without this the test above proves nothing — it could be reporting
  // 'installs-on-first-run' for every catalog row regardless of the presets.
  // `custom` is the obvious candidate and is the WRONG one: it has no catalog row
  // at all (no fixed binary to probe), so it can never reach this classifier.
  // grok, antigravity and qwen do have rows and still have no installer today.
  const noInstaller = AGENT_PROVIDER_PRESETS
    .filter((p) => !p.installCommand && !p.nativeInstallCommand)
    .map((p) => p.id)
    .filter((id) => toolCatalog().some((t) => t.id === `engine:${id}`));
  assert.ok(noInstaller.length > 0, 'no engine is left without an installer — the dead end is unreachable');
  for (const id of noInstaller) {
    const a = classifyEngineAvailability(missing(id), id);
    assert.equal(a.state, 'not-installable', `${id}: the dead-end state must still be reachable`);
    assert.equal(engineBlocksOnboarding(a), true, `${id}: and it must still block onboarding`);
  }
  assert.ok(!noInstaller.includes('kimi'), 'kimi must have left that group');
});

test('the rung is the vendor’s own installer, on both platforms', () => {
  const posix = installInfoForProvider('kimi', 'linux');
  const win = installInfoForProvider('kimi', 'win32');
  assert.equal(posix.command, undefined, 'there is no npm package — the npm rung must stay empty');
  assert.match(posix.nativeCommand, /^curl -fsSL https:\/\/code\.kimi\.com\/kimi-code\/install\.sh \| bash$/);
  assert.match(win.nativeCommand, /irm https:\/\/code\.kimi\.com\/kimi-code\/install\.ps1/);
  assert.equal(posix.docsUrl, 'https://moonshotai.github.io/kimi-code/',
    'the manual rung must still point at the page this was verified against');
});

test('every native installer obeys the constraints the field states', () => {
  const withNative = AGENT_PROVIDER_PRESETS.filter((p) => p.nativeInstallCommand);
  assert.ok(withNative.length > 1, 'more than one engine must use this field or the loop proves nothing');
  for (const p of withNative) {
    const { posix, win32 } = p.nativeInstallCommand;
    // "MUST contain no double-quotes: the Windows form is wrapped verbatim in
    // `cmd /d /s /c "…"`" — a quote there ends the command early.
    assert.doesNotMatch(win32, /"/, `${p.id}: a double quote in the win32 installer truncates it inside cmd /c "…"`);
    for (const [os, cmd] of [['posix', posix], ['win32', win32]]) {
      assert.ok(cmd.trim().length > 0, `${p.id}: an empty ${os} installer is worse than none`);
      // Trusted, hardcoded constants: an installer that reaches the network must
      // do it over https, or the rung is a downgrade attack with a progress bar.
      const url = cmd.match(/https?:\/\/\S+/);
      if (url) assert.match(url[0], /^https:\/\//, `${p.id}: ${os} installer fetches over plain http`);
    }
  }
});
