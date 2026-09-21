'use strict';

/**
 * t-535 stage 2 — under Pro, the installed skills become a grid of cards (0.5.2
 * sec-08): name + badges + description + "Found on this machine" + who has it +
 * Open folder, behind a Grid | List switch. List is today's rows, untouched, and
 * Office renders exactly what it did: stripping every t-535 edit from
 * SkillsTab.tsx gives the base file byte for byte (sha256 below).
 *
 * t-616 later added a "Local / custom" section and a pinned Anthropic-official
 * shelf to Browse — its own separate region, entirely inside the Browse branch
 * (behaviour covered by t616-marketplace-shelf.test.cjs). `strip()` now removes
 * that region too, on the way to the SAME pre-t535 base, so this reconstruction
 * still proves the Installed grid/list code is the only thing t-535 touched.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const src = read('src/renderer/src/components/SkillsTab.tsx');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const PRE_T535_SHA256 = 'bef6b2e1037333129d674ef12ee8adb451f49ad6fd3a2638189a04d1e44fcb79';

const IMPORTS = "import { SpritePortrait } from './SpritePortrait';\n"
  + "import { useStore } from '@/store/store';\n"
  + "import { useAppSkin } from '@/design/skin';\n"
  + "import { inferAgentProvider } from '@shared/agentProvider';\n"
  + "import { skillHolders, skillKey } from '@shared/skillHolders';\n";
const STATE_START = '  // t-535 (Pro only, 0.5.2 sec-08): the installed skills as a grid of cards with\n';
const STATE_END = '  useEffect(() => { void loadHolders(); }, [loadHolders]);\n';
const GRID_START = '            <>\n            {/* t-535 (Pro only): "Skills on this machine N"';
const GRID_END = "            ) : (\n            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>";
const LIST_TAIL = "            </div>\n            )}\n            </>\n          )\n        ) : catalog === null";
// t-616: Browse gained a "Local / custom" section + a pinned Anthropic-official
// shelf, entirely inside the catalog (Browse) render branch — outside every
// t-535 region above. Stripped the same way: the import is a straight removal,
// and the two JSX blocks are removed between an exact start marker and the
// exact start of the untouched, pre-existing content that follows them.
const T616_IMPORT = "import { OFFICIAL_SKILLS, DOCUMENT_SKILLS } from '@shared/officialSkills';\n";
// t590 fix: the description/note lookup maps, a top-level block between
// PROVIDER_LABEL and Chip() — outside the JSX region below, stripped separately.
const T616_MAPS_START = '\n/** t-616: each official/document skill\'s one-line description in the UI';
const T616_MAPS_END = '\nfunction Chip({ text, tone = \'quiet\' }: { text: string; tone?: \'quiet\' | \'accent\' }) {';
// t-762 B6 (Oscar): the on-demand app block — the cost of an app this product pins but never installs, shown
// before the person goes and gets it. Three separate insertions, so three separate cuts; the base file this test
// reconstructs is untouched by all of them.
const T762B6_IMPORT = "import type { OnDemandAppView } from '../../../preload';\n";
const T762B6_FN_START = "\n/** Binary units, the same reading the catalog's diskBytes uses";
const T762B6_FN_END = "\ntype Mode = 'installed' | 'browse';";
const T762B6_STATE_START = "  // t-762 B6: apps this product pins but never installs.";
const T762B6_STATE_END = "  const [catalogMeta, setCatalogMeta] =";
const T762B6_BLOCK_START = "            {/* t-762 B6: what an app we PIN but never install costs";
const T762B6_BLOCK_END = "            <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>\n              {t('skillsTab.communityCatalog')}";
// t-769 (Oscar): the curated bundled-skills shelf — the opt-in UI the catalog never had. Two insertions
// (import, state+handler) plus the JSX block, so three cuts. Each ENDS where the t-762 B6 region begins, and each
// therefore runs BEFORE B6's own cut: once B6's region is removed, the marker this one ends at is gone with it.
const T769_IMPORT = "import type { CuratedSkillView } from '../../../preload';\n";
// t-774 (5): the curated shelf's READ was silent — `{ ok: false }` left the list empty and
// the shelf is drawn behind a row count, so a refused catalog removed the whole section
// with no message. The fix's state and render live INSIDE the t-769 regions cut below, so
// this import is the only line of it that lands outside them.
const T774_IMPORT = "import { curatedShelfState, shelfVisible, type CuratedReply } from './curatedShelf';\n";
const T769_STATE_START = "  // t-769: the curated third-party skills that ship inside the app";
const T769_BLOCK_START = "            {/* t-769: the curated third-party skills that ship INSIDE this app";
const T616_START = '            {/* t-616a: "Local / custom" — read-only surfacing of what the Installed';
const T616_END = "            <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', marginBottom: 8 }}>\n              {totalMatching > shownCatalog.length";

function cut(s, start, end, keepEnd) {
  const a = s.indexOf(start);
  assert.ok(a >= 0, `missing: ${start.slice(0, 50)}`);
  const b = s.indexOf(end, a);
  assert.ok(b > a, `unterminated: ${end.slice(0, 50)}`);
  return s.slice(0, a) + (keepEnd ? end.slice(keepEnd) : '') + s.slice(b + end.length);
}
// Unlike cut()'s keepEnd (a char count to drop off the front of `end`, the rest
// kept), this removes [start, end) and keeps ALL of `end` onward — end's own
// text is never touched, so it needs no keepEnd arithmetic.
function cutExact(s, start, end) {
  const a = s.indexOf(start);
  assert.ok(a >= 0, `missing: ${start.slice(0, 50)}`);
  const b = s.indexOf(end, a);
  assert.ok(b > a, `unterminated: ${end.slice(0, 50)}`);
  return s.slice(0, a) + s.slice(b);
}
function strip(s) {
  assert.ok(s.includes(IMPORTS), 'imports block');
  let out = s.replace(IMPORTS, '');
  assert.ok(out.includes(T769_IMPORT), 't-769 import');
  out = out.replace(T769_IMPORT, '');
  assert.ok(out.includes(T774_IMPORT), 't-774 import');
  out = out.replace(T774_IMPORT, '');
  // Before B6's cuts, not after: each t-769 region ends at the start of the matching B6 region, so B6's own
  // removal would take that end marker away and leave this cut nothing to find.
  out = cutExact(out, T769_STATE_START, T762B6_STATE_START);
  out = cutExact(out, T769_BLOCK_START, T762B6_BLOCK_START);
  assert.ok(out.includes(T762B6_IMPORT), 't-762 B6 import');
  out = out.replace(T762B6_IMPORT, '');
  out = cutExact(out, T762B6_FN_START, T762B6_FN_END);
  out = cutExact(out, T762B6_STATE_START, T762B6_STATE_END);
  out = cutExact(out, T762B6_BLOCK_START, T762B6_BLOCK_END);
  assert.ok(out.includes(T616_IMPORT), 't-616 import');
  out = out.replace(T616_IMPORT, '');
  out = cutExact(out, T616_MAPS_START, T616_MAPS_END);
  out = cutExact(out, T616_START, T616_END);
  out = cut(out, STATE_START, STATE_END);
  // the grid block ends right where the untouched list's own <div> begins
  out = cut(out, GRID_START, GRID_END, "            ) : (\n".length);
  assert.ok(out.includes(LIST_TAIL), 'list tail');
  return out.replace(LIST_TAIL, "            </div>\n          )\n        ) : catalog === null");
}
const region = (start, end) => { const a = src.indexOf(start); return src.slice(a, src.indexOf(end, a) + end.length); };
const grid = () => region(GRID_START, GRID_END);
const state = () => region(STATE_START, STATE_END);

test('t535: stripping every t-535 edit gives the base SkillsTab.tsx byte for byte (Office and the List view untouched)', () => {
  assert.equal(sha256(strip(src)), PRE_T535_SHA256);
});

test('t535 NEGATIVE CONTROL: the reconstruction notices an edit outside the t-535 regions', () => {
  const touched = src.replace("t('skillsTab.removing')", "t('skillsTab.removing') + ''");
  assert.notEqual(touched, src);
  assert.notEqual(sha256(strip(touched)), PRE_T535_SHA256);
});

test('t535: Pro only: the switch/header and the grid render under the Pro skin, and Office never scans', () => {
  assert.match(state(), /const pro = useAppSkin\(\) === 'professional';/);
  assert.match(state(), /const loadHolders = useCallback\(async \(\) => \{\n\s*if \(!pro\) return;/);
  assert.ok(grid().includes('{pro && (\n'), 'header + switch gated');
  assert.ok(grid().includes("{pro && installedView === 'grid' ? ("), 'grid gated');
});

test('t535: the grid is an equivalent view of the list: same filtered items, same key', () => {
  assert.match(grid(), /\{shownLocal\.map\(\(s\) => \{/);
  assert.match(grid(), /key=\{s\.id \+ s\.path\}/);
});

test('t535: "who has what" comes from skills:perCwd joined by skillHolders, keyed like the list dedupes', () => {
  assert.match(state(), /await window\.cth\.skillsPerCwd\(\[\.\.\.new Set\(holderAgents\.map\(\(a\) => a\.cwd\)\.filter\(Boolean\)\)\]\)/);
  assert.match(state(), /setHolders\(skillHolders\(holderAgents, scans\)\)/);
  assert.match(grid(), /const ids = holders\.get\(skillKey\(s\)\) \?\? \[\];/);
  assert.match(state(), /inferAgentProvider\(a\.command, a\.provider\)/);
});

test('t535: a roster status tick does not re-scan the disk (the scan is keyed on id, cwd and provider only)', () => {
  assert.match(state(), /const rosterKey = agents\.map\(\(a\) => `\$\{a\.id\}\\t\$\{a\.cwd\}\\t\$\{inferAgentProvider\(a\.command, a\.provider\)\}`\)\.join\('\\n'\);/);
  assert.match(state(), /\), \[rosterKey\]\);/);
  assert.match(state(), /\}, \[pro, holderAgents\]\);/);
});

test('t535: at most 8 avatars, then "+N"; each avatar is named for assistive tech', () => {
  const g = grid();
  assert.match(g, /const shown = ids\.slice\(0, 8\);/);
  assert.match(g, /\+\{ids\.length - shown\.length\}/);
  assert.match(g, /role="img" aria-label=\{a\.name\} title=\{a\.name\}/);
});

test('t535: Open folder in a card is the SAME skills:reveal the list uses, and no other opener', () => {
  const g = grid();
  assert.match(g, /onClick=\{\(\) => void window\.cth\.skillsReveal\(s\.path\)\}/);
  assert.doesNotMatch(g, /openExternal|openPath|revealPath|skillsUninstall|dangerouslySetInnerHTML/);
});

test('t535: the badges are the frame\'s: skill, provider, and where it came from', () => {
  const g = grid();
  assert.match(g, /<Chip text=\{t\('skillsTab\.badgeSkill'\)\} tone="accent" \/>/);
  assert.match(g, /<Chip text=\{PROVIDER_LABEL\[s\.provider\]\} \/>/);
  assert.match(g, /s\.scope === 'bundled' \? t\('skillsTab\.shipsWithApp'\) : t\('skillsTab\.thisMachine'\)/);
  assert.match(g, /\{t\('skillsTab\.foundOnMachine'\)\}/);
});

test('t535: the switch is a tablist with selected state, and List is still reachable under Pro', () => {
  const g = grid();
  assert.match(g, /role="tablist" aria-label=\{t\('skillsTab\.viewLabel'\)\}/);
  assert.match(g, /role="tab"\n\s*aria-selected=\{installedView === v\}/);
  assert.match(g, /\(\['grid', 'list'\] as const\)\.map/);
});

test('t535: the seven new keys exist in every locale; es-AR is translated where Spanish differs', () => {
  const keys = ['badgeSkill', 'thisMachine', 'foundOnMachine', 'onThisMachine', 'viewGrid', 'viewList', 'viewLabel'];
  const loc = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).skillsTab;
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) for (const k of keys) assert.equal(typeof loc(l)[k], 'string', `${l}.${k}`);
  const en = loc('en'), es = loc('es-AR');
  for (const k of keys.filter((k) => k !== 'badgeSkill')) assert.notEqual(es[k], en[k], `es-AR.${k} must be Spanish`);
});
