'use strict';

/**
 * t-521 (revives t-492; t512-backlog-jim.md items 8 + 9): consequence surfaces
 * say what they do, in one quiet line, and the Pro composer card says the
 * queue's rule (0.5.2 key-002 / sec-19).
 *
 * Two kinds of pin. (1) WIRING: each line is mounted where it belongs, behind
 * the ONE Pro gate, so Office renders nothing new. (2) TRUTH: each sentence is
 * a claim about a handler, so the handler's behaviour is pinned here too — if
 * the code stops doing what the line says, this suite goes red, not the user.
 * Delete-agent is NOT touched: its modal already states its effect (t-496).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const C = 'src/renderer/src/components/';
const locale = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`));
const get = (o, k) => k.split('.').reduce((x, p) => (x == null ? undefined : x[p]), o);

/** The body of `const <name> = async () => { ... };` or `function <name>(...) { ... }`. */
function body(src, opener) {
  const i = src.indexOf(opener);
  assert.ok(i >= 0, `${opener} must exist`);
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error(`unbalanced ${opener}`);
}

const KEYS = {
  'commandCenter.dispatchEffect': ['{{godName}}'],
  'quitWarning.warn.effect': [],
  'floorBackup.replaceEffect': [],
  'queueComposer.deliveryHint': ['{{name}}']
};

// ── (1) wiring ──────────────────────────────────────────────────────────────

test('the one Pro gate: professional shows the effect line, office never does', () => {
  const { showsProEffect } = loadTs('src/renderer/src/design/proEffect.ts');
  assert.equal(showsProEffect('professional'), true);
  assert.equal(showsProEffect('office'), false);
  const note = read(C + 'ProEffectNote.tsx');
  assert.match(note, /const skin = useAppSkin\(\);\s*if \(!showsProEffect\(skin\)\) return null;/,
    'ProEffectNote renders nothing unless the gate says so');
});

test('each consequence surface mounts its line through ProEffectNote (never a bare, ungated string)', () => {
  const sites = [
    ['CommandCenterPanel.tsx', "<ProEffectNote style={{ marginTop: 6 }}>{t('commandCenter.dispatchEffect', { godName })}</ProEffectNote>"],
    ['QuitWarningModal.tsx', "<ProEffectNote>{t('quitWarning.warn.effect')}</ProEffectNote>"],
    ['FloorBackupSection.tsx', "{mode === 'replace' && <ProEffectNote style={{ marginTop: 6 }}>{t('floorBackup.replaceEffect')}</ProEffectNote>}"]
  ];
  for (const [file, jsx] of sites) {
    const src = read(C + file);
    assert.ok(src.includes("import { ProEffectNote } from './ProEffectNote';"), `${file} imports the gate`);
    assert.equal(src.split(jsx).length - 1, 1, `${file} mounts its effect line exactly once, gated`);
    const key = jsx.match(/t\('([^']+)'/)[1];
    assert.equal(src.split(`'${key}'`).length - 1, 1, `${key} is used only inside the gated note`);
  }
});

test('each line sits next to the action it describes', () => {
  const cc = read(C + 'CommandCenterPanel.tsx');
  // t-559 S2: under Pro the dispatch box lives in the orchestrator card (Office's section,
  // where the note always rendered nothing, no longer carries it), so the line sits there,
  // beside the Send it describes.
  const sec = cc.slice(cc.indexOf('<div data-orchestrator-card'), cc.indexOf("t('commandCenter.agents')"));
  assert.ok(sec.includes("t('commandCenter.dispatchEffect'"), 'the dispatch line is inside the orchestrator card');
  assert.ok(sec.indexOf('onClick={dispatch}') !== -1 && sec.indexOf('onClick={dispatch}') < sec.indexOf("t('commandCenter.dispatchEffect'"), 'right after its Send');
  const quit = read(C + 'QuitWarningModal.tsx');
  const classic = quit.slice(quit.indexOf('The classic quit warning'));
  const note = classic.indexOf("t('quitWarning.warn.effect')");
  assert.ok(note > 0 && note < classic.indexOf("'quitWarning.warn.killAll'"), 'the quit line is in the classic warning, before the kill button');
  assert.ok(quit.indexOf("t('quitWarning.warn.effect')") > quit.indexOf('The classic quit warning'), 'not in the closing-time branch');
});

test('the composer hint is on the Pro card only, inside it, and Office has no fixed hint to begin with', () => {
  const src = read(C + 'MessageQueueComposer.tsx');
  // t-641 #1 (Nicolás): the hint left its own line at the foot of the card — the system
  // taskbar clipped it there — and is now INLINE in the control row, between voice and Send,
  // resolved through a single `deliveryHint` const. Same card, same `pro &&` gate, same key:
  // only the markup moved, so the shape pinned here moves with it.
  const decl = "const deliveryHint = t('queueComposer.deliveryHint', { name: agent.name });";
  assert.equal(src.split(decl).length - 1, 1, 'resolved once, into a const');
  const hint = '>{deliveryHint}</span>';
  assert.equal(src.split(hint).length - 1, 1, 'mounted once');
  const at = src.indexOf(hint);
  assert.ok(at > src.indexOf('<ComposerCard pro={pro}>') && at < src.indexOf('</ComposerCard>'), 'inside the card (sec-19)');
  assert.match(src.slice(Math.max(0, at - 420), at), /\{pro && \(/, 'behind `pro &&`');
  // Inline, but it must NOT grow: t-508 pins the card's edges by the empty flex spacer
  // (files, voice, spacer, send), so the hint sits BEFORE that spacer and is capped, and a
  // long locale ellipsizes instead of squeezing Send in a narrow window.
  assert.match(src.slice(Math.max(0, at - 460), at), /textOverflow: 'ellipsis'/, 'shrinks, never pushes Send out');
  assert.match(src.slice(Math.max(0, at - 460), at), /maxWidth: '60%'/, 'capped, so Send keeps its room');
  assert.ok(src.indexOf("{pro && <span style={{ flex: 1 }} />}", at) > at,
    "the t-508 spacer still follows the hint (files, voice, hint, spacer, send)");
  assert.equal(src.split("'queueComposer.deliveryHint'").length - 1, 1, 'no ungated use');
  assert.match(src, /const statusHint = queue\.length === 0\s*\?\s*null/,
    'the existing status hint only shows with a non-empty queue: nothing fixed existed in Office, so Pro-only is right');
});

// ── (2) truth: every sentence is pinned to its handler ─────────────────────

test('dispatch: only a request to god is sent (no card, no worker) — what dispatchEffect says', () => {
  const fn = body(read(C + 'CommandCenterPanel.tsx'), 'const dispatch = async () => {');
  assert.match(fn, /window\.cth\.hiveSend\(\s*\{ to: 'god', act: 'request'/);
  assert.equal((fn.match(/window\.cth\.\w+/g) || []).join(), 'window.cth.hiveSend', 'hiveSend is the only IPC it makes');
  assert.doesNotMatch(fn, /hiveAddTask|enqueueMessage|ptyWrite/, 'dispatch writes no card and types into no worker');
});

test("dispatch: a REJECTED hive:send (Kelly's review on 3603317, t-588w) is caught and surfaced via dispatchMsg, never an unhandled rejection", () => {
  const fn = body(read(C + 'CommandCenterPanel.tsx'), 'const dispatch = async () => {');
  assert.match(fn, /try \{[\s\S]*window\.cth\.hiveSend[\s\S]*\} catch \(e\) \{[\s\S]*setDispatchMsg\(t\('commandCenter\.dispatchFailed', \{ error: String\(e\) \}\)\);[\s\S]*\}/);
});

test('quit: teardownAndQuit stops every terminal and quits without waiting — what warn.effect says', () => {
  const fn = body(read('src/main/index.ts'), 'function teardownAndQuit(): void {');
  assert.match(fn, /ptyManager\.killAll\(\)/);
  assert.match(fn, /app\.quit\(\)/);
  assert.doesNotMatch(fn, /\bawait\b|closingTime\.start|setTimeout/, 'nothing in it waits for agents to save');
});

test('floor replace: a backup that is not written means apply never runs — what replaceEffect says', async () => {
  const { runFloorReplace } = loadTs('src/shared/floorPackage.ts');
  for (const backup of [async () => ({ ok: false, error: 'disk full' }), async () => ({ ok: true }), async () => { throw new Error('EACCES'); }]) {
    let applied = false;
    const r = await runFloorReplace({ backup, apply: () => { applied = true; } });
    assert.equal(r.ok, false);
    assert.equal(applied, false, 'nothing on the floor changes');
  }
  let applied = false;
  const r = await runFloorReplace({ backup: async () => ({ ok: true, path: '/b.json' }), apply: () => { applied = true; } });
  assert.equal(r.ok, true); assert.equal(applied, true, 'control: a written backup does apply');
});

test('composer: delivery is gated exactly as deliveryHint says (free delivers; mid-turn and an open prompt hold)', () => {
  const { canDeliverToAgent } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
  const Q = 12000;
  assert.equal(canDeliverToAgent('idle', null, Q), true);
  assert.equal(canDeliverToAgent('looping', Q, Q), true, 'a quiet loop is free');
  for (const s of ['working', 'thinking']) assert.equal(canDeliverToAgent(s, 10 * Q, Q), false, `${s} = mid-turn holds`);
  for (const s of ['waiting', 'blocked']) assert.equal(canDeliverToAgent(s, 10 * Q, Q), false, `${s} = an open prompt holds`);
  assert.equal(canDeliverToAgent('looping', Q - 1, Q), false);
});

test('delete agent is already covered by its own modal, so t-521 adds nothing there', () => {
  const en = locale('en');
  assert.match(get(en, 'deleteAgent.stopsFirst'), /nothing is deleted/);
  assert.ok(!read(C + 'DeleteAgentModal.tsx').includes('ProEffectNote'));
});

// ── i18n ────────────────────────────────────────────────────────────────────

test('the four strings exist in every locale with their placeholders; es-AR is translated, ar/zh-CN carry English (pending)', () => {
  const en = locale('en'); const es = locale('es-AR');
  for (const [k, ph] of Object.entries(KEYS)) {
    for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
      const v = get(locale(l), k);
      assert.equal(typeof v, 'string', `${l} ${k}`);
      for (const p of ph) assert.ok(v.includes(p), `${l} ${k} keeps ${p}`);
    }
    assert.notEqual(get(es, k), get(en, k), `es-AR ${k} is translated`);
  }
});
