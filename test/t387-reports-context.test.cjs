'use strict';

/**
 * t-387 — `reportsContext` must keep describing the CODE, not a memory of it.
 *
 * THE FINDING THIS GUARDS. A provider could be chosen to ORCHESTRATE the floor
 * with no way to report its own `ctx NN%`, and nothing said a word. Kimi was
 * excluded for exactly that; for cursor nobody ever decided it — its
 * `godEligible` is inherited from `canReceiveInbox`. Nicolas ruled the capability
 * stays and the CHOICE becomes honest, so the fix is a disclosure, not a filter.
 *
 * WHY A TEST AND NOT JUST A FIELD. The fact "this provider can report ctx%" used
 * to live nowhere: it was implicit in three files, so the only place anyone could
 * write it down was a comment — and BOTH god-picker comments drifted into
 * claiming the picker already excluded ctx%-less providers, which it never did.
 * A field is a better home than a comment, but a field is still a copy of a fact
 * that lives elsewhere, and copies go stale in silence. So this suite does not
 * check the field against a list someone typed: it DERIVES the capability from
 * the shim sources that actually carry the payload and compares. Make grok's
 * bridge emit `context_window` and this goes red naming grok, which is the whole
 * point — the alternative is a preset that says `false` about a provider that
 * reports fine, and nobody finding out.
 *
 * THE DERIVATION, in one line: a shim we AUTHOR has a closed event set, so its
 * source decides the answer; the generic shim FORWARDS the CLI's payload
 * verbatim, so for a provider on that shim the answer is the CLI's and we do not
 * know it. That distinction — not "which tier is it" — is what separates codex
 * ('unknown', hooks.json → generic forwarder) from pi and opencode (`false`,
 * bundled extensions of ours that post an enumerated set with no context field).
 *
 * WHAT IT DOES NOT CHECK: that a provider's ctx% is CORRECT, or that a live CLI
 * sends what its docs claim. codex is 'unknown' precisely because that needs a
 * run with real keys (→ t-347). A declaration of ignorance is the honest value
 * here, and this suite protects it from being quietly promoted to a claim.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const PROVIDER_SRC = 'src/shared/agentProvider.ts';
const HIVE_SRC = 'src/main/hive.ts';
const CCP_SRC = 'src/renderer/src/components/CommandCenterPanel.tsx';
const OW_SRC = 'src/renderer/src/components/OnboardingWizard.tsx';
const LOCALES = ['en', 'es-AR', 'ar', 'zh-CN'];

/** Every preset as { id, reportsContext (raw source text), bridge (raw or null) }.
 *  Split by the `id:` line and bounded by the NEXT one, so a field can never be
 *  attributed to the preset above or below it. */
function presets() {
  const src = read(PROVIDER_SRC);
  const marks = [];
  const re = /^    id: '([a-z]+)',/gm;
  let m;
  while ((m = re.exec(src))) marks.push({ id: m[1], at: m.index });
  assert.equal(marks.length, 13,
    `expected 13 presets in ${PROVIDER_SRC}, parsed ${marks.length}. A count of 0 or 1 `
    + 'means the parser broke (the presets are an ARRAY of objects with `id:`, not a '
    + 'keyed map — that mistake returned zero presets once) — fix the parser, do not '
    + 'report a broken instrument as a finding.');
  return marks.map((mark, i) => {
    const body = src.slice(mark.at, i + 1 < marks.length ? marks[i + 1].at : src.length);
    const rc = /^    reportsContext: (.+),$/m.exec(body);
    assert.ok(rc, `preset '${mark.id}' declares no reportsContext. The field is REQUIRED: `
      + 'an optional one would default, and a defaulted capability flag is exactly the hole '
      + 'this card is about (godEligible defaults to canReceiveInbox, which is how cursor '
      + 'became god-eligible without anyone deciding it).');
    const proxy = /^    bridge: \{ kind: 'proxy'/m.test(body);
    const shim = /^    bridge: \{ kind: 'hooks', shim: '([a-z]+)'/m.exec(body)
      ?? /^    hookBridge: '([a-z]+)'/m.exec(body);
    return { id: mark.id, reportsContext: rc[1], proxy, shim: shim ? shim[1] : null };
  });
}

/** The source of a backtick template constant in hive.ts — the shim text itself,
 *  which is what decides whether a context field can ever arrive. */
function shimSource(name) {
  const src = read(HIVE_SRC);
  const i = src.indexOf(`const ${name} = \``);
  assert.ok(i >= 0, `${name} is gone from ${HIVE_SRC}. If a shim was renamed, update `
    + 'SHIM_OF below — do not delete the row, or this guard stops deriving anything.');
  const start = src.indexOf('`', i) + 1;
  let j = start;
  while (j < src.length) {
    if (src[j] === '\\') { j += 2; continue; }
    if (src[j] === '`') break;
    j++;
  }
  assert.ok(j > start + 100, `${name} extracted as ${j - start} chars — the extractor lost `
    + 'the body, so every content check below would pass vacuously.');
  return src.slice(start, j);
}

/** Which shim text carries a provider's payload.
 *  'generic' is the one we do NOT author the payload for: codex's hooks.json
 *  points at it and it forwards whatever the CLI sends. */
const SHIM_OF = {
  agy: 'AGY_HOOK_SHIM',
  gemini: 'GEMINI_HOOK_SHIM',
  grok: 'GROK_HOOK_SHIM',
  kimi: 'KIMI_HOOK_SHIM',
  codex: 'HOOK_SHIM'
};
/** Shims whose payload WE write, per-agent, with an enumerated event set. The value is the
 *  INSTALLER; the payload it drops is a template constant in hive.ts, mapped in (d) and read the
 *  same way every other shim's is. Both halves are needed: the installer proves the provider is
 *  still served by code of ours, the payload proves what that code actually sends. Asserting only
 *  the first is what let Angela's mutant through. */
const AUTHORED_BY_US = { pi: 'installPiHooks', opencode: 'installOpenCodePlugin' };
const CONTEXT_FIELD = /context_window|transcript_path/;

test('t387 (a) every preset declares reportsContext, and the union is the honest one', () => {
  const all = presets();
  const legal = new Set(["'status'", "'synthesized'", "'transcript'", "'unknown'", 'false']);
  for (const p of all) {
    assert.ok(legal.has(p.reportsContext),
      `preset '${p.id}' declares reportsContext: ${p.reportsContext}, which is not one of `
      + `${[...legal].join(' | ')}. Adding a value means teaching the rules below what it `
      + 'means; a value no rule covers is a declaration nothing checks.');
  }
  // The distribution is asserted, not counted loosely: this is the table a human
  // routes work by, and a silent shift in it is the failure mode.
  const by = (v) => all.filter((p) => p.reportsContext === v).map((p) => p.id).sort();
  assert.deepEqual(by("'status'"), ['claude']);
  assert.deepEqual(by("'synthesized'"), ['crush', 'qwen']);
  assert.deepEqual(by("'transcript'"), ['antigravity']);
  assert.deepEqual(by("'unknown'"), ['codex']);
  assert.deepEqual(by('false'),
    ['copilot', 'cursor', 'custom', 'gemini', 'grok', 'kimi', 'opencode', 'pi']);
});

test('t387 (b) reportsContext is REQUIRED in the type, not optional', () => {
  const src = read(PROVIDER_SRC);
  assert.match(src, /^  reportsContext: 'status' \| 'synthesized' \| 'transcript' \| 'unknown' \| false;$/m,
    'the field must be declared without `?`. This is the one structural thing the card '
    + 'is about: `godEligible?:` defaults to canReceiveInbox, and that default is how a '
    + 'provider acquired a capability nobody granted it. An optional reportsContext '
    + 'would let the next provider inherit an answer about hardware nobody measured.');
  assert.doesNotMatch(src, /^  reportsContext\?:/m,
    'reportsContext became optional — see above; a default here re-opens the hole.');
});

test('t387 (c) proxy-tier ⇔ synthesized, in both directions', () => {
  for (const p of presets()) {
    if (p.proxy) {
      assert.equal(p.reportsContext, "'synthesized'",
        `'${p.id}' is a proxy-tier bridge, and PROXY_BRIDGE_SHIM synthesises context_window `
        + 'from the proxy usage numbers for every provider on it. Declaring anything else '
        + 'hides a meter that works.');
    } else if (p.reportsContext === "'synthesized'") {
      assert.fail(`'${p.id}' claims 'synthesized' but is not proxy-tier — nothing synthesises `
        + 'its context_window, so the ctx% it promises never arrives.');
    }
  }
  // …and the mechanism it names is really in that shim.
  assert.match(shimSource('PROXY_BRIDGE_SHIM'), /context_window/,
    "PROXY_BRIDGE_SHIM no longer mentions context_window, so 'synthesized' now names a "
    + 'mechanism that does not exist. Either the synthesis moved (point this at its new '
    + 'home) or it was dropped (and qwen/crush must become false).');
});

test('t387 (d) a false is only honest while its shim carries no context field', () => {
  for (const p of presets()) {
    if (p.reportsContext !== 'false' || !p.shim) continue;
    if (AUTHORED_BY_US[p.shim]) {
      assert.match(read(HIVE_SRC), new RegExp(`${AUTHORED_BY_US[p.shim]}\\s*\\(`),
        `${AUTHORED_BY_US[p.shim]} is gone, so '${p.id}' has no installer and this row `
        + 'derives nothing.');
      // R1 (Angela): the installer EXISTING derives nothing about what it writes. Until this read,
      // the branch returned early and her mutant — `context_window` injected into PI_EXTENSION —
      // left the suite 44/44 green. These are the two rows likeliest to drift: their presets say
      // "OUR gap, not the engine's: bridge we wrote, emits nothing YET", so the day we close our
      // own gap the preset keeps saying `false`, the badge claims NO CTX% of an engine that
      // reports, and nothing goes red. That is the direction this test says costs a human
      // information, so it had better be the direction it checks.
      const extConst = { installPiHooks: 'PI_EXTENSION', installOpenCodePlugin: 'OPENCODE_PLUGIN' }[AUTHORED_BY_US[p.shim]];
      assert.ok(extConst, `no payload constant is mapped for ${AUTHORED_BY_US[p.shim]} — add it, or `
        + `'${p.id}' is back to deriving nothing from the payload we write.`);
      assert.doesNotMatch(shimSource(extConst), CONTEXT_FIELD,
        `'${p.id}' declares reportsContext: false, but OUR OWN extension (${extConst}) now names `
        + 'a context field. Closing our own gap is the edit this row exists to notice: update '
        + 'the preset to the mechanism it now uses.');
      continue;
    }
    const name = SHIM_OF[p.shim];
    assert.ok(name, `preset '${p.id}' bridges via shim '${p.shim}', which SHIM_OF does not `
      + 'know. A new provider must be added here — otherwise its reportsContext is a '
      + 'declaration no rule checks, which is the folklore this suite exists to prevent.');
    assert.doesNotMatch(shimSource(name), CONTEXT_FIELD,
      `'${p.id}' declares reportsContext: false, but its shim (${name}) now names a context `
      + 'field. If that shim started emitting, the preset is lying in the direction that '
      + "costs a human information: the engine reports a ctx% and the picker says it can't. "
      + 'Update the preset to the mechanism it now uses.');
  }
});

test('t387 (e) unknown means WE do not author the payload — not "probably not"', () => {
  const all = presets();
  for (const p of all.filter((x) => x.reportsContext === "'unknown'")) {
    assert.equal(SHIM_OF[p.shim], 'HOOK_SHIM',
      `'${p.id}' declares 'unknown', which is only honest for a provider on the GENERIC `
      + 'shim: that shim forwards the CLI payload verbatim, so what arrives is the CLI\'s '
      + 'decision and cannot be read off our source. A provider whose payload we write has '
      + 'a knowable answer and must state it.');
  }
  // The other side of the same coin, and the reason this test exists: pi and
  // opencode are NOT on the forwarder, so their `false` is ours to assert rather
  // than a guess about someone else's CLI.
  for (const id of ['pi', 'opencode']) {
    const p = all.find((x) => x.id === id);
    assert.equal(p.reportsContext, 'false');
    assert.ok(AUTHORED_BY_US[p.shim],
      `'${id}' is no longer served by an installer of ours. If it moved to the generic `
      + "forwarder its answer stopped being knowable and 'unknown' is the honest value.");
  }
  assert.match(shimSource('HOOK_SHIM'), /context_window/,
    'the generic shim stopped naming context_window, so a forwarded payload could not '
    + "carry one and 'unknown' would be a false hope rather than an open question.");
});

test('t387 (f) status names the one mechanism that measures exactly', () => {
  assert.match(read(HIVE_SRC), /statusLine: \{ type: 'command', command: `\$\{cmd\} --status`/,
    "the --status statusLine is gone, so 'status' names nothing. It is the only path that "
    + 'reports the REAL window size rather than inferring it, so losing it silently would '
    + 'downgrade the one exact meter to a guess.');
  const claude = presets().find((p) => p.id === 'claude');
  assert.equal(claude.shim, null,
    'claude acquired a bridge entry. It reports through the native statusLine, not a '
    + "bridge; if that changed, 'status' may no longer be how its ctx% arrives.");
});

test('t387 (g) contextMeterNote keeps three states, because two would launder one', () => {
  const src = read(PROVIDER_SRC);
  assert.match(src, /export function contextMeterNote\(\s*provider: AgentProvider \| undefined\s*\): 'none' \| 'unmeasured' \| null \{/,
    'contextMeterNote must return three states. Collapsing to a boolean forces the one '
    + "provider nobody has run into either \"reports\" or \"doesn't\" — inventing a "
    + 'measurement in a function whose entire job is to be honest about not having one.');
  assert.match(src, /if \(r === false\) return 'none';/);
  assert.match(src, /if \(r === 'unknown'\) return 'unmeasured';/);
});

test('t387 (h) the onboarding god picker DISCLOSES, and no picker filters on the meter', () => {
  // The CALL, not the name: `/contextMeterNote/` alone is satisfied by any string
  // containing it (a rename to contextMeterNoteX survived this test once), and an
  // import line satisfies it while the badge it feeds has been deleted.
  assert.match(read(OW_SRC), /contextMeterNote\(/,
    `${OW_SRC} is the FIRST god picker a user ever sees and says nothing about the context `
    + 'meter. This is the deliverable: the finding was not "a provider cannot report ctx%", '
    + 'it was that it could be chosen to orchestrate without a word said.');
  for (const rel of [CCP_SRC, OW_SRC]) {
    assert.doesNotMatch(read(rel), /filter\([^)]*contextMeterNote|contextMeterNote\([^)]*\)\s*(?:&&|\?)[^;]*isGodEligible/,
      `${rel} appears to FILTER on the context meter. Nicolas ruled the opposite: the `
      + 'providers stay selectable and the choice gets told the truth. Filtering would '
      + 'also dress OUR unfinished bridges (grok, gemini, opencode, pi) as engine limits.');
  }
});

test('t387 (k) the Command Center notice is DEFERRED, and the reason is in the file', () => {
  // A pinned decision, not a missing feature. The same notice beside the Command
  // Center's engine Select would be right — that Select persists godProvider, so it
  // is a real god picker — but adding it touches FOUR other cards' suites (t559-s1..s4)
  // plus the shared panel stub, so it is t-880's subject and gets reviewed as such
  // instead of riding along here.
  //
  // MEASURED, because an earlier version of this comment guessed and guessed wrong. It
  // said the notice forces re-recording pins that carry other cards' claims — the three
  // OFFICE render hashes t559-s3 holds against 6cb0a54. It does not. With the badge
  // applied and `contextMeterNote` taught to the five stub tables, all four t-559 suites
  // are GREEN and no render hash moves: the badge renders nothing when the engine HAS a
  // meter, and the pinned fixtures' engine has one. The wrong guess came from reading a
  // probe's 14 reds as broken pins when the error was `contextMeterNote is not a
  // function` — the renders died before any hash existed. Read the `error:`, not the
  // `not ok`.
  //
  // A fixture with a METERLESS engine would move a render, but that is a NEW pin for a
  // new state, not a re-record — and probably what t-880 should add, since otherwise the
  // badge lands unexercised by any render.
  //
  // If you are here because this test is red: you added the notice. Good — then do the
  // five stub tables and the registered pair in the same change, and delete this test.
  const src = read(CCP_SRC);
  assert.doesNotMatch(src, /contextMeterNote\(/,
    `${CCP_SRC} now calls contextMeterNote. See this test's comment: the notice belongs to `
    + 't-880 because it touches four other cards\' suites, NOT because it moves render hashes '
    + '(measured: it moves none). Do the five stub tables and the registered pair in the same '
    + 'change, then delete this test.');
  assert.match(src, /the onboarding\n            picker discloses the missing meter per engine\. The same note HERE is\n            deferred/,
    `${CCP_SRC} must keep saying that the notice is deferred and why. A deferral nobody `
    + 'wrote down is indistinguishable from an oversight, which is exactly how the silence '
    + 'this card is about lasted fifteen days.');
});

test('t387 (i) the disclosure has words in every locale', () => {
  for (const code of LOCALES) {
    const j = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
    for (const k of ['none', 'noneTitle', 'unmeasured', 'unmeasuredTitle']) {
      assert.equal(typeof j.onboarding.orchestrator.ctxMeter?.[k], 'string',
        `${code}: onboarding.orchestrator.ctxMeter.${k} missing — the badge would render a `
        + 'raw key, or fall back to English in a translated locale.');
    }
    for (const k of ['none', 'unmeasured']) {
      assert.equal(typeof j.commandCenter.ctxMeter?.[k], 'string',
        `${code}: commandCenter.ctxMeter.${k} missing.`);
    }
  }
});

test('t387 (j) neither picker comment claims a ctx% filter again', () => {
  // The defect that shaped this card: both comments described the filter as
  // excluding ctx%-less providers. It never did — isGodEligible reads
  // `godEligible ?? canReceiveInbox`. A comment that states an intent as an
  // achievement is worse than no comment: the next person trusts a guard that
  // is not there, which is how five engines stayed silently selectable.
  const claims = [
    /no ctx% signal cannot be routed against/,
    /reports no ctx% must not be selectable/
  ];
  for (const rel of [CCP_SRC, OW_SRC]) {
    const src = read(rel);
    for (const re of claims) {
      assert.doesNotMatch(src, re,
        `${rel} claims the god filter excludes providers without a ctx% meter. It does not: `
        + 'isGodEligible resolves `godEligible ?? canReceiveInbox`, and five of the ten '
        + 'eligible engines report no meter. Describe the disclosure, not a filter.');
    }
  }
});
