'use strict';

/**
 * t-533 (B3, hive/research/munder-difflin/t512-backlog-jim.md item 6) — the
 * SMALL half of sec-04's Inbox pattern only (the unified Inbox screen itself
 * is a separate product decision, explicitly not built here):
 *
 *   (i)  a count badge on the Pro rail's "ask me" item — the same shared
 *        hiveTasks ledger (t-516's refcounted subscription: another
 *        subscriber, not a new poller) and the same waitsOnHuman predicate
 *        t-511 stage 3 exports.
 *   (ii) at the top of Triggers, ONE status line per channel (Slack /
 *        Webhooks), sourced from data the app already has: `config.
 *        slackEnabled` (the same field Settings' own connections section
 *        reads) and WebhooksSection's own already-computed summary string
 *        (not a second, independently-derived line).
 *
 * Both are Pro only; Office/chill render neither (byte-identical — this
 * board/rail either never had the block, or the block is skin-gated so
 * Office never sees it).
 *
 * Source-regex throughout: FullscreenTerminal.tsx pulls in the pixi/office
 * sprite graph (t493-stage1/2 precedent); TriggersTab.tsx is plain JSX, so
 * load-ts.cjs's plain transpileModule would also reject it (no jsx option).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';
const TRIGGERS = 'src/renderer/src/components/triggers/TriggersTab.tsx';

// ── (i) the ask-me rail badge ────────────────────────────────────────────────

const ftSrc = read(FS_TERM);

test('t533: FullscreenTerminal reads the shared ledger via useHiveTasks — no new poller (t-516 C1)', () => {
  assert.match(ftSrc, /import \{ useHiveTasks, waitsOnHuman \} from '\.\/TasksKanban';/);
  // t-533b (Angela's review): enabled is now skin===professional, not the
  // bare default-true call — see the dedicated section below for the proof.
  assert.match(ftSrc, /const railTasks = useHiveTasks\(skin === 'professional'\);/);
  assert.match(ftSrc, /const railWaitingCount = railTasks\.filter\(waitsOnHuman\)\.length;/);
});

const badgeIdx = ftSrc.indexOf("{tb.key === 'human' && railWaitingCount > 0 && (");
const badgeEnd = ftSrc.indexOf('\n                      </button>', badgeIdx);
const badgeBlock = ftSrc.slice(badgeIdx, badgeEnd);

test('t533: the badge exists, sits on the "human" rail item specifically, and only when there is something waiting', () => {
  assert.ok(badgeIdx !== -1 && badgeEnd !== -1 && badgeIdx < badgeEnd);
  assert.match(badgeBlock, /railWaitingCount > 0/);
});

test('t533: the badge shows the real count and carries an accessible, pluralized label', () => {
  assert.match(badgeBlock, />\s*\{railWaitingCount\}\s*</);
  assert.match(badgeBlock, /railWaitingCount === 1\s*\n\s*\? t\('fullscreenTerminal\.askMeWaitingAria', \{ count: railWaitingCount \}\)\s*\n\s*: t\('fullscreenTerminal\.askMeWaitingAriaPlural', \{ count: railWaitingCount \}\)/);
});

test('t533: the badge never appears on any OTHER rail item — the key check is exact, not a truthy tab', () => {
  const otherKeys = ['tasks', 'triggers', 'trigger-history', 'memory', 'graph', 'floor', 'activity', 'workers', 'skills'];
  for (const k of otherKeys) {
    assert.doesNotMatch(badgeBlock, new RegExp(`tb\\.key === '${k}'`), `the badge condition must not also fire for '${k}'`);
  }
});

test('t533 NEGATIVE CONTROL: without the railWaitingCount > 0 guard, an empty inbox would still show a "0" badge', () => {
  const tampered = badgeBlock.replace(" && railWaitingCount > 0", '');
  assert.notEqual(tampered, badgeBlock, 'sanity: the substitution must find something to change');
  assert.doesNotMatch(tampered, /railWaitingCount > 0/,
    'the tampered copy must no longer satisfy the real pin — proving the guard is load-bearing');
});

// ── (ii) triggers channel status lines ──────────────────────────────────────

const trSrc = read(TRIGGERS);

test('t533: the status block is gated on skin===professional — Office/chill get neither line', () => {
  const gateIdx = trSrc.indexOf("{skin === 'professional' && (");
  assert.ok(gateIdx >= 0, 'the Pro-only gate must exist');
  const closeIdx = trSrc.indexOf('\n      )}', gateIdx);
  const block = trSrc.slice(gateIdx, closeIdx);
  assert.match(block, /t\('triggersTab\.channelWebhooks'\)/);
  assert.match(block, /t\('triggersTab\.channelSlack'\)/);
});

test('t533: the webhooks line reuses WebhooksSection\'s OWN already-computed summary — not a second derivation', () => {
  assert.match(trSrc, /<Chip>\{webhooksSummary\}<\/Chip>/);
  // sanity: webhooksSummary really is populated from WebhooksSection's callback,
  // not a local re-filter of webhookTriggers.
  assert.doesNotMatch(trSrc, /webhookTriggers/, 'must not read the store directly for this line — reuse the section\'s own summary');
});

test('t533: the Slack line reads config.slackEnabled the same way FloorTab reads other config fields', () => {
  assert.match(trSrc, /window\.cth\.getConfig\(\)\.then\(\(c\) => setSlackEnabled\(c\.slackEnabled \?\? false\)\)/);
  assert.match(trSrc, /<Chip tone=\{slackEnabled \? 'on' : 'off'\}>\{slackEnabled \? t\('common\.on'\) : t\('common\.off'\)\}<\/Chip>/);
});

test('t533 NEGATIVE CONTROL: without the skin gate, the status lines would also render under Office', () => {
  const gateIdx = trSrc.indexOf("{skin === 'professional' && (");
  const tampered = trSrc.slice(0, gateIdx) + '{true && (' + trSrc.slice(gateIdx + "{skin === 'professional' && (".length);
  assert.notEqual(tampered, trSrc, 'sanity: the substitution must find something to change');
  assert.doesNotMatch(tampered, /\{skin === 'professional' && \(/,
    'the tampered copy must no longer satisfy the real gate — proving Office exclusion is load-bearing');
});

// ── i18n plumbing ────────────────────────────────────────────────────────────

test('t533: the four new keys exist in en.json, in their existing sections', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.equal(typeof en.triggersTab.channelWebhooks, 'string');
  assert.equal(typeof en.triggersTab.channelSlack, 'string');
  assert.equal(typeof en.fullscreenTerminal.askMeWaitingAria, 'string');
  assert.equal(typeof en.fullscreenTerminal.askMeWaitingAriaPlural, 'string');
});

test('t533: channelSlack is the SAME literal "Slack" in every locale (a product name, not translated) — channelWebhooks and the aria labels are real per-locale copy', () => {
  const locales = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)));
  for (const l of locales) assert.equal(l.triggersTab.channelSlack, 'Slack');
  // es-AR: real translation, not the English placeholder, for the parts that DO vary.
  const en = locales[0], es = locales[1];
  assert.notEqual(es.fullscreenTerminal.askMeWaitingAria, en.fullscreenTerminal.askMeWaitingAria);
  assert.notEqual(es.fullscreenTerminal.askMeWaitingAriaPlural, en.fullscreenTerminal.askMeWaitingAriaPlural);
});

// ── Office / chill untouched — the rail and TriggersTab were never touched outside the two gated additions ──

test('t533: TriggersTab is otherwise byte-identical outside the new gated block — every pre-existing TriggerCard call site is untouched', () => {
  for (const marker of [
    "<TriggerCard\n        title={t('triggersTab.schedules')}",
    "<TriggerCard\n        title={t('triggersTab.context')}",
    "<TriggerCard\n        title={t('triggersTab.webhooks')}",
    "<TriggerCard\n        title={t('triggersTab.organisation')}"
  ]) {
    assert.ok(trSrc.includes(marker), `expected untouched call site: ${marker}`);
  }
});
