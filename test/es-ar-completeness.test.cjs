// t-590 (Jim): es-AR must not leave user copy in English. A value that still
// equals its en.json counterpart is either (1) not translated yet — a bug — or
// (2) deliberately English (a proper noun, a product field the user must type or
// recognise, an acronym, a unit, a symbol, or an interpolation-only format
// string). Case (2) is enumerated in ALLOWED_IDENTICAL by key path, so "kept
// English on purpose" is a reviewed decision, not an accident. This test FAILS
// the moment a NEW es-AR value equals en without being on that list — an
// untranslated string slipped in.
//
// Complements locale-parity.test.cjs, which checks the key TREE and never the
// values. Keep GREEN. To add a key here you must have LOOKED at why it stays
// English (see research/munder-difflin/t590-es-gaps-jim.md, section a.2). Do not
// add a key just to silence the test — translate the string instead.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
const read = (code) => JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8'));

/** Every leaf, dotted: `settings.general.homeFolder` -> value. */
function flat(node, prefix = '') {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return { [prefix]: node };
  return Object.assign({}, ...Object.entries(node).map(([k, v]) => flat(v, prefix ? `${prefix}.${k}` : k)));
}

// Keys allowed to keep the English value: proper nouns / brands, product fields
// the user types or recognises (Bot token, Signing secret, Slack menu labels),
// acronyms (IDE, git, URL, ID, DIFF/IMG/REV), units (tok, USD, min), symbols
// (…, —, ✕), interpolation-only format strings, product terms es-AR keeps by
// convention (skills, Prompt, Free Flow, Webhooks, issues), and words that are
// identical in Spanish (General, Color, terminal, monitor, auto, Plan,
// experimental, Director, ok). See t590-es-gaps-jim.md (a.2).
const ALLOWED_IDENTICAL = new Set([
  // t-2138: the Codex account-pool reorder buttons are arrows in every language.
  'settings.codexAccounts.poolUp', 'settings.codexAccounts.poolDown',
  // t-889: an IPv4 example in a placeholder box. The same four digits in every locale on
  // purpose — translating an address would make it a wrong address.
  'teams.pairByAddressHostPlaceholder',
  // t-798: both are used verbatim in Argentine Spanish. "Tokens" is the word the app already
  // uses everywhere (common.tokens), and "USD" is a currency code, not a word to translate.
  'teams.offload.tokens',
  'teams.offload.usd',
  'themeTitles.friends', // t-590n S15: released under its English title in this market (show-titles.json)
  'themeTitles.brooklyn99',
  'themeTitles.siliconvalley',
  'themeTitles.hogwarts',
  'cafeteria.exchange.12.1', // god-oscar-pause-001: a cafeteria pause beat, '...' in every locale (t-590 S13)
  'cafeteria.exchange.26.1',
  'addAgent.color',
  'addAgent.namePlaceholder',
  'agentDetail.ide',
  'agentDetail.ok',
  'agentDetail.opening',
  'commandBar.skill',
  'commandCenter.agentCard.prompt',
  'commandCenter.ctx',
  'commandCenter.deliveryAuto',
  'commandCenter.fleetRate',
  'commandCenter.fleetTokens',
  'commandCenter.ide',
  'commandCenter.issues',
  'commandCenter.logMessage',
  'commandCenter.statCards.breakerOk',
  'commandCenter.statCards.budgetValue',
  'commandCenter.tabs.floor',
  'commandCenter.tabs.skills',
  'commandCenter.tabs.terminal',
  'common.tokens',
  'costHud.tok',
  'costHud.usd',
  'floorBackup.accountMatched',
  'gitTab.sectionLog',
  'idePanel.diff',
  'idePanel.img',
  'idePanel.rev',
  'inboxScreen.repeatCount', // "{{count}}×" — pure interpolation + symbol, same convention as fleetTokens
  'integrations.failed',
  'kanban.listId',
  'knightRider.roles.director',
  'mainUi.scmAstralUnavailableDetail', // t-2036: "{{reason}}" — pure interpolation, same convention as floorBackup.accountMatched
  'mcpDefaults.toggleNote',
  'officeTheme.experimental',
  'onboarding.providerBlurb.antigravity',
  'onboarding.providerBlurb.claude',
  'onboarding.providerBlurb.codex',
  'onboarding.providerBlurb.gemini',
  'realtimeToggle.connecting',
  'schedulesSection.prompt',
  'settings.accounts.plan',
  'settings.autonomy.budgetEquals',
  'settings.connections.botToken',
  'settings.connections.signingSecret',
  'settings.connections.signingSecretPlaceholder',
  'settings.connections.slack',
  'settings.connections.url',
  'settings.nav.general',
  'settings.voice.freeFlow',
  'settingsHero.localLabel',
  'setupPanel.docs',
  'sidebar.git',
  'sidebar.terminal',
  'skillsTab.badgeSkill',
  'skillsTab.localBadge', // t-616: 'local' is the same word in Spanish
  'skillsTab.apache2Badge', // t-616: a license name, not translated (like MIT elsewhere)
  'teams.roleNormal', // t-651: 'Normal' is spelled and means the same in Spanish (see officeTheme.experimental above)
  'teams.detailHost', // t-651: networking 'host' is kept as-is in Argentine tech usage, same convention as settings.connections.url
  'pairingConfirm.osLinux', // t-651: an OS product name, never translated (t590-english-literal-guard requires it route through t() anyway)
  'pairingConfirm.osWindows', // t-651: same as osLinux
  'toolWaterfall.barOk',
  'triggerHistory.sectionWebhooks',
  'triggersTab.channelSlack',
  'triggerHistory.sectionSlack',  // t-588s S2: product name, same convention
  'triggersTab.channelWebhooks',
  'triggersTab.filterWebhooks',
  'triggersTab.webhooks',
  'triggersUi.min',
  'webhooksSection.summary',
  'weekly.initials.sat', // 'S': sábado and Saturday share the initial
  'weekly.listSep', // ', ' — punctuation, the same in Spanish
  'workersTab.base',
  'workersTab.tokens',
]);

test('es-AR: no untranslated leftovers outside the allowlist', () => {
  const en = flat(read('en'));
  const es = flat(read('es-AR'));
  const offenders = [];
  for (const [k, v] of Object.entries(en)) {
    if (typeof v !== 'string' || v.trim() === '') continue;
    if (es[k] === v && !ALLOWED_IDENTICAL.has(k)) offenders.push(k);
  }
  assert.deepEqual(
    offenders,
    [],
    `es-AR still equals English on ${offenders.length} key(s) not in the allowlist:\n` +
      offenders.map((k) => `  ${k} = ${JSON.stringify(en[k])}`).join('\n'),
  );
});
